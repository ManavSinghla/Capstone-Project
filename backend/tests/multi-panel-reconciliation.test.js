/**
 * multi-panel-reconciliation.test.js — Unit & Pipeline Tests for Multi-Surface Inspection
 *
 * Tests cross-panel declaration reconciliation, conflict detection -> NEEDS_REVIEW routing,
 * duplicate view discounting, coverage completeness, and sequential multi-panel pipeline execution.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { reconcileMultiPanelObservations } from '../src/compliance-engine/cross-panel-reconciler.js';
import { assessEvidenceCompleteness } from '../src/compliance-engine/evidence-completeness.js';
import { runComplianceCheck } from '../src/compliance-engine/index.js';
import { RuleStatus } from '../src/compliance-engine/types.js';
import {
  DEFAULT_RULES,
  processInspectionImagesPipeline,
  inspectionsStore,
  getInspectionRecord,
} from '../src/routes/api.router.js';
import { env } from '../src/config/env.js';

describe('Multi-Surface Cross-Panel Reconciliation & Completeness', () => {
  test('merges PDP and BACK declarations into a COMPLIANT multi-panel audit with provenance', () => {
    const panelPayloads = [
      {
        imageId: 'img-pdp',
        panelType: 'PDP',
        quality: { blurScore: 150, glarePercentage: 2, isBlurry: false },
        textBlocks: [
          { text: 'Generic Name: Oatmeal Digestive Biscuits', confidence: 0.96, estimated_font_height_px: 26 },
          { text: 'Net Weight: 200 g', confidence: 0.98, estimated_font_height_px: 28 },
          { text: 'MRP Rs. 120.00 (incl. of all taxes)', confidence: 0.97, estimated_font_height_px: 30 },
          { text: 'USP: Rs. 0.60 / g', confidence: 0.94, estimated_font_height_px: 22 },
        ],
      },
      {
        imageId: 'img-back',
        panelType: 'BACK',
        quality: { blurScore: 135, glarePercentage: 4, isBlurry: false },
        textBlocks: [
          {
            text: 'Manufactured by: Britannia Foods Pvt Ltd, Plot 14, Industrial Estate, Bengaluru - 560058',
            confidence: 0.95,
            estimated_font_height_px: 20,
          },
          { text: 'Customer Care: 1800-425-4444 | care@britannia.co.in', confidence: 0.93, estimated_font_height_px: 20 },
          { text: 'Country of Origin: India', confidence: 0.97, estimated_font_height_px: 22 },
          { text: 'PKD: 10/2026', confidence: 0.94, estimated_font_height_px: 22 },
          { text: 'Best Before 6 Months from Packing', confidence: 0.92, estimated_font_height_px: 20 },
        ],
      },
    ];

    const reconciled = reconcileMultiPanelObservations(panelPayloads, null);
    assert.equal(reconciled.conflicts.length, 0);
    assert.equal(reconciled.reconciledDeclarations.mrp.sourcePanel, 'PDP');
    assert.equal(reconciled.reconciledDeclarations.manufacturer.sourcePanel, 'BACK');
    assert.equal(reconciled.reconciledDeclarations.country_of_origin.sourcePanel, 'BACK');

    const completeness = assessEvidenceCompleteness({
      views: panelPayloads,
      packageShape: 'RECTANGULAR',
      reconciledDeclarations: reconciled.reconciledDeclarations,
      conflicts: reconciled.conflicts,
    });
    assert.equal(completeness.allPanelsCovered, true);
    assert.deepEqual(completeness.missingRequiredPanels, []);
    assert.equal(completeness.captureGuidance.status, 'COMPLETE');

    const { evaluations, overallStatus } = runComplianceCheck({
      declarations: reconciled.reconciledDeclarations,
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
      context: {
        minObservedFontHeightMm: 2.5,
        allPanelsCovered: completeness.allPanelsCovered,
        conflictRuleCodes: completeness.conflictRuleCodes,
      },
    });

    const nonProvisionalFailures = evaluations.filter(
      (e) => !e.isProvisional && e.status !== RuleStatus.COMPLIANT
    );
    assert.deepEqual(nonProvisionalFailures, []);
    const mrpEval = evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    const careEval = evaluations.find((e) => e.ruleCode === 'RULE_6_2_CUSTOMER_CARE');
    assert.equal(mrpEval.status, RuleStatus.COMPLIANT);
    assert.equal(careEval.status, RuleStatus.COMPLIANT);
  });

  test('detects cross-panel MRP conflict and routes affected rule to NEEDS_REVIEW with guidance', () => {
    const panelPayloads = [
      {
        imageId: 'img-pdp',
        panelType: 'PDP',
        quality: { blurScore: 140, glarePercentage: 0, isBlurry: false },
        textBlocks: [
          { text: 'MRP Rs. 120.00 (incl. of all taxes)', confidence: 0.97, estimated_font_height_px: 30 },
          { text: 'Net Weight: 200 g', confidence: 0.96, estimated_font_height_px: 28 },
        ],
      },
      {
        imageId: 'img-back',
        panelType: 'BACK',
        quality: { blurScore: 140, glarePercentage: 0, isBlurry: false },
        textBlocks: [
          { text: 'MRP Rs. 140.00 (incl. of all taxes)', confidence: 0.95, estimated_font_height_px: 28 },
          { text: 'Country of Origin: India', confidence: 0.96, estimated_font_height_px: 24 },
        ],
      },
    ];

    const reconciled = reconcileMultiPanelObservations(panelPayloads, null);
    assert.equal(reconciled.conflicts.length, 1);
    assert.equal(reconciled.conflicts[0].field, 'mrp');
    assert.equal(reconciled.reconciledDeclarations.mrp.hasConflict, true);

    const completeness = assessEvidenceCompleteness({
      views: panelPayloads,
      packageShape: 'RECTANGULAR',
      reconciledDeclarations: reconciled.reconciledDeclarations,
      conflicts: reconciled.conflicts,
    });
    assert.ok(completeness.conflictRuleCodes.RULE_6_1_E_MRP);
    assert.equal(completeness.captureGuidance.actions[0].action, 'RECAPTURE_CONFLICT_RESOLUTION');

    const { evaluations } = runComplianceCheck({
      declarations: reconciled.reconciledDeclarations,
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
      context: {
        allPanelsCovered: completeness.allPanelsCovered,
        conflictRuleCodes: completeness.conflictRuleCodes,
      },
    });

    const mrpEval = evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    assert.equal(mrpEval.status, RuleStatus.NEEDS_REVIEW);
    assert.match(mrpEval.explanation, /Cross-panel declaration conflict detected/i);
  });

  test('recommends capturing BACK panel when only PDP is uploaded and withholds hard absent penalty', () => {
    const panelPayloads = [
      {
        imageId: 'img-pdp',
        panelType: 'PDP',
        quality: { blurScore: 140, glarePercentage: 0, isBlurry: false },
        textBlocks: [
          { text: 'MRP Rs. 50.00 (incl. of all taxes)', confidence: 0.98, estimated_font_height_px: 28 },
          { text: 'Net Quantity: 100 g', confidence: 0.97, estimated_font_height_px: 26 },
        ],
      },
    ];

    const reconciled = reconcileMultiPanelObservations(panelPayloads, null);
    const completeness = assessEvidenceCompleteness({
      views: panelPayloads,
      packageShape: 'RECTANGULAR',
      reconciledDeclarations: reconciled.reconciledDeclarations,
      conflicts: reconciled.conflicts,
    });

    assert.equal(completeness.allPanelsCovered, false);
    assert.deepEqual(completeness.missingRequiredPanels, ['BACK']);
    assert.equal(completeness.captureGuidance.recommended_next_panel, 'BACK');
  });

  test('down-weights duplicate views supplied by view registration summary', () => {
    const panelPayloads = [
      {
        imageId: 'img-1',
        panelType: 'PDP',
        quality: { blurScore: 120, glarePercentage: 0, isBlurry: false },
        textBlocks: [{ text: 'Country of Origin: India', confidence: 0.96 }],
      },
      {
        imageId: 'img-2',
        panelType: 'PDP',
        quality: { blurScore: 120, glarePercentage: 0, isBlurry: false },
        textBlocks: [{ text: 'Country of Origin: India', confidence: 0.96 }],
      },
    ];

    const regSummary = {
      duplicate_view_ids: ['img-2'],
      view_registration_confidence: { 'img-1': 1.0, 'img-2': 0.9 },
    };

    const reconciled = reconcileMultiPanelObservations(panelPayloads, regSummary);
    const obs = reconciled.reconciledDeclarations.country_of_origin.observations;
    assert.equal(obs[0].imageId, 'img-1');
    assert.ok(obs[1].compositeScore < obs[0].compositeScore);
  });

  test('processInspectionImagesPipeline processes ALL images sequentially and reconciles observations', async () => {
    const ocrCalls = [];
    const mockOcr = async (filePath, panelType) => {
      ocrCalls.push({ filePath, panelType });
      if (panelType === 'PDP') {
        return {
          engine: 'mock-paddle',
          is_mock: false,
          image_metadata: { width: 800, height: 600, blur_score: 160, glare_percentage: 2, is_blurry: false },
          surface_map: { panel_type: 'PDP', boundary_detected: true },
          font_calibration: { is_calibrated: true, min_statutory_font_mm: 2.6 },
          text_blocks: [
            { text: 'Generic Name: Pure Forest Honey', confidence: 0.95, panel_type: 'PDP', estimated_font_height_px: 26 },
            { text: 'Net Quantity: 500 g', confidence: 0.98, panel_type: 'PDP', estimated_font_height_px: 28 },
            { text: 'MRP Rs. 350.00 (inclusive of all taxes)', confidence: 0.99, panel_type: 'PDP', estimated_font_height_px: 30 },
            { text: 'USP: Rs. 0.70 / g', confidence: 0.95, panel_type: 'PDP', estimated_font_height_px: 22 },
          ],
        };
      }
      return {
        engine: 'mock-paddle',
        is_mock: false,
        image_metadata: { width: 800, height: 600, blur_score: 150, glare_percentage: 3, is_blurry: false },
        surface_map: { panel_type: 'BACK', boundary_detected: true },
        text_blocks: [
          {
            text: 'Packed by: Himalayan Naturals Ltd, Sector 18, Gurugram, Haryana - 122015',
            confidence: 0.95,
            panel_type: 'BACK',
          },
          { text: 'Country of Origin: India', confidence: 0.97, panel_type: 'BACK' },
          { text: 'Date of Packing: 11/2026', confidence: 0.95, panel_type: 'BACK' },
          { text: 'Best Before 12 Months from Packing', confidence: 0.93, panel_type: 'BACK' },
          { text: 'Consumer Care: 1800-112-233 | help@himalayannaturals.in', confidence: 0.94, panel_type: 'BACK' },
        ],
      };
    };

    const images = [
      { id: 'v1', panelType: 'PDP', filePath: '/tmp/fake-pdp.jpg' },
      { id: 'v2', panelType: 'BACK', filePath: '/tmp/fake-back.jpg' },
    ];

    const result = await processInspectionImagesPipeline({
      images,
      dimensions: { height_cm: 15, width_cm: 10 },
      packageShape: 'RECTANGULAR',
      pdpAreaSqCm: 150,
      ocrExecutor: mockOcr,
      reconcileExecutor: async () => null,
    });

    assert.equal(ocrCalls.length, 2);
    const nonProvisionalFailures = result.evaluations.filter(
      (e) => !e.isProvisional && e.status !== RuleStatus.COMPLIANT
    );
    assert.deepEqual(nonProvisionalFailures, []);
    assert.equal(result.multiPanelSummary.panelCount, 2);
    assert.equal(result.multiPanelSummary.allPanelsCovered, true);
    assert.deepEqual(result.multiPanelSummary.coveredPanels, ['PDP', 'BACK']);
  });

  test('processInspectionImagesPipeline resolves AUTO panelType using OCR classification & avoids side collisions', async () => {
    const mockOcr = async (filePath) => {
      if (filePath.includes('1')) {
        return {
          engine: 'mock',
          is_mock: false,
          detected_panel_type: 'PDP',
          panel_detection_confidence: 0.91,
          image_metadata: { width: 800, height: 600, blur_score: 140, glare_percentage: 1, is_blurry: false },
          surface_map: { panel_type: 'PDP', detected_panel_type: 'PDP', boundary_detected: true },
          text_blocks: [{ text: 'MRP Rs. 60.00 (inclusive of all taxes)', confidence: 0.98 }],
        };
      }
      if (filePath.includes('2')) {
        return {
          engine: 'mock',
          is_mock: false,
          detected_panel_type: 'SIDE_LEFT',
          panel_detection_confidence: 0.84,
          image_metadata: { width: 800, height: 600, blur_score: 140, glare_percentage: 1, is_blurry: false },
          surface_map: { panel_type: 'SIDE_LEFT', detected_panel_type: 'SIDE_LEFT', boundary_detected: true },
          text_blocks: [{ text: 'Store in a cool dry place', confidence: 0.94 }],
        };
      }
      return {
        engine: 'mock',
        is_mock: false,
        detected_panel_type: 'SIDE_LEFT',
        panel_detection_confidence: 0.82,
        image_metadata: { width: 800, height: 600, blur_score: 140, glare_percentage: 1, is_blurry: false },
        surface_map: { panel_type: 'SIDE_LEFT', detected_panel_type: 'SIDE_LEFT', boundary_detected: true },
        text_blocks: [{ text: 'Net Quantity: 100 g', confidence: 0.95 }],
      };
    };

    const images = [
      { id: 'v1', panelType: 'AUTO', filePath: '/tmp/cam-1.jpg' },
      { id: 'v2', panelType: 'AUTO', filePath: '/tmp/cam-2.jpg' },
      { id: 'v3', panelType: 'AUTO', filePath: '/tmp/cam-3.jpg' },
    ];

    const result = await processInspectionImagesPipeline({
      images,
      dimensions: { height_cm: 12, width_cm: 8 },
      packageShape: 'RECTANGULAR',
      pdpAreaSqCm: 96,
      ocrExecutor: mockOcr,
      reconcileExecutor: async () => null,
    });

    assert.equal(images[0].panelType, 'PDP');
    assert.equal(images[0].panelAutoDetected, true);
    assert.equal(images[1].panelType, 'SIDE_LEFT');
    assert.equal(images[2].panelType, 'SIDE_RIGHT');
    assert.deepEqual(result.multiPanelSummary.coveredPanels, ['PDP', 'SIDE_LEFT', 'SIDE_RIGHT']);
  });

  test('getInspectionRecord restores inspection snapshot from disk after in-memory store clear', () => {
    const testId = 'insp-snap-test-1';
    const dir = path.join(env.STORAGE_DIR, testId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'session.json'),
      JSON.stringify({ inspectionId: testId, productName: 'Snapshot Cookie', status: 'COMPLETED' }),
      'utf-8'
    );
    inspectionsStore.delete(testId);

    try {
      const restored = getInspectionRecord(testId);
      assert.equal(restored?.inspectionId, testId);
      assert.equal(restored?.productName, 'Snapshot Cookie');
    } finally {
      inspectionsStore.delete(testId);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
