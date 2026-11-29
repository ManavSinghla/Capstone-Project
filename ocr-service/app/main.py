"""
main.py - FastAPI application entry point for the OCR service

Engine selection:
  1. If OCR_ENGINE=mock env var is set, skip PaddleOCR entirely (fast boot).
  2. Try PaddleOCR (requires paddlepaddle installed in Dockerfile).
  3. On ANY error (ImportError, OOM, model download failure) fall back to MockOCREngine.

This ensures the service always starts on Render free tier (512 MB RAM).
"""

import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from .core.config import settings
from .core.exceptions import generic_exception_handler, validation_exception_handler
from .api.v1.ocr_router import router as ocr_router


def _load_engine():
    """
    Load the OCR engine at startup.

    Resolution order:
      1. OCR_ENGINE=mock  -> MockOCREngine (forced, fastest boot)
      2. PaddleOCR available -> PaddleOCREngine
      3. Any error -> MockOCREngine with warning

    Broad except is intentional: PaddleOCR can raise OOM, missing model files,
    or incompatible paddlepaddle version errors -- all should fall back gracefully.
    """
    if os.environ.get("OCR_ENGINE", "").lower() == "mock":
        from .engines.mock_engine import MockOCREngine  # noqa: PLC0415
        print("[OCR] OCR_ENGINE=mock -- using MockOCREngine (forced by env).")
        return MockOCREngine()

    try:
        from .engines.paddle_engine import PaddleOCREngine  # noqa: PLC0415
        engine = PaddleOCREngine(use_gpu=settings.OCR_USE_GPU)
        print("[OCR] PaddleOCR engine loaded successfully.")
        return engine
    except Exception as exc:  # noqa: BLE001
        from .engines.mock_engine import MockOCREngine  # noqa: PLC0415
        print(f"[OCR] WARNING: PaddleOCR unavailable ({type(exc).__name__}: {exc}). Using MockOCREngine.")
        print("[OCR]          To use real OCR: ensure paddlepaddle is installed and RAM >= 2 GB.")
        return MockOCREngine()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: load engine once into app state
    app.state.ocr_engine = _load_engine()
    yield
    # Shutdown: nothing to clean up for a stateless engine


app = FastAPI(
    title="Legal Metrology OCR Service",
    description="Image preprocessing and text extraction for packaged commodity label compliance.",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_exception_handler(ValueError, validation_exception_handler)
app.add_exception_handler(Exception, generic_exception_handler)

app.include_router(ocr_router, prefix="/api/v1/ocr", tags=["OCR"])


@app.get("/health")
def health():
    return {"status": "ok", "service": "legal-metrology-ocr"}
