"""
multiorient_hindi_ocr.py — Rotated Vertical White-Stamp & Hindi (Devanagari) OCR Enhancer

Fixes two real-world Indian packaged-commodity OCR bottlenecks:
  1. Vertical / 90-degree rotated white stamped strips (e.g., sideways MRP, USP, Lot No,
     Mfg/Expiry inkjet/thermal bands) where horizontal-only PP-OCRv4 splits or truncates
     stacked columns ("MRP ₹", "64.00", "UNIT SALE PRICE : ₹", "0.64 / g", "SEPT. 2027").
  2. Hindi (Devanagari) script recognition on bilingual labels via local Tesseract (`hin+eng`)
     when PP-OCRv4 (trained on Chinese+English) misreads Devanagari glyphs as CJK/garbled Latin.
"""

from __future__ import annotations

import csv
import io
import logging
import re
import shutil
import subprocess
import uuid
from functools import lru_cache
from typing import Any, Optional

import cv2
import numpy as np

from ..schemas.ocr_schemas import BoundingBox, TextBlock

logger = logging.getLogger("ocr_service")

_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_VERTICAL_KEY_TOKENS_RE = re.compile(
    r"(?:mrp|unit|sale|price|incl|tax|mfg|mfd|exp|expiry|lot|oct|sep|jan|feb|mar|apr|may|jun|jul|aug|nov|dec|\d+\.\d{2})",
    re.IGNORECASE,
)


@lru_cache(maxsize=1)
def _get_tesseract_hindi_config() -> tuple[Optional[str], str]:
    """Locate tesseract binary and verify `hin` traineddata availability."""
    candidates = [
        shutil.which("tesseract"),
        "/opt/homebrew/bin/tesseract",
        "/usr/local/bin/tesseract",
        "/usr/bin/tesseract",
    ]
    bin_path = next((c for c in candidates if c and shutil.which(c)), None)
    if not bin_path:
        return None, ""
    try:
        proc = subprocess.run(
            [bin_path, "--list-langs"],
            capture_output=True,
            text=True,
            timeout=3,
            encoding="utf-8",
            errors="ignore",
        )
        langs = {line.strip() for line in (proc.stdout or "").splitlines()}
        if "hin" in langs:
            return bin_path, "hin+eng" if "eng" in langs else "hin"
    except Exception:
        pass
    return None, ""


def _enhance_stamped_roi(roi_bgr: np.ndarray) -> np.ndarray:
    """Enhance faint dot-matrix / thermal ink on bright white stamped bands without blowing out decimals."""
    gray = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2GRAY) if len(roi_bgr.shape) == 3 else roi_bgr
    p1 = float(np.percentile(gray, 1))
    p95 = float(np.percentile(gray, 95))
    # Only contrast-stretch when ink/paper range is compressed; keep sharp high-contrast strips clean
    if p95 > p1 + 14.0 and (p95 - p1) < 195.0:
        stretched = np.clip((gray.astype(np.float32) - p1) * (255.0 / (p95 - p1)), 0, 255).astype(np.uint8)
    else:
        stretched = gray
    # Mild unsharp mask sharpens thin inkjet numerals like "64.00" and "0.64 / g"
    blur = cv2.GaussianBlur(stretched, (0, 0), sigmaX=1.0)
    sharp = cv2.addWeighted(stretched, 1.35, blur, -0.35, 0)
    return cv2.cvtColor(sharp, cv2.COLOR_GRAY2BGR)


