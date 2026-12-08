"""
view_registration.py - Cross-View Geometric, Perceptual & Lighting Registration

Aligns multiple uploaded package views using:
  - ORB descriptor matching + RANSAC homography (cv2.findHomography)
  - 64-bit dHash Hamming distance
  - Normalized surface bounding-box IoU & text-token Jaccard overlap
  - Viewpoint similarity scoring & connected-component correlation group clustering
  - Multi-view lighting comparison to separate capture glare/shadow artifacts
    from genuinely low printed prominence.
"""

from __future__ import annotations

import base64
from typing import Any, Optional

import cv2
import numpy as np

from app.preprocessing.quality_checker import hamming_distance_dhash


def _decode_orb(fp: dict[str, Any] | None):
    if not fp or not fp.get("descriptors_b64") or not fp.get("points_norm"):
        return None, None
    raw = base64.b64decode(fp["descriptors_b64"])
    n = len(fp["points_norm"])
    if n == 0 or len(raw) != n * 32:
        return None, None
    pts = np.array(fp["points_norm"], dtype=np.float32)
    des = np.frombuffer(raw, dtype=np.uint8).reshape((n, 32))
    return pts, des


def _token_jaccard(texts_a: list[str], texts_b: list[str]) -> float:
    toks_a = {t.lower() for s in texts_a for t in s.split() if len(t) >= 2}
    toks_b = {t.lower() for s in texts_b for t in s.split() if len(t) >= 2}
    if not toks_a or not toks_b:
        return 0.0
    return len(toks_a & toks_b) / float(len(toks_a | toks_b))


def _norm_box(block: dict[str, Any], img_dims: Optional[dict[str, Any]] = None) -> Optional[tuple[float, float, float, float]]:
    nsc = block.get("normalized_surface_coords")
    if isinstance(nsc, dict) and {"u_min", "v_min", "u_max", "v_max"}.issubset(nsc.keys()):
        return (
            float(nsc["u_min"]),
            float(nsc["v_min"]),
            float(nsc["u_max"]),
            float(nsc["v_max"]),
        )
    bb = block.get("bounding_box")
    if isinstance(bb, dict) and img_dims and img_dims.get("width") and img_dims.get("height"):
        w = float(max(1, img_dims["width"]))
        h = float(max(1, img_dims["height"]))
        return (
            float(bb.get("x_min", 0)) / w,
            float(bb.get("y_min", 0)) / h,
            float(bb.get("x_max", 0)) / w,
            float(bb.get("y_max", 0)) / h,
        )
    return None


def _box_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix1 = max(a[0], b[0])
    iy1 = max(a[1], b[1])
    ix2 = min(a[2], b[2])
    iy2 = min(a[3], b[3])
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (area_a + area_b - inter)


def _compute_view_bbox_iou(view_a: dict[str, Any], view_b: dict[str, Any]) -> float:
    dims_a = view_a.get("image_dimensions")
    dims_b = view_b.get("image_dimensions")
    boxes_a = [
        nb for blk in (view_a.get("text_blocks") or [])
        if (nb := _norm_box(blk, dims_a)) is not None
    ]
    boxes_b = [
        nb for blk in (view_b.get("text_blocks") or [])
        if (nb := _norm_box(blk, dims_b)) is not None
    ]
    if not boxes_a or not boxes_b:
        return 0.0
    best_ious = [max(_box_iou(ba, bb) for bb in boxes_b) for ba in boxes_a]
    return round(float(np.mean(best_ious)), 4)


