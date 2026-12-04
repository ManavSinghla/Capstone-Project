"""
font_calibrator.py - Calibrated Physical Font-Size Measurement (Rule 7 Table-I)

Estimates physical character height in millimetres (mm) from packaging photographs:
  1. Stage A — Spatial Scale Calibration (pixels_per_mm):
       a) ArUco fiducial marker detection (DICT_4X4_50 / DICT_5X5_50) using known physical marker size.
       b) Physical package silhouette contour detection matched against declared package dimensions (cm).
       c) If neither fiducial marker nor verified package boundary is found, marks is_calibrated=False
          so Rule 7 safely emits NEEDS_REVIEW without fabricating physical measurements.
  2. Stage B — Connected-Component Glyph Stroke Height:
       Extracts actual character heights inside each statutory OCR bounding box (handling both
       dark-on-light and light-on-dark labels) rather than relying solely on loose box padding.
"""

from __future__ import annotations

from typing import Any, Optional
import cv2
import numpy as np

from app.preprocessing.local_calibrator import (
    calibrate_local_geometry,
    lookup_local_scale_for_bbox,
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


def detect_aruco_scale(
    gray_image: np.ndarray,
    marker_size_mm: float = 20.0,
) -> tuple[Optional[float], Optional[list[int]]]:
    """
    Detect an ArUco fiducial marker to establish exact pixels-per-mm scale.
    Compatible with both OpenCV >= 4.7 (ArucoDetector) and <= 4.6 (detectMarkers).
    Returns (pixels_per_mm, [x, y, w, h]) or (None, None).
    """
    if marker_size_mm <= 0 or not hasattr(cv2, "aruco"):
        return None, None

    try:
        aruco = cv2.aruco
        get_dict = getattr(aruco, "getPredefinedDictionary", None) or getattr(aruco, "Dictionary_get", None)
        if get_dict is None:
            return None, None

        for dict_id in (aruco.DICT_4X4_50, aruco.DICT_5X5_50):
            dictionary = get_dict(dict_id)
            if hasattr(aruco, "ArucoDetector"):
                detector = aruco.ArucoDetector(dictionary, aruco.DetectorParameters())
                corners, ids, _ = detector.detectMarkers(gray_image)
            elif hasattr(aruco, "detectMarkers"):
                params = (
                    aruco.DetectorParameters_create()
                    if hasattr(aruco, "DetectorParameters_create")
                    else aruco.DetectorParameters()
                )
                corners, ids, _ = aruco.detectMarkers(gray_image, dictionary, parameters=params)
            else:
                return None, None

            if ids is not None and len(corners) > 0:
                pts = corners[0][0]  # shape (4, 2)
                edge_lengths = [
                    float(np.linalg.norm(pts[i] - pts[(i + 1) % 4]))
                    for i in range(4)
                ]
                avg_side_px = float(np.mean(edge_lengths))
                if avg_side_px >= 8.0:
                    xs = pts[:, 0]
                    ys = pts[:, 1]
                    bbox = [
                        int(np.min(xs)),
                        int(np.min(ys)),
                        int(np.max(xs) - np.min(xs)),
                        int(np.max(ys) - np.min(ys)),
                    ]
                    return avg_side_px / marker_size_mm, bbox
    except Exception:
        return None, None

    return None, None


def detect_package_contour_scale(
    gray_image: np.ndarray,
    package_height_cm: Optional[float],
    package_width_cm: Optional[float] = None,
    package_shape: str = "RECTANGULAR",
) -> tuple[Optional[float], Optional[list[int]]]:
    """
    Detect the outer physical package silhouette contour and calibrate pixels-per-mm
    using the declared physical dimensions (in cm).
    """
    if (package_shape or "").strip().upper() == "OTHER":
        return None, None
    if package_height_cm is None or package_height_cm <= 0:
        return None, None

    img_h, img_w = gray_image.shape[:2]
    img_area = float(img_h * img_w)
    if img_area <= 0:
        return None, None

    blurred = cv2.GaussianBlur(gray_image, (5, 5), 0)
    edges = cv2.Canny(blurred, 40, 140)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, kernel, iterations=2)

    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None, None

    contours = sorted(contours, key=cv2.contourArea, reverse=True)
    height_mm = float(package_height_cm) * 10.0
    width_mm = float(package_width_cm) * 10.0 if (package_width_cm is not None and package_width_cm > 0) else None
    target_ratio = (height_mm / width_mm) if width_mm is not None else None

    for cnt in contours[:6]:
        area = cv2.contourArea(cnt)
        area_frac = area / img_area
        if area_frac < 0.18 or area_frac > 0.97:
            continue

        x, y, bw, bh = cv2.boundingRect(cnt)
        rect_area = float(max(1, bw * bh))
        rectangularity = area / rect_area
        if rectangularity < 0.68:
            continue

        # Verify aspect ratio consistency when width is declared (allow rotated orientation)
        if width_mm is not None and target_ratio is not None and bw > 0 and bh > 0:
            obs_ratio = bh / float(bw)
            direct_err = abs(obs_ratio - target_ratio) / max(obs_ratio, target_ratio)
            swapped_ratio = 1.0 / target_ratio
            swapped_err = abs(obs_ratio - swapped_ratio) / max(obs_ratio, swapped_ratio)
            if min(direct_err, swapped_err) > 0.40:
                continue

            # Pick orientation matching declared height_cm vs width_cm
            if direct_err <= swapped_err:
                px_per_mm_h = bh / height_mm
                px_per_mm_w = bw / width_mm
                px_per_mm = 0.5 * (px_per_mm_h + px_per_mm_w)
            else:
                px_per_mm = bw / height_mm
        else:
            # Cylindrical or height-only package: calibrate along vertical package axis
            px_per_mm = bh / height_mm

        if px_per_mm > 0.2:
            return px_per_mm, [x, y, bw, bh]

    return None, None


