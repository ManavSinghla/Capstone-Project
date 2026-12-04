# Technical Innovation Overview

**System:** Declaration-Specific Detectability and Negative Evidence-Guided Adaptive Optical Inspection System for Packaged Commodities  
**Regulatory Domain:** Indian Legal Metrology (Packaged Commodities) Rules, 2011 (LM(PC) Rules, as amended 2021, 2022)  
**Scope Notice:** Unpublished internal research documentation subject to R5 non-disclosure constraints. All mechanisms documented below map directly to implemented modules in `backend/`, `ocr-service/`, `frontend/`, and `ml/benchmark/`.

---

## 1. Problem Statement: Single-Pass OCR False Non-Compliance & Optical Detectability Gaps

Automated optical compliance checking for consumer packaged goods faces a structural asymmetry between **presence verification** and **absence verification**:

1. **False Non-Compliance from Non-Detection:** Standard single-pass or naive multi-photo OCR pipelines treat *absence of extracted declaration text* as *absence of the statutory declaration on the physical package*. In practice, specular glare, motion/defocus blur, low printed contrast, steep cylindrical limb foreshortening, missing side/back views, or insufficient camera pixel resolution ($< 12\text{ px}$ per character height) routinely prevent OCR recovery even when the declaration is validly printed. On the project's synthetic ($n=30$) and simulated ($n=40$) benchmarks, the unguarded `baseline` configuration exhibits a **56.67%** (`SYNTHETIC`) and **50.00%** (`SIMULATED`) False Non-Compliance Rate and a **53.33%** / **52.50%** False Missing Declaration Rate.
2. **Conflation of Surface Coverage and Optical Readability:** Tracking only *whether a panel or region appeared in a camera frame* (`coverage = 1.0`) hides whether a specific statutory declaration—with its own minimum required physical height under Rule 7 Table-I ($1.0\text{ mm}$ to $6.0\text{ mm}$ depending on Principal Display Panel [PDP] area)—could actually have been resolved in that image region.
3. **Sub-Minimum Print Blind Spot:** A declaration printed below required character height (e.g., $0.8\text{ mm}–1.2\text{ mm}$) may vanish from OCR output at standard capture distance ($< 15\text{ px/mm}$). Without explicit spatial scale and high-frequency edge-density checks, a system falsely reports the declaration as completely missing rather than unreadable/sub-minimum, distorting both enforcement citations and recapture guidance.
4. **Uniform Global Calibration & Scalar Threshold Errors:** Using a single global `pixels_per_mm` factor across perspective-tilted planar boxes or curved cylindrical bottles introduces systematic font-height error (baseline `fontHeightMaeMm = 0.296 mm` on `SYNTHETIC`). Treating that scalar estimate as exact produces deterministic `COMPLIANT`/`NON_COMPLIANT` flips near Rule 7 Table-I boundaries (e.g., $2.42\text{ mm}$ vs. $2.50\text{ mm}$).
5. **Duplicate Photo Confidence Inflation & Lighting-Confounded Prominence:** Uploading multiple near-identical photos of the same face inflates naive multi-view agreement counts and variance-reduction estimates (`duplicateSensitivity = 1.0` when correlation fusion is disabled), while capture glare or shadow triggers false "dark-pattern" low-prominence warnings.

---

## 2. Core Technical Contributions

