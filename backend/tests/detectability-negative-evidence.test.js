/**
 * detectability-negative-evidence.test.js — M3 Unit Tests for Features 1 & 2
 *
 * Covers:
 *   - 4x4 normalized detectability grid, coverage vs detectability separation
 *   - Uncalibrated f_res <= 0.55 cap & fallback pdpAreaSqCm = null -> h_stat = 2.5mm
 *   - Blurred & glare-affected regions (cov = 1.0, RED/YELLOW -> UNREADABLE -> NEEDS_REVIEW)
 *   - Correlation-aware detectability merge (duplicates don't inflate)
 *   - Legacy mock fallback adapter (missing region_telemetry)
 *   - All 7 NegativeEvidenceStates & belowThresholdRisk (px/mm < 15 or fine_text_edge_density >= 0.035)
 *   - Cylindrical azimuth & >= 3 independent view gating
 *   - Provisional & category-conditional rule gating
 *   - Ablation flags (useNegativeEvidence, useDetectabilityMapping)
 *   - Legacy runComplianceCheck non-regression without spatial telemetry
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePanelDetectabilityMap,
  computeAllDetectabilityMaps,
  synthesizeRegionTelemetry,
  getDetectabilityBucket,
  DetectabilityBucket,
} from '../src/compliance-engine/detectability-map.js';
import {
  evaluateNegativeEvidence,
  NegativeEvidenceState,
} from '../src/compliance-engine/negative-evidence.js';
import { runComplianceCheck } from '../src/compliance-engine/index.js';
import { RuleStatus } from '../src/compliance-engine/types.js';
import { DEFAULT_RULES } from '../src/routes/api.router.js';

function makeUniformCells({
  coverage = 1.0,
  blur = 160,
  glare = 0.01,
  shadow = 0.01,
  contrast = 0.4,
  pxPerMm = 20,
  perspective = 0,
  curvature = 0,
  fineTextEdgeDensity = 0.0,
  matchedBlockCount = 0,
} = {}) {
  const cells = [];
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      cells.push({
        row,
        col,
        u_min: col / 4,
        v_min: row / 4,
        u_max: (col + 1) / 4,
        v_max: (row + 1) / 4,
        coverage_score: coverage,
        blur_score: blur,
        glare_ratio: glare,
        shadow_ratio: shadow,
        contrast_score: contrast,
        local_px_per_mm: pxPerMm,
        perspective_angle_deg: perspective,
        curvature_penalty: curvature,
        fine_text_edge_density: fineTextEdgeDensity,
        matched_block_count: matchedBlockCount,
        is_rectified: pxPerMm != null,
      });
    }
  }
  return cells;
}

describe('Feature 1 — Declaration-Specific Detectability Map', () => {
  test('separates coverageScore from overallDetectability under severe blur & glare', () => {
    const blurryGlareView = {
      imageId: 'img-blur',
      panelType: 'PDP',
      localCalibration: { is_calibrated: true, is_valid: true, method: 'PLANAR_HOMOGRAPHY', global_px_per_mm: 20 },
      regionTelemetry: makeUniformCells({ blur: 28, glare: 0.45, contrast: 0.14, pxPerMm: 20 }),
    };

    const map = computePanelDetectabilityMap({
      views: [blurryGlareView],
      fieldType: 'mrp',
      pdpAreaSqCm: 150,
      panelType: 'PDP',
    });

    assert.equal(map.gridRows, 4);
    assert.equal(map.gridCols, 4);
    assert.equal(map.regionCells.length, 16);
    assert.equal(map.coverageScore, 1.0);
    assert.ok(map.overallDetectability < 0.70, `Calibrated detectability under blur+glare must fall below 0.70 threshold, got ${map.overallDetectability}`);
    assert.ok(map.lowDetectabilityReasons.includes('HIGH_BLUR'));
    assert.ok(map.lowDetectabilityReasons.includes('GLARE_OCCLUSION'));

    const extremeView = {
      imageId: 'img-extreme',
      panelType: 'PDP',
      localCalibration: { is_calibrated: true, is_valid: true, method: 'PLANAR_HOMOGRAPHY', global_px_per_mm: 20 },
      regionTelemetry: makeUniformCells({ blur: 18, glare: 0.60, contrast: 0.08, pxPerMm: 20 }),
    };
    const redMap = computePanelDetectabilityMap({
      views: [extremeView],
      fieldType: 'mrp',
      pdpAreaSqCm: 150,
      panelType: 'PDP',
    });
    assert.ok(redMap.overallDetectability < 0.40, `Expected RED detectability < 0.40, got ${redMap.overallDetectability}`);
    assert.equal(redMap.statusBucket, DetectabilityBucket.RED);

    const naiveMap = computePanelDetectabilityMap({
      views: [blurryGlareView],
      fieldType: 'mrp',
      pdpAreaSqCm: 150,
      panelType: 'PDP',
      ablationFlags: { useCalibratedDetectability: false },
    });
    assert.ok(naiveMap.overallDetectability < 0.40);
    assert.equal(naiveMap.calibrationModelVersion, 'naive_uncalibrated_product');
  });

  test('defaults h_stat to 2.5mm when pdpAreaSqCm is null and caps uncalibrated f_res <= 0.55', () => {
    const uncalView = {
      imageId: 'img-uncal',
      panelType: 'PDP',
      localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' },
      regionTelemetry: makeUniformCells({ blur: 180, glare: 0, shadow: 0, contrast: 0.4, pxPerMm: null }),
    };

    const map = computePanelDetectabilityMap({
      views: [uncalView],
      fieldType: 'mrp',
      pdpAreaSqCm: null,
      panelType: 'PDP',
    });

    assert.equal(map.statutoryMinCharMm, 2.5);
    assert.equal(map.expectedMinCharMm, 1.8); // max(1.0, 0.72 * 2.5) declaration-specific MRP scale
    assert.ok(map.overallDetectability <= 0.55, `Uncalibrated detectability must be <= 0.55, got ${map.overallDetectability}`);
    assert.equal(map.statusBucket, DetectabilityBucket.YELLOW);
    assert.ok(map.lowDetectabilityReasons.includes('UNCALIBRATED_SCALE'));
  });

  test('correlation-aware merge prevents duplicate shots from inflating detectability', () => {
    const baseView = (id, groupId) => ({
      imageId: id,
      panelType: 'PDP',
      correlationGroupId: groupId,
      localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER', global_px_per_mm: 18 },
      regionTelemetry: makeUniformCells({ blur: 55, glare: 0.20, contrast: 0.25, pxPerMm: 18 }),
    });

    const singleMap = computePanelDetectabilityMap({
      views: [baseView('v1', 'cg-1')],
      fieldType: 'mrp',
      pdpAreaSqCm: 120,
      panelType: 'PDP',
    });

    const duplicateMap = computePanelDetectabilityMap({
      views: [baseView('v1', 'cg-1'), baseView('v2', 'cg-1'), baseView('v3', 'cg-1')],
      fieldType: 'mrp',
      pdpAreaSqCm: 120,
      panelType: 'PDP',
    });

    const independentMap = computePanelDetectabilityMap({
      views: [baseView('v1', 'cg-1'), baseView('v2', 'cg-2')],
      fieldType: 'mrp',
      pdpAreaSqCm: 120,
      panelType: 'PDP',
    });

    assert.equal(duplicateMap.overallDetectability, singleMap.overallDetectability);
    assert.ok(independentMap.overallDetectability > singleMap.overallDetectability);
  });

  test('synthesizes 4x4 region telemetry gracefully when mocked OCR omits region_telemetry', () => {
    const legacyView = {
      imageId: 'legacy-1',
      panelType: 'PDP',
      quality: { blurScore: 150, glarePercentage: 2, isBlurry: false },
      surfaceMap: { panel_type: 'PDP', curvature_score: 0.0, perspective_skew_deg: 5 },
      fontCalibration: { is_calibrated: true, calibration_method: 'PACKAGE_CONTOUR', pixels_per_mm: 18 },
      textBlocks: [{ text: 'MRP Rs. 50 (incl. of all taxes)', confidence: 0.95 }],
    };

    const synthesized = synthesizeRegionTelemetry(legacyView);
    assert.equal(synthesized.length, 16);
    assert.equal(synthesized[0].local_px_per_mm, 18);

    const summary = computeAllDetectabilityMaps({ views: [legacyView], pdpAreaSqCm: 120 });
    assert.equal(summary.byDeclaration.mrp.panels.PDP.statusBucket, DetectabilityBucket.GREEN);
    assert.equal(summary.byDeclaration.mrp.panels.BACK.statusBucket, DetectabilityBucket.GREY);
  });

  test('bucket thresholds map GREY, RED, YELLOW, GREEN accurately', () => {
    assert.equal(getDetectabilityBucket(0, 0.9), DetectabilityBucket.GREY);
    assert.equal(getDetectabilityBucket(1, 0.39), DetectabilityBucket.RED);
    assert.equal(getDetectabilityBucket(1, 0.40), DetectabilityBucket.YELLOW);
    assert.equal(getDetectabilityBucket(1, 0.71), DetectabilityBucket.YELLOW);
    assert.equal(getDetectabilityBucket(1, 0.72), DetectabilityBucket.GREEN);
  });
});

describe('Feature 2 — 7-State Negative Evidence Engine & Compliance Gate', () => {
  const cleanPdp = (blocks = [], pxPerMm = 20) => ({
    imageId: 'img-pdp',
    panelType: 'PDP',
    localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER', global_px_per_mm: pxPerMm },
    regionTelemetry: makeUniformCells({ blur: 180, glare: 0, shadow: 0, contrast: 0.45, pxPerMm }),
    textBlocks: blocks,
  });

  const cleanBack = (blocks = [], pxPerMm = 20) => ({
    imageId: 'img-back',
    panelType: 'BACK',
    localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER', global_px_per_mm: pxPerMm },
    regionTelemetry: makeUniformCells({ blur: 180, glare: 0, shadow: 0, contrast: 0.45, pxPerMm }),
    textBlocks: blocks,
  });

  test('classifies uncaptured back panel fields as NOT_CAPTURED -> NEEDS_REVIEW', () => {
    const res = runComplianceCheck({
      textBlocks: [
        { text: 'MRP Rs. 100.00 (incl. of all taxes)', confidence: 0.97 },
        { text: 'Net Quantity: 200 g', confidence: 0.96 },
      ],
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
      context: {
        enableNegativeEvidenceGate: true,
        views: [cleanPdp([{ text: 'MRP Rs. 100.00 (incl. of all taxes)', confidence: 0.97 }])],
      },
    });

    assert.equal(res.negativeEvidence.mrp.state, NegativeEvidenceState.PRESENT_VERIFIED);
    assert.equal(res.negativeEvidence.manufacturer.state, NegativeEvidenceState.NOT_CAPTURED);
    assert.equal(res.negativeEvidence.mfg_date.state, NegativeEvidenceState.NOT_CAPTURED);

    const mfgDateEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_1_D_MFG_DATE');
    const careEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_2_CUSTOMER_CARE');
    assert.equal(mfgDateEval.status, RuleStatus.NEEDS_REVIEW);
    assert.equal(careEval.status, RuleStatus.NEEDS_REVIEW);
  });

  test('classifies high-coverage blurry/glare panel as UNREADABLE -> NEEDS_REVIEW (never MISSING_CONFIRMED)', () => {
    const blurryBack = {
      imageId: 'img-back-blur',
      panelType: 'BACK',
      localCalibration: { is_calibrated: true, is_valid: true, method: 'PLANAR_HOMOGRAPHY', global_px_per_mm: 20 },
      regionTelemetry: makeUniformCells({ blur: 32, glare: 0.35, contrast: 0.15, pxPerMm: 20 }),
      textBlocks: [],
    };

    const res = runComplianceCheck({
      textBlocks: [
        { text: 'MRP Rs. 100.00 (incl. of all taxes)', confidence: 0.97 },
        { text: 'Net Quantity: 200 g', confidence: 0.96 },
      ],
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
      context: {
        enableNegativeEvidenceGate: true,
        views: [cleanPdp(), blurryBack],
      },
    });

    assert.equal(res.negativeEvidence.manufacturer.state, NegativeEvidenceState.UNREADABLE);
    assert.equal(res.negativeEvidence.customer_care.state, NegativeEvidenceState.UNREADABLE);
    const careEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_2_CUSTOMER_CARE');
    assert.equal(careEval.status, RuleStatus.NEEDS_REVIEW);
    assert.notEqual(res.overallStatus, RuleStatus.NON_COMPLIANT);
  });

  test('triggers belowThresholdRisk when local px/mm < 15 OR un-decoded fine_text_edge_density >= 0.035', () => {
    // Case A: px/mm = 10 -> 12/10 = 1.20mm > 0.80mm
    const lowScale = evaluateNegativeEvidence({
      declarations: {},
      views: [cleanPdp([], 10), cleanBack([], 10)],
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(lowScale.byField.mrp.belowThresholdRisk, true);
    assert.equal(lowScale.byField.mrp.state, NegativeEvidenceState.UNREADABLE);

    // Case B: px/mm = 20 (good scale), but fine_text_edge_density = 0.045 in an un-decoded cell
    const fineEdgeCells = makeUniformCells({ pxPerMm: 20, blur: 180, glare: 0, contrast: 0.45 });
    fineEdgeCells[5].fine_text_edge_density = 0.045;
    fineEdgeCells[5].matched_block_count = 0;

    const fineEdgeRes = evaluateNegativeEvidence({
      declarations: {},
      views: [
        {
          imageId: 'img-pdp-fine',
          panelType: 'PDP',
          localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER', global_px_per_mm: 20 },
          regionTelemetry: fineEdgeCells,
          textBlocks: [],
        },
        cleanBack([], 20),
      ],
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(fineEdgeRes.byField.mrp.belowThresholdRisk, true);
    assert.equal(fineEdgeRes.byField.mrp.state, NegativeEvidenceState.UNREADABLE);
  });

  test('assigns MISSING_CONFIRMED -> NON_COMPLIANT only when coverage >= 0.85, D_val >= 0.70, and !belowThresholdRisk', () => {
    const res = runComplianceCheck({
      declarations: {
        net_quantity: {
          rawText: 'Net Qty: 200 g',
          confidence: 0.98,
          normalizedValue: { magnitude: 200, unit: 'g', isStandardUnit: true },
        },
        manufacturer: {
          rawText: 'Mfg by: Acme Pvt Ltd, Pune - 411001',
          confidence: 0.96,
          normalizedValue: {
            role: 'manufacturer',
            name: 'Acme Pvt Ltd',
            address: 'Acme Pvt Ltd, Pune - 411001',
            pincode: '411001',
            hasPincode: true,
          },
        },
        mfg_date: {
          rawText: 'Mfg: 10/2026',
          confidence: 0.95,
          normalizedValue: { month: 10, year: 2026, formatted: '10/2026' },
        },
        customer_care: {
          rawText: 'Care: 1800-111-222',
          confidence: 0.95,
          normalizedValue: { phone: '1800-111-222', email: null, address: null },
        },
      },
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
      context: {
        enableNegativeEvidenceGate: true,
        views: [cleanPdp([], 20), cleanBack([], 20)],
      },
    });

    assert.equal(res.negativeEvidence.mrp.state, NegativeEvidenceState.MISSING_CONFIRMED);
    assert.equal(res.negativeEvidence.country_of_origin.state, NegativeEvidenceState.NOT_APPLICABLE);
    assert.equal(res.negativeEvidence.unit_sale_price.state, NegativeEvidenceState.MISSING_CONFIRMED);
    assert.equal(res.negativeEvidence.expiry_date.state, NegativeEvidenceState.MISSING_CONFIRMED);

    const mrpEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    const uspEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    const expiryEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_1_DA_EXPIRY');
    const originEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_1_AA_ORIGIN');

    assert.equal(mrpEval.status, RuleStatus.NON_COMPLIANT);
    assert.equal(uspEval.status, RuleStatus.NEEDS_REVIEW); // Provisional rule NEVER NON_COMPLIANT
    assert.equal(expiryEval.status, RuleStatus.NEEDS_REVIEW); // Category-conditional
    assert.equal(originEval.status, RuleStatus.NOT_APPLICABLE);
  });

  test('enforces >= 3 independent views and azimuth coverage >= 0.85 for CYLINDRICAL packaging', () => {
    const cyl2Views = evaluateNegativeEvidence({
      declarations: {},
      packageShape: 'CYLINDRICAL',
      views: [cleanPdp([], 20), { ...cleanBack([], 20), imageId: 'img-side', panelType: 'SIDE_LEFT' }],
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(cyl2Views.byField.manufacturer.state, NegativeEvidenceState.NOT_CAPTURED);

    const cylLowAzimuth = evaluateNegativeEvidence({
      declarations: {},
      packageShape: 'CYLINDRICAL',
      views: [
        cleanPdp([], 20),
        { ...cleanBack([], 20), imageId: 'v2', panelType: 'SIDE_LEFT' },
        { ...cleanBack([], 20), imageId: 'v3', panelType: 'SIDE_RIGHT' },
      ],
      registrationSummary: { azimuth_coverage: 0.65, effective_distinct_views: 3 },
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(cylLowAzimuth.byField.manufacturer.state, NegativeEvidenceState.NOT_CAPTURED);

    const cylComplete = evaluateNegativeEvidence({
      declarations: {},
      packageShape: 'CYLINDRICAL',
      views: [
        cleanPdp([], 20),
        { ...cleanBack([], 20), imageId: 'v2', panelType: 'SIDE_LEFT' },
        { ...cleanBack([], 20), imageId: 'v3', panelType: 'SIDE_RIGHT' },
      ],
      registrationSummary: { azimuth_coverage: 0.90, effective_distinct_views: 3 },
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(cylComplete.byField.manufacturer.state, NegativeEvidenceState.MISSING_CONFIRMED);
  });

  test('supports ablationFlags toggles (useNegativeEvidence=false & useDetectabilityMapping=false)', () => {
    const blurryBack = {
      imageId: 'img-back-blur',
      panelType: 'BACK',
      localCalibration: { is_calibrated: true, is_valid: true, method: 'PLANAR_HOMOGRAPHY', global_px_per_mm: 20 },
      regionTelemetry: makeUniformCells({ blur: 25, glare: 0.4, pxPerMm: 20 }),
      textBlocks: [],
    };

    const ablatedNoNE = runComplianceCheck({
      textBlocks: [{ text: 'MRP Rs. 50.00 (incl. of all taxes)', confidence: 0.98 }],
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
      context: {
        enableNegativeEvidenceGate: true,
        views: [cleanPdp(), blurryBack],
        ablationFlags: { useNegativeEvidence: false },
      },
    });
    const careEval = ablatedNoNE.evaluations.find((e) => e.ruleCode === 'RULE_6_2_CUSTOMER_CARE');
    assert.equal(careEval.status, RuleStatus.NON_COMPLIANT);

    const ablatedNoDet = computePanelDetectabilityMap({
      views: [blurryBack],
      fieldType: 'customer_care',
      pdpAreaSqCm: 120,
      panelType: 'BACK',
      ablationFlags: { useDetectabilityMapping: false },
    });
    assert.equal(ablatedNoDet.overallDetectability, 1.0);
  });

  test('preserves legacy runComplianceCheck direct NON_COMPLIANT behavior without spatial telemetry', () => {
    const res = runComplianceCheck({
      textBlocks: [{ text: 'Net Wt: 200 g', confidence: 0.98 }],
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
      context: {},
    });
    const mrpEval = res.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    assert.equal(mrpEval.status, RuleStatus.NON_COMPLIANT);
    assert.equal(res.negativeEvidence, undefined);
  });

  test('uses genuinely declaration-specific target character heights and optical sensitivities', () => {
    const view = {
      imageId: 'img-decl-diff',
      panelType: 'PDP',
      localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER', global_px_per_mm: 12 },
      regionTelemetry: makeUniformCells({ blur: 70, glare: 0.1, shadow: 0, contrast: 0.18, pxPerMm: 12 }),
    };
    const mrpMap = computePanelDetectabilityMap({ views: [view], fieldType: 'mrp', pdpAreaSqCm: 150, panelType: 'PDP' });
    const genMap = computePanelDetectabilityMap({ views: [view], fieldType: 'generic_name', pdpAreaSqCm: 150, panelType: 'PDP' });
    const mfgMap = computePanelDetectabilityMap({ views: [view], fieldType: 'manufacturer', pdpAreaSqCm: 150, panelType: 'PDP' });

    assert.notEqual(mrpMap.expectedMinCharMm, mfgMap.expectedMinCharMm);
    assert.ok(genMap.expectedMinCharMm > mrpMap.expectedMinCharMm);
    assert.ok(mrpMap.expectedMinCharMm > mfgMap.expectedMinCharMm);
    assert.notEqual(genMap.overallDetectability, mfgMap.overallDetectability);
  });

  test('weak-region negative evidence rejects MISSING_CONFIRMED when 25% of panel is glared/blurred', () => {
    const cleanPdpView = cleanPdp([], 20);
    // Construct 16 cells where 12 cells are pristine (0.98) and 4 cells are severe glare/blur
    const mixedCells = [];
    for (let r = 0; r < 4; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        const isGlaredCorner = r >= 2 && c >= 2;
        mixedCells.push({
          row: r,
          col: c,
          u_min: c / 4,
          v_min: r / 4,
          u_max: (c + 1) / 4,
          v_max: (r + 1) / 4,
          blur_score: isGlaredCorner ? 18 : 190,
          glare_ratio: isGlaredCorner ? 0.85 : 0.0,
          shadow_ratio: 0.0,
          contrast_score: isGlaredCorner ? 0.05 : 0.45,
          local_px_per_mm: 20,
          perspective_angle_deg: 0,
          curvature_penalty: 0,
          fine_text_edge_density: 0.01,
          is_rectified: true,
        });
      }
    }
    const partialGlareBack = {
      imageId: 'img-back-partial-glare',
      panelType: 'BACK',
      localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER', global_px_per_mm: 20 },
      regionTelemetry: mixedCells,
      textBlocks: [],
    };
    const res = evaluateNegativeEvidence({
      declarations: {},
      packageShape: 'RECTANGULAR',
      views: [cleanPdpView, partialGlareBack],
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(res.byField.customer_care.state, NegativeEvidenceState.UNREADABLE);
    assert.ok(res.byField.customer_care.worstCellDetectability < 0.35);
    assert.ok(res.byField.customer_care.lowQualityCellFraction >= 0.25);

    // Cylindrical uncalibrated views without measured >= 0.85 azimuth must fail completeness
    const cylUncal = evaluateNegativeEvidence({
      declarations: {},
      packageShape: 'CYLINDRICAL',
      views: [
        { ...cleanPdp([], 20), localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' } },
        { ...cleanBack([], 20), imageId: 'v2', panelType: 'SIDE_LEFT', localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' } },
        { ...cleanBack([], 20), imageId: 'v3', panelType: 'SIDE_RIGHT', localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' } },
      ],
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
    });
    assert.equal(cylUncal.byField.manufacturer.state, NegativeEvidenceState.NOT_CAPTURED);
  });
});
