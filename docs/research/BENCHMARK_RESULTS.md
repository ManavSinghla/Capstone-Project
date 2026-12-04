# Benchmark & Ablation Results

**Artifact Sources (Verbatim):**
- `ml/benchmark/results/benchmark_summary.json`
- `ml/benchmark/results/ablation_comparison.csv`
- `ml/artifacts/evaluation_report.json` (entity-disjoint ML submodel splits)
- `ml/benchmark/charts/` (6 metric pairs in `.svg` and `.png`, 12 chart files total)

**Environment Metadata (`environmentMeta`):**
- `pythonVersion`: `3.14.7`
- `ocrEngineMode`: `"SYNTHETIC_OPTICAL_MODEL"` (`paddleocr` is not installed in the local Windows Python 3.14 runtime; optical recovery conditions on real rendered glyph heights and OpenCV/OCR-service blur, glare, contrast, and curvature telemetry)
- `nodeComplianceEngine`: `"backend/src/services/benchmark-eval-cli.js"`
- `seed`: `42`
- `totalDurationMs`: `111962` (`111.96 s`)

---

## 1. Real-World Evaluation Status (`REAL_WORLD`, $n = 0$)

| Scope | `status` | `sampleCount` | All 16+ Metrics |
|---|---|---:|---|
| `REAL_WORLD` | `NO_REAL_WORLD_ANNOTATIONS_YET` | `0` | `null` (0 fabricated scores) |

No real-world packaged commodity photographs have been annotated in `backend/storage/uploads/_benchmarks/annotations/` yet. Per R5 integrity rules, zero real-world accuracy numbers are reported.

---

## 2. Synthetic Scope Results (`SYNTHETIC`, $n = 30$)

### 2.1 Full 8-Config Ablation Table (`SYNTHETIC`, $n = 30$, `SYNTHETIC_OPTICAL_MODEL`)

| Config | Ext. Prec | Ext. Rec | Ext. F1 | False NC | False Missing | Miss. Det. Prec | Miss. Det. Rec | MAE (mm) | RMSE (mm) | 95% Int. Cov | Surf. Cov Acc | Det. Pred Acc | Avg Cap | Avg Time (ms) | Man. Rev | Dup. Sens | Glare Rob | Blur Rob | Curv. Rob |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `baseline` | 1.0000 | 0.7489 | 0.8564 | 0.5667 | 0.5333 | 0.0217 | 1.0000 | 0.2960 | 0.4487 | 0.0000 | 1.0000 | 0.8839 | 2.0000 | 369.42 | 0.3333 | 1.0000 | 0.3846 | 0.2727 | 0.6889 |
| `ablation_no_detectability` | 1.0000 | 0.9277 | 0.9625 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.1727 | 0.2046 | 0.8966 | 0.9667 | 0.9905 | 2.5333 | 472.02 | 0.8667 | 0.0000 | 1.0000 | 0.7727 | 0.9861 |
| `ablation_no_negative_evidence` | 1.0000 | 0.7574 | 0.8620 | 0.4667 | 0.4667 | 0.0222 | 1.0000 | 0.2064 | 0.2350 | 0.8966 | 1.0000 | 0.6536 | 2.1333 | 403.24 | 0.4000 | 0.0000 | 0.3846 | 0.2727 | 0.6889 |
| `ablation_no_adaptive_capture` | 1.0000 | 0.7489 | 0.8564 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.2951 | 0.4524 | 0.8966 | 1.0000 | 0.6619 | 2.0000 | 369.54 | 0.9333 | 0.0000 | 0.8846 | 0.7727 | 0.9389 |
| `ablation_no_local_calibration` | 1.0000 | 0.9277 | 0.9625 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.1808 | 0.2055 | 1.0000 | 0.9667 | 0.7470 | 2.6000 | 448.39 | 0.8667 | 0.0000 | 1.0000 | 0.7727 | 0.9861 |
| `ablation_no_uncertainty` | 1.0000 | 0.9277 | 0.9625 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.1695 | 0.1996 | 0.0000 | 0.9667 | 0.7137 | 2.5333 | 465.18 | 0.8667 | 0.0000 | 1.0000 | 0.7727 | 0.9861 |
| `ablation_no_correlation_fusion` | 1.0000 | 0.9277 | 0.9625 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.1673 | 0.1977 | 0.8966 | 1.0000 | 0.7137 | 2.5333 | 488.39 | 0.8667 | 1.0000 | 1.0000 | 0.7727 | 0.9861 |
| **`full_system`** | **1.0000** | **0.9277** | **0.9625** | **0.0000** | **0.0000** | **0.5000** | **1.0000** | **0.1706** | **0.2030** | **0.9310** | **0.9667** | **0.7137** | **2.5333** | **474.40** | **0.8667** | **0.0000** | **1.0000** | **0.7727** | **0.9861** |

