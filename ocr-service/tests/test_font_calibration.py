"""
test_font_calibration.py - Validates ArUco marker calibration, package contour calibration,
connected-component glyph height extraction, and strict non-fabrication on uncalibrated images.
"""

import cv2
import numpy as np
from fastapi.testclient import TestClient
from app.main import app
from app.engines.mock_engine import MockOCREngine
from app.preprocessing.font_calibrator import (
    calibrate_and_measure_fonts,
    detect_aruco_scale,
    detect_package_contour_scale,
    measure_glyph_stroke_height_px,
)
from app.schemas.ocr_schemas import TextBlock, BoundingBox


def test_aruco_marker_calibration_accuracy():
    img = np.ones((600, 600, 3), dtype=np.uint8) * 240
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    marker = cv2.aruco.generateImageMarker(dictionary, 0, 100)  # 100px = 20mm -> 5.0 px/mm
    img[40:140, 40:140] = cv2.cvtColor(marker, cv2.COLOR_GRAY2BGR)

    # Render black text rectangle ~15px tall -> expected 3.0 mm
    cv2.putText(img, "MRP Rs. 50", (80, 300), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    px_per_mm, ref_bbox = detect_aruco_scale(gray, marker_size_mm=20.0)
    assert px_per_mm is not None
    assert abs(px_per_mm - 5.0) < 0.35
    assert ref_bbox is not None

    block = TextBlock(
        id="b1",
        text="MRP Rs. 50.00 (incl. of all taxes)",
        confidence=0.98,
        bounding_box=BoundingBox(x_min=75, y_min=270, x_max=280, y_max=310),
        ml_prediction="MRP",
        ml_confidence=0.99,
    )
    updates, summary = calibrate_and_measure_fonts(
        scaled_image=img,
        scale_factor=1.0,
        text_blocks=[block],
        reference_marker_mm=20.0,
    )
    assert summary["is_calibrated"] is True
    assert summary["calibration_method"] == "ARUCO_MARKER"
    assert summary["min_statutory_font_mm"] is not None
    assert 2.5 <= summary["min_statutory_font_mm"] <= 5.5
    assert updates[0]["measured_font_height_mm"] == summary["min_statutory_font_mm"]


def test_package_contour_calibration():
    # White backdrop with a dark-bordered 300x200 package representing 15cm x 10cm (2.0 px/mm)
    img = np.ones((500, 500, 3), dtype=np.uint8) * 255
    cv2.rectangle(img, (100, 100), (300, 400), (30, 30, 30), -1)  # 200w x 300h
    cv2.rectangle(img, (105, 105), (295, 395), (235, 235, 235), -1)
    cv2.putText(img, "500 g", (140, 220), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 2)

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    px_per_mm, bbox = detect_package_contour_scale(
        gray, package_height_cm=15.0, package_width_cm=10.0
    )
    assert px_per_mm is not None
    assert abs(px_per_mm - 2.0) < 0.25
    assert bbox is not None


def test_uncalibrated_plain_frame_does_not_fabricate_mm():
    img = np.zeros((300, 300, 3), dtype=np.uint8)
    block = TextBlock(
        id="b1",
        text="MRP Rs. 20.00",
        confidence=0.95,
        bounding_box=BoundingBox(x_min=20, y_min=20, x_max=200, y_max=50),
        ml_prediction="MRP",
        ml_confidence=0.99,
    )
    updates, summary = calibrate_and_measure_fonts(
        scaled_image=img,
        scale_factor=1.0,
        text_blocks=[block],
        package_height_cm=15.0,
        package_width_cm=10.0,
    )
    assert summary["is_calibrated"] is False
    assert summary["calibration_method"] == "UNCALIBRATED"
    assert summary["min_statutory_font_mm"] is None
    assert updates[0]["measured_font_height_mm"] is None


def test_ocr_endpoint_includes_font_calibration_field():
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    img = np.ones((400, 400, 3), dtype=np.uint8) * 245
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    marker = cv2.aruco.generateImageMarker(dictionary, 1, 80)  # 80px = 20mm -> 4 px/mm
    img[20:100, 20:100] = cv2.cvtColor(marker, cv2.COLOR_GRAY2BGR)
    _, buf = cv2.imencode(".jpg", img)

    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("pkg.jpg", buf.tobytes(), "image/jpeg")},
        data={"panel_type": "PDP", "reference_marker_mm": "20"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["font_calibration"]["is_calibrated"] is True
    assert body["font_calibration"]["calibration_method"] == "ARUCO_MARKER"


def test_aruco_legacy_opencv46_fallback(monkeypatch):
    from types import SimpleNamespace
    import app.preprocessing.font_calibrator as fc

    legacy_aruco = SimpleNamespace(
        DICT_4X4_50=0,
        DICT_5X5_50=1,
        getPredefinedDictionary=lambda _id: object(),
        DetectorParameters_create=lambda: object(),
        detectMarkers=lambda _img, _d, parameters=None: (
            [np.array([[[10.0, 10.0], [50.0, 10.0], [50.0, 50.0], [10.0, 50.0]]], dtype=np.float32)],
            np.array([[0]]),
            None,
        ),
    )
    monkeypatch.setattr(fc.cv2, "aruco", legacy_aruco)
    gray = np.ones((100, 100), dtype=np.uint8) * 200
    px_per_mm, bbox = fc.detect_aruco_scale(gray, marker_size_mm=20.0)
    assert px_per_mm == 2.0
    assert bbox == [10, 10, 40, 40]
