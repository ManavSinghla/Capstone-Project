# System Architecture

This document describes the four-tier architecture extending the Legal Metrology (Packaged Commodities) Compliance Checker across the React/Vite frontend, Node.js/Express backend, FastAPI/OpenCV OCR service, and PostgreSQL/Prisma persistence layer.

---

## 1. High-Level Component Architecture

```mermaid
flowchart TB
  subgraph FE["Frontend (React 18 + Vite + TailwindCSS)"]
    UI_Cap["ImageUploader & PoseCameraModal"]
    UI_HUD["InspectionSessionHud & MultiPanelCoverageCard"]
    UI_Heat["DetectabilityHeatmapCard (4x4 GREEN/YELLOW/RED/GREY)"]
    UI_Unc["MeasurementUncertaintyCard & ProminenceRiskCard"]
    UI_Bench["ResearchBenchmarkModal & GroundTruthAnnotatorModal"]
    UI_HITL["HITLDeclarationEditor & ComplianceScorecard"]
  end

  subgraph BE["Backend (Node.js ESM + Express 4.19 + Zod)"]
    Auth["auth.middleware.js (HMAC-SHA256 / Dev Scoping)"]
    Router["api.router.js (/api/v1)"]
    Repo["inspection-repository.service.js (LRU 100 + JSON + Lazy Prisma)"]
    OcrClient["ocr-client.service.js"]
    BenchSvc["benchmark.service.js & benchmark-eval-cli.js"]
    PDF["pdf-report.service.js (PDFKit)"]

    subgraph CE["Pure-JS Compliance Engine (Zero DB/Network Imports)"]
      Fuse["cross-panel-reconciler.js"]
      Det["detectability-map.js"]
      Unc["measurement-uncertainty.js"]
      Neg["negative-evidence.js"]
      Rules["index.js + 10 LM(PC) Rules (incl. rule-7-font-size.js)"]
      Opt["adaptive-optimizer.js"]
      Comp["evidence-completeness.js + normalizer.js"]
    end
  end

  subgraph OCR["OCR & Vision Service (Python FastAPI + OpenCV + NumPy)"]
    OcrApi["ocr_router.py (/process-image, /reconcile-views, /calibrate-and-rectify)"]
    Qual["quality_checker.py (Laplacian, LAB/HSV masks, dHash, 4x4 telemetry)"]
    Cal["local_calibrator.py & font_calibrator.py (ArUco, Homography, Cylindrical)"]
    Prom["prominence_analyzer.py (1/4-scale L_illum, 6 risk indicators)"]
    Vis["package_surface_mapper.py, view_registration.py, coverage_estimator.py"]
    ML["ml/inference.py (NumPy TF-IDF+LogReg & ReLU MLP)"]
    Eng["PaddleOCREngine / MockOCREngine"]
  end

  subgraph DB["Persistence"]
    PG["PostgreSQL 18 (19 Tables via Prisma 5.22)"]
    FS["Local Storage (STORAGE_DIR/{id}/session.json & _benchmarks/)"]
  end

  FE <-->|"REST JSON / Multipart + Optional Bearer/x-owner-token"| Auth --> Router
  Router --> Repo
  Repo --> FS
  Repo -.->|"Opt-in ENABLE_DB_PERSISTENCE=true"| PG
  Router <--> OcrClient <-->|"HTTP Multipart / JSON"| OcrApi
  OcrApi --> Qual & Cal & Prom & Vis & ML & Eng
  Router --> CE
  Router --> PDF
  Router --> BenchSvc -->|"Subprocess: run_benchmarks.py -> benchmark-eval-cli.js"| CE
```

---

## 2. Stateful 15-Step Incremental Sequence Diagram

