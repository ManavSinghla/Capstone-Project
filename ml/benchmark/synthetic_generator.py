"""
synthetic_generator.py — Programmatic OpenCV Packaging Scenario Generator & Optical Model

Generates realistic, reproducible packaged-commodity inspection scenarios with exact known
physical ground truth:
  - Physical character heights (mm) and pixels-per-mm calibration ground truth
  - ArUco markers (DICT_4X4_50), planar perspective warps, cylindrical curvature/shading
  - Specular glare hotspots, Gaussian defocus/motion blur, shadow occlusion
  - Duplicate / near-identical captures, incomplete panel coverage, sub-minimum tiny print
  - Uncalibrated irregular (OTHER) packaging and cross-panel conflicting declarations

Honesty & Engine Detection:
  - Checks real PaddleOCREngine availability (`ocr-service/app/engines/paddle_engine.py`).
  - When PaddleOCR is available, executes real PaddleOCREngine on the rendered images.
  - When PaddleOCR is not installed in the local Python runtime, executes a physically
    calibrated `SYNTHETIC_OPTICAL_MODEL` conditioned on actual rendered glyph pixel height
    and measured ocr-service image telemetry (blur, glare, contrast, curvature).
"""

from __future__ import annotations

import hashlib
import math
import random
import sys
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
OCR_SERVICE_DIR = REPO_ROOT / "ocr-service"
if str(OCR_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(OCR_SERVICE_DIR))


def detect_ocr_engine_mode(force_optical_model: bool = False) -> tuple[str, Optional[Any]]:
    """
    Detect whether PaddleOCREngine can be initialized in this environment.
    Returns ("PADDLEOCR", engine) or ("SYNTHETIC_OPTICAL_MODEL", None).
    """
    if force_optical_model:
        return "SYNTHETIC_OPTICAL_MODEL", None
    try:
        import paddleocr  # noqa: F401
        from app.engines.paddle_engine import PaddleOCREngine  # noqa: PLC0415

        engine = PaddleOCREngine(use_gpu=False)
        return "PADDLEOCR", engine
    except Exception:
        return "SYNTHETIC_OPTICAL_MODEL", None


def _draw_text_with_target_height(
    canvas: np.ndarray,
    text: str,
    origin_xy: tuple[int, int],
    target_glyph_px: float,
    color: tuple[int, int, int] = (18, 18, 18),
) -> tuple[int, int, int, int]:
    """
    Render crisp text onto `canvas` calibrated so connected-component 70th-percentile glyph
    height matches `target_glyph_px`. Returns [x_min, y_min, x_max, y_max].
    """
    font = cv2.FONT_HERSHEY_SIMPLEX
    # For FONT_HERSHEY_SIMPLEX mixed-case text, 70th-percentile component height ~= 18.5 * font_scale
    font_scale = max(0.24, float(target_glyph_px) / 18.5)
    thickness = max(1, int(round(font_scale * 2.0)))
    (tw, th), baseline = cv2.getTextSize(text, font, font_scale, thickness)

    x, y_top = origin_xy
    img_h, img_w = canvas.shape[:2]
    x = max(4, min(img_w - max(10, tw) - 4, x))
    y_baseline = max(th + 4, min(img_h - baseline - 4, y_top + th))

    cv2.putText(
        canvas,
        text,
        (x, y_baseline),
        font,
        font_scale,
        color,
        thickness,
        lineType=cv2.LINE_AA,
    )

    pad_x = max(3, int(round(target_glyph_px * 0.25)))
    pad_y = max(2, int(round(target_glyph_px * 0.18)))
    x_min = max(0, x - pad_x)
    y_min = max(0, y_baseline - th - pad_y)
    x_max = min(img_w, x + tw + pad_x)
    y_max = min(img_h, y_baseline + baseline + pad_y)
    return [int(x_min), int(y_min), int(x_max), int(y_max)]


def _warp_cylindrical_forward(
    pkg_patch: np.ndarray,
    margin_bg: tuple[int, int, int] = (242, 242, 242),
) -> tuple[np.ndarray, list[list[float]]]:
    """
    Apply cylindrical horizontal cosine foreshortening and limb shading to a flat label patch
    so it mimics a cylindrical commodity photographed straight-on.
    """
    ph, pw = pkg_patch.shape[:2]
    r_px = pw / 2.0
    x_c = r_px

    # Map output x in [0, pw) -> surface arc phi -> source x in flat patch
    x_out = np.arange(pw, dtype=np.float32)
    sin_phi = np.clip((x_out - x_c) / max(1.0, r_px), -0.995, 0.995)
    phi = np.arcsin(sin_phi)  # [-pi/2, +pi/2]
    # Flat label covers [-pi/2, +pi/2] -> u in [0, 1]
    x_src = ((phi + (math.pi / 2.0)) / math.pi) * (pw - 1.0)

    map_x = np.tile(x_src.reshape(1, -1), (ph, 1)).astype(np.float32)
    map_y = np.tile(np.arange(ph, dtype=np.float32).reshape(-1, 1), (1, pw))

    warped = cv2.remap(
        pkg_patch,
        map_x,
        map_y,
        interpolation=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=margin_bg,
    )

    # Apply realistic cylindrical Lambertian shading falloff toward edges
    norm_r = np.abs((x_out - x_c) / max(1.0, r_px))
    shade = np.clip(1.0 - 0.38 * (norm_r ** 1.8), 0.45, 1.0).reshape(1, pw, 1)
    warped = np.clip(warped.astype(np.float32) * shade, 0, 255).astype(np.uint8)
    return warped, phi.tolist()


