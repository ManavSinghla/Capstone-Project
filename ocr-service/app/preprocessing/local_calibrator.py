"""
local_calibrator.py - Local Geometric Calibration & Surface Rectification

Replaces uniform global px/mm assumptions with:
  1. ArUco planar perspective homography (DICT_4X4_50 / DICT_5X5_50) + Jacobian
     determinant of H^-1 across a 4x4 grid for spatially varying local px/mm.
  2. Known-dimension planar contour homography (PLANAR_HOMOGRAPHY) via approxPolyDP
     4-corner quadrilateral matched against declared (height_cm, width_cm).
  3. Cylindrical surface rectification (CYLINDRICAL_RECTIFICATION) via inverse arc
     unwarping x_rect = R_px * arcsin((x - x_c) / R_px) for |phi| <= 58 deg,
     explicitly marking limb cells with |phi| > 58 deg as invalid.
  4. Explicit UNCALIBRATED fallback for OTHER shape or missing marker/contour,
     never fabricating physical mm measurements.

Strictly depends only on numpy, cv2, and Python stdlib.
"""

from __future__ import annotations

import math
from typing import Any, Optional

import cv2
import numpy as np


MAX_CYLINDRICAL_VALID_DEG = 58.0
ARUCO_ASPECT_MIN = 0.55
ARUCO_ASPECT_MAX = 1.85
MAX_HOMOGRAPHY_COND = 1e4
MAX_REPROJECTION_ERR_PX = 2.5
PLANAR_ASPECT_TOLERANCE = 0.35


def _order_quad_points(pts: np.ndarray) -> np.ndarray:
    """Order 4 (x, y) points consistently as [top-left, top-right, bottom-right, bottom-left]."""
    pts = np.asarray(pts, dtype=np.float32).reshape(4, 2)
    s = pts.sum(axis=1)
    diff = np.diff(pts, axis=1).reshape(-1)
    tl = pts[int(np.argmin(s))]
    br = pts[int(np.argmax(s))]
    tr = pts[int(np.argmin(diff))]
    bl = pts[int(np.argmax(diff))]
    return np.array([tl, tr, br, bl], dtype=np.float32)


def _normalized_homography_cond(src_pts: np.ndarray, dst_pts: np.ndarray) -> float:
    """Compute condition number of Hartley-normalized homography between 2D point sets."""
    def _norm_matrix(pts: np.ndarray) -> np.ndarray:
        centroid = np.mean(pts, axis=0)
        shifted = pts - centroid
        rms = float(np.sqrt(np.mean(np.sum(shifted ** 2, axis=1))))
        scale = math.sqrt(2.0) / max(1e-6, rms)
        return np.array([
            [scale, 0.0, -scale * centroid[0]],
            [0.0, scale, -scale * centroid[1]],
            [0.0, 0.0, 1.0],
        ], dtype=np.float64)

    t_src = _norm_matrix(src_pts)
    t_dst = _norm_matrix(dst_pts)
    src_h = (t_src @ np.column_stack([src_pts, np.ones(len(src_pts))]).T).T
    dst_h = (t_dst @ np.column_stack([dst_pts, np.ones(len(dst_pts))]).T).T
    h_norm, _ = cv2.findHomography(src_h[:, :2].astype(np.float32), dst_h[:, :2].astype(np.float32))
    if h_norm is None or not np.isfinite(h_norm).all():
        return float("inf")
    return float(np.linalg.cond(h_norm))


def _homography_reprojection_error(
    src_pts: np.ndarray,
    dst_pts: np.ndarray,
    h_inv: np.ndarray,
) -> float:
    """Compute RMS reprojection error in pixels when projecting dst_pts back via H^-1."""
    if h_inv is None or not np.isfinite(h_inv).all():
        return float("inf")
    dst_h = np.column_stack([dst_pts, np.ones(len(dst_pts), dtype=np.float64)])
    proj = (h_inv @ dst_h.T).T
    w = proj[:, 2:3]
    if np.any(np.abs(w) < 1e-8):
        return float("inf")
    proj_xy = proj[:, :2] / w
    errs = np.linalg.norm(proj_xy - src_pts.astype(np.float64), axis=1)
    return float(np.sqrt(np.mean(errs ** 2)))


