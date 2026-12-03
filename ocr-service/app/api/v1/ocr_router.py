"""
ocr_router.py - OCR processing endpoint

POST /api/v1/ocr/process-image
  Accepts: multipart/form-data with image file + panel_type
  Returns: OcrResponse JSON

The concrete OCR engine is injected at startup via app state:
  - Production: PaddleOCREngine
  - Explicit mock mode / tests: MockOCREngine (marked is_mock=True)
"""

import logging
import time
from typing import Optional
import cv2
import numpy as np
from fastapi import APIRouter, UploadFile, File, Form, HTTPException, Request
from app.schemas.ocr_schemas import (
    OcrResponse,
    ImageMetadata,
    PanelType,
    MlAnalysisSummary,
    FontCalibrationSummary,
    SurfaceMapSummary,
    NormalizedSurfaceCoords,
    ReconcileViewsRequest,
)
from app.preprocessing.quality_checker import assess_quality
from app.preprocessing.image_cleaner import preprocess, resize_if_needed
from app.preprocessing.font_calibrator import calibrate_and_measure_fonts
from app.vision import (
    map_package_surface,
    register_package_views,
    estimate_surface_coverage,
    generate_capture_guidance,
    classify_package_panel,
)
from app.core.config import settings
from app.engines.mock_engine import MockOCREngine
from app.ml.inference import analyze_text_blocks, get_evaluation_report

router = APIRouter()
logger = logging.getLogger("ocr_service")


@router.get("/model-metrics")
def model_metrics():
    """Return verified dataset composition and ML evaluation benchmarks."""
    return {
        "success": True,
        **get_evaluation_report(),
    }