def compare_two_views(view_a: dict[str, Any], view_b: dict[str, Any]) -> dict[str, Any]:
    """
    Compute geometric ORB+RANSAC homography, dHash distance, bbox IoU,
    viewpoint similarity, and textual similarity between two uploaded views.
    """
    pts_a, des_a = _decode_orb((view_a.get("surface_map") or {}).get("orb_fingerprint"))
    pts_b, des_b = _decode_orb((view_b.get("surface_map") or {}).get("orb_fingerprint"))

    geom_overlap = 0.0
    inliers = 0
    good_matches = 0
    inlier_ratio = 0.0
    homography_matrix: Optional[list[list[float]]] = None

    if des_a is not None and des_b is not None and len(des_a) >= 4 and len(des_b) >= 4:
        matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        matches = sorted(matcher.match(des_a, des_b), key=lambda m: m.distance)
        good = [m for m in matches if m.distance <= 52]
        good_matches = len(good)

        if good_matches >= 6:
            src_pts = np.float32([pts_a[m.queryIdx] for m in good]).reshape(-1, 1, 2)
            dst_pts = np.float32([pts_b[m.trainIdx] for m in good]).reshape(-1, 1, 2)
            h_mat, mask = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 0.08)
            if mask is not None:
                inliers = int(np.sum(mask))
                inlier_ratio = round(inliers / float(max(1, good_matches)), 4)
                geom_overlap = min(1.0, inliers / float(max(8, min(len(des_a), len(des_b)))))
                if h_mat is not None and np.isfinite(h_mat).all() and inliers >= 6:
                    homography_matrix = [
                        [round(float(v), 5) for v in row]
                        for row in h_mat.tolist()
                    ]

    texts_a = [b.get("text", "") for b in (view_a.get("text_blocks") or [])]
    texts_b = [b.get("text", "") for b in (view_b.get("text_blocks") or [])]
    text_sim = _token_jaccard(texts_a, texts_b)

    phash_a = view_a.get("perceptual_hash")
    phash_b = view_b.get("perceptual_hash")
    phash_dist = hamming_distance_dhash(phash_a, phash_b)
    phash_sim = max(0.0, 1.0 - (phash_dist / 32.0)) if phash_dist is not None else None

    bbox_iou = _compute_view_bbox_iou(view_a, view_b)

    if phash_sim is not None:
        viewpoint_similarity = round(
            min(1.0, 0.38 * geom_overlap + 0.24 * text_sim + 0.18 * bbox_iou + 0.20 * phash_sim),
            4,
        )
    else:
        viewpoint_similarity = round(
            min(1.0, 0.50 * geom_overlap + 0.30 * text_sim + 0.20 * bbox_iou),
            4,
        )

    def _is_sane_homography(H: Optional[list[list[float]]]) -> bool:
        if not H or len(H) != 3:
            return False
        try:
            a00, a01, _ = float(H[0][0]), float(H[0][1]), float(H[0][2])
            a10, a11, _ = float(H[1][0]), float(H[1][1]), float(H[1][2])
            h20, h21, h22 = float(H[2][0]), float(H[2][1]), float(H[2][2])
            if abs(h22) < 1e-6:
                return False
            det = a00 * a11 - a01 * a10
            return 0.15 <= abs(det) <= 6.5 and abs(h20) < 1.2 and abs(h21) < 1.2
        except (TypeError, ValueError, IndexError):
            return False

    sane_h = _is_sane_homography(homography_matrix)
    has_both_texts = bool(texts_a) and bool(texts_b)
    contradictory_texts = has_both_texts and text_sim < 0.25

    combined_overlap = round(
        float(
            max(
                geom_overlap if (sane_h or text_sim >= 0.15) else 0.0,
                0.65 * geom_overlap + 0.35 * text_sim,
                (0.5 * bbox_iou + 0.5 * text_sim) if (bbox_iou > 0 and (not has_both_texts or text_sim >= 0.15)) else 0.0,
            )
        ),
        4,
    )

    panel_a = str(view_a.get("panel_type") or "PDP").strip().upper()
    panel_b = str(view_b.get("panel_type") or "BACK").strip().upper()
    blank_different_panels = (
        panel_a != panel_b
        and good_matches == 0
        and not texts_a
        and not texts_b
    )
    is_phash_dup = (
        not blank_different_panels
        and not contradictory_texts
        and phash_dist is not None
        and phash_dist <= 6
        and (
            text_sim >= 0.35
            or (sane_h and inliers >= 6)
            or bbox_iou >= 0.45
            or (not texts_a and not texts_b and panel_a == panel_b)
        )
    )
    if (
        combined_overlap >= 0.55
        or (sane_h and inliers >= 10 and text_sim >= 0.45)
        or (inliers >= 14 and text_sim >= 0.55)
        or is_phash_dup
        or (viewpoint_similarity >= 0.72 and combined_overlap >= 0.40)
    ):
        relation = "SAME_SURFACE_DUPLICATE"
    elif (
        combined_overlap >= 0.18
        or (sane_h and inliers >= 6 and inlier_ratio >= 0.35)
        or (inliers >= 10 and text_sim >= 0.15)
        or (bbox_iou >= 0.25 and text_sim >= 0.20)
    ):
        relation = "OVERLAPPING_ADJACENT"
    else:
        relation = "DISTINCT_SURFACE"

    return {
        "view_a_id": view_a.get("image_id"),
        "view_b_id": view_b.get("image_id"),
        "panel_a": view_a.get("panel_type", "PDP"),
        "panel_b": view_b.get("panel_type", "BACK"),
        "orb_good_matches": good_matches,
        "ransac_inliers": inliers,
        "inlier_ratio": inlier_ratio,
        "homography_matrix": homography_matrix,
        "text_jaccard": round(text_sim, 4),
        "phash_distance": phash_dist,
        "bbox_iou": bbox_iou,
        "overlap_ratio": combined_overlap,
        "viewpoint_similarity": viewpoint_similarity,
        "relationship": relation,
    }


