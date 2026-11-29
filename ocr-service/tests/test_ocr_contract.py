"""
test_ocr_contract.py - Validates OCR HTTP contract, engine modes, and failure behavior.

Run: cd ocr-service && python -m pytest tests/ -v
"""

import io
import pytest
from fastapi.testclient import TestClient
from app.main import app, _load_engine_state, _apply_state
from app.core.config import settings
from app.engines.mock_engine import MockOCREngine


@pytest.fixture(autouse=True)
def reset_engine_state():
    """Default to MockOCREngine for contract tests and clean up state afterwards."""
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    app.state.engine_healthy = True
    app.state.engine_error = None
    yield


@pytest.fixture
def client():
    return TestClient(app)


def make_fake_image_bytes():
    """Return minimal valid JPEG bytes for testing."""
    import numpy as np
    import cv2
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    _, buf = cv2.imencode(".jpg", img)
    return buf.tobytes()


def test_health_mock_mode(client):
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["healthy"] is True
    assert body["engine"] == "mock"
    assert body["is_mock"] is True


def test_health_unavailable_returns_503(client):
    app.state.ocr_engine = None
    app.state.engine_name = "unavailable"
    app.state.is_mock = False
    app.state.engine_healthy = False
    app.state.engine_error = "PaddleOCR failed to initialize."

    resp = client.get("/health")
    assert resp.status_code == 503
    body = resp.json()
    assert body["status"] == "unhealthy"
    assert body["healthy"] is False
    assert body["is_mock"] is False


def test_process_image_returns_expected_schema_and_mock_flag(client):
    img_bytes = make_fake_image_bytes()
    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("test.jpg", io.BytesIO(img_bytes), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert resp.status_code == 200
    body = resp.json()

    assert body["success"] is True
    assert body["engine"] == "mock"
    assert body["is_mock"] is True
    assert isinstance(body["processing_time_ms"], int)
    assert "image_metadata" in body
    assert "text_blocks" in body
    assert "full_extracted_text" in body

    meta = body["image_metadata"]
    assert "blur_score" in meta
    assert "is_blurry" in meta

    if body["text_blocks"]:
        block = body["text_blocks"][0]
        assert "text" in block
        assert "confidence" in block
        assert "bounding_box" in block
        bb = block["bounding_box"]
        for key in ("x_min", "y_min", "x_max", "y_max"):
            assert key in bb


def test_process_image_returns_503_when_engine_unavailable(client):
    app.state.ocr_engine = None
    img_bytes = make_fake_image_bytes()
    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("test.jpg", io.BytesIO(img_bytes), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert resp.status_code == 503


def test_process_image_runtime_failure_does_not_fallback_to_mock(client):
    class BrokenEngine:
        def extract(self, image):
            raise RuntimeError("Out of memory during inference")

    app.state.ocr_engine = BrokenEngine()
    app.state.engine_name = "paddleocr"
    app.state.is_mock = False

    img_bytes = make_fake_image_bytes()
    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("test.jpg", io.BytesIO(img_bytes), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert resp.status_code == 500
    assert resp.json().get("success") is not True


def test_load_engine_state_never_silently_mocks_in_paddle_mode(monkeypatch):
    import sys
    monkeypatch.setattr(settings, "OCR_ENGINE", "paddle")
    monkeypatch.setattr(settings, "ALLOW_MOCK_FALLBACK", False)
    # Simulate missing/failing paddleocr import
    monkeypatch.setitem(sys.modules, "paddleocr", None)

    state = _load_engine_state()
    assert state["ocr_engine"] is None
    assert state["engine_healthy"] is False
    assert state["is_mock"] is False
    assert state["engine_name"] == "unavailable"


def test_load_engine_state_explicit_mock_mode(monkeypatch):
    monkeypatch.setattr(settings, "OCR_ENGINE", "mock")
    state = _load_engine_state()
    assert isinstance(state["ocr_engine"], MockOCREngine)
    assert state["engine_healthy"] is True
    assert state["is_mock"] is True
    assert state["engine_name"] == "mock"


def test_rejects_oversized_file(client):
    large = b"x" * (16 * 1024 * 1024)
    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("big.jpg", io.BytesIO(large), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert resp.status_code == 413


def test_rejects_invalid_image_bytes(client):
    resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("bad.jpg", io.BytesIO(b"not-an-image"), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert resp.status_code == 422
