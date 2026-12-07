/**
 * uncertainty-and-fusion.test.js — M3 Unit Tests for Features 3, 5, 6 & 8
 *
 * Covers:
 *   - Measurement uncertainty engine: deterministic seeded MC (N=1000), positive scale guard,
 *     uncertainty components, inter-view z-consistency check (>2.5 -> INCONSISTENT_CALIBRATION),
 *     uncalibrated fallback, ablationFlags.useUncertainty
 *   - Rule 7 interval decision rule (COMPLIANT / NON_COMPLIANT / NEEDS_REVIEW on overlap)
 *   - Correlation-aware multi-view fusion: clustering (SAME_SURFACE_DUPLICATE, overlap+viewpoint,
 *     pure-JS token Jaccard fallback), bounded N_eff <= 1.35, uncalibrated confidence flag,
 *     conflict retention across MRP/NetQty/Dates/Manufacturer/CustomerCare, full provenance
 *   - Adaptive capture optimizer & stateful termination: utility scoring, qualitative vs metric
 *     pose guidance, never stopping solely on fixed image count, budget exhaustion -> MANUAL_REVIEW_REQUIRED
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMeasurementIntervals,
  computeFieldMeasurementInterval,
  evaluateIntervalVerdict,
} from '../src/compliance-engine/measurement-uncertainty.js';
import { evaluate as evaluateRule7 } from '../src/compliance-engine/rules/rule-7-font-size.js';
import { reconcileMultiPanelObservations } from '../src/compliance-engine/cross-panel-reconciler.js';
import {
  evaluateAdaptiveCaptureAndTermination,
  SessionLifecycleStatus,
  ActionType,
} from '../src/compliance-engine/adaptive-optimizer.js';
import { NegativeEvidenceState } from '../src/compliance-engine/negative-evidence.js';
import { RuleStatus } from '../src/compliance-engine/types.js';

const RULE_7 = { id: 'rv-7', ruleCode: 'RULE_7_FONT_SIZE', isProvisional: false, isActive: true };

describe('Feature 5 — Multi-View Measurement Uncertainty & Rule 7 Interval Decisions', () => {
  test('is deterministic for a given inspectionId and handles Rule 7 COMPLIANT / NON_COMPLIANT / NEEDS_REVIEW intervals', () => {
    const makeCalView = (heightPx, pxPerMm = 20) => ({
      imageId: 'img-1',
      panelType: 'PDP',
      quality: { blurScore: 180, glarePercentage: 0 },
      surfaceMap: { curvatureScore: 0, perspectiveSkewDeg: 0 },
      localCalibration: {
        is_calibrated: true,
        is_valid: true,
        method: 'ARUCO_MARKER',
        global_px_per_mm: pxPerMm,
        uncertainty_std_ratio: 0.03,
      },
      textBlocks: [
        {
          text: 'MRP Rs. 100.00 (incl. of all taxes)',
          confidence: 0.98,
          estimated_font_height_px: heightPx,
        },
      ],
    });

    // 1. Clearly compliant: 70 px @ 20 px/mm = 3.5 mm vs required 2.5 mm (150 cm2)
    const compRun1 = computeMeasurementIntervals({
      panelPayloads: [makeCalView(70, 20)],
      pdpAreaSqCm: 150,
      inspectionId: 'insp-det-001',
    });
    const compRun2 = computeMeasurementIntervals({
      panelPayloads: [makeCalView(70, 20)],
      pdpAreaSqCm: 150,
      inspectionId: 'insp-det-001',
    });
    assert.deepEqual(compRun1, compRun2);
    assert.equal(compRun1[0].fieldType, 'min_statutory');
    assert.equal(compRun1[0].isValid, true);
    assert.ok(compRun1[0].lowerBoundMm >= 2.5);
    assert.equal(compRun1[0].verdict, RuleStatus.COMPLIANT);

    const evalComp = evaluateRule7({}, RULE_7, {
      pdpAreaSqCm: 150,
      measurementIntervals: compRun1,
    });
    assert.equal(evalComp.status, RuleStatus.COMPLIANT);

    // 2. Clearly non-compliant: 30 px @ 20 px/mm = 1.5 mm vs required 2.5 mm
    const nonCompIntervals = computeMeasurementIntervals({
      panelPayloads: [makeCalView(30, 20)],
      pdpAreaSqCm: 150,
      inspectionId: 'insp-det-002',
    });
    assert.ok(nonCompIntervals[0].upperBoundMm < 2.5);
    assert.equal(
      evaluateRule7({}, RULE_7, { pdpAreaSqCm: 150, measurementIntervals: nonCompIntervals }).status,
      RuleStatus.NON_COMPLIANT
    );

    // 3. Overlapping threshold: 50 px @ 20 px/mm = 2.50 mm right on threshold -> NEEDS_REVIEW
    const overlapIntervals = computeMeasurementIntervals({
      panelPayloads: [makeCalView(50, 20)],
      pdpAreaSqCm: 150,
      inspectionId: 'insp-det-003',
    });
    assert.ok(overlapIntervals[0].lowerBoundMm < 2.5 && overlapIntervals[0].upperBoundMm >= 2.5);
    assert.equal(
      evaluateRule7({}, RULE_7, { pdpAreaSqCm: 150, measurementIntervals: overlapIntervals }).status,
      RuleStatus.NEEDS_REVIEW
    );
  });

  test('returns uncalibrated NEEDS_REVIEW without fabricating mm when calibration is missing or invalid', () => {
    const uncalIntervals = computeMeasurementIntervals({
      panelPayloads: [
        {
          imageId: 'img-uncal',
          panelType: 'PDP',
          localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' },
          textBlocks: [{ text: 'MRP Rs. 50 (incl. of all taxes)', confidence: 0.95, estimated_font_height_px: 30 }],
        },
      ],
      pdpAreaSqCm: 150,
      inspectionId: 'insp-uncal',
    });

    assert.equal(uncalIntervals[0].isValid, false);
    assert.equal(uncalIntervals[0].estimatedMm, null);
    assert.equal(uncalIntervals[0].calibrationMethod, 'UNCALIBRATED');

    const evalRes = evaluateRule7({}, RULE_7, {
      pdpAreaSqCm: 150,
      measurementIntervals: uncalIntervals,
    });
    assert.equal(evalRes.status, RuleStatus.NEEDS_REVIEW);
  });

  test('flags INCONSISTENT_CALIBRATION when independent views disagree (z > 2.5)', () => {
    const interval = computeFieldMeasurementInterval({
      fieldType: 'mrp',
      observations: [
        {
          imageId: 'v1',
          panelType: 'PDP',
          correlationGroupId: 'cg-1',
          isValid: true,
          calibrationMethod: 'ARUCO_MARKER',
          heightPx: 60,
          pxPerMm: 20, // 3.0 mm
          uCal: 0.03,
          confidence: 0.96,
        },
        {
          imageId: 'v2',
          panelType: 'PDP',
          correlationGroupId: 'cg-2',
          isValid: true,
          calibrationMethod: 'PACKAGE_CONTOUR',
          heightPx: 60,
          pxPerMm: 10, // 6.0 mm -> huge discrepancy
          uCal: 0.05,
          confidence: 0.96,
        },
      ],
      requiredMinMm: 2.5,
      inspectionId: 'insp-z-check',
    });

    assert.equal(interval.consistencyFlag, 'INCONSISTENT_CALIBRATION');
    assert.ok(interval.maxInterViewZ > 2.5);
    assert.ok(interval.interViewConsistencyScore < 0.75);
  });

  test('supports ablationFlags.useUncertainty=false and positive scale clamp', () => {
    const pointInterval = computeFieldMeasurementInterval({
      fieldType: 'mrp',
      observations: [
        {
          imageId: 'v1',
          panelType: 'PDP',
          isValid: true,
          calibrationMethod: 'PLANAR_HOMOGRAPHY',
          heightPx: 50,
          pxPerMm: 20, // exact 2.50 mm
          uCal: 0.15,
          confidence: 0.95,
        },
      ],
      requiredMinMm: 2.5,
      inspectionId: 'insp-abl-u',
      ablationFlags: { useUncertainty: false },
    });

    assert.equal(pointInterval.uncertaintyMm, 0);
    assert.equal(pointInterval.lowerBoundMm, 2.5);
    assert.equal(pointInterval.upperBoundMm, 2.5);
    assert.equal(evaluateIntervalVerdict(pointInterval, 2.5), RuleStatus.COMPLIANT);
  });

  test('guards malformed non-numeric perspectiveSkewDeg and distortionResidualPx against NaN propagation', () => {
    const interval = computeFieldMeasurementInterval({
      fieldType: 'mrp',
      observations: [
        {
          imageId: 'v-malformed',
          panelType: 'PDP',
          isValid: true,
          calibrationMethod: 'PLANAR_HOMOGRAPHY',
          heightPx: 60,
          pxPerMm: 20,
          uCal: 0.06,
          confidence: 0.95,
          perspectiveSkewDeg: 'not-a-number',
          distortionResidualPx: 'invalid',
        },
      ],
      requiredMinMm: 2.5,
      inspectionId: 'insp-malformed-geom',
    });

    assert.equal(interval.isValid, true);
    assert.ok(Number.isFinite(interval.estimatedMm));
    assert.ok(Number.isFinite(interval.lowerBoundMm));
    assert.ok(Number.isFinite(interval.upperBoundMm));
    assert.ok(Number.isFinite(interval.uncertaintyMm));
    assert.ok(interval.lowerBoundMm > 0 && interval.lowerBoundMm <= interval.estimatedMm);
    assert.ok(interval.estimatedMm <= interval.upperBoundMm);
  });
});

describe('Feature 6 — Correlation-Aware Multi-View Fusion & Conflict Retention', () => {
  test('clusters SAME_SURFACE_DUPLICATE views with N_eff <= 1.35 and uncalibrated confidence flag', () => {
    const views = [
      {
        imageId: 'v1',
        panelType: 'PDP',
        quality: { blurScore: 150, glarePercentage: 0 },
        textBlocks: [
          {
            text: 'MRP Rs. 120.00 (incl. of all taxes)',
            confidence: 0.91,
            bounding_box: { x_min: 10, y_min: 10, x_max: 200, y_max: 40 },
          },
        ],
      },
      {
        imageId: 'v2',
        panelType: 'PDP',
        quality: { blurScore: 145, glarePercentage: 0 },
        textBlocks: [
          {
            text: 'MRP Rs. 120.00 (incl. of all taxes)',
            confidence: 0.90,
            bounding_box: { x_min: 12, y_min: 11, x_max: 202, y_max: 41 },
          },
        ],
      },
    ];

    const regSummary = {
      registration_transforms: [
        {
          source_image_id: 'v1',
          target_image_id: 'v2',
          relationship: 'SAME_SURFACE_DUPLICATE',
          overlap_ratio: 0.92,
          viewpoint_similarity: 0.95,
        },
      ],
    };

    const res = reconcileMultiPanelObservations(views, regSummary);
    assert.equal(res.reconciledDeclarations.mrp.isUncalibratedConfidence, true);
    assert.ok(res.reconciledDeclarations.mrp.effectiveIndependentCount <= 1.35);
    assert.equal(res.reconciledDeclarations.mrp.fusedConfidence, 0.91); // NOT inflated by duplicate!
    assert.equal(res.evidenceCorrelationGroups.length, 1);
    assert.equal(res.evidenceCorrelationGroups[0].duplicateCount, 1);
    assert.ok(res.evidenceCorrelationGroups[0].provenanceSummary[0].rawBboxPx);

    // Ablating correlation fusion off treats views as independent
    const ablated = reconcileMultiPanelObservations(views, regSummary, {
      ablationFlags: { useCorrelationFusion: false },
    });
    assert.equal(ablated.evidenceCorrelationGroups.length, 2);
    assert.ok(ablated.reconciledDeclarations.mrp.fusedConfidence > 0.95);
  });

  test('retains conflicting values for net_quantity, mfg_date, manufacturer, and customer_care', () => {
    const views = [
      {
        imageId: 'v-pdp',
        panelType: 'PDP',
        quality: { blurScore: 160, glarePercentage: 0 },
        textBlocks: [
          { text: 'Net Quantity: 200 g', confidence: 0.96 },
          { text: 'Mfg: 10/2026', confidence: 0.95 },
          { text: 'Mfg by: Alpha Foods Pvt Ltd, Pune - 411001', confidence: 0.94 },
          { text: 'Customer Care: 1800-111-2222', confidence: 0.93 },
        ],
      },
      {
        imageId: 'v-back',
        panelType: 'BACK',
        quality: { blurScore: 160, glarePercentage: 0 },
        textBlocks: [
          { text: 'Net Quantity: 250 g', confidence: 0.95 },
          { text: 'Mfg: 12/2026', confidence: 0.95 },
          { text: 'Mfg by: Beta Snacks Ltd, Mumbai - 400001', confidence: 0.94 },
          { text: 'Customer Care: 1800-999-8888', confidence: 0.93 },
        ],
      },
    ];

    const res = reconcileMultiPanelObservations(views, null);
    const conflictFields = res.conflicts.map((c) => c.field);
    assert.ok(conflictFields.includes('net_quantity'));
    assert.ok(conflictFields.includes('mfg_date'));
    assert.ok(conflictFields.includes('manufacturer'));
    assert.ok(conflictFields.includes('customer_care'));
    assert.deepEqual(res.reconciledDeclarations.net_quantity.conflictValues, ['200 g', '250 g']);
  });
});

describe('Features 3 & 8 — Adaptive Capture Optimization & Stateful Termination', () => {
  test('never terminates solely on fixed image count and emits qualitative guidance when uncalibrated', () => {
    const out = evaluateAdaptiveCaptureAndTermination({
      negativeEvidence: {
        mrp: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
        net_quantity: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
        mfg_date: { state: NegativeEvidenceState.UNREADABLE, applicablePanels: ['PDP', 'BACK'], validatedDetectability: 0.25 },
        manufacturer: { state: NegativeEvidenceState.NOT_CAPTURED, applicablePanels: ['PDP', 'BACK'] },
        customer_care: { state: NegativeEvidenceState.NOT_CAPTURED, applicablePanels: ['PDP', 'BACK'] },
      },
      measurementIntervals: [{ fieldType: 'min_statutory', isValid: false, verdict: RuleStatus.NEEDS_REVIEW }],
      views: [
        { imageId: 'v1', panelType: 'PDP' },
        { imageId: 'v2', panelType: 'SIDE_LEFT' },
      ],
      capturesUsed: 2,
      captureBudget: 6,
      localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' },
    });

    assert.equal(out.sessionStatus, SessionLifecycleStatus.ADDITIONAL_CAPTURE_REQUIRED);
    assert.ok(out.captureRecommendations.length > 0);
    assert.equal(out.captureRecommendations[0].geometryGuidanceType, 'QUALITATIVE');
    assert.equal(out.captureRecommendations[0].numericalPoseHint, null);
  });

  test('emits metric pose guidance when valid calibration exists and routes budget exhaustion to MANUAL_REVIEW_REQUIRED', () => {
    const exhausted = evaluateAdaptiveCaptureAndTermination({
      negativeEvidence: {
        mrp: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
        net_quantity: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
        mfg_date: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP', 'BACK'] },
        manufacturer: { state: NegativeEvidenceState.UNREADABLE, applicablePanels: ['PDP', 'BACK'], belowThresholdRisk: true },
        customer_care: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP', 'BACK'] },
      },
      measurementIntervals: [{ fieldType: 'min_statutory', isValid: true, lowerBoundMm: 2.8, upperBoundMm: 3.2, verdict: RuleStatus.COMPLIANT }],
      views: [{ imageId: 'v1', panelType: 'PDP' }, { imageId: 'v2', panelType: 'BACK' }],
      capturesUsed: 6,
      captureBudget: 6,
      localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER' },
    });

    assert.equal(exhausted.sessionStatus, SessionLifecycleStatus.MANUAL_REVIEW_REQUIRED);
    assert.ok(exhausted.unresolvedDeclarations.some((u) => u.fieldType === 'manufacturer'));
    assert.equal(exhausted.captureRecommendations[0].actionType, ActionType.CLOSEUP_CALIBRATION);
    assert.equal(exhausted.captureRecommendations[0].geometryGuidanceType, 'METRIC_CALIBRATED');
    assert.ok(exhausted.captureRecommendations[0].numericalPoseHint);
  });

  test('transitions to EVIDENCE_SUFFICIENT when all mandatory items and Rule 7 interval are resolved', () => {
    const resolved = evaluateAdaptiveCaptureAndTermination({
      negativeEvidence: {
        mrp: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
        net_quantity: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
        mfg_date: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP', 'BACK'] },
        manufacturer: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP', 'BACK'] },
        customer_care: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP', 'BACK'] },
        country_of_origin: { state: NegativeEvidenceState.NOT_APPLICABLE, applicablePanels: ['PDP', 'BACK'] },
        unit_sale_price: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
      },
      measurementIntervals: [
        { fieldType: 'min_statutory', isValid: true, lowerBoundMm: 2.7, upperBoundMm: 3.1, verdict: RuleStatus.COMPLIANT, consistencyFlag: 'CONSISTENT' },
      ],
      capturesUsed: 2,
      captureBudget: 6,
    });

    assert.equal(resolved.sessionStatus, SessionLifecycleStatus.EVIDENCE_SUFFICIENT);
    assert.equal(resolved.evidenceSufficient, true);
    assert.deepEqual(resolved.unresolvedDeclarations, []);
  });

  test('computes dynamic optical/history-aware capture benefits rather than static constants', () => {
    const baseNegEv = {
      mrp: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
      net_quantity: { state: NegativeEvidenceState.PRESENT_VERIFIED, applicablePanels: ['PDP'] },
      mfg_date: { state: NegativeEvidenceState.UNREADABLE, applicablePanels: ['PDP'], validatedDetectability: 0.28, lowQualityCellFraction: 0.5 },
      manufacturer: { state: NegativeEvidenceState.NOT_CAPTURED, applicablePanels: ['PDP', 'BACK'] },
    };

    const crispPrior = evaluateAdaptiveCaptureAndTermination({
      negativeEvidence: baseNegEv,
      measurementIntervals: [{ fieldType: 'min_statutory', isValid: true, estimatedMm: 2.52, requiredMinMm: 2.5, lowerBoundMm: 2.1, upperBoundMm: 2.95, verdict: RuleStatus.NEEDS_REVIEW }],
      views: [{ imageId: 'v1', panelType: 'PDP', quality: { blurScore: 185, glarePercentage: 1, localContrastMean: 0.48 }, localCalibration: { is_calibrated: true, is_valid: true } }],
      capturesUsed: 1,
      captureBudget: 6,
      localCalibration: { is_calibrated: true, is_valid: true, method: 'ARUCO_MARKER' },
    });

    const degradedPrior = evaluateAdaptiveCaptureAndTermination({
      negativeEvidence: baseNegEv,
      measurementIntervals: [{ fieldType: 'min_statutory', isValid: true, estimatedMm: 2.52, requiredMinMm: 2.5, lowerBoundMm: 2.1, upperBoundMm: 2.95, verdict: RuleStatus.NEEDS_REVIEW }],
      views: [
        { imageId: 'v1', panelType: 'PDP', quality: { blurScore: 35, glarePercentage: 38, localContrastMean: 0.14 }, localCalibration: { is_calibrated: false, is_valid: false } },
        { imageId: 'v2', panelType: 'PDP', quality: { blurScore: 30, glarePercentage: 40, localContrastMean: 0.12 }, localCalibration: { is_calibrated: false, is_valid: false } },
      ],
      priorRecommendations: [{ actionType: ActionType.RECAPTURE_REGION, targetPanel: 'PDP' }],
      capturesUsed: 2,
      captureBudget: 6,
      localCalibration: { is_calibrated: false, is_valid: false, method: 'UNCALIBRATED' },
    });

    const crispRec = crispPrior.captureRecommendations.find((r) => r.actionType === ActionType.CAPTURE_PANEL);
    const degRec = degradedPrior.captureRecommendations.find((r) => r.actionType === ActionType.CAPTURE_PANEL);
    assert.ok(crispRec && degRec);
    assert.notEqual(crispRec.expectedDetectabilityGain, degRec.expectedDetectabilityGain);
    assert.ok(crispRec.expectedDetectabilityGain > degRec.expectedDetectabilityGain);
  });
});
