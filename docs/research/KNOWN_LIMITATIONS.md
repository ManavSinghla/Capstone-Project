# Known Limitations & Operational Guardrails

This document records verified technical, environmental, dataset, and regulatory limitations of the current system alongside the safe fallback guarantees implemented to prevent silent errors or fabricated outputs.

---

## 1. Technical & Experimental Limitations

1. **Distinction Between Rendered 100-Product PP-OCRv4 Benchmark (`n = 100`) and Handheld Retail Corpus (`REAL_WORLD`, `n = 0`):**
   - While `ml/benchmark/real_world_benchmark_100.py` evaluates **100 diverse packaged products** with real neural ONNX OCR (`RapidOCREngine` PP-OCRv4), calibrated barrel distortion, perspective tilt, cylindrical curvature, glare, and blur, no external third-party smartphone retail photography (`IndiaPack-Real`) has yet been annotated in `backend/storage/uploads/_benchmarks/annotations/`. Consequently, `ablation_runner.py` keeps `REAL_WORLD` (`sampleCount: 0`, `NO_REAL_WORLD_ANNOTATIONS_YET`) strictly separated.
2. **`RapidOCREngine` (macOS ONNX) vs. `PaddleOCREngine` (Linux/Docker):**
   - Local macOS Python `3.9.6` executes genuine neural PP-OCRv4 inference via `RapidOCREngine` (`rapidocr-onnxruntime==1.4.4`, used for detectability calibration and the 100-product benchmark). The synthetic ablation runner (`SYNTHETIC`) still retains `SYNTHETIC_OPTICAL_MODEL` when `paddleocr` is absent, while `PaddleOCREngine` (`paddleocr==2.7.3`) remains intact for Linux/Docker deployments.
3. **Camera Intrinsic Calibration Scope:**
   - `camera_intrinsics.py` calibrates pinhole matrix $K$ and Brown-Conrady distortion `[k1, k2, p1, p2, k3]` from $\ge 3$ chessboard views (`CALIB_FIX_K3` guarded when $< 10$ views) and runs plumb-line boundary sag residual checks when uncalibrated. Single-frame uncalibrated wide-angle fisheye photos without supplied chessboard intrinsics rely on `plumbline_distortion_residual_px` flagging and geometric uncertainty expansion rather than parametric self-rectification.
4. **Wide-View Resolution Floor & Defocus Substring Drop Trade-Off:**
   - Because `negative-evidence.js` enforces `SUBMINIMUM_CHAR_FLOOR_MM = 0.80 mm` ($12.0 / s_c$), full-package captures at $4.5\text{ px/mm}$ trigger `belowThresholdRisk` (`2.67 mm > 0.80 mm`), conservatively withholding `MISSING_CONFIRMED` (`0.0000` false missing rate) until close-up zoom. Conversely, under heavy defocus blur (`sigma = 2.3`), neural OCR can truncate `incl. of all taxes` or `Net Qty` substrings (`falseNonComplianceRate = 0.10` across $n = 100$).
5. **Conservative `UNCALIBRATED` Fallback on Irregular (`OTHER`) Packaging Without Fiducials:**
   - Without an ArUco fiducial marker, `PackageShape.OTHER` cannot be reliably calibrated in 2D monocular images (`local_calibrator.py` returns `UNCALIBRATED`), and `calculatePdpArea('OTHER')` returns `null` unless explicit `pdpAreaSqCm` or bounding envelope `height_cm`/`width_cm` are provided. Rule 7 safely routes these cases to `NEEDS_REVIEW`.
6. **Heuristic Visual Prominence & Advisory-Only Dark-Pattern Boundaries:**
   - The 10-feature ReLU MLP (`dark_pattern_mlp.json`) was trained on synthetic layout features (`2,100` samples), and `prominence_analyzer.py` relies on heuristic glare/shadow/contrast thresholds (`L>240, S<35`, `L<38`). Visual prominence outputs are strictly `advisoryOnly: true` (`intentionalDeceptionClassified: false`) and never autonomously adjudicate deceptive intent.
7. **In-Memory + File Persistence Default & Single-Node Scope:**
   - With `ENABLE_DB_PERSISTENCE=false` (default when PostgreSQL credentials are absent), inspection records reside in an LRU-capped in-memory map (`MAX_STORED_INSPECTIONS = 100`) backed by `STORAGE_DIR/{id}/session.json`. Live PostgreSQL persistence requires configuring `DATABASE_URL` and running `prisma migrate deploy`.
