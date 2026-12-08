# Experimental Methodology

This document defines the dataset partitions, evaluation protocol, ablation configurations, metric formulas, deterministic seeds, and exact reproduction commands implemented in `ml/benchmark/`.

---

## 1. Strict Separation of Evaluation Scopes

To prevent conflating synthetic rendering, text/layout simulation, and real-world photography, `ml/benchmark/ablation_runner.py` enforces three disjoint scopes:

### 1.1 `SYNTHETIC` ($n = 30$ Multi-View OpenCV Packaging Scenarios)
Generated deterministically by `ml/benchmark/synthetic_generator.py::generate_synthetic_scenarios(seed=42)` on $1240 \times 1240$ RGB canvases with exact known physical `height_mm`, `px_per_mm`, `package_shape`, and ground-truth missing/conflicting fields across 12 condition families:
1. `clean_aruco` (3 cases): Rectangular packs with `DICT_4X4_50` ArUco markers at $7.2\text{ px/mm}$.
2. `planar_tilted` (3 cases): Perspective tilt $\theta \in \{16^\circ, 22^\circ, 28^\circ\}$ without ArUco (`curvature` tag).
3. `glare_affected` (3 cases): Specular glare hotspot over `mrp`/`net_quantity` on initial PDP, with clean off-angle `RECAPTURE_REGION` and `CLOSEUP_CALIBRATION` follow-ups (`glare` tag).
4. `blur_affected` (3 cases): Defocus blur ($\sigma \in \{3.5, 3.9, 4.3\}$) on initial BACK view, with sharp `RECAPTURE_REGION` follow-ups (`blur` tag).
5. `cylindrical_curved` (3 cases): Forward cylindrical cosine warp + Lambertian shading; 2 cases start with 2 views (`PDP`, `SIDE_RIGHT`) and 1 starts with 1 view (`PDP`), with `BACK` adaptive follow-up (`curvature` tag).
6. `duplicate_burst` (3 cases): 3 near-identical jittered PDP views ($\pm 2\text{ px}$, brightness $\pm 3$) with missing `BACK` panel (`duplicate` tag).
7. `subminimum_tiny_print` (2 cases): $1.2\text{ mm}$ MRP text rendered at $6.5\text{ px/mm}$ ($7.8\text{ px} < 9.5\text{ px}$ floor), with `CLOSEUP_CALIBRATION` follow-up at $16.5\text{ px/mm}$ (`tiny_print` tag).
8. `confirmed_missing` (2 cases): Compact $5\text{ cm} \times 4\text{ cm}$ packs at $16.5\text{ px/mm}$ genuinely omitting `mrp` or `customer_care` (`missing_declaration` tag).
9. `incomplete_coverage` (2 cases): Initial `PDP`-only capture with `BACK` follow-up (`incomplete_coverage` tag).
10. `uncalibrated_other` (2 cases): Asymmetric irregular polygon (`PackageShape.OTHER`), 1 without ArUco (`gt_font_min_mm = None`) and 1 with ArUco (`irregular_other` tag).
11. `conflicting_panels` (2 cases): `MRP Rs. 50.00` on `PDP` vs. `MRP Rs. 65.00` on `BACK` (`conflict` tag).
12. `threshold_boundary` (2 cases): $106.25\text{ cm}^2$ PDP (Rule 7 min $2.5\text{ mm}$) with font heights $2.42\text{ mm}$ and $2.55\text{ mm}$ (`threshold_boundary` tag).

**OCR Engine Mode (`environmentMeta.ocrEngineMode`):** `ablation_runner.py` checks `PaddleOCREngine` availability (`detect_ocr_engine_mode()`). In the local Windows Python `3.14.7` environment where `paddleocr` / `paddlepaddle` are not installed, it executes `SYNTHETIC_OPTICAL_MODEL` (`extract_blocks_optical_model`), which conditions block recovery and OCR confidence on actual rendered glyph height (`< 9.5 px` fails), unrectified cylindrical angle (`|\phi| > 52^\circ` fails), and real `ocr-service` ROI telemetry (`blur_score < 58.0`, `glare_ratio > 0.28`, `contrast_score < 0.12` fail), plus a deterministic SHA-256 micro-perturbation ($\pm 0.015$). All preprocessing, quality checks, ArUco/planar/cylindrical calibration, surface mapping, ORB+RANSAC registration, and Node.js compliance execution run on real code.

