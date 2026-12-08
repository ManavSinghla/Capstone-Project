"""
ocr_router.py - OCR processing, multi-view reconciliation & geometric calibration endpoints

POST /api/v1/ocr/process-image
  Accepts: multipart/form-data with image file + panel_type + optional package dimensions
  Returns: OcrResponse JSON (including perceptual_hash, region_telemetry, local_calibration,
           and illumination_prominence)

POST /api/v1/ocr/reconcile-views
  Accepts: ReconcileViewsRequest JSON
  Returns: registration, coverage, capture_guidance, registration_transforms,
           correlation_groups, multi_view_prominence

POST /api/v1/ocr/calibrate-and-rectify
  Accepts: multipart/form-data with image file + package_shape + optional dimensions
  Returns: local_calibration, font_calibration, region_telemetry, rectification metadata,
           and optional base64 preview of rectified surface
"""

import base64
import json
import logging
import time
from typing import Optional

import cv2
import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from app.core.config import settings
from app.engines.mock_engine import MockOCREngine
from app.engines.multiorient_hindi_ocr import (
    extract_hindi_blocks,
    extract_rotated_vertical_blocks,
)
from app.ml.inference import (
    analyze_text_blocks,
    get_evaluation_report,
    predict_declaration_class,
)
from app.preprocessing.camera_intrinsics import (
    calibrate_camera_from_chessboards,
    undistort_image_with_intrinsics,
)
from app.preprocessing.font_calibrator import calibrate_and_measure_fonts
from app.preprocessing.image_cleaner import preprocess_color_ocr, resize_if_needed
from app.preprocessing.local_calibrator import (
    calibrate_local_geometry,
    rectify_surface_if_applicable,
    to_local_calibration_summary_dict,
)
from app.preprocessing.prominence_analyzer import analyze_illumination_prominence
from app.preprocessing.quality_checker import assess_quality, compute_region_telemetry
from app.schemas.ocr_schemas import (
    CameraCalibrationResponse,
    FontCalibrationSummary,
    IlluminationProminenceSummary,
    ImageMetadata,
    LocalCalibrationSummary,
    MlAnalysisSummary,
    NormalizedSurfaceCoords,
    OcrResponse,
    PanelType,
    ReconcileViewsRequest,
    RegionTelemetry,
    SurfaceMapSummary,
)
from app.vision import (
    classify_package_panel,
    estimate_surface_coverage,
    generate_capture_guidance,
    map_package_surface,
    register_package_views,
)

router = APIRouter()
logger = logging.getLogger("ocr_service")


def _decode_uploaded_image(contents: bytes) -> np.ndarray:
    if len(contents) == 0:
        raise HTTPException(status_code=422, detail="Uploaded image file is empty.")
    if len(contents) > settings.max_image_size_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"Image exceeds maximum allowed size of {settings.MAX_IMAGE_SIZE_MB}MB.",
        )
    arr = np.frombuffer(contents, dtype=np.uint8)
    image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image is None:
        raise HTTPException(
            status_code=422,
            detail="Could not decode image. Ensure the file is a valid JPEG, PNG, WEBP, or TIFF.",
        )
    return image


