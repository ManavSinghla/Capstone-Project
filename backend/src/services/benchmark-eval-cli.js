#!/usr/bin/env node
/**
 * benchmark-eval-cli.js — Stdin/Stdout JSON Bridge for M5 Python Ablation Runner
 *
 * Executes the authentic Node.js compliance, detectability, negative-evidence,
 * measurement-uncertainty, correlation-fusion, and adaptive-optimization engines
 * across any ablationConfig / ablationFlags configuration.
 *
 * Input (stdin JSON):
 *   Single case: { views, packageShape, dimensions, pdpAreaSqCm, ablationConfig, ablationFlags, ... }
 *   Batch:       { ablationConfig?, ablationFlags?, cases: [ ... ] }
 *
 * Output (stdout JSON):
 *   Single case: { success: true, declarations, evaluations, overallStatus, detectabilitySummary,
 *                  negativeEvidence, measurementIntervals, evidenceCorrelationGroups,
 *                  captureRecommendations, sessionStatus, terminationReason, ablationFlags }
 *   Batch:       { success: true, results: [ ... ] }
 */

import fs from 'fs';
import { runComplianceCheck, resolveAblationFlags } from '../compliance-engine/index.js';
import { computeAllDetectabilityMaps } from '../compliance-engine/detectability-map.js';
import { evaluateNegativeEvidence } from '../compliance-engine/negative-evidence.js';
import { computeMeasurementIntervals } from '../compliance-engine/measurement-uncertainty.js';
import { reconcileMultiPanelObservations } from '../compliance-engine/cross-panel-reconciler.js';
import { assessEvidenceCompleteness } from '../compliance-engine/evidence-completeness.js';
import { evaluateAdaptiveCaptureAndTermination } from '../compliance-engine/adaptive-optimizer.js';

export const CLI_DEFAULT_RULES = [
  { id: 'rv-mrp-001', ruleCode: 'RULE_6_1_E_MRP', title: 'Maximum Retail Price (MRP)', legalCitation: 'Rule 6(1)(e)', isProvisional: false, isActive: true },
  { id: 'rv-usp-001', ruleCode: 'RULE_6_11_USP', title: 'Unit Sale Price (USP)', legalCitation: 'Rule 6(11)', isProvisional: true, isActive: true },
  { id: 'rv-font-001', ruleCode: 'RULE_7_FONT_SIZE', title: 'Minimum Font Height', legalCitation: 'Rule 7 Table-I', isProvisional: false, isActive: true },
  { id: 'rv-mfg-001', ruleCode: 'RULE_6_1_A_MANUFACTURER', title: 'Manufacturer/Packer Address', legalCitation: 'Rule 6(1)(a)', isProvisional: false, isActive: true },
  { id: 'rv-origin-001', ruleCode: 'RULE_6_1_AA_ORIGIN', title: 'Country of Origin', legalCitation: 'Rule 6(1)(aa)', isProvisional: false, isActive: true },
  { id: 'rv-generic-001', ruleCode: 'RULE_6_1_B_GENERIC_NAME', title: 'Generic/Common Name', legalCitation: 'Rule 6(1)(b)', isProvisional: false, isActive: true },
  { id: 'rv-qty-001', ruleCode: 'RULE_6_1_C_NET_QUANTITY', title: 'Net Quantity', legalCitation: 'Rule 6(1)(c)', isProvisional: false, isActive: true },
  { id: 'rv-mfgdate-001', ruleCode: 'RULE_6_1_D_MFG_DATE', title: 'Manufacture Date', legalCitation: 'Rule 6(1)(d)', isProvisional: false, isActive: true },
  { id: 'rv-expiry-001', ruleCode: 'RULE_6_1_DA_EXPIRY', title: 'Best Before / Expiry Date', legalCitation: 'Rule 6(1)(da)', isProvisional: false, isActive: true },
  { id: 'rv-care-001', ruleCode: 'RULE_6_2_CUSTOMER_CARE', title: 'Customer Care Details', legalCitation: 'Rule 6(2)', isProvisional: false, isActive: true },
];

