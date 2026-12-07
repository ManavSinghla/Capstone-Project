"""
rapid_engine.py - RapidOCR (ONNX Runtime PP-OCRv4) implementation of AbstractOCREngine

Runs PaddleOCR PP-OCRv4 detection/recognition models via lightweight ONNX Runtime
(~120MB RSS, fast on macOS Apple Silicon and Linux CPU) for full local execution
without requiring heavy C++ PaddlePaddle builds.
"""

import uuid
import numpy as np
from .base import AbstractOCREngine
from ..schemas.ocr_schemas import TextBlock, BoundingBox


class RapidOCREngine(AbstractOCREngine):
    """ONNX Runtime PP-OCRv4 text detection & recognition engine."""

    def __init__(self):
        from rapidocr_onnxruntime import RapidOCR  # noqa: PLC0415

        try:
            self._ocr = RapidOCR(
                det_thresh=0.22,
                det_box_thresh=0.45,
                det_unclip_ratio=1.8,
                text_score=0.35,
            )
        except TypeError:
            self._ocr = RapidOCR()

    def extract(self, image: np.ndarray) -> list[TextBlock]:
        results, _ = self._ocr(image)
        blocks: list[TextBlock] = []
        for item in (results or []):
            if not item or len(item) < 3:
                continue
            bbox_pts, text, conf = item[0], item[1], item[2]
            if not text or not str(text).strip():
                continue
            xs = [int(round(float(p[0]))) for p in bbox_pts]
            ys = [int(round(float(p[1]))) for p in bbox_pts]
            blocks.append(
                TextBlock(
                    id=str(uuid.uuid4()),
                    text=str(text).strip(),
                    confidence=round(min(1.0, max(0.0, float(conf))), 4),
                    bounding_box=BoundingBox(
                        x_min=min(xs),
                        y_min=min(ys),
                        x_max=max(xs),
                        y_max=max(ys),
                    ),
                    estimated_font_height_px=float(max(ys) - min(ys)),
                )
            )
        blocks.sort(key=lambda b: (b.bounding_box.y_min // 14, b.bounding_box.x_min))
        return blocks
