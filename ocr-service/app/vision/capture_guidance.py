"""
capture_guidance.py - Adaptive Uncertainty-Driven Next-Capture Guidance

Computes information-gain priority across uncaptured surfaces, low-confidence statutory
fields, image quality issues, and cross-panel conflicts to tell the operator which panel
or region to capture next.

Respects local_calibration.is_valid: numerical pose hints (tilt_deg, distance_delta_cm)
are emitted ONLY when reliable camera geometry is calibrated and valid; otherwise
qualitative instructions are emitted (geometry_guidance_type = "QUALITATIVE").
"""

from __future__ import annotations

from typing import Any, Optional

# Typical physical panel placement heuristics for Indian pre-packaged commodities
BACK_PANEL_TYPICAL_FIELDS = {
    "manufacturer",
    "customer_care",
    "country_of_origin",
    "mfg_date",
    "expiry_date",
}

PDP_TYPICAL_FIELDS = {"mrp", "net_quantity", "generic_name", "unit_sale_price"}


def _extract_valid_geometry_hint(
    target_panel: str,
    views: list[dict[str, Any]],
) -> tuple[str, Optional[dict[str, float]]]:
    """
    Determine whether numerical pose hints are justified by valid local calibration.
    Never fabricates angles/distances when local_calibration.is_valid is False.
    """
    matching = [
        v for v in (views or [])
        if str(v.get("panel_type") or "").upper() == target_panel.upper()
    ]
    candidates = matching if matching else list(views or [])

    for v in candidates:
        lc = v.get("local_calibration") or {}
        if (
            bool(lc.get("is_calibrated"))
            and bool(lc.get("is_valid"))
            and str(lc.get("method") or "UNCALIBRATED") != "UNCALIBRATED"
        ):
            smap = v.get("surface_map") or {}
            skew = float(smap.get("perspective_skew_deg") or 0.0)
            px_per_mm = float(lc.get("global_px_per_mm") or 12.0)
            tilt_deg = round(-skew, 1) if skew > 3.0 else 0.0
            if px_per_mm < 15.0:
                distance_delta_cm = round(-max(2.0, min(15.0, (15.0 - px_per_mm) * 0.8)), 1)
            else:
                distance_delta_cm = 0.0
            return "NUMERICAL", {
                "tilt_deg": tilt_deg,
                "distance_delta_cm": distance_delta_cm,
                "observed_px_per_mm": round(px_per_mm, 2),
            }

    return "QUALITATIVE", None


def _decorate_action(action_dict: dict[str, Any], views: list[dict[str, Any]]) -> dict[str, Any]:
    g_type, pose_hint = _extract_valid_geometry_hint(action_dict.get("target_panel", "PDP"), views)
    action_dict["geometry_guidance_type"] = g_type
    action_dict["numerical_pose_hint"] = pose_hint
    return action_dict


