"""
coverage_estimator.py - Package Surface Coverage & Uncertainty Estimation

Tracks which physical panels of a packaged commodity have been captured, accounts for
image fidelity & geometric duplicates, and decides whether surface coverage is complete
enough to confirm missing declarations.
"""

from __future__ import annotations

import math
from typing import Any, Optional

ALL_PANEL_TYPES = ["PDP", "BACK", "SIDE_LEFT", "SIDE_RIGHT", "TOP", "BOTTOM"]
REQUIRED_PANELS = ["PDP", "BACK"]

_CYLINDRICAL_PANEL_CENTER_DEG = {
    "PDP": 0.0,
    "SIDE_RIGHT": 90.0,
    "BACK": 180.0,
    "SIDE_LEFT": 270.0,
}


def _merge_angular_intervals(intervals_deg: list[tuple[float, float]]) -> tuple[float, list[list[float]], list[list[float]]]:
    """
    Merge wrapping intervals on [0, 360) and return:
      (total_covered_deg, merged_arcs_deg, uncovered_gaps_deg).
    """
    if not intervals_deg:
        return 0.0, [], [[0.0, 360.0]]

    split_arcs: list[tuple[float, float]] = []
    for start, end in intervals_deg:
        span = end - start
        if span >= 360.0:
            return 360.0, [[0.0, 360.0]], []
        if span <= 0.0:
            continue
        s = start % 360.0
        e = s + span
        if e <= 360.0:
            split_arcs.append((s, e))
        else:
            split_arcs.append((s, 360.0))
            split_arcs.append((0.0, e - 360.0))

    if not split_arcs:
        return 0.0, [], [[0.0, 360.0]]

    split_arcs.sort(key=lambda x: x[0])
    merged: list[list[float]] = []
    cur_s, cur_e = split_arcs[0]
    for s, e in split_arcs[1:]:
        if s <= cur_e + 1e-4:
            cur_e = max(cur_e, e)
        else:
            merged.append([round(cur_s, 2), round(cur_e, 2)])
            cur_s, cur_e = s, e
    merged.append([round(cur_s, 2), round(cur_e, 2)])

    # Merge wrap-around seamlessly if first starts at 0 and last ends at 360
    if len(merged) >= 2 and merged[0][0] <= 1e-4 and merged[-1][1] >= 359.9999:
        merged[0][0] = merged[-1][0] - 360.0

    total_cov = sum(
        (b - a) if a >= 0 else (360.0 + a if False else (b - a))
        for a, b in (merged if len(merged) == 1 or merged[0][0] >= 0 else merged[:-1])
    )
    total_cov = min(360.0, max(0.0, total_cov))

    # Recompute clean gaps on [0, 360) without negative wrap notation
    clean_arcs: list[tuple[float, float]] = []
    for a, b in merged:
        if a < 0:
            clean_arcs.append((0.0, b))
            clean_arcs.append((360.0 + a, 360.0))
        else:
            clean_arcs.append((a, b))
    clean_arcs.sort()

    # Coalesce adjacent clean arcs on [0, 360]
    norm_merged: list[list[float]] = []
    for a, b in clean_arcs:
        if norm_merged and a <= norm_merged[-1][1] + 1e-4:
            norm_merged[-1][1] = round(max(norm_merged[-1][1], b), 2)
        else:
            norm_merged.append([round(a, 2), round(b, 2)])

    gaps: list[list[float]] = []
    cursor = 0.0
    for a, b in norm_merged:
        if a > cursor + 0.5:
            gaps.append([round(cursor, 2), round(a, 2)])
        cursor = max(cursor, b)
    if cursor < 359.5:
        gaps.append([round(cursor, 2), 360.0])

    return round(total_cov, 2), norm_merged, gaps


