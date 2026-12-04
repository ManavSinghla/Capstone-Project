# Implementation Status Matrix

**Verification Snapshot:** All build, schema, unit, integration, and benchmark tests below were executed directly in `c:\LPU\Capstone Project`.

---

## 1. Status Summary by Category

| Category | Status | Verified Evidence |
|---|---|---|
| **Backend Compliance, 15-Step Pipeline & APIs** | **Implemented & Verified** | `cd backend && npm test`: **119/119 passed** across **37 suites** |
| **OCR Service Vision, Calibration & Prominence** | **Implemented & Verified** (with `MockOCREngine` / synthetic frames locally) | `cd ocr-service && py -m pytest -v`: **43/43 passed** |
| **Frontend Smart Inspection & Research UI** | **Implemented & Verified** | `cd frontend && npm run build` (**54 modules**, `1.69s`); `node --test tests/*.test.js`: **12/12 passed** across **2 suites** |
| **Benchmarking & 8-Config Ablation Suite** | **Implemented & Verified** | `py -m pytest ml/benchmark/test_benchmark_suite.py -v`: **6/6 passed**; `py ml/benchmark/run_benchmarks.py --scope all --seed 42` exported JSON, CSV, 12 SVG/PNG charts |
| **Prisma Schema & SQL Migration** | **Implemented & Schema-Validated** | `npx prisma validate` passes across all **19 SQL tables** (`20261204000000_detectability_research_extensions/migration.sql`) |
| **PaddleOCR Neural Inference (`PaddleOCREngine`)** | **Environment-Conditional** | Implemented in `ocr-service/app/engines/paddle_engine.py` and Docker image; `paddleocr`/`paddlepaddle` absent in local Windows Python 3.14.7 |
| **Live PostgreSQL Persistence** | **Environment-Conditional** | Implemented via `getPrismaClient()` (`ENABLE_DB_PERSISTENCE=true`); disabled by default (`false`) without `.env` credentials, falling back to LRU + JSON files |
| **Camera Intrinsics, Robotic Actuation, `IndiaPack-Real`** | **Proposed / Hardware-Dependent** | Not implemented or collected yet (monocular homography/cylindrical model + human/simulated capture loop + `REAL_WORLD` $n=0$) |

---

## 2. Detailed Feature-by-Feature Matrix

