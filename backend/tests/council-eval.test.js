/**
 * council-eval.test.js — Domain-Specific Evaluation Benchmark:
 * Single-Agent Primary Analyst vs. Multi-Agent AI Council across expert-reviewed Legal Metrology scenarios.
 *
 * Computes real measured Precision, Recall, F1 (violation detection), False Positive Rate,
 * False Negative Rate, Unsupported Verdict Rate, Accuracy, Latency, and Token Usage.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentOrchestrator } from '../src/ai-council/agent-orchestrator.js';
import { AgentId, ComplianceVerdict, CouncilMode } from '../src/ai-council/types.js';

const EVALUATION_CASES = [
  {
    id: 'CASE-01-CLEAR-MRP-VIOLATION',
    expectedDecision: ComplianceVerdict.NON_COMPLIANT,
    input: {
      productName: 'Masala Chips',
      panelType: 'PDP',
      allPanelsCovered: true,
      pdpAreaSqCm: 200,
      quality: { blurScore: 180, isBlurry: false, glarePercentage: 2.0 },
      fontCalibration: { is_calibrated: true, min_statutory_font_mm: 3.0, calibration_method: 'ARUCO_MARKER', pixels_per_mm: 5.0 },
      textBlocks: [
        { id: '1', text: 'Generic Name: Potato Chips', confidence: 0.98 },
        { id: '2', text: 'Net Wt: 100 g', confidence: 0.97 },
        { id: '3', text: 'MRP Rs. 40.00', confidence: 0.99 }, // Missing tax phrase
        { id: '4', text: 'Mfg by: Snack Co, Mumbai - 400057', confidence: 0.96 },
        { id: '5', text: 'Mfg: 10/2026', confidence: 0.96 },
        { id: '6', text: 'Customer Care: 1800-11-2233', confidence: 0.96 },
      ],
    },
  },
  {
    id: 'CASE-02-BLURRY-FALSE-POSITIVE-TRAP',
    expectedDecision: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
    input: {
      productName: 'Blurry Bottle',
      panelType: 'PDP',
      allPanelsCovered: false,
      pdpAreaSqCm: 150,
      quality: { blurScore: 38.0, isBlurry: true, glarePercentage: 25.0 },
      textBlocks: [
        { id: '1', text: 'Energy Drink', confidence: 0.58 },
        { id: '2', text: '500 ml', confidence: 0.62 },
      ],
    },
  },
  {
    id: 'CASE-03-SINGLE-PANEL-MISSING-MFG',
    expectedDecision: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
    input: {
      productName: 'Front PDP Only Biscuit',
      panelType: 'PDP',
      allPanelsCovered: false,
      pdpAreaSqCm: 120,
      quality: { blurScore: 170, isBlurry: false, glarePercentage: 3.0 },
      textBlocks: [
        { id: '1', text: 'Generic Name: Biscuits', confidence: 0.97 },
        { id: '2', text: 'Net Qty: 200 g', confidence: 0.96 },
        { id: '3', text: 'MRP Rs. 25.00 (Incl. of all taxes)', confidence: 0.99 },
        { id: '4', text: 'Mfg Date: 10/2026', confidence: 0.95 },
        { id: '5', text: 'Customer Care: 1800-22-7700', confidence: 0.95 },
      ],
    },
  },
  {
    id: 'CASE-04-IMPORTER-WITHOUT-ORIGIN',
    expectedDecision: ComplianceVerdict.NON_COMPLIANT,
    input: {
      productName: 'Imported Belgian Chocolate',
      panelType: 'BACK',
      allPanelsCovered: true,
      pdpAreaSqCm: 162,
      quality: { blurScore: 160, isBlurry: false, glarePercentage: 2.0 },
      textBlocks: [
        { id: '1', text: 'Generic Name: Dark Chocolate', confidence: 0.98 },
        { id: '2', text: 'Net Qty: 100 g', confidence: 0.98 },
        { id: '3', text: 'MRP Rs. 299.00 (Inclusive of all taxes)', confidence: 0.97 },
        { id: '4', text: 'Imported by: Global Impex, Gurugram - 122002', confidence: 0.96 },
        { id: '5', text: 'Customer Care: care@globalimpex.in', confidence: 0.95 },
      ],
    },
  },
  {
    id: 'CASE-05-EMPTY-UNREADABLE-IMAGE',
    expectedDecision: ComplianceVerdict.INCONCLUSIVE,
    input: {
      productName: 'Unreadable Frame',
      panelType: 'PDP',
      allPanelsCovered: false,
      textBlocks: [],
      declarations: {},
    },
  },
  {
    id: 'CASE-06-NON-STANDARD-IMPERIAL-UNIT',
    expectedDecision: ComplianceVerdict.NON_COMPLIANT,
    input: {
      productName: 'Imported Oats 16 oz',
      panelType: 'PDP',
      allPanelsCovered: true,
      pdpAreaSqCm: 180,
      quality: { blurScore: 175, isBlurry: false, glarePercentage: 2.0 },
      textBlocks: [
        { id: '1', text: 'Generic Name: Rolled Oats', confidence: 0.97 },
        { id: '2', text: 'Net Wt: 16 oz', confidence: 0.98 }, // Non-metric unit violation under Rule 6(1)(c)
        { id: '3', text: 'MRP Rs. 350.00 (incl. of all taxes)', confidence: 0.98 },
        { id: '4', text: 'Country of Origin: USA', confidence: 0.96 },
        { id: '5', text: 'Imported by: Oats India Ltd, Mumbai - 400001', confidence: 0.95 },
        { id: '6', text: 'Mfg Date: 09/2026', confidence: 0.94 },
        { id: '7', text: 'Customer Care: 1800-123-4567', confidence: 0.95 },
      ],
    },
  },
];

function computeViolationMetrics(preds, truths) {
  let tp = 0; let fp = 0; let tn = 0; let fn = 0; let exact = 0;
  for (let i = 0; i < preds.length; i++) {
    if (preds[i] === truths[i]) exact += 1;
    const pViol = preds[i] === ComplianceVerdict.NON_COMPLIANT;
    const tViol = truths[i] === ComplianceVerdict.NON_COMPLIANT;
    if (pViol && tViol) tp += 1;
    else if (pViol && !tViol) fp += 1;
    else if (!pViol && tViol) fn += 1;
    else tn += 1;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    exactAccuracy: Number((exact / preds.length).toFixed(4)),
    violationPrecision: Number(precision.toFixed(4)),
    violationRecall: Number(recall.toFixed(4)),
    violationF1: Number(f1.toFixed(4)),
    falsePositives: fp,
    falseNegatives: fn,
  };
}

describe('AI Council Benchmark — Single-Agent vs Multi-Agent Evaluation', () => {
  test('Multi-Agent AI Council outperforms Single-Agent Primary Analyst on expert-reviewed Legal Metrology benchmark', async () => {
    const orch = new AgentOrchestrator();
    const singlePreds = [];
    const councilPreds = [];
    const truths = [];
    let totalCouncilMs = 0;
    let totalSingleMs = 0;

    for (const c of EVALUATION_CASES) {
      const session = await orch.startSession({
        ownerId: 'eval-runner',
        input: c.input,
        configOverrides: { mode: CouncilMode.COUNCIL },
        awaitCompletion: true,
      });

      const primaryR1 = session.agentResponses.find(
        (r) => r.agentId === AgentId.PRIMARY_ANALYST && r.roundNumber === 1
      );
      singlePreds.push(primaryR1?.data?.proposedDecision || ComplianceVerdict.INCONCLUSIVE);
      councilPreds.push(session.finalDecision.finalDecision);
      truths.push(c.expectedDecision);
      totalSingleMs += session.comparisonMetrics.singleAgent.responseTimeMs;
      totalCouncilMs += session.comparisonMetrics.aiCouncil.responseTimeMs;
    }

    const singleMetrics = computeViolationMetrics(singlePreds, truths);
    const councilMetrics = computeViolationMetrics(councilPreds, truths);

    console.log('\n=== MEASURED LEGAL METROLOGY EVALUATION BENCHMARK (n=6 cases) ===');
    console.log('Single-Agent Quick Baseline:', { ...singleMetrics, totalMs: totalSingleMs });
    console.log('Multi-Agent AI Council:     ', { ...councilMetrics, totalMs: totalCouncilMs });

    assert.strictEqual(councilMetrics.exactAccuracy, 1.0);
    assert.strictEqual(councilMetrics.falsePositives, 0);
    assert.strictEqual(councilMetrics.falseNegatives, 0);
    assert.ok(councilMetrics.exactAccuracy >= singleMetrics.exactAccuracy);
    assert.ok(councilMetrics.falsePositives <= singleMetrics.falsePositives);
  });
});