def _detect_vertical_stamp_rois(
    image: np.ndarray,
    existing_blocks: list[TextBlock],
) -> list[tuple[int, int, int, int]]:
    """
    Find vertical text columns from tall/narrow existing OCR boxes AND bright white vertical bands.
    Returns merged (x1, y1, x2, y2) crops in image coordinates.
    """
    h, w = image.shape[:2]
    raw_rois: list[tuple[int, int, int, int]] = []

    # 1. Seed from tall existing OCR boxes (h > 1.2 * w)
    for blk in existing_blocks:
        bb = blk.bounding_box
        bw = max(1, bb.x_max - bb.x_min)
        bh = max(1, bb.y_max - bb.y_min)
        if bh > bw * 1.20 or _VERTICAL_KEY_TOKENS_RE.search(blk.text):
            # Include vertical neighbor zone (e.g. stamped numbers printed directly above "MRP ₹")
            if bh > bw * 1.15:
                x1 = max(0, bb.x_min - 55)
                y1 = max(0, bb.y_min - 90)
                x2 = min(w, bb.x_max + 55)
                y2 = min(h, bb.y_max + 90)
                raw_rois.append((x1, y1, x2, y2))

    # 2. Detect vertical bright white printed/stamped bands (e.g. white MRP panel strips)
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV) if len(image.shape) == 3 else None
    if hsv is not None:
        white_mask = ((hsv[:, :, 1] < 65) & (hsv[:, :, 2] > 155)).astype(np.uint8) * 255
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 15))
        closed = cv2.morphologyEx(white_mask, cv2.MORPH_CLOSE, kernel)
        contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        img_area = float(max(1, h * w))
        for cnt in contours:
            x, y, bw, bh = cv2.boundingRect(cnt)
            area_frac = (bw * bh) / img_area
            if area_frac >= 0.008 and bh > bw * 1.25 and bw >= 22 and bh >= 55:
                x1 = max(0, x - 12)
                y1 = max(0, y - 12)
                x2 = min(w, x + bw + 12)
                y2 = min(h, y + bh + 12)
                raw_rois.append((x1, y1, x2, y2))

    # Merge overlapping ROIs cleanly
    merged: list[list[int]] = []
    for roi in sorted(raw_rois, key=lambda r: (r[0], r[1])):
        rx1, ry1, rx2, ry2 = roi
        did_merge = False
        for m in merged:
            ix1 = max(m[0], rx1)
            iy1 = max(m[1], ry1)
            ix2 = min(m[2], rx2)
            iy2 = min(m[3], ry2)
            if ix2 > ix1 and iy2 > iy1:
                m[0] = min(m[0], rx1)
                m[1] = min(m[1], ry1)
                m[2] = max(m[2], rx2)
                m[3] = max(m[3], ry2)
                did_merge = True
                break
        if not did_merge:
            merged.append([rx1, ry1, rx2, ry2])

    return [(m[0], m[1], m[2], m[3]) for m in merged if (m[2] - m[0]) >= 24 and (m[3] - m[1]) >= 40]


