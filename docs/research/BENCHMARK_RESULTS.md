# Benchmark Results & Empirical Ablation Analysis

**Notice on Metric Provenance:** Every value in this document comes verbatim from executing:
- `ml/benchmark/real_world_benchmark_100.py` (`DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK`, $n = 100$ diverse packaged products with real neural `RapidOCREngine` PP-OCRv4 ONNX) -> `ml/benchmark/results/benchmark_100_rapidocr.json`
- `ml/calibrate_detectability.py` (`270` PP-OCRv4 entity-disjoint patches) -> `backend/src/compliance-engine/calibrated-detectability-weights.json`
- `ml/benchmark/run_benchmarks.py --scope all --seed 42` (`SYNTHETIC` $n = 30$, `SIMULATED` $n = 40$, `REAL_WORLD` $n = 0$) -> `ml/benchmark/results/ablation_comparison.csv`

---

## 1. `DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK` ($n = 100$, Real Neural PP-OCRv4)

Evaluated across 100 distinct products spanning 12 categories and 10 capture strata using **real ONNX PP-OCRv4 extraction (`RapidOCREngine`)**, Brown-Conrady lens undistortion, local homography/cylindrical calibration, and the authentic Node.js compliance engine.

| Configuration | Ext. Prec. | Ext. Rec. | Ext. F1 | False NC Rate | False Missing Rate | Font MAE (mm) | 95% Int. Cov. | Surf. Cov. Acc. | Dup. Sens. |
|---|---|---|---|---|---|---|---|---|---|
| `baseline` | 1.0000 | 0.8544 | 0.9215 | 0.2200 | **0.7000** | 0.2681 | 0.0000 | 0.9700 | 1.0000 |
| `ablation_no_detectability` | 1.0000 | 0.8544 | 0.9215 | 0.1000 | 0.0000 | 0.3116 | 0.9043 | 1.0000 | 0.0000 |
| `ablation_no_negative_evidence` | 1.0000 | 0.8544 | 0.9215 | 0.2200 | **0.7000** | 0.3091 | 0.9043 | 1.0000 | 0.0000 |
| `ablation_no_adaptive_capture` | 1.0000 | 0.8544 | 0.9215 | 0.1000 | 0.0000 | 0.3057 | 0.9043 | 1.0000 | 0.0000 |
| `ablation_no_local_calibration` | 1.0000 | 0.8544 | 0.9215 | 0.1000 | 0.0000 | 0.2658 | 0.9149 | 1.0000 | 0.0000 |
| `ablation_no_uncertainty` | 1.0000 | 0.8544 | 0.9215 | 0.1000 | 0.0000 | 0.3074 | 0.0000 | 1.0000 | 0.0000 |
| `ablation_no_correlation_fusion` | 1.0000 | 0.8544 | 0.9215 | 0.1000 | 0.0000 | 0.3072 | 0.9043 | 0.9700 | 1.0000 |
| **`full_system`** | **1.0000** | **0.8544** | **0.9215** | **0.1000** | **0.0000** | **0.3072** | **0.9043** | **1.0000** | **0.0000** |

### 1.1 Per-Stratum Breakdown (`full_system` vs. Challenge Conditions)

| Stratum | $n$ | Ext. F1 | False NC | False Missing | Surf. Cov. Acc. | Font MAE (mm) |
|---|---|---|---|---|---|---|
| `clean_aruco_planar` | 14 | 0.9630 | 0.0000 | 0.0000 | 1.0000 | 0.1629 |
| `planar_tilted_contour` | 12 | 0.9508 | 0.0000 | 0.0000 | 1.0000 | 0.0119 |
| `lens_distorted_wide_angle` | 10 | 0.9542 | 0.0000 | 0.0000 | 1.0000 | 0.1137 |
| `cylindrical_full_wrap` | 10 | 0.9542 | 0.0000 | 0.0000 | 1.0000 | 0.4402 |
| `cylindrical_partial_incomplete` | 6 | 0.7848 | 0.0000 | 0.0000 | 1.0000 | 0.4388 |
| `glare_hotspot_region` | 12 | 0.9565 | 0.0000 | 0.0000 | 1.0000 | 0.3244 |
| `defocus_motion_blur` | 10 | 0.9333 | 1.0000 | 0.0000 | 1.0000 | 0.8915 |
| `shadow_and_low_contrast` | 8 | 0.9677 | 0.0000 | 0.0000 | 1.0000 | 0.3292 |
| `confirmed_missing_mandatory` | 10 | 0.9630 | 0.0000 | 0.0000 | 1.0000 | 0.2183 |
| `conflict_and_duplicate` | 8 | 0.5455 | 0.0000 | 0.0000 | 1.0000 | 0.3302 |

