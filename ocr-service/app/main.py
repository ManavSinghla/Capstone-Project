"""
main.py - FastAPI application entry point for the OCR service

Engine selection (explicit, never silent in production):
  - OCR_ENGINE=mock:
      Explicitly uses MockOCREngine (returns deterministic test data; marked is_mock=True).
  - OCR_ENGINE=paddle (default):
      Loads PaddleOCREngine. If initialization fails:
        * If ALLOW_MOCK_FALLBACK=true (dev/CI opt-in), falls back to MockOCREngine with is_mock=True.
        * Otherwise (production default), marks the service UNHEALTHY (HTTP 503 on /health
          and /process-image) and logs the initialization failure. Never impersonates real OCR.
"""

import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from .core.config import settings
from .core.exceptions import generic_exception_handler, validation_exception_handler
from .api.v1.ocr_router import router as ocr_router
from .engines.mock_engine import MockOCREngine

logger = logging.getLogger("ocr_service")


def _load_engine_state() -> dict:
    """Load the configured OCR engine and return its state metadata."""
    mode = settings.OCR_ENGINE.lower()

    if mode == "mock":
        logger.warning("[OCR] OCR_ENGINE=mock -- running in explicit DEMO/MOCK mode.")
        return {
            "ocr_engine": MockOCREngine(),
            "engine_name": "mock",
            "is_mock": True,
            "engine_healthy": True,
            "engine_error": None,
        }

    if mode == "rapid":
        try:
            from .engines.rapid_engine import RapidOCREngine  # noqa: PLC0415

            engine = RapidOCREngine()
            logger.info("[OCR] RapidOCR (ONNX Runtime) engine initialized successfully.")
            return {
                "ocr_engine": engine,
                "engine_name": "rapidocr",
                "is_mock": False,
                "engine_healthy": True,
                "engine_error": None,
            }
        except Exception as exc:  # noqa: BLE001
            logger.exception("[OCR] RapidOCR initialization failed: %s", exc)
            return {
                "ocr_engine": None,
                "engine_name": "unavailable",
                "is_mock": False,
                "engine_healthy": False,
                "engine_error": f"RapidOCR failed to initialize ({type(exc).__name__}).",
            }

    try:
        from .engines.paddle_engine import PaddleOCREngine  # noqa: PLC0415

        engine = PaddleOCREngine(use_gpu=settings.OCR_USE_GPU)
        logger.info("[OCR] PaddleOCR engine initialized successfully.")
        return {
            "ocr_engine": engine,
            "engine_name": "paddleocr",
            "is_mock": False,
            "engine_healthy": True,
            "engine_error": None,
        }
    except Exception as exc:  # noqa: BLE001
        logger.exception("[OCR] CRITICAL: PaddleOCR initialization failed: %s", exc)
        if settings.ALLOW_MOCK_FALLBACK:
            logger.warning(
                "[OCR] ALLOW_MOCK_FALLBACK=true -- falling back to MockOCREngine (marked is_mock=True)."
            )
            return {
                "ocr_engine": MockOCREngine(),
                "engine_name": "mock",
                "is_mock": True,
                "engine_healthy": True,
                "engine_error": f"PaddleOCR fallback active: {type(exc).__name__}",
            }
        return {
            "ocr_engine": None,
            "engine_name": "unavailable",
            "is_mock": False,
            "engine_healthy": False,
            "engine_error": f"PaddleOCR failed to initialize ({type(exc).__name__}).",
        }


def _apply_state(target_app: FastAPI, state: dict) -> None:
    for k, v in state.items():
        setattr(target_app.state, k, v)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Preserve pre-injected test engine if tests set app.state.ocr_engine directly
    if getattr(app.state, "ocr_engine", None) is None:
        _apply_state(app, _load_engine_state())
    yield


app = FastAPI(
    title="Legal Metrology OCR Service",
    description="Image preprocessing and text extraction for packaged commodity label compliance.",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_exception_handler(ValueError, validation_exception_handler)
app.add_exception_handler(Exception, generic_exception_handler)

app.include_router(ocr_router, prefix="/api/v1/ocr", tags=["OCR"])


@app.get("/")
def root():
    return {
        "status": "ok",
        "service": "legal-metrology-ocr",
        "version": "0.1.0",
        "docs": "/docs",
        "health": "/health",
        "endpoints": {
            "process_image": "POST /api/v1/ocr/process-image",
            "health": "GET /health",
        },
    }


@app.get("/health")
def health():
    engine = getattr(app.state, "ocr_engine", None)
    if engine is None:
        return JSONResponse(
            status_code=503,
            content={
                "status": "unhealthy",
                "service": "legal-metrology-ocr",
                "healthy": False,
                "engine": getattr(app.state, "engine_name", "unavailable"),
                "is_mock": False,
                "error": getattr(app.state, "engine_error", "OCR engine is not initialized."),
            },
        )

    is_mock = isinstance(engine, MockOCREngine) or bool(getattr(app.state, "is_mock", False))
    engine_name = getattr(app.state, "engine_name", "mock" if is_mock else "paddleocr")
    return {
        "status": "ok",
        "service": "legal-metrology-ocr",
        "healthy": True,
        "engine": engine_name,
        "is_mock": is_mock,
    }
