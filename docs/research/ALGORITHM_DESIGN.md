# Algorithm Design & 15-Step Pipeline Specification

This document provides the complete algorithmic design, data structures, pseudocode, and computational complexity for the 15-step stateful inspection pipeline (`backend/src/routes/api.router.js::processInspectionImagesPipeline`) and Features 1–8.

---

## 1. Core Data Structures

```text
RegionCell (4x4 per panel):
  { row, col, uMin, vMin, uMax, vMax, coverageScore, blurScore, glareRatio,
    shadowRatio, contrastScore, perspectiveAngleDeg, curvaturePenalty,
    localPxPerMm, isCalibrated, fineTextEdgeDensity, isRectified,
    matchedBlockCount, hasDecodedHighConfBlock, factors?, detectability, bucket, reasons[] }

LocalCalibrationSummary:
  { method: ARUCO_MARKER | PLANAR_HOMOGRAPHY | CYLINDRICAL_RECTIFICATION | PACKAGE_CONTOUR | UNCALIBRATED,
    is_calibrated: bool, is_valid: bool, global_px_per_mm: float?,
    local_px_per_mm_grid: float[4][4]?, homography_matrix: float[3][3]?,
    cylindrical_params: dict?, distortion_residual_px: float?,
    intrinsics_calibrated: bool, intrinsics_rms_px: float?,
    distortion_coefficients: float[5]?, plumbline_distortion_residual_px: float?,
    aruco_marker_ids: int[], uncertainty_std_ratio: float?, fallback_reason: str? }

EvidenceCorrelationGroup:
  { id, fieldType, normalizedSignature, memberObservationIds[], memberImageIds[],
    effectiveIndependentCount <= 1.35, duplicateCount, fusedConfidence,
    isUncalibratedConfidence: true, hasValueConflict: bool, conflictValues?, provenanceSummary[] }

MeasurementInterval:
  { fieldType, ruleCode, estimatedMm, lowerBoundMm, upperBoundMm, uncertaintyMm,
    requiredMinMm, confidenceLevel: 0.95, estimationMethod, calibrationMethod,
    evidenceSources[], isValid: bool, interViewConsistencyScore, consistencyFlag, verdict }

NegativeEvidenceEntry:
  { fieldType, ruleCode, state: NegativeEvidenceState, ruleStatus: RuleStatus,
    coverageCompleteness, validatedDetectability, worstCellDetectability,
    bottomQuartileDetectability, lowQualityCellFraction, azimuthCoverage?,
    expectedMinCharMm, minResolvableCharMm, belowThresholdRisk: bool,
    riskReasons[], applicablePanels[], requiresManualReview: bool, explanation, provenanceChain[] }

CaptureRecommendation:
  { stepIndex, actionType, targetPanel, targetRegion?, targetFields[],
    expectedDetectabilityGain, uncertaintyReduction, decisionErrorReduction,
    noveltyIndependence, captureEffort, utilityScore,
    geometryGuidanceType: METRIC_CALIBRATED | QUALITATIVE,
    guidanceText, numericalPoseHint?, status }
```

---

## 2. Unified 15-Step Inspection Pipeline

Let $V = \{v_1, \dots, v_M\}$ be the cumulative set of images in the inspection session (`capturesUsed` $= |V|$ after successful OCR, $M \le B$ where $B \in [2, 20]$ is `captureBudget`). Each incremental `POST /api/v1/inspections/:id/captures` or `process` call preserves cached `rawOcrParsed` for prior images and runs Steps 1–6 only on newly appended views before re-evaluating Steps 7–15 over the full cumulative session.

### Steps 1–6: Per-View Acquisition, Quality, Geometry, Calibration & Extraction (OCR Service)