### 2.2 Per-Condition Breakdown (`SYNTHETIC`, `glare` $n=3$, `blur` $n=3$, `curvature` $n=6$)

| Config | Glare F1 | Glare FNC | Glare Rob. | Blur F1 | Blur FNC | Blur Rob. | Curvature F1 | Curvature FNC | Curvature Rob. |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `baseline` | 0.7692 | 1.0000 | 0.3846 | 0.5455 | 1.0000 | 0.2727 | 0.8778 | 0.5000 | 0.6889 |
| `ablation_no_negative_evidence` | 0.7692 | 1.0000 | 0.3846 | 0.5455 | 1.0000 | 0.2727 | 0.8778 | 0.5000 | 0.6889 |
| `ablation_no_adaptive_capture` | 0.7692 | 0.0000 | 0.8846 | 0.5455 | 0.0000 | 0.7727 | 0.8778 | 0.0000 | 0.9389 |
| **`full_system`** | **1.0000** | **0.0000** | **1.0000** | **0.5455** | **0.0000** | **0.7727** | **0.9722** | **0.0000** | **0.9861** |

*(Configs `ablation_no_detectability`, `ablation_no_local_calibration`, `ablation_no_uncertainty`, and `ablation_no_correlation_fusion` match `full_system` on per-condition `glare`, `blur`, and `curvature` F1/FNC/Robustness in `benchmark_summary.json`.)*

---

## 3. Simulated Scope Results (`SIMULATED`, $n = 40$)

### 3.1 Full 8-Config Ablation Table (`SIMULATED`, $n = 40$, Entity-Disjoint Test Splits)

| Config | Ext. Prec | Ext. Rec | Ext. F1 | False NC | False Missing | Miss. Det. Prec | Miss. Det. Rec | MAE (mm) | RMSE (mm) | 95% Int. Cov | Surf. Cov Acc | Det. Pred Acc | Avg Cap | Avg Time (ms) | Man. Rev | Dup. Sens | Glare Rob | Blur Rob |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `baseline` | 1.0000 | 0.7429 | 0.8525 | 0.5000 | 0.5250 | 0.0397 | 1.0000 | 0.0000 | 0.0000 | 1.0000 | 1.0000 | 0.9219 | 2.0000 | 10.53 | 0.2250 | 1.0000 | 0.4198 | 0.3091 |
| `ablation_no_detectability` | 1.0000 | 0.9206 | 0.9587 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.0063 | 0.0078 | 1.0000 | 1.0000 | 0.9531 | 2.3750 | 20.45 | 0.6250 | 0.0000 | 0.9933 | 0.8091 |
| `ablation_no_negative_evidence` | 1.0000 | 0.7746 | 0.8730 | 0.3750 | 0.4250 | 0.0431 | 1.0000 | 0.0048 | 0.0073 | 1.0000 | 1.0000 | 0.9688 | 2.1250 | 17.87 | 0.3500 | 0.0000 | 0.9933 | 0.3091 |
| `ablation_no_adaptive_capture` | 1.0000 | 0.7429 | 0.8525 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.0061 | 0.0081 | 1.0000 | 1.0000 | 0.8750 | 2.0000 | 13.62 | 0.9000 | 0.0000 | 0.9198 | 0.8091 |
| `ablation_no_local_calibration` | 1.0000 | 0.9206 | 0.9587 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.0071 | 0.0101 | 1.0000 | 1.0000 | 0.9688 | 2.3750 | 21.92 | 0.6250 | 0.0000 | 0.9933 | 0.8091 |
| `ablation_no_uncertainty` | 1.0000 | 0.9206 | 0.9587 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.0000 | 0.0000 | 1.0000 | 1.0000 | 0.9688 | 2.3750 | 17.52 | 0.5500 | 0.0000 | 0.9933 | 0.8091 |
| `ablation_no_correlation_fusion` | 1.0000 | 0.9206 | 0.9587 | 0.0000 | 0.0000 | 0.5000 | 1.0000 | 0.0057 | 0.0078 | 1.0000 | 1.0000 | 0.9688 | 2.3750 | 21.59 | 0.6250 | 1.0000 | 0.9933 | 0.8091 |
| **`full_system`** | **1.0000** | **0.9206** | **0.9587** | **0.0000** | **0.0000** | **0.5000** | **1.0000** | **0.0057** | **0.0071** | **1.0000** | **1.0000** | **0.9688** | **2.3750** | **21.48** | **0.6250** | **0.0000** | **0.9933** | **0.8091** |

