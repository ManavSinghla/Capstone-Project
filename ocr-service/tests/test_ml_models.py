"""
test_ml_models.py - Validates ML declaration classifier, dark-pattern MLP, and OCR integration.
"""

from fastapi.testclient import TestClient
from app.main import app
from app.engines.mock_engine import MockOCREngine
from app.ml.inference import predict_declaration_class, score_dark_pattern_block, get_evaluation_report
from tests.test_ocr_contract import make_fake_image_bytes


def test_declaration_classifier_recovers_unlabeled_manufacturer():
    res = predict_declaration_class("Parle Products Pvt Ltd, MIDC Phase II, Mumbai 400057")
    assert res["predicted_field"] == "MANUFACTURER"
    assert res["ml_confidence"] >= 0.60


def test_declaration_classifier_filters_fssai_noise():
    res = predict_declaration_class("FSSAI Lic. No. 10012022000148")
    assert res["predicted_field"] == "OTHER_NOISE"
    assert res["ml_confidence"] >= 0.70


def test_dark_pattern_scorer_distinguishes_prominent_vs_hidden():
    clear = score_dark_pattern_block(
        text="MRP Rs. 50.00 (incl. of all taxes)",
        predicted_field="MRP",
        confidence=0.98,
        bbox={"x_min": 100, "y_min": 200, "x_max": 500, "y_max": 250},
        font_height_px=40.0,
        max_font_px=48.0,
        img_width=800,
        img_height=600,
        blur_score=200.0,
        glare_percentage=2.0,
    )
    hidden = score_dark_pattern_block(
        text="MRP Rs. 50.00",
        predicted_field="MRP",
        confidence=0.55,
        bbox={"x_min": 5, "y_min": 585, "x_max": 90, "y_max": 596},
        font_height_px=6.0,
        max_font_px=72.0,
        img_width=800,
        img_height=600,
        blur_score=30.0,
        glare_percentage=65.0,
    )
    assert clear["risk_score"] < hidden["risk_score"]
    assert hidden["risk_label"] in (
        "LOW_PROMINENCE_WARNING",
        "POTENTIALLY_MISLEADING_PRESENTATION",
        "DECEPTIVE_DARK_PATTERN",
    )


def test_ocr_endpoint_returns_ml_enrichment():
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("label.jpg", make_fake_image_bytes(), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert "ml_analysis" in body
    assert body["ml_analysis"]["blocks_classified"] == len(body["text_blocks"])
    assert body["text_blocks"][0]["ml_prediction"] == "MRP"

    metrics_resp = client.get("/api/v1/ocr/model-metrics")
    assert metrics_resp.status_code == 200
    m = metrics_resp.json()
    assert m["success"] is True
    assert "models" in m
    assert get_evaluation_report()["datasets"]["declaration_dataset"]["total_samples"] >= 4000
