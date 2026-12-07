#!/usr/bin/env python3
"""
Empirical Detectability Model Calibration (PP-OCRv4 / RapidOCREngine)

Replaces naive multiplicative detectability (`cov * fRes * fBlur * fGlare * fShadow * fContrast * fGeom`)
with an empirically fitted L2-regularized logistic + Platt-calibrated model conditioned on
declaration-specific optical sensitivities and actual neural OCR readability ground truth.

Outputs:
  - backend/src/compliance-engine/calibrated-detectability-weights.json
  - ml/artifacts/detectability_calibration_report.json
"""

from __future__ import annotations

import json
import math
import random
import re
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
OCR_SERVICE_DIR = REPO_ROOT / "ocr-service"
if str(OCR_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(OCR_SERVICE_DIR))

from app.engines.rapid_engine import RapidOCREngine  # noqa: E402
from app.preprocessing.quality_checker import compute_region_telemetry  # noqa: E402


DECLARATION_PROFILES: dict[str, dict[str, Any]] = {
    "mrp": {
        "targetScaleFactor": 0.72,
        "minFloorMm": 1.0,
        "blurExponent": 1.05,
        "contrastExponent": 1.10,
        "glareExponent": 1.05,
        "curvatureExponent": 1.00,
        "templates": [
            "MRP Rs. 120.00",
            "MRP Rs. 45.00 incl all taxes",
            "MRP Rs. 299.00",
            "MRP Rs. 85.50",
        ],
    },
    "net_quantity": {
        "targetScaleFactor": 0.70,
        "minFloorMm": 1.0,
        "blurExponent": 1.00,
        "contrastExponent": 1.05,
        "glareExponent": 1.00,
        "curvatureExponent": 1.00,
        "templates": [
            "Net Wt: 200 g",
            "Net Qty: 500 ml",
            "Net Weight: 1 kg",
            "Net Vol: 250 ml",
        ],
    },
    "unit_sale_price": {
        "targetScaleFactor": 0.62,
        "minFloorMm": 0.85,
        "blurExponent": 1.15,
        "contrastExponent": 1.10,
        "glareExponent": 1.05,
        "curvatureExponent": 1.05,
        "templates": [
            "USP Rs. 0.60 per g",
            "Unit Price Rs. 0.40/ml",
            "Rs. 0.30 per g",
        ],
    },
    "generic_name": {
        "targetScaleFactor": 0.75,
        "minFloorMm": 1.0,
        "blurExponent": 0.95,
        "contrastExponent": 1.00,
        "glareExponent": 1.00,
        "curvatureExponent": 0.95,
        "templates": [
            "CHOCOLATE BISCUITS",
            "REFINED SUNFLOWER OIL",
            "SPICED POTATO CHIPS",
            "HERBAL FACE WASH",
        ],
    },
    "mfg_date": {
        "targetScaleFactor": 0.58,
        "minFloorMm": 0.80,
        "blurExponent": 1.25,
        "contrastExponent": 1.25,
        "glareExponent": 1.20,
        "curvatureExponent": 1.10,
        "templates": [
            "Mfg Date: 08/2026",
            "PKD: 11/2026",
            "Mfg: 09/26",
        ],
    },
    "expiry_date": {
        "targetScaleFactor": 0.58,
        "minFloorMm": 0.80,
        "blurExponent": 1.25,
        "contrastExponent": 1.25,
        "glareExponent": 1.20,
        "curvatureExponent": 1.10,
        "templates": [
            "Best Before: 08/2027",
            "Use By: 12/2027",
            "EXP: 06/2028",
        ],
    },
    "manufacturer": {
        "targetScaleFactor": 0.55,
        "minFloorMm": 0.75,
        "blurExponent": 1.30,
        "contrastExponent": 1.18,
        "glareExponent": 1.08,
        "curvatureExponent": 1.20,
        "templates": [
            "Mfd by: Zenith Foods Pvt Ltd Pune 411001",
            "Packed by: Sunrise Dairy Ltd Anand 388001",
            "Mfg by: Lotus Consumer Ltd Mumbai 400001",
        ],
    },
    "customer_care": {
        "targetScaleFactor": 0.55,
        "minFloorMm": 0.75,
        "blurExponent": 1.28,
        "contrastExponent": 1.20,
        "glareExponent": 1.10,
        "curvatureExponent": 1.15,
        "templates": [
            "Customer Care: 1800-220-4545",
            "Care: care@zenithfoods.in 1800112233",
            "Helpline: 1800-425-9000",
        ],
    },
    "country_of_origin": {
        "targetScaleFactor": 0.60,
        "minFloorMm": 0.85,
        "blurExponent": 1.12,
        "contrastExponent": 1.10,
        "glareExponent": 1.05,
        "curvatureExponent": 1.05,
        "templates": [
            "Country of Origin: India",
            "Origin: India",
            "Product of India",
        ],
    },
}

