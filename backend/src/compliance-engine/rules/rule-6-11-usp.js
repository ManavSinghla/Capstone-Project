/**
 * rule-6-11-usp.js — Rule 6(11): Unit Sale Price declaration
 *
 * Legal Basis: Rule 6(11) of the Legal Metrology (Packaged Commodities) Rules,
 * 2011 as amended by LM(PC) Amendment Rules, 2021 (GSR 779(E)) and 2022 (GSR 247(E)).
 * Provisional: YES — exemption boundary conditions and exact commencement date
 * require confirmation against official gazette text.
 *
 * Checks (when not provisional):
 * 1. USP is declared alongside MRP on the PDP.
 * 2. Base unit matches net quantity bracket (g/kg, ml/l, cm/m, per number).
 * 3. Declared USP rounded to 2 decimal places matches MRP / converted_net_quantity.
 * 4. OCR confidence meets the threshold.
 */

import { RuleStatus, MIN_CONFIDENCE_THRESHOLD } from '../types.js';
import { isConfident } from '../normalizer.js';

export const RULE_CODE = 'RULE_6_11_USP';

/**
 * Determine the expected USP base unit given net quantity magnitude and unit.
 * @param {number} magnitude
 * @param {string} unit
 * @returns {string} Expected base unit symbol
 */
function expectedBaseUnit(magnitude, unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'g')   return magnitude < 1000 ? 'g' : 'kg';
  if (u === 'kg')  return magnitude >= 1 ? 'kg' : 'g';
  if (u === 'ml')  return magnitude < 1000 ? 'ml' : 'l';
  if (u === 'l')   return magnitude >= 1 ? 'l' : 'ml';
  if (u === 'cm')  return magnitude < 100 ? 'cm' : 'm';
  if (u === 'm')   return magnitude >= 1 ? 'm' : 'cm';
  return 'number';
}

/**
 * Convert a net quantity into the target USP base unit.
 * Fixes unit conversion so e.g. 2 kg -> 2 (for per kg), 1500 g -> 1.5 (for per kg).
 */
function convertQtyToBaseUnit(magnitude, qtyUnit, targetUnit) {
  const q = String(qtyUnit || '').toLowerCase();
  const t = String(targetUnit || '').toLowerCase();
  if (!magnitude || magnitude <= 0) return null;
  if (q === t) return magnitude;
  if (q === 'g' && t === 'kg') return magnitude / 1000;
  if (q === 'kg' && t === 'g') return magnitude * 1000;
  if (q === 'ml' && t === 'l') return magnitude / 1000;
  if (q === 'l' && t === 'ml') return magnitude * 1000;
  if (q === 'cm' && t === 'm') return magnitude / 100;
  if (q === 'm' && t === 'cm') return magnitude * 100;
  return magnitude;
}

/**
 * Compute expected USP in the target base unit, rounded to 2 decimal places.
 */
function calculateExpectedUsp(mrpAmount, qtyMagnitude, qtyUnit, targetBaseUnit) {
  const target = targetBaseUnit || expectedBaseUnit(qtyMagnitude, qtyUnit);
  const convertedQty = convertQtyToBaseUnit(qtyMagnitude, qtyUnit, target);
  if (!mrpAmount || !convertedQty || convertedQty <= 0) return null;
  const raw = mrpAmount / convertedQty;
  return { raw, rounded: Math.round(raw * 100) / 100, targetUnit: target };
}

/**
 * @param {Object} declarations - Output of normalizeDeclarations()
 * @param {Object} ruleVersion  - RuleVersion record from DB
 * @returns {{ status: string, explanation: string, evidenceSnippet: string|null, metadata: Object }}
 */
