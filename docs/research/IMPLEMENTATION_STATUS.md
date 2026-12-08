# Implementation Status Matrix

**Verification Snapshot:** All build, schema, unit, integration, and benchmark tests below were executed directly in `c:\LPU\Capstone Project`.

---

## 1. Status Summary by Category

| Category | Status | Verified Evidence |
|---|---|---|
| **Backend Compliance, 15-Step Pipeline & APIs** | **Implemented & Verified** | `npm --prefix backend test`: **123/123 passed** across **37 suites** |
| **OCR Service Vision, Calibration & Intrinsics** | **Implemented & Verified** | `pytest ocr-service/tests -v`: **53/53 passed** (incl. Brown-Conrady chessboard calibration & cylindrical azimuth registration) |
| **Frontend Smart Inspection & Research UI** | **Implemented & Verified** | `npm --prefix frontend run build` (**54 modules**); `node --test frontend/tests/*.test.js`: **13/13 passed** across **2 suites** |
| **Calibrated Detectability Model (`PP-OCRv4`)** | **Implemented & Validated** | `ml/calibrate_detectability.py` ($270$ patches): Held-out ECE **`0.1696`** vs. Naive `0.5535`, Brier **`0.1745`** vs. `0.5518`, ROC-AUC **`0.8264`** (`calibrated-detectability-weights.json`) |
| **100-Product Diverse Benchmark (`RapidOCREngine`)** | **Implemented & Executed** | `ml/benchmark/real_world_benchmark_100.py` ($n = 100$): Extraction F1 `0.9215`, False Missing `0.0000`, SurfCov `1.0000`, DupSens `0.0000`, Intrinsics residual `2.83px -> 0.43px` |
| **8-Config Ablation Suite** | **Implemented & Verified** | `pytest ml/benchmark/test_benchmark_suite.py -v`: **7/7 passed**; `run_benchmarks.py --scope all --seed 42` exported CSV + 12 SVG/PNG charts |
| **Prisma Schema & SQL Migration** | **Implemented & Schema-Validated** | `npx prisma validate` across **19 SQL tables** (`20261204000000_detectability_research_extensions/migration.sql`) |
| **Neural OCR Engines (`RapidOCR` / `PaddleOCR`)** | **Local `RapidOCREngine` Active; `PaddleOCREngine` Containerized** | `RapidOCREngine` (PP-OCRv4 ONNX) runs natively on macOS Python `3.9.6`; `paddleocr` preserved in `paddle_engine.py` for Docker/Linux |
| **Live PostgreSQL Persistence** | **Environment-Conditional** | Implemented via `getPrismaClient()` (`ENABLE_DB_PERSISTENCE=true`); falls back cleanly to LRU + JSON snapshots without DB credentials |
| **Robotic Actuation & External Handheld `IndiaPack-Real`** | **Proposed / Hardware-Dependent** | Motorized actuator out of scope; external physical supermarket corpus (`REAL_WORLD`) stays $n=0$ separately from rendered 100-product suite |

---

## 2. Detailed Feature-by-Feature Matrix

