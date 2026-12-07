/**
 * negative-evidence.js — Feature 2: Negative Evidence Verification Engine
 *
 * Pure JS module (zero Express, Prisma, Axios, or network imports).
 * Classifies each statutory declaration into one of 7 NegativeEvidenceStates:
 *   PRESENT_VERIFIED, PRESENT_UNCERTAIN, CONFLICTING_EVIDENCE,
 *   UNREADABLE, NOT_CAPTURED, MISSING_CONFIRMED, NOT_APPLICABLE.
 *
 * Prevents false NON_COMPLIANT verdicts when coverage is incomplete, image
 * quality/detectability is inadequate, or local resolution cannot resolve
 * sub-minimum printed text (belowThresholdRisk).
 */

import { RuleStatus } from './types.js';
import { isConfident } from './normalizer.js';
import { FIELD_TO_RULE_MAP } from './evidence-completeness.js';
import {
  DEFAULT_APPLICABLE_PANELS,
  STATUTORY_FIELDS,
  computeAllDetectabilityMaps,
} from './detectability-map.js';

export const NegativeEvidenceState = Object.freeze({
  PRESENT_VERIFIED: 'PRESENT_VERIFIED',
  PRESENT_UNCERTAIN: 'PRESENT_UNCERTAIN',
  CONFLICTING_EVIDENCE: 'CONFLICTING_EVIDENCE',
  UNREADABLE: 'UNREADABLE',
  NOT_CAPTURED: 'NOT_CAPTURED',
  MISSING_CONFIRMED: 'MISSING_CONFIRMED',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
});

export const SUBMINIMUM_CHAR_FLOOR_MM = 0.80;
const MIN_OCR_GLYPH_PX = 12.0;
const FINE_TEXT_EDGE_THRESHOLD = 0.035;
const COVERAGE_COMPLETENESS_THRESHOLD = 0.85;
const VALIDATED_DETECTABILITY_THRESHOLD = 0.70;

function computeWeakRegionStats(values = []) {
  if (!values.length) {
    return {
      weakRegionDetectability: 0,
      bottomQuartileDetectability: 0,
      worstCellDetectability: 0,
      meanDetectability: 0,
      lowQualityCellFraction: 1,
    };
  }
  const nums = values.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
  const asc = [...nums].sort((a, b) => a - b);
  const qCount = Math.max(1, Math.ceil(asc.length * 0.25));
  const bottomQuartileDetectability =
    asc.slice(0, qCount).reduce((acc, v) => acc + v, 0) / qCount;
  const worstCellDetectability = asc[0];
  const meanDetectability = nums.reduce((acc, v) => acc + v, 0) / nums.length;
  const lowQualityCellFraction =
    nums.filter((v) => v < 0.6).length / nums.length;

  // Poorly inspected regions cannot be ignored when confirming absence:
  // combine bottom quartile, worst-cell blend, and low-quality cell penalty.
  const tailBlend = 0.55 * worstCellDetectability + 0.45 * meanDetectability;
  const weakRegionDetectability = Math.max(
    0,
    Math.min(
      1,
      Math.min(bottomQuartileDetectability, tailBlend) *
        (1 - 0.35 * lowQualityCellFraction)
    )
  );

  return {
    weakRegionDetectability: Number(weakRegionDetectability.toFixed(4)),
    bottomQuartileDetectability: Number(bottomQuartileDetectability.toFixed(4)),
    worstCellDetectability: Number(worstCellDetectability.toFixed(4)),
    meanDetectability: Number(meanDetectability.toFixed(4)),
    lowQualityCellFraction: Number(lowQualityCellFraction.toFixed(4)),
  };
}