def _jacobian_px_per_mm_at_pixel(
    h_fwd: np.ndarray,
    h_inv: np.ndarray,
    x_px: float,
    y_px: float,
) -> tuple[Optional[float], float]:
    """
    Evaluate local isotropic px/mm at pixel (x_px, y_px) via the Jacobian determinant
    of H^-1: (X_mm, Y_mm) -> (x_px, y_px).
    Also returns estimated local perspective tilt angle in degrees from Jacobian singular values.
    """
    p_mm = h_fwd @ np.array([x_px, y_px, 1.0], dtype=np.float64)
    if abs(p_mm[2]) < 1e-8:
        return None, 0.0
    x_mm = p_mm[0] / p_mm[2]
    y_mm = p_mm[1] / p_mm[2]

    m = h_inv
    u = m[0, 0] * x_mm + m[0, 1] * y_mm + m[0, 2]
    v = m[1, 0] * x_mm + m[1, 1] * y_mm + m[1, 2]
    w = m[2, 0] * x_mm + m[2, 1] * y_mm + m[2, 2]
    if abs(w) < 1e-6:
        return None, 0.0

    w2 = w * w
    j00 = (m[0, 0] * w - u * m[2, 0]) / w2
    j01 = (m[0, 1] * w - u * m[2, 1]) / w2
    j10 = (m[1, 0] * w - v * m[2, 0]) / w2
    j11 = (m[1, 1] * w - v * m[2, 1]) / w2

    jac = np.array([[j00, j01], [j10, j11]], dtype=np.float64)
    det = abs(float(np.linalg.det(jac)))
    if not math.isfinite(det) or det <= 1e-8:
        return None, 0.0

    local_scale = math.sqrt(det)
    if local_scale <= 0.05 or local_scale > 500.0:
        return None, 0.0

    sv = np.linalg.svd(jac, compute_uv=False)
    ratio = min(1.0, float(sv[1]) / max(1e-8, float(sv[0])))
    tilt_deg = math.degrees(math.acos(max(-1.0, min(1.0, ratio))))
    return local_scale, tilt_deg


def _build_homography_grid(
    h_fwd: np.ndarray,
    h_inv: np.ndarray,
    roi_bbox: tuple[int, int, int, int],
    fallback_scale: float,
) -> tuple[list[list[float]], list[list[float]], bool]:
    """Compute 4x4 local px/mm and perspective angle grids over roi_bbox = (x, y, w, h)."""
    rx, ry, rw, rh = roi_bbox
    rw = max(1, rw)
    rh = max(1, rh)
    scale_grid: list[list[float]] = []
    angle_grid: list[list[float]] = []
    all_valid = True

    for r in range(4):
        row_scales: list[float] = []
        row_angles: list[float] = []
        cy = ry + ((r + 0.5) / 4.0) * rh
        for c in range(4):
            cx = rx + ((c + 0.5) / 4.0) * rw
            loc_s, tilt = _jacobian_px_per_mm_at_pixel(h_fwd, h_inv, cx, cy)
            if loc_s is None:
                all_valid = False
                row_scales.append(round(float(fallback_scale), 4))
                row_angles.append(0.0)
            else:
                # Guard against extreme homography blow-up far outside marker plane
                clamped = max(fallback_scale * 0.25, min(fallback_scale * 4.0, loc_s))
                row_scales.append(round(float(clamped), 4))
                row_angles.append(round(float(tilt), 2))
        scale_grid.append(row_scales)
        angle_grid.append(row_angles)

    return scale_grid, angle_grid, all_valid


def _detect_aruco_markers(gray: np.ndarray) -> tuple[list[np.ndarray], list[int]]:
    """Detect ArUco markers across DICT_4X4_50 and DICT_5X5_50 (OpenCV 4.6 & 4.7+ safe)."""
    if not hasattr(cv2, "aruco"):
        return [], []
    aruco = cv2.aruco
    get_dict = getattr(aruco, "getPredefinedDictionary", None) or getattr(aruco, "Dictionary_get", None)
    if get_dict is None:
        return [], []

    for dict_id in (aruco.DICT_4X4_50, aruco.DICT_5X5_50):
        try:
            dictionary = get_dict(dict_id)
            if hasattr(aruco, "ArucoDetector"):
                detector = aruco.ArucoDetector(dictionary, aruco.DetectorParameters())
                corners, ids, _ = detector.detectMarkers(gray)
            elif hasattr(aruco, "detectMarkers"):
                params = (
                    aruco.DetectorParameters_create()
                    if hasattr(aruco, "DetectorParameters_create")
                    else aruco.DetectorParameters()
                )
                corners, ids, _ = aruco.detectMarkers(gray, dictionary, parameters=params)
            else:
                return [], []

            if ids is not None and len(corners) > 0:
                pts_list = [np.asarray(c[0], dtype=np.float32).reshape(4, 2) for c in corners]
                id_list = [int(i) for i in np.asarray(ids).reshape(-1)]
                return pts_list, id_list
        except Exception:
            continue
    return [], []


