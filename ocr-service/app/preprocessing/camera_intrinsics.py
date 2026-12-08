"""
Camera Intrinsic Calibration & Brown-Conrady Lens Distortion Correction.

Provides:
  1. Multi-view planar chessboard intrinsic calibration (`cv2.calibrateCamera`) ->
     3x3 intrinsic matrix K = [[fx, 0, cx], [0, fy, cy], [0, 0, 1]],
     5-parameter Brown-Conrady distortion vector D = [k1, k2, p1, p2, k3],
     and sub-pixel RMS reprojection error.
  2. Resolution-aware image undistortion via `cv2.getOptimalNewCameraMatrix`,
     `cv2.initUndistortRectifyMap`, and `cv2.remap`, preserving accurate
     rectilinear geometry prior to planar homography or cylindrical unwrapping.
  3. Plumb-line straightness residual estimation when explicit camera intrinsics
     are absent, flagging suspected wide-angle barrel/pincushion distortion cleanly.
"""

from __future__ import annotations

import math
from typing import Any, Optional, Sequence

import cv2
import numpy as np


def calibrate_camera_from_chessboards(
    images: Sequence[np.ndarray],
    pattern_size: tuple[int, int] = (9, 6),
    square_size_mm: float = 20.0,
) -> dict[str, Any]:
    """
    Calibrate camera intrinsic matrix K and Brown-Conrady distortion coefficients
    from multiple chessboard images.

    Args:
        images: Sequence of BGR/grayscale numpy arrays showing a planar chessboard
                from distinct orientations/tilts (>= 3 valid views required).
        pattern_size: Inner corner grid dimensions (cols, rows), default (9, 6).
        square_size_mm: Physical side length of one chessboard square in mm.

    Returns:
        Calibration dictionary with `is_calibrated`, `camera_matrix`,
        `distortion_coefficients`, `image_size`, `rms_reprojection_error_px`,
        and `per_view_errors_px`.
    """
    if not images:
        return {
            "is_calibrated": False,
            "error": "No calibration images provided.",
            "views_submitted": 0,
            "views_used": 0,
        }

    cols, rows = int(pattern_size[0]), int(pattern_size[1])
    if cols < 3 or rows < 3 or square_size_mm <= 0:
        return {
            "is_calibrated": False,
            "error": "Invalid chessboard pattern_size or square_size_mm.",
            "views_submitted": len(images),
            "views_used": 0,
        }

    objp = np.zeros((cols * rows, 3), np.float32)
    objp[:, :2] = np.mgrid[0:cols, 0:rows].T.reshape(-1, 2) * float(square_size_mm)

    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.001)
    cb_flags = cv2.CALIB_CB_ADAPTIVE_THRESH | cv2.CALIB_CB_NORMALIZE_IMAGE

    obj_points: list[np.ndarray] = []
    img_points: list[np.ndarray] = []
    img_size: Optional[tuple[int, int]] = None

    for img in images:
        if img is None or img.size == 0:
            continue
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if len(img.shape) == 3 else img
        h, w = gray.shape[:2]
        if img_size is None:
            img_size = (w, h)
        elif img_size != (w, h):
            gray = cv2.resize(gray, img_size, interpolation=cv2.INTER_AREA)

        found, corners = cv2.findChessboardCorners(gray, (cols, rows), flags=cb_flags)
        if not found or corners is None:
            continue

        refined = cv2.cornerSubPix(gray, corners, (11, 11), (-1, -1), criteria)
        obj_points.append(objp.copy())
        img_points.append(refined)

    if len(obj_points) < 3 or img_size is None:
        return {
            "is_calibrated": False,
            "error": f"Insufficient valid chessboard views detected ({len(obj_points)}/3 minimum).",
            "views_submitted": len(images),
            "views_used": len(obj_points),
        }

    calib_flags = cv2.CALIB_FIX_K3 if len(obj_points) < 10 else 0
    rms, camera_matrix, dist_coeffs, rvecs, tvecs = cv2.calibrateCamera(
        obj_points, img_points, img_size, None, None, flags=calib_flags
    )

    per_view_errors: list[float] = []
    for i in range(len(obj_points)):
        proj, _ = cv2.projectPoints(obj_points[i], rvecs[i], tvecs[i], camera_matrix, dist_coeffs)
        err = float(cv2.norm(img_points[i], proj, cv2.NORM_L2) / math.sqrt(len(proj)))
        per_view_errors.append(round(err, 4))

    dist_flat = [round(float(v), 6) for v in dist_coeffs.ravel()[:5]]
    while len(dist_flat) < 5:
        dist_flat.append(0.0)

    return {
        "is_calibrated": True,
        "camera_matrix": [[round(float(v), 4) for v in row] for row in camera_matrix],
        "distortion_coefficients": dist_flat,
        "image_size": [int(img_size[0]), int(img_size[1])],
        "rms_reprojection_error_px": round(float(rms), 4),
        "mean_view_error_px": round(float(np.mean(per_view_errors)), 4),
        "per_view_errors_px": per_view_errors,
        "views_submitted": len(images),
        "views_used": len(obj_points),
        "pattern_size": [cols, rows],
        "square_size_mm": float(square_size_mm),
    }