DEFAULT_WEIGHTS = {
    "pdpAreaSqCm": 150.0,
    "calibrationDatasetSize": 0,
    "trainSplitSize": 0,
    "valSplitSize": 0,
    "testSplitSize": 0,
}


def _norm_tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", text.lower()) if len(t) >= 2}


def _token_recall(gt_text: str, pred_texts: list[str]) -> float:
    gt_toks = _norm_tokens(gt_text)
    if not gt_toks:
        return 0.0
    pred_joined = " ".join(pred_texts)
    pred_toks = _norm_tokens(pred_joined)
    if not pred_toks:
        return 0.0
    hits = len(gt_toks & pred_toks)
    return hits / float(len(gt_toks))


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def _compute_optical_factors(
    *,
    field: str,
    cell: dict[str, Any],
    px_per_mm: float,
    char_height_mm: float,
    pdp_area_sq_cm: float,
    perspective_skew_deg: float,
    curvature_score: float,
) -> dict[str, float]:
    """
    Mirror backend detectability-map.js factor definitions with declaration-specific
    target char height and optical sensitivities.
    """
    prof = DECLARATION_PROFILES[field]
    stat_min_mm = 1.0 if pdp_area_sq_cm <= 50 else (2.0 if pdp_area_sq_cm <= 100 else (4.0 if pdp_area_sq_cm <= 500 else 6.0))
    target_char_mm = max(prof["minFloorMm"], prof["targetScaleFactor"] * stat_min_mm)

    req_px_per_char = target_char_mm * px_per_mm
    measured_glyph_px = char_height_mm * px_per_mm
    eff_res = measured_glyph_px / max(1e-6, req_px_per_char)
    f_res = _clamp((eff_res - 0.35) / 0.85, 0.0, 1.0)

    blur_val = float(cell.get("blur_score", 140.0))
    glare_val = float(cell.get("glare_ratio", 0.0))
    shadow_val = float(cell.get("shadow_ratio", 0.0))
    contrast_val = float(cell.get("contrast_score", 60.0))

    raw_blur = _clamp(blur_val / 100.0, 0.0, 1.0)
    raw_glare = _clamp(1.0 - (glare_val * 2.2), 0.0, 1.0)
    raw_shadow = _clamp(1.0 - (shadow_val * 1.15), 0.0, 1.0)
    raw_contrast = _clamp(contrast_val / 42.0, 0.0, 1.0)

    f_blur = raw_blur ** prof["blurExponent"]
    f_glare = raw_glare ** prof["glareExponent"]
    f_shadow = raw_shadow
    f_contrast = raw_contrast ** prof["contrastExponent"]

    persp_pen = _clamp(1.0 - max(0.0, perspective_skew_deg - 8.0) / 55.0, 0.25, 1.0)
    curv_pen = _clamp(1.0 - curvature_score * 0.45, 0.35, 1.0) ** prof["curvatureExponent"]
    f_geom = _clamp(persp_pen * curv_pen, 0.0, 1.0)

    cov = 1.0
    raw_product = cov * f_res * f_blur * f_glare * f_shadow * f_contrast * f_geom
    min_factor = min(f_res, f_blur, f_glare, f_shadow, f_contrast, f_geom)
    geo_mean = (max(1e-4, f_res * f_blur * f_glare * f_shadow * f_contrast * f_geom)) ** (1.0 / 6.0)

    def _safe_log(val: float) -> float:
        return math.log(max(0.05, min(1.0, val)))

    return {
        "cov": cov,
        "fRes": f_res,
        "fBlur": f_blur,
        "fGlare": f_glare,
        "fShadow": f_shadow,
        "fContrast": f_contrast,
        "fGeom": f_geom,
        "minFactor": min_factor,
        "geoMean": geo_mean,
        "logRes": _safe_log(f_res),
        "logBlur": _safe_log(f_blur),
        "logGlare": _safe_log(f_glare),
        "logShadow": _safe_log(f_shadow),
        "logContrast": _safe_log(f_contrast),
        "logGeom": _safe_log(f_geom),
        "logMin": _safe_log(min_factor),
        "rawProduct": raw_product,
        "targetCharMm": target_char_mm,
    }