def measure_glyph_stroke_height_px(
    gray_image: np.ndarray,
    bbox: dict[str, int],
) -> float:
    """
    Measure physical character height in pixels inside an OCR bounding box using
    connected-component glyph segmentation (falls back to 0.78 * box height).
    """
    img_h, img_w = gray_image.shape[:2]
    x1 = max(0, min(img_w - 1, bbox["x_min"]))
    y1 = max(0, min(img_h - 1, bbox["y_min"]))
    x2 = max(x1 + 1, min(img_w, bbox["x_max"]))
    y2 = max(y1 + 1, min(img_h, bbox["y_max"]))

    box_h = float(y2 - y1)
    roi = gray_image[y1:y2, x1:x2]
    if roi.size == 0 or box_h < 6.0:
        return box_h

    # Try dark-on-light first, then light-on-dark if foreground coverage looks inverted
    _, bin_inv = cv2.threshold(roi, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    fg_ratio = float(np.count_nonzero(bin_inv)) / float(bin_inv.size)
    if fg_ratio > 0.55:
        binary = cv2.bitwise_not(bin_inv)
    else:
        binary = bin_inv

    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    glyph_heights: list[float] = []
    for idx in range(1, num_labels):
        cw = int(stats[idx, cv2.CC_STAT_WIDTH])
        ch = int(stats[idx, cv2.CC_STAT_HEIGHT])
        c_area = int(stats[idx, cv2.CC_STAT_AREA])
        # Filter out dust specs and full-box border lines
        if ch >= 4 and cw >= 2 and c_area >= 8 and ch <= box_h * 0.98:
            glyph_heights.append(float(ch))

    if len(glyph_heights) >= 2:
        # 70th percentile captures uppercase characters/digits without descending tails skewing low
        measured = float(np.percentile(glyph_heights, 70))
        return max(box_h * 0.45, min(box_h, measured))

    return box_h * 0.78


def _legacy_calibration_method(local_method: str) -> str:
    if local_method == "ARUCO_MARKER":
        return "ARUCO_MARKER"
    if local_method in ("PLANAR_HOMOGRAPHY", "CYLINDRICAL_RECTIFICATION", "PACKAGE_CONTOUR"):
        return "PACKAGE_CONTOUR"
    return "UNCALIBRATED"


def calibrate_and_measure_fonts(
    scaled_image: np.ndarray,
    scale_factor: float,
    text_blocks: list[Any],
    package_height_cm: Optional[float] = None,
    package_width_cm: Optional[float] = None,
    package_shape: str = "RECTANGULAR",
    reference_marker_mm: float = 20.0,
    local_calibration: Optional[dict[str, Any]] = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """
    Calibrate pixels-per-mm and compute physical glyph height (mm) for every OCR block.

    Note: text_blocks passed here are expected to already be in original unscaled coordinates,
    while scaled_image is resized by scale_factor relative to original dimensions.
    Preserves legacy `calibration_method` in {"ARUCO_MARKER", "PACKAGE_CONTOUR", "UNCALIBRATED"}
    while leveraging spatially varying local scale from `local_calibrator`.
    """
    gray = cv2.cvtColor(scaled_image, cv2.COLOR_BGR2GRAY) if len(scaled_image.shape) == 3 else scaled_image
    sf = scale_factor if scale_factor > 0 else 1.0
    sh, sw = gray.shape[:2]
    orig_w = max(1, round(sw / sf))
    orig_h = max(1, round(sh / sf))

    if local_calibration is None:
        local_calibration = calibrate_local_geometry(
            scaled_image,
            scale_factor=sf,
            package_height_cm=package_height_cm,
            package_width_cm=package_width_cm,
            package_shape=package_shape,
            reference_marker_mm=reference_marker_mm,
        )

    is_calibrated = bool(local_calibration.get("is_calibrated") and local_calibration.get("is_valid"))
    method = _legacy_calibration_method(str(local_calibration.get("method") or "UNCALIBRATED")) if is_calibrated else "UNCALIBRATED"
    px_per_mm_orig = local_calibration.get("global_px_per_mm") if is_calibrated else None
    ref_bbox_orig = local_calibration.get("reference_bbox_px") if is_calibrated else None

    per_block_updates: list[dict[str, Any]] = []
    statutory_measurements: list[dict[str, Any]] = []

    for b in text_blocks:
        # Project original bbox back onto scaled gray image for fast glyph stroke measurement
        orig_bbox = {
            "x_min": b.bounding_box.x_min,
            "y_min": b.bounding_box.y_min,
            "x_max": b.bounding_box.x_max,
            "y_max": b.bounding_box.y_max,
        }
        scaled_bbox = {
            "x_min": round(b.bounding_box.x_min * sf),
            "y_min": round(b.bounding_box.y_min * sf),
            "x_max": round(b.bounding_box.x_max * sf),
            "y_max": round(b.bounding_box.y_max * sf),
        }
        glyph_px_scaled = measure_glyph_stroke_height_px(gray, scaled_bbox)
        glyph_px_orig = round(glyph_px_scaled / sf, 1)

        height_mm: Optional[float] = None
        if is_calibrated:
            local_px_mm, cell_valid = lookup_local_scale_for_bbox(
                local_calibration, orig_bbox, orig_w, orig_h
            )
            eff_scale = local_px_mm if (cell_valid and local_px_mm) else None
            if eff_scale and eff_scale > 0:
                height_mm = round(glyph_px_orig / eff_scale, 2)

        per_block_updates.append({
            "estimated_font_height_px": glyph_px_orig,
            "measured_font_height_mm": height_mm,
        })

        ml_pred = getattr(b, "ml_prediction", None)
        ml_conf = float(getattr(b, "ml_confidence", 0.0) or 0.0)
        if height_mm is not None and ml_pred in STATUTORY_FIELDS and ml_conf >= 0.55:
            statutory_measurements.append({
                "field": ml_pred,
                "text": b.text[:60],
                "glyph_height_px": glyph_px_orig,
                "height_mm": height_mm,
            })

    min_statutory_mm: Optional[float] = None
    if is_calibrated:
        if statutory_measurements:
            min_statutory_mm = min(m["height_mm"] for m in statutory_measurements)
        elif per_block_updates:
            valid_mms = [u["measured_font_height_mm"] for u in per_block_updates if u["measured_font_height_mm"]]
            if valid_mms:
                min_statutory_mm = min(valid_mms)

    summary = {
        "is_calibrated": is_calibrated,
        "calibration_method": method,
        "pixels_per_mm": round(float(px_per_mm_orig), 3) if px_per_mm_orig else None,
        "reference_bbox_px": ref_bbox_orig,
        "min_statutory_font_mm": min_statutory_mm,
        "statutory_measurements": statutory_measurements[:12],
    }
    return per_block_updates, summary