def _extract_blur_score(view: dict[str, Any]) -> float:
    qual = view.get("quality") or {}
    val = qual.get("blur_score")
    if val is None:
        val = view.get("blur_score")
    return float(val) if val is not None else 100.0


def _cluster_correlation_groups(
    views: list[dict[str, Any]],
    pairwise: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """
    Cluster views into connected-component correlation groups when views are duplicates
    or share high spatial overlap + viewpoint similarity.
    Returns (correlation_groups, image_id -> group_id).
    """
    ids = [str(v.get("image_id") or f"view_{idx}") for idx, v in enumerate(views)]
    parent = {vid: vid for vid in ids}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    pair_sims: dict[tuple[str, str], float] = {}
    for rel in pairwise:
        va = str(rel.get("view_a_id") or "")
        vb = str(rel.get("view_b_id") or "")
        if not va or not vb or va not in parent or vb not in parent:
            continue
        pair_sims[(va, vb)] = float(rel.get("viewpoint_similarity") or 0.0)
        pair_sims[(vb, va)] = float(rel.get("viewpoint_similarity") or 0.0)
        if rel["relationship"] == "SAME_SURFACE_DUPLICATE" or (
            float(rel.get("overlap_ratio") or 0.0) >= 0.50
            and float(rel.get("viewpoint_similarity") or 0.0) >= 0.60
        ):
            union(va, vb)

    components: dict[str, list[str]] = {}
    for vid in ids:
        root = find(vid)
        components.setdefault(root, []).append(vid)

    blur_map = {
        str(v.get("image_id") or f"view_{idx}"): _extract_blur_score(v)
        for idx, v in enumerate(views)
    }

    groups: list[dict[str, Any]] = []
    img_to_group: dict[str, str] = {}
    for g_idx, members in enumerate(components.values(), start=1):
        gid = f"cg_{g_idx}"
        primary = max(members, key=lambda m: blur_map.get(m, 0.0))
        sims = [
            pair_sims.get((members[i], members[j]), 0.0)
            for i in range(len(members))
            for j in range(i + 1, len(members))
        ]
        mean_sim = round(float(np.mean(sims)), 4) if sims else 1.0
        for m in members:
            img_to_group[m] = gid
        groups.append({
            "group_id": gid,
            "view_ids": members,
            "primary_view_id": primary,
            "duplicate_count": max(0, len(members) - 1),
            "mean_viewpoint_similarity": mean_sim,
        })

    return groups, img_to_group


def compare_multi_view_lighting(
    views: list[dict[str, Any]],
    correlation_groups: Optional[list[dict[str, Any]]] = None,
    pairwise: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """
    Compare glare, shadow, and local contrast across overlapping/same-panel views
    to distinguish capture lighting artifacts from genuine low printed prominence.
    """
    if not views:
        return {
            "consistent_lighting_views": 0,
            "glare_artifact_views": [],
            "shadow_artifact_views": [],
            "low_printed_prominence_blocks": [],
            "view_comparisons": [],
            "advisory_only": True,
        }

    # Build view metrics lookup
    view_stats: dict[str, dict[str, Any]] = {}
    for idx, v in enumerate(views):
        vid = str(v.get("image_id") or f"view_{idx}")
        ip = v.get("illumination_prominence") or {}
        qual = v.get("quality") or {}
        glare = float(
            ip.get("glare_percentage")
            if ip.get("glare_percentage") is not None
            else (v.get("glare_percentage") if v.get("glare_percentage") is not None else (qual.get("glare_percentage") or 0.0))
        )
        shadow = float(
            ip.get("shadow_percentage")
            if ip.get("shadow_percentage") is not None
            else (qual.get("shadow_percentage") or 0.0)
        )
        mean_contrast = float(ip.get("mean_local_contrast") or 0.5)
        view_stats[vid] = {
            "image_id": vid,
            "panel_type": str(v.get("panel_type") or "PDP").upper(),
            "glare_percentage": round(glare, 2),
            "shadow_percentage": round(shadow, 2),
            "mean_local_contrast": round(mean_contrast, 4),
            "per_block_contrast": ip.get("per_block_contrast") or [],
        }

    # Determine overlapping/comparable clusters (correlation groups OR same panel_type)
    clusters: list[list[str]] = []
    if correlation_groups:
        # Merge overlapping adjacent pairs that share the same panel for lighting comparison
        panel_buckets: dict[str, list[str]] = {}
        for vid, st in view_stats.items():
            panel_buckets.setdefault(st["panel_type"], []).append(vid)
        for members in panel_buckets.values():
            if len(members) >= 2:
                clusters.append(members)
        for g in correlation_groups:
            if len(g["view_ids"]) >= 2 and g["view_ids"] not in clusters:
                clusters.append(g["view_ids"])
    else:
        panel_buckets = {}
        for vid, st in view_stats.items():
            panel_buckets.setdefault(st["panel_type"], []).append(vid)
        clusters = [m for m in panel_buckets.values() if len(m) >= 2]

    glare_artifacts: set[str] = set()
    shadow_artifacts: set[str] = set()
    low_printed_blocks: list[dict[str, Any]] = []
    seen_low_printed_keys: set[tuple[str, Optional[str]]] = set()
    comparisons_by_id: dict[str, dict[str, Any]] = {}
    consistent_view_ids: set[str] = set()
    seen_pairs: set[tuple[str, str]] = set()

    for members in clusters:
        stats_list = [view_stats[m] for m in members if m in view_stats]
        if len(stats_list) < 2:
            continue

        # Deduplicate overlapping clusters by sorted pair (id_a, id_b)
        cluster_pairs = [
            (min(stats_list[i]["image_id"], stats_list[j]["image_id"]), max(stats_list[i]["image_id"], stats_list[j]["image_id"]))
            for i in range(len(stats_list))
            for j in range(i + 1, len(stats_list))
        ]
        new_pairs = [p for p in cluster_pairs if p not in seen_pairs]
        if not new_pairs:
            continue
        seen_pairs.update(new_pairs)

        min_glare = min(s["glare_percentage"] for s in stats_list)
        min_shadow = min(s["shadow_percentage"] for s in stats_list)
        max_contrast = max(s["mean_local_contrast"] for s in stats_list)

        clean_views = [s for s in stats_list if s["glare_percentage"] <= 10.0 and s["shadow_percentage"] <= 12.0]
        if len(clean_views) >= 2:
            for c_view in clean_views:
                consistent_view_ids.add(c_view["image_id"])

        for s in stats_list:
            is_glare_art = s["glare_percentage"] > 12.0 and min_glare <= 8.0
            is_shadow_art = s["shadow_percentage"] > 15.0 and min_shadow <= 10.0
            if is_glare_art:
                glare_artifacts.add(s["image_id"])
            if is_shadow_art:
                shadow_artifacts.add(s["image_id"])

            classification = (
                "CAPTURE_GLARE_ARTIFACT" if is_glare_art
                else ("CAPTURE_SHADOW_ARTIFACT" if is_shadow_art else "CONSISTENT_LIGHTING")
            )
            prev = comparisons_by_id.get(s["image_id"])
            if prev is None or prev["classification"] == "CONSISTENT_LIGHTING":
                comparisons_by_id[s["image_id"]] = {
                    "image_id": s["image_id"],
                    "panel_type": s["panel_type"],
                    "glare_percentage": s["glare_percentage"],
                    "shadow_percentage": s["shadow_percentage"],
                    "mean_local_contrast": s["mean_local_contrast"],
                    "classification": classification,
                }

        # If all clean views still show low printed contrast on statutory blocks -> genuine low printed prominence
        if len(clean_views) >= 2 and max_contrast < 0.25:
            lp_key = (stats_list[0]["panel_type"], None)
            if lp_key not in seen_low_printed_keys:
                seen_low_printed_keys.add(lp_key)
                low_printed_blocks.append({
                    "panel_type": stats_list[0]["panel_type"],
                    "supporting_views": [c["image_id"] for c in clean_views],
                    "max_observed_contrast": round(max_contrast, 4),
                    "advisory_only": True,
                    "reason": "Consistent low normalized contrast across multiple clean-lighting views.",
                })
        else:
            # Also check block-level consistent low contrast across clean views
            field_contrasts: dict[str, list[float]] = {}
            for cv_stat in clean_views:
                for blk in cv_stat["per_block_contrast"]:
                    pred = blk.get("predicted_field")
                    if pred and pred != "OTHER_NOISE" and float(blk.get("glare_ratio") or 0.0) <= 0.10 and float(blk.get("shadow_ratio") or 0.0) <= 0.12:
                        field_contrasts.setdefault(str(pred), []).append(float(blk.get("local_contrast") or 0.5))
            for pred, c_vals in field_contrasts.items():
                if len(c_vals) >= 2 and max(c_vals) < 0.24:
                    lp_key = (stats_list[0]["panel_type"], str(pred))
                    if lp_key not in seen_low_printed_keys:
                        seen_low_printed_keys.add(lp_key)
                        low_printed_blocks.append({
                            "predicted_field": pred,
                            "panel_type": stats_list[0]["panel_type"],
                            "supporting_views": [c["image_id"] for c in clean_views],
                            "max_observed_contrast": round(max(c_vals), 4),
                            "advisory_only": True,
                            "reason": f"{pred} exhibits consistently low illumination-normalized contrast across {len(c_vals)} clean views.",
                        })

    # If only 1 view per panel, still report clean consistent views count
    consistent_count = len(consistent_view_ids)
    if consistent_count == 0:
        consistent_count = sum(
            1 for s in view_stats.values()
            if s["glare_percentage"] <= 12.0 and s["shadow_percentage"] <= 15.0
        )

    return {
        "consistent_lighting_views": consistent_count,
        "glare_artifact_views": sorted(glare_artifacts),
        "shadow_artifact_views": sorted(shadow_artifacts),
        "low_printed_prominence_blocks": low_printed_blocks,
        "view_comparisons": list(comparisons_by_id.values()),
        "advisory_only": True,
    }


def register_package_views(views: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Register all views of an inspection session, compute pairwise homography transforms,
    cluster correlation groups, detect duplicate views, and compare multi-view lighting.
    """
    if not views:
        return {
            "total_views": 0,
            "effective_distinct_views": 0,
            "duplicate_view_ids": [],
            "pairwise_registrations": [],
            "view_registration_confidence": {},
            "registration_transforms": [],
            "correlation_groups": [],
            "multi_view_prominence": compare_multi_view_lighting([]),
        }

    pairwise: list[dict[str, Any]] = []
    duplicate_ids: set[str] = set()
    view_confs: dict[str, float] = {}

    for v in views:
        vid = str(v.get("image_id") or "")
        smap = v.get("surface_map") or {}
        boundary_bonus = 0.25 if smap.get("boundary_detected") else 0.10
        skew = float(smap.get("perspective_skew_deg") or 0.0)
        skew_penalty = min(0.25, skew / 45.0)
        kp_count = int((smap.get("orb_fingerprint") or {}).get("keypoint_count") or 0)
        kp_score = min(0.35, (kp_count / 32.0) * 0.35)
        view_confs[vid] = round(max(0.30, min(0.99, 0.40 + boundary_bonus + kp_score - skew_penalty)), 3)

    for i in range(len(views)):
        for j in range(i + 1, len(views)):
            rel = compare_two_views(views[i], views[j])
            pairwise.append(rel)
            if rel["relationship"] == "SAME_SURFACE_DUPLICATE":
                vid_i = str(views[i].get("image_id") or "")
                vid_j = str(views[j].get("image_id") or "")
                blur_i = _extract_blur_score(views[i])
                blur_j = _extract_blur_score(views[j])
                dup = vid_j if blur_i >= blur_j else vid_i
                duplicate_ids.add(dup)

    correlation_groups, img_to_group = _cluster_correlation_groups(views, pairwise)

    registration_transforms: list[dict[str, Any]] = []
    for rel in pairwise:
        src_id = str(rel.get("view_a_id") or "")
        dst_id = str(rel.get("view_b_id") or "")
        gid = img_to_group.get(src_id) if img_to_group.get(src_id) == img_to_group.get(dst_id) else None
        registration_transforms.append({
            "source_image_id": src_id,
            "target_image_id": dst_id,
            "relationship": rel["relationship"],
            "homography_matrix": rel["homography_matrix"],
            "orb_good_matches": rel["orb_good_matches"],
            "ransac_inliers": rel["ransac_inliers"],
            "text_jaccard": rel["text_jaccard"],
            "phash_distance": rel["phash_distance"],
            "overlap_ratio": rel["overlap_ratio"],
            "viewpoint_similarity": rel["viewpoint_similarity"],
            "correlation_group_id": gid,
        })

    multi_view_prominence = compare_multi_view_lighting(views, correlation_groups, pairwise)
    distinct_count = max(1, len(views) - len(duplicate_ids))
    return {
        "total_views": len(views),
        "effective_distinct_views": distinct_count,
        "duplicate_view_ids": sorted(duplicate_ids),
        "pairwise_registrations": pairwise,
        "view_registration_confidence": view_confs,
        "registration_transforms": registration_transforms,
        "correlation_groups": correlation_groups,
        "multi_view_prominence": multi_view_prominence,
    }
