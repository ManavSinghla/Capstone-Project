"""
test_local_calibration.py - Tests for local geometric calibration & surface rectification:
  - Tilted ArUco planar homography & 4x4 Jacobian px/mm grid
  - Known-dimension planar contour homography (PLANAR_HOMOGRAPHY) & rectification
  - Cylindrical surface rectification (CYLINDRICAL_RECTIFICATION) & limb invalidity (|phi| > 58 deg)
  - Explicit UNCALIBRATED fallback for OTHER shape and missing markers/contours
  - POST /api/v1/ocr/calibrate-and-rectify endpoint
"""

import base64

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.engines.mock_engine import MockOCREngine
from app.main import app
from app.preprocessing.font_calibrator import calibrate_and_measure_fonts
from app.preprocessing.local_calibrator import (
    calibrate_local_geometry,
    rectify_surface_if_applicable,
)
from app.preprocessing.quality_checker import compute_region_telemetry
from app.schemas.ocr_schemas import BoundingBox, CalibrateRectifyResponse, TextBlock


def _make_tilted_aruco_scene() -> np.ndarray:
    base = np.ones((520, 520, 3), dtype=np.uint8) * 242
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    marker = cv2.aruco.generateImageMarker(dictionary, 3, 120)
    base[180:300, 180:300] = cv2.cvtColor(marker, cv2.COLOR_GRAY2BGR)
    cv2.putText(base, "MRP Rs. 90", (120, 410), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (10, 10, 10), 2)

    # Apply moderate perspective tilt (top narrowed & pushed away, bottom closer)
    src = np.float32([[0, 0], [520, 0], [520, 520], [0, 520]])
    dst = np.float32([[70, 40], [450, 55], [505, 495], [15, 480]])
    m = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(base, m, (520, 520), borderValue=(230, 230, 230))
    return warped


def _make_tilted_planar_package() -> np.ndarray:
    # Dark-bordered 10cm x 15cm package tilted mildly in perspective on light backdrop
    img = np.ones((600, 600, 3), dtype=np.uint8) * 245
    quad = np.array([[185, 85], [410, 95], [445, 515], [155, 505]], dtype=np.int32)
    cv2.fillPoly(img, [quad], (45, 45, 45))
    inner = np.array([[195, 95], [400, 105], [433, 505], [167, 495]], dtype=np.int32)
    cv2.fillPoly(img, [inner], (235, 235, 235))
    cv2.putText(img, "NET WT 200g", (215, 280), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (15, 15, 15), 2)
    return img


def _make_cylindrical_package() -> np.ndarray:
    img = np.ones((560, 460, 3), dtype=np.uint8) * 245
    # Cylinder body from x=110..350 (w=240), y=60..460 (h=400 -> 20cm => s_y = 2.0 px/mm)
    cv2.rectangle(img, (110, 60), (350, 460), (35, 35, 35), -1)
    cv2.rectangle(img, (116, 66), (344, 454), (210, 210, 210), -1)
    # Add cylindrical horizontal shading
    for x in range(116, 344):
        norm = abs((x - 230.0) / 114.0)
        shade = int(235 - 90 * (norm ** 2))
        img[68:452, x] = (shade, shade, shade)
    cv2.putText(img, "500 ml", (185, 250), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (10, 10, 10), 2)
    return img


def test_tilted_aruco_planar_homography_and_jacobian_grid():
    img = _make_tilted_aruco_scene()
    cal = calibrate_local_geometry(
        img,
        scale_factor=1.0,
        package_shape="RECTANGULAR",
        reference_marker_mm=20.0,
    )
    assert cal["method"] == "ARUCO_MARKER"
    assert cal["is_calibrated"] is True
    assert cal["is_valid"] is True
    assert cal["homography_matrix"] is not None and len(cal["homography_matrix"]) == 3
    assert cal["distortion_residual_px"] is not None and cal["distortion_residual_px"] < 2.5
    assert 3 in cal["aruco_marker_ids"]

    grid = cal["local_px_per_mm_grid"]
    assert grid is not None and len(grid) == 4 and len(grid[0]) == 4
    # Perspective tilt narrows the top row relative to the closer bottom row
    top_mean = float(np.mean(grid[0]))
    bot_mean = float(np.mean(grid[3]))
    assert bot_mean > top_mean


