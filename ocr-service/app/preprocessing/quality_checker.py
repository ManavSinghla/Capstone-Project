"""
quality_checker.py - Image quality assessment, perceptual hashing & 4x4 region telemetry

Uses OpenCV and NumPy (no ML required) to assess:
  - Blur (Laplacian variance method)
  - Glare ratio (LAB L > 240 & HSV S < 35, or high grayscale intensity)
  - Shadow ratio (LAB L < 38)
  - Local contrast (combined Michelson & RMS contrast)
  - Fine text edge density (Canny high-frequency edge ratio for sub-minimum print detection)
  - 64-bit perceptual difference hash (dHash)
  - 4x4 RegionTelemetry grid aligned with normalized surface coordinates (u, v)
"""

from __future__ import annotations

import math
from typing import Any, Optional

import cv2
import numpy as np


BLUR_THRESHOLD = 100.0  # Laplacian variance below this -> image is blurry
GLARE_THRESHOLD = 240   # Pixel brightness above this -> considered glare
SHADOW_THRESHOLD = 38   # LAB L brightness below this -> considered shadow


def compute_blur_score(image: np.ndarray) -> float:
    """
    Compute the Laplacian variance of the image.
    Higher values = sharper image.
    Values below BLUR_THRESHOLD are considered too blurry for reliable OCR.
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def compute_glare_percentage(image: np.ndarray) -> float:
    """
    Estimate the percentage of pixels that are overexposed (glare).
    Returns a value in [0.0, 100.0].
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    total = gray.size
    bright = int(np.sum(gray > GLARE_THRESHOLD))
    return round((bright / total) * 100, 2) if total > 0 else 0.0


