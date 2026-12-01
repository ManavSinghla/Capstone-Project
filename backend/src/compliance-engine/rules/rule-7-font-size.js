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
 * NOTE: Verifying measured font height in millimetres from a photograph
 * requires accurate pixels-per-mm calibration. Without calibrated measurement,
 * this rule MUST return NEEDS_REVIEW and never fabricate a verdict.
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

/**
 * @param {Object} declarations
 * @param {Object} ruleVersion
 * @param {Object} context
 * @param {number|null} context.pdpAreaSqCm
 * @param {number|null} context.minObservedFontHeightMm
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