### 1.2 `SIMULATED` ($n = 40$ Multi-View Cases + Entity-Disjoint ML Test Splits)
Built by `ablation_runner.py::_build_simulated_cases(seed=42)` exclusively from the held-out entity-disjoint test splits in `datasets/processed/`:
- `indian_lmpc_declarations_test.jsonl`: $707$ held-out samples (from $4{,}704$ total across train $3{,}290$, val $707$, test $707$; sourced from OpenFoodFacts and Flipkart entity records).
- `dark_pattern_layout_test.jsonl`: $317$ held-out samples (from $2{,}100$ total across train $1{,}469$, val $314$, test $317$).

The 40 multi-view cases cycle deterministically across 8 modes (5 cases each): `clean_complete`, `incomplete_pdp`, `glare_degraded`, `blur_degraded`, `duplicate_burst`, `confirmed_missing` ($18.0\text{ px/mm}$), `conflict`, and `threshold_boundary` ($2.42\text{ mm}$). Each block is classified live by `ocr-service/app/ml/inference.py` and evaluated by the Node.js engine via `benchmark-eval-cli.js`.

### 1.3 `REAL_WORLD` ($n = 0$, `NO_REAL_WORLD_ANNOTATIONS_YET`)
Reads `GroundTruthAnnotation` JSON files from `backend/storage/uploads/_benchmarks/annotations/`. Because zero external physical supermarket photographs have been annotated yet, `ablation_runner.py` explicitly returns `sampleCount: 0`, `status: "NO_REAL_WORLD_ANNOTATIONS_YET"`, and `null` for every metric—zero external retail scores are fabricated.

### 1.4 `DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK` ($n = 100$, Real Neural PP-OCRv4)
Implemented in `ml/benchmark/real_world_benchmark_100.py` (`datasets/packaged_products_100/manifest.json` + sample images), evaluating **100 unique packaged commodities** across **12 FMCG/pharma/cosmetic categories** and **10 optical/geometric strata** with genuine neural ONNX OCR (`RapidOCREngine` PP-OCRv4), Brown-Conrady lens undistortion (`cv2.calibrateCamera` 6-pose 3D calibration, `RMS = 0.0563 px`), and all 8 Node compliance ablations:
- `clean_aruco_planar` ($n=14$), `planar_tilted_contour` ($n=12$), `lens_distorted_wide_angle` ($n=10$, radial barrel $k_1=-0.28$), `cylindrical_full_wrap` ($n=10$, 4 registered faces), `cylindrical_partial_incomplete` ($n=6$), `glare_hotspot_region` ($n=12$), `defocus_motion_blur` ($n=10$), `shadow_and_low_contrast` ($n=8$), `confirmed_missing_mandatory` ($n=10$), `conflict_and_duplicate` ($n=8$).
- **Provenance Disclosure:** Scenes are deterministically rendered OpenCV packaging cards evaluated by real neural PP-OCRv4 OCR and real geometric calibration, kept strictly separate from uncollected handheld retail photography (`REAL_WORLD`).

### 1.5 Empirically Calibrated Detectability Protocol (`ml/calibrate_detectability.py`)
Generates **270 entity-disjoint declaration patches** ($15$ product templates $\times 9$ declarations $\times 2$, split $162$ train / $54$ val / $54$ test) across clean, mild, blur, glare, contrast, resolution, and mixed degradations, recording real PP-OCRv4 recognition outcomes against `compute_region_telemetry`. Fits projected monotonic L2 logistic regression + 1D Platt scaling on validation logits, exporting weights to `backend/src/compliance-engine/calibrated-detectability-weights.json`.

---

## 2. Ablation Configurations (8 Configurations)

Every scope runs all 8 configurations through `backend/src/services/benchmark-eval-cli.js`:

| Config Identifier | `Detectability` | `NegEvidence` | `AdaptiveCap` | `LocalCal` | `Uncertainty` | `CorrFusion` |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| `baseline` | OFF | OFF | OFF | OFF | OFF | OFF |
| `ablation_no_detectability` | **OFF** | ON | ON | ON | ON | ON |
| `ablation_no_negative_evidence` | ON | **OFF** | ON | ON | ON | ON |
| `ablation_no_adaptive_capture` | ON | ON | **OFF** | ON | ON | ON |
| `ablation_no_local_calibration` | ON | ON | ON | **OFF** | ON | ON |
| `ablation_no_uncertainty` | ON | ON | ON | ON | **OFF** | ON |
| `ablation_no_correlation_fusion` | ON | ON | ON | ON | ON | **OFF** |
| `full_system` | ON | ON | ON | ON | ON | ON |

