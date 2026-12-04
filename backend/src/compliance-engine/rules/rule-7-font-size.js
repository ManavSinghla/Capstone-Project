/**
 * rule-7-font-size.js — Rule 7 + Table-I: Minimum font height vs PDP area
 *
 * Legal Basis: Rule 7 of the Legal Metrology (Packaged Commodities) Rules, 2011.
 * Gazette: GSR 830(E), 3 September 2011.
 * Provisional: NO (verified)
 *
 * Table-I Minimum Heights (normal label — not blown/embossed):
 *   PDP area <= 50 cm²       -> 1.0 mm
 *   50 < area <= 100 cm²     -> 1.5 mm
 *   100 < area <= 500 cm²    -> 2.5 mm
 *   500 < area <= 2500 cm²   -> 4.0 mm
 *   area > 2500 cm²          -> 6.0 mm
 *
 * Interval Decision Rule (Feature 5):
 *   - !isValid || estimatedMm == null -> NEEDS_REVIEW
 *   - lowerBoundMm >= requiredMm      -> COMPLIANT
 *   - upperBoundMm < requiredMm       -> NON_COMPLIANT
 *   - interval overlaps threshold     -> NEEDS_REVIEW
 *
 * Preserves legacy scalar minObservedFontHeightMm behavior when no measurementInterval is supplied.
 */

import { RuleStatus } from '../types.js';

export const RULE_CODE = 'RULE_7_FONT_SIZE';

/** Table-I lookup — verified against Rule 7 gazette text */
const TABLE_I = [
  { maxArea: 50,       minHeightMm: 1.0 },
  { maxArea: 100,      minHeightMm: 1.5 },
  { maxArea: 500,      minHeightMm: 2.5 },
  { maxArea: 2500,     minHeightMm: 4.0 },
  { maxArea: Infinity, minHeightMm: 6.0 },
];

/**
 * Returns the minimum required font height in mm for a given PDP area.
 * @param {number} pdpAreaSqCm
 * @returns {number} mm
 */
export function requiredMinFontHeightMm(pdpAreaSqCm) {
  const tier = TABLE_I.find((t) => pdpAreaSqCm <= t.maxArea);
  return tier ? tier.minHeightMm : 6.0;
}

function selectMeasurementInterval(context = {}) {
  if (context.measurementInterval && typeof context.measurementInterval === 'object') {
    return context.measurementInterval;
  }
  if (Array.isArray(context.measurementIntervals) && context.measurementIntervals.length > 0) {
    return (
      context.measurementIntervals.find((m) => m.fieldType === 'min_statutory') ||
      context.measurementIntervals.find((m) => m.ruleCode === RULE_CODE) ||
      context.measurementIntervals[0]
    );
  }
  return null;
}

/**
 * @param {Object} declarations
 * @param {Object} ruleVersion
 * @param {Object} context
 * @param {number|null} context.pdpAreaSqCm
 * @param {number|null} context.minObservedFontHeightMm
 * @param {Object|null} [context.measurementInterval]
 * @param {Array|null} [context.measurementIntervals]
 * @returns {{ status: string, explanation: string, evidenceSnippet: string|null, metadata: Object }}
 */