def _view_cylindrical_span_deg(view: dict[str, Any]) -> tuple[float, bool]:
    """
    Compute usable cylindrical angular span (degrees) for a single view from its
    local calibration parameters. Uncalibrated views receive a conservative 55 deg span.
    """
    cal = view.get("local_calibration") or view.get("localCalibration") or {}
    method = str(cal.get("method") or "UNCALIBRATED").upper()
    is_valid = bool(cal.get("is_calibrated") and cal.get("is_valid"))
    cyl = cal.get("cylindrical_params") or {}

    if is_valid and method == "CYLINDRICAL_RECTIFICATION" and isinstance(cyl, dict):
        max_phi = float(cyl.get("max_valid_angle_deg") or 58.0)
        val_grid = cyl.get("cell_validity_grid")
        if isinstance(val_grid, list) and val_grid and isinstance(val_grid[0], list):
            n_cols = len(val_grid[0])
            col_ok = [any(bool(row[c]) for row in val_grid if c < len(row)) for c in range(n_cols)]
            valid_frac = sum(1 for ok in col_ok if ok) / float(max(1, n_cols))
            # 2 central columns represent front <=58 deg arc -> usable span scales up to 2*max_phi
            span = min(2.0 * max_phi, max(45.0, valid_frac * 180.0))
            return round(span, 2), True
        return round(2.0 * max_phi, 2), True

    if is_valid and method in ("ARUCO_MARKER", "PLANAR_HOMOGRAPHY", "PACKAGE_CONTOUR"):
        return 90.0, True

    return 55.0, False


def _homography_center_du(H: Optional[list[list[float]]]) -> Optional[float]:
    if not H or len(H) != 3:
        return None
    try:
        u, v = 0.5, 0.5
        denom = float(H[2][0]) * u + float(H[2][1]) * v + float(H[2][2])
        if abs(denom) < 1e-6:
            return None
        det = float(H[0][0]) * float(H[1][1]) - float(H[0][1]) * float(H[1][0])
        if not (0.15 <= abs(det) <= 6.5):
            return None
        up = (float(H[0][0]) * u + float(H[0][1]) * v + float(H[0][2])) / denom
        return float(up - u)
    except (TypeError, ValueError, IndexError):
        return None