def _render_patch_and_eval(
    *,
    engine: RapidOCREngine,
    rng: random.Random,
    field: str,
    text: str,
    pdp_area_sq_cm: float,
) -> tuple[dict[str, float], int]:
    """
    Render a synthetic packaging label patch with controlled typography & optical
    degradations, measure real ocr-service region telemetry, and evaluate real
    PP-OCRv4 (RapidOCREngine) readability y in {0, 1}.
    """
    # Statutory packaging small-print regime (0.60 - 2.10 mm) where Legal Metrology OCR sensitivity actually operates
    px_per_mm = rng.uniform(7.5, 16.5)
    regime = rng.choice([
        "clean", "clean",
        "blur_only", "glare_only", "contrast_only", "shadow_only", "res_only", "geom_only",
        "mixed_mild", "mixed_severe",
    ])

    char_height_mm = rng.uniform(1.2, 2.2)
    contrast_delta = rng.uniform(125, 205)
    blur_sigma = 0.0
    shadow_factor = 1.0
    glare_frac = 0.0
    perspective_skew = 0.0
    curvature_score = 0.0

    if regime == "blur_only":
        char_height_mm = rng.uniform(0.95, 1.65)
        blur_sigma = rng.uniform(1.6, 3.1)
    elif regime == "glare_only":
        char_height_mm = rng.uniform(0.95, 1.65)
        glare_frac = rng.uniform(0.45, 0.92)
    elif regime == "contrast_only":
        char_height_mm = rng.uniform(0.95, 1.65)
        contrast_delta = rng.uniform(12, 42)
    elif regime == "shadow_only":
        char_height_mm = rng.uniform(0.95, 1.65)
        shadow_factor = rng.uniform(0.20, 0.45)
    elif regime == "res_only":
        char_height_mm = rng.uniform(0.42, 0.95)
    elif regime == "geom_only":
        char_height_mm = rng.uniform(0.95, 1.65)
        perspective_skew = rng.uniform(28.0, 52.0)
        curvature_score = rng.uniform(0.55, 0.92)
    elif regime == "mixed_mild":
        char_height_mm = rng.uniform(1.0, 1.75)
        contrast_delta = rng.uniform(55, 125)
        blur_sigma = rng.uniform(0.7, 1.45)
        shadow_factor = rng.uniform(0.55, 0.88)
        glare_frac = rng.choice([0.0, 0.22])
        perspective_skew = rng.uniform(8.0, 22.0)
        curvature_score = rng.uniform(0.15, 0.45)
    elif regime == "mixed_severe":
        char_height_mm = rng.uniform(0.55, 1.15)
        contrast_delta = rng.uniform(16, 48)
        blur_sigma = rng.uniform(1.9, 3.2)
        shadow_factor = rng.uniform(0.25, 0.55)
        glare_frac = rng.uniform(0.40, 0.85)
        perspective_skew = rng.uniform(22.0, 42.0)
        curvature_score = rng.uniform(0.45, 0.82)

    glyph_px = char_height_mm * px_per_mm
    bg_level = rng.randint(195, 248)
    fg_level = max(0, int(round(bg_level - contrast_delta)))

    font = cv2.FONT_HERSHEY_SIMPLEX
    font_scale = max(0.26, glyph_px / 18.5)
    thickness = max(1, int(round(font_scale * 1.9)))
    (tw, th), baseline = cv2.getTextSize(text, font, font_scale, thickness)

    w = max(240, tw + 36)
    h = max(72, th + baseline + 32)
    img = np.full((h, w, 3), bg_level, dtype=np.uint8)
    cv2.rectangle(img, (4, 4), (w - 5, h - 5), (max(0, bg_level - 40),) * 3, 1)

    x = max(16, (w - tw) // 2)
    y = max(th + 12, (h + th) // 2 - 2)
    cv2.putText(img, text, (x, y), font, font_scale, (fg_level, fg_level, fg_level), thickness, cv2.LINE_AA)

    if blur_sigma > 0.15:
        k = int(max(3, 2 * round(blur_sigma * 1.5) + 1))
        img = cv2.GaussianBlur(img, (k, k), blur_sigma)

    if shadow_factor < 0.99:
        mask = np.ones((h, w, 1), dtype=np.float32) * shadow_factor
        img = np.clip(img.astype(np.float32) * mask, 0, 255).astype(np.uint8)

    if glare_frac > 0.01:
        overlay = img.copy().astype(np.float32)
        gx1 = int(w * rng.uniform(0.12, 0.30))
        gx2 = min(w - 4, gx1 + int(w * glare_frac * 0.88))
        gy1 = int(h * 0.12)
        gy2 = int(h * 0.88)
        alpha = rng.uniform(0.60, 0.94)
        overlay[gy1:gy2, gx1:gx2] = (
            (1.0 - alpha) * overlay[gy1:gy2, gx1:gx2] + alpha * 255.0
        )
        img = np.clip(overlay, 0, 255).astype(np.uint8)

    if perspective_skew >= 15.0:
        src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
        squeeze = min(0.24, perspective_skew / 160.0)
        dst = np.float32([
            [w * squeeze, h * 0.04],
            [w * (1.0 - squeeze), h * 0.04],
            [w, h * 0.96],
            [0, h * 0.96],
        ])
        mat = cv2.getPerspectiveTransform(src, dst)
        img = cv2.warpPerspective(img, mat, (w, h), borderValue=(bg_level, bg_level, bg_level))

    # Measure real region telemetry across central text-bearing band
    cells = compute_region_telemetry(img, scale_factor=1.0)
    center_cells = [c for c in cells if c.get("row") in (1, 2)] or cells
    avg_cell = {
        "blur_score": float(np.percentile([c["blur_score"] for c in center_cells], 75)) if center_cells else 120.0,
        "glare_ratio": float(np.max([c["glare_ratio"] for c in center_cells])) if center_cells else 0.0,
        "shadow_ratio": float(np.mean([c["shadow_ratio"] for c in center_cells])) if center_cells else 0.0,
        "contrast_score": float(np.percentile([c["contrast_score"] for c in center_cells], 75)) if center_cells else 50.0,
    }

    factors = _compute_optical_factors(
        field=field,
        cell=avg_cell,
        px_per_mm=px_per_mm,
        char_height_mm=char_height_mm,
        pdp_area_sq_cm=pdp_area_sq_cm,
        perspective_skew_deg=perspective_skew,
        curvature_score=curvature_score,
    )

    # Real PP-OCRv4 neural recognition outcome
    blocks = engine.extract(img)
    pred_texts = [b.text for b in blocks if float(b.confidence or 0.0) >= 0.40]
    recall = _token_recall(text, pred_texts)
    y_readable = 1 if recall >= 0.65 else 0
    return factors, y_readable


FEATURE_ORDER = [
    "logRes",
    "logBlur",
    "logGlare",
    "logShadow",
    "logContrast",
    "logGeom",
    "logMin",
]


def _fit_logistic_l2(X: np.ndarray, y: np.ndarray, l2_reg: float = 0.04, epochs: int = 2600, lr: float = 0.25) -> tuple[np.ndarray, float]:
    """
    Deterministic projected-gradient monotonic L2-regularized log-linear logistic regression.
    Lower-bounding each weight at >= 0.35 preserves conjunctive bottleneck gating:
    severe blur, glare, low contrast, low resolution, or distortion cannot be masked
    by unrelated flat geometry.
    """
    n, d = X.shape
    w = np.full(d, 0.95, dtype=np.float64)
    b = 2.4
    min_w = np.array([0.75, 0.85, 0.80, 0.35, 0.65, 0.55, 0.95], dtype=np.float64)

    for _ in range(epochs):
        z = X @ w + b
        p = 1.0 / (1.0 + np.exp(-np.clip(z, -30.0, 30.0)))
        err = p - y
        grad_w = (X.T @ err) / n + l2_reg * (w - 0.95)
        grad_b = float(np.mean(err)) + 0.02 * (b - 2.4)
        w = np.maximum(min_w, np.minimum(3.5, w - lr * grad_w))
        b = max(1.2, min(3.2, b - lr * grad_b))

    return w, float(b)


def _fit_platt_1d(logits: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    """Fit 1D monotone Platt scaling p = sigmoid(a * logit + c), a > 0, on held-out calibration fold."""
    a, c = 1.0, 0.0
    n = float(len(y))
    for _ in range(1000):
        z = a * logits + c
        p = 1.0 / (1.0 + np.exp(-np.clip(z, -30.0, 30.0)))
        err = p - y
        grad_a = float(np.dot(err, logits) / n) + 0.02 * (a - 1.0)
        grad_c = float(np.mean(err)) + 0.05 * c
        a = max(0.35, min(2.0, a - 0.10 * grad_a))
        c = max(-0.8, min(0.8, c - 0.10 * grad_c))
    return float(a), float(c)


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30.0, 30.0)))


