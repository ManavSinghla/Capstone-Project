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