def calibrate_aruco_homography(
    gray: np.ndarray,
    marker_size_mm: float = 20.0,
    scale_factor: float = 1.0,
) -> Optional[dict[str, Any]]:
    """
    Calibrate planar homography from an ArUco fiducial marker (DICT_4X4_50 / DICT_5X5_50).
    Verifies corner aspect ratio in [0.55, 1.85], normalized condition number < 1e4,
    and reprojection error < 2.5 px.
    """
    if marker_size_mm <= 0:
        return None

    sf = scale_factor if scale_factor > 0 else 1.0
    pts_list, id_list = _detect_aruco_markers(gray)
    if not pts_list:
        return None

    pts_scaled = pts_list[0]
    pts_orig = pts_scaled / sf

    top_len = float(np.linalg.norm(pts_orig[1] - pts_orig[0]))
    right_len = float(np.linalg.norm(pts_orig[2] - pts_orig[1]))
    bot_len = float(np.linalg.norm(pts_orig[3] - pts_orig[2]))
    left_len = float(np.linalg.norm(pts_orig[0] - pts_orig[3]))
    edges = [top_len, right_len, bot_len, left_len]
    if min(edges) < 8.0:
        return None

    horiz = 0.5 * (top_len + bot_len)
    vert = 0.5 * (left_len + right_len)
    aspect_ratio = horiz / max(1e-6, vert)
    if not (ARUCO_ASPECT_MIN <= aspect_ratio <= ARUCO_ASPECT_MAX):
        return None

    l_mm = float(marker_size_mm)
    dst_mm = np.array([[0.0, 0.0], [l_mm, 0.0], [l_mm, l_mm], [0.0, l_mm]], dtype=np.float32)

    cond = _normalized_homography_cond(pts_orig, dst_mm)
    if cond >= MAX_HOMOGRAPHY_COND:
        return None

    h_fwd, _ = cv2.findHomography(pts_orig, dst_mm)
    if h_fwd is None or not np.isfinite(h_fwd).all():
        return None
    try:
        h_inv = np.linalg.inv(h_fwd)
    except np.linalg.LinAlgError:
        return None

    reproj_err = _homography_reprojection_error(pts_orig, dst_mm, h_inv)
    if reproj_err >= MAX_REPROJECTION_ERR_PX:
        return None

    sh, sw = gray.shape[:2]
    orig_w = max(1, round(sw / sf))
    orig_h = max(1, round(sh / sf))

    avg_side_orig = float(np.mean(edges))
    nominal_px_per_mm = avg_side_orig / l_mm

    marker_center = np.mean(pts_orig, axis=0)
    center_scale, _ = _jacobian_px_per_mm_at_pixel(h_fwd, h_inv, float(marker_center[0]), float(marker_center[1]))
    global_px_per_mm = float(center_scale or nominal_px_per_mm)

    scale_grid, angle_grid, grid_ok = _build_homography_grid(
        h_fwd, h_inv, (0, 0, orig_w, orig_h), global_px_per_mm
    )

    xs = pts_orig[:, 0]
    ys = pts_orig[:, 1]
    ref_bbox = [
        int(round(float(np.min(xs)))),
        int(round(float(np.min(ys)))),
        int(round(float(np.max(xs) - np.min(xs)))),
        int(round(float(np.max(ys) - np.min(ys)))),
    ]

    mean_tilt = float(np.mean(angle_grid))
    uncertainty_std_ratio = round(min(0.25, 0.03 + 0.015 * reproj_err + 0.001 * mean_tilt), 4)

    return {
        "method": "ARUCO_MARKER",
        "is_calibrated": True,
        "is_valid": bool(grid_ok and global_px_per_mm > 0.1),
        "global_px_per_mm": round(global_px_per_mm, 4),
        "local_px_per_mm_grid": scale_grid,
        "homography_matrix": [[round(float(v), 6) for v in row] for row in h_fwd.tolist()],
        "cylindrical_params": None,
        "distortion_residual_px": round(reproj_err, 4),
        "aruco_marker_ids": id_list,
        "reference_bbox_px": ref_bbox,
        "uncertainty_std_ratio": uncertainty_std_ratio,
        "fallback_reason": None,
        "cell_angle_grid": angle_grid,
        "corner_aspect_ratio": round(aspect_ratio, 4),
        "condition_number": round(cond, 2),
    }


def _find_package_contours(gray: np.ndarray) -> list[np.ndarray]:
    img_h, img_w = gray.shape[:2]
    img_area = float(max(1, img_h * img_w))
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blurred, 40, 140)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, kernel, iterations=2)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    valid = []
    for cnt in sorted(contours, key=cv2.contourArea, reverse=True)[:8]:
        area = cv2.contourArea(cnt)
        frac = area / img_area
        if 0.18 <= frac <= 0.97:
            valid.append(cnt)
    return valid