export function evaluate(declarations, ruleVersion, context = {}) {
  if (ruleVersion.isProvisional) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation: 'Rule is marked provisional. Administrator verification required.',
      evidenceSnippet: null,
      metadata: { provisional: true, measurementStatus: 'UNAVAILABLE' },
    };
  }

  const { pdpAreaSqCm, minObservedFontHeightMm, fontCalibration = null } = context;

  if (typeof pdpAreaSqCm !== 'number' || !Number.isFinite(pdpAreaSqCm) || pdpAreaSqCm <= 0) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        'PDP area could not be computed. Enter valid positive package dimensions to determine the required Table-I minimum font height.',
      evidenceSnippet: 'Required font height: unavailable (valid dimensions required)',
      metadata: {
        pdpAreaSqCm: null,
        requiredMm: null,
        observedMm: null,
        measurementStatus: 'UNAVAILABLE',
      },
    };
  }

  const requiredMm = requiredMinFontHeightMm(pdpAreaSqCm);
  const interval = selectMeasurementInterval(context);

  // Interval-aware Rule 7 evaluation (Feature 5)
  if (interval) {
    const hasValidInterval =
      Boolean(interval.isValid) &&
      typeof interval.estimatedMm === 'number' &&
      Number.isFinite(interval.estimatedMm) &&
      typeof interval.lowerBoundMm === 'number' &&
      Number.isFinite(interval.lowerBoundMm) &&
      typeof interval.upperBoundMm === 'number' &&
      Number.isFinite(interval.upperBoundMm);

    if (!hasValidInterval) {
      return {
        status: RuleStatus.NEEDS_REVIEW,
        explanation:
          `PDP area is ${pdpAreaSqCm.toFixed(2)} cm². Required minimum font height (Table-I): ${requiredMm.toFixed(1)} mm. ` +
          'Measured font height interval is unavailable or uncalibrated; manual physical measurement required.',
        evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm (PDP ${pdpAreaSqCm.toFixed(2)} cm²) | Measured: uncalibrated`,
        metadata: {
          pdpAreaSqCm,
          requiredMm,
          observedMm: null,
          lowerBoundMm: null,
          upperBoundMm: null,
          uncertaintyMm: null,
          calibrationMethod: interval.calibrationMethod || 'UNCALIBRATED',
          consistencyFlag: interval.consistencyFlag || 'UNCALIBRATED',
          interViewConsistencyScore: interval.interViewConsistencyScore ?? null,
          measurementStatus: 'UNAVAILABLE',
        },
      };
    }

    const {
      estimatedMm,
      lowerBoundMm,
      upperBoundMm,
      uncertaintyMm,
      calibrationMethod,
      interViewConsistencyScore,
      consistencyFlag,
    } = interval;

    const intervalStr = `${estimatedMm.toFixed(2)} mm (95% CI [${lowerBoundMm.toFixed(2)}, ${upperBoundMm.toFixed(2)}] mm)`;
    const consistencyNote =
      consistencyFlag === 'INCONSISTENT_CALIBRATION'
        ? ` Warning: inter-view calibration discrepancy flagged (score ${interViewConsistencyScore}).`
        : '';

    const sharedMeta = {
      pdpAreaSqCm,
      requiredMm,
      observedMm: estimatedMm,
      lowerBoundMm,
      upperBoundMm,
      uncertaintyMm,
      calibrationMethod: calibrationMethod || 'PACKAGE_CONTOUR',
      interViewConsistencyScore: interViewConsistencyScore ?? null,
      consistencyFlag: consistencyFlag || 'CONSISTENT',
      measurementStatus: 'MEASURED_INTERVAL',
    };

    if (lowerBoundMm >= requiredMm) {
      return {
        status: RuleStatus.COMPLIANT,
        explanation:
          `PDP area ${pdpAreaSqCm.toFixed(2)} cm² — required minimum: ${requiredMm.toFixed(1)} mm; ` +
          `measured minimum: ${intervalStr} via ${sharedMeta.calibrationMethod}. Lower bound >= ${requiredMm.toFixed(1)} mm; passes Rule 7.${consistencyNote}`,
        evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm | 95% CI: [${lowerBoundMm.toFixed(2)}, ${upperBoundMm.toFixed(2)}] mm`,
        metadata: sharedMeta,
      };
    }

    if (upperBoundMm < requiredMm) {
      return {
        status: RuleStatus.NON_COMPLIANT,
        explanation:
          `PDP area ${pdpAreaSqCm.toFixed(2)} cm² requires >= ${requiredMm.toFixed(1)} mm (Table-I). ` +
          `Measured minimum: ${intervalStr} via ${sharedMeta.calibrationMethod}. Upper bound < ${requiredMm.toFixed(1)} mm; fails Rule 7.${consistencyNote}`,
        evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm | 95% CI: [${lowerBoundMm.toFixed(2)}, ${upperBoundMm.toFixed(2)}] mm`,
        metadata: sharedMeta,
      };
    }

    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        `PDP area ${pdpAreaSqCm.toFixed(2)} cm² requires >= ${requiredMm.toFixed(1)} mm (Table-I). ` +
        `Measured uncertainty interval ${intervalStr} overlaps the ${requiredMm.toFixed(1)} mm statutory threshold; manual verification required.${consistencyNote}`,
      evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm | 95% CI: [${lowerBoundMm.toFixed(2)}, ${upperBoundMm.toFixed(2)}] mm (overlaps threshold)`,
      metadata: sharedMeta,
    };
  }

  // Legacy scalar path (100% preserved for existing tests & non-interval callers)
  const hasValidMeasurement =
    typeof minObservedFontHeightMm === 'number' &&
    Number.isFinite(minObservedFontHeightMm) &&
    minObservedFontHeightMm > 0;

  if (!hasValidMeasurement) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        `PDP area is ${pdpAreaSqCm.toFixed(2)} cm². Required minimum font height (Table-I): ${requiredMm.toFixed(1)} mm. ` +
        'Measured font height: unavailable (optical scale calibration from image is not verified). ' +
        'Manual physical measurement required before marking compliant or non-compliant.',
      evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm (PDP ${pdpAreaSqCm.toFixed(2)} cm²) | Measured: unavailable`,
      metadata: {
        pdpAreaSqCm,
        requiredMm,
        observedMm: null,
        measurementStatus: 'UNAVAILABLE',
      },
    };
  }

  if (minObservedFontHeightMm < requiredMm) {
    const calNote = fontCalibration?.calibration_method
      ? ` [Calibrated via ${fontCalibration.calibration_method} @ ${fontCalibration.pixels_per_mm} px/mm]`
      : '';
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        `PDP area ${pdpAreaSqCm.toFixed(2)} cm² requires minimum font height of ${requiredMm.toFixed(1)} mm (Table-I). ` +
        `Measured minimum height: ${minObservedFontHeightMm.toFixed(2)} mm.${calNote} Fails Rule 7.`,
      evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm | Measured: ${minObservedFontHeightMm.toFixed(2)} mm`,
      metadata: {
        pdpAreaSqCm,
        requiredMm,
        observedMm: minObservedFontHeightMm,
        measurementStatus: 'MEASURED',
        calibrationMethod: fontCalibration?.calibration_method || 'MANUAL',
        pixelsPerMm: fontCalibration?.pixels_per_mm || null,
      },
    };
  }

  const calNote = fontCalibration?.calibration_method
    ? ` [Calibrated via ${fontCalibration.calibration_method} @ ${fontCalibration.pixels_per_mm} px/mm]`
    : '';
  return {
    status: RuleStatus.COMPLIANT,
    explanation:
      `PDP area ${pdpAreaSqCm.toFixed(2)} cm² — required minimum: ${requiredMm.toFixed(1)} mm; ` +
      `measured minimum: ${minObservedFontHeightMm.toFixed(2)} mm.${calNote} Passes Rule 7 Table-I.`,
    evidenceSnippet: `Required: >= ${requiredMm.toFixed(1)} mm | Measured: ${minObservedFontHeightMm.toFixed(2)} mm`,
    metadata: {
      pdpAreaSqCm,
      requiredMm,
      observedMm: minObservedFontHeightMm,
      measurementStatus: 'MEASURED',
      calibrationMethod: fontCalibration?.calibration_method || 'MANUAL',
      pixelsPerMm: fontCalibration?.pixels_per_mm || null,
    },
  };
}
