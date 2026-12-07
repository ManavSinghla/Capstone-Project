"""
test_multi_surface_vision.py - Tests surface mapping, ORB+RANSAC view registration,
coverage estimation, and adaptive capture guidance.
"""

import cv2
import numpy as np
from fastapi.testclient import TestClient
from app.main import app
from app.engines.mock_engine import MockOCREngine
from app.vision import (
    map_package_surface,
    register_package_views,
    estimate_surface_coverage,
    generate_capture_guidance,
    classify_package_panel,
)
from app.schemas.ocr_schemas import TextBlock, BoundingBox


def _make_textured_card(label: str):
    img = np.ones((400, 300, 3), dtype=np.uint8) * 240
    cv2.rectangle(img, (25, 25), (275, 375), (20, 20, 20), 3)
    cv2.putText(img, label, (55, 120), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (10, 10, 10), 2)
    cv2.putText(img, "MRP Rs. 50.00", (55, 190), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)
    cv2.circle(img, (210, 290), 35, (60, 60, 60), 2)
    return img


def test_surface_mapper_computes_normalized_coords_and_orb_fingerprint():
    img = _make_textured_card("FRONT PDP")
    block = TextBlock(
        id="b1",
        text="MRP Rs. 50.00",
        confidence=0.98,
        bounding_box=BoundingBox(x_min=55, y_min=165, x_max=220, y_max=200),
    )
    updates, smap = map_package_surface(img, 1.0, [block], declared_panel_type="PDP")
    assert smap["panel_type"] == "PDP"
    assert smap["orb_fingerprint"]["keypoint_count"] > 0
    assert 0.0 <= updates[0]["normalized_surface_coords"]["u_min"] <= 1.0


def test_view_registration_detects_duplicate_and_distinct_views():
    img_front = _make_textured_card("FRONT PDP")
    block_f = TextBlock(id="b1", text="MRP Rs. 50.00", confidence=0.98, bounding_box=BoundingBox(x_min=55, y_min=165, x_max=220, y_max=200))
    _, smap_f1 = map_package_surface(img_front, 1.0, [block_f], declared_panel_type="PDP")
    _, smap_f2 = map_package_surface(img_front, 1.0, [block_f], declared_panel_type="BACK")

    img_back = np.ones((400, 300, 3), dtype=np.uint8) * 235
    cv2.putText(img_back, "Mfg by: Acme Ltd", (40, 100), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 0, 0), 2)
    cv2.putText(img_back, "Care: 1800-11-22", (40, 260), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 0, 0), 2)
    block_b = TextBlock(id="b2", text="Mfg by: Acme Ltd", confidence=0.95, bounding_box=BoundingBox(x_min=40, y_min=80, x_max=240, y_max=110))
    _, smap_back = map_package_surface(img_back, 1.0, [block_b], declared_panel_type="BACK")

    reg = register_package_views([
        {"image_id": "img1", "panel_type": "PDP", "quality": {"blur_score": 200}, "surface_map": smap_f1, "text_blocks": [{"text": "MRP Rs. 50.00"}]},
        {"image_id": "img2", "panel_type": "BACK", "quality": {"blur_score": 150}, "surface_map": smap_f2, "text_blocks": [{"text": "MRP Rs. 50.00"}]},
        {"image_id": "img3", "panel_type": "BACK", "quality": {"blur_score": 180}, "surface_map": smap_back, "text_blocks": [{"text": "Mfg by: Acme Ltd"}]},
    ])
    assert "img2" in reg["duplicate_view_ids"]
    assert reg["effective_distinct_views"] == 2

    cov = estimate_surface_coverage(
        [
            {"image_id": "img1", "panel_type": "PDP", "quality": {"blur_score": 200, "glare_percentage": 2}, "surface_map": smap_f1},
            {"image_id": "img3", "panel_type": "BACK", "quality": {"blur_score": 180, "glare_percentage": 3}, "surface_map": smap_back},
        ],
        reg,
    )
    assert cov["all_required_surfaces_covered"] is True
    assert cov["missing_required_panels"] == []


def test_capture_guidance_requests_back_panel_when_only_pdp_uploaded():
    cov = {
        "covered_panels": ["PDP"],
        "missing_required_panels": ["BACK"],
        "coverage_ratio": 0.45,
        "all_required_surfaces_covered": False,
        "surfaces": [],
    }
    guide = generate_capture_guidance(cov, [{"panel_type": "PDP", "quality": {"blur_score": 150}}], ["mrp", "net_quantity"])
    assert guide["status"] == "CAPTURE_RECOMMENDED"
    assert guide["recommended_next_panel"] == "BACK"


