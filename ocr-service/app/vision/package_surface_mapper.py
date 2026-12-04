"""
package_surface_mapper.py - Surface Segmentation, Curvature Estimation & Normalized Coordinates

Maps uploaded package images to a normalized package-surface coordinate space (u, v in [0, 1])
and extracts compact ORB visual landmarks for cross-view geometric registration.
"""

from __future__ import annotations

import base64
from typing import Any, Optional
import cv2
import numpy as np

from app.preprocessing.quality_checker import compute_region_telemetry


def _estimate_curvature_and_skew(gray: np.ndarray, rect_box: tuple[int, int, int, int]) -> tuple[float, float]:
    """
    Estimate illumination curvature (cylindrical/pouch shading variance) and perspective skew angle.
    """
    x, y, bw, bh = rect_box
    roi = gray[max(0, y) : min(gray.shape[0], y + bh), max(0, x) : min(gray.shape[1], x + bw)]
    if roi.size < 64:
        return 0.0, 0.0

    # Horizontal column mean profile captures cylindrical/curved falloff shading
    col_profile = np.mean(roi.astype(np.float32), axis=0)
    if len(col_profile) >= 8:
        left_mean = float(np.mean(col_profile[: len(col_profile) // 4]))
        mid_mean = float(np.mean(col_profile[len(col_profile) // 3 : 2 * len(col_profile) // 3]))
        right_mean = float(np.mean(col_profile[3 * len(col_profile) // 4 :]))
        edge_avg = 0.5 * (left_mean + right_mean)
        shading_diff = abs(mid_mean - edge_avg) / max(30.0, mid_mean)
        curvature_score = round(float(min(1.0, max(0.0, shading_diff * 2.2))), 3)
    else:
        curvature_score = 0.0

    # Edge orientation skew via minAreaRect on strong edge pixels
    edges = cv2.Canny(roi, 50, 150)
    ys, xs = np.where(edges > 0)
    skew_deg = 0.0
    if len(xs) >= 25:
        pts = np.column_stack((xs, ys)).astype(np.float32)
        angle = cv2.minAreaRect(pts)[-1]
        if angle < -45:
            angle = 90 + angle
        elif angle > 45:
            angle = angle - 90
        skew_deg = round(float(abs(angle)), 2)

    return curvature_score, skew_deg


def _extract_orb_fingerprint(gray: np.ndarray, rect_box: tuple[int, int, int, int], max_kp: int = 48) -> dict[str, Any]:
    """Extract compact ORB keypoints and descriptors inside the detected surface region."""
    x, y, bw, bh = rect_box
    roi = gray[max(0, y) : min(gray.shape[0], y + bh), max(0, x) : min(gray.shape[1], x + bw)]
    if roi.size < 100 or bw < 16 or bh < 16:
        return {"keypoint_count": 0, "points_norm": [], "descriptors_b64": ""}

    orb = cv2.ORB_create(nfeatures=max_kp)
    kps, des = orb.detectAndCompute(roi, None)
    if not kps or des is None or len(kps) == 0:
        return {"keypoint_count": 0, "points_norm": [], "descriptors_b64": ""}

    # Keep normalized coordinates inside ROI
    pts = [
        [round(float(kp.pt[0]) / max(1, bw), 4), round(float(kp.pt[1]) / max(1, bh), 4)]
        for kp in kps[:max_kp]
    ]
    des_bytes = des[:max_kp].astype(np.uint8).tobytes()
    return {
        "keypoint_count": len(pts),
        "points_norm": pts,
        "descriptors_b64": base64.b64encode(des_bytes).decode("ascii"),
    }


def map_package_surface(
    scaled_image: np.ndarray,
    scale_factor: float,
    text_blocks: list[Any],
    declared_panel_type: str = "PDP",
    package_shape: str = "RECTANGULAR",
    contour_bbox_orig: Optional[list[int]] = None,
    local_calibration: Optional[dict[str, Any]] = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """
    Identify the dominant package surface, estimate curvature/skew, extract an ORB
    landmark fingerprint, and assign normalized surface coordinates (u, v) to every block.
    """
    gray = cv2.cvtColor(scaled_image, cv2.COLOR_BGR2GRAY) if len(scaled_image.shape) == 3 else scaled_image
    sf = scale_factor if scale_factor > 0 else 1.0
    sh, sw = gray.shape[:2]
    orig_w = max(1, round(sw / sf))
    orig_h = max(1, round(sh / sf))

    if contour_bbox_orig and len(contour_bbox_orig) == 4 and contour_bbox_orig[2] > 10 and contour_bbox_orig[3] > 10:
        sx, sy, sbw, sbh = [round(v * sf) for v in contour_bbox_orig]
        surface_rect_orig = contour_bbox_orig
        boundary_detected = True
    else:
        # Attempt lightweight contour extraction if not already supplied
        blurred = cv2.GaussianBlur(gray, (5, 5), 0)
        edges = cv2.Canny(blurred, 40, 140)
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
        closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, kernel, iterations=2)
        contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        best_rect = None
        img_area = float(max(1, sw * sh))
        for cnt in sorted(contours, key=cv2.contourArea, reverse=True)[:5]:
            area = cv2.contourArea(cnt)
            if 0.18 <= (area / img_area) <= 0.97:
                rx, ry, rbw, rbh = cv2.boundingRect(cnt)
                if (area / float(max(1, rbw * rbh))) >= 0.65:
                    best_rect = (rx, ry, rbw, rbh)
                    break

        if best_rect is not None:
            sx, sy, sbw, sbh = best_rect
            surface_rect_orig = [round(sx / sf), round(sy / sf), round(sbw / sf), round(sbh / sf)]
            boundary_detected = True
        else:
            sx, sy, sbw, sbh = 0, 0, sw, sh
            surface_rect_orig = [0, 0, orig_w, orig_h]
            boundary_detected = False

    ux, uy, uw, uh = surface_rect_orig
    uw = max(1, uw)
    uh = max(1, uh)

    curvature_score, skew_deg = _estimate_curvature_and_skew(gray, (sx, sy, sbw, sbh))
    is_curved = package_shape.upper() == "CYLINDRICAL" or curvature_score >= 0.35
    orb_fp = _extract_orb_fingerprint(gray, (sx, sy, sbw, sbh))

    block_updates: list[dict[str, Any]] = []
    for b in text_blocks:
        bb = b.bounding_box
        u_min = round(max(0.0, min(1.0, (bb.x_min - ux) / float(uw))), 4)
        v_min = round(max(0.0, min(1.0, (bb.y_min - uy) / float(uh))), 4)
        u_max = round(max(0.0, min(1.0, (bb.x_max - ux) / float(uw))), 4)
        v_max = round(max(0.0, min(1.0, (bb.y_max - uy) / float(uh))), 4)
        block_updates.append({
            "panel_type": declared_panel_type,
            "normalized_surface_coords": {
                "u_min": u_min,
                "v_min": v_min,
                "u_max": u_max,
                "v_max": v_max,
            },
        })

    surface_area_ratio = round((uw * uh) / float(orig_w * orig_h), 3)
    surface_summary = {
        "panel_type": declared_panel_type,
        "boundary_detected": boundary_detected,
        "surface_bbox_px": surface_rect_orig,
        "surface_area_ratio": surface_area_ratio,
        "curvature_score": curvature_score,
        "is_curved_surface": is_curved,
        "perspective_skew_deg": skew_deg,
        "orb_fingerprint": orb_fp,
    }
    if local_calibration is not None:
        surface_summary["region_telemetry"] = compute_region_telemetry(
            scaled_image,
            scale_factor=sf,
            surface_summary=surface_summary,
            local_calibration=local_calibration,
        )
    return block_updates, surface_summary