def test_planar_quad_homography_and_rectification():
    img = _make_tilted_planar_package()
    cal = calibrate_local_geometry(
        img,
        scale_factor=1.0,
        package_height_cm=15.0,
        package_width_cm=10.0,
        package_shape="RECTANGULAR",
    )
    assert cal["method"] == "PLANAR_HOMOGRAPHY"
    assert cal["is_calibrated"] is True
    assert cal["is_valid"] is True
    assert cal["homography_matrix"] is not None
    assert cal["global_px_per_mm"] is not None and 2.0 <= cal["global_px_per_mm"] <= 3.6
    assert cal["distortion_residual_px"] is not None and cal["distortion_residual_px"] < 2.5

    rectified, applied = rectify_surface_if_applicable(img, cal, scale_factor=1.0)
    assert applied is True
    assert rectified.shape[0] > 32 and rectified.shape[1] > 32

    # Legacy font_calibration keeps calibration_method strictly in legacy set
    block = TextBlock(
        id="b1",
        text="NET WT 200g",
        confidence=0.95,
        bounding_box=BoundingBox(x_min=210, y_min=255, x_max=370, y_max=290),
        ml_prediction="NET_QUANTITY",
        ml_confidence=0.95,
    )
    updates, summary = calibrate_and_measure_fonts(
        img, 1.0, [block], package_height_cm=15.0, package_width_cm=10.0, local_calibration=cal
    )
    assert summary["calibration_method"] == "PACKAGE_CONTOUR"
    assert summary["is_calibrated"] is True
    assert updates[0]["measured_font_height_mm"] is not None


def test_cylindrical_rectification_marks_limb_cells_invalid_over_58_deg():
    img = _make_cylindrical_package()
    cal = calibrate_local_geometry(
        img,
        scale_factor=1.0,
        package_height_cm=20.0,
        package_shape="CYLINDRICAL",
    )
    assert cal["method"] == "CYLINDRICAL_RECTIFICATION"
    assert cal["is_calibrated"] is True
    assert cal["is_valid"] is True

    cyl = cal["cylindrical_params"]
    assert cyl is not None
    assert 110.0 <= cyl["radius_px"] <= 130.0
    assert abs(cyl["vertical_px_per_mm"] - 2.0) < 0.25

    val_grid = cyl["cell_validity_grid"]
    assert len(val_grid) == 4
    # Outer limb columns (|phi| > 58 deg) must be marked invalid; center columns valid
    for r in range(4):
        assert val_grid[r][0] is False
        assert val_grid[r][3] is False
        assert val_grid[r][1] is True
        assert val_grid[r][2] is True

    reasons = [d["invalid_reason"] for d in cyl["cell_details"] if not d["is_valid"]]
    assert all(reason == "high_curvature_distortion" for reason in reasons)

    telemetry = compute_region_telemetry(img, 1.0, {"surface_bbox_px": cyl["bbox_px"]}, cal)
    assert len(telemetry) == 16
    limb_cells = [t for t in telemetry if t["col"] in (0, 3)]
    center_cells = [t for t in telemetry if t["col"] in (1, 2)]
    assert all(t["local_px_per_mm"] is None and t["is_rectified"] is False for t in limb_cells)
    assert all(t["local_px_per_mm"] is not None and t["is_rectified"] is True for t in center_cells)

    # A glyph located in the outer limb (col 0) must NOT receive a fabricated mm height
    bx = cyl["bbox_px"][0] + 6
    by = cyl["bbox_px"][1] + 150
    limb_block = TextBlock(
        id="limb",
        text="MRP Rs. 50",
        confidence=0.9,
        bounding_box=BoundingBox(x_min=bx, y_min=by, x_max=bx + 20, y_max=by + 20),
    )
    updates, _ = calibrate_and_measure_fonts(
        img, 1.0, [limb_block], package_height_cm=20.0, package_shape="CYLINDRICAL", local_calibration=cal
    )
    assert updates[0]["measured_font_height_mm"] is None

    rectified, applied = rectify_surface_if_applicable(img, cal, scale_factor=1.0)
    assert applied is True
    assert rectified.shape[0] > 32 and rectified.shape[1] > 32