def calibrate_planar_contour_homography(
    gray: np.ndarray,
    package_height_cm: Optional[float],
    package_width_cm: Optional[float] = None,
    scale_factor: float = 1.0,
) -> Optional[dict[str, Any]]:
    """
    Calibrate planar perspective homography from a 4-corner package contour
    via cv2.approxPolyDP matched against declared (height_cm, width_cm) within
    35% aspect tolerance. Falls back to axis-aligned contour scale if 4-corner
    polygon is not crisp.
    """
    if package_height_cm is None or package_height_cm <= 0:
        return None

    sf = scale_factor if scale_factor > 0 else 1.0
    contours = _find_package_contours(gray)
    if not contours:
        return None

    height_mm = float(package_height_cm) * 10.0
    width_mm = float(package_width_cm) * 10.0 if (package_width_cm is not None and package_width_cm > 0) else None
    target_ratio = (height_mm / width_mm) if width_mm is not None else None

    # Pass 1: 4-corner approxPolyDP planar homography
    if width_mm is not None and target_ratio is not None:
        for cnt in contours[:6]:
            peri = cv2.arcLength(cnt, True)
            if peri <= 0:
                continue
            quad = None
            for eps in (0.02, 0.03, 0.04, 0.05):
                approx = cv2.approxPolyDP(cnt, eps * peri, True)
                if len(approx) == 4 and cv2.isContourConvex(approx):
                    quad = approx.reshape(4, 2).astype(np.float32)
                    break
            if quad is None:
                continue

            quad_orig = _order_quad_points(quad / sf)
            w_top = float(np.linalg.norm(quad_orig[1] - quad_orig[0]))
            w_bot = float(np.linalg.norm(quad_orig[2] - quad_orig[3]))
            h_left = float(np.linalg.norm(quad_orig[3] - quad_orig[0]))
            h_right = float(np.linalg.norm(quad_orig[2] - quad_orig[1]))
            w_px = 0.5 * (w_top + w_bot)
            h_px = 0.5 * (h_left + h_right)
            if w_px < 16.0 or h_px < 16.0:
                continue

            obs_ratio = h_px / w_px
            direct_err = abs(obs_ratio - target_ratio) / max(obs_ratio, target_ratio)
            swapped_ratio = 1.0 / target_ratio
            swapped_err = abs(obs_ratio - swapped_ratio) / max(obs_ratio, swapped_ratio)
            if min(direct_err, swapped_err) > PLANAR_ASPECT_TOLERANCE:
                continue

            if direct_err <= swapped_err:
                phys_w_mm, phys_h_mm = width_mm, height_mm
            else:
                phys_w_mm, phys_h_mm = height_mm, width_mm

            dst_mm = np.array(
                [[0.0, 0.0], [phys_w_mm, 0.0], [phys_w_mm, phys_h_mm], [0.0, phys_h_mm]],
                dtype=np.float32,
            )
            cond = _normalized_homography_cond(quad_orig, dst_mm)
            if cond >= MAX_HOMOGRAPHY_COND:
                continue

            h_fwd, _ = cv2.findHomography(quad_orig, dst_mm)
            if h_fwd is None or not np.isfinite(h_fwd).all():
                continue
            try:
                h_inv = np.linalg.inv(h_fwd)
            except np.linalg.LinAlgError:
                continue

            reproj_err = _homography_reprojection_error(quad_orig, dst_mm, h_inv)
            if reproj_err >= MAX_REPROJECTION_ERR_PX:
                continue

            x_s, y_s, bw_s, bh_s = cv2.boundingRect(cnt)
            ref_bbox = [
                int(round(x_s / sf)),
                int(round(y_s / sf)),
                int(round(bw_s / sf)),
                int(round(bh_s / sf)),
            ]
            nom_scale = 0.5 * ((h_px / phys_h_mm) + (w_px / phys_w_mm))
            if nom_scale <= 0.2:
                continue

            center = np.mean(quad_orig, axis=0)
            c_scale, _ = _jacobian_px_per_mm_at_pixel(h_fwd, h_inv, float(center[0]), float(center[1]))
            global_scale = float(c_scale or nom_scale)

            scale_grid, angle_grid, grid_ok = _build_homography_grid(
                h_fwd, h_inv, tuple(ref_bbox), global_scale
            )
            mean_tilt = float(np.mean(angle_grid))
            uncertainty_std_ratio = round(min(0.25, 0.06 + 0.015 * reproj_err + 0.002 * mean_tilt), 4)

            return {
                "method": "PLANAR_HOMOGRAPHY",
                "is_calibrated": True,
                "is_valid": bool(grid_ok and global_scale > 0.2),
                "global_px_per_mm": round(global_scale, 4),
                "local_px_per_mm_grid": scale_grid,
                "homography_matrix": [[round(float(v), 6) for v in row] for row in h_fwd.tolist()],
                "cylindrical_params": None,
                "distortion_residual_px": round(reproj_err, 4),
                "aruco_marker_ids": [],
                "reference_bbox_px": ref_bbox,
                "uncertainty_std_ratio": uncertainty_std_ratio,
                "fallback_reason": None,
                "cell_angle_grid": angle_grid,
                "quad_corners_px": [[round(float(c[0]), 1), round(float(c[1]), 1)] for c in quad_orig],
                "target_dimensions_mm": [round(phys_w_mm, 2), round(phys_h_mm, 2)],
            }

    # Pass 2: Rectangular bounding-contour fallback (PACKAGE_CONTOUR)
    for cnt in contours[:6]:
        area = cv2.contourArea(cnt)
        x_s, y_s, bw_s, bh_s = cv2.boundingRect(cnt)
        rectangularity = area / float(max(1, bw_s * bh_s))
        if rectangularity < 0.68:
            continue

        bw = bw_s / sf
        bh = bh_s / sf
        if width_mm is not None and target_ratio is not None and bw > 0 and bh > 0:
            obs_ratio = bh / bw
            direct_err = abs(obs_ratio - target_ratio) / max(obs_ratio, target_ratio)
            swapped_err = abs(obs_ratio - (1.0 / target_ratio)) / max(obs_ratio, 1.0 / target_ratio)
            if min(direct_err, swapped_err) > 0.40:
                continue
            if direct_err <= swapped_err:
                px_per_mm = 0.5 * ((bh / height_mm) + (bw / width_mm))
            else:
                px_per_mm = bw / height_mm
        else:
            px_per_mm = bh / height_mm

        if px_per_mm > 0.2:
            grid = [[round(float(px_per_mm), 4) for _ in range(4)] for _ in range(4)]
            angle_grid = [[0.0 for _ in range(4)] for _ in range(4)]
            return {
                "method": "PACKAGE_CONTOUR",
                "is_calibrated": True,
                "is_valid": True,
                "global_px_per_mm": round(float(px_per_mm), 4),
                "local_px_per_mm_grid": grid,
                "homography_matrix": None,
                "cylindrical_params": None,
                "distortion_residual_px": 0.0,
                "aruco_marker_ids": [],
                "reference_bbox_px": [
                    int(round(x_s / sf)),
                    int(round(y_s / sf)),
                    int(round(bw_s / sf)),
                    int(round(bh_s / sf)),
                ],
                "uncertainty_std_ratio": 0.14,
                "fallback_reason": None,
                "cell_angle_grid": angle_grid,
            }

    return None