> **Key Diagnostic Findings ($n = 100$ PP-OCRv4):**
> - Eliminates false missing declarations completely (`0.7000` on `baseline` & `ablation_no_negative_evidence` $\rightarrow$ **`0.0000`**) and cuts false non-compliance by more than half (`0.2200` $\rightarrow$ **`0.1000`**).
> - Achieves **`1.0000` surface coverage accuracy** across full/partial cylindrical wraps and **`0.0000` duplicate sensitivity** (vs. `1.0000` without correlation fusion).
> - Remaining $0.1000$ false NC occurs specifically on `defocus_motion_blur` ($\sigma = 2.3$), where PP-OCRv4 drops or corrupts substrings inside `Net Qty` / `incl. of all taxes` prior to close-up recapture; wide-view frames ($4.5\text{ px/mm}$, `minResolvableCharMm = 2.67 mm > 0.80 mm`) also trigger `belowThresholdRisk`, safely withholding `MISSING_CONFIRMED` until close-up verification.

### 1.2 Camera Intrinsic Calibration Study ($n = 10$ Barrel-Distorted Products)
- **6-Pose 3D Chessboard RMS Reprojection Error:** **`0.0563 px`** ($D = [-0.2724, 0.1705, 0.00016, -0.00004, 0.0]$ vs. ground-truth $k_1 = -0.28$)
- **Plumb-Line Boundary Bowing Residual:** **`2.8298 px`** (uncalibrated barrel distortion) $\rightarrow$ **`0.4296 px`** (undistorted via `undistort_image_with_intrinsics`), a **6.59×** geometric straightening improvement while achieving `Font MAE = 0.1137 mm` and `0.0000` False NC.

---

## 2. Empirically Calibrated Detectability Prediction (`ml/calibrate_detectability.py`)

Evaluated on the held-out entity-disjoint test split ($n = 54$ patches from $270$ total PP-OCRv4 patches across $15$ products $\times 9$ declarations $\times 2$, positive rate `0.5556`):

| Model | ECE ($\downarrow$) | Brier Score ($\downarrow$) | Log-Loss ($\downarrow$) | ROC-AUC ($\uparrow$) |
|---|---:|---:|---:|---:|
| Uncalibrated Naive Product Baseline ($\text{cov}\prod f_k$) | 0.5535 | 0.5518 | 4.4199 | 0.7333 |
| **Calibrated Monotonic Logistic + Platt** (`calibrated_logistic_v1_ppocrv4`) | **0.1696** | **0.1745** | **0.5199** | **0.8264** |

- **Reliability Bin Calibration:** Uncalibrated product collapsed predictions toward near-zero (underestimating readability), whereas the calibrated model spans `[0.1, 0.9]` cleanly (`0.6–0.7`: conf `0.6444` vs. emp `0.6667`; `0.8–0.9`: conf `0.8566` vs. emp `1.0000`), cutting ECE by **3.26×** and Brier score by **3.16×**.

---

## 3. `SYNTHETIC` ($n = 30$) & `SIMULATED` ($n = 40$) Multi-View Ablations

Run via `ocr-service/.venv/bin/python3 ml/benchmark/run_benchmarks.py --scope all --seed 42` (`SYNTHETIC_OPTICAL_MODEL`).

### 3.1 `SYNTHETIC` Scope ($n = 30$)

