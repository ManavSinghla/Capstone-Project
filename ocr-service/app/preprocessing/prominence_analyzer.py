"""
prominence_analyzer.py - Lighting-Invariant Visual Prominence & Artifact Separation

Computes illumination-normalized visual prominence metrics in LAB color space:
  - 1/4-scale Gaussian illumination estimation & reflectance normalization:
        L_refl = L / max(20.0, L_illum)
  - Glare (L > 240 & S < 35) and shadow (L < 38) segmentation
  - Per-block local contrast, text density, visibility consistency, relative prominence
    vs. headline, and calibrated character height ratio
  - 6 separated advisory risk indicators (never classifying intentional deception):
        lowPrintedProminence, insufficientCharacterHeight, glareAffected,
        shadowAffected, poorImageResolution, uncertainVisualEvidence

Strictly depends only on numpy, cv2, and Python stdlib.
"""

from __future__ import annotations

from typing import Any, Optional

import cv2
import numpy as np

from app.preprocessing.quality_checker import (
    BLUR_THRESHOLD,
    compute_glare_shadow_masks,
    compute_local_contrast,
)


STATUTORY_FIELDS = {
    "MRP",
    "NET_QUANTITY",
    "UNIT_SALE_PRICE",
    "MFG_DATE",
    "EXPIRY_DATE",
    "MANUFACTURER",
    "COUNTRY_OF_ORIGIN",
    "GENERIC_NAME",
    "CUSTOMER_CARE",
}