def _scale_camera_matrix_to_image(
    camera_matrix: np.ndarray,
    calib_size: Optional[Sequence[int]],
    target_w: int,
    target_h: int,
) -> np.ndarray:
    """Proportionally rescale focal lengths and principal point when resolution differs."""
    K = np.array(camera_matrix, dtype=np.float64).copy()
    if calib_size and len(calib_size) == 2:
        cw, ch = float(calib_size[0]), float(calib_size[1])
        if cw > 0 and ch > 0 and (abs(cw - target_w) > 1.0 or abs(ch - target_h) > 1.0):
            sx = target_w / cw
            sy = target_h / ch
            K[0, 0] *= sx
            K[0, 2] *= sx
            K[1, 1] *= sy
            K[1, 2] *= sy
    return K


def undistort_image_with_intrinsics(
    image: np.ndarray,
    camera_intrinsics: Optional[dict[str, Any]],
    alpha: float = 1.0,
) -> tuple[np.ndarray, dict[str, Any]]:
    """
    Remove radial and tangential lens distortion using supplied camera intrinsics
    and Brown-Conrady coefficients.

    Returns (undistorted_image, metadata).
    """
    if image is None or image.size == 0 or not camera_intrinsics:
        return image, {
            "undistortion_applied": False,
            "reason": "no_camera_intrinsics",
            "mean_radial_shift_px": 0.0,
        }

    k_raw = camera_intrinsics.get("camera_matrix")
    d_raw = camera_intrinsics.get("distortion_coefficients")
    if not k_raw or d_raw is None:
        return image, {
            "undistortion_applied": False,
            "reason": "incomplete_camera_intrinsics",
            "mean_radial_shift_px": 0.0,
        }

    try:
        K_base = np.asarray(k_raw, dtype=np.float64)
        dist = np.asarray(d_raw, dtype=np.float64).reshape(-1, 1)
        if K_base.shape != (3, 3) or dist.size < 4:
            raise ValueError("Invalid intrinsic shapes")
    except Exception:
        return image, {
            "undistortion_applied": False,
            "reason": "malformed_camera_intrinsics",
            "mean_radial_shift_px": 0.0,
        }

    h, w = image.shape[:2]
    K = _scale_camera_matrix_to_image(K_base, camera_intrinsics.get("image_size"), w, h)
    alpha_clamped = max(0.0, min(1.0, float(alpha)))

    new_K, _ = cv2.getOptimalNewCameraMatrix(K, dist, (w, h), alpha_clamped, (w, h))
    map1, map2 = cv2.initUndistortRectifyMap(K, dist, None, new_K, (w, h), cv2.CV_32FC1)
    # Use neutral edge median fill so outer border doesn't clip package corners or smear edge lines
    bg_val = (
        tuple(int(v) for v in np.median(image[0, :, :], axis=0))
        if len(image.shape) == 3
        else int(np.median(image[0, :]))
    )
    undistorted = cv2.remap(
        image, map1, map2, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=bg_val
    )

    grid_y, grid_x = np.mgrid[0:h:max(1, h // 16), 0:w:max(1, w // 16)]
    dx = map1[grid_y, grid_x] - grid_x.astype(np.float32)
    dy = map2[grid_y, grid_x] - grid_y.astype(np.float32)
    mean_shift = float(np.mean(np.sqrt(dx * dx + dy * dy)))

    return undistorted, {
        "undistortion_applied": True,
        "new_camera_matrix": [[round(float(v), 4) for v in row] for row in new_K],
        "distortion_coefficients": [round(float(v), 6) for v in dist.ravel()[:5]],
        "rms_reprojection_error_px": camera_intrinsics.get("rms_reprojection_error_px"),
        "mean_radial_shift_px": round(mean_shift, 4),
    }


def estimate_plumbline_radial_distortion(image: np.ndarray) -> dict[str, Any]:
    """
    Lightweight self-check when camera intrinsics are not supplied:
    Measures quadratic plumb-line bowing along long high-contrast edges across
    the frame to detect severe uncalibrated wide-angle radial lens distortion.
    """
    if image is None or image.size == 0 or min(image.shape[:2]) < 64:
        return {
            "plumbline_residual_px": 0.0,
            "suspected_lens_distortion": False,
            "edges_evaluated": 0,
        }

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    h, w = gray.shape[:2]
    edges = cv2.Canny(gray, 55, 150)

    # Separate nearly-horizontal and nearly-vertical boundary arcs via directional Sobel masks
    # so closed package rectangles break cleanly at corners into measurable 1D border lines.
    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    horiz_edges = np.where((edges > 0) & (gy > gx * 1.4), edges, np.uint8(0))
    vert_edges = np.where((edges > 0) & (gx > gy * 1.4), edges, np.uint8(0))

    residuals: list[float] = []
    min_len = max(64.0, 0.28 * min(w, h))

    for mask_img, is_horiz in [(horiz_edges, True), (vert_edges, False)]:
        contours, _ = cv2.findContours(mask_img, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
        for cnt in contours:
            if len(cnt) < 40:
                continue
            _, _, bw, bh = cv2.boundingRect(cnt)
            pts = cnt.reshape(-1, 2).astype(np.float64)
            if is_horiz and bw >= min_len and bw > bh * 3.0:
                xs, ys = pts[:, 0], pts[:, 1]
                coef = np.polyfit(xs, ys, 1)
                pred = coef[0] * xs + coef[1]
                q_coef = np.polyfit(xs - np.mean(xs), ys, 2)
                line_res = float(np.sqrt(np.mean((ys - pred) ** 2)))
                quad_sag = abs(float(q_coef[0])) * ((bw * 0.5) ** 2)
                if quad_sag <= 0.25 * min(w, h):
                    residuals.append(min(line_res, quad_sag))
            elif (not is_horiz) and bh >= min_len and bh > bw * 3.0:
                xs, ys = pts[:, 0], pts[:, 1]
                coef = np.polyfit(ys, xs, 1)
                pred = coef[0] * ys + coef[1]
                q_coef = np.polyfit(ys - np.mean(ys), xs, 2)
                line_res = float(np.sqrt(np.mean((xs - pred) ** 2)))
                quad_sag = abs(float(q_coef[0])) * ((bh * 0.5) ** 2)
                if quad_sag <= 0.25 * min(w, h):
                    residuals.append(min(line_res, quad_sag))

    if not residuals:
        return {
            "plumbline_residual_px": 0.0,
            "suspected_lens_distortion": False,
            "edges_evaluated": 0,
        }

    med_res = float(np.median(residuals))
    return {
        "plumbline_residual_px": round(med_res, 4),
        "suspected_lens_distortion": bool(med_res >= 2.2),
        "edges_evaluated": len(residuals),
    }