def compute_glare_shadow_masks(image: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Segment specular glare (L > 240 & S < 35, or grayscale > 248) and deep shadow (L < 38).
    Returns (l_channel, glare_mask_bool, shadow_mask_bool).
    """
    if len(image.shape) == 3 and image.shape[2] >= 3:
        lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        l_ch = lab[:, :, 0]
        s_ch = hsv[:, :, 1]
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        glare_mask = ((l_ch > GLARE_THRESHOLD) & (s_ch < 35)) | (gray > 248)
        shadow_mask = l_ch < SHADOW_THRESHOLD
    else:
        l_ch = image
        glare_mask = l_ch > GLARE_THRESHOLD
        shadow_mask = l_ch < SHADOW_THRESHOLD
    return l_ch, glare_mask, shadow_mask


def compute_shadow_percentage(image: np.ndarray) -> float:
    """Estimate percentage of pixels affected by deep shadow (L < 38)."""
    _, _, shadow_mask = compute_glare_shadow_masks(image)
    total = shadow_mask.size
    return round(float(np.sum(shadow_mask)) / float(total) * 100.0, 2) if total > 0 else 0.0


def compute_dhash(image: np.ndarray, hash_size: int = 8) -> str:
    """
    Compute 64-bit perceptual difference hash (dHash) using a 9x8 grayscale horizontal gradient.
    Returns a 16-character lowercase hex string.
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    if gray.size == 0:
        return "0" * 16
    resized = cv2.resize(gray, (hash_size + 1, hash_size), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = diff.flatten()
    val = 0
    for b in bits:
        val = (val << 1) | int(bool(b))
    return f"{val:016x}"


def hamming_distance_dhash(hash_a: Optional[str], hash_b: Optional[str]) -> Optional[int]:
    """Compute Hamming distance (0..64) between two 16-char hex dHash strings."""
    if not hash_a or not hash_b:
        return None
    try:
        a = int(str(hash_a).strip(), 16)
        b = int(str(hash_b).strip(), 16)
    except ValueError:
        return None
    return bin(a ^ b).count("1")


def compute_local_contrast(gray_roi: np.ndarray) -> float:
    """Compute normalized local contrast in [0.0, 1.0] blending Michelson and RMS contrast."""
    if gray_roi.size == 0:
        return 0.0
    p5, p95 = np.percentile(gray_roi, [5.0, 95.0])
    michelson = float(p95 - p5) / max(1.0, float(p95 + p5))
    rms = float(np.std(gray_roi)) / 128.0
    return round(float(max(0.0, min(1.0, 0.5 * michelson + 0.5 * rms))), 4)


def compute_region_telemetry(
    image: np.ndarray,
    scale_factor: float = 1.0,
    surface_summary: Optional[dict[str, Any]] = None,
    local_calibration: Optional[dict[str, Any]] = None,
) -> list[dict[str, Any]]:
    """
    Partition the package surface (or full image if no surface boundary) into a 4x4 grid
    and compute per-cell RegionTelemetry metrics.
    """
    sf = scale_factor if scale_factor > 0 else 1.0
    h, w = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    _, glare_mask, shadow_mask = compute_glare_shadow_masks(image)

    # Determine ROI in scaled image coordinates
    bbox_orig = (surface_summary or {}).get("surface_bbox_px")
    if bbox_orig and len(bbox_orig) == 4 and bbox_orig[2] > 10 and bbox_orig[3] > 10:
        sx = max(0, min(w - 1, int(round(bbox_orig[0] * sf))))
        sy = max(0, min(h - 1, int(round(bbox_orig[1] * sf))))
        sbw = max(4, min(w - sx, int(round(bbox_orig[2] * sf))))
        sbh = max(4, min(h - sy, int(round(bbox_orig[3] * sf))))
    else:
        sx, sy, sbw, sbh = 0, 0, w, h

    edges = cv2.Canny(gray, 60, 160)

    cal = local_calibration or {}
    cal_valid = bool(cal.get("is_calibrated") and cal.get("is_valid"))
    cal_method = str(cal.get("method") or "UNCALIBRATED")
    scale_grid = cal.get("local_px_per_mm_grid")
    angle_grid = cal.get("cell_angle_grid")
    cyl_params = cal.get("cylindrical_params") or {}
    cyl_val_grid = cyl_params.get("cell_validity_grid")
    cyl_details = {(d["row"], d["col"]): d for d in (cyl_params.get("cell_details") or []) if "row" in d and "col" in d}

    base_skew = float((surface_summary or {}).get("perspective_skew_deg") or 0.0)
    base_curv = float((surface_summary or {}).get("curvature_score") or 0.0)
    is_cyl = cal_method == "CYLINDRICAL_RECTIFICATION" or bool((surface_summary or {}).get("is_curved_surface"))

    telemetry: list[dict[str, Any]] = []
    for r in range(4):
        v_min = r / 4.0
        v_max = (r + 1) / 4.0
        y1 = max(0, min(h - 1, int(round(sy + v_min * sbh))))
        y2 = max(y1 + 1, min(h, int(round(sy + v_max * sbh))))
        for c in range(4):
            u_min = c / 4.0
            u_max = (c + 1) / 4.0
            x1 = max(0, min(w - 1, int(round(sx + u_min * sbw))))
            x2 = max(x1 + 1, min(w, int(round(sx + u_max * sbw))))

            gray_roi = gray[y1:y2, x1:x2]
            glare_roi = glare_mask[y1:y2, x1:x2]
            shadow_roi = shadow_mask[y1:y2, x1:x2]
            edge_roi = edges[y1:y2, x1:x2]

            cell_blur = round(float(cv2.Laplacian(gray_roi, cv2.CV_64F).var()), 2) if gray_roi.size > 0 else 0.0
            cell_glare = round(float(np.mean(glare_roi)), 4) if glare_roi.size > 0 else 0.0
            cell_shadow = round(float(np.mean(shadow_roi)), 4) if shadow_roi.size > 0 else 0.0
            cell_contrast = compute_local_contrast(gray_roi)
            cell_edge_density = round(float(np.mean(edge_roi > 0)), 4) if edge_roi.size > 0 else 0.0

            cell_px_per_mm: Optional[float] = None
            cell_valid_geom = True
            if cal_valid and scale_grid and len(scale_grid) == 4:
                if cyl_val_grid and len(cyl_val_grid) == 4 and not cyl_val_grid[r][c]:
                    cell_valid_geom = False
                    cell_px_per_mm = None
                else:
                    cell_px_per_mm = round(float(scale_grid[r][c]), 4)

            if angle_grid and len(angle_grid) == 4:
                persp_deg = round(float(angle_grid[r][c]), 2)
            else:
                persp_deg = round(base_skew, 2)

            if cal_method == "CYLINDRICAL_RECTIFICATION":
                detail = cyl_details.get((r, c)) or {}
                phi_deg = abs(float(detail.get("phi_limb_deg" if not cell_valid_geom else "phi_center_deg", persp_deg)))
                curv_pen = round(min(1.0, abs(math.sin(math.radians(phi_deg)))), 4)
                is_rect = bool(cell_valid_geom)
            elif cal_method in ("PLANAR_HOMOGRAPHY", "ARUCO_MARKER"):
                curv_pen = round(min(1.0, base_curv * 0.25), 4)
                is_rect = bool(cal_valid)
            else:
                curv_pen = round(min(1.0, 0.7 if is_cyl else base_curv * 0.5), 4)
                is_rect = False

            telemetry.append({
                "row": r,
                "col": c,
                "u_min": u_min,
                "v_min": v_min,
                "u_max": u_max,
                "v_max": v_max,
                "blur_score": cell_blur,
                "glare_ratio": cell_glare,
                "shadow_ratio": cell_shadow,
                "contrast_score": cell_contrast,
                "local_px_per_mm": cell_px_per_mm,
                "perspective_angle_deg": persp_deg,
                "curvature_penalty": curv_pen,
                "fine_text_edge_density": cell_edge_density,
                "is_rectified": is_rect,
            })

    return telemetry


def assess_quality(image: np.ndarray) -> dict:
    """
    Run all quality checks and return a quality report dict.

    Returns:
        {
            "blur_score": float,
            "is_blurry": bool,
            "glare_percentage": float,
            "shadow_percentage": float,
            "perceptual_hash": str,
        }
    """
    blur_score = compute_blur_score(image)
    glare_pct = compute_glare_percentage(image)
    shadow_pct = compute_shadow_percentage(image)
    dhash = compute_dhash(image)
    return {
        "blur_score": round(blur_score, 2),
        "is_blurry": blur_score < BLUR_THRESHOLD,
        "glare_percentage": glare_pct,
        "shadow_percentage": shadow_pct,
        "perceptual_hash": dhash,
    }