def _parse_camera_intrinsics(raw_json: Optional[str]) -> Optional[dict]:
    if not raw_json or not raw_json.strip():
        return None
    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, dict) and parsed.get("camera_matrix") and parsed.get("distortion_coefficients"):
            return parsed
    except Exception:
        return None
    return None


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
    enhance_resolution: bool = Form(True),
    package_height_cm: Optional[float] = Form(None),
    package_width_cm: Optional[float] = Form(None),
    package_shape: str = Form("RECTANGULAR"),
    reference_marker_mm: float = Form(20.0),
    camera_intrinsics: Optional[str] = Form(None),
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

    contents = await file.read()
    image = _decode_uploaded_image(contents)
    h, w, c = image.shape

    # Downscale ultra-high-res images to max 1280px (preserves fine packaging print while guarding 512MB RAM)
    scaled_image, scale = resize_if_needed(image, max_dim=1280)

    parsed_intrinsics = _parse_camera_intrinsics(camera_intrinsics)
    if parsed_intrinsics is not None:
        scaled_image, _ = undistort_image_with_intrinsics(scaled_image, parsed_intrinsics)
        parsed_intrinsics = {**parsed_intrinsics, "already_undistorted": True}

    # Quality assessment & 64-bit dHash on undistorted scaled image
    quality = assess_quality(scaled_image)

    # Color-preserving LAB-CLAHE + sharpening preprocessing
    processed, up_scale = preprocess_color_ocr(scaled_image, enhance_resolution=enhance_resolution)

    is_mock = isinstance(engine, MockOCREngine) or bool(getattr(request.app.state, "is_mock", False))

    def _rescale_blocks(blocks_list, factor: float):
        if not blocks_list:
            return []
        if factor == 1.0 or factor <= 0:
            return [blk.model_copy(deep=True) for blk in blocks_list]
        inv = 1.0 / factor
        rescaled = []
        for blk in blocks_list:
            bb = blk.bounding_box.model_copy(update={
                "x_min": int(round(blk.bounding_box.x_min * inv)),
                "y_min": int(round(blk.bounding_box.y_min * inv)),
                "x_max": int(round(blk.bounding_box.x_max * inv)),
                "y_max": int(round(blk.bounding_box.y_max * inv)),
            })
            upd: dict = {"bounding_box": bb}
            if blk.estimated_font_height_px:
                upd["estimated_font_height_px"] = round(blk.estimated_font_height_px * inv, 1)
            rescaled.append(blk.model_copy(update=upd))
        return rescaled

    def _bbox_iou(a, b) -> float:
        ix1 = max(a.x_min, b.x_min)
        iy1 = max(a.y_min, b.y_min)
        ix2 = min(a.x_max, b.x_max)
        iy2 = min(a.y_max, b.y_max)
        iw = max(0, ix2 - ix1)
        ih = max(0, iy2 - iy1)
        inter = iw * ih
        if inter <= 0:
            return 0.0
        area_a = max(1, (a.x_max - a.x_min) * (a.y_max - a.y_min))
        area_b = max(1, (b.x_max - b.x_min) * (b.y_max - b.y_min))
        return inter / float(area_a + area_b - inter)

    # OCR extraction via injected engine (never fall back silently on failure)
    try:
        text_blocks = _rescale_blocks(engine.extract(processed), up_scale)

        # Adaptive high-contrast upscale fallback if real OCR extracted sparse blocks (< 5)
        if not is_mock and not enhance_resolution and len(text_blocks) < 5:
            fallback_proc, fb_up = preprocess_color_ocr(scaled_image, enhance_resolution=True)
            extra_blocks = _rescale_blocks(engine.extract(fallback_proc), fb_up)
            for cand in extra_blocks:
                if not any(_bbox_iou(cand.bounding_box, ex.bounding_box) >= 0.4 for ex in text_blocks):
                    text_blocks.append(cand)

        # Recover 90-degree rotated vertical stamped strips (MRP, USP, Dates) and Hindi Devanagari labels
        if not is_mock:
            text_blocks = extract_rotated_vertical_blocks(engine, scaled_image, text_blocks)
            text_blocks = extract_hindi_blocks(scaled_image, text_blocks)
    except Exception as exc:  # noqa: BLE001
        logger.exception("OCR extraction failed at runtime: %s", exc)
        raise HTTPException(
            status_code=500,
            detail="OCR extraction failed while processing the uploaded image.",
        ) from exc
    finally:
        import gc
        gc.collect()

    # Sort real OCR blocks in clean reading order (row bands top-to-bottom, left-to-right)
    if not is_mock:
        text_blocks.sort(key=lambda b: (b.bounding_box.y_min // 14, b.bounding_box.x_min))

    # Remap bounding box coordinates back to original unscaled image dimensions
    text_blocks = _rescale_blocks(text_blocks, scale)

    # Run local geometric calibration (ArUco homography, planar quad homography, cylindrical, or uncalibrated)
    local_cal = calibrate_local_geometry(
        scaled_image,
        scale_factor=scale,
        package_height_cm=package_height_cm,
        package_width_cm=package_width_cm,
        package_shape=package_shape,
        reference_marker_mm=reference_marker_mm,
        camera_intrinsics=parsed_intrinsics,
    )

    # Pre-classify semantic declaration fields so statutory font calibration and illumination
    # prominence can evaluate statutory blocks before final ML prominence enrichment
    classified_blocks = [
        b.model_copy(update={
            "ml_prediction": pred["predicted_field"],
            "ml_confidence": pred["ml_confidence"],
        })
        for b, pred in ((b, predict_declaration_class(b.text)) for b in text_blocks)
    ]

    # Calibrate physical scale & measure glyph height in mm using local scale grid
    font_updates, font_summary = calibrate_and_measure_fonts(
        scaled_image=scaled_image,
        scale_factor=scale,
        text_blocks=classified_blocks,
        package_height_cm=package_height_cm,
        package_width_cm=package_width_cm,
        package_shape=package_shape,
        reference_marker_mm=reference_marker_mm,
        local_calibration=local_cal,
    )
    font_blocks = [
        b.model_copy(update=upd) for b, upd in zip(classified_blocks, font_updates)
    ]

    # Lighting-invariant visual prominence & 6 separated risk indicators (advisoryOnly)
    illum_prominence = analyze_illumination_prominence(
        scaled_image=scaled_image,
        scale_factor=scale,
        text_blocks=font_blocks,
        local_calibration=local_cal,
        blur_score=quality["blur_score"],
    )

    # Run trained ML declaration classifier & advisory prominence scorer with illumination context
    enrichments, ml_summary = analyze_text_blocks(
        text_blocks=font_blocks,
        image_width=w,
        image_height=h,
        blur_score=quality["blur_score"],
        glare_percentage=quality.get("glare_percentage") or 0.0,
        illumination_prominence=illum_prominence,
        local_calibration=local_cal,
    )
    enriched_blocks = [
        b.model_copy(update=enrich) for b, enrich in zip(font_blocks, enrichments)
    ]

    # Map package surface geometry, curvature, ORB fingerprint & normalized (u, v) coordinates
    contour_hint = (
        local_cal.get("reference_bbox_px")
        if local_cal.get("method") in ("PACKAGE_CONTOUR", "PLANAR_HOMOGRAPHY", "CYLINDRICAL_RECTIFICATION")
        else (
            font_summary.get("reference_bbox_px")
            if font_summary.get("calibration_method") == "PACKAGE_CONTOUR"
            else None
        )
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

    # 4x4 spatial region telemetry aligned with mapped package surface
    region_telemetry = compute_region_telemetry(
        scaled_image,
        scale_factor=scale,
        surface_summary=surface_summary,
        local_calibration=local_cal,
    )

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
        perceptual_hash=quality["perceptual_hash"],
        region_telemetry=[RegionTelemetry(**rt) for rt in region_telemetry],
        local_calibration=LocalCalibrationSummary(**to_local_calibration_summary_dict(local_cal)),
        illumination_prominence=IlluminationProminenceSummary(**illum_prominence),
    )


@router.post("/reconcile-views")
def reconcile_views(payload: ReconcileViewsRequest):
    """
    Perform cross-view ORB+RANSAC geometric registration, correlation group clustering,
    surface coverage estimation, multi-view lighting comparison, and adaptive capture guidance.
    """
    registration = register_package_views(payload.views)
    coverage = estimate_surface_coverage(
        views=payload.views,
        registration_summary=registration,
        package_shape=payload.package_shape,
    )
    if coverage.get("azimuth_coverage") is not None:
        registration = {
            **registration,
            "azimuth_coverage": coverage["azimuth_coverage"],
            "covered_azimuth_deg": coverage.get("covered_azimuth_deg"),
            "uncovered_angular_gaps_deg": coverage.get("uncovered_angular_gaps_deg"),
        }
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
        "registration_transforms": registration.get("registration_transforms", []),
        "correlation_groups": registration.get("correlation_groups", []),
        "multi_view_prominence": registration.get("multi_view_prominence"),
    }


@router.post("/calibrate-camera", response_model=CameraCalibrationResponse)
async def calibrate_camera(
    files: list[UploadFile] = File(...),
    pattern_cols: int = Form(9),
    pattern_rows: int = Form(6),
    square_size_mm: float = Form(20.0),
) -> CameraCalibrationResponse:
    """
    Calibrate camera intrinsic matrix K and Brown-Conrady radial/tangential lens
    distortion coefficients from >= 3 chessboard calibration images.
    """
    images = []
    for f in files:
        contents = await f.read()
        images.append(_decode_uploaded_image(contents))
    res = calibrate_camera_from_chessboards(
        images=images,
        pattern_size=(pattern_cols, pattern_rows),
        square_size_mm=square_size_mm,
    )
    return CameraCalibrationResponse(**res)


@router.post("/calibrate-and-rectify")
async def calibrate_and_rectify(
    file: UploadFile = File(...),
    package_shape: str = Form("RECTANGULAR"),
    package_height_cm: Optional[float] = Form(None),
    package_width_cm: Optional[float] = Form(None),
    reference_marker_mm: float = Form(20.0),
    panel_type: PanelType = Form(PanelType.PDP),
    include_preview: bool = Form(False),
    camera_intrinsics: Optional[str] = Form(None),
):
    """
    Run local geometric calibration (ArUco / planar homography / cylindrical unwarping /
    explicit uncalibrated fallback), compute 4x4 region telemetry, and optionally return
    a base64-encoded JPEG preview of the rectified surface.
    """
    contents = await file.read()
    image = _decode_uploaded_image(contents)
    scaled_image, scale = resize_if_needed(image, max_dim=1280)
    parsed_intrinsics = _parse_camera_intrinsics(camera_intrinsics)
    if parsed_intrinsics is not None:
        scaled_image, _ = undistort_image_with_intrinsics(scaled_image, parsed_intrinsics)
        parsed_intrinsics = {**parsed_intrinsics, "already_undistorted": True}

    local_cal = calibrate_local_geometry(
        scaled_image,
        scale_factor=scale,
        package_height_cm=package_height_cm,
        package_width_cm=package_width_cm,
        package_shape=package_shape,
        reference_marker_mm=reference_marker_mm,
        camera_intrinsics=parsed_intrinsics,
    )
    rectified_img, rect_applied = rectify_surface_if_applicable(
        scaled_image, local_cal, scale_factor=scale
    )

    _, font_summary = calibrate_and_measure_fonts(
        scaled_image=scaled_image,
        scale_factor=scale,
        text_blocks=[],
        package_height_cm=package_height_cm,
        package_width_cm=package_width_cm,
        package_shape=package_shape,
        reference_marker_mm=reference_marker_mm,
        local_calibration=local_cal,
    )

    contour_hint = (
        local_cal.get("reference_bbox_px")
        if local_cal.get("method") in ("PACKAGE_CONTOUR", "PLANAR_HOMOGRAPHY", "CYLINDRICAL_RECTIFICATION")
        else None
    )
    _, surface_summary = map_package_surface(
        scaled_image=scaled_image,
        scale_factor=scale,
        text_blocks=[],
        declared_panel_type=panel_type.value,
        package_shape=package_shape,
        contour_bbox_orig=contour_hint,
    )
    region_telemetry = compute_region_telemetry(
        scaled_image,
        scale_factor=scale,
        surface_summary=surface_summary,
        local_calibration=local_cal,
    )

    preview_b64: Optional[str] = None
    rect_dims: Optional[dict[str, int]] = None
    if rect_applied:
        rect_dims = {
            "width": int(rectified_img.shape[1]),
            "height": int(rectified_img.shape[0]),
        }
        if include_preview:
            ok, buf = cv2.imencode(".jpg", rectified_img)
            if ok:
                preview_b64 = base64.b64encode(buf.tobytes()).decode("ascii")

    return {
        "success": True,
        "local_calibration": to_local_calibration_summary_dict(local_cal),
        "font_calibration": font_summary,
        "region_telemetry": region_telemetry,
        "rectified_image_dimensions": rect_dims,
        "rectification_applied": rect_applied,
        "rectified_preview_b64": preview_b64,
    }
