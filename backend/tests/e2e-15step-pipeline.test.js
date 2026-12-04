/**
 * e2e-15step-pipeline.test.js — End-to-End 15-Step Stateful Pipeline, HITL Sync,
 * PDF Stratification, and benchmark-eval-cli.js Verification
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import app from '../src/app.js';
import {
  processInspectionImagesPipeline,
} from '../src/routes/api.router.js';
import { saveInspectionRecord } from '../src/services/inspection-repository.service.js';
import { generateCompliancePdfBuffer } from '../src/services/pdf-report.service.js';
import { NegativeEvidenceState } from '../src/compliance-engine/negative-evidence.js';
import { SessionLifecycleStatus } from '../src/compliance-engine/adaptive-optimizer.js';
import { RuleStatus } from '../src/compliance-engine/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '../src/services/benchmark-eval-cli.js');

let server;
let baseUrl;

before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

function makeRegionGrid({ blur = 160, glare = 0.01, shadow = 0.02, contrast = 0.42, pxPerMm = 18.0, fineEdge = 0.0 } = {}) {
  const cells = [];
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      cells.push({
        row,
        col,
        u_min: col / 4,
        v_min: row / 4,
        u_max: (col + 1) / 4,
        v_max: (row + 1) / 4,
        blur_score: blur,
        glare_ratio: glare,
        shadow_ratio: shadow,
        contrast_score: contrast,
        local_px_per_mm: pxPerMm,
        perspective_angle_deg: 2.0,
        curvature_penalty: 0.0,
        fine_text_edge_density: fineEdge,
        is_rectified: pxPerMm != null,
      });
    }
  }
  return cells;
}

describe('E2E 15-Step Stateful Pipeline — Incremental Captures, Negative Evidence & Termination', () => {
  test('progresses incrementally across PDP -> blurry BACK -> duplicate BACK -> sharp close-up BACK -> HITL PATCH -> PDF', async () => {
    const reconcilePayloads = [];
    const mockOcr = async (filePath) => {
      if (filePath.includes('pdp')) {
        return {
          engine: 'paddleocr',
          is_mock: false,
          perceptual_hash: '0123456789abcdef',
          image_metadata: { width: 1000, height: 800, blur_score: 175, glare_percentage: 1.5, is_blurry: false },
          surface_map: { panel_type: 'PDP', boundary_detected: true, curvature_score: 0.0, perspective_skew_deg: 2.0 },
          local_calibration: {
            method: 'ARUCO_MARKER',
            is_calibrated: true,
            is_valid: true,
            global_px_per_mm: 18.0,
            aruco_marker_ids: [7],
            uncertainty_std_ratio: 0.03,
          },
          region_telemetry: makeRegionGrid({ blur: 175, glare: 0.01, pxPerMm: 18.0 }),
          illumination_prominence: {
            illumination_normalized: true,
            glare_percentage: 1.5,
            shadow_percentage: 2.0,
            mean_local_contrast: 0.44,
            risk_indicators: { low_printed_prominence: false, glare_affected: false },
          },
          text_blocks: [
            { id: 'b1', text: 'Generic Name: Digestive Biscuits', confidence: 0.97, estimated_font_height_px: 54, bounding_box: { x_min: 40, y_min: 40, x_max: 420, y_max: 94 } },
            { id: 'b2', text: 'Net Quantity: 200 g', confidence: 0.98, estimated_font_height_px: 54, bounding_box: { x_min: 40, y_min: 110, x_max: 260, y_max: 164 } },
            { id: 'b3', text: 'MRP Rs. 40.00 (incl. of all taxes)', confidence: 0.99, estimated_font_height_px: 58, bounding_box: { x_min: 40, y_min: 180, x_max: 460, y_max: 238 } },
          ],
        };
      }
      if (filePath.includes('blur')) {
        return {
          engine: 'paddleocr',
          is_mock: false,
          perceptual_hash: 'fedcba9876543210',
          image_metadata: { width: 1000, height: 800, blur_score: 28, glare_percentage: 32, is_blurry: true },
          surface_map: { panel_type: 'BACK', boundary_detected: true, curvature_score: 0.0, perspective_skew_deg: 12.0 },
          local_calibration: { method: 'UNCALIBRATED', is_calibrated: false, is_valid: false, fallback_reason: 'Blurry frame' },
          region_telemetry: makeRegionGrid({ blur: 28, glare: 0.32, contrast: 0.14, pxPerMm: null }),
          illumination_prominence: {
            illumination_normalized: true,
            glare_percentage: 32.0,
            shadow_percentage: 4.0,
            mean_local_contrast: 0.14,
            risk_indicators: { glare_affected: true, poor_image_resolution: true, uncertain_visual_evidence: true },
          },
          text_blocks: [],
        };
      }
      return {
        engine: 'paddleocr',
        is_mock: false,
        perceptual_hash: 'aaaa1111bbbb2222',
        image_metadata: { width: 1000, height: 800, blur_score: 180, glare_percentage: 0.5, is_blurry: false },
        surface_map: { panel_type: 'BACK', boundary_detected: true, curvature_score: 0.0, perspective_skew_deg: 1.0 },
        local_calibration: {
          method: 'ARUCO_MARKER',
          is_calibrated: true,
          is_valid: true,
          global_px_per_mm: 18.0,
          aruco_marker_ids: [8],
          uncertainty_std_ratio: 0.03,
        },
        region_telemetry: makeRegionGrid({ blur: 180, glare: 0.005, contrast: 0.45, pxPerMm: 18.0, fineEdge: 0.0 }),
        illumination_prominence: {
          illumination_normalized: true,
          glare_percentage: 0.5,
          shadow_percentage: 1.0,
          mean_local_contrast: 0.45,
          risk_indicators: {},
        },
        text_blocks: [
          { id: 'c1', text: 'Manufactured by: Acme Foods Pvt Ltd, Bengaluru - 560058', confidence: 0.96, estimated_font_height_px: 52, bounding_box: { x_min: 40, y_min: 40, x_max: 600, y_max: 92 } },
          { id: 'c2', text: 'Mfg Date: 10/2026', confidence: 0.95, estimated_font_height_px: 52, bounding_box: { x_min: 40, y_min: 110, x_max: 240, y_max: 162 } },
          { id: 'c3', text: 'Country of Origin: India', confidence: 0.97, estimated_font_height_px: 52, bounding_box: { x_min: 40, y_min: 180, x_max: 280, y_max: 232 } },
          // Deliberately omit customer_care on high-detectability sharp BACK capture
        ],
      };
    };

    const mockReconcile = async (reqBody) => {
      reconcilePayloads.push(reqBody);
      const views = reqBody.views || [];
      const dupTransforms = [];
      const dupIds = [];
      const blurViews = views.filter((v) => v.image_id.startsWith('img-back-blur'));
      if (blurViews.length >= 2) {
        dupIds.push(blurViews[1].image_id);
        dupTransforms.push({
          source_image_id: blurViews[0].image_id,
          target_image_id: blurViews[1].image_id,
          relationship: 'SAME_SURFACE_DUPLICATE',
          orb_good_matches: 42,
          ransac_inliers: 35,
          overlap_ratio: 0.91,
          viewpoint_similarity: 0.95,
          phash_distance: 2,
          correlation_group_id: 'cg-dup-back',
        });
      }
      return {
        registration: {
          total_views: views.length,
          effective_distinct_views: views.length - dupIds.length,
          duplicate_view_ids: dupIds,
          registration_transforms: dupTransforms,
        },
      };
    };

    // --- Round 1: Single PDP capture ---
    const images = [{ id: 'img-pdp', panelType: 'PDP', filePath: '/tmp/pdp.jpg' }];
    const step1 = await processInspectionImagesPipeline({
      inspectionId: 'e2e-insp-1',
      images,
      dimensions: { height_cm: 15, width_cm: 10 },
      packageShape: 'RECTANGULAR',
      pdpAreaSqCm: 150,
      captureBudget: 5,
      stepIndex: 1,
      ocrExecutor: mockOcr,
      reconcileExecutor: mockReconcile,
    });

    // Verify reconcileExecutor receives new M1/M2 telemetry fields
    assert.strictEqual(reconcilePayloads[0].views[0].perceptual_hash, '0123456789abcdef');
    assert.ok(reconcilePayloads[0].views[0].local_calibration);
    assert.ok(reconcilePayloads[0].views[0].illumination_prominence);
    assert.deepStrictEqual(reconcilePayloads[0].views[0].image_dimensions, { width: 1000, height: 800 });

    assert.strictEqual(step1.negativeEvidence.mrp.state, NegativeEvidenceState.PRESENT_VERIFIED);
    assert.strictEqual(step1.negativeEvidence.manufacturer.state, NegativeEvidenceState.NOT_CAPTURED);
    assert.strictEqual(step1.sessionStatus, SessionLifecycleStatus.ADDITIONAL_CAPTURE_REQUIRED);
    assert.strictEqual(step1.captureRecommendations[0].actionType, 'CAPTURE_PANEL');
    assert.strictEqual(step1.captureRecommendations[0].targetPanel, 'BACK');
    assert.strictEqual(step1.prominenceAnalysis.advisoryOnly, true);
    assert.strictEqual(step1.measurementIntervals[0].verdict, RuleStatus.COMPLIANT);

    // --- Round 2: Blurry & glare BACK capture -> UNREADABLE (never MISSING_CONFIRMED) ---
    images.push({ id: 'img-back-blur-1', panelType: 'BACK', filePath: '/tmp/back-blur-1.jpg' });
    const step2 = await processInspectionImagesPipeline({
      inspectionId: 'e2e-insp-1',
      images,
      dimensions: { height_cm: 15, width_cm: 10 },
      packageShape: 'RECTANGULAR',
      pdpAreaSqCm: 150,
      captureBudget: 5,
      stepIndex: 2,
      priorRecommendations: step1.captureRecommendations,
      ocrExecutor: mockOcr,
      reconcileExecutor: mockReconcile,
    });

    assert.strictEqual(step2.negativeEvidence.manufacturer.state, NegativeEvidenceState.UNREADABLE);
    assert.strictEqual(step2.negativeEvidence.customer_care.state, NegativeEvidenceState.UNREADABLE);
    const mfgEval2 = step2.evaluations.find((e) => e.ruleCode === 'RULE_6_1_A_MANUFACTURER');
    assert.strictEqual(mfgEval2.status, RuleStatus.NEEDS_REVIEW);
    assert.strictEqual(step2.prominenceAnalysis.riskIndicators.glareAffected, true);
    assert.strictEqual(step2.prominenceAnalysis.riskIndicators.poorImageResolution, true);
    assert.strictEqual(step2.sessionStatus, SessionLifecycleStatus.ADDITIONAL_CAPTURE_REQUIRED);

    // --- Round 3: Duplicate blurry BACK capture -> does NOT inflate detectability ---
    images.push({ id: 'img-back-blur-2', panelType: 'BACK', filePath: '/tmp/back-blur-2.jpg' });
    const step3 = await processInspectionImagesPipeline({
      inspectionId: 'e2e-insp-1',
      images,
      dimensions: { height_cm: 15, width_cm: 10 },
      packageShape: 'RECTANGULAR',
      pdpAreaSqCm: 150,
      captureBudget: 5,
      stepIndex: 3,
      priorRecommendations: step2.captureRecommendations,
      ocrExecutor: mockOcr,
      reconcileExecutor: mockReconcile,
    });

    assert.strictEqual(
      step3.detectabilitySummary.byDeclaration.manufacturer.panels.BACK.overallDetectability,
      step2.detectabilitySummary.byDeclaration.manufacturer.panels.BACK.overallDetectability,
      'Duplicate photo must NOT inflate BACK detectability'
    );

    // --- Round 4: Sharp ArUco close-up BACK capture -> customer_care MISSING_CONFIRMED -> NON_COMPLIANT ---
    images.push({ id: 'img-back-sharp', panelType: 'BACK', filePath: '/tmp/back-sharp.jpg' });
    const step4 = await processInspectionImagesPipeline({
      inspectionId: 'e2e-insp-1',
      images,
      dimensions: { height_cm: 15, width_cm: 10 },
      packageShape: 'RECTANGULAR',
      pdpAreaSqCm: 150,
      captureBudget: 5,
      stepIndex: 4,
      priorRecommendations: step3.captureRecommendations,
      ocrExecutor: mockOcr,
      reconcileExecutor: mockReconcile,
    });

    assert.strictEqual(step4.negativeEvidence.manufacturer.state, NegativeEvidenceState.PRESENT_VERIFIED);
    assert.strictEqual(step4.negativeEvidence.customer_care.state, NegativeEvidenceState.MISSING_CONFIRMED);
    const careEval4 = step4.evaluations.find((e) => e.ruleCode === 'RULE_6_2_CUSTOMER_CARE');
    assert.strictEqual(careEval4.status, RuleStatus.NON_COMPLIANT);
    assert.strictEqual(step4.sessionStatus, SessionLifecycleStatus.EVIDENCE_SUFFICIENT);

    // --- Persist to store & verify HTTP telemetry + HITL PATCH Steps 11-14 sync + PDF ---
    const recordId = 'insp-e2e-http-sync';
    saveInspectionRecord(recordId, {
      inspectionId: recordId,
      ownerId: null,
      productName: 'Digestive Biscuits',
      packageShape: 'RECTANGULAR',
      dimensions: { height_cm: 15, width_cm: 10 },
      pdpAreaSqCm: 150,
      images,
      ...step4,
      createdAt: new Date().toISOString(),
    });

    const detRes = await fetch(`${baseUrl}/api/v1/inspections/${recordId}/detectability`);
    assert.strictEqual(detRes.status, 200);
    const detBody = await detRes.json();
    assert.ok(detBody.detectabilitySummary.byDeclaration.mrp);

    const uncRes = await fetch(`${baseUrl}/api/v1/inspections/${recordId}/uncertainty`);
    assert.strictEqual(uncRes.status, 200);
    const uncBody = await uncRes.json();
    assert.ok(uncBody.measurementIntervals.length >= 1);

    const promRes = await fetch(`${baseUrl}/api/v1/inspections/${recordId}/prominence`);
    assert.strictEqual(promRes.status, 200);
    const promBody = await promRes.json();
    assert.strictEqual(promBody.prominenceAnalysis.advisoryOnly, true);

    // HITL PATCH on customer_care updates negativeEvidence + evaluations atomically
    const patchRes = await fetch(`${baseUrl}/api/v1/inspections/${recordId}/declarations/customer_care`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        normalizedValue: { phone: '1800-111-2222', email: 'care@acme.in' },
      }),
    });
    assert.strictEqual(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.strictEqual(patchBody.negativeEvidence.customer_care.state, NegativeEvidenceState.PRESENT_VERIFIED);
    assert.strictEqual(
      patchBody.evaluations.find((e) => e.ruleCode === 'RULE_6_2_CUSTOMER_CARE')?.status,
      RuleStatus.COMPLIANT
    );

    // PDF report generation includes stratified research sections cleanly
    const pdfRes = await fetch(`${baseUrl}/api/v1/inspections/${recordId}/report.pdf`);
    assert.strictEqual(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.strictEqual(pdfBuf.subarray(0, 4).toString('ascii'), '%PDF');
    assert.ok(pdfBuf.length > 3000);

    // Direct buffer call with research telemetry also succeeds
    const directPdf = await generateCompliancePdfBuffer({
      inspectionId: recordId,
      productName: 'Digestive Biscuits',
      pdpAreaSqCm: 150,
      overallStatus: patchBody.overallStatus,
      declarations: step4.declarations,
      evaluations: patchBody.evaluations,
      sessionStatus: patchBody.sessionStatus,
      terminationReason: patchBody.terminationReason,
      captureBudget: 5,
      capturesUsed: 4,
      detectabilitySummary: step4.detectabilitySummary,
      negativeEvidence: patchBody.negativeEvidence,
      measurementIntervals: patchBody.measurementIntervals,
      prominenceAnalysis: step4.prominenceAnalysis,
      captureRecommendations: patchBody.captureRecommendations,
    });
    assert.strictEqual(directPdf.subarray(0, 4).toString('ascii'), '%PDF');
  });
});

describe('benchmark-eval-cli.js — Subprocess Ablation Bridge', () => {
  test('executes authentic Node compliance engines across full_system and ablation configs', () => {
    const blurrySingleViewCase = {
      caseId: 'cli-test-1',
      packageShape: 'RECTANGULAR',
      dimensions: { height_cm: 15, width_cm: 10 },
      views: [
        {
          imageId: 'v-blur',
          panelType: 'PDP',
          quality: { blurScore: 25, glarePercentage: 30, localContrastMean: 0.12 },
          localCalibration: { method: 'UNCALIBRATED', is_calibrated: false, is_valid: false },
          textBlocks: [{ text: 'Net Quantity: 100 g', confidence: 0.94, estimated_font_height_px: 26 }],
        },
      ],
    };

    const fullOut = JSON.parse(
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify({ ...blurrySingleViewCase, ablationConfig: 'full_system' }),
        encoding: 'utf-8',
      })
    );
    assert.strictEqual(fullOut.success, true);
    assert.strictEqual(fullOut.negativeEvidence.mrp.state, NegativeEvidenceState.UNREADABLE);
    assert.strictEqual(
      fullOut.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP')?.status,
      RuleStatus.NEEDS_REVIEW
    );

    const noNeOut = JSON.parse(
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify({ ...blurrySingleViewCase, ablationConfig: 'no_negative_evidence' }),
        encoding: 'utf-8',
      })
    );
    assert.strictEqual(noNeOut.success, true);
    assert.strictEqual(noNeOut.negativeEvidence.mrp.state, NegativeEvidenceState.MISSING_CONFIRMED);
    assert.strictEqual(
      noNeOut.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP')?.status,
      RuleStatus.NON_COMPLIANT
    );

    // Batch mode execution
    const batchOut = JSON.parse(
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify({
          ablationConfig: 'baseline',
          cases: [blurrySingleViewCase],
        }),
        encoding: 'utf-8',
      })
    );
    assert.strictEqual(batchOut.success, true);
    assert.strictEqual(batchOut.results.length, 1);
    assert.strictEqual(batchOut.results[0].ablationFlags.useDetectabilityMapping, false);
    assert.strictEqual(batchOut.results[0].ablationFlags.useNegativeEvidence, false);
  });
});