def compute_illumination_normalized_l(image: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Compute raw LAB L-channel, 1/4-scale Gaussian illumination estimate L_illum,
    and reflectance-normalized uint8 L_norm from L_refl = L / max(20.0, L_illum).
    """
    if len(image.shape) == 3 and image.shape[2] >= 3:
        lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
        l_ch = lab[:, :, 0].astype(np.float32)
    else:
        l_ch = image.astype(np.float32)

    h, w = l_ch.shape[:2]
    sw = max(8, w // 4)
    sh = max(8, h // 4)
    small_l = cv2.resize(l_ch, (sw, sh), interpolation=cv2.INTER_AREA)
    k = max(3, int(min(sw, sh) // 3) | 1)
    k = min(21, k)
    l_illum_small = cv2.GaussianBlur(small_l, (k, k), 0)
    l_illum = cv2.resize(l_illum_small, (w, h), interpolation=cv2.INTER_LINEAR)

    l_refl = l_ch / np.maximum(20.0, l_illum)
    # Normalize reflectance around nominal mid-paper value 180
    l_norm = np.clip(l_refl * 180.0, 0.0, 255.0).astype(np.uint8)
    return l_ch.astype(np.uint8), l_illum.astype(np.float32), l_norm


def _visibility_consistency(gray_roi: np.ndarray) -> float:
    """
    Measure horizontal stroke-contrast consistency across 4 sub-strips of a text block.
    Returns value in [0.0, 1.0] where 1.0 = uniform visibility, lower = partial occlusion/fade.
    """
    if gray_roi.size < 32 or gray_roi.shape[1] < 16:
        return 1.0
    strips = np.array_split(gray_roi, 4, axis=1)
    contrasts = [compute_local_contrast(s) for s in strips if s.size > 0]
    if len(contrasts) < 2:
        return 1.0
    mean_c = float(np.mean(contrasts))
    if mean_c <= 1e-4:
        return 0.0
    cv_ratio = float(np.std(contrasts)) / max(0.05, mean_c)
    return round(float(max(0.0, min(1.0, 1.0 - 0.6 * cv_ratio))), 4)


def analyze_illumination_prominence(
    scaled_image: np.ndarray,
    scale_factor: float,
    text_blocks: list[Any],
    local_calibration: Optional[dict[str, Any]] = None,
    blur_score: float = 120.0,
    nominal_min_char_mm: float = 1.5,
) -> dict[str, Any]:
    """
    Perform lighting-invariant visual prominence analysis across the image and extracted blocks.
    Returns an IlluminationProminenceSummary-compatible dict with 6 separated advisory risk indicators.
    """
    sf = scale_factor if scale_factor > 0 else 1.0
    h, w = scaled_image.shape[:2]
    _, glare_mask, shadow_mask = compute_glare_shadow_masks(scaled_image)
    _, _, l_norm = compute_illumination_normalized_l(scaled_image)

    glare_pct = round(float(np.mean(glare_mask)) * 100.0, 2) if glare_mask.size > 0 else 0.0
    shadow_pct = round(float(np.mean(shadow_mask)) * 100.0, 2) if shadow_mask.size > 0 else 0.0

    font_heights = [
        float(getattr(b, "estimated_font_height_px", None) or max(1, b.bounding_box.y_max - b.bounding_box.y_min))
        for b in (text_blocks or [])
    ]
    max_font_px = max(font_heights) if font_heights else 24.0

    per_block_contrast: list[dict[str, Any]] = []
    any_low_printed = False
    any_insufficient_height = False
    any_block_glare = False
    any_block_shadow = False
    any_poor_res = blur_score < BLUR_THRESHOLD

    cal_valid = bool((local_calibration or {}).get("is_calibrated") and (local_calibration or {}).get("is_valid"))
    global_px_mm = (local_calibration or {}).get("global_px_per_mm")

    for idx, b in enumerate(text_blocks or []):
        bb = b.bounding_box
        x1 = max(0, min(w - 1, int(round(bb.x_min * sf))))
        y1 = max(0, min(h - 1, int(round(bb.y_min * sf))))
        x2 = max(x1 + 1, min(w, int(round(bb.x_max * sf))))
        y2 = max(y1 + 1, min(h, int(round(bb.y_max * sf))))

        roi_norm = l_norm[y1:y2, x1:x2]
        roi_glare = glare_mask[y1:y2, x1:x2]
        roi_shadow = shadow_mask[y1:y2, x1:x2]

        norm_contrast = compute_local_contrast(roi_norm)
        b_glare = round(float(np.mean(roi_glare)), 4) if roi_glare.size > 0 else 0.0
        b_shadow = round(float(np.mean(roi_shadow)), 4) if roi_shadow.size > 0 else 0.0
        vis_cons = _visibility_consistency(roi_norm)

        fh_px = font_heights[idx] if idx < len(font_heights) else float(bb.y_max - bb.y_min)
        rel_prom = round(min(1.0, fh_px / max(1.0, max_font_px)), 4)

        bw_orig = max(1, bb.x_max - bb.x_min)
        bh_orig = max(1, bb.y_max - bb.y_min)
        area_scaled = max(1.0, (bw_orig * bh_orig) / 100.0)
        text_density = round(min(1.0, len((b.text or "").strip()) / (area_scaled * 2.5)), 4)

        measured_mm = getattr(b, "measured_font_height_mm", None)
        height_ratio: Optional[float] = None
        if measured_mm is not None and nominal_min_char_mm > 0:
            height_ratio = round(float(measured_mm) / nominal_min_char_mm, 4)

        pred = getattr(b, "ml_prediction", None)
        is_statutory = pred in STATUTORY_FIELDS

        glare_flag = b_glare > 0.15
        shadow_flag = b_shadow > 0.20
        # Low printed prominence only flagged when NOT severely masked by glare/shadow
        low_printed_flag = (norm_contrast < 0.22 and not glare_flag and not shadow_flag) or (
            is_statutory and rel_prom < 0.28 and norm_contrast < 0.35 and not glare_flag and not shadow_flag
        )
        insuff_height_flag = bool(
            is_statutory and measured_mm is not None and float(measured_mm) < nominal_min_char_mm
        )
        poor_res_flag = bool(fh_px < 12.0)

        if is_statutory or not text_blocks:
            any_block_glare = any_block_glare or glare_flag
            any_block_shadow = any_block_shadow or shadow_flag
            any_low_printed = any_low_printed or low_printed_flag
            any_insufficient_height = any_insufficient_height or insuff_height_flag
            any_poor_res = any_poor_res or poor_res_flag

        per_block_contrast.append({
            "block_id": b.id,
            "predicted_field": pred,
            "local_contrast": norm_contrast,
            "glare_ratio": b_glare,
            "shadow_ratio": b_shadow,
            "relative_prominence_vs_headline": rel_prom,
            "calibrated_char_height_ratio": height_ratio,
            "text_density": text_density,
            "visibility_consistency": vis_cons,
            "low_printed_prominence": low_printed_flag,
        })

    if per_block_contrast:
        mean_contrast = round(
            float(np.mean([p["local_contrast"] for p in per_block_contrast])), 4
        )
    else:
        mean_contrast = compute_local_contrast(l_norm)
        if mean_contrast < 0.20 and glare_pct < 12.0 and shadow_pct < 15.0:
            any_low_printed = True

    if cal_valid and global_px_mm is not None and float(global_px_mm) < 12.0:
        # Check if 1.0mm character would be < 12px
        if float(global_px_mm) * 1.0 < 12.0:
            pass  # Scale-dependent resolution evaluated per declaration in backend; flag only if < 8 px/mm
        if float(global_px_mm) < 8.0:
            any_poor_res = True

    glare_affected = bool(glare_pct > 12.0 or any_block_glare)
    shadow_affected = bool(shadow_pct > 15.0 or any_block_shadow)
    uncertain_visual = bool(
        (not cal_valid)
        or glare_affected
        or shadow_affected
        or any_poor_res
        or not text_blocks
    )

    risk_indicators = {
        "advisoryOnly": True,
        "advisory_only": True,
        "intentionalDeceptionClassified": False,
        "lowPrintedProminence": bool(any_low_printed),
        "insufficientCharacterHeight": bool(any_insufficient_height),
        "glareAffected": glare_affected,
        "shadowAffected": shadow_affected,
        "poorImageResolution": bool(any_poor_res),
        "uncertainVisualEvidence": uncertain_visual,
    }

    return {
        "illumination_normalized": True,
        "glare_percentage": glare_pct,
        "shadow_percentage": shadow_pct,
        "mean_local_contrast": mean_contrast,
        "per_block_contrast": per_block_contrast,
        "risk_indicators": risk_indicators,
    }