```text
ALGORITHM ProcessViewSteps1to6(raw_bytes, panel_type, pkg_shape, dims_cm, ref_marker_mm):
  // Step 1: Image Acquisition & Validation (Express upload.middleware + ocr_router._decode_uploaded_image)
  Validate MIME in {jpeg, png, webp, tiff}, magic bytes, size <= MAX_IMAGE_SIZE_MB, SHA-256
  img <- cv2.imdecode(raw_bytes)
  scaled_img, sf <- resize_if_needed(img, max_dim=1280)

  // Step 2: Image Quality Analysis (quality_checker.py)
  blur_score <- Var(Laplacian(gray(scaled_img)))
  glare_mask <- ((L > 240) & (S < 35)) | (gray > 248)
  shadow_mask <- (L < 38)
  dhash <- compute_dhash(scaled_img, hash_size=8)        // 64-bit 16-hex-char gradient hash

  // Step 3 & Step 5: Camera Intrinsics Undistortion & Local Geometric Calibration
  If camera_intrinsics JSON supplied: undistort_image_with_intrinsics(scaled_img, K, D, alpha=0.75)
  local_cal <- calibrate_local_geometry(scaled_img, sf, dims_cm.h, dims_cm.w, pkg_shape, ref_marker_mm, intrinsics)
  // Hierarchy: ArUco homography -> (if OTHER: UNCALIBRATED) -> (if CYLINDRICAL: cylindrical) -> planar quad/contour -> UNCALIBRATED
  // Attaches intrinsics_calibrated, intrinsics_rms_px, and plumbline_distortion_residual_px
  rectified_img, rect_applied <- rectify_surface_if_applicable(scaled_img, local_cal, sf)

  // Step 6: Color-Preserving Preprocessing, OCR & Semantic Classification (ocr_router.py + ml/inference.py)
  proc_img, up_scale <- preprocess_color_ocr(scaled_img, enhance_resolution=True)
  text_blocks <- ocr_engine.extract(proc_img)           // PaddleOCREngine or injected test engine
  Rescale text_blocks to original unscaled coordinates via 1/(sf * up_scale)
  For each block b in text_blocks:
    b.ml_prediction, b.ml_confidence <- predict_declaration_class(b.text) // Word+CharWB TF-IDF + LogReg
    b.prominence_risk, b.prominence_risk_score <- score_dark_pattern_block(b, ...) // 10-feature ReLU MLP (32->16->3)
    b.estimated_font_height_px, b.measured_font_height_mm <- calibrate_and_measure_fonts(b, local_cal)

  // Step 3 (Surface Mapping) & Step 2 (4x4 Region Telemetry)
  surface_updates, surface_summary <- map_package_surface(scaled_img, sf, text_blocks, panel_type, pkg_shape, contour_hint)
  resolved_panel <- classify_package_panel(...) if panel_type == AUTO else panel_type
  region_telemetry <- compute_region_telemetry(scaled_img, sf, surface_summary, local_cal) // 16 cells (4x4)

  // Step 10 (Per-View Illumination & Prominence Features)
  illum_prominence <- analyze_illumination_prominence(scaled_img, sf, text_blocks, local_cal, blur_score)
  RETURN OcrResponse
```

---

## 3. Feature-Level Algorithms (Features 1–8)

### Step 4 & Feature 6: Cross-View Registration & Correlation-Aware Fusion (`view_registration.py`, `cross-panel-reconciler.js`)

```text
ALGORITHM RegisterAndFuseViews(panelPayloads[1..M], registrationSummary):
  // Step 4: Pairwise Registration & Cylindrical Coverage (view_registration.py, coverage_estimator.py)
  For i = 1..M, j = i+1..M:
    Match ORB descriptors via BFMatcher(NORM_HAMMING, crossCheck=True), filter dist <= 52
    If |good| >= 6: H_ij, mask <- cv2.findHomography(pts_i, pts_j, RANSAC, 0.08)
    sane_h <- (0.15 <= |det2x2(H_ij)| <= 6.5) && (|H_ij[2,0]|, |H_ij[2,1]| < 1.2)
    contradictory <- (both non-empty OCR text) && (text_sim < 0.25)
    Classify pair as SAME_SURFACE_DUPLICATE | OVERLAPPING_ADJACENT | DISTINCT_SURFACE
  If CYLINDRICAL: estimate_cylindrical_azimuth_coverage via homography du shifts + calibrated spans (require >= 0.85)

  // Connected-component clustering via Union-Find with path halving
  Union(i, j) for explicit groups, SAME_SURFACE_DUPLICATE, or (overlap >= 0.50 & vp_sim >= 0.60)
  Fallback (if no geometric summary): Union(i, j) when panel_i == panel_j and tokenJaccard >= 0.75

  // Step 8: Field-Level Correlation-Aware Fusion (cross-panel-reconciler.js)
  For each panel p in panelPayloads:
    panelDecls <- normalizeDeclarations(p.textBlocks)
    Record observation with compositeScore = ocrConf * regConf * qualityWeight * (0.85 if dup else 1.0)
    Tag rawBboxPx, rectifiedBboxPx, processingHistory, isUncalibratedConfidence = true
  For each field f with observations obsList:
    conflict <- detectFieldConflict(f, obsList)         // Retains distinct MRP, Qty, Dates, Mfg, Origin, Care
    Group obsList by correlationGroupId -> groups G_f
    N_eff <- 0; prod_comp <- 1.0
    For each group g in G_f:
      n_eff_g <- 1.0 if |g| == 1 else min(1.35, 1.0 + 0.35 * (1.0 - clamp(sim_g, 0, 1)))
      N_eff += n_eff_g
      max_conf <- min(0.99, max_{o in g} o.confidence) // Max within correlated group, never sum
      prod_comp *= (1.0 - max_conf)
    fusedConfidence <- min(0.99, 1.0 - prod_comp)
    Select best observation by compositeScore while preserving conflict flags & all observations[]
```