def test_other_shape_and_missing_marker_explicit_uncalibrated_fallback():
    # Even with a crisp rectangular contour and dimensions, OTHER shape without ArUco must not fabricate mm
    img = _make_tilted_planar_package()
    cal_other = calibrate_local_geometry(
        img,
        scale_factor=1.0,
        package_height_cm=15.0,
        package_width_cm=10.0,
        package_shape="OTHER",
    )
    assert cal_other["method"] == "UNCALIBRATED"
    assert cal_other["is_calibrated"] is False
    assert cal_other["is_valid"] is False
    assert cal_other["global_px_per_mm"] is None
    assert cal_other["local_px_per_mm_grid"] is None
    assert cal_other["fallback_reason"]

    blank = np.full((300, 300, 3), 220, dtype=np.uint8)
    cal_blank = calibrate_local_geometry(blank, scale_factor=1.0, package_shape="RECTANGULAR")
    assert cal_blank["method"] == "UNCALIBRATED"
    assert cal_blank["is_calibrated"] is False
    assert cal_blank["is_valid"] is False
    assert cal_blank["global_px_per_mm"] is None
    assert cal_blank["local_px_per_mm_grid"] is None
    assert cal_blank["fallback_reason"]

    block = TextBlock(
        id="b1",
        text="MRP Rs. 100",
        confidence=0.9,
        bounding_box=BoundingBox(x_min=20, y_min=20, x_max=160, y_max=50),
    )
    updates, summary = calibrate_and_measure_fonts(
        img, 1.0, [block], package_height_cm=15.0, package_width_cm=10.0, package_shape="OTHER"
    )
    assert summary["calibration_method"] == "UNCALIBRATED"
    assert summary["is_calibrated"] is False
    assert summary["min_statutory_font_mm"] is None
    assert updates[0]["measured_font_height_mm"] is None


def test_calibrate_and_rectify_endpoint():
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    planar = _make_tilted_planar_package()
    _, buf = cv2.imencode(".jpg", planar)
    resp = client.post(
        "/api/v1/ocr/calibrate-and-rectify",
        files={"file": ("pkg.jpg", buf.tobytes(), "image/jpeg")},
        data={
            "package_shape": "RECTANGULAR",
            "package_height_cm": "15",
            "package_width_cm": "10",
            "include_preview": "true",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert body["local_calibration"]["method"] == "PLANAR_HOMOGRAPHY"
    assert body["local_calibration"]["is_valid"] is True
    assert body["rectification_applied"] is True
    assert len(body["region_telemetry"]) == 16
    assert body["rectified_preview_b64"] is not None
    raw_preview = base64.b64decode(body["rectified_preview_b64"])
    decoded = cv2.imdecode(np.frombuffer(raw_preview, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert decoded is not None and decoded.shape[0] > 32
    validated = CalibrateRectifyResponse.model_validate(body)
    assert validated.rectified_preview_b64 == body["rectified_preview_b64"]

    # OTHER shape fallback via endpoint
    resp_other = client.post(
        "/api/v1/ocr/calibrate-and-rectify",
        files={"file": ("other.jpg", buf.tobytes(), "image/jpeg")},
        data={"package_shape": "OTHER", "package_height_cm": "15", "package_width_cm": "10"},
    )
    assert resp_other.status_code == 200
    other_body = resp_other.json()
    assert other_body["local_calibration"]["method"] == "UNCALIBRATED"
    assert other_body["local_calibration"]["is_calibrated"] is False
    assert other_body["rectification_applied"] is False
    assert other_body["rectified_preview_b64"] is None