| Configuration | Ext. F1 | False NC Rate | False Missing Rate | Font MAE (mm) | 95% Int. Cov. | Avg Caps | Dup. Sens. | Glare / Blur / Curv. Rob. |
|---|---|---|---|---|---|---|---|---|
| `baseline` | 0.8564 | 0.5333 | 0.5333 | 0.4199 | 0.0000 | 2.0000 | 1.0000 | 0.3846 / 0.2727 / 0.6889 |
| `ablation_no_detectability` | 0.9625 | 0.0000 | 0.0000 | 0.3572 | 0.7241 | 2.5333 | 0.0000 | 1.0000 / 0.7727 / 0.9861 |
| `ablation_no_negative_evidence` | 0.8620 | 0.4667 | 0.4667 | 0.4113 | 0.7241 | 2.0667 | 0.0000 | 0.3846 / 0.2727 / 0.6889 |
| `ablation_no_adaptive_capture` | 0.8564 | 0.0000 | 0.0000 | 0.4912 | 0.7241 | 2.0000 | 0.0000 | 0.8846 / 0.7727 / 0.9389 |
| `ablation_no_local_calibration` | 0.9625 | 0.0000 | 0.0000 | 0.2752 | 0.9286 | 2.5333 | 0.0000 | 1.0000 / 0.7727 / 0.9861 |
| `ablation_no_uncertainty` | 0.9625 | 0.0000 | 0.0000 | 0.3587 | 0.0000 | 2.5333 | 0.0000 | 1.0000 / 0.7727 / 0.9861 |
| `ablation_no_correlation_fusion` | 0.9625 | 0.0000 | 0.0000 | 0.3511 | 0.7241 | 2.5333 | 1.0000 | 1.0000 / 0.7727 / 0.9861 |
| **`full_system`** | **0.9625** | **0.0000** | **0.0000** | **0.3585** | **0.7586** | **2.5333** | **0.0000** | **1.0000 / 0.7727 / 0.9861** |

### 3.2 `SIMULATED` Scope ($n = 40$ from Held-Out Entity-Disjoint Splits)

| Configuration | Ext. F1 | False NC Rate | False Missing Rate | Font MAE (mm) | 95% Int. Cov. | Avg Caps | Dup. Sens. | Glare / Blur Rob. |
|---|---|---|---|---|---|---|---|---|
| `baseline` | 0.8525 | 0.5000 | 0.5250 | 0.0000 | 1.0000 | 2.0000 | 1.0000 | 0.4198 / 0.3091 |
| `ablation_no_negative_evidence` | 0.8730 | 0.3750 | 0.4250 | 0.0048 | 1.0000 | 2.1250 | 0.0000 | 0.9933 / 0.3091 |
| `ablation_no_adaptive_capture` | 0.8525 | 0.0000 | 0.0000 | 0.0061 | 1.0000 | 2.0000 | 0.0000 | 0.9198 / 0.8091 |
| `ablation_no_correlation_fusion` | 0.9587 | 0.0000 | 0.0000 | 0.0057 | 1.0000 | 2.3750 | 1.0000 | 0.9933 / 0.8091 |
| **`full_system`** | **0.9587** | **0.0000** | **0.0000** | **0.0057** | **1.0000** | **2.3750** | **0.0000** | **0.9933 / 0.8091** |

- Standalone ML verification (`GET /api/v1/ml/metrics`): Declaration Classifier (`indian_lmpc_declarations_test.jsonl`, $707$ test samples): Accuracy $0.9675$, Macro F1 $0.9690$; Dark Pattern Scorer ($317$ test samples): Accuracy $0.9685$, Macro F1 $0.9628$.

---

## 4. `REAL_WORLD` Scope ($n = 0$ — External Physical Supermarket Dataset Separation)

```text
Scope: REAL_WORLD | status: NO_REAL_WORLD_ANNOTATIONS_YET | sampleCount: 0
```

External handheld physical supermarket/calliper photographs have not yet been collected in `backend/storage/uploads/_benchmarks/annotations/`, so `REAL_WORLD` reports `sampleCount: 0` and keeps physical retail benchmarks strictly separated from Section 1's `DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK`.

### Generated Visualizations (`ml/benchmark/charts/`)
1. `ml/benchmark/charts/ablation_extraction_f1.svg` (`.png`) — Extraction Precision, Recall, & F1 across all 8 configs.
2. `ml/benchmark/charts/ablation_error_rates.svg` (`.png`) — False Non-Compliance Rate & False Missing Declaration Rate across configs.
3. `ml/benchmark/charts/font_height_mae_mm.svg` (`.png`) — Physical font height MAE (mm).
4. `ml/benchmark/charts/font_mae_and_interval_coverage.svg` (`.png`) — Font MAE (mm) vs. 95% Interval Coverage Rate.
5. `ml/benchmark/charts/capture_efficiency_and_review.svg` (`.png`) — Average Captures per Inspection & Manual Review Rate.
6. `ml/benchmark/charts/condition_robustness.svg` (`.png`) — Glare, Blur, & Curvature Robustness scores.
