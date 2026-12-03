"""
view_registration.py - Cross-View Geometric & Textual Registration

Aligns multiple uploaded package views using ORB descriptor matching + RANSAC homography
verification (when keypoint fingerprints are available) combined with normalized text-token
overlap to detect duplicate views, overlapping adjacent captures, and distinct surfaces.
"""

from __future__ import annotations

import base64
from typing import Any
import cv2
import numpy as np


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


def compare_two_views(view_a: dict[str, Any], view_b: dict[str, Any]) -> dict[str, Any]:
    """
    Compute geometric ORB+RANSAC overlap & textual similarity between two uploaded views.
    """
    pts_a, des_a = _decode_orb((view_a.get("surface_map") or {}).get("orb_fingerprint"))
    pts_b, des_b = _decode_orb((view_b.get("surface_map") or {}).get("orb_fingerprint"))

    geom_overlap = 0.0
    inliers = 0
    good_matches = 0

    if des_a is not None and des_b is not None and len(des_a) >= 4 and len(des_b) >= 4:
        matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        matches = sorted(matcher.match(des_a, des_b), key=lambda m: m.distance)
        good = [m for m in matches if m.distance <= 52]
        good_matches = len(good)

        if good_matches >= 6:
            src_pts = np.float32([pts_a[m.queryIdx] for m in good]).reshape(-1, 1, 2)
            dst_pts = np.float32([pts_b[m.trainIdx] for m in good]).reshape(-1, 1, 2)
            _, mask = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 0.08)
            if mask is not None:
                inliers = int(np.sum(mask))
                geom_overlap = min(1.0, inliers / float(max(8, min(len(des_a), len(des_b)))))

    texts_a = [b.get("text", "") for b in (view_a.get("text_blocks") or [])]
    texts_b = [b.get("text", "") for b in (view_b.get("text_blocks") or [])]
    text_sim = _token_jaccard(texts_a, texts_b)

    combined_overlap = round(float(max(geom_overlap, 0.65 * geom_overlap + 0.35 * text_sim)), 4)
    if combined_overlap >= 0.55 or (inliers >= 10 and text_sim >= 0.45):
        relation = "SAME_SURFACE_DUPLICATE"
    elif combined_overlap >= 0.18:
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
        "text_jaccard": round(text_sim, 4),
        "overlap_ratio": combined_overlap,
        "relationship": relation,
    }


def register_package_views(views: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Register all views of an inspection session, detect duplicate views, and assign
    registration confidence per view.
    """
    if not views:
        return {
            "total_views": 0,
            "effective_distinct_views": 0,
            "duplicate_view_ids": [],
            "pairwise_registrations": [],
            "view_registration_confidence": {},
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
                # Keep the view with higher image sharpness / registration confidence; mark the other duplicate
                vid_i = str(views[i].get("image_id") or "")
                vid_j = str(views[j].get("image_id") or "")
                blur_i = float((views[i].get("quality") or {}).get("blur_score") or 100.0)
                blur_j = float((views[j].get("quality") or {}).get("blur_score") or 100.0)
                dup = vid_j if blur_i >= blur_j else vid_i
                duplicate_ids.add(dup)

    distinct_count = max(1, len(views) - len(duplicate_ids))
    return {
        "total_views": len(views),
        "effective_distinct_views": distinct_count,
        "duplicate_view_ids": sorted(duplicate_ids),
        "pairwise_registrations": pairwise,
        "view_registration_confidence": view_confs,
    }