def calibrate_cylindrical_surface(
    gray: np.ndarray,
    package_height_cm: Optional[float],
    scale_factor: float = 1.0,
) -> Optional[dict[str, Any]]:
    """
    Calibrate a cylindrical package silhouette using vertical axis scale
    s_y = bh / (10 * height_cm) and radius R_px = bw / 2.
    Evaluates cylindrical azimuth phi = arcsin((x - x_c) / R_px) across the 4x4 grid,
    marking cells whose limb angle exceeds 58 degrees as is_valid = False
    ('high_curvature_distortion').
    """
    if package_height_cm is None or package_height_cm <= 0:
        return None

    sf = scale_factor if scale_factor > 0 else 1.0
    contours = _find_package_contours(gray)
    if not contours:
        return None

    height_mm = float(package_height_cm) * 10.0

    for cnt in contours[:6]:
        area = cv2.contourArea(cnt)
        x_s, y_s, bw_s, bh_s = cv2.boundingRect(cnt)
        rectangularity = area / float(max(1, bw_s * bh_s))
        if rectangularity < 0.65:
            continue

        x = float(x_s) / sf
        y = float(y_s) / sf
        bw = float(bw_s) / sf
        bh = float(bh_s) / sf
        if bw < 16.0 or bh < 16.0:
            continue

        s_y = bh / height_mm
        if s_y <= 0.2:
            continue

        r_px = bw / 2.0
        x_c = x + r_px

        scale_grid: list[list[float]] = []
        angle_grid: list[list[float]] = []
        validity_grid: list[list[bool]] = []
        cell_details: list[dict[str, Any]] = []

        for r in range(4):
            row_scales: list[float] = []
            row_angles: list[float] = []
            row_valid: list[bool] = []
            for c in range(4):
                u_min = c / 4.0
                u_max = (c + 1) / 4.0
                u_center = 0.5 * (u_min + u_max)
                # Limb-side representative point within the cell (outer 25% towards cylinder edge)
                if u_center < 0.5:
                    u_limb = u_min + 0.25 * (u_max - u_min)
                else:
                    u_limb = u_max - 0.25 * (u_max - u_min)

                sin_center = max(-0.999, min(0.999, 2.0 * u_center - 1.0))
                phi_center_deg = math.degrees(math.asin(sin_center))

                sin_limb = max(-0.999, min(0.999, 2.0 * u_limb - 1.0))
                phi_limb_deg = math.degrees(math.asin(sin_limb))

                cell_is_valid = abs(phi_limb_deg) <= MAX_CYLINDRICAL_VALID_DEG
                cos_phi = max(0.15, math.cos(math.radians(phi_center_deg)))
                # Effective isotropic local scale combines vertical s_y and foreshortened horizontal s_y * cos(phi)
                local_scale = s_y * math.sqrt(cos_phi)

                rep_angle = round(abs(phi_limb_deg) if not cell_is_valid else abs(phi_center_deg), 2)
                row_scales.append(round(float(local_scale), 4))
                row_angles.append(rep_angle)
                row_valid.append(cell_is_valid)
                cell_details.append({
                    "row": r,
                    "col": c,
                    "phi_center_deg": round(phi_center_deg, 2),
                    "phi_limb_deg": round(phi_limb_deg, 2),
                    "is_valid": cell_is_valid,
                    "invalid_reason": None if cell_is_valid else "high_curvature_distortion",
                })

            scale_grid.append(row_scales)
            angle_grid.append(row_angles)
            validity_grid.append(row_valid)

        ref_bbox = [int(round(x)), int(round(y)), int(round(bw)), int(round(bh))]
        cyl_params = {
            "radius_px": round(r_px, 2),
            "center_x_px": round(x_c, 2),
            "vertical_px_per_mm": round(s_y, 4),
            "max_valid_angle_deg": MAX_CYLINDRICAL_VALID_DEG,
            "bbox_px": ref_bbox,
            "cell_validity_grid": validity_grid,
            "cell_details": cell_details,
        }

        return {
            "method": "CYLINDRICAL_RECTIFICATION",
            "is_calibrated": True,
            "is_valid": True,
            "global_px_per_mm": round(float(s_y), 4),
            "local_px_per_mm_grid": scale_grid,
            "homography_matrix": None,
            "cylindrical_params": cyl_params,
            "distortion_residual_px": round(float(r_px * (1.0 - math.cos(math.radians(30.0)))), 3),
            "aruco_marker_ids": [],
            "reference_bbox_px": ref_bbox,
            "uncertainty_std_ratio": 0.12,
            "fallback_reason": None,
            "cell_angle_grid": angle_grid,
        }

    return None