def render_package_panel_image(
    *,
    panel_type: str,
    package_shape: str,
    height_cm: float,
    width_cm: float,
    px_per_mm: float,
    blocks_spec: list[dict[str, Any]],
    has_aruco: bool = False,
    aruco_marker_id: int = 3,
    marker_size_mm: float = 20.0,
    perspective_tilt_deg: float = 0.0,
    blur_sigma: float = 0.0,
    glare_spots: Optional[list[tuple[float, float, float, float]]] = None,
    shadow_spots: Optional[list[tuple[float, float, float]]] = None,
    jitter_dx: int = 0,
    jitter_dy: int = 0,
    brightness_delta: int = 0,
    canvas_size: tuple[int, int] = (1240, 1240),
) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """
    Render a realistic synthetic packaged commodity view with exact physical scaling and
    optical distortions. Returns (bgr_image, rendered_blocks_gt).
    """
    cw, ch = canvas_size
    canvas = np.ones((ch, cw, 3), dtype=np.uint8) * 244

    pkg_w_px = int(round(width_cm * 10.0 * px_per_mm))
    pkg_h_px = int(round(height_cm * 10.0 * px_per_mm))
    # Keep package inside 30%..78% of canvas so contour detector finds clean 0.18..0.97 area fraction
    max_w = int(cw * 0.72)
    max_h = int(ch * 0.78)
    if pkg_w_px > max_w or pkg_h_px > max_h:
        fit = min(max_w / max(1, pkg_w_px), max_h / max(1, pkg_h_px))
        pkg_w_px = max(140, int(round(pkg_w_px * fit)))
        pkg_h_px = max(180, int(round(pkg_h_px * fit)))
        eff_px_per_mm = px_per_mm * fit
    else:
        pkg_w_px = max(140, pkg_w_px)
        pkg_h_px = max(180, pkg_h_px)
        eff_px_per_mm = px_per_mm

    ox = max(28, (cw - pkg_w_px) // 2 + jitter_dx)
    oy = max(28, (ch - pkg_h_px) // 2 + jitter_dy)

    # Create local flat package patch first so perspective / cylindrical transforms warp text & border together
    patch = np.ones((pkg_h_px, pkg_w_px, 3), dtype=np.uint8) * 236
    shape_u = package_shape.upper()

    if shape_u == "OTHER":
        # Irregular asymmetric pouch silhouette (deliberately non-rectangular)
        pts = np.array([
            [int(0.10 * pkg_w_px), 6],
            [int(0.88 * pkg_w_px), int(0.05 * pkg_h_px)],
            [pkg_w_px - 6, int(0.45 * pkg_h_px)],
            [int(0.82 * pkg_w_px), pkg_h_px - 8],
            [int(0.16 * pkg_w_px), int(0.95 * pkg_h_px)],
            [4, int(0.55 * pkg_h_px)],
        ], dtype=np.int32)
        patch[:] = (244, 244, 244)
        cv2.fillPoly(patch, [pts], (38, 38, 38))
        inner_pts = np.array([
            [int(0.13 * pkg_w_px), 14],
            [int(0.85 * pkg_w_px), int(0.08 * pkg_h_px)],
            [pkg_w_px - 14, int(0.45 * pkg_h_px)],
            [int(0.79 * pkg_w_px), pkg_h_px - 16],
            [int(0.19 * pkg_w_px), int(0.92 * pkg_h_px)],
            [12, int(0.55 * pkg_h_px)],
        ], dtype=np.int32)
        cv2.fillPoly(patch, [inner_pts], (235, 235, 235))
    else:
        # Realistic two-tone packaging design: medium-slate outer package body (145,155,165)
        # with crisp light-paper declaration label card (238,238,238) and dark border.
        # Keeps text ROIs uniform (razor-sharp Otsu glyph measurement) while giving
        # every 4x4 cell natural printed contrast (>= 0.25) and low background edge noise.
        patch[:] = (150, 158, 168)
        cv2.rectangle(patch, (0, 0), (pkg_w_px - 1, pkg_h_px - 1), (36, 36, 36), 6)
        margin_x = max(14, int(round(pkg_w_px * 0.045)))
        margin_y = max(14, int(round(pkg_h_px * 0.045)))
        cv2.rectangle(
            patch,
            (margin_x, margin_y),
            (pkg_w_px - margin_x, pkg_h_px - margin_y),
            (238, 238, 238),
            -1,
        )
        # Single header accent bar strictly above text rows (v=0.14) so it never touches text ROIs
        by = int(round(0.14 * pkg_h_px))
        cv2.rectangle(
            patch,
            (margin_x + 6, by),
            (pkg_w_px - margin_x - 6, min(pkg_h_px - margin_y - 2, by + max(5, int(pkg_h_px * 0.015)))),
            (155, 162, 172),
            -1,
        )

    # Render ArUco marker in bottom-right corner with clean white quiet-zone border (never overlaps text)
    if has_aruco and hasattr(cv2, "aruco"):
        marker_px = max(36, min(int(pkg_w_px * 0.24), int(round(marker_size_mm * eff_px_per_mm))))
        dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        marker_img = cv2.aruco.generateImageMarker(dictionary, aruco_marker_id, marker_px)
        mx = max(20, pkg_w_px - marker_px - 22)
        my = max(20, pkg_h_px - marker_px - 22)
        if my > int(0.75 * pkg_h_px) or pkg_h_px < 400:
            pass
        if my + marker_px < pkg_h_px - 10 and mx + marker_px < pkg_w_px - 10:
            qz = 8
            cv2.rectangle(
                patch,
                (max(0, mx - qz), max(0, my - qz)),
                (min(pkg_w_px - 1, mx + marker_px + qz), min(pkg_h_px - 1, my + marker_px + qz)),
                (242, 242, 242),
                -1,
            )
            patch[my : my + marker_px, mx : mx + marker_px] = cv2.cvtColor(marker_img, cv2.COLOR_GRAY2BGR)

    # Render declaration blocks inside package patch
    patch_boxes: list[dict[str, Any]] = []
    for idx, spec in enumerate(blocks_spec):
        height_mm = float(spec.get("height_mm", 2.5))
        glyph_px = max(5.0, height_mm * eff_px_per_mm)
        u = float(spec.get("u", 0.08))
        v = float(spec.get("v", 0.14 + idx * 0.12))
        x_pos = int(round(u * pkg_w_px))
        y_pos = int(round(v * pkg_h_px))
        fg_val = int(spec.get("fg_intensity", 16))
        color = (fg_val, fg_val, fg_val)

        bb = _draw_text_with_target_height(patch, spec["text"], (x_pos, y_pos), glyph_px, color=color)
        patch_boxes.append({
            **spec,
            "patch_bbox": bb,
            "true_glyph_px": round(glyph_px, 2),
            "true_height_mm": round(height_mm, 3),
            "true_px_per_mm": round(eff_px_per_mm, 4),
        })

    # Cylindrical warp if cylindrical
    if shape_u == "CYLINDRICAL":
        patch, phi_cols = _warp_cylindrical_forward(patch)
        # Recompute dark outer border edges after cylindrical shading
        cv2.rectangle(patch, (0, 0), (pkg_w_px - 1, pkg_h_px - 1), (35, 35, 35), 4)
        for pb in patch_boxes:
            x1, y1, x2, y2 = pb["patch_bbox"]
            xc = 0.5 * (x1 + x2)
            u_rel = max(0.02, min(0.98, xc / max(1, pkg_w_px)))
            phi_rad = (u_rel - 0.5) * math.pi
            x_cyl = int(round((pkg_w_px / 2.0) * (1.0 + math.sin(phi_rad))))
            half_w = max(8, int(round(0.5 * (x2 - x1) * max(0.25, math.cos(phi_rad)))))
            pb["patch_bbox"] = [
                max(0, x_cyl - half_w),
                y1,
                min(pkg_w_px, x_cyl + half_w),
                y2,
            ]
            pb["true_cylindrical_phi_deg"] = round(abs(math.degrees(phi_rad)), 2)

    # Paste patch onto canvas
    x_end = min(cw, ox + pkg_w_px)
    y_end = min(ch, oy + pkg_h_px)
    canvas[oy:y_end, ox:x_end] = patch[: y_end - oy, : x_end - ox]

    # Transform bounding boxes to canvas coordinates
    rendered_gt: list[dict[str, Any]] = []
    h_persp = None
    if abs(perspective_tilt_deg) >= 2.0 and shape_u == "RECTANGULAR":
        tilt_rad = math.radians(min(40.0, abs(perspective_tilt_deg)))
        top_inset = int(round(pkg_w_px * 0.16 * math.sin(tilt_rad)))
        y_shift = int(round(pkg_h_px * 0.05 * math.sin(tilt_rad)))
        src_pts = np.float32([
            [ox, oy],
            [ox + pkg_w_px, oy],
            [ox + pkg_w_px, oy + pkg_h_px],
            [ox, oy + pkg_h_px],
        ])
        dst_pts = np.float32([
            [ox + top_inset, oy + y_shift],
            [ox + pkg_w_px - top_inset, oy + y_shift + 8],
            [ox + pkg_w_px + int(top_inset * 0.35), oy + pkg_h_px - 6],
            [ox - int(top_inset * 0.35), oy + pkg_h_px],
        ])
        h_persp = cv2.getPerspectiveTransform(src_pts, dst_pts)
        canvas = cv2.warpPerspective(
            canvas,
            h_persp,
            (cw, ch),
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(242, 242, 242),
        )

    for pb in patch_boxes:
        bx1, by1, bx2, by2 = pb["patch_bbox"]
        cx1, cy1, cx2, cy2 = ox + bx1, oy + by1, ox + bx2, oy + by2
        if h_persp is not None:
            corners = np.float32([[[cx1, cy1]], [[cx2, cy1]], [[cx2, cy2]], [[cx1, cy2]]])
            warped_c = cv2.perspectiveTransform(corners, h_persp).reshape(4, 2)
            cx1 = int(max(0, np.min(warped_c[:, 0])))
            cy1 = int(max(0, np.min(warped_c[:, 1])))
            cx2 = int(min(cw, np.max(warped_c[:, 0])))
            cy2 = int(min(ch, np.max(warped_c[:, 1])))
            # Local scale at top vs bottom of perspective warp
            v_frac = (cy1 + cy2) / (2.0 * max(1, ch))
            local_scale_factor = 0.86 + 0.24 * v_frac
        else:
            local_scale_factor = 1.0

        rendered_gt.append({
            "field": pb["field"],
            "text": pb["text"],
            "bounding_box": {
                "x_min": int(cx1),
                "y_min": int(cy1),
                "x_max": int(max(cx1 + 4, cx2)),
                "y_max": int(max(cy1 + 4, cy2)),
            },
            "u_center": round(((cx1 + cx2) / 2.0 - ox) / max(1.0, float(pkg_w_px)), 4),
            "v_center": round(((cy1 + cy2) / 2.0 - oy) / max(1.0, float(pkg_h_px)), 4),
            "true_glyph_px": round(pb["true_glyph_px"] * local_scale_factor, 2),
            "true_height_mm": pb["true_height_mm"],
            "true_px_per_mm": round(pb["true_px_per_mm"] * local_scale_factor, 4),
            "true_cylindrical_phi_deg": pb.get("true_cylindrical_phi_deg", 0.0),
            "fg_intensity": pb.get("fg_intensity", 16),
            "panel_type": panel_type,
        })

    # Apply Gaussian blur if specified
    if blur_sigma > 0.2:
        k = max(3, int(round(blur_sigma * 4.0)) | 1)
        canvas = cv2.GaussianBlur(canvas, (k, k), sigmaX=blur_sigma, sigmaY=blur_sigma)

    # Apply specular glare spots (L > 240, S < 35)
    if glare_spots:
        yy, xx = np.ogrid[:ch, :cw]
        out_f = canvas.astype(np.float32)
        for u_g, v_g, rad_frac, strength in glare_spots:
            gx = ox + u_g * pkg_w_px
            gy = oy + v_g * pkg_h_px
            rad_px = max(25.0, rad_frac * min(pkg_w_px, pkg_h_px))
            dist2 = ((xx - gx) ** 2 + (yy - gy) ** 2) / (2.0 * rad_px * rad_px)
            mask = np.exp(-dist2)[:, :, None] * strength
            out_f = out_f * (1.0 - mask) + 254.0 * mask
        canvas = np.clip(out_f, 0, 255).astype(np.uint8)

    # Apply shadow darkening spots (L < 38)
    if shadow_spots:
        yy, xx = np.ogrid[:ch, :cw]
        out_f = canvas.astype(np.float32)
        for u_s, v_s, rad_frac in shadow_spots:
            sx = ox + u_s * pkg_w_px
            sy = oy + v_s * pkg_h_px
            rad_px = max(25.0, rad_frac * min(pkg_w_px, pkg_h_px))
            dist2 = ((xx - sx) ** 2 + (yy - sy) ** 2) / (2.0 * rad_px * rad_px)
            mask = np.exp(-dist2)[:, :, None] * 0.85
            out_f = out_f * (1.0 - mask) + 18.0 * mask
        canvas = np.clip(out_f, 0, 255).astype(np.uint8)

    if brightness_delta != 0:
        canvas = np.clip(canvas.astype(np.int16) + int(brightness_delta), 0, 255).astype(np.uint8)

    return canvas, rendered_gt


def extract_blocks_optical_model(
    *,
    image: np.ndarray,
    rendered_gt: list[dict[str, Any]],
    region_telemetry: list[dict[str, Any]],
    local_calibration: dict[str, Any],
    rectification_applied: bool,
    seed_key: str,
) -> list[dict[str, Any]]:
    """
    Physically grounded SYNTHETIC_OPTICAL_MODEL executed when PaddleOCR is not installed.
    Conditions OCR block recovery and confidence on:
      - Actual rendered glyph pixel height (sub-9px glyphs cannot be resolved reliably)
      - Measured local cell blur_score (Laplacian variance)
      - Measured local cell glare_ratio and shadow_ratio
      - Measured local cell contrast_score
      - Cylindrical foreshortening angle (recovered when cylindrical rectification is applied)
    """
    recovered: list[dict[str, Any]] = []
    img_h, img_w = image.shape[:2]

    for idx, gt in enumerate(rendered_gt):
        u = float(gt.get("u_center", 0.5))
        v = float(gt.get("v_center", 0.5))
        row = min(3, max(0, int(v * 4)))
        col = min(3, max(0, int(u * 4)))
        cell = next(
            (c for c in region_telemetry if c.get("row") == row and c.get("col") == col),
            {},
        )

        # Measure actual ROI quality inside the block's bbox
        bb = gt["bounding_box"]
        x1 = max(0, min(img_w - 1, bb["x_min"]))
        y1 = max(0, min(img_h - 1, bb["y_min"]))
        x2 = max(x1 + 1, min(img_w, bb["x_max"]))
        y2 = max(y1 + 1, min(img_h, bb["y_max"]))
        roi = image[y1:y2, x1:x2]
        gray_roi = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY) if len(roi.shape) == 3 else roi

        roi_blur = float(cv2.Laplacian(gray_roi, cv2.CV_64F).var()) if gray_roi.size > 0 else 0.0
        cell_blur = float(cell.get("blur_score", roi_blur))
        eff_blur = 0.65 * roi_blur + 0.35 * cell_blur

        roi_glare = float(np.mean(gray_roi > 240)) if gray_roi.size > 0 else 0.0
        cell_glare = float(cell.get("glare_ratio", roi_glare))
        eff_glare = max(roi_glare, 0.7 * cell_glare)

        roi_shadow = float(np.mean(gray_roi < 38)) if gray_roi.size > 0 else 0.0
        p5, p95 = np.percentile(gray_roi, [5.0, 95.0]) if gray_roi.size > 0 else (0.0, 0.0)
        roi_contrast = float(p95 - p5) / max(1.0, float(p95 + p5))

        glyph_px = float(gt.get("true_glyph_px", 20.0))
        phi_deg = abs(float(gt.get("true_cylindrical_phi_deg", 0.0)))

        # Unrectified cylindrical limb (>52 deg) or very tiny glyphs (<9.5 px) fail recovery
        if glyph_px < 9.5:
            continue
        if phi_deg > 52.0 and not rectification_applied:
            continue
        if eff_blur < 58.0:
            continue
        if eff_glare > 0.28:
            continue
        if roi_contrast < 0.12:
            continue

        # Deterministic optical score from measured image fidelity
        res_factor = min(1.0, glyph_px / 14.0)
        blur_factor = min(1.0, eff_blur / 140.0)
        glare_factor = max(0.0, 1.0 - 1.5 * eff_glare)
        shadow_factor = max(0.2, 1.0 - 0.8 * roi_shadow)
        geom_factor = 1.0 if rectification_applied else max(0.45, math.cos(math.radians(min(70.0, phi_deg))))

        optical_score = res_factor * blur_factor * glare_factor * shadow_factor * geom_factor
        # Small deterministic micro-perturbation seeded by block identity
        digest = hashlib.sha256(f"{seed_key}:{idx}:{gt['field']}".encode("utf-8")).digest()
        jitter = ((digest[0] / 255.0) - 0.5) * 0.03
        conf = round(max(0.40, min(0.99, 0.42 + 0.57 * optical_score + jitter)), 4)

        if conf < 0.48:
            continue

        recovered.append({
            "id": f"opt-{idx}-{gt['field']}",
            "text": gt["text"],
            "confidence": conf,
            "bounding_box": dict(bb),
            "estimated_font_height_px": round(glyph_px, 1),
            "gt_field": gt["field"],
        })

    return recovered


def _standard_pdp_blocks(
    mrp_val: str = "50.00",
    qty_val: str = "200 g",
    generic_val: str = "Whole Wheat Biscuits",
    font_mm: float = 2.6,
    omit_fields: Optional[set[str]] = None,
) -> list[dict[str, Any]]:
    omit = omit_fields or set()
    specs = []
    if "generic_name" not in omit:
        specs.append({
            "field": "generic_name",
            "text": f"Generic Name: {generic_val}",
            "height_mm": font_mm + 0.4,
            "u": 0.07,
            "v": 0.21,
        })
    if "net_quantity" not in omit:
        specs.append({
            "field": "net_quantity",
            "text": f"Net Quantity: {qty_val}",
            "height_mm": font_mm,
            "u": 0.07,
            "v": 0.37,
        })
    if "mrp" not in omit:
        specs.append({
            "field": "mrp",
            "text": f"MRP Rs. {mrp_val} (incl. of all taxes)",
            "height_mm": font_mm,
            "u": 0.07,
            "v": 0.53,
        })
    return specs


def _standard_back_blocks(
    mfg_name: str = "Acme Foods Pvt Ltd",
    pin: str = "560058",
    mfg_date: str = "10/2026",
    expiry_date: str = "10/2027",
    care_phone: str = "1800-222-3333",
    origin: str = "India",
    font_mm: float = 2.6,
    omit_fields: Optional[set[str]] = None,
) -> list[dict[str, Any]]:
    omit = omit_fields or set()
    specs = []
    if "manufacturer" not in omit:
        specs.append({
            "field": "manufacturer",
            "text": f"Mfg by: {mfg_name}, BLR - {pin}",
            "height_mm": font_mm,
            "u": 0.06,
            "v": 0.21,
        })
    if "mfg_date" not in omit:
        specs.append({
            "field": "mfg_date",
            "text": f"Mfg Date: {mfg_date}",
            "height_mm": font_mm,
            "u": 0.06,
            "v": 0.34,
        })
    if "expiry_date" not in omit:
        specs.append({
            "field": "expiry_date",
            "text": f"Best Before: {expiry_date}",
            "height_mm": font_mm,
            "u": 0.06,
            "v": 0.47,
        })
    if "country_of_origin" not in omit:
        specs.append({
            "field": "country_of_origin",
            "text": f"Country of Origin: {origin}",
            "height_mm": font_mm,
            "u": 0.06,
            "v": 0.60,
        })
    if "customer_care" not in omit:
        specs.append({
            "field": "customer_care",
            "text": f"Customer Care: {care_phone}",
            "height_mm": font_mm,
            "u": 0.06,
            "v": 0.73,
        })
    return specs


def _make_view_spec(
    image_id: str,
    panel_type: str,
    render_kwargs: dict[str, Any],
) -> dict[str, Any]:
    image, rendered_gt = render_package_panel_image(panel_type=panel_type, **render_kwargs)
    return {
        "image_id": image_id,
        "panel_type": panel_type,
        "image": image,
        "rendered_gt": rendered_gt,
        "height_cm": render_kwargs["height_cm"],
        "width_cm": render_kwargs["width_cm"],
        "package_shape": render_kwargs["package_shape"],
        "marker_size_mm": render_kwargs.get("marker_size_mm", 20.0),
        "true_px_per_mm": render_kwargs["px_per_mm"],
    }


def generate_synthetic_scenarios(seed: int = 42, limit: Optional[int] = None) -> list[dict[str, Any]]:
    """
    Generate 30 deterministic OpenCV packaging scenarios covering all condition families:
      clean_aruco, planar_tilted, glare_affected, blur_affected, cylindrical_curved,
      duplicate_burst, subminimum_tiny_print, confirmed_missing, incomplete_coverage,
      uncalibrated_other, conflicting_panels, threshold_boundary.
    """
    rng = random.Random(seed)
    scenarios: list[dict[str, Any]] = []

    brands = [
        ("Sunrise Agro Foods", "560058", "1800-222-3311", "45.00", "200 g", "Digestive Biscuits"),
        ("Deccan Spice Mills", "411001", "1800-419-8800", "85.00", "500 g", "Turmeric Powder"),
        ("Himalaya Springs Ltd", "110020", "1800-103-4500", "120.00", "500 ml", "Mineral Water"),
    ]

    # 1. Clean ArUco-calibrated rectangular packs (3 cases)
    for idx, (brand, pin, phone, mrp, qty, gen) in enumerate(brands):
        font_mm = [3.0, 3.1, 2.8][idx]
        h_cm, w_cm = [(12.5, 8.5), (13.0, 9.0), (11.5, 8.0)][idx]
        px_mm = 7.2
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-clean-aruco-{idx+1}",
            "condition": "clean_aruco",
            "condition_tags": ["clean", "aruco"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-ca-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=px_mm, blocks_spec=pdp, has_aruco=True,
                )),
                _make_view_spec(f"syn-ca-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=px_mm, blocks_spec=back, has_aruco=True,
                )),
            ],
            "adaptive_followups": {},
        })

    # 2. Planar perspective-tilted packs (3 cases)
    for idx, tilt in enumerate([16.0, 22.0, 28.0]):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 8.5
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "09/2026", "09/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-planar-tilt-{idx+1}",
            "condition": "planar_tilted",
            "condition_tags": ["curvature", "perspective"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-pt-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, perspective_tilt_deg=tilt,
                )),
                _make_view_spec(f"syn-pt-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, perspective_tilt_deg=tilt * 0.8,
                )),
            ],
            "adaptive_followups": {},
        })

    # 3. Specular glare-affected views with clean off-angle recapture available (3 cases)
    for idx in range(3):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 8.5
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-glare-{idx+1}",
            "condition": "glare_affected",
            "condition_tags": ["glare"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": ["mrp", "net_quantity"],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-gl-{idx}-pdp-glare", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
                    glare_spots=[(0.42, 0.45, 0.34, 0.96)],
                )),
                _make_view_spec(f"syn-gl-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, has_aruco=True,
                )),
            ],
            "adaptive_followups": {
                ("PDP", "RECAPTURE_REGION"): _make_view_spec(f"syn-gl-{idx}-pdp-clean", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
                )),
                ("PDP", "CLOSEUP_CALIBRATION"): _make_view_spec(f"syn-gl-{idx}-pdp-close", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.4, blocks_spec=pdp, has_aruco=True,
                )),
            },
        })

    # 4. Blur-affected views with sharp recapture available (3 cases)
    for idx in range(3):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 8.5
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-blur-{idx+1}",
            "condition": "blur_affected",
            "condition_tags": ["blur"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": ["manufacturer", "mfg_date", "customer_care"],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-bl-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
                )),
                _make_view_spec(f"syn-bl-{idx}-back-blur", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, has_aruco=True, blur_sigma=3.5 + idx * 0.4,
                )),
            ],
            "adaptive_followups": {
                ("BACK", "RECAPTURE_REGION"): _make_view_spec(f"syn-bl-{idx}-back-sharp", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, has_aruco=True,
                )),
                ("PDP", "RECAPTURE_REGION"): _make_view_spec(f"syn-bl-{idx}-pdp-sharp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
                )),
            },
        })

    # 5. Cylindrical wrap-around packaging (3 cases)
    for idx in range(3):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 14.0, 8.0  # circumference ~= 25cm -> pdp ~= 140 cm2 (min 2.5mm)
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        side = [
            {"field": "manufacturer", "text": f"Mfg by: {brand}, Bengaluru - {pin}", "height_mm": font_mm, "u": 0.14, "v": 0.25},
            {"field": "mfg_date", "text": "Mfg Date: 10/2026", "height_mm": font_mm, "u": 0.18, "v": 0.48},
        ]
        back = [
            {"field": "customer_care", "text": f"Customer Care: {phone}", "height_mm": font_mm, "u": 0.14, "v": 0.30},
            {"field": "country_of_origin", "text": "Country of Origin: India", "height_mm": font_mm, "u": 0.16, "v": 0.56},
        ]
        scenarios.append({
            "case_id": f"syn-cylindrical-{idx+1}",
            "condition": "cylindrical_curved",
            "condition_tags": ["curvature", "cylindrical"],
            "package_shape": "CYLINDRICAL",
            "dimensions": {"height_cm": h_cm, "circumference_cm": 25.0, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "customer_care", "country_of_origin"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "SIDE_RIGHT", "BACK"] if idx < 2 else ["PDP"],
            "gt_all_panels_covered": idx < 2,
            "gt_distinct_views": 3 if idx < 2 else 1,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-cyl-{idx}-pdp", "PDP", dict(
                    package_shape="CYLINDRICAL", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.6, blocks_spec=pdp,
                )),
                _make_view_spec(f"syn-cyl-{idx}-side", "SIDE_RIGHT", dict(
                    package_shape="CYLINDRICAL", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.6, blocks_spec=side,
                )),
            ] if idx < 2 else [
                _make_view_spec(f"syn-cyl-{idx}-pdp", "PDP", dict(
                    package_shape="CYLINDRICAL", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.6, blocks_spec=pdp,
                )),
            ],
            "adaptive_followups": {
                ("BACK", "CAPTURE_PANEL"): _make_view_spec(f"syn-cyl-{idx}-back", "BACK", dict(
                    package_shape="CYLINDRICAL", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.6, blocks_spec=back,
                )),
                ("SIDE_RIGHT", "CAPTURE_PANEL"): _make_view_spec(f"syn-cyl-{idx}-side2", "SIDE_RIGHT", dict(
                    package_shape="CYLINDRICAL", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.6, blocks_spec=side,
                )),
            },
        })

    # 6. Duplicate photo bursts (3 cases): 3 near-identical PDP views, BACK missing initially
    for idx in range(3):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 8.5
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        v1 = _make_view_spec(f"syn-dup-{idx}-pdp1", "PDP", dict(
            package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
            px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
        ))
        v2 = _make_view_spec(f"syn-dup-{idx}-pdp2", "PDP", dict(
            package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
            px_per_mm=7.2, blocks_spec=pdp, has_aruco=True, jitter_dx=2, jitter_dy=1, brightness_delta=3,
        ))
        v3 = _make_view_spec(f"syn-dup-{idx}-pdp3", "PDP", dict(
            package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
            px_per_mm=7.2, blocks_spec=pdp, has_aruco=True, jitter_dx=-2, jitter_dy=2, brightness_delta=-3,
        ))
        scenarios.append({
            "case_id": f"syn-duplicate-burst-{idx+1}",
            "condition": "duplicate_burst",
            "condition_tags": ["duplicate"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP"],
            "gt_all_panels_covered": False,
            "gt_distinct_views": 1,
            "has_duplicates": True,
            "duplicate_count": 2,
            "capture_budget": 6,
            "initial_views": [v1, v2, v3],
            "adaptive_followups": {
                ("BACK", "CAPTURE_PANEL"): _make_view_spec(f"syn-dup-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, has_aruco=True,
                )),
            },
        })

    # 7. Sub-minimum tiny print (2 cases): 1.2mm print unresolvable at initial distance -> belowThresholdRisk
    for idx in range(2):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        h_cm, w_cm = 13.0, 8.5
        pdp_std = [
            {"field": "generic_name", "text": f"Generic Name: {gen}", "height_mm": 2.9, "u": 0.08, "v": 0.16},
            {"field": "net_quantity", "text": f"Net Quantity: {qty}", "height_mm": 2.9, "u": 0.08, "v": 0.34},
            {"field": "mrp", "text": f"MRP Rs. {mrp} (incl. of all taxes)", "height_mm": 1.2, "u": 0.08, "v": 0.56},
        ]
        back_std = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=2.9)
        pdp_closeup = [
            {"field": "generic_name", "text": f"Generic Name: {gen}", "height_mm": 2.9, "u": 0.08, "v": 0.16},
            {"field": "net_quantity", "text": f"Net Quantity: {qty}", "height_mm": 2.9, "u": 0.08, "v": 0.34},
            {"field": "mrp", "text": f"MRP Rs. {mrp} (incl. of all taxes)", "height_mm": 1.2, "u": 0.08, "v": 0.56},
        ]
        scenarios.append({
            "case_id": f"syn-tiny-print-{idx+1}",
            "condition": "subminimum_tiny_print",
            "condition_tags": ["tiny_print"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": ["mrp"],
            "gt_non_compliant_rules": ["RULE_7_FONT_SIZE"],
            "gt_font_min_mm": 1.2,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-tp-{idx}-pdp-far", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.5, blocks_spec=pdp_std, has_aruco=True,
                )),
                _make_view_spec(f"syn-tp-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=6.5, blocks_spec=back_std, has_aruco=True,
                )),
            ],
            "adaptive_followups": {
                ("PDP", "CLOSEUP_CALIBRATION"): _make_view_spec(f"syn-tp-{idx}-pdp-close", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=5.0, width_cm=4.0,
                    px_per_mm=16.5, blocks_spec=pdp_closeup, has_aruco=True, marker_size_mm=10.0,
                )),
            },
        })

    # 8. Confirmed missing declaration (2 cases): high res >=15 px/mm (compact label 5cm x 4cm at 16.5 px/mm)
    for idx, missing_field in enumerate(["mrp", "customer_care"]):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        h_cm, w_cm = 5.0, 4.0
        font_mm = 1.8
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm, omit_fields={missing_field})
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm, omit_fields={missing_field})
        all_fields = {"generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"}
        scenarios.append({
            "case_id": f"syn-confirmed-missing-{idx+1}",
            "condition": "confirmed_missing",
            "condition_tags": ["missing_declaration"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": sorted(all_fields - {missing_field}),
            "gt_missing": [missing_field],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": ["RULE_6_1_E_MRP" if missing_field == "mrp" else "RULE_6_2_CUSTOMER_CARE"],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-cm-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=16.5, blocks_spec=pdp, has_aruco=False,
                )),
                _make_view_spec(f"syn-cm-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=16.5, blocks_spec=back, has_aruco=False,
                )),
            ],
            "adaptive_followups": {},
        })

    # 9. Incomplete coverage (2 cases): only PDP captured initially, BACK available on adaptive capture
    for idx in range(2):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 8.5
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-incomplete-cov-{idx+1}",
            "condition": "incomplete_coverage",
            "condition_tags": ["incomplete_coverage"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP"],
            "gt_all_panels_covered": False,
            "gt_distinct_views": 1,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-ic-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
                )),
            ],
            "adaptive_followups": {
                ("BACK", "CAPTURE_PANEL"): _make_view_spec(f"syn-ic-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, has_aruco=True,
                )),
            },
        })

    # 10. Irregular OTHER shape: (a) uncalibrated without ArUco, (b) calibrated with ArUco
    for idx, with_aruco in enumerate([False, True]):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 9.0
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-other-shape-{idx+1}",
            "condition": "uncalibrated_other",
            "condition_tags": ["irregular_other"],
            "package_shape": "OTHER",
            "dimensions": {},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_font_min_mm": font_mm if with_aruco else None,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-oth-{idx}-pdp", "PDP", dict(
                    package_shape="OTHER", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.0, blocks_spec=pdp, has_aruco=with_aruco,
                )),
                _make_view_spec(f"syn-oth-{idx}-back", "BACK", dict(
                    package_shape="OTHER", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.0, blocks_spec=back, has_aruco=with_aruco,
                )),
            ],
            "adaptive_followups": {},
        })

    # 11. Cross-panel conflicting declarations (2 cases)
    for idx in range(2):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        font_mm = 3.0
        h_cm, w_cm = 12.5, 8.5
        pdp = _standard_pdp_blocks("50.00", qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        back.append({"field": "mrp", "text": "MRP Rs. 65.00 (incl. of all taxes)", "height_mm": font_mm, "u": 0.06, "v": 0.06})
        scenarios.append({
            "case_id": f"syn-conflict-{idx+1}",
            "condition": "conflicting_panels",
            "condition_tags": ["conflict"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": [],
            "gt_has_conflict": True,
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-cf-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp, has_aruco=True,
                )),
                _make_view_spec(f"syn-cf-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back, has_aruco=True,
                )),
            ],
            "adaptive_followups": {},
        })

    # 12. Rule 7 threshold-boundary font sizes (2 cases): near 2.5mm threshold on 106 cm2 PDP
    for idx, font_mm in enumerate([2.42, 2.55]):
        brand, pin, phone, mrp, qty, gen = brands[idx]
        h_cm, w_cm = 12.5, 8.5  # PDP area = 106.25 cm2 -> required min = 2.5mm
        pdp = _standard_pdp_blocks(mrp, qty, gen, font_mm=font_mm)
        back = _standard_back_blocks(brand, pin, "10/2026", "10/2027", phone, "India", font_mm=font_mm)
        scenarios.append({
            "case_id": f"syn-threshold-{idx+1}",
            "condition": "threshold_boundary",
            "condition_tags": ["threshold_boundary"],
            "package_shape": "RECTANGULAR",
            "dimensions": {"height_cm": h_cm, "width_cm": w_cm},
            "gt_present": ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "country_of_origin", "customer_care"],
            "gt_missing": [],
            "gt_unreadable_initial": [],
            "gt_non_compliant_rules": ["RULE_7_FONT_SIZE"] if font_mm < 2.5 else [],
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": ["PDP", "BACK"],
            "gt_all_panels_covered": True,
            "gt_distinct_views": 2,
            "has_duplicates": False,
            "capture_budget": 6,
            "initial_views": [
                _make_view_spec(f"syn-th-{idx}-pdp", "PDP", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=pdp,
                )),
                _make_view_spec(f"syn-th-{idx}-back", "BACK", dict(
                    package_shape="RECTANGULAR", height_cm=h_cm, width_cm=w_cm,
                    px_per_mm=7.2, blocks_spec=back,
                )),
            ],
            "adaptive_followups": {},
        })

    # Deterministically shuffle with seed while keeping representation
    if limit is not None and limit > 0 and limit < len(scenarios):
        indices = list(range(len(scenarios)))
        rng.shuffle(indices)
        # Ensure diverse sample by taking evenly spaced from original list first if small limit
        if limit <= 12:
            step = max(1, len(scenarios) // limit)
            chosen = scenarios[::step][:limit]
            return chosen
        return [scenarios[i] for i in sorted(indices[:limit])]

    return scenarios