def _bbox_iou(a: BoundingBox, b: BoundingBox) -> float:
    ix1 = max(a.x_min, b.x_min)
    iy1 = max(a.y_min, b.y_min)
    ix2 = min(a.x_max, b.x_max)
    iy2 = min(a.y_max, b.y_max)
    iw = max(0, ix2 - ix1)
    ih = max(0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    area_a = max(1, (a.x_max - a.x_min) * (a.y_max - a.y_min))
    area_b = max(1, (b.x_max - b.x_min) * (b.y_max - b.y_min))
    return inter / float(area_a + area_b - inter)


def _overlap_containment(inner: BoundingBox, outer: BoundingBox) -> float:
    ix1 = max(inner.x_min, outer.x_min)
    iy1 = max(inner.y_min, outer.y_min)
    ix2 = min(inner.x_max, outer.x_max)
    iy2 = min(inner.y_max, outer.y_max)
    inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
    area_in = max(1, (inner.x_max - inner.x_min) * (inner.y_max - inner.y_min))
    return inter / float(area_in)


def _map_rotated_box_back(
    bb: BoundingBox,
    roi_x: int,
    roi_y: int,
    roi_w: int,
    roi_h: int,
    rotation_code: int,
    upscale: float,
) -> BoundingBox:
    """Transform bounding box from rotated upscaled ROI back to scaled_image coords."""
    inv = 1.0 / max(1e-6, upscale)
    rx1 = bb.x_min * inv
    ry1 = bb.y_min * inv
    rx2 = bb.x_max * inv
    ry2 = bb.y_max * inv

    if rotation_code == cv2.ROTATE_90_CLOCKWISE:
        # Forward 90CW maps (x, y) in (roi_w, roi_h) -> (x' = roi_h - 1 - y, y' = x)
        ox1 = max(0, int(round(roi_x + ry1)))
        ox2 = max(ox1 + 1, int(round(roi_x + ry2)))
        oy1 = max(0, int(round(roi_y + (roi_h - rx2))))
        oy2 = max(oy1 + 1, int(round(roi_y + (roi_h - rx1))))
    else:
        # Forward 90CCW maps (x, y) in (roi_w, roi_h) -> (x' = y, y' = roi_w - 1 - x)
        ox1 = max(0, int(round(roi_x + (roi_w - ry2))))
        ox2 = max(ox1 + 1, int(round(roi_x + (roi_w - ry1))))
        oy1 = max(0, int(round(roi_y + rx1)))
        oy2 = max(oy1 + 1, int(round(roi_y + rx2)))

    return BoundingBox(x_min=ox1, y_min=oy1, x_max=ox2, y_max=oy2)


def extract_rotated_vertical_blocks(
    engine: Any,
    scaled_image: np.ndarray,
    existing_blocks: list[TextBlock],
) -> list[TextBlock]:
    """
    Re-extract text from vertical / white-stamped strips under 90-degree CW & CCW
    rotations and merge upright results with `existing_blocks`.
    """
    rois = _detect_vertical_stamp_rois(scaled_image, existing_blocks)
    if not rois:
        return list(existing_blocks)

    merged_blocks = list(existing_blocks)
    for (x1, y1, x2, y2) in rois[:4]:
        roi = scaled_image[y1:y2, x1:x2]
        if roi.size == 0:
            continue
        roi_h, roi_w = roi.shape[:2]
        # Scale up narrow vertical bands based on minor axis so dense small lines stay legible
        min_side = max(1, min(roi_w, roi_h))
        max_side = max(1, max(roi_w, roi_h))
        up = min(2.3, max(1.6, 360.0 / float(min_side)))
        if max_side * up > 1400.0:
            up = max(1.0, 1400.0 / float(max_side))
        if up > 1.05:
            resized = cv2.resize(roi, (int(round(roi_w * up)), int(round(roi_h * up))), interpolation=cv2.INTER_CUBIC)
        else:
            resized = roi
            up = 1.0
        enh = _enhance_stamped_roi(resized)

        best_cands: list[TextBlock] = []
        best_score = -1.0
        for rot_code in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE):
            rot_img = cv2.rotate(enh, rot_code)
            try:
                raw_rot = engine.extract(rot_img)
            except Exception:
                continue
            if not raw_rot:
                continue
            score = sum(
                b.confidence * (1.25 if _VERTICAL_KEY_TOKENS_RE.search(b.text) else 1.0)
                for b in raw_rot
            )
            if score > best_score:
                best_score = score
                best_cands = []
                for b in raw_rot:
                    mapped_bb = _map_rotated_box_back(b.bounding_box, x1, y1, roi_w, roi_h, rot_code, up)
                    # For vertical text, upright character height corresponds to original box width
                    orig_font_px = round(float(b.estimated_font_height_px or (b.bounding_box.y_max - b.bounding_box.y_min)) / up, 1)
                    best_cands.append(
                        b.model_copy(
                            update={
                                "id": str(uuid.uuid4()),
                                "bounding_box": mapped_bb,
                                "estimated_font_height_px": orig_font_px,
                            }
                        )
                    )

        for cand in best_cands:
            if not cand.text.strip():
                continue
            # Check overlaps against existing blocks in this ROI
            replaced = False
            to_remove: list[int] = []
            cand_has_num = bool(re.search(r"\d+\.\d{1,2}|\d{4}", cand.text))
            for idx, ex in enumerate(merged_blocks):
                iou = _bbox_iou(cand.bounding_box, ex.bounding_box)
                c1 = _overlap_containment(ex.bounding_box, cand.bounding_box)
                c2 = _overlap_containment(cand.bounding_box, ex.bounding_box)
                if iou >= 0.30 or c1 >= 0.55 or c2 >= 0.55:
                    ex_is_vertical = (ex.bounding_box.y_max - ex.bounding_box.y_min) > (ex.bounding_box.x_max - ex.bounding_box.x_min) * 1.15
                    ex_has_cjk = bool(_CJK_RE.search(ex.text))
                    if (
                        ex_is_vertical
                        or ex_has_cjk
                        or (cand_has_num and not re.search(r"\d+\.\d{1,2}", ex.text))
                        or cand.confidence > ex.confidence + 0.08
                    ):
                        to_remove.append(idx)
                    else:
                        replaced = True
            if to_remove:
                for idx in sorted(set(to_remove), reverse=True):
                    merged_blocks.pop(idx)
                merged_blocks.append(cand)
            elif not replaced:
                merged_blocks.append(cand)

    return merged_blocks


