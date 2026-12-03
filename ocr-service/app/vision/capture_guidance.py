"""
capture_guidance.py - Adaptive Uncertainty-Driven Next-Capture Guidance

Computes information-gain priority across uncaptured surfaces, low-confidence statutory
fields, image quality issues, and cross-panel conflicts to tell the operator which panel
or region to capture next.
"""

from __future__ import annotations

from typing import Any

# Typical physical panel placement heuristics for Indian pre-packaged commodities
BACK_PANEL_TYPICAL_FIELDS = {
    "manufacturer",
    "customer_care",
    "country_of_origin",
    "mfg_date",
    "expiry_date",
}

PDP_TYPICAL_FIELDS = {"mrp", "net_quantity", "generic_name", "unit_sale_price"}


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
        actions.append({
            "action": "RECAPTURE_CONFLICT_RESOLUTION",
            "target_panel": c.get("panels", ["BACK"])[-1],
            "priority": "HIGH",
            "reason": f"Conflicting values detected for {c.get('field')} across panels ({c.get('summary')}). Capture a clear close-up to confirm.",
            "target_fields": [c.get("field")],
        })

    # 2. Missing PDP (Front Panel)
    if "PDP" not in covered:
        missing_pdp_fields = sorted(PDP_TYPICAL_FIELDS - detected_set)
        actions.append({
            "action": "CAPTURE_PANEL",
            "target_panel": "PDP",
            "priority": "HIGH",
            "reason": "Capture the Principal Display Panel (Front) flat under even lighting to verify MRP, Net Quantity, and Generic Name.",
            "target_fields": missing_pdp_fields,
        })

    # 3. Missing BACK panel with unverified back declarations
    missing_back_fields = sorted(BACK_PANEL_TYPICAL_FIELDS - detected_set)
    if "BACK" in missing_req or ("BACK" not in covered and len(missing_back_fields) > 0):
        actions.append({
            "action": "CAPTURE_PANEL",
            "target_panel": "BACK",
            "priority": "HIGH",
            "reason": f"Capture the BACK panel to verify {len(missing_back_fields)} unconfirmed declaration(s): {', '.join(f.replace('_', ' ').upper() for f in missing_back_fields[:4])}.",
            "target_fields": missing_back_fields,
        })

    # 4. Low quality or low confidence recapture recommendations
    for lc in low_conf:
        actions.append({
            "action": "RECAPTURE_LOW_CONFIDENCE",
            "target_panel": lc.get("panel_type", "PDP"),
            "priority": "MEDIUM",
            "reason": f"Re-capture {lc.get('panel_type', 'PDP')} for sharper focus on {lc.get('field', 'declaration').replace('_', ' ')} (confidence {round(float(lc.get('confidence', 0)) * 100)}%).",
            "target_fields": [lc.get("field")],
        })

    # 5. Blurry / high glare panel feedback
    for v in views:
        qual = v.get("quality") or {}
        pt = v.get("panel_type", "PDP")
        if qual.get("is_blurry") or float(qual.get("glare_percentage") or 0.0) > 25.0:
            issue = "motion blur" if qual.get("is_blurry") else "reflective foil glare"
            actions.append({
                "action": "IMPROVE_CAPTURE_QUALITY",
                "target_panel": pt,
                "priority": "MEDIUM",
                "reason": f"{pt} photo shows {issue}; tilt slightly away from overhead light or steady camera if declarations remain unread.",
                "target_fields": [],
            })

    # 6. Side panel fallback if BACK + PDP captured but manufacturer/origin still missing
    if "PDP" in covered and "BACK" in covered and missing_back_fields:
        next_side = "SIDE_LEFT" if "SIDE_LEFT" not in covered else ("SIDE_RIGHT" if "SIDE_RIGHT" not in covered else None)
        if next_side:
            actions.append({
                "action": "CAPTURE_PANEL",
                "target_panel": next_side,
                "priority": "MEDIUM",
                "reason": f"Front and Back captured, but {', '.join(missing_back_fields)} remain unverified. Check and capture {next_side.replace('_', ' ')} panel.",
                "target_fields": missing_back_fields,
            })

    if not actions:
        return {
            "status": "COMPLETE",
            "recommended_next_panel": None,
            "summary": "Required package surfaces captured with sufficient clarity for statutory review.",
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
        "actions": unique_actions[:4],
    }
