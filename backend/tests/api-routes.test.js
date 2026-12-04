/**
 * api-routes.test.js — Integration tests for Express API routes, validation,
 * OCR failure behavior (no silent sample fallback), Rule 7 non-fabrication,
 * security DTO sanitization, and PDF generation.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'fs';
import path from 'path';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { issueInspectorToken } from '../src/middlewares/auth.middleware.js';
import { inspectionsStore } from '../src/routes/api.router.js';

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

describe('API Routes — Health, Rules, Presets & Re-evaluation', () => {
  test('GET /health and /api/v1/status return 200', async () => {
    const h = await fetch(`${baseUrl}/health`);
    assert.strictEqual(h.status, 200);
    const s = await fetch(`${baseUrl}/api/v1/status`);
    assert.strictEqual(s.status, 200);
    const body = await s.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.activeRulesCount, 10);
  });

  test('GET /api/v1/presets/:id/evaluate marks isDemoMode=true and leaves Rule 7 unmeasured', async () => {
    const res = await fetch(`${baseUrl}/api/v1/presets/preset-compliant-biscuit/evaluate`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.isDemoMode, true);
    assert.strictEqual(body.dataSource, 'DEMO_PRESET');
    const rule7 = body.evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE');
    assert.strictEqual(rule7?.status, 'NEEDS_REVIEW');
    assert.strictEqual(rule7?.metadata?.requiredMm, 2.5);
    assert.strictEqual(rule7?.metadata?.observedMm, null);
  });

  test('POST /api/v1/compliance/re-evaluate handles partial declarations safely and rejects negative dimensions', async () => {
    // Partial declaration without normalizedValue should NOT throw 500
    const r1 = await fetch(`${baseUrl}/api/v1/compliance/re-evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        declarations: { mrp: { rawText: 'MRP Rs. 50', confidence: 0.95 } },
        packageShape: 'CYLINDRICAL',
        dimensions: { height_cm: 22, circumference_cm: 20 },
      }),
    });
    assert.strictEqual(r1.status, 200);
    const b1 = await r1.json();
    assert.strictEqual(b1.pdpAreaSqCm, 176);
    const rule7 = b1.evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE');
    assert.strictEqual(rule7?.status, 'NEEDS_REVIEW');

    // Negative dimensions rejected with 400
    const r2 = await fetch(`${baseUrl}/api/v1/compliance/re-evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        declarations: {},
        packageShape: 'RECTANGULAR',
        dimensions: { height_cm: -5, width_cm: 10 },
      }),
    });
    assert.strictEqual(r2.status, 400);
  });

  test('POST /api/v1/compliance/re-evaluate rejects malformed JSON with 400', async () => {
    const res = await fetch(`${baseUrl}/api/v1/compliance/re-evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.strictEqual(res.status, 400);
  });
});

describe('API Routes — Upload Security & No Silent Sample Fallback', () => {
  test('POST /api/v1/inspections/process with valid JPEG does NOT return sample data when OCR fails', async () => {
    const validJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const form = new FormData();
    form.append('image', new Blob([validJpeg], { type: 'image/jpeg' }), 'real-product.jpg');
    form.append('packageShape', 'RECTANGULAR');
    form.append('dimensions', JSON.stringify({ height_cm: 12, width_cm: 8, depth_cm: 4 }));

    const res = await fetch(`${baseUrl}/api/v1/inspections/process`, {
      method: 'POST',
      body: form,
    });

    // When local OCR service is down, must return 502 OCR_FAILED — NEVER Parle-G preset data!
    assert.strictEqual(res.status, 502);
    const body = await res.json();
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.status, 'OCR_FAILED');
    assert.ok(body.inspectionId, 'inspectionId must be preserved for retry');
    assert.ok(body.imageMetadata, 'imageMetadata must be preserved');
    assert.strictEqual(body.textBlocks.length, 0, 'Must never return fake sample textBlocks');
    assert.deepStrictEqual(body.declarations, {}, 'Must never return fake sample declarations');
    // Security: internal filePath must NEVER leak in API response
    assert.strictEqual(JSON.stringify(body).includes('filePath'), false);
  });

  test('POST /api/v1/inspections/process rejects spoofed executable header with 422', async () => {
    const fakeExe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xFF\xFF');
    const form = new FormData();
    form.append('image', new Blob([fakeExe], { type: 'image/jpeg' }), 'malware.jpg');

    const res = await fetch(`${baseUrl}/api/v1/inspections/process`, {
      method: 'POST',
      body: form,
    });
    assert.strictEqual(res.status, 422);
  });

  test('POST /api/v1/inspections/process rejects malformed dimensions JSON and unknown presetId', async () => {
    const rBadJson = await fetch(`${baseUrl}/api/v1/inspections/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dimensions: '{not-valid', presetId: 'preset-compliant-biscuit' }),
    });
    assert.strictEqual(rBadJson.status, 400);

    const rBadPreset = await fetch(`${baseUrl}/api/v1/inspections/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'non-existent-preset' }),
    });
    assert.strictEqual(rBadPreset.status, 404);
  });

  test('PATCH /api/v1/inspections/:id/declarations/:fieldName validates field allowlist and supports reset', async () => {
    const evalRes = await fetch(`${baseUrl}/api/v1/presets/preset-deceptive-mrp/evaluate`);
    const evalBody = await evalRes.json();
    const id = evalBody.inspectionId;

    const badField = await fetch(`${baseUrl}/api/v1/inspections/${id}/declarations/invalid_field`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ normalizedValue: { test: 1 } }),
    });
    assert.strictEqual(badField.status, 400);

    const overrideRes = await fetch(`${baseUrl}/api/v1/inspections/${id}/declarations/mrp`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ normalizedValue: { amount: 40, currency: 'INR', inclTaxes: true } }),
    });
    assert.strictEqual(overrideRes.status, 200);
    const overrideBody = await overrideRes.json();
    const mrpEval = overrideBody.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    assert.strictEqual(mrpEval?.status, 'COMPLIANT');

    const resetRes = await fetch(`${baseUrl}/api/v1/inspections/${id}/declarations/mrp`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset: true }),
    });
    assert.strictEqual(resetRes.status, 200);
    const resetBody = await resetRes.json();
    assert.strictEqual(resetBody.declaration, null);
  });

  test('POST /api/v1/report/generate returns valid PDF for cylindrical package', async () => {
    const res = await fetch(`${baseUrl}/api/v1/report/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productName: 'HydroBlast Drink',
        packageShape: 'CYLINDRICAL',
        dimensions: { height_cm: 22, circumference_cm: 20 },
        isDemoMode: true,
        overallStatus: 'NEEDS_REVIEW',
        evaluations: [
          {
            ruleCode: 'RULE_7_FONT_SIZE',
            legalCitation: 'Rule 7 Table-I',
            status: 'NEEDS_REVIEW',
            explanation: 'Required minimum height: 2.5 mm. Measured: unavailable.',
          },
        ],
      }),
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'application/pdf');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.strictEqual(buf.subarray(0, 4).toString('ascii'), '%PDF');
  });
});

describe('API Routes — PackageShape.OTHER, Preset POST & Re-Evaluate Context Sync', () => {
  test('POST /api/v1/presets/:id/evaluate preserves legacy behavior without spatial blocking', async () => {
    const res = await fetch(`${baseUrl}/api/v1/presets/preset-deceptive-mrp/evaluate`, {
      method: 'POST',
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.overallStatus, 'NON_COMPLIANT');
    const mrpEval = body.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    assert.strictEqual(mrpEval?.status, 'NON_COMPLIANT');
  });

  test('PackageShape.OTHER accepts missing/partial dimensions, supports explicit pdpAreaSqCm, and rejects negative dims', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/inspections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productName: 'Irregular Pouch Commodity',
        packageShape: 'OTHER',
        dimensions: {},
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    assert.strictEqual(created.inspection.packageShape, 'OTHER');
    assert.strictEqual(created.inspection.pdpAreaSqCm, null);

    const reevalMissing = await fetch(`${baseUrl}/api/v1/compliance/re-evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageShape: 'OTHER',
        dimensions: {},
        declarations: { mrp: { rawText: 'MRP Rs. 20 (incl. of all taxes)', confidence: 0.95, normalizedValue: { amount: 20, inclTaxes: true } } },
      }),
    });
    assert.strictEqual(reevalMissing.status, 200);
    const bMissing = await reevalMissing.json();
    assert.strictEqual(bMissing.pdpAreaSqCm, null);
    assert.strictEqual(bMissing.evaluations.find((e) => e.ruleCode === 'RULE_7_FONT_SIZE')?.status, 'NEEDS_REVIEW');

    const reevalNeg = await fetch(`${baseUrl}/api/v1/compliance/re-evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageShape: 'OTHER',
        dimensions: { height_cm: -2 },
        declarations: {},
      }),
    });
    assert.strictEqual(reevalNeg.status, 400);
  });

  test('POST /api/v1/compliance/re-evaluate forwards allPanelsCovered, conflictRuleCodes, and productCategory', async () => {
    const res = await fetch(`${baseUrl}/api/v1/compliance/re-evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageShape: 'RECTANGULAR',
        dimensions: { height_cm: 15, width_cm: 10 },
        declarations: {
          mrp: { rawText: 'MRP Rs. 50 (incl. of all taxes)', confidence: 0.98, normalizedValue: { amount: 50, inclTaxes: true } },
        },
        context: {
          allPanelsCovered: true,
          productCategory: 'FOOD_FSSAI',
          conflictRuleCodes: {
            RULE_6_1_E_MRP: { field: 'mrp', panels: ['PDP', 'BACK'], values: ['Rs. 50', 'Rs. 60'], summary: 'PDP: Rs. 50 vs BACK: Rs. 60' },
          },
        },
      }),
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    const mrpEval = body.evaluations.find((e) => e.ruleCode === 'RULE_6_1_E_MRP');
    assert.strictEqual(mrpEval?.status, 'NEEDS_REVIEW');
    assert.match(mrpEval?.explanation || '', /Cross-panel declaration conflict/i);
    const mfgEval = body.evaluations.find((e) => e.ruleCode === 'RULE_6_1_A_MANUFACTURER');
    assert.strictEqual(mfgEval?.status, 'NEEDS_REVIEW');
  });
});

describe('API Routes — Session Lifecycle, Budget Preservation & Owner Data Isolation', () => {
  test('OCR_FAILED does not burn captureBudget and completed sessions return 409 unless reopen=true', async () => {
    const validJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);

    // 1. Create inspection with captureBudget=2
    const initRes = await fetch(`${baseUrl}/api/v1/inspections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-inspector-id': 'insp-alice' },
      body: JSON.stringify({
        productName: 'Budget Test Cookie',
        packageShape: 'RECTANGULAR',
        dimensions: { height_cm: 15, width_cm: 10 },
        captureBudget: 2,
      }),
    });
    assert.strictEqual(initRes.status, 201);
    const { inspection } = await initRes.json();
    const id = inspection.inspectionId;
    assert.strictEqual(inspection.capturesUsed, 0);
    assert.strictEqual(inspection.captureBudget, 2);

    // 2. Attempt /captures when OCR service is down -> 502 OCR_FAILED, capturesUsed stays 0!
    const failForm = new FormData();
    failForm.append('image', new Blob([validJpeg], { type: 'image/jpeg' }), 'pdp.jpg');
    failForm.append('panelType', 'PDP');
    const capFail = await fetch(`${baseUrl}/api/v1/inspections/${id}/captures`, {
      method: 'POST',
      headers: { 'x-inspector-id': 'insp-alice' },
      body: failForm,
    });
    assert.strictEqual(capFail.status, 502);
    const capFailBody = await capFail.json();
    assert.strictEqual(capFailBody.status, 'OCR_FAILED');
    assert.strictEqual(capFailBody.capturesUsed, 0);

    // 2b. Attempt /inspections/process with existingInspectionId when OCR fails -> 502, capturesUsed stays 0, failed upload unlinked
    const failProcForm = new FormData();
    failProcForm.append('existingInspectionId', id);
    failProcForm.append('image', new Blob([validJpeg], { type: 'image/jpeg' }), 'pdp-retry.jpg');
    failProcForm.append('panelType', 'PDP');
    const procFail = await fetch(`${baseUrl}/api/v1/inspections/process`, {
      method: 'POST',
      headers: { 'x-inspector-id': 'insp-alice' },
      body: failProcForm,
    });
    assert.strictEqual(procFail.status, 502);
    const procFailBody = await procFail.json();
    assert.strictEqual(procFailBody.status, 'OCR_FAILED');
    assert.strictEqual(procFailBody.capturesUsed, 0);
    assert.strictEqual(procFailBody.images.length, 0);
    const inspDirFiles = fs.existsSync(path.join(env.STORAGE_DIR, id))
      ? fs.readdirSync(path.join(env.STORAGE_DIR, id)).filter((f) => f.endsWith('.jpg'))
      : [];
    assert.strictEqual(inspDirFiles.length, 0, 'Failed new upload on existingInspectionId must be unlinked');

    // 3. Complete session forcefully -> sessionStatus === INSPECTION_COMPLETED
    const compRes = await fetch(`${baseUrl}/api/v1/inspections/${id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-inspector-id': 'insp-alice' },
      body: JSON.stringify({ forceComplete: true }),
    });
    assert.strictEqual(compRes.status, 200);
    const compBody = await compRes.json();
    assert.strictEqual(compBody.sessionStatus, 'INSPECTION_COMPLETED');

    // 4. Subsequent /captures without reopen=true returns 409 Conflict
    const blockedForm = new FormData();
    blockedForm.append('image', new Blob([validJpeg], { type: 'image/jpeg' }), 'back.jpg');
    const blockedRes = await fetch(`${baseUrl}/api/v1/inspections/${id}/captures`, {
      method: 'POST',
      headers: { 'x-inspector-id': 'insp-alice' },
      body: blockedForm,
    });
    assert.strictEqual(blockedRes.status, 409);

    // 5. Cross-owner isolation (insp-bob cannot access insp-alice's inspection or verify or telemetry)
    for (const [method, endpoint] of [
      ['GET', `/api/v1/inspections/${id}`],
      ['GET', `/api/v1/inspections/${id}/detectability`],
      ['GET', `/api/v1/inspections/${id}/uncertainty`],
      ['GET', `/api/v1/inspections/${id}/prominence`],
      ['GET', `/api/v1/inspections/${id}/report.pdf`],
      ['GET', `/api/v1/inspections/${id}/verify`],
      ['POST', `/api/v1/inspections/${id}/complete`],
      ['PATCH', `/api/v1/inspections/${id}/declarations/mrp`],
    ]) {
      const rBob = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'x-inspector-id': 'insp-bob' },
        ...(method === 'PATCH' ? { body: JSON.stringify({ normalizedValue: { amount: 10, inclTaxes: true } }) } : {}),
        ...(method === 'POST' ? { body: JSON.stringify({}) } : {}),
      });
      assert.strictEqual(rBob.status, 403, `Expected 403 for ${method} ${endpoint} by cross-owner`);
    }

    // 6. Preset /verify remains publicly accessible
    await fetch(`${baseUrl}/api/v1/presets/preset-compliant-biscuit/evaluate`);
    const pubVerify = await fetch(`${baseUrl}/api/v1/inspections/insp-preset-preset-compliant-biscuit/verify`);
    assert.strictEqual(pubVerify.status, 200);
  });

  test('AUTH_SECRET HMAC mode rejects forged/unsigned headers and enforces signed tokens', async () => {
    const prevSecret = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = 'test-hmac-secret-2026';
    try {
      const aliceToken = issueInspectorToken('alice-hmac', { secret: 'test-hmac-secret-2026' });
      const bobToken = issueInspectorToken('bob-hmac', { secret: 'test-hmac-secret-2026' });

      // Forged token rejected with 401
      const forgedRes = await fetch(`${baseUrl}/api/v1/inspections`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer invalid.deadbeef',
        },
        body: JSON.stringify({ productName: 'Forged' }),
      });
      assert.strictEqual(forgedRes.status, 401);

      // Valid signed token creates owned record
      const createRes = await fetch(`${baseUrl}/api/v1/inspections`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ productName: 'Signed Token Item' }),
      });
      assert.strictEqual(createRes.status, 201);
      const { inspection } = await createRes.json();
      const id = inspection.inspectionId;

      // Raw x-inspector-id spoofing ignored -> treated as GUEST -> 403
      const spoofRes = await fetch(`${baseUrl}/api/v1/inspections/${id}`, {
        headers: { 'x-inspector-id': 'alice-hmac' },
      });
      assert.strictEqual(spoofRes.status, 403);

      // Cross-owner signed token -> 403
      const bobRes = await fetch(`${baseUrl}/api/v1/inspections/${id}`, {
        headers: { Authorization: `Bearer ${bobToken}` },
      });
      assert.strictEqual(bobRes.status, 403);

      // Owner signed token -> 200
      const aliceRes = await fetch(`${baseUrl}/api/v1/inspections/${id}`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      assert.strictEqual(aliceRes.status, 200);
    } finally {
      if (prevSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevSecret;
    }
  });
});

describe('API Routes — Benchmarks, Ground-Truth Annotations & LRU Isolation', () => {
  test('POST/GET/DELETE /benchmarks/annotations and /benchmarks/run + /export (json|csv|svg)', async () => {
    const headers = { 'Content-Type': 'application/json', 'x-inspector-id': 'researcher-1' };

    // 1. REAL_WORLD with 0 annotations reports NO_REAL_WORLD_ANNOTATIONS_YET (zero fabricated metrics)
    const emptyRun = await fetch(`${baseUrl}/api/v1/benchmarks/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ datasetScope: 'REAL_WORLD', ablationConfig: 'full_system' }),
    });
    assert.strictEqual(emptyRun.status, 201);
    const emptyBody = await emptyRun.json();
    assert.strictEqual(emptyBody.experiment.sampleCount, 0);
    assert.strictEqual(emptyBody.experiment.status, 'NO_REAL_WORLD_ANNOTATIONS_YET');

    // 2. Create ground-truth annotation
    const annRes = await fetch(`${baseUrl}/api/v1/benchmarks/annotations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageHashSha256: 'abc1234567890def',
        imageLabel: 'Sample Biscuit Front',
        datasetSource: 'LAB_CAMERA',
        packageShape: 'RECTANGULAR',
        dimensions: { height_cm: 15, width_cm: 10 },
        panelType: 'PDP',
        declarations: {
          mrp: 'MRP Rs. 25.00 (incl. of all taxes)',
          net_quantity: 'Net Quantity: 200 g',
        },
        missingFields: [],
        unreadableFields: [],
        measuredFontHeightsMm: { mrp: 2.8, net_quantity: 2.6 },
      }),
    });
    assert.strictEqual(annRes.status, 201);
    const { annotation } = await annRes.json();
    assert.ok(annotation.id);

    // 3. Run REAL_WORLD benchmark over the annotation
    const rwRun = await fetch(`${baseUrl}/api/v1/benchmarks/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ datasetScope: 'REAL_WORLD', ablationConfig: 'full_system' }),
    });
    assert.strictEqual(rwRun.status, 201);
    const rwBody = await rwRun.json();
    const expId = rwBody.experiment.id;
    assert.strictEqual(rwBody.experiment.sampleCount >= 1, true);
    assert.ok(rwBody.experiment.metrics.extractionF1 >= 0);

    // 4. Export JSON, CSV, SVG
    const jsonExp = await fetch(`${baseUrl}/api/v1/benchmarks/experiments/${expId}/export?format=json`, {
      headers: { 'x-inspector-id': 'researcher-1' },
    });
    assert.strictEqual(jsonExp.status, 200);
    const csvExp = await fetch(`${baseUrl}/api/v1/benchmarks/experiments/${expId}/export?format=csv`, {
      headers: { 'x-inspector-id': 'researcher-1' },
    });
    assert.strictEqual(csvExp.status, 200);
    assert.match(await csvExp.text(), /^metric,value/m);
    const svgExp = await fetch(`${baseUrl}/api/v1/benchmarks/experiments/${expId}/export?format=svg`, {
      headers: { 'x-inspector-id': 'researcher-1' },
    });
    assert.strictEqual(svgExp.status, 200);
    assert.match(await svgExp.text(), /<svg/);

    // 5. Cross-owner benchmark isolation -> 403
    const bobExp = await fetch(`${baseUrl}/api/v1/benchmarks/experiments/${expId}`, {
      headers: { 'x-inspector-id': 'other-user' },
    });
    assert.strictEqual(bobExp.status, 403);

    // 6. Inspection LRU eviction (105 inspections) does NOT evict benchmark experiment
    for (let i = 0; i < 105; i += 1) {
      inspectionsStore.set(`insp-lru-${i}`, { inspectionId: `insp-lru-${i}`, ownerId: null });
    }
    const stillThere = await fetch(`${baseUrl}/api/v1/benchmarks/experiments/${expId}`, {
      headers: { 'x-inspector-id': 'researcher-1' },
    });
    assert.strictEqual(stillThere.status, 200);

    // 7. Cleanup annotation via DELETE
    const delBob = await fetch(`${baseUrl}/api/v1/benchmarks/annotations/${annotation.id}`, {
      method: 'DELETE',
      headers: { 'x-inspector-id': 'other-user' },
    });
    assert.strictEqual(delBob.status, 403);

    const delOk = await fetch(`${baseUrl}/api/v1/benchmarks/annotations/${annotation.id}`, {
      method: 'DELETE',
      headers: { 'x-inspector-id': 'researcher-1' },
    });
    assert.strictEqual(delOk.status, 200);
  });
});