def estimate_cylindrical_azimuth_coverage(
    views: list[dict[str, Any]],
    registration_summary: dict[str, Any],
) -> dict[str, Any]:
    """
    Estimate geometrically registered 360-degree cylindrical surface coverage from
    ORB+RANSAC homography offsets, correlation groups, and calibrated cylindrical spans.
    """
    if not views:
        return {
            "azimuth_coverage": 0.0,
            "covered_azimuth_deg": 0.0,
            "covered_arcs_deg": [],
            "uncovered_angular_gaps_deg": [[0.0, 360.0]],
            "registration_mode": "NO_VIEWS",
        }

    dup_ids = set(registration_summary.get("duplicate_view_ids") or [])
    unique_views = [
        v for idx, v in enumerate(views)
        if str(v.get("image_id") or v.get("imageId") or f"view_{idx}") not in dup_ids
    ]
    if not unique_views:
        unique_views = [views[0]]

    view_ids = [str(v.get("image_id") or v.get("imageId") or f"view_{i}") for i, v in enumerate(unique_views)]
    view_by_id = dict(zip(view_ids, unique_views))
    spans: dict[str, float] = {}
    calibrated_flags: dict[str, bool] = {}
    for vid, v in view_by_id.items():
        sp, is_cal = _view_cylindrical_span_deg(v)
        spans[vid] = sp
        calibrated_flags[vid] = is_cal

    transforms = registration_summary.get("registration_transforms") or []
    adj: dict[str, list[tuple[str, float]]] = {vid: [] for vid in view_ids}
    used_homography_links = 0
    for tr in transforms:
        va = str(tr.get("view_a_id") or tr.get("source_image_id") or "")
        vb = str(tr.get("view_b_id") or tr.get("target_image_id") or "")
        rel = str(tr.get("relationship") or "")
        if va not in view_by_id or vb not in view_by_id or va == vb:
            continue
        if rel not in ("OVERLAPPING_ADJACENT", "SAME_SURFACE_DUPLICATE"):
            continue
        du = _homography_center_du(tr.get("homography_matrix"))
        if du is None:
            continue
        used_homography_links += 1
        step_deg = max(-105.0, min(105.0, -du * 0.85 * spans[va]))
        if rel == "OVERLAPPING_ADJACENT" and abs(step_deg) < 22.0:
            step_deg = 30.0 if step_deg >= 0 else -30.0
        adj[va].append((vb, step_deg))
        adj[vb].append((va, -step_deg))

    # Assign azimuth centers: BFS along homography-linked chains, otherwise panel prior
    azimuths: dict[str, float] = {}
    for idx, vid in enumerate(view_ids):
        if vid in azimuths:
            continue
        pt = str(view_by_id[vid].get("panel_type") or view_by_id[vid].get("panelType") or "PDP").upper()
        base_theta = _CYLINDRICAL_PANEL_CENTER_DEG.get(pt, (idx * 90.0) % 360.0)
        # Disambiguate if another distinct unlinked component already sits near base_theta
        while any(abs(((t - base_theta + 180.0) % 360.0) - 180.0) < 25.0 for t in azimuths.values()):
            base_theta = (base_theta + 90.0) % 360.0
        azimuths[vid] = base_theta

        queue = [vid]
        while queue:
            cur = queue.pop(0)
            for nxt, d_theta in adj.get(cur, []):
                if nxt not in azimuths:
                    azimuths[nxt] = (azimuths[cur] + d_theta) % 360.0
                    queue.append(nxt)

    intervals = [
        (azimuths[vid] - 0.5 * spans[vid], azimuths[vid] + 0.5 * spans[vid])
        for vid in view_ids
    ]
    covered_deg, merged_arcs, gaps = _merge_angular_intervals(intervals)
    az_cov = round(min(1.0, covered_deg / 360.0), 4)
    n_cal = sum(1 for vid in view_ids if calibrated_flags[vid])

    if used_homography_links > 0 and n_cal > 0:
        reg_mode = "HOMOGRAPHY_REGISTERED"
    elif n_cal >= 2:
        reg_mode = "CALIBRATED_SECTOR_UNION"
    else:
        reg_mode = "UNVERIFIED_UNREGISTERED"

    return {
        "azimuth_coverage": az_cov,
        "covered_azimuth_deg": covered_deg,
        "covered_arcs_deg": merged_arcs,
        "uncovered_angular_gaps_deg": gaps,
        "registration_mode": reg_mode,
        "homography_links_used": used_homography_links,
        "calibrated_unique_views": n_cal,
    }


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
    cyl_azimuth_info = None
    if package_shape.upper() == "CYLINDRICAL":
        cyl_azimuth_info = estimate_cylindrical_azimuth_coverage(views, registration_summary)
        measured_az = float(cyl_azimuth_info["azimuth_coverage"])
        all_required_covered = (
            "PDP" in covered_panels
            and distinct_views >= 3
            and measured_az >= 0.85
        )
        if all_required_covered:
            missing_required = []
    else:
        all_required_covered = len(missing_required) == 0

    req_scores = [panel_records[pt]["effective_coverage"] for pt in REQUIRED_PANELS]
    coverage_ratio = (
        round(float(cyl_azimuth_info["azimuth_coverage"]), 3)
        if cyl_azimuth_info is not None
        else round(sum(req_scores) / float(len(REQUIRED_PANELS)), 3)
    )

    out = {
        "package_shape": package_shape,
        "covered_panels": covered_panels,
        "missing_required_panels": missing_required,
        "coverage_ratio": coverage_ratio,
        "all_required_surfaces_covered": all_required_covered,
        "surfaces": list(panel_records.values()),
    }
    if cyl_azimuth_info is not None:
        out["azimuth_coverage"] = cyl_azimuth_info["azimuth_coverage"]
        out["covered_azimuth_deg"] = cyl_azimuth_info["covered_azimuth_deg"]
        out["uncovered_angular_gaps_deg"] = cyl_azimuth_info["uncovered_angular_gaps_deg"]
        out["cylindrical_registration_mode"] = cyl_azimuth_info["registration_mode"]
    return out