function resolveApplicablePanelMaps({
  fieldType,
  fieldDetectability,
  packageShape = 'RECTANGULAR',
  views = [],
  registrationSummary = null,
  explicitAllPanelsCovered = false,
  viewCorrelationGroups = null,
}) {
  const shape = String(packageShape || 'RECTANGULAR').toUpperCase();
  const basePanels = DEFAULT_APPLICABLE_PANELS[fieldType] || ['PDP', 'BACK'];
  const panelMapsObj = fieldDetectability?.panels || {};

  // Determine independent views count
  let independentViews = views.length;
  if (viewCorrelationGroups) {
    independentViews = new Set(
      views.map((v, i) => viewCorrelationGroups[v.imageId || v.image_id || `img-${i}`] || `solo-${i}`)
    ).size;
  } else if (registrationSummary?.effective_distinct_views != null) {
    independentViews = Number(registrationSummary.effective_distinct_views);
  } else if (Array.isArray(registrationSummary?.duplicate_view_ids)) {
    const dups = new Set(registrationSummary.duplicate_view_ids);
    independentViews = views.filter((v, i) => !dups.has(v.imageId || v.image_id || `img-${i}`)).length;
  }

  // Optional cylindrical azimuth coverage telemetry
  let azimuthCoverage =
    registrationSummary?.azimuth_coverage ??
    registrationSummary?.azimuthCoverage ??
    null;
  if (azimuthCoverage == null && Array.isArray(views) && views.length > 0) {
    const azVals = views
      .map((v) => v.surfaceMap?.azimuth_coverage ?? v.surface_map?.azimuth_coverage ?? v.azimuthCoverage)
      .filter((x) => x != null && Number.isFinite(Number(x)));
    if (azVals.length > 0) {
      azimuthCoverage = Math.max(...azVals.map(Number));
    }
  }

  let effectivePanels = basePanels;
  let shapeCoveragePenalty = null;

  if (shape === 'CYLINDRICAL') {
    const capturedPanelNames = Object.keys(panelMapsObj).filter(
      (pt) => (panelMapsObj[pt]?.coverageScore ?? 0) > 0
    );
    if (basePanels.includes('BACK')) {
      // Cylindrical wraparound: require >= 3 independent views and measured azimuth coverage >= 0.85.
      // Never blindly accept unmeasured azimuthCoverage == null.
      if (azimuthCoverage == null && Array.isArray(views) && views.length > 0) {
        const dupSet = new Set(registrationSummary?.duplicate_view_ids || registrationSummary?.duplicateViewIds || []);
        const uniq = views.filter((v, i) => !dupSet.has(v.imageId || v.image_id || `img-${i}`));
        const active = uniq.length > 0 ? uniq : views.slice(0, 1);
        const intervals = [];
        const seen = [];
        for (const v of active) {
          const cal = v.localCalibration || v.local_calibration || {};
          const method = String(cal.method || 'UNCALIBRATED').toUpperCase();
          const isCal = Boolean(cal.is_calibrated && cal.is_valid);
          const span =
            isCal && method === 'CYLINDRICAL_RECTIFICATION'
              ? Math.min(116, Number(cal.cylindrical_params?.max_valid_angle_deg || 58) * 2)
              : isCal
                ? 90
                : 55;
          const pt = String(v.panelType || v.panel_type || 'PDP').toUpperCase();
          let cAngle = pt === 'PDP' ? 0 : pt === 'SIDE_RIGHT' ? 90 : pt === 'BACK' ? 180 : pt === 'SIDE_LEFT' ? 270 : seen.length * 90;
          while (seen.some((a) => Math.abs(((a - cAngle + 540) % 360) - 180) < 25)) {
            cAngle = (cAngle + 90) % 360;
          }
          seen.push(cAngle);
          intervals.push([cAngle - span / 2, cAngle + span / 2]);
        }
        let covDeg = 0;
        for (let deg = 0; deg < 360; deg += 1) {
          if (intervals.some(([s, e]) => ((deg - (((s % 360) + 360) % 360) + 360) % 360) <= (e - s))) {
            covDeg += 1;
          }
        }
        azimuthCoverage = Number(Math.min(1, covDeg / 360).toFixed(4));
      }
      const viewReqMet = independentViews >= 3;
      const azReqMet = azimuthCoverage != null && Number.isFinite(Number(azimuthCoverage)) && Number(azimuthCoverage) >= 0.85;
      if (!viewReqMet || !azReqMet) {
        const viewFrac = Math.min(1, independentViews / 3);
        const azFrac = azimuthCoverage != null ? Math.min(1, Number(azimuthCoverage)) : 0.0;
        shapeCoveragePenalty = Number((0.84 * Math.min(viewFrac, azFrac)).toFixed(4));
      } else {
        effectivePanels = capturedPanelNames.length > 0 ? capturedPanelNames : basePanels;
      }
    }
  } else if (shape === 'OTHER' && basePanels.includes('BACK')) {
    const capturedPanelNames = Object.keys(panelMapsObj).filter(
      (pt) => (panelMapsObj[pt]?.coverageScore ?? 0) > 0
    );
    const hasBack = capturedPanelNames.includes('BACK');
    const enoughViews = explicitAllPanelsCovered || independentViews >= 2;
    if (!hasBack && !enoughViews) {
      shapeCoveragePenalty = Number(Math.min(0.84, independentViews / 2 * 0.84).toFixed(4));
    } else if (hasBack) {
      effectivePanels = basePanels;
    } else {
      effectivePanels = capturedPanelNames.length > 0 ? capturedPanelNames : basePanels;
    }
  }

  const maps = effectivePanels
    .map((pt) => panelMapsObj[pt])
    .filter(Boolean);

  return {
    effectivePanels,
    maps,
    shapeCoveragePenalty,
    independentViews,
    azimuthCoverage: azimuthCoverage != null ? Number(azimuthCoverage) : null,
  };
}