def generate_capture_guidance(
    coverage_report: dict[str, Any],
    views: list[dict[str, Any]],
    detected_fields: list[str],
    low_confidence_fields: list[dict[str, Any]] | None = None,
    conflicts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Determine prioritized next image capture instructions based on surface coverage
    and declaration uncertainty.
    """
    detected_set = set(detected_fields or [])
    covered = set(coverage_report.get("covered_panels") or [])
    missing_req = coverage_report.get("missing_required_panels") or []
    low_conf = low_confidence_fields or []
    conflict_list = conflicts or []

    actions: list[dict[str, Any]] = []

    # 1. Cross-panel conflict resolution takes highest priority
    for c in conflict_list:
        actions.append(_decorate_action({
            "action": "RECAPTURE_CONFLICT_RESOLUTION",
            "target_panel": c.get("panels", ["BACK"])[-1],
            "priority": "HIGH",
            "reason": f"Conflicting values detected for {c.get('field')} across panels ({c.get('summary')}). Capture a clear close-up to confirm.",
            "target_fields": [c.get("field")],
        }, views))

    # 2. Missing PDP (Front Panel)
    if "PDP" not in covered:
        missing_pdp_fields = sorted(PDP_TYPICAL_FIELDS - detected_set)
        actions.append(_decorate_action({
            "action": "CAPTURE_PANEL",
            "target_panel": "PDP",
            "priority": "HIGH",
            "reason": "Capture the Principal Display Panel (Front) flat under even diffused lighting to verify MRP, Net Quantity, and Generic Name.",
            "target_fields": missing_pdp_fields,
        }, views))

    # 3. Missing BACK panel with unverified back declarations
    missing_back_fields = sorted(BACK_PANEL_TYPICAL_FIELDS - detected_set)
    if "BACK" in missing_req or ("BACK" not in covered and len(missing_back_fields) > 0):
        actions.append(_decorate_action({
            "action": "CAPTURE_PANEL",
            "target_panel": "BACK",
            "priority": "HIGH",
            "reason": f"Capture the BACK panel to verify {len(missing_back_fields)} unconfirmed declaration(s): {', '.join(f.replace('_', ' ').upper() for f in missing_back_fields[:4])}.",
            "target_fields": missing_back_fields,
        }, views))

    # 4. Low quality or low confidence recapture recommendations
    for lc in low_conf:
        actions.append(_decorate_action({
            "action": "RECAPTURE_LOW_CONFIDENCE",
            "target_panel": lc.get("panel_type", "PDP"),
            "priority": "MEDIUM",
            "reason": f"Re-capture {lc.get('panel_type', 'PDP')} for sharper focus on {lc.get('field', 'declaration').replace('_', ' ')} (confidence {round(float(lc.get('confidence', 0)) * 100)}%).",
            "target_fields": [lc.get("field")],
        }, views))

    # 5. Blurry / high glare / shadow / uncalibrated quality feedback
    for v in views:
        qual = v.get("quality") or {}
        pt = v.get("panel_type", "PDP")
        blur_val = qual.get("blur_score") if qual.get("blur_score") is not None else v.get("blur_score")
        glare_val = qual.get("glare_percentage") if qual.get("glare_percentage") is not None else v.get("glare_percentage")
        is_blurry = bool(qual.get("is_blurry")) or (blur_val is not None and float(blur_val) < 100.0)
        is_glary = glare_val is not None and float(glare_val) > 25.0
        if is_blurry or is_glary:
            issue = "motion blur" if is_blurry else "reflective foil glare"
            actions.append(_decorate_action({
                "action": "IMPROVE_CAPTURE_QUALITY",
                "target_panel": pt,
                "priority": "MEDIUM",
                "reason": f"{pt} photo shows {issue}; tilt slightly away from overhead light or steady camera if declarations remain unread.",
                "target_fields": [],
            }, views))

    # 6. Side panel fallback if BACK + PDP captured but manufacturer/origin still missing
    if "PDP" in covered and "BACK" in covered and missing_back_fields:
        next_side = "SIDE_LEFT" if "SIDE_LEFT" not in covered else ("SIDE_RIGHT" if "SIDE_RIGHT" not in covered else None)
        if next_side:
            actions.append(_decorate_action({
                "action": "CAPTURE_PANEL",
                "target_panel": next_side,
                "priority": "MEDIUM",
                "reason": f"Front and Back captured, but {', '.join(missing_back_fields)} remain unverified. Check and capture {next_side.replace('_', ' ')} panel.",
                "target_fields": missing_back_fields,
            }, views))

    if not actions:
        return {
            "status": "COMPLETE",
            "recommended_next_panel": None,
            "summary": "Required package surfaces captured with sufficient clarity for statutory review.",
            "geometry_guidance_type": _extract_valid_geometry_hint("PDP", views)[0],
            "actions": [],
        }

    # Deduplicate by (action, target_panel) keeping highest priority order
    seen = set()
    unique_actions = []
    for a in actions:
        key = (a["action"], a["target_panel"])
        if key not in seen:
            seen.add(key)
            unique_actions.append(a)

    top = unique_actions[0]
    return {
        "status": "CAPTURE_RECOMMENDED",
        "recommended_next_panel": top["target_panel"],
        "summary": top["reason"],
        "geometry_guidance_type": top["geometry_guidance_type"],
        "numerical_pose_hint": top["numerical_pose_hint"],
        "actions": unique_actions[:4],
    }
