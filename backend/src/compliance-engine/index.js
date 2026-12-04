/**
 * compliance-engine/index.js — ComplianceEngine Orchestrator
 *
 * ISOLATION GUARANTEE:
 *   This module has zero imports from Express, Prisma, Axios, or any
 *   network/database library. It is a pure JavaScript computation module.
 *   Tests can import it with no server running.
 *
 * Usage:
 *   import { runComplianceCheck } from './compliance-engine/index.js';
 *   const results = runComplianceCheck({ textBlocks, pdpAreaSqCm, ruleVersions, context });
 */

import { normalizeDeclarations } from './normalizer.js';
import { evaluate as evaluateMrp, RULE_CODE as MRP_CODE } from './rules/rule-6-1-mrp.js';
import { evaluate as evaluateUsp, RULE_CODE as USP_CODE } from './rules/rule-6-11-usp.js';
import { evaluate as evaluateFont, RULE_CODE as FONT_CODE } from './rules/rule-7-font-size.js';
import { evaluate as evaluateMfg, RULE_CODE as MFG_CODE } from './rules/rule-6-1-a-manufacturer.js';
import { evaluate as evaluateOrigin, RULE_CODE as ORIGIN_CODE } from './rules/rule-6-1-aa-origin.js';
import { evaluate as evaluateGeneric, RULE_CODE as GENERIC_CODE } from './rules/rule-6-1-b-generic-name.js';
import { evaluate as evaluateQty, RULE_CODE as QTY_CODE } from './rules/rule-6-1-c-net-quantity.js';
import { evaluate as evaluateMfgDate, RULE_CODE as MFG_DATE_CODE } from './rules/rule-6-1-d-mfg-date.js';
import { evaluate as evaluateExpiry, RULE_CODE as EXPIRY_CODE } from './rules/rule-6-1-da-expiry.js';
import { evaluate as evaluateCare, RULE_CODE as CARE_CODE } from './rules/rule-6-2-customer-care.js';
import { RuleStatus } from './types.js';
import { FIELD_TO_RULE_MAP } from './evidence-completeness.js';
import { computeAllDetectabilityMaps } from './detectability-map.js';
import { evaluateNegativeEvidence, NegativeEvidenceState } from './negative-evidence.js';

/** Ordered list of rules and their evaluators. */
const RULE_REGISTRY = [
  { code: MRP_CODE, evaluator: evaluateMrp },
  { code: USP_CODE, evaluator: evaluateUsp },
  { code: FONT_CODE, evaluator: evaluateFont },
  { code: MFG_CODE, evaluator: evaluateMfg },
  { code: ORIGIN_CODE, evaluator: evaluateOrigin },
  { code: GENERIC_CODE, evaluator: evaluateGeneric },
  { code: QTY_CODE, evaluator: evaluateQty },
  { code: MFG_DATE_CODE, evaluator: evaluateMfgDate },
  { code: EXPIRY_CODE, evaluator: evaluateExpiry },
  { code: CARE_CODE, evaluator: evaluateCare },
];

const RULE_TO_FIELD_MAP = Object.fromEntries(
  Object.entries(FIELD_TO_RULE_MAP).map(([field, ruleCode]) => [ruleCode, field])
);

const CATEGORY_CONDITIONAL_FIELDS = new Set(['generic_name', 'expiry_date', 'country_of_origin']);

export function resolveAblationFlags(ablationFlags = {}, ablationConfig = {}) {
  return {
    useDetectabilityMapping:
      ablationFlags?.useDetectabilityMapping ?? !ablationConfig?.noDetectabilityMapping,
    useNegativeEvidence:
      ablationFlags?.useNegativeEvidence ?? !ablationConfig?.noNegativeEvidence,
    useAdaptiveCapture:
      ablationFlags?.useAdaptiveCapture ?? !ablationConfig?.noAdaptiveCapture,
    useLocalCalibration:
      ablationFlags?.useLocalCalibration ?? !ablationConfig?.noLocalCalibration,
    useUncertainty:
      ablationFlags?.useUncertainty ?? !ablationConfig?.noUncertainty,
    useCorrelationFusion:
      ablationFlags?.useCorrelationFusion ?? !ablationConfig?.noCorrelationFusion,
  };
}