/**
 * Compute coverage completeness, validated detectability, and belowThresholdRisk
 * across applicable panels P_app(d).
 */
export function computeApplicableRegionMetrics(params) {
  const { effectivePanels, maps, shapeCoveragePenalty, independentViews, azimuthCoverage } =
    resolveApplicablePanelMaps(params);

  const expectedPanelsCount = effectivePanels.length || 1;
  const allCells = [];
  const perPanelDval = [];
  const perPanelWorst = [];
  const perPanelBottomQ = [];
  const perPanelLowQFrac = [];
  let sumCoverage = 0;

  for (const pt of effectivePanels) {
    const m = maps.find((x) => x.panelType === pt);
    if (!m || !Array.isArray(m.regionCells) || m.regionCells.length === 0) {
      perPanelDval.push(0);
      perPanelWorst.push(0);
      perPanelBottomQ.push(0);
      perPanelLowQFrac.push(1);
      continue;
    }
    const cells = m.regionCells;
    allCells.push(...cells);
    const covCount = cells.filter((c) => Number(c.coverageScore ?? 0) > 0).length;
    sumCoverage += covCount / cells.length;
    const stats = computeWeakRegionStats(cells.map((c) => Number(c.detectability ?? 0)));
    perPanelDval.push(stats.weakRegionDetectability);
    perPanelWorst.push(stats.worstCellDetectability);
    perPanelBottomQ.push(stats.bottomQuartileDetectability);
    perPanelLowQFrac.push(stats.lowQualityCellFraction);
  }

  let coverageCompleteness = Number((sumCoverage / expectedPanelsCount).toFixed(4));
  if (shapeCoveragePenalty != null) {
    coverageCompleteness = Math.min(coverageCompleteness, shapeCoveragePenalty);
  }

  const allWeakStats = computeWeakRegionStats(allCells.map((c) => Number(c.detectability ?? 0)));
  const validatedDetectability =
    perPanelDval.length > 0
      ? Number(Math.min(allWeakStats.weakRegionDetectability, ...perPanelDval).toFixed(4))
      : 0;
  const worstCellDetectability =
    perPanelWorst.length > 0
      ? Number(Math.min(allWeakStats.worstCellDetectability, ...perPanelWorst).toFixed(4))
      : 0;
  const bottomQuartileDetectability =
    perPanelBottomQ.length > 0
      ? Number(Math.min(allWeakStats.bottomQuartileDetectability, ...perPanelBottomQ).toFixed(4))
      : 0;
  const lowQualityCellFraction =
    perPanelLowQFrac.length > 0
      ? Number(Math.max(allWeakStats.lowQualityCellFraction, ...perPanelLowQFrac).toFixed(4))
      : 1;

  // Sub-minimum print risk (belowThresholdRisk)
  let minResolvableMm = Infinity;
  let fineTextEdgeRisk = false;
  const riskReasons = [];

  for (const c of allCells) {
    if (Number(c.coverageScore ?? 0) <= 0) continue;
    const pxPerMm = c.localPxPerMm;
    if (pxPerMm != null && Number.isFinite(Number(pxPerMm)) && Number(pxPerMm) > 0) {
      const hRes = MIN_OCR_GLYPH_PX / Number(pxPerMm);
      if (hRes < minResolvableMm) minResolvableMm = hRes;
    }
    if (
      Number(c.fineTextEdgeDensity ?? 0) >= FINE_TEXT_EDGE_THRESHOLD &&
      Number(c.matchedBlockCount ?? 0) === 0
    ) {
      fineTextEdgeRisk = true;
    }
  }

  const resolutionRisk = !Number.isFinite(minResolvableMm) || minResolvableMm > SUBMINIMUM_CHAR_FLOOR_MM;
  if (resolutionRisk) riskReasons.push('INSUFFICIENT_SCALE_FOR_0_8MM_PRINT');
  if (fineTextEdgeRisk) riskReasons.push('UNDECODED_FINE_TEXT_EDGE_DENSITY');

  const belowThresholdRisk = Boolean(allCells.length > 0 && (resolutionRisk || fineTextEdgeRisk));

  return {
    applicablePanels: effectivePanels,
    coverageCompleteness: Number(coverageCompleteness.toFixed(4)),
    validatedDetectability,
    worstCellDetectability,
    bottomQuartileDetectability,
    lowQualityCellFraction,
    minResolvableCharMm: Number.isFinite(minResolvableMm) ? Number(minResolvableMm.toFixed(4)) : null,
    belowThresholdRisk,
    riskReasons,
    independentViews,
    azimuthCoverage,
  };
}

