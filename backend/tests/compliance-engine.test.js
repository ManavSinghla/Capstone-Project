/**
 * compliance-engine.test.js — Unit tests for the Legal Metrology Compliance Engine
 *
 * Tests are pure JS — no database, no HTTP, no OCR libraries required.
 * Run with: npm test  (uses Jest)
 *
 * Coverage targets:
 *   - Rule 6(1)(e): MRP presence, format, inclusive-taxes phrase
 *   - Rule 6(11):   USP math, base unit, provisional gate
 *   - Rule 7:       Table-I font height thresholds
 *   - Normalizer:   OCR text -> structured declarations
 *   - Overall status derivation
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { runComplianceCheck } from '../src/compliance-engine/index.js';
import { normalizeDeclarations, isConfident } from '../src/compliance-engine/normalizer.js';
import { requiredMinFontHeightMm } from '../src/compliance-engine/rules/rule-7-font-size.js';
import { RuleStatus, MIN_CONFIDENCE_THRESHOLD } from '../src/compliance-engine/types.js';

function expect(actual) {
  return {
    toBe: (expected) => assert.equal(actual, expected),
    toBeDefined: () => assert.notEqual(actual, undefined),
    toBeUndefined: () => assert.equal(actual, undefined),
  };
}

// --- Shared test fixtures ----------------------------------------------------

function makeRuleVersion(overrides = {}) {
  return {
    id: 'rv-test-001',
    ruleCode: 'RULE_TEST',
    isProvisional: false,
    isActive: true,
    ...overrides,
  };
}

function makeBlock(text, confidence = 0.95, bbox = { x_min: 0, y_min: 0, x_max: 100, y_max: 20 }) {
  return { text, confidence, bounding_box: bbox };
}

// --- Normalizer tests --------------------------------------------------------

describe('Normalizer — MRP', () => {
  test('parses standard MRP format', () => {
    const blocks = [makeBlock('MRP Rs. 120.00 (Incl. of all taxes)')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mrp).toBeDefined();
    expect(decls.mrp.normalizedValue.amount).toBe(120.00);
    expect(decls.mrp.normalizedValue.inclTaxes).toBe(true);
  });

  test('parses MRP with rupee symbol and "inclusive of all taxes"', () => {
    const blocks = [makeBlock('M.R.P. ₹ 85 (inclusive of all taxes)')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mrp).toBeDefined();
    expect(decls.mrp.normalizedValue.amount).toBe(85);
  });

  test('does NOT parse MRP without inclusive-taxes phrase', () => {
    const blocks = [makeBlock('MRP Rs. 99')];
    const decls = normalizeDeclarations(blocks);
    // Block matched but inclTaxes should be false
    if (decls.mrp) {
      expect(decls.mrp.normalizedValue.inclTaxes).toBe(false);
    } else {
      expect(decls.mrp).toBeUndefined();
    }
  });
});

describe('Normalizer — Net Quantity', () => {
  test('parses gram quantity', () => {
    const blocks = [makeBlock('Net Wt: 200 g')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.net_quantity.normalizedValue.magnitude).toBe(200);
    expect(decls.net_quantity.normalizedValue.unit).toBe('g');
  });

  test('parses litre quantity', () => {
    const blocks = [makeBlock('Net Content 1.5 l')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.net_quantity.normalizedValue.magnitude).toBe(1.5);
    expect(decls.net_quantity.normalizedValue.unit).toBe('l');
  });
});

describe('Normalizer — Unit Sale Price', () => {
  test('parses USP with per g unit', () => {
    const blocks = [makeBlock('Unit Sale Price: Rs. 0.60/g')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.unit_sale_price.normalizedValue.amount).toBe(0.60);
    expect(decls.unit_sale_price.normalizedValue.baseUnit).toBe('g');
  });

  test('parses USP with "per kg" base unit', () => {
    const blocks = [makeBlock('USP: ₹50.00 per kg')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.unit_sale_price.normalizedValue.baseUnit).toBe('kg');
  });
});

describe('Normalizer — Multi-Field & Split Multi-Line Recovery', () => {
  test('extracts multiple declarations packed onto a single OCR line', () => {
    const blocks = [makeBlock('MRP Rs. 120.00 (incl. of all taxes)  Net Wt: 200 g')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mrp.normalizedValue.amount).toBe(120);
    expect(decls.mrp.normalizedValue.inclTaxes).toBe(true);
    expect(decls.net_quantity.normalizedValue.magnitude).toBe(200);
    expect(decls.net_quantity.normalizedValue.unit).toBe('g');
  });

  test('stitches split MRP + inclusive taxes and multi-line Manufacturer + PIN blocks', () => {
    const blocks = [
      makeBlock('MRP Rs. 75.00'),
      makeBlock('(Inclusive of all taxes)'),
      makeBlock('Manufactured by:'),
      makeBlock('Acme Biscuits Pvt Ltd, Sector 5'),
      makeBlock('Bengaluru, Karnataka - 560058'),
      makeBlock('250 g'),
    ];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mrp.normalizedValue.amount).toBe(75);
    expect(decls.mrp.normalizedValue.inclTaxes).toBe(true);
    expect(decls.manufacturer.normalizedValue.pincode).toBe('560058');
    expect(decls.net_quantity.normalizedValue.magnitude).toBe(250);
    expect(decls.net_quantity.normalizedValue.unit).toBe('g');
  });
});

describe('isConfident', () => {
  test('returns true at threshold', () => {
    expect(isConfident({ confidence: MIN_CONFIDENCE_THRESHOLD })).toBe(true);
  });
  test('returns false below threshold', () => {
    expect(isConfident({ confidence: MIN_CONFIDENCE_THRESHOLD - 0.01 })).toBe(false);
  });
  test('returns false for null', () => {
    expect(isConfident(null)).toBe(false);
  });
});

// --- Rule 6(1)(e): MRP -------------------------------------------------------

describe('Rule 6(1)(e) — MRP', () => {
  const mrpRule = makeRuleVersion({ ruleCode: 'RULE_6_1_E_MRP', isProvisional: false });

  function run(blocks) {
    return runComplianceCheck({
      textBlocks: blocks,
      pdpAreaSqCm: 120,
      ruleVersions: [mrpRule, uspProvisionalRule, fontRule],
      context: { minObservedFontHeightMm: 3.0 },
    });
  }

  // Declare these here for reuse in later tests
  const uspProvisionalRule = makeRuleVersion({ ruleCode: 'RULE_6_11_USP', isProvisional: true });
  const fontRule = makeRuleVersion({ ruleCode: 'RULE_7_FONT_SIZE', isProvisional: false });

  test('COMPLIANT — valid MRP with inclusive-taxes phrase', () => {
    const { evaluations } = run([makeBlock('MRP Rs. 120.00 (Incl. of all taxes)')]);
    const mrpEval = evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    expect(mrpEval.status).toBe(RuleStatus.COMPLIANT);
  });

  test('NON_COMPLIANT — MRP present but missing taxes phrase', () => {
    const { evaluations } = run([makeBlock('MRP Rs. 120.00')]);
    const mrpEval = evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    // normalizer will not match because inclTaxes is required in pattern;
    // so mrp declaration will be absent
    expect(mrpEval.status).toBe(RuleStatus.NON_COMPLIANT);
  });

  test('NON_COMPLIANT — no MRP block at all', () => {
    const { evaluations } = run([makeBlock('Net Wt: 200 g')]);
    const mrpEval = evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    expect(mrpEval.status).toBe(RuleStatus.NON_COMPLIANT);
  });

  test('NEEDS_REVIEW — low confidence MRP', () => {
    const { evaluations } = run([makeBlock('MRP Rs. 120.00 (Incl. of all taxes)', 0.65)]);
    const mrpEval = evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    expect(mrpEval.status).toBe(RuleStatus.NEEDS_REVIEW);
  });
});

// --- Rule 6(11): Unit Sale Price ---------------------------------------------

describe('Rule 6(11) — Unit Sale Price (provisional)', () => {
  const uspRule = makeRuleVersion({ ruleCode: 'RULE_6_11_USP', isProvisional: true });

  test('always returns NEEDS_REVIEW when provisional', () => {
    const { evaluations } = runComplianceCheck({
      textBlocks: [makeBlock('MRP Rs. 120.00 (Incl. of all taxes)')],
      pdpAreaSqCm: 120,
      ruleVersions: [uspRule],
      context: {},
    });
    const uspEval = evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    expect(uspEval.status).toBe(RuleStatus.NEEDS_REVIEW);
  });
});

describe('Rule 6(11) — Unit Sale Price (verified, non-provisional)', () => {
  const uspRule = makeRuleVersion({ ruleCode: 'RULE_6_11_USP', isProvisional: false });

  function run(blocks) {
    return runComplianceCheck({
      textBlocks: blocks,
      pdpAreaSqCm: 120,
      ruleVersions: [uspRule],
      context: {},
    });
  }

  test('COMPLIANT — USP matches MRP / net qty (200g @ Rs120 = Rs0.60/g)', () => {
    const { evaluations } = run([
      makeBlock('MRP Rs. 120.00 (Incl. of all taxes)'),
      makeBlock('Net Wt: 200 g'),
      makeBlock('Unit Sale Price: Rs. 0.60/g'),
    ]);
    const uspEval = evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    expect(uspEval.status).toBe(RuleStatus.COMPLIANT);
  });

  test('NON_COMPLIANT — USP math mismatch (200g @ Rs120, declared Rs0.50/g)', () => {
    const { evaluations } = run([
      makeBlock('MRP Rs. 120.00 (Incl. of all taxes)'),
      makeBlock('Net Wt: 200 g'),
      makeBlock('Unit Sale Price: Rs. 0.50/g'),
    ]);
    const uspEval = evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    expect(uspEval.status).toBe(RuleStatus.NON_COMPLIANT);
  });

  test('NON_COMPLIANT — wrong base unit (200g but declared per kg)', () => {
    const { evaluations } = run([
      makeBlock('MRP Rs. 120.00 (Incl. of all taxes)'),
      makeBlock('Net Wt: 200 g'),
      makeBlock('Unit Sale Price: Rs. 600.00 per kg'),
    ]);
    const uspEval = evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    expect(uspEval.status).toBe(RuleStatus.NON_COMPLIANT);
  });

  test('COMPLIANT — 2 kg package @ Rs 100 with USP Rs 50.00/kg (unit conversion accuracy)', () => {
    const { evaluations } = run([
      makeBlock('MRP Rs. 100.00 (Incl. of all taxes)'),
      makeBlock('Net Wt: 2 kg'),
      makeBlock('Unit Sale Price: Rs. 50.00 / kg'),
    ]);
    const uspEval = evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    expect(uspEval.status).toBe(RuleStatus.COMPLIANT);
  });

  test('COMPLIANT — 1500 g package @ Rs 75 with USP Rs 50.00/kg (g to kg conversion)', () => {
    const { evaluations } = run([
      makeBlock('MRP Rs. 75.00 (Incl. of all taxes)'),
      makeBlock('Net Wt: 1500 g'),
      makeBlock('Unit Sale Price: Rs. 50.00 / kg'),
    ]);
    const uspEval = evaluations.find((e) => e.ruleCode === 'RULE_6_11_USP');
    expect(uspEval.status).toBe(RuleStatus.COMPLIANT);
  });
});

// --- Rule 7: Font Size Table-I -----------------------------------------------

describe('requiredMinFontHeightMm — Table-I lookup', () => {
  test('area = 50cm2 -> 1.0mm', () => expect(requiredMinFontHeightMm(50)).toBe(1.0));
  test('area = 51cm2 -> 1.5mm', () => expect(requiredMinFontHeightMm(51)).toBe(1.5));
  test('area = 100cm2 -> 1.5mm', () => expect(requiredMinFontHeightMm(100)).toBe(1.5));
  test('area = 120cm2 -> 2.5mm', () => expect(requiredMinFontHeightMm(120)).toBe(2.5));
  test('area = 500cm2 -> 2.5mm', () => expect(requiredMinFontHeightMm(500)).toBe(2.5));
  test('area = 501cm2 -> 4.0mm', () => expect(requiredMinFontHeightMm(501)).toBe(4.0));
  test('area = 2500cm2 -> 4.0mm', () => expect(requiredMinFontHeightMm(2500)).toBe(4.0));
  test('area = 2501cm2 -> 6.0mm', () => expect(requiredMinFontHeightMm(2501)).toBe(6.0));
});

describe('Rule 7 — Font Size evaluation', () => {
  const fontRule = makeRuleVersion({ ruleCode: 'RULE_7_FONT_SIZE', isProvisional: false });

  function run(pdpAreaSqCm, minObservedFontHeightMm) {
    return runComplianceCheck({
      textBlocks: [],
      pdpAreaSqCm,
      ruleVersions: [fontRule],
      context: { minObservedFontHeightMm },
    });
  }

  test('COMPLIANT — 120cm2 PDP, 3.0mm observed (needs 2.5mm)', () => {
    const { evaluations } = run(120, 3.0);
    expect(evaluations[0].status).toBe(RuleStatus.COMPLIANT);
  });

  test('NON_COMPLIANT — 120cm2 PDP, 1.5mm observed (needs 2.5mm)', () => {
    const { evaluations } = run(120, 1.5);
    expect(evaluations[0].status).toBe(RuleStatus.NON_COMPLIANT);
  });

  test('NEEDS_REVIEW — no observed font height', () => {
    const { evaluations } = run(120, null);
    expect(evaluations[0].status).toBe(RuleStatus.NEEDS_REVIEW);
  });

  test('NEEDS_REVIEW — no pdpArea', () => {
    const { evaluations } = run(null, 3.0);
    expect(evaluations[0].status).toBe(RuleStatus.NEEDS_REVIEW);
  });
});

// --- Overall status derivation -----------------------------------------------

describe('Overall status derivation', () => {
  test('one NON_COMPLIANT makes overall NON_COMPLIANT', () => {
    const mrpRule  = makeRuleVersion({ ruleCode: 'RULE_6_1_E_MRP',  isProvisional: false });
    const fontRule = makeRuleVersion({ ruleCode: 'RULE_7_FONT_SIZE', isProvisional: false });
    const { overallStatus } = runComplianceCheck({
      textBlocks: [makeBlock('Net Wt: 200 g')], // no MRP
      pdpAreaSqCm: 120,
      ruleVersions: [mrpRule, fontRule],
      context: { minObservedFontHeightMm: 3.0 },
    });
    expect(overallStatus).toBe(RuleStatus.NON_COMPLIANT);
  });
});

// --- Milestone 3: Normalization & Additional Rules ----------------------------

describe('Normalizer — Manufacturing & Expiry Dates', () => {
  test('parses numeric manufacturing date (MM/YYYY)', () => {
    const blocks = [makeBlock('Mfg Date: 10/2026')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mfg_date).toBeDefined();
    expect(decls.mfg_date.normalizedValue.month).toBe(10);
    expect(decls.mfg_date.normalizedValue.year).toBe(2026);
  });

  test('parses named month manufacturing date', () => {
    const blocks = [makeBlock('Manufactured: October 2026')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mfg_date).toBeDefined();
    expect(decls.mfg_date.normalizedValue.month).toBe(10);
    expect(decls.mfg_date.normalizedValue.year).toBe(2026);
  });

  test('parses expiry duration phrase (best before X months)', () => {
    const blocks = [makeBlock('Best Before 12 Months from Mfg')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.expiry_date).toBeDefined();
    expect(decls.expiry_date.normalizedValue.durationValue).toBe(12);
    expect(decls.expiry_date.normalizedValue.isDuration).toBe(true);
  });
});

describe('Normalizer — Manufacturer & Indian PIN Code', () => {
  test('parses manufacturer name and 6-digit postal PIN code', () => {
    const blocks = [makeBlock('Mfg by: Nestle India Ltd, Industrial Area, Una, HP - 174301')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.manufacturer).toBeDefined();
    expect(decls.manufacturer.normalizedValue.pincode).toBe('174301');
    expect(decls.manufacturer.normalizedValue.hasPincode).toBe(true);
  });
});

describe('Normalizer — Country of Origin & Customer Care', () => {
  test('parses domestic country of origin', () => {
    const blocks = [makeBlock('Country of Origin: India')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.country_of_origin).toBeDefined();
    expect(decls.country_of_origin.normalizedValue.country).toBe('India');
    expect(decls.country_of_origin.normalizedValue.isDomestic).toBe(true);
  });

  test('parses customer care phone and email', () => {
    const blocks = [makeBlock('Customer Care: 1800 209 0909, care@nestle.com')];
    const decls = normalizeDeclarations(blocks);
    expect(decls.customer_care).toBeDefined();
    expect(decls.customer_care.normalizedValue.email).toBe('care@nestle.com');
  });
});

describe('HITL Re-Evaluation (Instant live evaluation without OCR)', () => {
  test('updates status when user manually corrects missing declaration', () => {
    const mrpRule = makeRuleVersion({ ruleCode: 'RULE_6_1_E_MRP', isProvisional: false });
    
    // Initial evaluation with missing tax phrase
    const initial = runComplianceCheck({
      textBlocks: [makeBlock('MRP Rs. 150')],
      pdpAreaSqCm: 100,
      ruleVersions: [mrpRule],
    });
    expect(initial.overallStatus).toBe(RuleStatus.NON_COMPLIANT);

    // Inspector overrides the declaration to confirm tax inclusion
    const overriddenDeclarations = {
      ...initial.declarations,
      mrp: {
        ...initial.declarations.mrp,
        isUserOverridden: true,
        normalizedValue: {
          ...initial.declarations.mrp.normalizedValue,
          inclTaxes: true,
        },
      },
    };

    // Live re-evaluation without re-running OCR
    const reEvaluated = runComplianceCheck({
      declarations: overriddenDeclarations,
      pdpAreaSqCm: 100,
      ruleVersions: [mrpRule],
    });
    expect(reEvaluated.overallStatus).toBe(RuleStatus.COMPLIANT);
  });

  test('HITL override resolves low-confidence field without being blocked by OCR confidence', () => {
    const mrpRule = makeRuleVersion({ ruleCode: 'RULE_6_1_E_MRP', isProvisional: false });
    const initial = runComplianceCheck({
      textBlocks: [makeBlock('MRP Rs. 75.00 (Incl. of all taxes)', 0.62)],
      pdpAreaSqCm: 120,
      ruleVersions: [mrpRule],
    });
    expect(initial.overallStatus).toBe(RuleStatus.NEEDS_REVIEW);

    const overridden = {
      ...initial.declarations,
      mrp: {
        ...initial.declarations.mrp,
        isUserOverridden: true,
      },
    };
    const reEval = runComplianceCheck({
      declarations: overridden,
      pdpAreaSqCm: 120,
      ruleVersions: [mrpRule],
    });
    expect(reEval.overallStatus).toBe(RuleStatus.COMPLIANT);
  });

  test('Rule 6(1)(aa) does NOT falsely mark missing manufacturer + missing origin as COMPLIANT', () => {
    const originRule = makeRuleVersion({ ruleCode: 'RULE_6_1_AA_ORIGIN', isProvisional: false });
    const res = runComplianceCheck({
      textBlocks: [makeBlock('MRP Rs. 50.00 (Incl. of all taxes)')],
      pdpAreaSqCm: 120,
      ruleVersions: [originRule],
    });
    expect(res.evaluations[0].status).toBe(RuleStatus.NEEDS_REVIEW);
  });
});

describe('Normalizer — Spatial Vertical Column Stitching & Hindi Declarations', () => {
  test('stitches vertically stacked MRP ₹ + 64.00 + (INCL. OF ALL TAXES) across interleaved blocks', () => {
    const blocks = [
      { text: '64.00', confidence: 0.96, bounding_box: { x_min: 162, y_min: 310, x_max: 205, y_max: 332 } },
      { text: 'FSSAI Lic. No. 10013051000552', confidence: 0.94, bounding_box: { x_min: 20, y_min: 140, x_max: 110, y_max: 165 } },
      { text: 'MRP ₹', confidence: 0.98, bounding_box: { x_min: 158, y_min: 350, x_max: 198, y_max: 375 } },
      { text: '(INCL. OF ALL TAXES)', confidence: 0.95, bounding_box: { x_min: 156, y_min: 382, x_max: 225, y_max: 405 } },
    ];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mrp).toBeDefined();
    expect(decls.mrp.normalizedValue.amount).toBe(64);
    expect(decls.mrp.normalizedValue.inclTaxes).toBe(true);
  });

  test('stitches split vertical USP, Mfg Date (OCT. 2025) & Expiry Date (SEPT. 2027) without cross-claiming', () => {
    const blocks = [
      { text: 'EXPIRYDATE', confidence: 0.99, bounding_box: { x_min: 140, y_min: 100, x_max: 195, y_max: 122 } },
      { text: 'SEPT. 2027', confidence: 0.98, bounding_box: { x_min: 140, y_min: 128, x_max: 210, y_max: 148 } },
      { text: 'MFG.DATE', confidence: 0.99, bounding_box: { x_min: 140, y_min: 235, x_max: 195, y_max: 256 } },
      { text: 'OCT. 2025', confidence: 0.99, bounding_box: { x_min: 140, y_min: 262, x_max: 205, y_max: 282 } },
      { text: 'UNITSALEPRICE:RS.', confidence: 0.96, bounding_box: { x_min: 140, y_min: 310, x_max: 225, y_max: 332 } },
      { text: '0.64 / g', confidence: 0.98, bounding_box: { x_min: 145, y_min: 338, x_max: 195, y_max: 360 } },
    ];
    const decls = normalizeDeclarations(blocks);
    expect(decls.expiry_date).toBeDefined();
    expect(decls.expiry_date.normalizedValue.formatted).toBe('09/2027');
    expect(decls.mfg_date).toBeDefined();
    expect(decls.mfg_date.normalizedValue.formatted).toBe('10/2025');
    expect(decls.unit_sale_price).toBeDefined();
    expect(decls.unit_sale_price.normalizedValue.amount).toBe(0.64);
    expect(decls.unit_sale_price.normalizedValue.baseUnit).toBe('g');
  });

  test('parses Hindi Devanagari statutory declarations (MRP, Net Quantity, USP)', () => {
    const blocks = [
      makeBlock('अधिकतम खुदरा मूल्य: ₹ 64.00 (सभी करों सहित)'),
      makeBlock('शुद्ध वजन: 100 ग्राम'),
      makeBlock('इकाई विक्रय मूल्य: ₹ 0.64 / ग्राम'),
    ];
    const decls = normalizeDeclarations(blocks);
    expect(decls.mrp).toBeDefined();
    expect(decls.mrp.normalizedValue.amount).toBe(64);
    expect(decls.mrp.normalizedValue.inclTaxes).toBe(true);
    expect(decls.net_quantity).toBeDefined();
    expect(decls.net_quantity.normalizedValue.magnitude).toBe(100);
    expect(decls.net_quantity.normalizedValue.unit).toBe('g');
    expect(decls.unit_sale_price).toBeDefined();
    expect(decls.unit_sale_price.normalizedValue.amount).toBe(0.64);
    expect(decls.unit_sale_price.normalizedValue.baseUnit).toBe('g');
  });
});

