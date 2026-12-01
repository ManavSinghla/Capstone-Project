"""
ocr_schemas.py - Pydantic schemas for OCR request/response

These types form the HTTP contract between Express and FastAPI.
Any change here must be reflected in backend/src/services/ocr-client.service.js.
"""

from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field


class PanelType(str, Enum):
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


class TextBlock(BaseModel):
    id: str
    text: str
    confidence: float = Field(ge=0.0, le=1.0)
    bounding_box: BoundingBox
    estimated_font_height_px: Optional[float] = None
    ml_prediction: Optional[str] = None
    ml_confidence: Optional[float] = None
    prominence_risk: Optional[str] = None
    prominence_risk_score: Optional[float] = None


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