function isPositiveDeclarationValid(fieldType, decl) {
  if (!decl) return false;
  if (!isConfident(decl)) return false;
  const nv = decl.normalizedValue || {};
  if (fieldType === 'mrp') return Boolean(nv.inclTaxes && Number(nv.amount) > 0);
  if (fieldType === 'net_quantity') return Boolean(Number(nv.magnitude) > 0 && nv.isStandardUnit !== false);
  if (fieldType === 'mfg_date') return Boolean(nv.month >= 1 && nv.month <= 12 && nv.year >= 2015);
  if (fieldType === 'manufacturer') {
    const pin = String(nv.pincode || '').replace(/\s/g, '');
    return Boolean(nv.name && nv.address && /^[1-9][0-9]{5}$/.test(pin));
  }
  if (fieldType === 'customer_care') return Boolean(nv.phone || nv.email || nv.address);
  if (fieldType === 'country_of_origin') return Boolean(String(nv.country || '').trim());
  if (fieldType === 'generic_name') return Boolean(String(nv.name || '').trim());
  if (fieldType === 'expiry_date') return Boolean(nv.formatted || (nv.month && nv.year) || nv.durationValue);
  if (fieldType === 'unit_sale_price') return Boolean(Number(nv.amount) > 0 && nv.baseUnit);
  return true;
}

/**
 * Evaluate 7-state Negative Evidence classification for every statutory declaration.
 */
