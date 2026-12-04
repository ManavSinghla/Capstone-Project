"""
panel_classifier.py — Automatic Package Side / Surface Classifier

Combines lightweight OpenCV visual layout signals (colorfulness, surface bounding
aspect ratio, 1D barcode horizontal stripe energy) with extracted Legal Metrology
OCR text cues to identify which physical surface of a packaged commodity an image
represents (PDP, BACK, SIDE_LEFT, SIDE_RIGHT, TOP, BOTTOM).
"""

import math
import re
from typing import Any, Optional

import cv2
import numpy as np

RE_PDP = re.compile(
    r"(mrp|max\.?\s*retail|inclusive\s*of\s*all\s*taxes|net\s*(?:wt|weight|qty|quantity|volume|vol)|usp|unit\s*sale)",
    re.IGNORECASE,
)
RE_BACK_CORE = re.compile(
    r"(manufactured\s*by|packed\s*by|marketed\s*by|customer\s*care|consumer\s*care|toll\s*free|country\s*of\s*origin|fssai|ingredients|nutritional\s*info)",
    re.IGNORECASE,
)
RE_SIDE = re.compile(
    r"(store\s*in\s*a\s*cool|storage|directions\s*for\s*use|allergen|may\s*contain|recyclable|keep\s*away|serve\s*chilled|shake\s*well)",
    re.IGNORECASE,
)
RE_TOP_LID = re.compile(
    r"(open\s*here|tear\s*here|lift\s*tab|peel\s*here|cap|press\s*down|turn\s*to\s*open)",
    re.IGNORECASE,
)
RE_BOTTOM_STAMP = re.compile(
    r"(batch\s*(?:no)?|lot\s*(?:no)?|pkd\.?|mfg\.?|exp\.?|use\s*by|best\s*before)",
    re.IGNORECASE,
)


def _compute_visual_cues(scaled_image: np.ndarray, surface_summary: dict[str, Any]) -> dict[str, float]:
    h, w = scaled_image.shape[:2]
    if scaled_image.ndim == 2:
        gray = scaled_image
        bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    elif scaled_image.shape[2] == 1:
        gray = scaled_image[:, :, 0]
        bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    else:
        bgr = scaled_image[:, :, :3]
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)

    sat_mean = float(np.mean(hsv[:, :, 1])) / 255.0
    val_std = float(np.std(gray)) / 128.0

    # 1D barcode stripe cue: high horizontal gradient vs low vertical gradient in local bands
    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    stripe_diff = np.maximum(0.0, gx - 1.8 * gy)
    barcode_score = float(np.mean(stripe_diff > 35.0))

    bbox = surface_summary.get("surface_bbox_px") or [0, 0, w, h]
    bw = max(1, int(bbox[2]))
    bh = max(1, int(bbox[3]))
    surface_aspect = float(bw) / float(bh)
    area_ratio = float(surface_summary.get("surface_area_ratio") or 1.0)

    return {
        "saturation_mean": round(sat_mean, 4),
        "contrast_std": round(val_std, 4),
        "barcode_score": round(barcode_score, 4),
        "surface_aspect": round(surface_aspect, 3),
        "area_ratio": round(area_ratio, 3),
    }


