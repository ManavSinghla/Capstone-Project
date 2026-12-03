"""
ocr_schemas.py - Pydantic schemas for OCR request/response

These types form the HTTP contract between Express and FastAPI.
Any change here must be reflected in backend/src/services/ocr-client.service.js.
"""

from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field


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


class ReconcileViewsRequest(BaseModel):
    package_shape: str = "RECTANGULAR"
    views: list[dict] = []
    detected_fields: list[str] = []
    low_confidence_fields: list[dict] = []
    conflicts: list[dict] = []
