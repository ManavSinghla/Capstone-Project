import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInspectorAuthHeaders,
  setInspectorAuthConfig,
  clearInspectorAuthConfig,
  getBenchmarkExportUrl,
  appendCaptureToInspection,
  completeInspectionSession,
  downloadInspectionPdf,
  runBenchmarkExperiment,
  createAnnotation,
} from '../src/services/api.js';
import {
  calculateClientPdpArea,
  validateDimensionsClient,
  mapDetectabilityBucket,
  getDetectabilityBucketUi,
  computeUncertaintyBarGeometry,
  classifyComplianceEvidenceTier,
  summarizeProminenceRisks,
  trapDialogFocusKeyDown,
  NEGATIVE_EVIDENCE_META,
  SESSION_STATUS_META,
  PIPELINE_STEPS_15,
} from '../src/services/clientComplianceEngine.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe('Research UI State Adapters & API Auth Propagation', () => {
  test('propagates optional inspector auth headers from storage & memory config on fetch and PDF downloads', async () => {
    const storage = createMemoryStorage();
    setInspectorAuthConfig(
      {
        inspectorId: 'INSP-DEL-07',
        ownerToken: 'abc123.deadbeef',
        bearerToken: 'payload.sighex',
      },
      storage
    );

    const headersFromStorage = buildInspectorAuthHeaders(storage);
    assert.equal(headersFromStorage['x-inspector-id'], 'INSP-DEL-07');
    assert.equal(headersFromStorage['x-owner-token'], 'abc123.deadbeef');
    assert.equal(headersFromStorage.Authorization, 'Bearer payload.sighex');

    const capturedCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      capturedCalls.push({ url, init });
      if (String(url).includes('/report.pdf')) {
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      return new Response(JSON.stringify({ success: true, sessionStatus: 'EVIDENCE_SUFFICIENT' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    try {
      await appendCaptureToInspection('insp-1234', new FormData());
      await completeInspectionSession('insp-1234', { forceComplete: false });
      await downloadInspectionPdf('insp-1234');
      await runBenchmarkExperiment({ datasetScope: 'SIMULATED', ablationConfig: 'full_system' });
      await createAnnotation({
        imageHashSha256: 'deadbeef12345678',
        imageLabel: 'Test Pack',
        packageShape: 'OTHER',
        dimensions: {},
        panelType: 'PDP',
      });

      assert.equal(capturedCalls.length, 5);
      for (const call of capturedCalls) {
        assert.equal(call.init.headers['x-inspector-id'], 'INSP-DEL-07');
        assert.equal(call.init.headers['x-owner-token'], 'abc123.deadbeef');
        assert.equal(call.init.headers.Authorization, 'Bearer payload.sighex');
      }
      assert.ok(capturedCalls[0].url.endsWith('/inspections/insp-1234/captures'));
      assert.ok(capturedCalls[1].url.endsWith('/inspections/insp-1234/complete'));
      assert.ok(capturedCalls[2].url.endsWith('/inspections/insp-1234/report.pdf'));
      assert.ok(capturedCalls[3].url.endsWith('/benchmarks/run'));
      assert.ok(capturedCalls[4].url.endsWith('/benchmarks/annotations'));
    } finally {
      globalThis.fetch = originalFetch;
      clearInspectorAuthConfig(storage);
    }

    assert.deepEqual(buildInspectorAuthHeaders(storage), {});
    assert.ok(getBenchmarkExportUrl('exp-1', 'csv').endsWith('/benchmarks/experiments/exp-1/export?format=csv'));
  });

  test('maps detectability cells strictly to GREEN / YELLOW / RED / GREY buckets without conflating coverage', () => {
    assert.equal(mapDetectabilityBucket(0, 0.9), 'GREY');
    assert.equal(mapDetectabilityBucket(1.0, 0.72), 'GREEN');
    assert.equal(mapDetectabilityBucket(1.0, 0.55), 'YELLOW');
    assert.equal(mapDetectabilityBucket(1.0, 0.39), 'RED');

    assert.ok(getDetectabilityBucketUi('GREEN').cellClass.includes('emerald'));
    assert.ok(getDetectabilityBucketUi('YELLOW').cellClass.includes('amber'));
    assert.ok(getDetectabilityBucketUi('RED').cellClass.includes('rose'));
    assert.ok(getDetectabilityBucketUi('GREY').cellClass.includes('slate'));
  });

  test('computes measurement uncertainty bar geometry cleanly and never fabricates uncalibrated bounds', () => {
    const uncal = computeUncertaintyBarGeometry({
      fieldType: 'min_statutory',
      isValid: false,
      estimatedMm: null,
      lowerBoundMm: null,
      upperBoundMm: null,
      requiredMinMm: 2.5,
      verdict: 'NEEDS_REVIEW',
    });
    assert.equal(uncal.isValid, false);
    assert.equal(uncal.lowerPct, null);
    assert.equal(uncal.upperPct, null);
    assert.equal(uncal.estPct, null);
    assert.equal(uncal.verdict, 'NEEDS_REVIEW');

    const overlapping = computeUncertaintyBarGeometry({
      fieldType: 'min_statutory',
      isValid: true,
      estimatedMm: 2.45,
      lowerBoundMm: 2.15,
      upperBoundMm: 2.75,
      requiredMinMm: 2.5,
      verdict: 'NEEDS_REVIEW',
    });
    assert.equal(overlapping.isValid, true);
    assert.equal(overlapping.overlapsThreshold, true);
    assert.ok(overlapping.lowerPct < overlapping.thresholdPct);
    assert.ok(overlapping.upperPct >= overlapping.thresholdPct);

    const compliant = computeUncertaintyBarGeometry({
      fieldType: 'mrp',
      isValid: true,
      estimatedMm: 3.1,
      lowerBoundMm: 2.8,
      upperBoundMm: 3.4,
      requiredMinMm: 2.5,
      verdict: 'COMPLIANT',
    });
    assert.equal(compliant.overlapsThreshold, false);
    assert.ok(compliant.lowerPct > compliant.thresholdPct);
  });

  test('supports PackageShape OTHER safely without fabricating dimensions and rejects pdpAreaSqCm <= 0', () => {
    assert.equal(validateDimensionsClient('OTHER', {}), null);
    assert.equal(calculateClientPdpArea('OTHER', {}), null);
    assert.equal(calculateClientPdpArea('OTHER', { pdpAreaSqCm: 120.5 }), 120.5);
    assert.equal(calculateClientPdpArea('OTHER', { height_cm: 10, width_cm: 12 }), 120);
    assert.ok(validateDimensionsClient('OTHER', { pdpAreaSqCm: 0 })?.includes('positive'));
    assert.ok(validateDimensionsClient('OTHER', { pdpAreaSqCm: -5 })?.includes('positive'));
    assert.ok(validateDimensionsClient('OTHER', { height_cm: -2 })?.includes('non-negative'));
    assert.ok(validateDimensionsClient('RECTANGULAR', { height_cm: 10, width_cm: 0 }));
  });

  test('trapDialogFocusKeyDown closes on Escape and wraps Tab/Shift+Tab focus within dialog', () => {
    let closed = false;
    let prevented = false;
    trapDialogFocusKeyDown(
      { key: 'Escape', preventDefault: () => { prevented = true; } },
      null,
      () => { closed = true; }
    );
    assert.equal(closed, true);
    assert.equal(prevented, true);

    const focused = [];
    const firstBtn = { offsetParent: {}, focus: () => focused.push('first') };
    const lastBtn = { offsetParent: {}, focus: () => focused.push('last') };
    const mockDialog = {
      querySelectorAll: () => [firstBtn, lastBtn],
      contains: (el) => el === firstBtn || el === lastBtn,
    };

    const origDocument = globalThis.document;
    globalThis.document = { activeElement: lastBtn };
    try {
      let tabPrevented = false;
      trapDialogFocusKeyDown(
        { key: 'Tab', shiftKey: false, preventDefault: () => { tabPrevented = true; } },
        mockDialog,
        () => {}
      );
      assert.equal(tabPrevented, true);
      assert.deepEqual(focused, ['first']);

      globalThis.document = { activeElement: firstBtn };
      let shiftTabPrevented = false;
      trapDialogFocusKeyDown(
        { key: 'Tab', shiftKey: true, preventDefault: () => { shiftTabPrevented = true; } },
        mockDialog,
        () => {}
      );
      assert.equal(shiftTabPrevented, true);
      assert.deepEqual(focused, ['first', 'last']);
    } finally {
      globalThis.document = origDocument;
    }
  });

  test('classifies verified vs estimated vs uncertain compliance evidence tiers accurately', () => {
    const verifiedMrp = classifyComplianceEvidenceTier(
      { ruleCode: 'RULE_6_1_E_MRP', status: 'COMPLIANT', isProvisional: false },
      { mrp: { state: 'PRESENT_VERIFIED' } }
    );
    assert.equal(verifiedMrp.tier, 'VERIFIED');

    const unreadableQty = classifyComplianceEvidenceTier(
      { ruleCode: 'RULE_6_1_C_NET_QUANTITY', status: 'NEEDS_REVIEW', isProvisional: false },
      { net_quantity: { state: 'UNREADABLE' } }
    );
    assert.equal(unreadableQty.tier, 'UNCERTAIN');

    const provisionalUsp = classifyComplianceEvidenceTier(
      { ruleCode: 'RULE_6_11_USP', status: 'NEEDS_REVIEW', isProvisional: true },
      { unit_sale_price: { state: 'PRESENT_VERIFIED' } }
    );
    assert.equal(provisionalUsp.tier, 'UNCERTAIN');

    const contourRule7 = classifyComplianceEvidenceTier(
      { ruleCode: 'RULE_7_FONT_SIZE', status: 'COMPLIANT', isProvisional: false },
      null,
      [{ fieldType: 'min_statutory', isValid: true, calibrationMethod: 'PACKAGE_CONTOUR' }]
    );
    assert.equal(contourRule7.tier, 'ESTIMATED');

    const arucoRule7 = classifyComplianceEvidenceTier(
      { ruleCode: 'RULE_7_FONT_SIZE', status: 'COMPLIANT', isProvisional: false },
      null,
      [{ fieldType: 'min_statutory', isValid: true, calibrationMethod: 'ARUCO_MARKER' }]
    );
    assert.equal(arucoRule7.tier, 'VERIFIED');
  });

  test('summarizes all 6 separated prominence risk indicators as strictly advisoryOnly', () => {
    const summary = summarizeProminenceRisks({
      advisoryOnly: true,
      riskIndicators: {
        lowPrintedProminence: true,
        insufficientCharacterHeight: false,
        glareAffected: true,
        shadowAffected: false,
        poorImageResolution: false,
        uncertainVisualEvidence: true,
      },
    });
    assert.equal(summary.advisoryOnly, true);
    assert.equal(summary.flags.length, 6);
    assert.equal(summary.activeCount, 3);
    assert.equal(summary.hasLightingArtifact, true);
    assert.equal(summary.hasGenuinePrintRisk, true);
  });

  test('covers all 7 NegativeEvidenceState values, 5 SessionLifecycleStatus values, and 15 pipeline steps', () => {
    assert.equal(Object.keys(NEGATIVE_EVIDENCE_META).length, 7);
    assert.equal(Object.keys(SESSION_STATUS_META).length, 5);
    assert.equal(PIPELINE_STEPS_15.length, 15);
  });
});