### Step 7 & Feature 1: Declaration-Specific Detectability Mapping (`detectability-map.js`)

```text
ALGORITHM ComputeAllDetectabilityMaps(views[1..M], pdpAreaSqCm, packageShape, viewCorrelationMap):
  For each field d in STATUTORY_FIELDS (9 fields):
    profile <- DECLARATION_OPTICAL_PROFILES[d] // Distinct targetScaleFactor, minFloorMm, exponents
    h_stat <- requiredMinFontHeightMm(pdpAreaSqCm) if pdpAreaSqCm > 0 else 2.5
    h_eff <- max(profile.minFloorMm, profile.targetScaleFactor * h_stat)
    For each panel p in relevantPanels(d, views):
      panelViews <- views where view.panelType == p
      For each cell c = (r, col) in 0..3 x 0..3:
        If panelViews is empty: emit cell(cov=0, D=0, bucket=GREY)
        Else:
          groupMaxD <- empty map; maxCov <- 0
          For each view v in panelViews:
            cell_v <- normalizeViewRegionCells(v)[c]    // Uses 16-cell telemetry or synthesizeRegionTelemetry
            If cell_v.isCalibrated: f_res <- clamp((h_eff * cell_v.localPxPerMm) / 12.0, 0, 1)
            Else if cell_v.hasDecodedHighConfBlock: f_res <- clamp(obsPx / 12.0, 0.55, 1.0)
            Else: f_res <- 0.55
            Compute declaration-weighted f_blur, f_glare, f_shadow, f_contrast, f_geom
            rawProduct <- cov * f_res * f_blur * f_glare * f_shadow * f_contrast * f_geom
            D_cv <- cov * sigmoid(w . [raw/cov, minFactor, geoMean, f_1..f_6] + b) (capped <= 0.55 if uncalibrated & unread)
            g <- viewCorrelationMap[v.imageId]
            groupMaxD[g] <- max(groupMaxD[g] ?? 0, D_cv)
            maxCov <- max(maxCov, cov)
          D_merged <- 1 - prod_{g} (1 - groupMaxD[g])
          bucket <- GREY if maxCov <= 0 else (GREEN if D_merged >= 0.72 else (YELLOW if D_merged >= 0.40 else RED))
      coverageScore <- mean_c(cov_c); overallDetectability <- mean_c(D_merged_c)
```

### Step 9 & Feature 5: Multi-View Measurement Uncertainty (`measurement-uncertainty.js`)

```text
ALGORITHM ComputeFieldMeasurementInterval(fieldType, observations, requiredMinMm, inspectionId):
  validObs <- filter(observations, isValid & heightPx > 0 & pxPerMm > 0)
  If validObs is empty: RETURN { isValid: false, verdict: NEEDS_REVIEW, consistencyFlag: UNCALIBRATED }
  For each o in validObs:
    Compute uQuant, uSeg, uGeom, uBlur, uObs, sigmaPx, sigmaMm = hMm * sqrt(uCal^2 + uObs^2)
  Cluster enriched observations by correlationGroupId -> groups G (each group sigma_g = min_{o in g} sigmaMm)
  Compute maxZ <- max_{i < j} |mean_i - mean_j| / sqrt(sigma_i^2 + sigma_j^2)
  If |G| > 1 and maxZ > 2.5:
    Flag INCONSISTENT_CALIBRATION; down-weight outlier group from median by 0.25x
    interViewSpreadSigma <- 0.5 * max_dev_from_median
  Seed Mulberry32 PRNG with FNV-1a(inspectionId + ":" + fieldType)
  For k = 1..1000:
    For each group g in G:
      z_cal <- Normal(0, 1)                              // Shared within correlated group
      For each obs o in g:
        s_tilde <- max(0.05, o.pxPerMm * exp(z_cal * o.uCal))
        h_px_tilde <- max(1.0, o.heightPx + Normal(0, 1) * o.sigmaPx)
        Accumulate inverse-variance weighted h_px_tilde / s_tilde
    Combine across independent groups -> H^(k); perturb by interViewSpreadSigma if > 0
  Sort draws; lowerBoundMm <- draws[25], estimatedMm <- draws[500], upperBoundMm <- draws[974]
  verdict <- COMPLIANT if lowerBoundMm >= requiredMinMm else (NON_COMPLIANT if upperBoundMm < requiredMinMm else NEEDS_REVIEW)
```