def classify_package_panel(
    scaled_image: np.ndarray,
    text_blocks: list[Any],
    surface_summary: dict[str, Any],
    declared_panel_type: str = "AUTO",
    package_shape: str = "RECTANGULAR",
) -> dict[str, Any]:
    """
    Identify package surface panel from combined OpenCV + OCR semantic cues.
    Returns detection details alongside `resolved_panel_type` (honoring manual
    panel selections when `declared_panel_type != 'AUTO'`).
    """
    visual = _compute_visual_cues(scaled_image, surface_summary)
    block_count = len(text_blocks or [])
    full_text = "\n".join(getattr(b, "text", "") or "" for b in (text_blocks or []))

    font_heights = [
        float(getattr(b, "estimated_font_height_px", 0) or 0)
        for b in (text_blocks or [])
        if (getattr(b, "estimated_font_height_px", 0) or 0) > 0
    ]
    hero_ratio = 1.0
    if len(font_heights) >= 2:
        med = float(np.median(font_heights))
        if med > 0:
            hero_ratio = max(font_heights) / med

    scores = {
        "PDP": 0.6,
        "BACK": 0.4,
        "SIDE_LEFT": 0.25,
        "TOP": 0.15,
        "BOTTOM": 0.15,
    }
    reasons: dict[str, list[str]] = {k: [] for k in scores}

    # --- 1. Semantic Legal Metrology Text Cues ---
    pdp_hits = len(RE_PDP.findall(full_text))
    back_hits = len(RE_BACK_CORE.findall(full_text))
    side_hits = len(RE_SIDE.findall(full_text))
    top_hits = len(RE_TOP_LID.findall(full_text))
    bottom_hits = len(RE_BOTTOM_STAMP.findall(full_text))

    if pdp_hits > 0:
        scores["PDP"] += min(3.2, pdp_hits * 1.15)
        reasons["PDP"].append("Primary display declarations detected (MRP / Net Quantity / USP)")
    if back_hits > 0:
        scores["BACK"] += min(4.2, back_hits * 1.1)
        reasons["BACK"].append("Statutory back-panel disclosures (Manufacturer / Care / Origin / Ingredients)")
    if side_hits > 0:
        scores["SIDE_LEFT"] += min(2.6, side_hits * 1.1)
        reasons["SIDE_LEFT"].append("Side-panel instructions / storage / nutrition cues detected")
    if top_hits > 0:
        scores["TOP"] += min(2.8, top_hits * 1.4)
        reasons["TOP"].append("Opening / lid instruction text detected")
    if bottom_hits > 0:
        if block_count <= 4 and back_hits == 0 and pdp_hits == 0:
            scores["BOTTOM"] += min(2.9, bottom_hits * 1.2)
            reasons["BOTTOM"].append("Compact batch / date stamp pattern detected")
        else:
            scores["BACK"] += 0.6

    # --- 2. OCR Layout & Hero Typography Cues ---
    if hero_ratio >= 1.55 and back_hits <= 1:
        scores["PDP"] += 1.0
        reasons["PDP"].append("Prominent hero headline typography ratio")

    if block_count >= 5 and back_hits >= 1:
        scores["BACK"] += 0.9
        reasons["BACK"].append("Dense multi-block regulatory layout")
    elif 1 <= block_count <= 3 and back_hits == 0 and pdp_hits == 0:
        scores["BOTTOM"] += 0.7
        scores["TOP"] += 0.6

    # --- 3. Visual CV Cues (Barcode, Color Saturation, Aspect Ratio) ---
    if visual["saturation_mean"] >= 0.22 and back_hits <= 1:
        scores["PDP"] += 0.75
        reasons["PDP"].append("High visual color saturation typical of front display")

    if visual["barcode_score"] >= 0.045:
        scores["BACK"] += 1.1
        scores["SIDE_LEFT"] += 0.4
        reasons["BACK"].append("High-frequency 1D barcode stripe pattern detected")

    aspect = visual["surface_aspect"]
    if package_shape != "CYLINDRICAL" and aspect < 0.56:
        scores["SIDE_LEFT"] += 1.55
        reasons["SIDE_LEFT"].append("Narrow vertical side-panel contour geometry")
    elif visual["area_ratio"] < 0.45 and 0.78 <= aspect <= 1.28 and block_count <= 4 and pdp_hits == 0 and back_hits == 0:
        scores["TOP"] += 0.95
        scores["BOTTOM"] += 0.9
        reasons["TOP"].append("Compact lid/base contour geometry")

    # Softmax probability distribution
    max_s = max(scores.values())
    exp_scores = {k: math.exp(v - max_s) for k, v in scores.items()}
    total_exp = sum(exp_scores.values()) or 1.0
    probs = {k: round(v / total_exp, 4) for k, v in exp_scores.items()}

    detected_panel = max(probs, key=lambda k: probs[k])
    confidence = float(probs[detected_panel])
    top_reasons = reasons[detected_panel] or [
        f"Best overall visual + OCR match for {detected_panel} surface"
    ]

    declared_upper = (declared_panel_type or "AUTO").strip().upper()
    resolved_panel = detected_panel if declared_upper == "AUTO" else declared_upper

    return {
        "detected_panel_type": detected_panel,
        "resolved_panel_type": resolved_panel,
        "panel_detection_confidence": round(confidence, 3),
        "panel_detection_reasons": top_reasons,
        "panel_scores": probs,
        "visual_cues": visual,
    }
