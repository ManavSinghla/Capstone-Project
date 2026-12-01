/**
 * ml-hybrid.test.js — Verifies Neuro-Symbolic ML Hybrid recovery & /api/v1/ml/metrics
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import app from '../src/app.js';
import { normalizeDeclarations } from '../src/compliance-engine/normalizer.js';
import { runComplianceCheck } from '../src/compliance-engine/index.js';
import { DEFAULT_RULES } from '../src/routes/api.router.js';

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

describe('Neuro-Symbolic ML Hybrid Normalization & API', () => {
  test('recovers unlabeled manufacturer & generic name via ML predictions when regex cannot match', () => {
    const textBlocks = [
      {
        id: '1',
        text: 'Spiced Masala Biscuits',
        confidence: 0.92,
        ml_prediction: 'GENERIC_NAME',
        ml_confidence: 0.88,
        bounding_box: { x_min: 20, y_min: 20, x_max: 240, y_max: 60 },
      },
      {
        id: '2',
        text: 'Sunrise Agro Foods Pvt. Ltd., MIDC Phase II, Pune',
        confidence: 0.91,
        ml_prediction: 'MANUFACTURER',
        ml_confidence: 0.84,
        bounding_box: { x_min: 20, y_min: 200, x_max: 420, y_max: 230 },
      },
      {
        id: '3',
        text: 'MRP Rs. 30.00 (incl. of all taxes)',
        confidence: 0.98,
        ml_prediction: 'MRP',
        ml_confidence: 0.99,
        bounding_box: { x_min: 20, y_min: 100, x_max: 280, y_max: 130 },
      },
    ];

    const declarations = normalizeDeclarations(textBlocks);
    assert.ok(declarations.generic_name);
    assert.strictEqual(declarations.generic_name.extractionSource, 'ML_HYBRID');
    assert.strictEqual(declarations.generic_name.normalizedValue.name, 'Spiced Masala Biscuits');

    assert.ok(declarations.manufacturer);
    assert.strictEqual(declarations.manufacturer.extractionSource, 'ML_HYBRID');
    assert.strictEqual(declarations.manufacturer.normalizedValue.name, 'Sunrise Agro Foods Pvt. Ltd.');

    assert.notStrictEqual(declarations.mrp.extractionSource, 'ML_HYBRID');

    const check = runComplianceCheck({
      textBlocks,
      pdpAreaSqCm: 120,
      ruleVersions: DEFAULT_RULES,
    });
    const genericRule = check.evaluations.find((e) => e.ruleCode === 'RULE_6_1_B_GENERIC_NAME');
    assert.strictEqual(genericRule.status, 'COMPLIANT');
  });

  test('ignores low-confidence ML predictions below 0.65 threshold', () => {
    const declarations = normalizeDeclarations([
      {
        id: '1',
        text: 'Crispy Fresh',
        confidence: 0.95,
        ml_prediction: 'GENERIC_NAME',
        ml_confidence: 0.52,
        bounding_box: { x_min: 10, y_min: 10, x_max: 100, y_max: 30 },
      },
    ]);
    assert.strictEqual(declarations.generic_name, undefined);
  });

  test('GET /api/v1/ml/metrics returns real dataset composition and evaluation metrics', async () => {
    const res = await fetch(`${baseUrl}/api/v1/ml/metrics`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.ok(body.datasets.source_datasets.length >= 3);
    assert.ok(body.models.declaration_classifier.test_metrics.ml_macro_f1 > 0.9);
    assert.ok(body.models.dark_pattern_prominence_scorer.test_macro_f1 > 0.9);
  });

  test('Rule 7 Table-I evaluates calibrated mm font height when fontCalibration context is provided', () => {
    const resFail = runComplianceCheck({
      declarations: {},
      pdpAreaSqCm: 150, // requires >= 2.5 mm
      ruleVersions: DEFAULT_RULES,
      context: {
        minObservedFontHeightMm: 1.65,
        fontCalibration: {
          is_calibrated: true,
          calibration_method: 'ARUCO_MARKER',
          pixels_per_mm: 5.2,
          min_statutory_font_mm: 1.65,
        },
      },
    });
    const r7Fail = resFail.evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE');
    assert.strictEqual(r7Fail.status, 'NON_COMPLIANT');
    assert.strictEqual(r7Fail.metadata.calibrationMethod, 'ARUCO_MARKER');
    assert.strictEqual(r7Fail.metadata.observedMm, 1.65);

    const resPass = runComplianceCheck({
      declarations: {},
      pdpAreaSqCm: 150,
      ruleVersions: DEFAULT_RULES,
      context: {
        minObservedFontHeightMm: 3.1,
        fontCalibration: {
          is_calibrated: true,
          calibration_method: 'PACKAGE_CONTOUR',
          pixels_per_mm: 4.0,
          min_statutory_font_mm: 3.1,
        },
      },
    });
    const r7Pass = resPass.evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE');
    assert.strictEqual(r7Pass.status, 'COMPLIANT');
    assert.strictEqual(r7Pass.metadata.calibrationMethod, 'PACKAGE_CONTOUR');
  });
});