export function evaluateNegativeEvidence({
  declarations = {},
  detectabilitySummary = null,
  views = [],
  pdpAreaSqCm = null,
  packageShape = 'RECTANGULAR',
  conflicts = [],
  conflictRuleCodes = {},
  ruleVersions = [],
  registrationSummary = null,
  viewCorrelationGroups = null,
  productCategory = null,
  explicitAllPanelsCovered = false,
  ablationFlags = {},
}) {
  const useNegativeEvidence = ablationFlags.useNegativeEvidence !== false;
  const detSummary =
    detectabilitySummary ||
    computeAllDetectabilityMaps({
      views,
      pdpAreaSqCm,
      packageShape,
      viewCorrelationMap: viewCorrelationGroups,
      ablationFlags,
    });

  const ruleMap = Object.fromEntries((ruleVersions || []).map((r) => [r.ruleCode, r]));
  const conflictByField = Object.fromEntries((conflicts || []).map((c) => [c.field, c]));
  const categoryUpper = String(productCategory || '').toUpperCase();

  const byField = {};
  const evidenceList = [];

  for (const fieldType of STATUTORY_FIELDS) {
    const ruleCode = FIELD_TO_RULE_MAP[fieldType];
    const ruleVersion = ruleMap[ruleCode] || { ruleCode, isProvisional: fieldType === 'unit_sale_price' };
    const isProvisional = Boolean(ruleVersion.isProvisional);
    const fieldDet = detSummary?.byDeclaration?.[fieldType] || null;
    const expectedMinCharMm = fieldDet?.expectedMinCharMm ?? detSummary?.expectedMinCharMm ?? 1.75;

    const metrics = computeApplicableRegionMetrics({
      fieldType,
      fieldDetectability: fieldDet,
      packageShape,
      views,
      registrationSummary,
      explicitAllPanelsCovered,
      viewCorrelationGroups,
    });

    const decl = declarations[fieldType];
    const conflict = conflictByField[fieldType] || conflictRuleCodes[ruleCode] || null;
    const provenanceChain = (decl?.observations || []).map((o) => ({
      imageId: o.imageId,
      panelType: o.panelType,
      correlationGroupId: o.correlationGroupId || null,
      confidence: o.confidence,
    }));

    let state;
    let ruleStatus;
    let requiresManualReview = false;
    let explanation = '';

    // 1. Applicability Gate: Country of Origin for verified Indian domestic manufacturer
    const mfg = declarations.manufacturer;
    const mfgVal = mfg?.normalizedValue || {};
    const isVerifiedDomesticMfg = Boolean(
      !decl &&
        mfg &&
        isConfident(mfg) &&
        mfgVal.role !== 'importer' &&
        (mfgVal.pincode || mfgVal.state)
    );

    if (fieldType === 'country_of_origin' && isVerifiedDomesticMfg) {
      state = NegativeEvidenceState.NOT_APPLICABLE;
      ruleStatus = RuleStatus.NOT_APPLICABLE;
      requiresManualReview = false;
      explanation =
        'Domestic Indian manufacturer address verified; Country of Origin requirement under Rule 6(1)(aa) is Not Applicable.';
    } else if (conflict) {
      // 2. Conflict Gate
      state = NegativeEvidenceState.CONFLICTING_EVIDENCE;
      ruleStatus = RuleStatus.NEEDS_REVIEW;
      requiresManualReview = true;
      explanation = `Conflicting evidence detected across captured views (${conflict.summary || fieldType}). Manual verification required.`;
    } else if (decl) {
      // 3. Positive Evidence Gate
      const confident = isConfident(decl);
      const validFormat = isPositiveDeclarationValid(fieldType, decl);
      if (isProvisional) {
        state = confident ? NegativeEvidenceState.PRESENT_VERIFIED : NegativeEvidenceState.PRESENT_UNCERTAIN;
        ruleStatus = RuleStatus.NEEDS_REVIEW;
        requiresManualReview = true;
        explanation = `Declaration detected ("${decl.rawText || ''}") under provisional rule ${ruleCode}; manual verification required.`;
      } else if (!confident) {
        state = NegativeEvidenceState.PRESENT_UNCERTAIN;
        ruleStatus = RuleStatus.NEEDS_REVIEW;
        requiresManualReview = true;
        explanation = `Declaration detected with low OCR confidence (${((decl.confidence || 0) * 100).toFixed(1)}%); routed to NEEDS_REVIEW.`;
      } else if (!validFormat) {
        state = NegativeEvidenceState.PRESENT_VERIFIED;
        // Manufacturer missing PIN -> NEEDS_REVIEW; MRP missing taxes or invalid qty -> NON_COMPLIANT
        ruleStatus = fieldType === 'manufacturer' ? RuleStatus.NEEDS_REVIEW : RuleStatus.NON_COMPLIANT;
        requiresManualReview = ruleStatus === RuleStatus.NEEDS_REVIEW;
        explanation = `Declaration text verified ("${decl.rawText || ''}"), but statutory format/completeness check failed.`;
      } else {
        state = NegativeEvidenceState.PRESENT_VERIFIED;
        ruleStatus = RuleStatus.COMPLIANT;
        requiresManualReview = false;
        explanation = `Declaration verified across ${metrics.applicablePanels.join(', ')} with high confidence.`;
      }
    } else {
      // 4. Negative Evidence Gate (no observation detected)
      const isMandatoryMissing =
        fieldType === 'mrp' ||
        fieldType === 'net_quantity' ||
        fieldType === 'mfg_date' ||
        fieldType === 'customer_care' ||
        (fieldType === 'manufacturer' && categoryUpper !== 'FOOD_FSSAI') ||
        (fieldType === 'country_of_origin' && mfg && mfgVal.role === 'importer');

      if (!useNegativeEvidence) {
        // Ablation mode (noNegativeEvidence): emit MISSING_CONFIRMED directly without detectability/belowThresholdRisk gate
        state = NegativeEvidenceState.MISSING_CONFIRMED;
        if (isProvisional || !isMandatoryMissing) {
          ruleStatus = RuleStatus.NEEDS_REVIEW;
          requiresManualReview = true;
        } else {
          ruleStatus = RuleStatus.NON_COMPLIANT;
          requiresManualReview = false;
        }
        explanation = 'Negative evidence verification disabled (ablation mode); absence treated as confirmed missing.';
      } else if (metrics.coverageCompleteness < COVERAGE_COMPLETENESS_THRESHOLD) {
        state = NegativeEvidenceState.NOT_CAPTURED;
        ruleStatus = RuleStatus.NEEDS_REVIEW;
        requiresManualReview = true;
        explanation =
          `Applicable surfaces (${metrics.applicablePanels.join(', ')}) have coverage ${(metrics.coverageCompleteness * 100).toFixed(0)}% ` +
          `(< 85% required). Cannot confirm "${fieldType}" is missing; capture remaining surface(s).`;
      } else if (
        metrics.validatedDetectability < VALIDATED_DETECTABILITY_THRESHOLD ||
        metrics.belowThresholdRisk
      ) {
        state = NegativeEvidenceState.UNREADABLE;
        ruleStatus = RuleStatus.NEEDS_REVIEW;
        requiresManualReview = true;
        const reasons = [];
        if (metrics.validatedDetectability < VALIDATED_DETECTABILITY_THRESHOLD) {
          reasons.push(`validated detectability ${(metrics.validatedDetectability * 100).toFixed(0)}% < 70%`);
        }
        if (metrics.belowThresholdRisk) {
          reasons.push(
            metrics.minResolvableCharMm != null
              ? `sub-minimum print risk (min resolvable ${metrics.minResolvableCharMm.toFixed(2)}mm > ${SUBMINIMUM_CHAR_FLOOR_MM}mm or fine-text edge density)`
              : 'sub-minimum print risk (uncalibrated scale or unresolved fine-text edges)'
          );
        }
        explanation =
          `Applicable surfaces were captured (${(metrics.coverageCompleteness * 100).toFixed(0)}% coverage), ` +
          `but "${fieldType}" is classified UNREADABLE due to ${reasons.join(' and ')}. Routed to NEEDS_REVIEW.`;
      } else {
        state = NegativeEvidenceState.MISSING_CONFIRMED;
        if (isProvisional) {
          ruleStatus = RuleStatus.NEEDS_REVIEW;
          requiresManualReview = true;
          explanation = `No "${fieldType}" found under high-detectability coverage; provisional rule ${ruleCode} remains NEEDS_REVIEW.`;
        } else if (!isMandatoryMissing) {
          ruleStatus = RuleStatus.NEEDS_REVIEW;
          requiresManualReview = true;
          explanation =
            `No "${fieldType}" found under high-detectability coverage (${(metrics.validatedDetectability * 100).toFixed(0)}%); ` +
            'category-conditional applicability requires manual confirmation (NEEDS_REVIEW).';
        } else {
          ruleStatus = RuleStatus.NON_COMPLIANT;
          requiresManualReview = false;
          explanation =
            `Confirmed missing "${fieldType}" across ${metrics.applicablePanels.join(', ')} ` +
            `(coverage ${(metrics.coverageCompleteness * 100).toFixed(0)}%, validated detectability ${(metrics.validatedDetectability * 100).toFixed(0)}%, ` +
            `sub-minimum print risk: false).`;
        }
      }
    }

    const entry = {
      fieldType,
      ruleCode,
      state,
      ruleStatus,
      coverageCompleteness: metrics.coverageCompleteness,
      validatedDetectability: metrics.validatedDetectability,
      worstCellDetectability: metrics.worstCellDetectability,
      bottomQuartileDetectability: metrics.bottomQuartileDetectability,
      lowQualityCellFraction: metrics.lowQualityCellFraction,
      azimuthCoverage: metrics.azimuthCoverage,
      expectedMinCharMm,
      minResolvableCharMm: metrics.minResolvableCharMm,
      belowThresholdRisk: metrics.belowThresholdRisk,
      riskReasons: metrics.riskReasons,
      applicablePanels: metrics.applicablePanels,
      requiresManualReview,
      explanation,
      provenanceChain,
    };

    byField[fieldType] = entry;
    evidenceList.push({
      ruleCode,
      fieldType,
      negativeEvidenceState: state,
      ruleStatus,
      coverageCompleteness: metrics.coverageCompleteness,
      validatedDetectability: metrics.validatedDetectability,
      expectedMinCharMm,
      belowThresholdRisk: metrics.belowThresholdRisk,
      decisionExplanation: explanation,
      requiresManualReview,
      provenanceChain,
    });
  }

  return {
    byField,
    evidenceList,
    detectabilitySummary: detSummary,
  };
}