---

## 3. Metric Definitions (16+ Metrics in `_compute_suite_metrics`)

1. **`extractionPrecision`, `extractionRecall`, `extractionF1`:** Micro-averaged over statutory declaration field sets (`pred_present` vs. `gt_present`) across all $n$ cases.
2. **`falseNonComplianceRate`:** Fraction of cases emitting at least one `NON_COMPLIANT` evaluation whose `ruleCode` is not in `gt_non_compliant_rules`.
3. **`falseMissingDeclarationRate`:** Fraction of cases where at least one `gt_present` or `gt_unreadable_initial` field is classified `MISSING_CONFIRMED`.
4. **`missingDetectionPrecision`, `missingDetectionRecall`:** Precision and recall of `state === "MISSING_CONFIRMED"` against `gt_missing`.
5. **`fontHeightMaeMm`, `fontHeightRmseMm`:** Mean Absolute Error and Root Mean Squared Error between `min_statutory` `estimatedMm` and `gt_font_min_mm` across calibrated cases.
6. **`intervalCoverageRate` (`measurementIntervalCoverage`):** Fraction of valid calibrated `min_statutory` intervals satisfying $\text{lowerBoundMm} \le \text{gt\_font\_min\_mm} \le \text{upperBoundMm}$.
7. **`surfaceCoverageAccuracy`:** Mean over cases of $0.5 \cdot \text{Jaccard}(\text{coveredPanels}, \text{gtCoveredPanels}) + 0.5 \cdot \mathbb{I}[\text{predAllCovered} = \text{gtAllCovered}]$.
8. **`detectabilityPredictionAccuracy`:** Field-level agreement between `(overallDetectability >= 0.70)` and ground-truth readability (`not unreadable and not uncaptured`).
9. **`avgCapturesPerInspection`:** Mean final view count (`captures_used`) including adaptive follow-up rounds (up to 4 rounds on `SYNTHETIC`, 3 on `SIMULATED`).
10. **`avgInspectionTimeMs`:** Mean per-case execution time in milliseconds (Python vision + Node.js compliance CLI).
11. **`manualReviewRate`:** Fraction of cases ending in `overallStatus === "NEEDS_REVIEW"` or `sessionStatus === "MANUAL_REVIEW_REQUIRED"`.
12. **`duplicateSensitivity`:** Mean over `has_duplicates` cases of $\min(1.0,\; \max(\frac{\text{predDistinct} - \text{gtDistinct}}{\text{dupCount}},\; \frac{\max(0, N_{\text{eff}} - 1.35)}{\text{dupCount}}))$ ($0.0$ = immune to duplicate inflation).
13. **`glareRobustness`, `blurRobustness`, `curvatureRobustness`:** For each condition subset, $0.5 \cdot \overline{\text{caseF1}} + 0.5 \cdot (1 - \overline{\text{falseNonCompliance}})$.

---

## 4. Deterministic Seeds & Reproducibility Commands

- **Global Benchmark Seed:** `--seed 42` (controls Python `random.Random(42)`, scenario ordering, simulated sampling, and SHA-256 optical jitter).
- **Monte Carlo Uncertainty Seed:** Deterministic 32-bit FNV-1a hash of `"${inspectionId}:${fieldType}"` feeding Mulberry32 PRNG ($N = 1000$).

### Reproducible Execution Commands
```powershell
# 1. Run full 3-scope, 8-config benchmark & export JSON, CSV, and SVG/PNG charts
cd "c:\LPU\Capstone Project"
py ml/benchmark/run_benchmarks.py --scope all --seed 42

# 2. Verify benchmark suite tests
py -m pytest ml/benchmark/test_benchmark_suite.py -v

# 3. Run backend, OCR service, and frontend test suites
cd "c:\LPU\Capstone Project\backend"; npm test
cd "c:\LPU\Capstone Project\ocr-service"; py -m pytest -v
cd "c:\LPU\Capstone Project\frontend"; npm run build; node --test tests/*.test.js
```
