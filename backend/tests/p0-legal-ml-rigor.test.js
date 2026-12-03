/**
 * p0-legal-ml-rigor.test.js — Verifies all P0 legal & engineering rigor fixes:
 *   1. Jan Vishwas 2026 Section 36(1) / 36(2) / Section 48 penalty & Draft Improvement Notice
 *   2. Rule 23 advisory volumetric headspace screening (non-deceptive by photo alone)
 *   3. Panel-aware & category-aware Rule 6(1)(a) manufacturer evidence states
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatePenaltiesAndNotice } from '../src/compliance-engine/penalty-calculator.js';
import { analyzeSlackFill, calculatePackageVolumeDetails } from '../src/compliance-engine/slack-fill.js';
import { evaluate as evaluateManufacturer } from '../src/compliance-engine/rules/rule-6-1-a-manufacturer.js';
import { generateCompliancePdfBuffer } from '../src/services/pdf-report.service.js';

describe('P0-1 — 2026 Jan Vishwas Act Penalty & Draft Notice Compliance', () => {
  const sampleViolation = [
    {
      ruleCode: 'RULE_6_1_E_MRP',
      title: 'MRP inclusive of all taxes',
      legalCitation: 'Rule 6(1)(e) LM(PC) Rules 2011',
      status: 'NON_COMPLIANT',
      explanation: 'Missing inclusive-of-all-taxes phrase.',
    },
  ];

  test('first offence under Sec. 36(1) produces Draft Improvement Notice and never invents Sec. 48 compounding fee', () => {
    const res = calculatePenaltiesAndNotice({
      inspectionId: 'INSP-2026-01',
      productName: 'Test Chips',
      evaluations: sampleViolation,
      overallStatus: 'NON_COMPLIANT',
    });

    assert.strictEqual(res.isViolating, true);
    assert.strictEqual(res.lawVersion, 'JAN_VISHWAS_2026');
    assert.strictEqual(res.requiresOfficerApproval, true);
    assert.strictEqual(res.isDraftNotice, true);
    assert.strictEqual(res.noticeType, 'IMPROVEMENT_NOTICE_DRAFT');
    assert.strictEqual(res.penaltyLiability.firstOffenseMax, 0);
    assert.strictEqual(res.penaltyLiability.secondOffenseMax, 500000);
    assert.strictEqual(res.penaltyLiability.compoundingStatus, 'OFFICER_DETERMINATION_REQUIRED');
    assert.strictEqual(res.penaltyLiability.recommendedCompoundingFee, null);
    assert.ok(res.showCauseNoticeText.includes('DRAFT'));
    assert.ok(res.showCauseNoticeText.includes('IMPROVEMENT NOTICE'));
  });

  test('separates Sec. 36(2) net quantity contraventions from Sec. 36(1)', () => {
    const res = calculatePenaltiesAndNotice({
      inspectionId: 'INSP-2026-02',
      productName: 'Test Pulses',
      evaluations: [
        {
          ruleCode: 'RULE_6_1_C_NET_QUANTITY',
          title: 'Net quantity',
          legalCitation: 'Rule 6(1)(c)',
          status: 'NON_COMPLIANT',
          explanation: 'Non-standard unit oz declared.',
        },
      ],
      overallStatus: 'NON_COMPLIANT',
    });

    assert.strictEqual(res.noticeType, 'PENALTY_NOTICE_DRAFT');
    assert.ok(res.statutorySection.includes('Section 36(2)'));
  });
});

describe('P0-2 — Rule 23 Advisory Volumetric Headspace Screening', () => {
  test('never fabricates 450cm3 fallback volume when dimensions are missing', () => {
    const details = calculatePackageVolumeDetails('RECTANGULAR', {});
    assert.strictEqual(details.volumeCm3, null);
    assert.strictEqual(details.geometrySource, 'UNVERIFIED_MISSING_DIMENSIONS');

    const sf = analyzeSlackFill({
      packageShape: 'RECTANGULAR',
      dimensions: {},
      netQuantityDecl: { normalizedValue: { magnitude: 100, unit: 'g' } },
    });
    assert.strictEqual(sf.screeningVerdict, 'SCREENING_UNAVAILABLE');
    assert.strictEqual(sf.isDeceptive, false);
    assert.ok(sf.statutoryCitation.includes('Rule 23'));
  });

  test('marks elevated headspace as advisory screening risk requiring physical inspection, never auto-deceptive', () => {
    const sf = analyzeSlackFill({
      packageShape: 'RECTANGULAR',
      dimensions: { height_cm: 30, width_cm: 20, depth_cm: 10 }, // 6000 cm3
      netQuantityDecl: { normalizedValue: { magnitude: 100, unit: 'g' } },
      productName: 'Biscuit Box',
    });
    assert.strictEqual(sf.screeningVerdict, 'ELEVATED_SCREENING_RISK');
    assert.strictEqual(sf.isDeceptive, false);
    assert.strictEqual(sf.isScreeningEstimateOnly, true);
    assert.strictEqual(sf.requiresPhysicalInspection, true);
    assert.ok(sf.possibleFunctionalReasons.length > 0);
  });

  test('PDF generator handles updated null compoundingFee and screening metadata cleanly', async () => {
    const buf = await generateCompliancePdfBuffer({
      inspectionId: 'INSP-PDF-2026',
      productName: 'Audit Pack',
      packageShape: 'RECTANGULAR',
      dimensions: { height_cm: 20, width_cm: 10, depth_cm: 5 },
      overallStatus: 'NON_COMPLIANT',
      evaluations: [
        {
          ruleCode: 'RULE_6_1_E_MRP',
          title: 'MRP',
          legalCitation: 'Rule 6(1)(e)',
          status: 'NON_COMPLIANT',
          explanation: 'Missing tax phrase.',
        },
      ],
    });
    assert.ok(Buffer.isBuffer(buf));
    assert.strictEqual(buf.subarray(0, 4).toString('ascii'), '%PDF');
  });
});

describe('P0-3 — Panel-Aware & Category-Aware Rule 6(1)(a) Manufacturer Evaluation', () => {
  const rule = { id: 'rv-mfg', ruleCode: 'RULE_6_1_A_MANUFACTURER', isProvisional: false, isActive: true };

  test('returns NEEDS_REVIEW (NOT_DETECTED_ON_UPLOADED_PANEL) on single-panel upload when manufacturer missing', () => {
    const res = evaluateManufacturer({}, rule, { panelType: 'PDP', allPanelsCovered: false });
    assert.strictEqual(res.status, 'NEEDS_REVIEW');
    assert.strictEqual(res.metadata.evidenceState, 'NOT_DETECTED_ON_UPLOADED_PANEL');
  });

  test('returns NON_COMPLIANT (CONFIRMED_ABSENT) only when full panel coverage is confirmed', () => {
    const res = evaluateManufacturer({}, rule, { panelType: 'ALL', allPanelsCovered: true });
    assert.strictEqual(res.status, 'NON_COMPLIANT');
    assert.strictEqual(res.metadata.evidenceState, 'CONFIRMED_ABSENT');
  });

  test('applies Rule 6(1)(a) Explanation III note for FOOD_FSSAI category', () => {
    const res = evaluateManufacturer({}, rule, { productCategory: 'FOOD_FSSAI', allPanelsCovered: true });
    assert.strictEqual(res.status, 'NEEDS_REVIEW');
    assert.ok(res.explanation.includes('Explanation III'));
  });
});