### Step 10 & Feature 7: Lighting-Invariant Visual Prominence (`prominence_analyzer.py`, `view_registration.py`)

- Computes $1/4$-scale Gaussian illumination map $L_{\text{illum}}$ and normalized reflectance $L_{\text{norm}} = \text{clip}(180 \cdot L / \max(20, L_{\text{illum}}), 0, 255)$.
- Evaluates per-block normalized local contrast, horizontal 4-strip visibility consistency, relative prominence vs. headline, text density, and calibrated character height ratio.
- Compares clean vs. degraded overlapping views (`compare_multi_view_lighting`) to classify `CAPTURE_GLARE_ARTIFACT` / `CAPTURE_SHADOW_ARTIFACT` vs. `CONSISTENT_LIGHTING`, returning six strictly separated `advisoryOnly: true` risk flags (`intentionalDeceptionClassified: false`).

### Steps 11–12 & Feature 2: Negative Evidence Verification & Compliance Gate (`negative-evidence.js`, `index.js`)

```text
ALGORITHM EvaluateNegativeEvidenceAndCompliance(declarations, detectabilitySummary, views, ...):
  For each field d in STATUTORY_FIELDS:
    Resolve applicable panels P_app(d) (enforcing >=3 views & measured >=0.85 azimuth for CYLINDRICAL)
    C_app <- mean_{p in P_app(d)} coverage(p) (capped by shapeCoveragePenalty if views/azimuth insufficient)
    D_val <- min(weakRegionScore(allCells), min_{p in P_app(d)} weakRegionScore(cells_p)) // bottom-25% + worst-cell + low-Q penalty
    minResMm <- min_{c with cov > 0, pxPerMm > 0} (12.0 / pxPerMm)
    belowThresholdRisk <- (!finite(minResMm) || minResMm > 0.80) || exists cell(fineEdge >= 0.035 && matched == 0)
    Assign state in { NOT_APPLICABLE, CONFLICTING_EVIDENCE, PRESENT_VERIFIED, PRESENT_UNCERTAIN,
                      NOT_CAPTURED (C_app < 0.85), UNREADABLE (D_val < 0.70 || belowThresholdRisk),
                      MISSING_CONFIRMED (C_app >= 0.85 && D_val >= 0.70 && !belowThresholdRisk) }
  In runComplianceCheck:
    If spatial telemetry active and !ablationFlags.useNegativeEvidence == false:
      Force NEEDS_REVIEW on NOT_CAPTURED, UNREADABLE, CONFLICTING_EVIDENCE, provisional, or unconfirmed conditional rules
      Permit NON_COMPLIANT only on MISSING_CONFIRMED mandatory rules, invalid mandatory values, or Rule 7 upperBoundMm < requiredMinMm
```

### Steps 13–15 & Features 3 & 8: Adaptive Next-Capture Optimization & Termination (`adaptive-optimizer.js`)

