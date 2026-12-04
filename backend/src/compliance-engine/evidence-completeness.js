/**
 * evidence-completeness.js — Coverage-Aware Evidence Completeness & Fallback Capture Guidance
 *
 * Pure JS module. Determines whether sufficient physical package surfaces have been
 * inspected before allowing missing-field rules to emit CONFIRMED_ABSENT / MISSING_CONFIRMED
 * violations, and maps cross-panel conflicts to their affected statutory rules.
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

function countIndependentViews(views = [], registrationSummary = null, viewCorrelationGroups = null) {
  if (!Array.isArray(views) || views.length === 0) return 0;
  if (viewCorrelationGroups) {
    const groups = new Set(
      views.map((v, i) => viewCorrelationGroups[v.imageId || v.image_id || `img-${i}`] || `solo-${i}`)
    );
    return groups.size;
  }
  const dupIds = new Set(registrationSummary?.duplicate_view_ids || []);
  const nonDup = views.filter((v, i) => !dupIds.has(v.imageId || v.image_id || `img-${i}`));
  return nonDup.length;
}

function computeFallbackCoverage(
  views = [],
  packageShape = 'RECTANGULAR',
  registrationSummary = null,
  viewCorrelationGroups = null
) {
  const shape = String(packageShape || 'RECTANGULAR').toUpperCase();
  const coveredPanels = [
    ...new Set(views.map((v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase())),
  ];
  const requiredPanels = shape === 'OTHER' ? ['PDP'] : ['PDP', 'BACK'];
  const missingRequired = requiredPanels.filter((p) => !coveredPanels.includes(p));
  const independentViewCount = countIndependentViews(
    views,
    registrationSummary,
    viewCorrelationGroups
  );

  let allCovered;
  if (shape === 'CYLINDRICAL') {
    const azCov = registrationSummary?.azimuth_coverage ?? registrationSummary?.azimuthCoverage;
    const azOk = azCov == null ? true : Number(azCov) >= 0.85;
    allCovered = coveredPanels.includes('PDP') && independentViewCount >= 3 && azOk;
  } else if (shape === 'OTHER') {
    allCovered =
      coveredPanels.includes('PDP') &&
      (coveredPanels.includes('BACK') || independentViewCount >= 2);
  } else {
    allCovered = missingRequired.length === 0;
  }

  return {
    package_shape: shape,
    covered_panels: coveredPanels,
    missing_required_panels: shape === 'CYLINDRICAL' && allCovered ? [] : missingRequired,
    coverage_ratio: Number(
      ((requiredPanels.length - missingRequired.length) / requiredPanels.length).toFixed(2)
    ),
    independent_view_count: independentViewCount,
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
    const targetDesc =
      missing === 'BACK'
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

  if (
    coverage.package_shape === 'CYLINDRICAL' &&
    !coverage.all_required_surfaces_covered &&
    actions.length === 0
  ) {
    actions.push({
      action: 'CAPTURE_PANEL',
      target_panel: 'BACK',
      priority: 'HIGH',
      reason:
        'Rotate cylindrical package to capture at least 3 independent wraparound views (>=85% circumference coverage) before confirming absent declarations.',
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
  viewCorrelationGroups = null,
  negativeEvidence = null,
  detectabilitySummary = null,
}) {
  const coverage =
    coverageSummary ||
    computeFallbackCoverage(views, packageShape, registrationSummary, viewCorrelationGroups);
  const detectedFields = Object.keys(reconciledDeclarations || {});
  const guidance =
    captureGuidance || buildFallbackCaptureGuidance(coverage, detectedFields, conflicts);

  const conflictRuleCodes = {};
  for (const c of conflicts) {
    const rc = FIELD_TO_RULE_MAP[c.field];
    if (rc) conflictRuleCodes[rc] = c;
  }

  let negativeEvidenceSummary = null;
  if (negativeEvidence && typeof negativeEvidence === 'object') {
    const counts = {};
    for (const entry of Object.values(negativeEvidence)) {
      const st = entry?.state || 'UNKNOWN';
      counts[st] = (counts[st] || 0) + 1;
    }
    negativeEvidenceSummary = counts;
  }

  return {
    allPanelsCovered: Boolean(coverage.all_required_surfaces_covered),
    coveredPanels: coverage.covered_panels || [],
    missingRequiredPanels: coverage.missing_required_panels || [],
    coverageRatio: coverage.coverage_ratio ?? 0,
    independentViewCount:
      coverage.independent_view_count ??
      countIndependentViews(views, registrationSummary, viewCorrelationGroups),
    surfaces: coverage.surfaces || [],
    registration: registrationSummary || {
      total_views: views.length,
      effective_distinct_views: countIndependentViews(
        views,
        registrationSummary,
        viewCorrelationGroups
      ),
      duplicate_view_ids: [],
      pairwise_registrations: [],
    },
    captureGuidance: guidance,
    conflicts,
    conflictRuleCodes,
    negativeEvidenceSummary,
    overallMeanDetectability: detectabilitySummary?.overallMeanDetectability ?? null,
  };
}