8. **Hardware Actuation & Pose Guidance Constraints:**
   - No robotic arm, motorized turntable, or active pan-tilt gimbal is connected; adaptive capture optimization guides a human operator (or simulated benchmark harness) via UI instructions. Numerical pose hints (`tilt_deg`, `distance_delta_cm`) are heuristic targets emitted only when `localCalibration.isValid` holds; otherwise only `QUALITATIVE` guidance is shown.
9. **Prior-Art Claim Text Verification Scope:**
   - Public patent comparisons in `PRIOR_ART_COMPARISON.md` rely on publicly indexed bibliographic records and abstracts/summaries (`PATENT_NOTES.md`). Full verbatim claim texts for all 8 cited patents were not directly indexed and require manual examination on WIPO PATENTSCOPE, USPTO, or EPO before legal reliance.
10. **Manual Review Rate Trade-Off:**
    - Routing uncaptured, unreadable, below-threshold, conflicting, provisional (`RULE_6_11_USP`), and threshold-overlapping cases safely to `NEEDS_REVIEW` eliminates false missing declarations (`0.00%` across `SYNTHETIC`, `SIMULATED`, and `DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK`) at the cost of higher `manualReviewRate` (**90.00%** on `n=100`, **86.67%** on `SYNTHETIC`, **62.50%** on `SIMULATED` under `full_system`, where `RULE_6_11_USP` is provisional and wide-view captures conservatively await close-up resolution verification).

---

## 2. Safe Fallback Guarantees

| Failure / Uncertainty Condition | Implemented Safe Fallback | Code Location |
|---|---|---|
| `PaddleOCREngine` fails at runtime (`OCR_ENGINE=paddle`, `ALLOW_MOCK_FALLBACK=false`) | Returns HTTP `503` (OCR service) / HTTP `502` (`OCR_FAILED`), **never** falls back to `MockOCREngine` or `PRESETS`, and does **not** burn `captureBudget` | `ocr_router.py`, `api.router.js` |
| Missing ArUco marker & unmatched contour (or `PackageShape.OTHER`) | Returns `UNCALIBRATED`, `is_valid=false`, `global_px_per_mm=null`; Rule 7 returns `NEEDS_REVIEW` with zero fabricated mm | `local_calibrator.py`, `measurement-uncertainty.js`, `rule-7-font-size.js` |
| Incomplete surface coverage ($C_{\text{app}} < 0.85$) or cylindrical $< 3$ views | Assigns `NOT_CAPTURED` $\rightarrow$ `NEEDS_REVIEW`; requests `CAPTURE_PANEL` | `negative-evidence.js`, `adaptive-optimizer.js` |
| Glare/blur/sub-minimum print ($D_{\text{val}} < 0.70$ or `belowThresholdRisk`) | Assigns `UNREADABLE` $\rightarrow$ `NEEDS_REVIEW`; prevents false `MISSING_CONFIRMED` | `negative-evidence.js` |
| Conflicting values across panels (`mrp`, `net_quantity`, `dates`, `mfg`, `care`, `origin`) | Retains all distinct values in `CrossPanelConflict`; assigns `CONFLICTING_EVIDENCE` $\rightarrow$ `NEEDS_REVIEW` | `cross-panel-reconciler.js`, `index.js` |
| Font-height 95% CI overlaps Rule 7 threshold or $z_{ij} > 2.5$ across views | Flags `INCONSISTENT_CALIBRATION` / threshold overlap $\rightarrow$ `NEEDS_REVIEW` | `measurement-uncertainty.js`, `rule-7-font-size.js` |
| Provisional rule (`RULE_6_11_USP`, `isProvisional=true`) | Always evaluates to `NEEDS_REVIEW`, never `NON_COMPLIANT` | `index.js`, `rule-6-11-usp.js` |
| PostgreSQL unconfigured or offline | `getPrismaClient()` returns `null`; repository operates on LRU + local JSON files; benchmark/annotation storage isolated under `BENCHMARK_DIR` | `db.js`, `inspection-repository.service.js` |
| Pillow (`PIL`) absent during chart export | Generates pure-stdlib `.svg` charts cleanly without crashing | `chart_exporter.py` |

---

## 3. R5 Operational & Non-Disclosure Constraints

In strict compliance with Requirement R5:
1. **No Public Repository Push:** Do not push code, benchmark artifacts, or `docs/research/` files to any public Git remote without explicit user authorization.
2. **No Public Deployment:** Do not publicly deploy the new research features or endpoints without explicit user permission.
3. **No External Disclosure:** Treat `docs/research/*.md`, prior-art notes, and unpublished algorithmic formulations as confidential internal technical documentation; do not transmit or publish externally without explicit user consent.