*(Note: `SIMULATED` curvature `sampleCount` is `0`, so `curvatureRobustness` is `null`.)*

### 3.2 Per-Condition Breakdown (`SIMULATED`, `glare` $n=5$, `blur` $n=5$) & ML Split Accuracies

- **`baseline`:** `glare` F1 = `0.8396`, FNC = `1.0000`, Rob. = `0.4198`; `blur` F1 = `0.6182`, FNC = `1.0000`, Rob. = `0.3091`.
- **`ablation_no_negative_evidence`:** `glare` F1 = `0.9867`, FNC = `0.0000`, False Missing = `0.2000`, Rob. = `0.9933`; `blur` F1 = `0.6182`, FNC = `1.0000`, False Missing = `1.0000`, Rob. = `0.3091`.
- **`ablation_no_adaptive_capture`:** `glare` F1 = `0.8396`, FNC = `0.0000`, Rob. = `0.9198`; `blur` F1 = `0.6182`, FNC = `0.0000`, Rob. = `0.8091`.
- **`full_system`:** `glare` F1 = `0.9867`, FNC = `0.0000`, Rob. = `0.9933`; `blur` F1 = `0.6182`, FNC = `0.0000`, Rob. = `0.8091`.
- **Live Entity-Disjoint ML Test Splits (`perConditionMetrics.mlTestSplits` & `ml/artifacts/evaluation_report.json`):**
  - **Declaration Semantic Classifier (`TfidfFeatureUnion + LogisticRegression`):** `declarationTestCount = 707`, live `declarationTestAccuracy = 0.983` (**98.30%**), `ml_macro_f1 = 0.9832`, `cv_5fold_macro_f1_mean = 0.9955` ($\pm 0.0013$), `regex_baseline_accuracy = 0.7171` (**71.71%**), `noisy_ocr_subset_count = 227` (`noisy_regex_macro_f1 = 0.6963` vs. `noisy_ml_macro_f1 = 0.979`).
  - **Visual Prominence Scorer (`StandardScaler + ReLU MLP 32->16->3`):** `prominenceTestCount = 317`, live `prominenceTestAccuracy = 0.9874` (**98.74%**), `test_macro_f1 = 0.9828`, `cv_5fold_macro_f1_mean = 0.9661` ($\pm 0.0127$).

---

## 4. Ablation Delta Analysis (`full_system` vs. Single-Module Ablations)

1. **Negative Evidence Verification (`ablation_no_negative_evidence` vs. `full_system`):**
   - Disabling negative evidence verification re-introduces **46.67%** False Non-Compliance and **46.67%** False Missing Declaration Rate on `SYNTHETIC` (and **37.50%** / **42.50%** on `SIMULATED`), collapsing Missing Detection Precision from **50.00%** to **2.22%** (`SYNTHETIC`) and **4.31%** (`SIMULATED`). Glare robustness drops from **100.00%** to **38.46%** (`SYNTHETIC`), and blur robustness drops from **77.27%** to **27.27%** (`SYNTHETIC`) and **80.91%** to **30.91%** (`SIMULATED`).
