"""Multi-surface computer vision pipeline: surface mapping, view registration, coverage & capture guidance."""

from .package_surface_mapper import map_package_surface
from .view_registration import register_package_views
from .coverage_estimator import estimate_surface_coverage
from .capture_guidance import generate_capture_guidance
from .panel_classifier import classify_package_panel

__all__ = [
    "map_package_surface",
    "register_package_views",
    "estimate_surface_coverage",
    "generate_capture_guidance",
    "classify_package_panel",
]