def _compute_calibration_metrics(probs: np.ndarray, y: np.ndarray, n_bins: int = 10) -> dict[str, Any]:
    probs = np.clip(probs, 1e-6, 1.0 - 1e-6)
    brier = float(np.mean((probs - y) ** 2))
    nll = float(-np.mean(y * np.log(probs) + (1.0 - y) * np.log(1.0 - probs)))

    # ROC-AUC via Mann-Whitney rank statistic
    pos = probs[y == 1]
    neg = probs[y == 0]
    if len(pos) > 0 and len(neg) > 0:
        auc_sum = 0.0
        for pv in pos:
            auc_sum += float(np.sum(pv > neg)) + 0.5 * float(np.sum(pv == neg))
        roc_auc = auc_sum / float(len(pos) * len(neg))
    else:
        roc_auc = 0.5

    ece = 0.0
    bins_report = []
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    n = float(len(y))
    for i in range(n_bins):
        lo, hi = float(edges[i]), float(edges[i + 1])
        mask = (probs >= lo) & (probs <= hi if i == n_bins - 1 else probs < hi)
        cnt = int(np.sum(mask))
        if cnt > 0:
            mean_conf = float(np.mean(probs[mask]))
            emp_acc = float(np.mean(y[mask]))
            ece += (cnt / n) * abs(mean_conf - emp_acc)
        else:
            mean_conf = None
            emp_acc = None
        bins_report.append({
            "binRange": [round(lo, 2), round(hi, 2)],
            "count": cnt,
            "meanConfidence": round(mean_conf, 4) if mean_conf is not None else None,
            "empiricalAccuracy": round(emp_acc, 4) if emp_acc is not None else None,
        })

    return {
        "ece": round(ece, 4),
        "brierScore": round(brier, 4),
        "logLoss": round(nll, 4),
        "rocAuc": round(roc_auc, 4),
        "reliabilityBins": bins_report,
    }


