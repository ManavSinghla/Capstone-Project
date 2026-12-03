/**
 * evidence-completeness.js — Coverage-Aware Evidence Completeness & Fallback Capture Guidance
 *
 * Pure JS module. Determines whether sufficient physical package surfaces have been
 * inspected before allowing missing-field rules to emit CONFIRMED_ABSENT violations,
 * and maps cross-panel conflicts to their affected statutory rules.
 */

export const FIELD_TO_RULE_MAP = {
  mrp: 'RULE_6_1_E_MRP',
  net_quantity: 'RULE_6_1_C_NET_QUANTITY',
  unit_sale_price: 'RULE_6_11_USP',
  mfg_date: 'RULE_6_1_D_MFG_DATE',
  expiry_date: 'RULE_6_1_DA_EXPIRY',
  manufacturer: 'RULE_6_1_A_MANUFACTURER',
  country_of_origin: 'RULE_6_1_AA_ORIGIN',
  generic_name: 'RULE_6_1_B_GENERIC_NAME',
  customer_care: 'RULE_6_2_CUSTOMER_CARE',
};

function computeFallbackCoverage(views = [], packageShape = 'RECTANGULAR') {
  const coveredPanels = [...new Set(views.map((v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase()))];
  const requiredPanels = ['PDP', 'BACK'];
  const missingRequired = requiredPanels.filter((p) => !coveredPanels.includes(p));
  const allCovered =
    packageShape.toUpperCase() === 'CYLINDRICAL' && coveredPanels.includes('PDP') && views.length >= 3
      ? true
      : missingRequired.length === 0;

  return {
    package_shape: packageShape,
    covered_panels: coveredPanels,
    missing_required_panels: missingRequired,
    coverage_ratio: Number(((requiredPanels.length - missingRequired.length) / requiredPanels.length).toFixed(2)),
    all_required_surfaces_covered: allCovered,
    surfaces: ['PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM'].map((pt) => ({
      panel_type: pt,
      status: coveredPanels.includes(pt)
        ? 'CAPTURED'
        : requiredPanels.includes(pt)
        ? 'REQUIRED_UNCAPTURED'
        : 'OPTIONAL_UNCAPTURED',
      captured_image_ids: views
        .filter((v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase() === pt)
        .map((v) => v.imageId || v.image_id),
    })),
  };
}

function buildFallbackCaptureGuidance(coverage, detectedFields = [], conflicts = []) {
  const actions = [];
  for (const c of conflicts) {
    actions.push({
      action: 'RECAPTURE_CONFLICT_RESOLUTION',
      target_panel: c.panels?.[c.panels.length - 1] || 'BACK',
      priority: 'HIGH',
      reason: `Conflicting ${c.field.replace(/_/g, ' ')} values detected across panels (${c.summary}). Re-capture close-up to verify.`,
      target_fields: [c.field],
    });
  }

  for (const missing of coverage.missing_required_panels || []) {
    const targetDesc = missing === 'BACK'
      ? 'Manufacturer address, Consumer Care, Dates, and Country of Origin'
      : 'MRP, Net Quantity, and Generic Name';
    actions.push({
      action: 'CAPTURE_PANEL',
      target_panel: missing,
      priority: 'HIGH',
      reason: `Capture the ${missing} panel to verify ${targetDesc} before concluding any missing-declaration violation.`,
      target_fields: [],
    });
  }

  if (actions.length === 0) {
    return {
      status: 'COMPLETE',
      recommended_next_panel: null,
      summary: 'Required package surfaces (Front PDP & Back) have been captured and reconciled.',
      actions: [],
    };
  }

  return {
    status: 'CAPTURE_RECOMMENDED',
    recommended_next_panel: actions[0].target_panel,
    summary: actions[0].reason,
    actions: actions.slice(0, 4),
  };
}

/**
 * Compute overall multi-surface evidence completeness for the compliance engine.
 */
export function assessEvidenceCompleteness({
  views = [],
  packageShape = 'RECTANGULAR',
  registrationSummary = null,
  coverageSummary = null,
  captureGuidance = null,
  reconciledDeclarations = {},
  conflicts = [],
}) {
  const coverage = coverageSummary || computeFallbackCoverage(views, packageShape);
  const detectedFields = Object.keys(reconciledDeclarations || {});
  const guidance = captureGuidance || buildFallbackCaptureGuidance(coverage, detectedFields, conflicts);

  const conflictRuleCodes = {};
  for (const c of conflicts) {
    const rc = FIELD_TO_RULE_MAP[c.field];
    if (rc) conflictRuleCodes[rc] = c;
  }

  return {
    allPanelsCovered: Boolean(coverage.all_required_surfaces_covered),
    coveredPanels: coverage.covered_panels || [],
    missingRequiredPanels: coverage.missing_required_panels || [],
    coverageRatio: coverage.coverage_ratio ?? 0,
    surfaces: coverage.surfaces || [],
    registration: registrationSummary || {
      total_views: views.length,
      effective_distinct_views: views.length,
      duplicate_view_ids: [],
      pairwise_registrations: [],
    },
    captureGuidance: guidance,
    conflicts,
    conflictRuleCodes,
  };
}