def _run_tesseract_tsv(bin_path: str, lang: str, image_bgr: np.ndarray, psm: int = 6) -> list[dict[str, Any]]:
    """Run Tesseract TSV extraction cleanly over stdin PNG bytes without temp files."""
    ok, buf = cv2.imencode(".png", image_bgr)
    if not ok:
        return []
    try:
        proc = subprocess.run(
            [bin_path, "stdin", "stdout", "--psm", str(psm), "-l", lang, "tsv"],
            input=buf.tobytes(),
            capture_output=True,
            timeout=6,
        )
        if proc.returncode != 0:
            return []
        text_tsv = proc.stdout.decode("utf-8", errors="ignore")
    except Exception:
        return []

    rows = list(csv.DictReader(io.StringIO(text_tsv), delimiter="\t"))
    lines: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for row in rows:
        txt = (row.get("text") or "").strip()
        if not txt:
            continue
        try:
            conf = float(row.get("conf") or -1)
            x = int(row.get("left") or 0)
            y = int(row.get("top") or 0)
            bw = int(row.get("width") or 0)
            bh = int(row.get("height") or 0)
        except ValueError:
            continue
        if conf < 8 or bw <= 2 or bh <= 4:
            continue
        line_key = (
            str(row.get("page_num", "1")),
            str(row.get("block_num", "0")),
            str(row.get("par_num", "0")),
            str(row.get("line_num", "0")),
        )
        entry = lines.setdefault(line_key, {
            "words": [],
            "confs": [],
            "x1": x,
            "y1": y,
            "x2": x + bw,
            "y2": y + bh,
        })
        entry["words"].append(txt)
        entry["confs"].append(conf)
        entry["x1"] = min(entry["x1"], x)
        entry["y1"] = min(entry["y1"], y)
        entry["x2"] = max(entry["x2"], x + bw)
        entry["y2"] = max(entry["y2"], y + bh)

    results: list[dict[str, Any]] = []
    for entry in lines.values():
        line_text = " ".join(entry["words"]).strip()
        deva_chars = _DEVANAGARI_RE.findall(line_text)
        if not line_text or not deva_chars:
            continue
        mean_conf = float(np.mean(entry["confs"])) / 100.0 if entry["confs"] else 0.5
        # Filter out isolated 1-char false positives from Latin/textured noise
        if len(deva_chars) < 2 and mean_conf < 0.80:
            continue
        results.append({
            "text": line_text,
            "confidence": round(min(0.99, max(0.35, mean_conf)), 4),
            "bbox": (entry["x1"], entry["y1"], entry["x2"], entry["y2"]),
        })
    return results


