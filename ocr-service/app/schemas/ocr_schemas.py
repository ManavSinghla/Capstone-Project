"""
ocr_schemas.py - Pydantic schemas for OCR request/response

These types form the HTTP contract between Express and FastAPI.
Any change here must be reflected in backend/src/services/ocr-client.service.js.
"""

from enum import Enum
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field, field_validator


class PanelType(str, Enum):
    AUTO = "AUTO"
    PDP = "PDP"
    BACK = "BACK"
    SIDE_LEFT = "SIDE_LEFT"
    SIDE_RIGHT = "SIDE_RIGHT"
    TOP = "TOP"
    BOTTOM = "BOTTOM"


class BoundingBox(BaseModel):
    x_min: int
    y_min: int
    x_max: int
    y_max: int


class NormalizedSurfaceCoords(BaseModel):
    u_min: float
    v_min: float
    u_max: float
    v_max: float


class TextBlock(BaseModel):
    id: str
    text: str
    confidence: float = Field(ge=0.0, le=1.0)
    bounding_box: BoundingBox
    estimated_font_height_px: Optional[float] = None
    measured_font_height_mm: Optional[float] = None
    ml_prediction: Optional[str] = None
    ml_confidence: Optional[float] = None
    prominence_risk: Optional[str] = None
    prominence_risk_score: Optional[float] = None
    panel_type: Optional[str] = None
    normalized_surface_coords: Optional[NormalizedSurfaceCoords] = None


class OrbFingerprint(BaseModel):
    keypoint_count: int = 0
    points_norm: list[list[float]] = []
    descriptors_b64: str = ""


class SurfaceMapSummary(BaseModel):
    panel_type: str
    detected_panel_type: Optional[str] = None
    panel_detection_confidence: Optional[float] = None
    panel_detection_reasons: list[str] = []
    boundary_detected: bool
    surface_bbox_px: list[int]
    surface_area_ratio: float
    curvature_score: float
    is_curved_surface: bool
    perspective_skew_deg: float
    orb_fingerprint: OrbFingerprint


class StatutoryFontMeasurement(BaseModel):
    field: str
    text: str
    glyph_height_px: float
    height_mm: float


class FontCalibrationSummary(BaseModel):
    is_calibrated: bool
    calibration_method: str
    pixels_per_mm: Optional[float] = None
    reference_bbox_px: Optional[list[int]] = None
    min_statutory_font_mm: Optional[float] = None
    statutory_measurements: list[StatutoryFontMeasurement] = []


class MlAnalysisSummary(BaseModel):
    classifier_model: str
    dark_pattern_model: str
    blocks_classified: int
    predicted_fields: dict[str, int]
    dark_pattern_score: float
    dark_pattern_risk: str
    prominence_warnings: list[str]


class ImageMetadata(BaseModel):
    width: int
    height: int
    channels: int
    blur_score: float
    is_blurry: bool
    glare_percentage: Optional[float] = None


class RegionTelemetry(BaseModel):
    row: int
    col: int
    u_min: float
    v_min: float
    u_max: float
    v_max: float
    blur_score: float = 0.0
    glare_ratio: float = 0.0
    shadow_ratio: float = 0.0
    contrast_score: float = 0.0
    local_px_per_mm: Optional[float] = None
    perspective_angle_deg: float = 0.0
    curvature_penalty: float = 0.0
    fine_text_edge_density: float = 0.0
    is_rectified: bool = False


class LocalCalibrationSummary(BaseModel):
    method: Literal[
        "ARUCO_MARKER",
        "PLANAR_HOMOGRAPHY",
        "CYLINDRICAL_RECTIFICATION",
        "PACKAGE_CONTOUR",
        "UNCALIBRATED",
    ] = "UNCALIBRATED"
    is_calibrated: bool = False
    is_valid: bool = False
    global_px_per_mm: Optional[float] = None
    local_px_per_mm_grid: Optional[list[list[float]]] = None
    homography_matrix: Optional[list[list[float]]] = None
    cylindrical_params: Optional[dict[str, Any]] = None
    distortion_residual_px: Optional[float] = None
    aruco_marker_ids: list[int] = []
    reference_bbox_px: Optional[list[int]] = None
    uncertainty_std_ratio: Optional[float] = None
    fallback_reason: Optional[str] = None
    intrinsics_calibrated: bool = False
    intrinsics_rms_px: Optional[float] = None
    distortion_coefficients: Optional[list[float]] = None
    plumbline_distortion_residual_px: Optional[float] = None


class IlluminationProminenceSummary(BaseModel):
    illumination_normalized: bool = True
    glare_percentage: float = 0.0
    shadow_percentage: float = 0.0
    mean_local_contrast: float = 0.0
    per_block_contrast: list[dict[str, Any]] = []
    risk_indicators: dict[str, Any] = {}