def uncalibrated_fallback(reason: str) -> dict[str, Any]:
    """Explicit uncalibrated payload with zero fabricated mm measurements."""
    return {
        "method": "UNCALIBRATED",
        "is_calibrated": False,
        "is_valid": False,
        "global_px_per_mm": None,
        "local_px_per_mm_grid": None,
        "homography_matrix": None,
        "cylindrical_params": None,
        "distortion_residual_px": None,
        "aruco_marker_ids": [],
        "reference_bbox_px": None,
        "uncertainty_std_ratio": None,
        "fallback_reason": reason,
    }


def _attach_intrinsics_metadata(
    cal: dict[str, Any],
    gray_image: np.ndarray,
    undistort_meta: dict[str, Any],
    camera_intrinsics: Optional[dict[str, Any]],
) -> dict[str, Any]:
    """Attach camera intrinsic calibration and plumb-line distortion residuals cleanly."""
    from app.preprocessing.camera_intrinsics import estimate_plumbline_radial_distortion

    plumb = estimate_plumbline_radial_distortion(gray_image)
    out = dict(cal)
    intr_ok = bool(undistort_meta.get("undistortion_applied"))
    out["intrinsics_calibrated"] = intr_ok
    out["intrinsics_rms_px"] = (
        (camera_intrinsics or {}).get("rms_reprojection_error_px") if intr_ok else None
    )
    out["distortion_coefficients"] = (
        undistort_meta.get("distortion_coefficients") if intr_ok else None
    )
    out["plumbline_distortion_residual_px"] = plumb["plumbline_residual_px"]
    return out


