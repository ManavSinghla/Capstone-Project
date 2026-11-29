/**
 * rule-6-1-a-manufacturer.js — Rule 6(1)(a): Name and complete address of manufacturer/packer
 *
 * Legal Basis: Rule 6(1)(a) of the Legal Metrology (Packaged Commodities)
 * Rules, 2011. Gazette: GSR 830(E), 3 September 2011.
 * Provisional: NO (verified)
 */

import { RuleStatus, MIN_CONFIDENCE_THRESHOLD } from '../types.js';
import { isConfident } from '../normalizer.js';

export const RULE_CODE = 'RULE_6_1_A_MANUFACTURER';
const PINCODE_FORMAT = /^[1-9][0-9]{5}$/;

export function evaluate(declarations, ruleVersion) {
  if (ruleVersion.isProvisional) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation: 'Provisional rule awaiting gazette notification verification.',
      evidenceSnippet: null,
      metadata: { provisional: true },
    };
  }

  const mfg = declarations['manufacturer'];

  if (!mfg) {
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        'No manufacturer or packer name and address declaration was detected on the package. ' +
        'Rule 6(1)(a) requires the name and complete postal address of the manufacturer, packer, or importer.',
      evidenceSnippet: null,
      metadata: { found: false },
    };
  }

  if (!isConfident(mfg)) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        `Manufacturer text was detected ("${(mfg.rawText || '').slice(0, 80)}") but OCR confidence ` +
        `(${((mfg.confidence || 0) * 100).toFixed(1)}%) is below the ${MIN_CONFIDENCE_THRESHOLD * 100}% threshold. ` +
        'Manual inspection required.',
      evidenceSnippet: mfg.rawText || null,
      metadata: { confidence: mfg.confidence, found: true },
    };
  }

  const { name, address, pincode } = mfg.normalizedValue || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanAddress = typeof address === 'string' ? address.trim() : '';
  const cleanPin = typeof pincode === 'string' ? pincode.replace(/\s/g, '') : '';

  if (!cleanName || !cleanAddress) {
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        'Manufacturer/packer name or complete postal address is missing or blank. ' +
        'Rule 6(1)(a) requires both entity name and complete postal address.',
      evidenceSnippet: mfg.rawText || null,
      metadata: { name: cleanName || null, address: cleanAddress || null, pincode: cleanPin || null },
    };
  }

  if (!PINCODE_FORMAT.test(cleanPin)) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        `Manufacturer declaration found ("${cleanName}") but a valid 6-digit Indian postal PIN code is missing. ` +
        'Rule 6(1)(a) requires a complete postal address for traceability.',
      evidenceSnippet: mfg.rawText || null,
      metadata: { name: cleanName, address: cleanAddress, pincode: cleanPin || null },
    };
  }

  return {
    status: RuleStatus.COMPLIANT,
    explanation:
      `Complete manufacturer/packer declaration verified: "${cleanName}", PIN Code: ${cleanPin}. ` +
      'Satisfies Rule 6(1)(a).',
    evidenceSnippet: mfg.rawText || null,
    metadata: { name: cleanName, address: cleanAddress, pincode: cleanPin },
  };
}