def test_reconcile_views_endpoint_and_ocr_surface_map():
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    img = _make_textured_card("MOCK")
    _, buf = cv2.imencode(".jpg", img)
    ocr_resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("pdp.jpg", buf.tobytes(), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert ocr_resp.status_code == 200
    body = ocr_resp.json()
    assert body["surface_map"]["panel_type"] == "PDP"
    assert body["text_blocks"][0]["normalized_surface_coords"] is not None

    rec_resp = client.post(
        "/api/v1/ocr/reconcile-views",
        json={
            "package_shape": "RECTANGULAR",
            "views": [{"image_id": "v1", "panel_type": "PDP", "quality": {"blur_score": 140}, "surface_map": body["surface_map"], "text_blocks": body["text_blocks"]}],
            "detected_fields": ["mrp", "net_quantity"],
        },
    )
    assert rec_resp.status_code == 200
    rec = rec_resp.json()
    assert rec["coverage"]["all_required_surfaces_covered"] is False
    assert rec["capture_guidance"]["recommended_next_panel"] == "BACK"


def test_panel_classifier_auto_identifies_pdp_back_and_side():
    img_wide = _make_textured_card("BRAND HERO")
    pdp_blocks = [
        TextBlock(id="1", text="Super Biscuits", confidence=0.98, bounding_box=BoundingBox(x_min=20, y_min=20, x_max=250, y_max=90), estimated_font_height_px=48),
        TextBlock(id="2", text="MRP Rs. 50.00 (incl. of all taxes)", confidence=0.97, bounding_box=BoundingBox(x_min=20, y_min=150, x_max=240, y_max=180), estimated_font_height_px=24),
        TextBlock(id="3", text="Net Quantity: 200 g", confidence=0.96, bounding_box=BoundingBox(x_min=20, y_min=200, x_max=210, y_max=230), estimated_font_height_px=24),
    ]
    res_pdp = classify_package_panel(img_wide, pdp_blocks, {"surface_bbox_px": [25, 25, 275, 375], "surface_area_ratio": 0.78}, "AUTO")
    assert res_pdp["resolved_panel_type"] == "PDP"

    back_blocks = [
        TextBlock(id="1", text="Ingredients: Wheat Flour, Sugar", confidence=0.95, bounding_box=BoundingBox(x_min=20, y_min=30, x_max=260, y_max=60), estimated_font_height_px=16),
        TextBlock(id="2", text="Manufactured by: Acme Foods Ltd, Bengaluru", confidence=0.94, bounding_box=BoundingBox(x_min=20, y_min=80, x_max=260, y_max=110), estimated_font_height_px=16),
        TextBlock(id="3", text="Customer Care: 1800-111-2222", confidence=0.95, bounding_box=BoundingBox(x_min=20, y_min=130, x_max=260, y_max=160), estimated_font_height_px=16),
        TextBlock(id="4", text="Country of Origin: India", confidence=0.96, bounding_box=BoundingBox(x_min=20, y_min=180, x_max=220, y_max=210), estimated_font_height_px=16),
        TextBlock(id="5", text="FSSAI Lic No. 10012345678901", confidence=0.94, bounding_box=BoundingBox(x_min=20, y_min=230, x_max=220, y_max=260), estimated_font_height_px=16),
    ]
    res_back = classify_package_panel(img_wide, back_blocks, {"surface_bbox_px": [25, 25, 275, 375], "surface_area_ratio": 0.78}, "AUTO")
    assert res_back["resolved_panel_type"] == "BACK"

    side_blocks = [
        TextBlock(id="1", text="Store in a cool and dry place", confidence=0.93, bounding_box=BoundingBox(x_min=10, y_min=40, x_max=120, y_max=70), estimated_font_height_px=16),
        TextBlock(id="2", text="Recyclable carton", confidence=0.92, bounding_box=BoundingBox(x_min=10, y_min=100, x_max=120, y_max=130), estimated_font_height_px=16),
    ]
    res_side = classify_package_panel(img_wide, side_blocks, {"surface_bbox_px": [10, 10, 120, 390], "surface_area_ratio": 0.35}, "AUTO")
    assert res_side["resolved_panel_type"] == "SIDE_LEFT"


def test_ocr_endpoint_accepts_auto_panel_type():
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    img = _make_textured_card("AUTO DETECT")
    _, buf = cv2.imencode(".jpg", img)
    ocr_resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("auto.jpg", buf.tobytes(), "image/jpeg")},
        data={"panel_type": "AUTO"},
    )
    assert ocr_resp.status_code == 200
    body = ocr_resp.json()
    assert body["detected_panel_type"] in {"PDP", "BACK", "SIDE_LEFT", "TOP", "BOTTOM"}
    assert body["surface_map"]["panel_type"] == body["detected_panel_type"]
    assert body["text_blocks"][0]["panel_type"] == body["detected_panel_type"]


def test_geometrically_registered_cylindrical_azimuth_coverage():
    # 1. Three distinct uncalibrated cylindrical views must NOT blindly pass >= 0.85 azimuth coverage
    uncal_views = [
        {"image_id": "u1", "panel_type": "PDP", "quality": {"blur_score": 160}, "local_calibration": {"method": "UNCALIBRATED", "is_calibrated": False, "is_valid": False}},
        {"image_id": "u2", "panel_type": "SIDE_RIGHT", "quality": {"blur_score": 160}, "local_calibration": {"method": "UNCALIBRATED", "is_calibrated": False, "is_valid": False}},
        {"image_id": "u3", "panel_type": "BACK", "quality": {"blur_score": 160}, "local_calibration": {"method": "UNCALIBRATED", "is_calibrated": False, "is_valid": False}},
    ]
    cov_uncal = estimate_surface_coverage(uncal_views, {"effective_distinct_views": 3}, package_shape="CYLINDRICAL")
    assert cov_uncal["azimuth_coverage"] < 0.85
    assert cov_uncal["all_required_surfaces_covered"] is False

    # 2. Four calibrated cardinal views covering full 360 cylinder pass >= 0.85
    cal_block = {
        "method": "CYLINDRICAL_RECTIFICATION",
        "is_calibrated": True,
        "is_valid": True,
        "cylindrical_params": {
            "max_valid_angle_deg": 58.0,
            "cell_validity_grid": [[False, True, True, False] for _ in range(4)],
        },
    }
    full_views = [
        {"image_id": f"c{i}", "panel_type": pt, "quality": {"blur_score": 160}, "local_calibration": cal_block}
        for i, pt in enumerate(["PDP", "SIDE_RIGHT", "BACK", "SIDE_LEFT"])
    ]
    cov_full = estimate_surface_coverage(full_views, {"effective_distinct_views": 4}, package_shape="CYLINDRICAL")
    assert cov_full["azimuth_coverage"] >= 0.85
    assert cov_full["all_required_surfaces_covered"] is True
    assert cov_full["uncovered_angular_gaps_deg"] == []