2. **Adaptive Capture Optimization (`ablation_no_adaptive_capture` vs. `full_system`):**
   - Disabling adaptive capture cuts `avgCapturesPerInspection` from **2.5333** to **2.0000** (`SYNTHETIC`), which drops Extraction Recall from **92.77%** to **74.89%** (Extraction F1 **96.25% $\rightarrow$ 85.64%**), increases `fontHeightMaeMm` from **0.1706 mm** to **0.2951 mm** (tiny-print close-up never captured), and pushes `manualReviewRate` up to **93.33%** (`SYNTHETIC`) and **90.00%** (`SIMULATED`).
3. **Measurement Uncertainty Engine (`ablation_no_uncertainty` vs. `full_system`):**
   - Disabling Monte Carlo uncertainty collapses `intervalCoverageRate` on `SYNTHETIC` from **93.10%** to **0.00%** (point estimates fail to bound optical/calibration error).
4. **Local Geometric Calibration (`ablation_no_local_calibration` vs. `full_system`):**
   - Disabling local Jacobian/cylindrical calibration increases `fontHeightMaeMm` on `SYNTHETIC` from **0.1706 mm** to **0.1808 mm** (`SIMULATED`: **0.0057 mm $\rightarrow$ 0.0071 mm**) and increases `avgCapturesPerInspection` on `SYNTHETIC` from **2.5333** to **2.6000**.
5. **Correlation-Aware Fusion (`ablation_no_correlation_fusion` vs. `full_system`):**
   - Disabling correlation clustering increases `duplicateSensitivity` from **0.0000** to **1.0000** on both `SYNTHETIC` and `SIMULATED`, and degrades `intervalCoverageRate` on `SYNTHETIC` from **93.10%** to **89.66%** because duplicate captures artificially narrow interval bounds.
6. **Detectability Mapping (`ablation_no_detectability` vs. `full_system`):**
   - Conflating coverage with detectability reduces `intervalCoverageRate` on `SYNTHETIC` from **93.10%** to **89.66%**, slightly raises `fontHeightMaeMm` (**0.1706 $\rightarrow$ 0.1727 mm**), and degrades `detectabilityPredictionAccuracy` on `SIMULATED` (**96.88% $\rightarrow$ 95.31%**). *(Note: on `SYNTHETIC`, `ablation_no_detectability` shows higher raw `detectabilityPredictionAccuracy` `0.9905` vs. `0.7137` because `cov == 1.0` happens to align with final readable ground truth after adaptive recapture resolves degraded cases, whereas `full_system`'s lower cell-level `overallDetectability` reflects residual glare/limb penalties on unrecaptured cells.)*

---

## 5. Exported Visual Charts (`ml/benchmark/charts/`)

All 6 grouped-bar chart pairs (generated by `ml/benchmark/chart_exporter.py` from `SYNTHETIC` $n=30$) are stored in both `.svg` and Pillow `.png` formats:
1. `ml/benchmark/charts/ablation_error_rates.svg` (`.png`) — False Non-Compliance & False Missing Declaration rates.
2. `ml/benchmark/charts/ablation_extraction_f1.svg` (`.png`) — Extraction F1, Missing Detection Precision, & Missing Detection Recall.
3. `ml/benchmark/charts/font_mae_and_interval_coverage.svg` (`.png`) — 95% Interval Coverage Rate & Detectability Prediction Accuracy.
4. `ml/benchmark/charts/font_height_mae_mm.svg` (`.png`) — Physical Font Height MAE & RMSE (mm).
5. `ml/benchmark/charts/capture_efficiency_and_review.svg` (`.png`) — Manual Review Rate, Duplicate Sensitivity, & Surface Coverage Accuracy.
6. `ml/benchmark/charts/condition_robustness.svg` (`.png`) — Glare, Blur, & Curvature Robustness scores.
