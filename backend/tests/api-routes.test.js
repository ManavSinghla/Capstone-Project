/**
 * api-routes.test.js — Integration tests for Express API routes, validation,
 * OCR failure behavior (no silent sample fallback), Rule 7 non-fabrication,
 * security DTO sanitization, and PDF generation.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import app from '../src/app.js';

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