```text
ALGORITHM EvaluateAdaptiveCaptureAndTermination(...):
  Collect unresolved mandatory fields (state in {NOT_CAPTURED, UNREADABLE, PRESENT_UNCERTAIN, CONFLICTING_EVIDENCE})
  Append RULE_7_FONT_SIZE if min_statutory interval is invalid, overlaps threshold, or INCONSISTENT_CALIBRATION
  Generate candidates:
    - RECAPTURE_CONFLICT for each cross-panel conflict
    - CAPTURE_PANEL for uncaptured applicable panels
    - RECAPTURE_REGION targeting lowest-detectability 4x4 cell for UNREADABLE/PRESENT_UNCERTAIN
    - CLOSEUP_CALIBRATION when belowThresholdRisk or Rule 7 unresolved
  Compute dynamic dD, dSigma, dPErr, Effort via computeDynamicActionBenefits(opticalPrior, historyDecay, intervalWidth, seShrink, boundaryDist)
  Score each action a by U(a) = ((0.35*dD + 0.25*dSigma + 0.25*dPErr + 0.15*rUnres) / max(0.25, Effort)) * I_indep
  Attach METRIC_CALIBRATED pose hints only if localCalibration.isValid; else QUALITATIVE guidance
  Sort candidates descending by U(a); topUtility <- candidates[0]?.utilityScore ?? 0
  State transition:
    If forceComplete || (explicitlyCompleted && unresolved == 0) -> INSPECTION_COMPLETED
    Else if explicitlyCompleted && unresolved > 0 -> MANUAL_REVIEW_REQUIRED
    Else if unresolved == 0 -> EVIDENCE_SUFFICIENT
    Else if capturesUsed < captureBudget && topUtility >= 0.18 -> ADDITIONAL_CAPTURE_REQUIRED
    Else -> MANUAL_REVIEW_REQUIRED (with explicit unresolvedDeclarations list)
```

---

## 4. Computational Complexity Analysis

Let $W \times H$ be the downscaled image dimensions ($\max(W, H) \le 1280$), $M$ the number of views in the session (bounded by `captureBudget` $\le 20$), $B$ the number of OCR text blocks per view, $K_{\text{orb}} \le 48$ the ORB keypoints per view, $F = 9$ the statutory fields, $C = 16$ the cells per panel grid, and $N_{\text{MC}} = 1000$ the Monte Carlo draws.

| Pipeline Stage | Time Complexity | Space Complexity | Notes |
|---|---|---|---|
| **Steps 1–2** (Decode, resize, Laplacian, LAB/HSV masks, dHash, Canny, $4\times 4$ telemetry) | $O(WH)$ | $O(WH)$ | Single pass over $\le 1280 \times 1280$ pixels; `gc.collect()` guards RSS |
| **Steps 3 & 5** (Contours, ArUco, `approxPolyDP`, homography / cylindrical `cv2.remap`) | $O(WH + N_{\text{cnt}} \log N_{\text{cnt}})$ | $O(WH)$ | $4 \times 4$ Jacobian grid is $O(1)$ ($16$ evaluations) |
| **Step 6** (TF-IDF + LogReg, 10-feature MLP, Otsu connected components) | $O(\sum_{b=1}^{B} |s_b| + B \cdot A_{\text{roi}})$ | $O(V_{\text{tfidf}} + B)$ | Pure NumPy inference $< 2\text{ ms}$; weights $< 2\text{ MB}$ RSS |
| **Step 4** (Pairwise ORB BFMatcher + RANSAC, bbox IoU, Union-Find) | $O(M^2 (K_{\text{orb}}^2 + B^2))$ | $O(M^2 + M K_{\text{orb}})$ | $M \le 20, K_{\text{orb}} \le 48 \implies$ sub-millisecond in practice |
| **Step 7** ($4 \times 4$ per-field detectability & group merge) | $O(F \cdot P \cdot C \cdot M)$ | $O(F \cdot P \cdot C)$ | $F=9, P \le 6, C=16 \implies \le 864 M$ cell operations |
| **Step 8** (Observation normalization, conflict check, correlation clustering) | $O(M B + F \cdot M^2)$ | $O(M B)$ | Union-Find with path halving is $O(M \alpha(M))$ |
| **Step 9** (Seeded Monte Carlo uncertainty) | $O(F \cdot N_{\text{MC}} \cdot M_{\text{obs}} + F \cdot N_{\text{MC}} \log N_{\text{MC}})$ | $O(N_{\text{MC}})$ | $N_{\text{MC}} = 1000$ fixed; $\approx 1–3\text{ ms}$ per inspection in Node.js |
| **Step 10** ($1/4$-scale illumination division & multi-view comparison) | $O(WH + M^2)$ | $O(WH)$ | Gaussian blur runs on $(W/4) \times (H/4)$ grid |
| **Steps 11–14** (Negative evidence, 10 LM(PC) rules, adaptive scoring) | $O(F \cdot P \cdot C + |A_{\text{cand}}| \log |A_{\text{cand}}|)$ | $O(F + |A_{\text{cand}}|)$ | Bounded candidate set ($|A_{\text{cand}}| \le 15$) |