```mermaid
sequenceDiagram
  autonumber
  participant Inspector as Inspector (React UI)
  participant Express as Express Router (api.router.js)
  participant OCR as FastAPI OCR Service (ocr_router.py)
  participant Engine as Pure-JS Engine (CE)
  participant Store as Repository (LRU + Disk/DB)

  Inspector->>Express: POST /api/v1/inspections/:id/captures (new view + panelType + budget)
  Express->>Express: Step 1: Validate auth (assertRecordAccess), MIME/magic bytes, SHA-256, dims
  Note over Express: Cached rawOcrParsed preserved for prior views; OCR_FAILED never burns budget
  Express->>OCR: POST /api/v1/ocr/process-image (new image)
  OCR->>OCR: Step 2: Quality (blur, glare, shadow, dHash, 4x4 region_telemetry)
  OCR->>OCR: Step 3 & 5: Local geometric calibration & surface rectification
  OCR->>OCR: Step 6: Color CLAHE + OCR extract + ML semantic classify + glyph height (mm)
  OCR->>OCR: Step 10 (per-view): LAB 1/4-scale illumination normalization & prominence
  OCR-->>Express: OcrResponse (blocks, local_calibration, region_telemetry, dHash, prominence)
  Express->>Engine: Step 4 & 8 (initial): reconcileMultiPanelObservations(cumulativeViews)
  Express->>OCR: POST /api/v1/ocr/reconcile-views (cumulativeViews)
  OCR->>OCR: ORB+RANSAC homographies, dHash clusters, multi-view lighting comparison
  OCR-->>Express: registration_transforms, correlation_groups, coverage, multi_view_prominence
  Express->>Engine: Step 8 (final): Re-cluster observations with N_eff <= 1.35 & retain conflicts
  Express->>Engine: Step 7: computeAllDetectabilityMaps (4x4 per-declaration, merged by group)
  Express->>Engine: Step 9: computeMeasurementIntervals (Seeded MC N=1000, z-consistency)
  Express->>Engine: Step 10: buildProminenceAnalysis (6 advisory risk indicators)
  Express->>Engine: Step 11: evaluateNegativeEvidence (7-state + belowThresholdRisk)
  Express->>Engine: Step 12: runComplianceCheck (10 rules + interval Rule 7 + conflict/provisional gates)
  Express->>Engine: Step 13 & 14: evaluateAdaptiveCaptureAndTermination (utility & 5-state machine)
  Express->>Store: Step 15: Persist updated session + Merkle hash
  Express-->>Inspector: Updated state (sessionStatus, heatmap, intervals, negativeEvidence, guidance)
```

---

## 3. PostgreSQL Schema & Non-Destructive Migration (19 Tables)

The initial migration (`backend/prisma/migrations/20261104000000_init/migration.sql`) created 5 base tables. The idempotent additive migration (`backend/prisma/migrations/20261204000000_detectability_research_extensions/migration.sql`) extends `inspections` and `uploaded_images` (making `image_width_px` and `image_height_px` nullable pre-OCR) and creates all remaining 14 tables with `CREATE TABLE IF NOT EXISTS` and guarded `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$;` enum creation, converging cleanly to **19 SQL tables**:

| # | Prisma Model | SQL Table (`@@map`) | Role in 15-Step Architecture |
|---|---|---|---|
| 1 | `Inspection` | `inspections` | Session root; `owner_id`, `session_status`, `capture_budget`, `captures_used`, `pipeline_step`, summaries |
| 2 | `UploadedImage` | `uploaded_images` | View asset metadata, SHA-256, nullable pre-OCR dims, `perceptual_hash`, `glare/shadow_percentage` |
| 3 | `ExtractedDeclaration` | `extracted_declarations` | Normalized statutory declarations + HITL `is_user_overridden` / `override_reason` |
| 4 | `RuleVersion` | `rule_versions` | Versioned LM(PC) rules (`is_provisional` gate for `RULE_6_11_USP`) |
| 5 | `RuleEvaluation` | `rule_evaluations` | Per-rule verdict (`COMPLIANT`, `NON_COMPLIANT`, `NEEDS_REVIEW`, `NOT_APPLICABLE`) + metadata |
| 6 | `PackageSurface` | `package_surfaces` | Panel surface geometry (`curvature_score`, `perspective_skew_deg`, `reg_confidence`) |
| 7 | `DeclarationObservation` | `declaration_observations` | View-level observation provenance (`raw_bbox_px`, `rectified_bbox_px`, `processing_history`) |
| 8 | `CrossPanelConflict` | `cross_panel_conflicts` | Retained contradictory declarations across panels (`distinct_values`, `resolved`) |
| 9 | `CaptureGuidanceEvent` | `capture_guidance_events` | Legacy-compatible capture guidance audit log |
| 10 | `SurfaceRegion` | `surface_regions` | Persisted $4 \times 4$ normalized $(u,v)$ region telemetry & `effective_px_per_mm` |
| 11 | `ImageRegistrationTransform` | `image_registration_transforms` | Pairwise ORB/RANSAC homography, `phash_distance`, `overlap_ratio`, `viewpoint_similarity` |
| 12 | `LocalCalibrationRecord` | `local_calibration_records` | `CalibrationMethod`, `homography_matrix`, `cylindrical_params`, `local_px_per_mm_grid` |
| 13 | `DetectabilityMap` | `detectability_maps` | Per-declaration $4 \times 4$ `region_cells`, separated `coverage_score` & `overall_detectability`, `status_bucket` |
| 14 | `MeasurementInterval` | `measurement_intervals` | 95% MC `[lower_bound_mm, upper_bound_mm]`, `inter_view_consistency_score`, `verdict` |
| 15 | `EvidenceCorrelationGroup` | `evidence_correlation_groups` | Duplicate-clustered group with `effective_independent_count`, `fused_confidence`, provenance |
| 16 | `CaptureRecommendation` | `capture_recommendations` | Scored candidate actions, `utility_score`, `geometry_guidance_type`, `numerical_pose_hint` |
| 17 | `ComplianceDecisionEvidence` | `compliance_decision_evidence` | Audit linkage of `negative_evidence_state`, `below_threshold_risk`, and `provenance_chain` |
| 18 | `BenchmarkExperiment` | `benchmark_experiments` | Scope-separated (`SYNTHETIC`/`SIMULATED`/`REAL_WORLD`) ablation metrics & `environment_meta` |
| 19 | `GroundTruthAnnotation` | `ground_truth_annotations` | Real-world annotated package ground truth (`image_hash_sha256`, `measured_font_heights_mm`) |