export function evaluate(declarations, ruleVersion) {
  const usp = declarations['unit_sale_price'];
  const mrp = declarations['mrp'];
  const qty = declarations['net_quantity'];

  // Provisional safety gate: NEVER emit NON_COMPLIANT (or definitive COMPLIANT)
  // while ruleVersion.isProvisional is true.
  if (ruleVersion.isProvisional) {
    const snippet = usp ? usp.rawText || null : null;
    const advisory = usp
      ? `Detected USP "${usp.rawText || ''}". `
      : 'No USP declaration detected. ';
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        advisory +
        'Rule 6(11) (Unit Sale Price) is marked provisional pending verification ' +
        'of exemption boundaries and commencement date against official gazette text. ' +
        'Manual review required.',
      evidenceSnippet: snippet,
      metadata: { provisional: true, found: Boolean(usp) },
    };
  }

  if (!usp) {
    // Missing USP — check if exempt (MRP == USP for 1 base unit)
    const mrpVal = mrp?.normalizedValue || {};
    const qtyVal = qty?.normalizedValue || {};
    if (mrp && qty && isConfident(mrp) && isConfident(qty) && mrpVal.amount > 0 && qtyVal.magnitude > 0) {
      const calc = calculateExpectedUsp(mrpVal.amount, qtyVal.magnitude, qtyVal.unit);
      if (calc !== null && Math.abs(calc.rounded - mrpVal.amount) < 0.005) {
        return {
          status: RuleStatus.COMPLIANT,
          explanation:
            'Unit Sale Price equals MRP (single base unit package). ' +
            'Declaration is exempt under the proviso to Rule 6(11).',
          evidenceSnippet: null,
          metadata: { exempt: true, reason: 'mrp_equals_usp' },
        };
      }
    }
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        'No Unit Sale Price declaration detected. Rule 6(11) requires USP ' +
        'to be declared on the PDP alongside MRP for non-exempt commodities.',
      evidenceSnippet: null,
      metadata: { found: false },
    };
  }

  if (!isConfident(usp)) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        `USP text detected ("${usp.rawText || ''}") but OCR confidence ` +
        `(${((usp.confidence || 0) * 100).toFixed(1)}%) is below threshold. Manual verification required.`,
      evidenceSnippet: usp.rawText || null,
      metadata: { confidence: usp.confidence },
    };
  }

  const { amount: declaredUsp, baseUnit } = usp.normalizedValue || {};
  if (typeof declaredUsp !== 'number' || Number.isNaN(declaredUsp) || declaredUsp <= 0 || !baseUnit) {
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation: 'USP amount or base unit is invalid or could not be parsed.',
      evidenceSnippet: usp.rawText || null,
      metadata: { declaredUsp: declaredUsp ?? null, baseUnit: baseUnit ?? null },
    };
  }

  // Validate base unit and arithmetic against net quantity + MRP
  const qtyVal = qty?.normalizedValue || {};
  if (qty && isConfident(qty) && qtyVal.magnitude > 0 && qtyVal.unit) {
    const expected = expectedBaseUnit(qtyVal.magnitude, qtyVal.unit);
    if (expected !== String(baseUnit).toLowerCase()) {
      return {
        status: RuleStatus.NON_COMPLIANT,
        explanation:
          `USP base unit "${baseUnit}" does not match the required unit "${expected}" ` +
          `for net quantity ${qtyVal.magnitude}${qtyVal.unit}. ` +
          'Rule 6(11) specifies exact base unit thresholds.',
        evidenceSnippet: usp.rawText || null,
        metadata: {
          declaredBaseUnit: baseUnit,
          expectedBaseUnit: expected,
          qtyMagnitude: qtyVal.magnitude,
          qtyUnit: qtyVal.unit,
        },
      };
    }

    const mrpVal = mrp?.normalizedValue || {};
    if (mrp && isConfident(mrp) && mrpVal.amount > 0) {
      const calc = calculateExpectedUsp(mrpVal.amount, qtyVal.magnitude, qtyVal.unit, expected);
      if (calc) {
        const isMatch =
          Math.abs(declaredUsp - calc.raw) < 0.005 ||
          Math.abs(declaredUsp - calc.rounded) <= 0.01;

        if (!isMatch) {
          return {
            status: RuleStatus.NON_COMPLIANT,
            explanation:
              `Declared USP (₹${declaredUsp}/${baseUnit}) does not match calculated value ` +
              `(₹${mrpVal.amount} for ${qtyVal.magnitude}${qtyVal.unit} = ₹${calc.rounded.toFixed(2)}/${expected}). ` +
              'Discrepancy exceeds rounding tolerance.',
            evidenceSnippet: usp.rawText || null,
            metadata: {
              declaredUsp,
              expectedUsp: calc.rounded,
              mrpAmt: mrpVal.amount,
              qtyMagnitude: qtyVal.magnitude,
              qtyUnit: qtyVal.unit,
            },
          };
        }
      }
    }
  }

  return {
    status: RuleStatus.COMPLIANT,
    explanation:
      `Unit Sale Price declared as ₹${declaredUsp}/${baseUnit}. Passes Rule 6(11).`,
    evidenceSnippet: usp.rawText || null,
    metadata: { declaredUsp, baseUnit },
  };
}
