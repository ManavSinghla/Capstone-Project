"""
coverage_estimator.py - Package Surface Coverage & Uncertainty Estimation

Tracks which physical panels of a packaged commodity have been captured, accounts for
image fidelity & geometric duplicates, and decides whether surface coverage is complete
enough to confirm missing declarations.
"""

from __future__ import annotations

from typing import Any

ALL_PANEL_TYPES = ["PDP", "BACK", "SIDE_LEFT", "SIDE_RIGHT", "TOP", "BOTTOM"]
REQUIRED_PANELS = ["PDP", "BACK"]


def estimate_surface_coverage(
    views: list[dict[str, Any]],
    registration_summary: dict[str, Any],
    package_shape: str = "RECTANGULAR",
) -> dict[str, Any]:
    """
    Compute surface-by-surface coverage status and uncertainty across uploaded views.
    """
    duplicate_ids = set(registration_summary.get("duplicate_view_ids") or [])
    view_confs = registration_summary.get("view_registration_confidence") or {}

    panel_records: dict[str, dict[str, Any]] = {}
    for pt in ALL_PANEL_TYPES:
        panel_records[pt] = {
            "panel_type": pt,
            "status": "REQUIRED_UNCAPTURED" if pt in REQUIRED_PANELS else "OPTIONAL_UNCAPTURED",
            "captured_image_ids": [],
            "quality_score": 0.0,
            "registration_confidence": 0.0,
            "effective_coverage": 0.0,
            "is_curved_or_skewed": False,
            "calibration_valid": False,
        }

    for v in views:
        vid = str(v.get("image_id") or "")
        pt = str(v.get("panel_type") or "PDP").upper()
        if pt not in panel_records:
            pt = "PDP"

        qual = v.get("quality") or {}
        blur_score = float(
            qual.get("blur_score")
            if qual.get("blur_score") is not None
            else (v.get("blur_score") if v.get("blur_score") is not None else 120.0)
        )
        glare_pct = float(
            qual.get("glare_percentage")
            if qual.get("glare_percentage") is not None
            else (v.get("glare_percentage") if v.get("glare_percentage") is not None else 0.0)
        )
        is_blurry = bool(qual.get("is_blurry", blur_score < 100.0))
        blur_factor = max(0.25, min(1.0, blur_score / 120.0)) * (0.6 if is_blurry else 1.0)
        glare_factor = max(0.30, 1.0 - (glare_pct / 80.0))
        q_score = round(blur_factor * glare_factor, 3)

        reg_conf = float(view_confs.get(vid, 0.75))
        smap = v.get("surface_map") or {}
        is_curved = bool(smap.get("is_curved_surface", False)) or float(smap.get("perspective_skew_deg") or 0.0) >= 8.0
        local_cal = v.get("local_calibration") or {}
        cal_valid = bool(local_cal.get("is_calibrated") and local_cal.get("is_valid"))

        rec = panel_records[pt]
        rec["captured_image_ids"].append(vid)
        if vid in duplicate_ids and len(rec["captured_image_ids"]) > 1:
            continue

        rec["status"] = "CAPTURED"
        rec["quality_score"] = max(rec["quality_score"], q_score)
        rec["registration_confidence"] = max(rec["registration_confidence"], reg_conf)
        rec["effective_coverage"] = round(max(rec["effective_coverage"], q_score * reg_conf), 3)
        rec["is_curved_or_skewed"] = rec["is_curved_or_skewed"] or is_curved
        rec["calibration_valid"] = rec["calibration_valid"] or cal_valid

    covered_panels = [pt for pt, r in panel_records.items() if r["status"] == "CAPTURED"]
    missing_required = [pt for pt in REQUIRED_PANELS if panel_records[pt]["status"] != "CAPTURED"]

    # Cylindrical wrap-around packs with >= 3 distinct views can achieve full coverage even if labeled side views
    distinct_views = int(registration_summary.get("effective_distinct_views") or len(covered_panels))
    if package_shape.upper() == "CYLINDRICAL" and "PDP" in covered_panels and distinct_views >= 3:
        all_required_covered = True
        missing_required = []
    else:
        all_required_covered = len(missing_required) == 0

    req_scores = [panel_records[pt]["effective_coverage"] for pt in REQUIRED_PANELS]
    coverage_ratio = round(sum(req_scores) / float(len(REQUIRED_PANELS)), 3)

    return {
        "package_shape": package_shape,
        "covered_panels": covered_panels,
        "missing_required_panels": missing_required,
        "coverage_ratio": coverage_ratio,
        "all_required_surfaces_covered": all_required_covered,
        "surfaces": list(panel_records.values()),
    }
