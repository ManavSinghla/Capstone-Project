/**
 * rule-6-1-aa-origin.js — Rule 6(1)(aa): Country of origin
 *
 * Legal Basis: Rule 6(1)(aa) of the Legal Metrology (Packaged Commodities)
 * Rules, 2011. Gazette: GSR 830(E), 3 September 2011.
 * Provisional: NO (verified)
 *
 * Checks:
 * 1. If Country of Origin is declared, verify confidence and non-empty country.
 * 2. If manufacturer/packer indicates "imported by", Country of Origin is mandatory -> NON_COMPLIANT if missing.
 * 3. If verified Indian domestic manufacturer (address/PIN) and not imported -> NOT_APPLICABLE.
 * 4. If manufacturer/importer status is missing or unverified -> NEEDS_REVIEW (do not assume domestic).
 */

import { RuleStatus, MIN_CONFIDENCE_THRESHOLD } from '../types.js';
import { isConfident } from '../normalizer.js';

export const RULE_CODE = 'RULE_6_1_AA_ORIGIN';

export function evaluate(declarations, ruleVersion) {
  if (ruleVersion.isProvisional) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation: 'Provisional rule awaiting verification.',
      evidenceSnippet: null,
      metadata: { provisional: true },
    };
  }

  const origin = declarations['country_of_origin'];
  const mfg = declarations['manufacturer'];

  if (origin) {
    if (!isConfident(origin)) {
      return {
        status: RuleStatus.NEEDS_REVIEW,
        explanation:
          `Country of origin was detected ("${origin.rawText || ''}") but OCR confidence ` +
          `(${((origin.confidence || 0) * 100).toFixed(1)}%) is below ${MIN_CONFIDENCE_THRESHOLD * 100}%.`,
        evidenceSnippet: origin.rawText || null,
        metadata: { confidence: origin.confidence },
      };
    }

    const country = String(origin.normalizedValue?.country || '').trim();
    if (!country) {
      return {
        status: RuleStatus.NEEDS_REVIEW,
        explanation: 'Country of origin field is blank. Please specify the country name.',
        evidenceSnippet: origin.rawText || null,
        metadata: { country: null },
      };
    }

    return {
      status: RuleStatus.COMPLIANT,
      explanation:
        `Country of origin declared as "${country}". Satisfies Rule 6(1)(aa).`,
      evidenceSnippet: origin.rawText || null,
      metadata: { country },
    };
  }

  const mfgVal = mfg?.normalizedValue || {};

  // Importer declaration mandates Country of Origin
  if (mfg && mfgVal.role === 'importer') {
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        'Commodity has an importer declaration but no "Country of Origin" statement was found. ' +
        'Rule 6(1)(aa) mandates country of origin on all imported packages.',
      evidenceSnippet: mfg.rawText || null,
      metadata: { isImported: true, originDeclared: false },
    };
  }

  // Verified domestic Indian manufacturer -> Rule 6(1)(aa) for imports is Not Applicable
  if (mfg && isConfident(mfg) && (mfgVal.pincode || mfgVal.state)) {
    return {
      status: RuleStatus.NOT_APPLICABLE,
      explanation:
        'Domestic Indian manufacturer address verified; Rule 6(1)(aa) country-of-origin mandate applies to imported goods.',
      evidenceSnippet: mfg.rawText || null,
      metadata: { isDomestic: true },
    };
  }

  // Without either origin or a verified Indian manufacturer address, do not assume domestic
  return {
    status: RuleStatus.NEEDS_REVIEW,
    explanation:
      'Country of origin was not detected and domestic origin cannot be confirmed because a verified Indian manufacturer address is missing.',
    evidenceSnippet: mfg ? mfg.rawText || null : null,
    metadata: { isDomestic: null, originDeclared: false },
  };
}