def calibrate_local_geometry(
    image: np.ndarray,
    scale_factor: float = 1.0,
    package_height_cm: Optional[float] = None,
    package_width_cm: Optional[float] = None,
    package_shape: str = "RECTANGULAR",
    reference_marker_mm: float = 20.0,
    camera_intrinsics: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """
    Run full local geometric calibration pipeline:
      0. Optional Brown-Conrady camera lens undistortion when camera intrinsics are provided
      1. ArUco planar homography (unless invalid/missing)
      2. For OTHER shape without ArUco -> explicit UNCALIBRATED fallback
      3. For CYLINDRICAL -> cylindrical surface rectification calibration
      4. For RECTANGULAR -> 4-corner planar homography (or rectangular contour fallback)
      5. Otherwise -> explicit UNCALIBRATED fallback
    """
    work_img = image
    undistort_meta: dict[str, Any] = {"undistortion_applied": False}
    if camera_intrinsics:
        if camera_intrinsics.get("already_undistorted"):
            undistort_meta = {
                "undistortion_applied": True,
                "distortion_coefficients": camera_intrinsics.get("distortion_coefficients"),
            }
        else:
            from app.preprocessing.camera_intrinsics import undistort_image_with_intrinsics

            work_img, undistort_meta = undistort_image_with_intrinsics(image, camera_intrinsics)

    gray = cv2.cvtColor(work_img, cv2.COLOR_BGR2GRAY) if len(work_img.shape) == 3 else work_img
    shape_upper = (package_shape or "RECTANGULAR").strip().upper()

    aruco_cal = calibrate_aruco_homography(
        gray, marker_size_mm=reference_marker_mm, scale_factor=scale_factor
    )
    if aruco_cal is not None and aruco_cal.get("is_valid"):
        return _attach_intrinsics_metadata(aruco_cal, gray, undistort_meta, camera_intrinsics)

    if shape_upper == "OTHER":
        return _attach_intrinsics_metadata(
            uncalibrated_fallback(
                "Irregular package shape (OTHER) without a valid fiducial ArUco marker cannot be geometrically calibrated."
            ),
            gray,
            undistort_meta,
            camera_intrinsics,
        )

    if shape_upper == "CYLINDRICAL":
        cyl_cal = calibrate_cylindrical_surface(
            gray, package_height_cm=package_height_cm, scale_factor=scale_factor
        )
        if cyl_cal is not None:
            return _attach_intrinsics_metadata(cyl_cal, gray, undistort_meta, camera_intrinsics)
        return _attach_intrinsics_metadata(
            uncalibrated_fallback(
                "No ArUco marker detected and cylindrical silhouette or package_height_cm could not be verified."
            ),
            gray,
            undistort_meta,
            camera_intrinsics,
        )

    planar_cal = calibrate_planar_contour_homography(
        gray,
        package_height_cm=package_height_cm,
        package_width_cm=package_width_cm,
        scale_factor=scale_factor,
    )
    if planar_cal is not None:
        return _attach_intrinsics_metadata(planar_cal, gray, undistort_meta, camera_intrinsics)

    return _attach_intrinsics_metadata(
        uncalibrated_fallback(
            "No valid ArUco fiducial marker or dimension-matched package contour detected."
        ),
        gray,
        undistort_meta,
        camera_intrinsics,
    )


def rectify_cylindrical_surface(
    image: np.ndarray,
    cylindrical_params: dict[str, Any],
    scale_factor: float = 1.0,
) -> tuple[np.ndarray, bool]:
    """
    Unwarp a cylindrical surface via inverse cylindrical arc mapping:
      x_rect = R_px * arcsin((x - x_c) / R_px) for |phi| <= 58 deg.
    Pixels with |phi| > 58 deg are excluded (left zeroed outside the valid arc).
    """
    bbox = cylindrical_params.get("bbox_px")
    if not bbox or len(bbox) != 4:
        return image, False

    sf = scale_factor if scale_factor > 0 else 1.0
    x = float(bbox[0]) * sf
    y = float(bbox[1]) * sf
    bw = float(bbox[2]) * sf
    bh = float(bbox[3]) * sf
    if bw < 16.0 or bh < 16.0:
        return image, False

    r_px = bw / 2.0
    x_c = x + r_px
    max_phi = math.radians(float(cylindrical_params.get("max_valid_angle_deg", MAX_CYLINDRICAL_VALID_DEG)))
    max_arc = r_px * max_phi

    out_w = max(16, int(round(2.0 * max_arc)))
    out_h = max(16, int(round(bh)))

    u_rect = np.arange(out_w, dtype=np.float32)
    x_rect = u_rect - np.float32(max_arc)  # in [-R_px * max_phi, +R_px * max_phi]
    phi = x_rect / np.float32(r_px)
    x_src_1d = np.float32(x_c) + np.float32(r_px) * np.sin(phi)

    map_x = np.tile(x_src_1d.reshape(1, -1), (out_h, 1))
    y_src_1d = np.linspace(y, y + bh - 1.0, out_h, dtype=np.float32)
    map_y = np.tile(y_src_1d.reshape(-1, 1), (1, out_w))

    rectified = cv2.remap(
        image,
        map_x,
        map_y,
        interpolation=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
    )
    return rectified, True


def rectify_planar_surface(
    image: np.ndarray,
    local_calibration: dict[str, Any],
    scale_factor: float = 1.0,
) -> tuple[np.ndarray, bool]:
    """
    Perspective-rectify a planar surface calibrated via PLANAR_HOMOGRAPHY.
    """
    h_list = local_calibration.get("homography_matrix")
    target_dims = local_calibration.get("target_dimensions_mm")
    if not h_list or not target_dims:
        return image, False

    sf = scale_factor if scale_factor > 0 else 1.0
    h_fwd_orig = np.array(h_list, dtype=np.float64)
    # Map from scaled image coords -> original coords -> mm -> output pixels
    scale_mat = np.diag([1.0 / sf, 1.0 / sf, 1.0])
    w_mm, h_mm = float(target_dims[0]), float(target_dims[1])
    px_per_mm = float(local_calibration.get("global_px_per_mm") or 4.0)
    out_w = max(32, min(1280, int(round(w_mm * px_per_mm))))
    out_h = max(32, min(1280, int(round(h_mm * px_per_mm))))
    sx_out = out_w / max(1e-6, w_mm)
    sy_out = out_h / max(1e-6, h_mm)
    out_mat = np.diag([sx_out, sy_out, 1.0])

    warp_m = out_mat @ h_fwd_orig @ scale_mat
    rectified = cv2.warpPerspective(
        image,
        warp_m,
        (out_w, out_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )
    return rectified, True


def rectify_surface_if_applicable(
    image: np.ndarray,
    local_calibration: dict[str, Any],
    scale_factor: float = 1.0,
) -> tuple[np.ndarray, bool]:
    """Dispatch surface rectification according to calibration method."""
    if not local_calibration or not local_calibration.get("is_valid"):
        return image, False
    method = local_calibration.get("method")
    if method == "CYLINDRICAL_RECTIFICATION" and local_calibration.get("cylindrical_params"):
        return rectify_cylindrical_surface(image, local_calibration["cylindrical_params"], scale_factor=scale_factor)
    if method == "PLANAR_HOMOGRAPHY" and local_calibration.get("target_dimensions_mm"):
        return rectify_planar_surface(image, local_calibration, scale_factor=scale_factor)
    return image, False


def to_local_calibration_summary_dict(cal: dict[str, Any]) -> dict[str, Any]:
    """Strip internal helper keys and return a dict matching LocalCalibrationSummary schema."""
    return {
        "method": cal.get("method", "UNCALIBRATED"),
        "is_calibrated": bool(cal.get("is_calibrated", False)),
        "is_valid": bool(cal.get("is_valid", False)),
        "global_px_per_mm": cal.get("global_px_per_mm"),
        "local_px_per_mm_grid": cal.get("local_px_per_mm_grid"),
        "homography_matrix": cal.get("homography_matrix"),
        "cylindrical_params": cal.get("cylindrical_params"),
        "distortion_residual_px": cal.get("distortion_residual_px"),
        "aruco_marker_ids": cal.get("aruco_marker_ids") or [],
        "reference_bbox_px": cal.get("reference_bbox_px"),
        "uncertainty_std_ratio": cal.get("uncertainty_std_ratio"),
        "fallback_reason": cal.get("fallback_reason"),
        "intrinsics_calibrated": bool(cal.get("intrinsics_calibrated", False)),
        "intrinsics_rms_px": cal.get("intrinsics_rms_px"),
        "distortion_coefficients": cal.get("distortion_coefficients"),
        "plumbline_distortion_residual_px": cal.get("plumbline_distortion_residual_px"),
    }


def lookup_local_scale_for_bbox(
    local_calibration: Optional[dict[str, Any]],
    bbox_orig: dict[str, int],
    image_width: int,
    image_height: int,
) -> tuple[Optional[float], bool]:
    """
    Look up the local px/mm scale (and cell validity) at the center of bbox_orig.
    Returns (px_per_mm, is_valid_cell).
    """
    if not local_calibration or not local_calibration.get("is_calibrated") or not local_calibration.get("is_valid"):
        return None, False

    grid = local_calibration.get("local_px_per_mm_grid")
    global_scale = local_calibration.get("global_px_per_mm")
    if not grid or len(grid) != 4:
        return (float(global_scale), True) if global_scale else (None, False)

    cx = 0.5 * (bbox_orig["x_min"] + bbox_orig["x_max"])
    cy = 0.5 * (bbox_orig["y_min"] + bbox_orig["y_max"])

    ref_bbox = local_calibration.get("reference_bbox_px")
    if local_calibration.get("method") in ("PLANAR_HOMOGRAPHY", "CYLINDRICAL_RECTIFICATION") and ref_bbox and len(ref_bbox) == 4:
        rx, ry, rw, rh = ref_bbox
        u = max(0.0, min(0.9999, (cx - rx) / float(max(1, rw))))
        v = max(0.0, min(0.9999, (cy - ry) / float(max(1, rh))))
    else:
        u = max(0.0, min(0.9999, cx / float(max(1, image_width))))
        v = max(0.0, min(0.9999, cy / float(max(1, image_height))))

    col = min(3, max(0, int(u * 4.0)))
    row = min(3, max(0, int(v * 4.0)))

    cyl = local_calibration.get("cylindrical_params") or {}
    val_grid = cyl.get("cell_validity_grid")
    if val_grid and len(val_grid) == 4 and not val_grid[row][col]:
        return None, False

    return float(grid[row][col]), True