function computePdpAreaLocal(shape, dimensions = {}) {
  if (!dimensions || typeof dimensions !== 'object') return null;
  if (Number.isFinite(Number(dimensions.pdpAreaSqCm)) && Number(dimensions.pdpAreaSqCm) > 0) {
    return Number(dimensions.pdpAreaSqCm);
  }
  const s = String(shape || 'RECTANGULAR').toUpperCase();
  const h = Number(dimensions.height_cm ?? dimensions.height ?? 0);
  if (!Number.isFinite(h) || h <= 0) return null;
  if (s === 'CYLINDRICAL') {
    const c = Number(dimensions.circumference_cm ?? dimensions.circumference ?? 0);
    if (Number.isFinite(c) && c > 0) return parseFloat((0.4 * h * c).toFixed(2));
    const d = Number(dimensions.diameter_cm ?? dimensions.diameter ?? 0);
    if (Number.isFinite(d) && d > 0) return parseFloat((0.4 * h * Math.PI * d).toFixed(2));
    return null;
  }
  const w = Number(dimensions.width_cm ?? dimensions.width ?? 0);
  if (Number.isFinite(w) && w > 0) return parseFloat((h * w).toFixed(2));
  return null;
}

export function normalizeAblationConfigInput(ablationConfig, ablationFlags) {
  let cfgObj = {};
  if (typeof ablationConfig === 'string') {
    const key = ablationConfig.trim().toLowerCase();
    if (key === 'baseline') {
      cfgObj = {
        noDetectabilityMapping: true,
        noNegativeEvidence: true,
        noAdaptiveCapture: true,
        noLocalCalibration: true,
        noUncertainty: true,
        noCorrelationFusion: true,
      };
    } else if (key === 'no_detectability_mapping' || key === 'nodetectabilitymapping') {
      cfgObj = { noDetectabilityMapping: true };
    } else if (key === 'no_negative_evidence' || key === 'nonegativeevidence') {
      cfgObj = { noNegativeEvidence: true };
    } else if (key === 'no_adaptive_capture' || key === 'noadaptivecapture') {
      cfgObj = { noAdaptiveCapture: true };
    } else if (key === 'no_local_calibration' || key === 'nolocalcalibration') {
      cfgObj = { noLocalCalibration: true };
    } else if (key === 'no_uncertainty' || key === 'nouncertainty') {
      cfgObj = { noUncertainty: true };
    } else if (key === 'no_correlation_fusion' || key === 'nocorrelationfusion') {
      cfgObj = { noCorrelationFusion: true };
    }
  } else if (ablationConfig && typeof ablationConfig === 'object') {
    cfgObj = ablationConfig;
  }
  return {
    ablationConfigObj: cfgObj,
    ablationFlags: resolveAblationFlags(ablationFlags, cfgObj),
  };
}