### C1. Declaration-Specific Detectability Mapping (`detectability-map.js`)
- **Spatial Partitioning:** Each packaging panel $p \in \{\text{PDP}, \text{BACK}, \text{SIDE\_LEFT}, \text{SIDE\_RIGHT}, \text{TOP}, \text{BOTTOM}\}$ is partitioned into a $4 \times 4$ normalized $(u, v) \in [0, 1]^2$ grid of 16 cells.
- **Declaration-Conditioned Target Resolution:** Unlike generic image-quality scores, detectability is parameterized per statutory declaration $d$ via Rule 7 Table-I statutory height $h_{\text{stat}}(d)$ (with $2.5\text{ mm}$ conservative fallback if PDP area is unavailable) and sub-minimum target $h_{\text{eff}}(d) = \max(1.0,\; 0.70 \cdot h_{\text{stat}}(d))\text{ mm}$. Expected pixel height $p_{\text{exp}}(d, c, v) = h_{\text{eff}}(d) \cdot \text{px\_per\_mm}(c, v)$ is evaluated against the $12\text{ px}$ minimum glyph resolution threshold, capping $f_{\text{res}}$ at $0.55$ when local scale is uncalibrated unless a high-confidence block was decoded in cell $c$.
- **Strict Coverage–Detectability Separation:** Coverage $\text{cov}_{c,v} \in [0, 1]$ and multiplicative optical detectability $D^{(d)}_{c,v} = \text{cov}_{c,v} \cdot f_{\text{res}} \cdot f_{\text{blur}} \cdot f_{\text{glare}} \cdot f_{\text{shadow}} \cdot f_{\text{contrast}} \cdot f_{\text{geom}}$ are stored and merged independently across views into a 4-bucket interactive heatmap (`GREEN` $\ge 0.72$, `YELLOW` $[0.40, 0.72)$, `RED` $< 0.40$, `GREY` $\text{cov} = 0$).

### C2. Seven-State Negative Evidence Verification Engine (`negative-evidence.js`)
- **Epistemic State Space:** Classifies each declaration into `PRESENT_VERIFIED`, `PRESENT_UNCERTAIN`, `CONFLICTING_EVIDENCE`, `UNREADABLE`, `NOT_CAPTURED`, `MISSING_CONFIRMED`, or `NOT_APPLICABLE`.
- **Strict Preconditions for `MISSING_CONFIRMED`:** Absence (`NON_COMPLIANT` on mandatory rules) is permitted *only* when:
  1. Applicable surface coverage completeness $C_{\text{app}}(d) \ge 0.85$ (enforcing $\ge 3$ independent views and $\ge 0.85$ azimuth coverage on `CYLINDRICAL` wrap-around packaging, and $\ge 2$ distinct views or explicit `allPanelsCovered` on `OTHER` irregular packaging),
  2. Validated detectability (top-50% cell mean) $D_{\text{val}}(d) \ge 0.70$, and
  3. Sub-minimum print risk `belowThresholdRisk === false` (requiring $\min_c h_{\text{resolvable}}(c) \le 0.80\text{ mm}$, i.e., local scale $\ge 15.0\text{ px/mm}$, and no un-decoded cells with `fine_text_edge_density >= 0.035`).
- **Safe Routing:** Whenever coverage, detectability, or resolution preconditions fail, the engine assigns `NOT_CAPTURED` or `UNREADABLE` and routes the rule to `RuleStatus.NEEDS_REVIEW`, driving False Non-Compliance Rate to **0.00%** on both `SYNTHETIC` and `SIMULATED` suites.

### C3. Regulation-Driven Adaptive Capture Optimization & Stateful Termination (`adaptive-optimizer.js`)
- **Benefit-to-Effort Action Scoring:** Evaluates four candidate action classes (`CAPTURE_PANEL`, `RECAPTURE_REGION`, `CLOSEUP_CALIBRATION`, `RECAPTURE_CONFLICT`) by weighting expected detectability gain ($\Delta D$, weight $0.35$), measurement uncertainty reduction ($\Delta \sigma_{\text{meas}}$, $0.25$), compliance decision error reduction ($\Delta P_{\text{err}}$, $0.25$), and unresolved declaration ratio ($R_{\text{unres}}$, $0.15$), divided by capture effort and discounted by repeat-action novelty independence $I_{\text{indep}}$.
- **Geometry-Conditioned Guidance:** Emits metric pose hints (`tilt_deg`, `distance_delta_cm`) strictly when `localCalibration.isValid && method !== 'UNCALIBRATED'`; otherwise falls back to `QUALITATIVE` guidance.
- **Stateful 5-State Termination:** Manages `INSPECTION_IN_PROGRESS`, `ADDITIONAL_CAPTURE_REQUIRED`, `EVIDENCE_SUFFICIENT`, `MANUAL_REVIEW_REQUIRED`, and `INSPECTION_COMPLETED` with configurable `captureBudget` ($2..20$, default $6$), never terminating on a fixed image count and never charging failed uploads (`400`/`422`) or `OCR_FAILED` (`502`) attempts against budget.