### A. Implemented & Verified in Code
| Component | Key Modules | Verification Coverage |
|---|---|---|
| **Feature 1: Declaration-Specific Calibrated Detectability** | `backend/src/compliance-engine/detectability-map.js`, `calibrated-detectability-weights.json`, `ml/calibrate_detectability.py` | Declaration-specific char targets & optical sensitivities (`DECLARATION_OPTICAL_PROFILES`), PP-OCRv4 calibrated logistic/Platt probability + `0.55` uncalibrated cap (`detectability-negative-evidence.test.js`) |
| **Feature 2: Weak-Region Negative Evidence Verification** | `backend/src/compliance-engine/negative-evidence.js`, `evidence-completeness.js` | Bottom-quartile + worst-cell + `lowQualityCellFraction` penalty (`computeWeakRegionStats`), strict cylindrical azimuth >= 0.85 requirement, 7-state classification (`detectability-negative-evidence.test.js`) |
| **Feature 3 & 8: Dynamic Adaptive Optimizer & Termination** | `backend/src/compliance-engine/adaptive-optimizer.js`, `InspectionSessionHud.jsx` | Optical-bottleneck & history-decay benefit estimator (`computeDynamicActionBenefits`, `computeOpticalHistoryStats`), geometry-gated hints, 5-state lifecycle (`uncertainty-and-fusion.test.js`, `e2e-15step-pipeline.test.js`) |
| **Feature 4: Camera Intrinsics & Local Calibration** | `ocr-service/app/preprocessing/camera_intrinsics.py`, `local_calibrator.py`, `ocr_router.py` | Chessboard $K$/$[k_1,k_2,p_1,p_2,k_3]$ calibration (`POST /api/v1/ocr/calibrate-camera`), `undistort_image_with_intrinsics`, plumb-line bowing fallback, ArUco/Planar/Cylindrical grids (`test_local_calibration.py`) |
| **Feature 5: Seeded Monte Carlo Uncertainty & Rule 7** | `backend/src/compliance-engine/measurement-uncertainty.js`, `rules/rule-7-font-size.js`, `MeasurementUncertaintyCard.jsx` | Deterministic FNV-1a+Mulberry32 ($N=1000$) with positive scale clamp, $z_{ij} > 2.5$ inter-view consistency gate, interval Rule 7 verdicts (`uncertainty-and-fusion.test.js`) |
| **Feature 6: Correlation Fusion & Registered Cylindrical Azimuth** | `ocr-service/app/vision/view_registration.py`, `coverage_estimator.py`, `cross-panel-reconciler.js` | Homography sanity & text contradiction guards, registered 360° angular arc union (`estimate_cylindrical_azimuth_coverage`), Union-Find clustering ($N_{\text{eff}} \le 1.35$) (`test_multi_surface_vision.py`, `test_prominence_and_registration.py`) |
| **Feature 7: Lighting-Invariant Visual Prominence** | `ocr-service/app/preprocessing/prominence_analyzer.py`, `ml/inference.py`, `ProminenceRiskCard.jsx` | $1/4$-scale Gaussian LAB illumination normalization, glare/shadow segmentation, 6 separated `advisoryOnly: true` risk indicators (`test_prominence_and_registration.py`) |
| **Feature 9: 100-Product Benchmark & 8-Config Ablation Suite** | `ml/benchmark/*.py`, `datasets/packaged_products_100/`, `backend/src/services/benchmark.service.js` | $n = 100$ PP-OCRv4 multi-category benchmark, $n = 30$ `SYNTHETIC`, $n = 40$ `SIMULATED`, $n = 0$ `REAL_WORLD` separation, JSON/CSV/SVG+PNG exports (`test_benchmark_suite.py`) |
| **Non-Breaking Auth & Owner Isolation** | `backend/src/middlewares/auth.middleware.js`, `backend/src/routes/api.router.js` | HMAC-SHA256 tokens when `AUTH_SECRET` set; optional dev scoping; `403` isolation across inspections, PDF, `/verify` (when owned), and benchmarks (`api-routes.test.js`, `e2e-15step-pipeline.test.js`) |
| **Irregular Packaging (`PackageShape.OTHER`)** | `schema.prisma`, `api.router.js`, `ImageUploader.jsx`, `clientComplianceEngine.js` | Non-negative dimension validation, envelope/explicit PDP area or `null` $\rightarrow$ safe Rule 7 `NEEDS_REVIEW` (`api-routes.test.js`, `research-ui.test.js`) |

### B. Environment-Conditional Components
1. **`RapidOCREngine` (`rapid_engine.py`) & `PaddleOCREngine` (`paddle_engine.py`):** Local macOS Python `3.9.6` runs genuine neural PP-OCRv4 ONNX inference via `RapidOCREngine`, while `PaddleOCREngine` is preserved for Linux/Docker deployments (`paddlepaddle==2.6.2`, `paddleocr==2.7.3`).
2. **PostgreSQL Live Database Persistence (`backend/src/config/db.js`, `inspection-repository.service.js`):** Schema (`19` tables) and idempotent SQL migration are complete and schema-validated (`npx prisma validate`). Runtime DB writes are gated behind `ENABLE_DB_PERSISTENCE=true` + valid `DATABASE_URL` credentials; otherwise the backend persists cleanly via LRU (`100`) + JSON snapshots under `STORAGE_DIR`.

### C. Remaining Out-of-Scope / Future Work
1. **Automated Hardware Actuation:** Closed-loop robotic arm, turntable, or motorized camera gimbal execution is not present; `adaptive-optimizer.js` guides human operators or the benchmark simulator.
2. **Physical Retail Smartphone Corpus (`REAL_WORLD` `IndiaPack-Real`):** While the system has been benchmarked on `100` diverse packaged commodity scenes with real neural PP-OCRv4 OCR and calibrated barrel distortion (`DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK`), external handheld supermarket photographs with caliper measurements remain $n = 0$ in `REAL_WORLD`.