export function evaluateBenchmarkCase(input = {}) {
  const inspectionId = input.inspectionId || 'bench-case';
  const packageShape = String(input.packageShape || 'RECTANGULAR').toUpperCase();
  const dimensions = input.dimensions || {};
  const pdpAreaSqCm =
    input.pdpAreaSqCm !== undefined ? input.pdpAreaSqCm : computePdpAreaLocal(packageShape, dimensions);
  const views = Array.isArray(input.views) ? input.views : [];
  const registrationSummary = input.registrationSummary || null;
  const productCategory = input.productCategory || null;
  const explicitAllPanelsCovered = Boolean(input.allPanelsCovered);
  const captureBudget = Number(input.captureBudget ?? 6);
  const capturesUsed = input.capturesUsed != null ? Number(input.capturesUsed) : views.length;

  const { ablationConfigObj, ablationFlags } = normalizeAblationConfigInput(
    input.ablationConfig,
    input.ablationFlags
  );

  // Step 8: Correlation-aware multi-view fusion
  const reconciled = reconcileMultiPanelObservations(views, registrationSummary, { ablationFlags });

  // Step 7: Declaration-specific detectability mapping
  const detectabilitySummary = computeAllDetectabilityMaps({
    views,
    pdpAreaSqCm,
    packageShape,
    viewCorrelationMap: reconciled.viewCorrelationGroups,
    ablationFlags,
  });

  // Step 9: Physical measurement uncertainty intervals
  const measurementIntervals = computeMeasurementIntervals({
    panelPayloads: views,
    pdpAreaSqCm,
    inspectionId,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    ablationFlags,
  });

  // Step 11: Negative evidence verification
  const neRes = evaluateNegativeEvidence({
    declarations: reconciled.reconciledDeclarations,
    detectabilitySummary,
    views,
    pdpAreaSqCm,
    packageShape,
    conflicts: reconciled.conflicts,
    ruleVersions: CLI_DEFAULT_RULES,
    registrationSummary,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    productCategory,
    explicitAllPanelsCovered,
    ablationFlags,
  });

  // Evidence completeness
  const completeness = assessEvidenceCompleteness({
    views,
    packageShape,
    registrationSummary,
    reconciledDeclarations: reconciled.reconciledDeclarations,
    conflicts: reconciled.conflicts,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    negativeEvidence: neRes.byField,
    detectabilitySummary,
  });

  // Step 12: Compliance evaluation
  const complianceRes = runComplianceCheck({
    declarations: reconciled.reconciledDeclarations,
    textBlocks: reconciled.mergedTextBlocks,
    pdpAreaSqCm,
    ruleVersions: CLI_DEFAULT_RULES,
    context: {
      enableNegativeEvidenceGate: true,
      ablationFlags,
      ablationConfig: ablationConfigObj,
      views,
      packageShape,
      productCategory,
      allPanelsCovered: explicitAllPanelsCovered || completeness.allPanelsCovered,
      conflicts: reconciled.conflicts,
      conflictRuleCodes: completeness.conflictRuleCodes,
      registrationSummary,
      viewCorrelationGroups: reconciled.viewCorrelationGroups,
      detectabilitySummary,
      negativeEvidence: neRes.byField,
      measurementIntervals,
    },
  });

  // Steps 13 & 14: Adaptive capture & termination
  const primaryCal =
    views.find((v) => v.localCalibration?.is_valid || v.local_calibration?.is_valid)?.localCalibration ||
    views.find((v) => v.local_calibration?.is_valid)?.local_calibration ||
    views[0]?.localCalibration ||
    views[0]?.local_calibration ||
    null;

  const adaptive = evaluateAdaptiveCaptureAndTermination({
    negativeEvidence: neRes.byField,
    detectabilitySummary,
    measurementIntervals,
    declarations: complianceRes.declarations,
    conflicts: reconciled.conflicts,
    views,
    packageShape,
    capturesUsed,
    captureBudget,
    localCalibration: primaryCal,
    ablationFlags,
  });

  return {
    caseId: input.caseId || inspectionId,
    inspectionId,
    pdpAreaSqCm,
    ablationFlags,
    declarations: complianceRes.declarations,
    evaluations: complianceRes.evaluations,
    overallStatus: complianceRes.overallStatus,
    detectabilitySummary,
    negativeEvidence: neRes.byField,
    complianceDecisionEvidence: neRes.evidenceList,
    measurementIntervals,
    evidenceCorrelationGroups: reconciled.evidenceCorrelationGroups,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    conflicts: reconciled.conflicts,
    multiPanelSummary: {
      allPanelsCovered: explicitAllPanelsCovered || completeness.allPanelsCovered,
      coveredPanels: completeness.coveredPanels,
      missingRequiredPanels: completeness.missingRequiredPanels,
      coverageRatio: completeness.coverageRatio,
      independentViewCount: completeness.independentViewCount,
      conflicts: reconciled.conflicts,
      conflictRuleCodes: completeness.conflictRuleCodes,
    },
    captureRecommendations: adaptive.captureRecommendations,
    sessionStatus: adaptive.sessionStatus,
    terminationReason: adaptive.terminationReason,
    unresolvedDeclarations: adaptive.unresolvedDeclarations,
  };
}

function isExecutedAsMain() {
  try {
    if (!process.argv[1]) return false;
    const resolvedArg = fs.realpathSync(process.argv[1]);
    const resolvedSelf = fs.realpathSync(new URL(import.meta.url));
    return resolvedArg === resolvedSelf;
  } catch {
    return false;
  }
}

if (isExecutedAsMain()) {
  try {
    const rawStdin = fs.readFileSync(0, 'utf-8').trim();
    if (!rawStdin) {
      process.stderr.write(JSON.stringify({ success: false, error: 'Empty stdin JSON input.' }) + '\n');
      process.exit(1);
    }
    const payload = JSON.parse(rawStdin);
    if (Array.isArray(payload.cases)) {
      const results = payload.cases.map((c) =>
        evaluateBenchmarkCase({
          ablationConfig: payload.ablationConfig,
          ablationFlags: payload.ablationFlags,
          ...c,
        })
      );
      process.stdout.write(JSON.stringify({ success: true, results }) + '\n');
    } else {
      const result = evaluateBenchmarkCase(payload);
      process.stdout.write(JSON.stringify({ success: true, ...result }) + '\n');
    }
  } catch (err) {
    process.stderr.write(JSON.stringify({ success: false, error: err.message }) + '\n');
    process.exit(1);
  }
}