class RegistrationTransform(BaseModel):
    source_image_id: str
    target_image_id: str
    relationship: str
    homography_matrix: Optional[list[list[float]]] = None
    orb_good_matches: int = 0
    ransac_inliers: int = 0
    text_jaccard: float = 0.0
    phash_distance: Optional[int] = None
    overlap_ratio: float = 0.0
    viewpoint_similarity: float = 0.0
    correlation_group_id: Optional[str] = None


class MultiViewProminenceSummary(BaseModel):
    consistent_lighting_views: int = 0
    glare_artifact_views: list[str] = []
    shadow_artifact_views: list[str] = []
    low_printed_prominence_blocks: list[dict[str, Any]] = []
    view_comparisons: list[dict[str, Any]] = []
    advisory_only: bool = True


class OcrResponse(BaseModel):
    success: bool
    processing_time_ms: int
    engine: str = "paddleocr"
    is_mock: bool = False
    image_metadata: ImageMetadata
    text_blocks: list[TextBlock]
    full_extracted_text: str
    ml_analysis: Optional[MlAnalysisSummary] = None
    font_calibration: Optional[FontCalibrationSummary] = None
    surface_map: Optional[SurfaceMapSummary] = None
    detected_panel_type: Optional[str] = None
    panel_detection_confidence: Optional[float] = None
    perceptual_hash: Optional[str] = None
    region_telemetry: Optional[list[RegionTelemetry]] = None
    local_calibration: Optional[LocalCalibrationSummary] = None
    illumination_prominence: Optional[IlluminationProminenceSummary] = None


class ReconcileViewItem(BaseModel):
    image_id: Optional[str] = None
    panel_type: Optional[str] = None
    surface_map: Optional[dict[str, Any]] = None
    text_blocks: list[dict[str, Any]] = []
    quality: Optional[dict[str, Any]] = None
    blur_score: Optional[float] = None
    glare_percentage: Optional[float] = None
    perceptual_hash: Optional[str] = None
    local_calibration: Optional[LocalCalibrationSummary] = None
    illumination_prominence: Optional[IlluminationProminenceSummary] = None
    image_dimensions: Optional[dict[str, Any]] = None

    model_config = {"extra": "allow"}


class ReconcileViewsRequest(BaseModel):
    package_shape: str = "RECTANGULAR"
    views: list[dict[str, Any]] = []
    detected_fields: list[str] = []
    low_confidence_fields: list[dict[str, Any]] = []
    conflicts: list[dict[str, Any]] = []

    @field_validator("views", mode="before")
    @classmethod
    def _validate_views(cls, value: Any) -> list[dict[str, Any]]:
        if value is None:
            return []
        if not isinstance(value, list):
            raise ValueError("views must be a list")
        validated: list[dict[str, Any]] = []
        for item in value:
            if not isinstance(item, dict):
                raise ValueError("each view in views must be an object")
            # Validate optional research fields if provided while preserving dict representation
            if item.get("local_calibration") is not None:
                LocalCalibrationSummary.model_validate(item["local_calibration"])
            if item.get("illumination_prominence") is not None:
                IlluminationProminenceSummary.model_validate(item["illumination_prominence"])
            if item.get("perceptual_hash") is not None and not isinstance(item["perceptual_hash"], str):
                raise ValueError("perceptual_hash must be a string")
            if item.get("image_dimensions") is not None and not isinstance(item["image_dimensions"], dict):
                raise ValueError("image_dimensions must be an object")
            validated.append(item)
        return validated


class ReconcileViewsResponse(BaseModel):
    success: bool = True
    registration: dict[str, Any]
    coverage: dict[str, Any]
    capture_guidance: dict[str, Any]
    registration_transforms: Optional[list[RegistrationTransform]] = None
    correlation_groups: Optional[list[dict[str, Any]]] = None
    multi_view_prominence: Optional[MultiViewProminenceSummary] = None


class CalibrateRectifyRequest(BaseModel):
    package_shape: str = "RECTANGULAR"
    package_height_cm: Optional[float] = None
    package_width_cm: Optional[float] = None
    reference_marker_mm: float = 20.0
    panel_type: PanelType = PanelType.PDP


class CameraCalibrationResponse(BaseModel):
    is_calibrated: bool
    camera_matrix: Optional[list[list[float]]] = None
    distortion_coefficients: Optional[list[float]] = None
    image_size: Optional[list[int]] = None
    rms_reprojection_error_px: Optional[float] = None
    mean_view_error_px: Optional[float] = None
    per_view_errors_px: list[float] = []
    views_submitted: int = 0
    views_used: int = 0
    error: Optional[str] = None


class CalibrateRectifyResponse(BaseModel):
    success: bool = True
    local_calibration: LocalCalibrationSummary
    font_calibration: Optional[FontCalibrationSummary] = None
    region_telemetry: list[RegionTelemetry] = []
    rectified_image_dimensions: Optional[dict[str, int]] = None
    rectification_applied: bool = False
    rectified_preview_b64: Optional[str] = None
