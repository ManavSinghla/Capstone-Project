"""Lightweight NumPy-native ML inference modules for Legal Metrology OCR."""

from .inference import (
    analyze_text_blocks,
    get_evaluation_report,
    predict_declaration_class,
    score_dark_pattern_block,
)

__all__ = [
    "analyze_text_blocks",
    "get_evaluation_report",
    "predict_declaration_class",
    "score_dark_pattern_block",
]