### A. Implemented & Verified in Code
| Component | Key Modules | Verification Coverage |
|---|---|---|
| **Feature 1: Declaration-Specific Detectability Heatmap** | `backend/src/compliance-engine/detectability-map.js`, `frontend/src/components/DetectabilityHeatmapCard.jsx` | $4\times 4$ normalized $(u,v)$ grid, separated `coverageScore` vs `overallDetectability`, `GREEN`/`YELLOW`/`RED`/`GREY` buckets, correlation-group merge (`detectability-negative-evidence.test.js`, `research-ui.test.js`) |
| **Feature 2: 7-State Negative Evidence Engine** | `backend/src/compliance-engine/negative-evidence.js`, `backend/src/compliance-engine/index.js` | `PRESENT_VERIFIED`, `PRESENT_UNCERTAIN`, `CONFLICTING_EVIDENCE`, `UNREADABLE`, `NOT_CAPTURED`, `MISSING_CONFIRMED`, `NOT_APPLICABLE`; `belowThresholdRisk` ($0.80\text{ mm}$ floor + `fine_text_edge_density >= 0.035`); legacy/preset backward compatibility guard (`compliance-engine.test.js`, `detectability-negative-evidence.test.js`) |
| **Feature 3 & 8: Adaptive Optimizer & Stateful Termination** | `backend/src/compliance-engine/adaptive-optimizer.js`, `frontend/src/components/InspectionSessionHud.jsx` | 4 action types (`CAPTURE_PANEL`, `RECAPTURE_REGION`, `CLOSEUP_CALIBRATION`, `RECAPTURE_CONFLICT`), benefit-to-effort $U(a)$, geometry-gated pose hints, 5-state `SessionLifecycleStatus`, budget accounting without burning `400`/`422`/`502` (`e2e-15step-pipeline.test.js`) |
| **Feature 4: Local Geometric Calibration & Rectification** | `ocr-service/app/preprocessing/local_calibrator.py`, `font_calibrator.py`, `ocr_router.py` | ArUco homography + Jacobian $4\times 4$ grid, `PLANAR_HOMOGRAPHY` (`approxPolyDP`), `CYLINDRICAL_RECTIFICATION` ($|\phi|\le 58^\circ$ validity mask), explicit `UNCALIBRATED` fallback for `OTHER` (`test_local_calibration.py`) |
| **Feature 5: Seeded Monte Carlo Uncertainty & Rule 7** | `backend/src/compliance-engine/measurement-uncertainty.js`, `rules/rule-7-font-size.js`, `MeasurementUncertaintyCard.jsx` | Deterministic FNV-1a+Mulberry32 ($N=1000$) with positive scale clamp, $z_{ij} > 2.5$ inter-view consistency gate, interval Rule 7 verdicts (`uncertainty-and-fusion.test.js`) |
| **Feature 6: Correlation-Aware Evidence Fusion** | `ocr-service/app/vision/view_registration.py`, `backend/src/compliance-engine/cross-panel-reconciler.js` | ORB+RANSAC homography, 64-bit dHash, bbox IoU, Union-Find clustering ($N_{\text{eff}} \le 1.35$), `CrossPanelConflict` retention, `isUncalibratedConfidence: true` (`test_prominence_and_registration.py`, `uncertainty-and-fusion.test.js`) |
| **Feature 7: Lighting-Invariant Visual Prominence** | `ocr-service/app/preprocessing/prominence_analyzer.py`, `ml/inference.py`, `frontend/src/components/ProminenceRiskCard.jsx` | $1/4$-scale Gaussian LAB illumination normalization, glare/shadow segmentation, multi-view lighting comparison, 6 separated `advisoryOnly: true` risk indicators (`test_prominence_and_registration.py`) |
| **Feature 9: Benchmarking & Ground-Truth Annotation** | `ml/benchmark/*.py`, `backend/src/services/benchmark.service.js`, `benchmark-eval-cli.js`, `ResearchBenchmarkModal.jsx`, `GroundTruthAnnotatorModal.jsx` | 8-config ablation runner across `SYNTHETIC` ($n=30$), `SIMULATED` ($n=40$), `REAL_WORLD` ($n=0$), JSON/CSV/SVG+PNG exports (`test_benchmark_suite.py`, `api-routes.test.js`) |
| **Non-Breaking Auth & Owner Isolation** | `backend/src/middlewares/auth.middleware.js`, `backend/src/routes/api.router.js` | HMAC-SHA256 tokens when `AUTH_SECRET` set; optional dev scoping; `403` isolation across inspections, PDF, `/verify` (when owned), and benchmarks (`api-routes.test.js`, `e2e-15step-pipeline.test.js`) |
| **Irregular Packaging (`PackageShape.OTHER`)** | `schema.prisma`, `api.router.js`, `ImageUploader.jsx`, `clientComplianceEngine.js` | Non-negative dimension validation, envelope/explicit PDP area or `null` $\rightarrow$ safe Rule 7 `NEEDS_REVIEW` (`api-routes.test.js`, `research-ui.test.js`) |

### B. Environment-Conditional Components
1. **`PaddleOCREngine` (`ocr-service/app/engines/paddle_engine.py`):** Full runtime extraction path is implemented and preserved for Linux/Docker deployments (`paddlepaddle==2.6.2`, `paddleocr==2.7.3`). On local Windows Python `3.14.7`, `paddleocr` is absent, so OCR tests inject `MockOCREngine` and synthetic benchmarks run `SYNTHETIC_OPTICAL_MODEL`.
2. **PostgreSQL Live Database Persistence (`backend/src/config/db.js`, `inspection-repository.service.js`):** Schema (`19` tables) and idempotent SQL migration are complete and schema-validated (`npx prisma validate`). Runtime DB writes are gated behind `ENABLE_DB_PERSISTENCE=true` + valid `DATABASE_URL` credentials; otherwise the backend persists cleanly via LRU (`100`) + JSON snapshots under `STORAGE_DIR`.

### C. Proposed / Hardware-Dependent (Not Implemented)
1. **Camera Intrinsic & Lens Distortion Calibration:** Full pinhole camera matrix $K$ and radial distortion $(k_1, k_2)$ estimation from checkerboard targets are not implemented; planar homography and cylindrical arc unwarping operate directly on image coordinates.
2. **Automated Hardware Actuation:** Closed-loop robotic arm, turntable, or motorized camera gimbal execution is not present; `adaptive-optimizer.js` guides human operators or the benchmark simulator.
3. **Real-World `IndiaPack-Real` Annotated Corpus:** Zero annotated real-world packaging photographs exist in `_benchmarks/annotations/` (`REAL_WORLD` $n=0$); collection and physical caliper ground-truthing remain future work via `GroundTruthAnnotatorModal.jsx`.
