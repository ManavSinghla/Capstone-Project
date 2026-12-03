"""
exceptions.py - Custom exception handlers for FastAPI
"""

import logging
from fastapi import Request
from fastapi.responses import JSONResponse

logger = logging.getLogger("ocr_service")


async def validation_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"success": False, "error": str(exc)},
    )


async def generic_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception on %s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(
        status_code=500,
        content={"success": False, "error": f"An unexpected OCR service error occurred ({type(exc).__name__})."},
    )