### C4. Local Geometric Calibration & Surface Rectification (`local_calibrator.py`)
- **Hierarchical Spatially Varying Calibration:**
  1. `ARUCO_MARKER`: `DICT_4X4_50`/`DICT_5X5_50` 4-corner homography $H$ validated by corner aspect ratio $\in [0.55, 1.85]$, Hartley-normalized condition number $< 10^4$, and RMS reprojection error $< 2.5\text{ px}$; computes a $4 \times 4$ `local_px_per_mm_grid` via the Jacobian determinant of $H^{-1}$ and local perspective tilt via Jacobian singular values.
  2. `PLANAR_HOMOGRAPHY`: 4-corner `cv2.approxPolyDP` quadrilateral matched to declared `(height_cm, width_cm)` within $35\%$ aspect tolerance with `cv2.warpPerspective` rectification (falling back to axis-aligned `PACKAGE_CONTOUR` when quadrilateral corners are rounded).
  3. `CYLINDRICAL_RECTIFICATION`: Models cylinder radius $R_{\text{px}} = bw/2$, vertical scale $s_y = bh/(10\cdot\text{height\_cm})$, foreshortened local scale $s_y\sqrt{\cos\phi}$, and inverse arc unwarping $x_{\text{rect}} = R_{\text{px}}\arcsin((x-x_c)/R_{\text{px}})$ within $|\phi| \le 58^\circ$, marking outer limb cells ($|\phi| > 58^\circ$) as `is_valid = false` (`high_curvature_distortion`).
  4. `UNCALIBRATED`: Explicit fallback (`is_calibrated: false, is_valid: false`, zero fabricated scale) for `OTHER` irregular packaging without ArUco or unmatched contours.

### C5. Seeded Monte Carlo Measurement Uncertainty & Interval Rule 7 (`measurement-uncertainty.js`, `rule-7-font-size.js`)
- **Error Propagation + Positive-Clamped Monte Carlo ($N=1000$):** Combines calibration uncertainty $u_{\text{cal}}$ ($0.03$–$0.25$), pixel quantization $u_{\text{quant}} = 1/(\sqrt{12}\,h_{\text{px}})$, segmentation $u_{\text{seg}}$, geometry $u_{\text{geom}}$, and blur $u_{\text{blur}}$ using deterministic FNV-1a + Mulberry32 PRNG draws seeded by `inspectionId:fieldType`. Scale draws use positive lognormal clamping $\tilde{s}_i = \max(0.05,\; s_i \exp(\mathcal{N}(0, u_{\text{cal},i}^2)))$ to prevent division-by-zero or sign flips.
- **Inter-View Consistency Gate:** Computes pairwise $z_{ij} = |h_i - h_j|/\sqrt{\sigma_i^2 + \sigma_j^2}$ across independent correlation groups; if $z_{ij} > 2.5$, flags `INCONSISTENT_CALIBRATION`, down-weights the outlier group ($0.25\times$), and adds inter-view spread variance.
- **Interval Compliance Decision:** `lowerBoundMm >= requiredMinMm` $\rightarrow$ `COMPLIANT`; `upperBoundMm < requiredMinMm` $\rightarrow$ `NON_COMPLIANT`; threshold-overlapping or uncalibrated intervals $\rightarrow$ `NEEDS_REVIEW`.