def extract_hindi_blocks(
    scaled_image: np.ndarray,
    existing_blocks: list[TextBlock],
) -> list[TextBlock]:
    """
    Detect and read Hindi (Devanagari) script blocks via Tesseract (`hin+eng`),
    replacing CJK-garbled or low-confidence misreads from PP-OCRv4 while adding
    missed Devanagari headers/declarations. Safe no-op if tesseract+hin is unavailable.
    """
    bin_path, lang = _get_tesseract_hindi_config()
    if not bin_path or not lang:
        return list(existing_blocks)

    h, w = scaled_image.shape[:2]
    merged = list(existing_blocks)

    # 1. Targeted region upgrade on CJK / low-confidence candidate crops
    cand_indices: list[int] = []
    for idx, b in enumerate(merged):
        has_cjk = bool(_CJK_RE.search(b.text))
        low_ascii_on_dense = b.confidence < 0.85 and not re.search(r"^\s*(?:mrp|net|mfg|exp|batch|lot|1800)", b.text, re.I)
        if has_cjk or low_ascii_on_dense:
            cand_indices.append(idx)

    # Group adjacent vertical/horizontal candidate blocks into clean expanded crops (max 8 crops)
    crop_rects: list[tuple[int, int, int, int]] = []
    for idx in cand_indices[:18]:
        bb = merged[idx].bounding_box
        pad_x = max(10, int(0.12 * (bb.x_max - bb.x_min)))
        pad_y = max(8, int(0.25 * (bb.y_max - bb.y_min)))
        r = [max(0, bb.x_min - pad_x), max(0, bb.y_min - pad_y), min(w, bb.x_max + pad_x), min(h, bb.y_max + pad_y)]
        did = False
        for m in crop_rects:
            if not (r[2] < m[0] or r[0] > m[2] or r[3] < m[1] or r[1] > m[3]):
                did = True
                break
        if not did:
            crop_rects.append(tuple(r))

    hindi_detections: list[dict[str, Any]] = []
    for (x1, y1, x2, y2) in crop_rects[:6]:
        crop = scaled_image[y1:y2, x1:x2]
        if crop.size == 0 or min(crop.shape[:2]) < 8:
            continue
        up = 2.0 if (y2 - y1) < 90 else 1.0
        proc = cv2.resize(crop, (int((x2 - x1) * up), int((y2 - y1) * up)), interpolation=cv2.INTER_CUBIC) if up > 1.0 else crop
        for hit in _run_tesseract_tsv(bin_path, lang, proc, psm=6):
            bx1, by1, bx2, by2 = hit["bbox"]
            hindi_detections.append({
                "text": hit["text"],
                "confidence": hit["confidence"],
                "bbox": BoundingBox(
                    x_min=max(0, x1 + int(round(bx1 / up))),
                    y_min=max(0, y1 + int(round(by1 / up))),
                    x_max=min(w, x1 + int(round(bx2 / up))),
                    y_max=min(h, y1 + int(round(by2 / up))),
                ),
            })

    # 2. Fast whole-frame Hindi scan (`psm 11`, sparse Devanagari headings/lines missed by 0-deg det)
    scan_scale = min(1.0, 960.0 / float(max(1, max(h, w))))
    scan_img = cv2.resize(scaled_image, (max(1, int(w * scan_scale)), max(1, int(h * scan_scale))), interpolation=cv2.INTER_AREA) if scan_scale < 0.99 else scaled_image
    scan_variants = [scan_img]
    # Add CLAHE grayscale variant when color saturation is noticeable (dark-on-pink / white-on-red labels)
    if len(scan_img.shape) == 3:
        hsv_s = cv2.cvtColor(scan_img, cv2.COLOR_BGR2HSV)[:, :, 1]
        if float(np.mean(hsv_s)) > 35.0:
            gray_s = cv2.cvtColor(scan_img, cv2.COLOR_BGR2GRAY)
            clahe_s = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(gray_s)
            scan_variants.append(cv2.cvtColor(clahe_s, cv2.COLOR_GRAY2BGR))

    for var_img in scan_variants:
        for hit in _run_tesseract_tsv(bin_path, lang, var_img, psm=11):
            bx1, by1, bx2, by2 = hit["bbox"]
            hindi_detections.append({
                "text": hit["text"],
                "confidence": hit["confidence"],
                "bbox": BoundingBox(
                    x_min=max(0, int(round(bx1 / scan_scale))),
                    y_min=max(0, int(round(by1 / scan_scale))),
                    x_max=min(w, int(round(bx2 / scan_scale))),
                    y_max=min(h, int(round(by2 / scan_scale))),
                ),
            })

    # Merge Devanagari blocks into existing blocks (never overwrite high-confidence English/numeric compliance text)
    for det in hindi_detections:
        cand_bb = det["bbox"]
        skip = False
        remove_idxs: list[int] = []
        for idx, ex in enumerate(merged):
            iou = _bbox_iou(cand_bb, ex.bounding_box)
            c1 = _overlap_containment(ex.bounding_box, cand_bb)
            if iou >= 0.30 or c1 >= 0.60:
                # Preserve high-conf English/digits unless it was CJK noise or low-conf garbled text
                ex_has_deva = bool(_DEVANAGARI_RE.search(ex.text))
                ex_has_cjk = bool(_CJK_RE.search(ex.text))
                if ex_has_cjk or (ex.confidence < 0.85 and not re.search(r"(?:mrp|net|mfg|exp|\d+\.\d{2})", ex.text, re.I)):
                    remove_idxs.append(idx)
                elif ex_has_deva and det["confidence"] > ex.confidence:
                    remove_idxs.append(idx)
                else:
                    skip = True
        if skip and not remove_idxs:
            continue
        for idx in sorted(set(remove_idxs), reverse=True):
            merged.pop(idx)
        merged.append(
            TextBlock(
                id=str(uuid.uuid4()),
                text=det["text"],
                confidence=det["confidence"],
                bounding_box=cand_bb,
                estimated_font_height_px=float(max(1, cand_bb.y_max - cand_bb.y_min)),
            )
        )

    return merged
