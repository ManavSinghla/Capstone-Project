/**
 * rule-6-2-customer-care.js — Rule 6(2): Consumer care contact details
 *
 * Legal Basis: Rule 6(2) of the Legal Metrology (Packaged Commodities)
 * Rules, 2011 (amended by GSR 779(E) 2021).
 * Provisional: NO (verified)
 */

import { RuleStatus, MIN_CONFIDENCE_THRESHOLD } from '../types.js';
import { isConfident } from '../normalizer.js';

export const RULE_CODE = 'RULE_6_2_CUSTOMER_CARE';
const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function evaluate(declarations, ruleVersion) {
  if (ruleVersion.isProvisional) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation: 'Provisional rule awaiting verification.',
      evidenceSnippet: null,
      metadata: { provisional: true },
    };
  }

  const care = declarations['customer_care'];

  if (!care) {
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        'No consumer care contact details were detected on the package. ' +
        'Rule 6(2) mandates the name, address, telephone number, and email address (if available) for consumer grievance redressal.',
      evidenceSnippet: null,
      metadata: { found: false },
    };
  }

  if (!isConfident(care)) {
    return {
      status: RuleStatus.NEEDS_REVIEW,
      explanation:
        `Consumer care text was detected ("${care.rawText || ''}") but confidence ` +
        `(${((care.confidence || 0) * 100).toFixed(1)}%) is below ${MIN_CONFIDENCE_THRESHOLD * 100}%.`,
      evidenceSnippet: care.rawText || null,
      metadata: { confidence: care.confidence },
    };
  }

  const { phone, email, address } = care.normalizedValue || {};
  const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  const cleanAddress = typeof address === 'string' ? address.trim() : '';

  const validPhone = cleanPhone.replace(/\D/g, '').length >= 7 ? cleanPhone : null;
  const validEmail = BASIC_EMAIL_REGEX.test(cleanEmail) ? cleanEmail : null;
  const validAddress = cleanAddress.length >= 4 ? cleanAddress : null;

  if (!validPhone && !validEmail && !validAddress) {
    return {
      status: RuleStatus.NON_COMPLIANT,
      explanation:
        'Consumer care declaration found but no valid telephone number, email address, or contact address could be verified.',
      evidenceSnippet: care.rawText || null,
      metadata: { found: false },
    };
  }

  const contactMethods = [];
  if (validPhone) contactMethods.push(`Phone: ${validPhone}`);
  if (validEmail) contactMethods.push(`Email: ${validEmail}`);
  if (validAddress && contactMethods.length === 0) contactMethods.push(`Address: ${validAddress}`);

  return {
    status: RuleStatus.COMPLIANT,
    explanation:
      `Consumer care contact verified (${contactMethods.join(', ')}). Satisfies Rule 6(2).`,
    evidenceSnippet: care.rawText || null,
    metadata: { phone: validPhone, email: validEmail, address: validAddress },
  };
}