/**
 * Run all active compliance rules against extracted or user-overridden OCR data.
 *
 * Backward Compatibility Invariant:
 *   When invoked in legacy/text-only/preset mode WITHOUT spatial telemetry
 *   (enableNegativeEvidenceGate / negativeEvidence / detectabilitySummary),
 *   preserves original rule behavior directly so all legacy callers & presets behave identically.
 *
 * @param {Object} input
 * @param {Array}  [input.textBlocks]   - Raw text_blocks from the OCR service
 * @param {Object} [input.declarations] - Pre-normalized or inspector-overridden declarations
 * @param {number} input.pdpAreaSqCm    - Computed PDP area in cm²
 * @param {Array}  input.ruleVersions   - Array of RuleVersion objects from DB
 * @param {Object} [input.context]      - Extra context (e.g. minObservedFontHeightMm, measurementIntervals, ablationFlags)
 */
export function runComplianceCheck({
  textBlocks,
  declarations: inputDeclarations,
  pdpAreaSqCm,
  ruleVersions = [],
  context = {},
}) {
  const declarations = inputDeclarations || normalizeDeclarations(textBlocks || []);
  const ruleMap = Object.fromEntries(ruleVersions.map((r) => [r.ruleCode, r]));

  const ablationFlags = resolveAblationFlags(context.ablationFlags, context.ablationConfig);

  const hasSpatialTelemetry = Boolean(
    context.enableNegativeEvidenceGate || context.negativeEvidence || context.detectabilitySummary
  );
  const negativeEvidenceGateActive = hasSpatialTelemetry && ablationFlags.useNegativeEvidence;

  let detectabilitySummary = context.detectabilitySummary || null;
  let negativeEvidence = context.negativeEvidence || null;
  let complianceDecisionEvidence = [];

  if (hasSpatialTelemetry) {
    if (!detectabilitySummary && Array.isArray(context.views) && context.views.length > 0) {
      detectabilitySummary = computeAllDetectabilityMaps({
        views: context.views,
        pdpAreaSqCm,
        packageShape: context.packageShape || 'RECTANGULAR',
        viewCorrelationMap: context.viewCorrelationGroups || null,
        ablationFlags,
      });
    }

    if (!negativeEvidence) {
      const neRes = evaluateNegativeEvidence({
        declarations,
        detectabilitySummary,
        views: context.views || [],
        pdpAreaSqCm,
        packageShape: context.packageShape || 'RECTANGULAR',
        conflicts: context.conflicts || [],
        conflictRuleCodes: context.conflictRuleCodes || {},
        ruleVersions,
        registrationSummary: context.registrationSummary || null,
        viewCorrelationGroups: context.viewCorrelationGroups || null,
        productCategory: context.productCategory || null,
        explicitAllPanelsCovered: Boolean(context.allPanelsCovered),
        ablationFlags,
      });
      negativeEvidence = neRes.byField;
      complianceDecisionEvidence = neRes.evidenceList;
      if (!detectabilitySummary) detectabilitySummary = neRes.detectabilitySummary;
    }
  }

  const evaluations = [];
  const conflictRuleCodes = context.conflictRuleCodes || {};

  // Select Rule 7 interval only when uncertainty is not ablated off (or if interval itself represents point estimate)
  const measurementIntervals = context.measurementIntervals || null;
  const measurementInterval =
    context.measurementInterval ||
    (Array.isArray(measurementIntervals)
      ? measurementIntervals.find((m) => m.fieldType === 'min_statutory') || measurementIntervals[0]
      : null);

  for (const { code, evaluator } of RULE_REGISTRY) {
    const ruleVersion = ruleMap[code];
    if (!ruleVersion || !ruleVersion.isActive) {
      continue;
    }

    // Cross-panel conflict safety gate
    if (conflictRuleCodes[code]) {
      const conflict = conflictRuleCodes[code];
      evaluations.push({
        ruleCode: code,
        ruleVersionId: ruleVersion.id,
        title: ruleVersion.title || code,
        legalCitation: ruleVersion.legalCitation || null,
        isProvisional: Boolean(ruleVersion.isProvisional),
        status: RuleStatus.NEEDS_REVIEW,
        explanation:
          `Cross-panel declaration conflict detected for "${conflict.field}" (${conflict.summary}). ` +
          'Inspect both package surfaces and verify the authoritative printed value.',
        evidenceSnippet: conflict.summary,
        metadata: {
          conflict: true,
          panels: conflict.panels,
          values: conflict.values,
          negativeEvidenceState: NegativeEvidenceState.CONFLICTING_EVIDENCE,
        },
      });
      continue;
    }

    const fieldType = RULE_TO_FIELD_MAP[code];
    const neEntry = negativeEvidenceGateActive && fieldType ? negativeEvidence?.[fieldType] : null;

    // Build per-rule evaluation context
    const ruleContext = {
      pdpAreaSqCm,
      ...context,
      ablationFlags,
      measurementInterval: code === FONT_CODE ? measurementInterval : undefined,
      measurementIntervals: code === FONT_CODE ? measurementIntervals : undefined,
    };

    // If spatial negative evidence gate confirmed MISSING_CONFIRMED for manufacturer,
    // allow rule-6-1-a-manufacturer to treat coverage as complete (respecting FOOD_FSSAI Explanation III).
    if (
      code === MFG_CODE &&
      neEntry &&
      neEntry.state === NegativeEvidenceState.MISSING_CONFIRMED
    ) {
      ruleContext.allPanelsCovered = true;
    }

    let result = evaluator(declarations, ruleVersion, ruleContext);

    // Spatial Negative Evidence Gate Override (Feature 2)
    if (neEntry) {
      const neMeta = {
        negativeEvidenceState: neEntry.state,
        coverageCompleteness: neEntry.coverageCompleteness,
        validatedDetectability: neEntry.validatedDetectability,
        belowThresholdRisk: neEntry.belowThresholdRisk,
        minResolvableCharMm: neEntry.minResolvableCharMm,
        expectedMinCharMm: neEntry.expectedMinCharMm,
      };

      if (ruleVersion.isProvisional) {
        // Provisional rule MUST NEVER emit NON_COMPLIANT
        result = {
          ...result,
          status: RuleStatus.NEEDS_REVIEW,
          metadata: { ...(result.metadata || {}), ...neMeta, provisional: true },
        };
      } else if (
        neEntry.state === NegativeEvidenceState.NOT_CAPTURED ||
        neEntry.state === NegativeEvidenceState.UNREADABLE
      ) {
        // Prevent false NON_COMPLIANT when surface was not sufficiently captured or unreadable
        result = {
          ...result,
          status: RuleStatus.NEEDS_REVIEW,
          explanation: neEntry.explanation || result.explanation,
          metadata: { ...(result.metadata || {}), ...neMeta },
        };
      } else if (neEntry.state === NegativeEvidenceState.MISSING_CONFIRMED) {
        // Category-conditional rules without confirmed applicability still route to NEEDS_REVIEW
        const mfgRole = declarations.manufacturer?.normalizedValue?.role;
        const originApplies = fieldType === 'country_of_origin' && mfgRole === 'importer';
        const isUnconfirmedConditional =
          CATEGORY_CONDITIONAL_FIELDS.has(fieldType) && !originApplies;

        if (isUnconfirmedConditional) {
          result = {
            ...result,
            status: RuleStatus.NEEDS_REVIEW,
            metadata: { ...(result.metadata || {}), ...neMeta },
          };
        } else {
          result = {
            ...result,
            metadata: { ...(result.metadata || {}), ...neMeta },
          };
        }
      } else {
        result = {
          ...result,
          metadata: { ...(result.metadata || {}), ...neMeta },
        };
      }
    }

    evaluations.push({
      ruleCode: code,
      ruleVersionId: ruleVersion.id,
      title: ruleVersion.title || code,
      legalCitation: ruleVersion.legalCitation || null,
      isProvisional: Boolean(ruleVersion.isProvisional),
      ...result,
    });
  }

  const overallStatus = deriveOverallStatus(evaluations);

  if (hasSpatialTelemetry) {
    return {
      declarations,
      evaluations,
      overallStatus,
      detectabilitySummary,
      negativeEvidence,
      complianceDecisionEvidence,
      ablationFlags,
    };
  }

  return { declarations, evaluations, overallStatus };
}

/**
 * Derive the aggregate status from individual rule evaluations.
 * One NON_COMPLIANT -> overall NON_COMPLIANT.
 * Any NEEDS_REVIEW (no NON_COMPLIANT) -> overall NEEDS_REVIEW.
 * All COMPLIANT or NOT_APPLICABLE -> overall COMPLIANT.
 *
 * @param {Array} evaluations
 * @returns {string} RuleStatus value
 */
function deriveOverallStatus(evaluations) {
  if (evaluations.some((e) => e.status === RuleStatus.NON_COMPLIANT)) {
    return RuleStatus.NON_COMPLIANT;
  }
  if (evaluations.some((e) => e.status === RuleStatus.NEEDS_REVIEW)) {
    return RuleStatus.NEEDS_REVIEW;
  }
  return RuleStatus.COMPLIANT;
}