### C6. Correlation-Aware Evidence Fusion (`view_registration.py`, `cross-panel-reconciler.js`)
- **Duplicate Clustering:** Combines ORB+RANSAC homography (`overlap_ratio`, `ransac_inliers`), 64-bit dHash Hamming distance, bounding-box IoU, and token Jaccard similarity via Union-Find clustering into `EvidenceCorrelationGroup`s.
- **Bounded Effective Count & Conflict Retention:** Bounds per-group effective sample count $N_{\text{eff}}(g) \le 1.35$, takes $\max_{v \in g}$ rather than summing duplicate confidences, retains all cross-panel conflicts in `CrossPanelConflict` (`CONFLICTING_EVIDENCE` $\rightarrow$ `NEEDS_REVIEW`), tags raw scores as `isUncalibratedConfidence: true`, and preserves full observation provenance (`rawBboxPx`, `rectifiedBboxPx`, `processingHistory`).

### C7. Lighting-Invariant Visual Prominence & Artifact Separation (`prominence_analyzer.py`)
- **Illumination Normalization:** Estimates smoothly varying illumination $L_{\text{illum}}$ via $1/4$-scale Gaussian smoothing on the LAB $L$-channel and normalizes reflectance $L_{\text{refl}} = L / \max(20.0, L_{\text{illum}})$.
- **Multi-View Artifact Separation:** Segments specular glare ($L > 240, S < 35$) and deep shadow ($L < 38$) and compares overlapping views so capture artifacts (`CAPTURE_GLARE_ARTIFACT`, `CAPTURE_SHADOW_ARTIFACT`) are separated from genuine low printed prominence across clean views.
- **Six Separated Risk Indicators (`advisoryOnly: true`):** `lowPrintedProminence`, `insufficientCharacterHeight`, `glareAffected`, `shadowAffected`, `poorImageResolution`, and `uncertainVisualEvidence`, with `intentionalDeceptionClassified: false`.

---

## 3. Baseline vs. Upgraded System Comparison

| Capability Dimension | Baseline System | Upgraded 15-Step System | Observed Impact (`SYNTHETIC`, $n=30$) |
|---|---|---|---|
| **Missing vs. Unreadable** | Absence of OCR text $\rightarrow$ direct `NON_COMPLIANT` | 7-state Negative Evidence (`NOT_CAPTURED`, `UNREADABLE`, `MISSING_CONFIRMED`) + `belowThresholdRisk` | False Non-Compliance: **56.67% $\rightarrow$ 0.00%**<br>False Missing Decl.: **53.33% $\rightarrow$ 0.00%**<br>Missing Det. Precision: **2.17% $\rightarrow$ 50.00%** |
| **Surface Quality Mapping** | Whole-image blur & glare scalars | $4 \times 4$ declaration-specific detectability grid separated from coverage | Glare Robustness: **38.46% $\rightarrow$ 100.00%**<br>Blur Robustness: **27.27% $\rightarrow$ 77.27%** |
| **Capture Workflow** | Single batch upload; static termination | Benefit-to-effort optimizer + 5-state termination + incremental `/captures` | Extraction F1: **85.64% $\rightarrow$ 96.25%**<br>Avg Captures: **2.00 $\rightarrow$ 2.5333** |
| **Geometric Scale & Rule 7** | Uniform global `px/mm` + scalar point comparison | ArUco / planar homography / cylindrical unwarping + 95% MC interval Rule 7 | Font Height MAE: **0.2960 mm $\rightarrow$ 0.1706 mm**<br>Font Height RMSE: **0.4487 mm $\rightarrow$ 0.2030 mm**<br>Interval Coverage: **0.00% $\rightarrow$ 93.10%**<br>Curvature Robustness: **68.89% $\rightarrow$ 98.61%** |
| **Multi-View Duplicates** | Naive pooling across views | ORB+RANSAC + dHash Union-Find clustering ($N_{\text{eff}} \le 1.35$) | Duplicate Sensitivity: **100.00% $\rightarrow$ 0.00%** |
| **Visual Prominence** | Raw-lighting MLP score | LAB $L_{\text{refl}}$ normalization + 6 separated advisory risk indicators | Separates glare/shadow capture defects from printed contrast |
| **Irregular Packaging (`OTHER`)** | Rejected or unmodeled | Explicit `PackageShape.OTHER` support + safe `NEEDS_REVIEW` fallback | Zero fabricated dimensions or `px/mm` scale |