Runtime persistence in `inspection-repository.service.js` wraps an in-memory LRU `Map` (`MAX_STORED_INSPECTIONS = 100`), per-inspection JSON files under `STORAGE_DIR/{id}/session.json`, and opt-in Prisma/PostgreSQL persistence via `getPrismaClient()` (`ENABLE_DB_PERSISTENCE=true`). Benchmark experiments and ground-truth annotations are isolated under `BENCHMARK_DIR` (`STORAGE_DIR/_benchmarks/`) so inspection LRU eviction never deletes research data.

---

## 4. API Endpoint Inventory

### 4.1 Express Backend (`/api/v1`, `/api`, and root fallback)
- **Preserved Core Endpoints:** `GET /health`, `GET /status`, `GET /rules`, `GET /presets`, `GET/POST /presets/:id/evaluate`, `POST /inspections`, `POST /inspections/:id/images`, `GET/POST /inspections/:id/process`, `POST /inspections/process`, `GET /inspections/:id`, `PATCH /inspections/:id/declarations/:fieldName` (atomically re-runs Steps 11–14), `GET /inspections/:id/report.pdf`, `POST /report/generate`, `POST /compliance/re-evaluate` (forwards spatial/interval context), `GET /inspections/:id/verify`, `POST /penalties/calculate`, `GET /ml/metrics`, `GET /ocr/warmup`.
- **Extended Session & Telemetry Endpoints:**
  - `POST /inspections/:id/captures` — Incremental multi-view capture (Steps 1–15); returns `409` if `INSPECTION_COMPLETED` unless `reopen=true`.
  - `POST /inspections/:id/complete` — Explicit session termination (`INSPECTION_COMPLETED` or `MANUAL_REVIEW_REQUIRED`).
  - `GET /inspections/:id/detectability`, `GET /inspections/:id/uncertainty`, `GET /inspections/:id/prominence` — Dedicated inspection telemetry projections.
- **Research Benchmarking & Annotation Endpoints:**
  - `GET /benchmarks/experiments`, `POST /benchmarks/run`, `GET /benchmarks/experiments/:expId`, `GET /benchmarks/experiments/:expId/export?format=json|csv|svg`.
  - `GET /benchmarks/annotations`, `POST /benchmarks/annotations`, `DELETE /benchmarks/annotations/:annId`.

### 4.2 FastAPI OCR Service (`/api/v1/ocr`)
- `GET /model-metrics` — Returns `evaluation_report.json`.
- `POST /process-image` — Backward-compatible `OcrResponse` extended with `perceptual_hash`, `region_telemetry`, `local_calibration`, and `illumination_prominence`.
- `POST /reconcile-views` — Backward-compatible registration/coverage/guidance extended with `registration_transforms`, `correlation_groups`, and `multi_view_prominence`.
- `POST /calibrate-and-rectify` — Standalone geometric calibration, rectification, and optional base64 rectified JPEG preview.

---

## 5. Non-Breaking Auth & Owner Data Isolation (`auth.middleware.js`)

1. **Legacy Compatibility:** Existing anonymous clients and public demo presets (`insp-preset-*`, `ownerId: null`) continue to operate without a mandatory login wall.
2. **Hardened Mode (`AUTH_SECRET` configured):** Accepts `Authorization: Bearer <token>` or `x-owner-token` formatted as `<base64url(json_payload)>.<hmac_sha256_hex>`. Verification uses `crypto.timingSafeEqual` and rejects expired (`exp`) or forged tokens with HTTP `401`. Unsigned `x-inspector-id` headers are ignored when `AUTH_SECRET` is set.
3. **Dev/Test Mode (`AUTH_SECRET` unset):** Accepts signed tokens (verified against local dev key) or `x-inspector-id` for multi-user test isolation.
4. **Owner Isolation (`assertRecordAccess`):** Any record with non-null `ownerId` blocks cross-inspector reads, mutations, PDF exports, `/verify`, and benchmark exports with HTTP `403` unless `role === 'ADMIN'` or `inspectorId === record.ownerId`.