@router.post("/process-image", response_model=OcrResponse)
async def process_image(
    request: Request,
    file: UploadFile = File(...),
    panel_type: PanelType = Form(PanelType.PDP),
    enhance_resolution: bool = Form(False),
    package_height_cm: Optional[float] = Form(None),
    package_width_cm: Optional[float] = Form(None),
    package_shape: str = Form("RECTANGULAR"),
    reference_marker_mm: float = Form(20.0),
) -> OcrResponse:
    """
    Preprocess the uploaded image and run OCR text extraction.
    Returns 503 if the OCR engine is unavailable (never silently mocks in production).
    """
    engine = getattr(request.app.state, "ocr_engine", None)
    if engine is None:
        raise HTTPException(
            status_code=503,
            detail="OCR engine is unavailable. Real OCR failed to initialize and mock fallback is disabled.",
        )

    start_ms = int(time.time() * 1000)

    # Validate file size
    contents = await file.read()
    if len(contents) == 0:
        raise HTTPException(status_code=422, detail="Uploaded image file is empty.")
    if len(contents) > settings.max_image_size_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"Image exceeds maximum allowed size of {settings.MAX_IMAGE_SIZE_MB}MB.",
        )

    # Decode image from bytes
    arr = np.frombuffer(contents, dtype=np.uint8)
    image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image is None:
        raise HTTPException(
            status_code=422,
            detail="Could not decode image. Ensure the file is a valid JPEG, PNG, WEBP, or TIFF.",
        )

    h, w, c = image.shape

    # Downscale high-resolution images to max 800px to protect 512MB RAM ceiling
    scaled_image, scale = resize_if_needed(image, max_dim=800)

    # Quality assessment on scaled image
    quality = assess_quality(scaled_image)

    # Preprocessing
    processed = preprocess(scaled_image)

    # OCR extraction via injected engine (never fall back silently on failure)
    try:
        text_blocks = engine.extract(processed)
    except Exception as exc:  # noqa: BLE001
        logger.exception("OCR extraction failed at runtime: %s", exc)
        raise HTTPException(
            status_code=500,
            detail="OCR extraction failed while processing the uploaded image.",
        ) from exc
    finally:
        import gc
        gc.collect()

    # Remap bounding box coordinates back to original unscaled image dimensions
    if scale != 1.0 and scale > 0:
        inv = 1.0 / scale
        for b in text_blocks:
            b.bounding_box.x_min = int(round(b.bounding_box.x_min * inv))
            b.bounding_box.y_min = int(round(b.bounding_box.y_min * inv))
            b.bounding_box.x_max = int(round(b.bounding_box.x_max * inv))
            b.bounding_box.y_max = int(round(b.bounding_box.y_max * inv))
            if b.estimated_font_height_px:
                b.estimated_font_height_px = round(b.estimated_font_height_px * inv, 1)

    # Run trained ML declaration classifier & dark-pattern prominence scorer
    enrichments, ml_summary = analyze_text_blocks(
        text_blocks=text_blocks,
        image_width=w,
        image_height=h,
        blur_score=quality["blur_score"],
        glare_percentage=quality.get("glare_percentage") or 0.0,
    )
    enriched_blocks = [
        b.model_copy(update=enrich) for b, enrich in zip(text_blocks, enrichments)
    ]

    # Calibrate physical scale (ArUco marker or package contour) & measure glyph height in mm
    font_updates, font_summary = calibrate_and_measure_fonts(
        scaled_image=scaled_image,
        scale_factor=scale,
        text_blocks=enriched_blocks,
        package_height_cm=package_height_cm,
        package_width_cm=package_width_cm,
        package_shape=package_shape,
        reference_marker_mm=reference_marker_mm,
    )
    enriched_blocks = [
        b.model_copy(update=upd) for b, upd in zip(enriched_blocks, font_updates)
    ]

    # Map package surface geometry, curvature, ORB fingerprint & normalized (u, v) coordinates
    contour_hint = (
        font_summary.get("reference_bbox_px")
        if font_summary.get("calibration_method") == "PACKAGE_CONTOUR"
        else None
    )
    surface_updates, surface_summary = map_package_surface(
        scaled_image=scaled_image,
        scale_factor=scale,
        text_blocks=enriched_blocks,
        declared_panel_type=panel_type.value,
        package_shape=package_shape,
        contour_bbox_orig=contour_hint,
    )

    panel_classification = classify_package_panel(
        scaled_image=scaled_image,
        text_blocks=enriched_blocks,
        surface_summary=surface_summary,
        declared_panel_type=panel_type.value,
        package_shape=package_shape,
    )
    resolved_panel = panel_classification["resolved_panel_type"]
    surface_summary["panel_type"] = resolved_panel
    surface_summary["detected_panel_type"] = panel_classification["detected_panel_type"]
    surface_summary["panel_detection_confidence"] = panel_classification["panel_detection_confidence"]
    surface_summary["panel_detection_reasons"] = panel_classification["panel_detection_reasons"]

    enriched_blocks = [
        b.model_copy(update={
            "panel_type": resolved_panel,
            "normalized_surface_coords": NormalizedSurfaceCoords(**upd["normalized_surface_coords"]),
        })
        for b, upd in zip(enriched_blocks, surface_updates)
    ]

    is_mock = isinstance(engine, MockOCREngine) or bool(getattr(request.app.state, "is_mock", False))
    engine_name = getattr(request.app.state, "engine_name", "mock" if is_mock else "paddleocr")

    full_text = "\n".join(b.text for b in enriched_blocks)
    elapsed_ms = int(time.time() * 1000) - start_ms

    return OcrResponse(
        success=True,
        processing_time_ms=elapsed_ms,
        engine=engine_name,
        is_mock=is_mock,
        image_metadata=ImageMetadata(
            width=w,
            height=h,
            channels=c,
            blur_score=quality["blur_score"],
            is_blurry=quality["is_blurry"],
            glare_percentage=quality["glare_percentage"],
        ),
        text_blocks=enriched_blocks,
        full_extracted_text=full_text,
        ml_analysis=MlAnalysisSummary(**ml_summary),
        font_calibration=FontCalibrationSummary(**font_summary),
        surface_map=SurfaceMapSummary(**surface_summary),
        detected_panel_type=panel_classification["detected_panel_type"],
        panel_detection_confidence=panel_classification["panel_detection_confidence"],
    )


@router.post("/reconcile-views")
def reconcile_views(payload: ReconcileViewsRequest):
    """
    Perform cross-view ORB+RANSAC geometric registration, surface coverage estimation,
    and uncertainty-driven next-capture guidance across multiple uploaded panel views.
    """
    registration = register_package_views(payload.views)
    coverage = estimate_surface_coverage(
        views=payload.views,
        registration_summary=registration,
        package_shape=payload.package_shape,
    )
    guidance = generate_capture_guidance(
        coverage_report=coverage,
        views=payload.views,
        detected_fields=payload.detected_fields,
        low_confidence_fields=payload.low_confidence_fields,
        conflicts=payload.conflicts,
    )
    return {
        "success": True,
        "registration": registration,
        "coverage": coverage,
        "capture_guidance": guidance,
    }