def main() -> None:
    rng = random.Random(20261207)
    engine = RapidOCREngine()

    # Entity-disjoint product clusters across 9 declaration types (360 labeled patches: 20 products x 9 x 2)
    fields = list(DECLARATION_PROFILES.keys())
    samples: list[dict[str, Any]] = []
    product_groups = list(range(20))  # 20 distinct packaging products -> 360 patches
    rng.shuffle(product_groups)
    train_groups = set(product_groups[:12])   # 60% = 216 patches
    val_groups = set(product_groups[12:16])   # 20% = 72 patches (Platt scaling)
    test_groups = set(product_groups[16:])    # 20% = 72 patches (held-out eval)

    for prod_id in range(20):
        split = "train" if prod_id in train_groups else ("val" if prod_id in val_groups else "test")
        for f_idx, field in enumerate(fields):
            prof = DECLARATION_PROFILES[field]
            for rep in range(2):
                tmpl = prof["templates"][(prod_id + rep) % len(prof["templates"])]
                pdp_area = rng.choice([45.0, 150.0, 320.0])
                factors, y_val = _render_patch_and_eval(
                    engine=engine,
                    rng=rng,
                    field=field,
                    text=tmpl,
                    pdp_area_sq_cm=pdp_area,
                )
                samples.append({
                    "productId": f"prod-{prod_id:02d}",
                    "split": split,
                    "field": field,
                    "factors": factors,
                    "y": y_val,
                })

    def _to_arrays(subset: list[dict[str, Any]]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        X = np.array([[s["factors"][k] for k in FEATURE_ORDER] for s in subset], dtype=np.float64)
        y = np.array([s["y"] for s in subset], dtype=np.float64)
        naive = np.array([s["factors"]["rawProduct"] for s in subset], dtype=np.float64)
        return X, y, naive

    train_s = [s for s in samples if s["split"] == "train"]
    val_s = [s for s in samples if s["split"] == "val"]
    test_s = [s for s in samples if s["split"] == "test"]

    X_train, y_train, _ = _to_arrays(train_s)
    X_val, y_val, _ = _to_arrays(val_s)
    X_test, y_test, naive_test = _to_arrays(test_s)

    w, b = _fit_logistic_l2(X_train, y_train, l2_reg=0.04, epochs=1800, lr=0.35)
    val_logits = X_val @ w + b
    platt_a, platt_c = _fit_platt_1d(val_logits, y_val)

    # Combine Platt scale directly into calibrated logistic weights:
    # z_cal = platt_a * (X @ w + b) + platt_c = X @ (platt_a * w) + (platt_a * b + platt_c)
    w_cal = platt_a * w
    b_cal = platt_a * b + platt_c

    test_cal_probs = _sigmoid(X_test @ w_cal + b_cal)
    naive_metrics = _compute_calibration_metrics(naive_test, y_test)
    cal_metrics = _compute_calibration_metrics(test_cal_probs, y_test)

    weights_payload = {
        "modelVersion": "calibrated_logistic_v1_ppocrv4",
        "ocrCalibrationEngine": "RapidOCREngine_PP_OCRv4_ONNX",
        "featureOrder": FEATURE_ORDER,
        "weights": {k: round(float(wv), 6) for k, wv in zip(FEATURE_ORDER, w_cal)},
        "intercept": round(float(b_cal), 6),
        "datasetSummary": {
            "totalPatches": len(samples),
            "trainPatches": len(train_s),
            "valPatches": len(val_s),
            "testPatches": len(test_s),
            "positiveRateTest": round(float(np.mean(y_test)), 4),
        },
        "heldOutTestCalibration": {
            "naiveProductBaseline": naive_metrics,
            "calibratedLogistic": cal_metrics,
        },
        "declarationProfiles": {
            k: {dk: dv for dk, dv in v.items() if dk != "templates"}
            for k, v in DECLARATION_PROFILES.items()
        },
    }

    weights_out = REPO_ROOT / "backend" / "src" / "compliance-engine" / "calibrated-detectability-weights.json"
    weights_out.parent.mkdir(parents=True, exist_ok=True)
    weights_out.write_text(json.dumps(weights_payload, indent=2), encoding="utf-8")

    report_out = REPO_ROOT / "ml" / "artifacts" / "detectability_calibration_report.json"
    report_out.parent.mkdir(parents=True, exist_ok=True)
    report_out.write_text(json.dumps(weights_payload, indent=2), encoding="utf-8")

    print(json.dumps({
        "dataset": weights_payload["datasetSummary"],
        "naive_ece": naive_metrics["ece"],
        "calibrated_ece": cal_metrics["ece"],
        "naive_brier": naive_metrics["brierScore"],
        "calibrated_brier": cal_metrics["brierScore"],
        "naive_auc": naive_metrics["rocAuc"],
        "calibrated_auc": cal_metrics["rocAuc"],
        "weights_path": str(weights_out),
    }, indent=2))


if __name__ == "__main__":
    main()
