/**
 * adaptive-optimizer.js — Features 3 & 8: Regulation-Driven Adaptive Capture Optimization & Termination
 *
 * Pure JS module (zero Express, Prisma, Axios, or network imports).
 * Evaluates candidate capture actions (CAPTURE_PANEL, RECAPTURE_REGION, CLOSEUP_CALIBRATION,
 * RECAPTURE_CONFLICT) using expected detectability gain, measurement uncertainty reduction,
 * compliance decision error reduction, unresolved declaration ratio, independence, and effort.
 * Manages the stateful 5-state inspection termination machine without fixed image-count cutoffs.
 */

import { RuleStatus } from './types.js';
import { NegativeEvidenceState } from './negative-evidence.js';
import { FIELD_TO_RULE_MAP } from './evidence-completeness.js';

export const SessionLifecycleStatus = Object.freeze({
  INSPECTION_IN_PROGRESS: 'INSPECTION_IN_PROGRESS',
  ADDITIONAL_CAPTURE_REQUIRED: 'ADDITIONAL_CAPTURE_REQUIRED',
  EVIDENCE_SUFFICIENT: 'EVIDENCE_SUFFICIENT',
  MANUAL_REVIEW_REQUIRED: 'MANUAL_REVIEW_REQUIRED',
  INSPECTION_COMPLETED: 'INSPECTION_COMPLETED',
});

export const ActionType = Object.freeze({
  CAPTURE_PANEL: 'CAPTURE_PANEL',
  RECAPTURE_REGION: 'RECAPTURE_REGION',
  CLOSEUP_CALIBRATION: 'CLOSEUP_CALIBRATION',
  RECAPTURE_CONFLICT: 'RECAPTURE_CONFLICT',
});

const UTILITY_THRESHOLD = 0.18;

const MANDATORY_FIELDS = new Set([
  'mrp',
  'net_quantity',
  'mfg_date',
  'manufacturer',
  'customer_care',
]);

function isMandatoryOrActiveUnresolved(fieldType, neEntry, declarations = {}) {
  if (!neEntry) return false;
  const st = neEntry.state;
  if (
    st === NegativeEvidenceState.NOT_APPLICABLE ||
    st === NegativeEvidenceState.PRESENT_VERIFIED ||
    st === NegativeEvidenceState.MISSING_CONFIRMED
  ) {
    return false;
  }
  if (st === NegativeEvidenceState.CONFLICTING_EVIDENCE) return true;
  if (MANDATORY_FIELDS.has(fieldType)) return true;

  // Country of origin is mandatory when imported, or unresolved if manufacturer isn't verified domestic yet
  if (fieldType === 'country_of_origin') {
    const mfg = declarations.manufacturer;
    if (mfg?.normalizedValue?.role === 'importer') return true;
    // If manufacturer itself isn't verified yet, origin might still apply -> unresolved until back panel is read
    if (!mfg && (st === NegativeEvidenceState.NOT_CAPTURED || st === NegativeEvidenceState.UNREADABLE)) {
      return true;
    }
    return false;
  }

  return false;
}

function findLowestDetectabilityRegion(panelMap) {
  const cells = panelMap?.regionCells || [];
  if (cells.length === 0) {
    return { row: 1, col: 1, uMin: 0.25, vMin: 0.25, uMax: 0.5, vMax: 0.5, detectability: 0, reasons: [] };
  }
  let worst = cells[0];
  for (const c of cells) {
    if (Number(c.detectability ?? 0) < Number(worst.detectability ?? 0)) {
      worst = c;
    }
  }
  return worst;
}

function countPriorSimilarActions(priorRecommendations = [], actionType, targetPanel) {
  let count = 0;
  for (const rec of priorRecommendations || []) {
    if (rec.actionType === actionType && rec.targetPanel === targetPanel) {
      count += 1;
    }
  }
  return count;
}

function buildGuidance({
  actionType,
  targetPanel,
  targetRegion,
  targetFields,
  localCalibration,
  reasons = [],
}) {
  const hasValidGeometry = Boolean(
    localCalibration &&
      localCalibration.is_calibrated &&
      localCalibration.is_valid !== false &&
      localCalibration.method &&
      localCalibration.method !== 'UNCALIBRATED'
  );

  const fieldLabel = targetFields.map((f) => f.replace(/_/g, ' ')).join(', ') || 'statutory declarations';

  if (hasValidGeometry) {
    let tiltDeg = 0;
    let distanceDeltaCm = 0;
    let text = '';

    if (actionType === ActionType.CAPTURE_PANEL) {
      tiltDeg = 0;
      distanceDeltaCm = 0;
      text = `Rotate package to face ${targetPanel} square to camera (0° tilt) to capture ${fieldLabel}.`;
    } else if (actionType === ActionType.CLOSEUP_CALIBRATION) {
      tiltDeg = 0;
      distanceDeltaCm = -8;
      text = `Move camera ~8 cm closer to ${targetPanel} (0° tilt) with reference marker visible to achieve >=15 px/mm for ${fieldLabel}.`;
    } else if (actionType === ActionType.RECAPTURE_CONFLICT) {
      tiltDeg = 0;
      distanceDeltaCm = -5;
      text = `Re-capture ${targetPanel} ~5 cm closer perpendicular to surface to resolve conflict on ${fieldLabel}.`;
    } else {
      const hasGlare = reasons.includes('GLARE_OCCLUSION');
      tiltDeg = hasGlare ? 15 : 0;
      distanceDeltaCm = -4;
      text = hasGlare
        ? `Tilt camera ~15° off-specular and move ~4 cm closer to ${targetPanel} region (${targetRegion?.row ?? 0},${targetRegion?.col ?? 0}) to clear glare over ${fieldLabel}.`
        : `Stabilize and move ~4 cm closer to ${targetPanel} region (${targetRegion?.row ?? 0},${targetRegion?.col ?? 0}) to improve sharpness/contrast for ${fieldLabel}.`;
    }

    return {
      geometryGuidanceType: 'METRIC_CALIBRATED',
      guidanceText: text,
      numericalPoseHint: {
        target_panel: targetPanel,
        tilt_deg: tiltDeg,
        distance_delta_cm: distanceDeltaCm,
      },
    };
  }

  // Qualitative-only guidance when reliable camera geometry/calibration is unavailable
  let text = '';
  if (actionType === ActionType.CAPTURE_PANEL) {
    text = `Capture a clear, well-lit image of the ${targetPanel} panel showing ${fieldLabel}.`;
  } else if (actionType === ActionType.CLOSEUP_CALIBRATION) {
    text = `Capture a sharper close-up of ${targetPanel} with an ArUco calibration marker or full package boundaries visible to measure ${fieldLabel}.`;
  } else if (actionType === ActionType.RECAPTURE_CONFLICT) {
    text = `Re-capture a clear close-up of ${targetPanel} to verify the authoritative printed value for ${fieldLabel}.`;
  } else {
    const hasGlare = reasons.includes('GLARE_OCCLUSION');
    text = hasGlare
      ? `Adjust lighting angle or slightly tilt the package on ${targetPanel} to eliminate glare over ${fieldLabel}.`
      : `Hold steady in brighter diffuse lighting and frame ${targetPanel} closer to resolve ${fieldLabel}.`;
  }

  return {
    geometryGuidanceType: 'QUALITATIVE',
    guidanceText: text,
    numericalPoseHint: null,
  };
}

function computeOpticalHistoryStats(views = [], targetPanel = 'PDP', priorRecommendations = [], actionType = null) {
  const panelU = String(targetPanel || 'PDP').toUpperCase();
  const panelViews = views.filter(
    (v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase() === panelU
  );
  const refViews = panelViews.length > 0 ? panelViews : views;

  let blurSum = 0;
  let glareSum = 0;
  let shadowSum = 0;
  let contrastSum = 0;
  let calValidCount = 0;

  for (const v of refViews) {
    const q = v.quality || {};
    blurSum += Number(q.blurScore ?? q.blur_score ?? 120);
    glareSum += Number(q.glarePercentage ?? q.glare_percentage ?? 0);
    shadowSum += Number(q.shadowPercentage ?? q.shadow_percentage ?? 0);
    contrastSum += Number(q.localContrastMean ?? q.local_contrast_mean ?? 0.4);
    const lc = v.localCalibration || v.local_calibration || {};
    if (lc.is_calibrated && lc.is_valid) calValidCount += 1;
  }

  const n = Math.max(1, refViews.length);
  const meanBlur = refViews.length ? blurSum / n : 120;
  const meanGlare = refViews.length ? glareSum / n : 0;
  const meanShadow = refViews.length ? shadowSum / n : 0;
  const meanContrast = refViews.length ? contrastSum / n : 0.4;
  const calValidRate = refViews.length ? calValidCount / n : 0;

  // Quality success prior from existing shots in session
  const blurQuality = Math.min(1, Math.max(0.2, meanBlur / 140));
  const glarePenalty = Math.min(0.65, meanGlare / 45);
  const shadowPenalty = Math.min(0.45, meanShadow / 60);
  const contrastFactor = Math.min(1, Math.max(0.35, meanContrast / 0.42));
  const opticalSuccessPrior = Math.max(
    0.35,
    Math.min(0.96, 0.55 * blurQuality + 0.45 * contrastFactor - 0.35 * glarePenalty - 0.2 * shadowPenalty)
  );

  // Diminishing returns when similar actions already ran on this panel
  const priorCount = countPriorSimilarActions(priorRecommendations, actionType, panelU);
  const stalledRepeats = Math.max(0, panelViews.length - 1) + priorCount;
  const historyDecay = Math.exp(-0.32 * stalledRepeats);

  return {
    panelViewCount: panelViews.length,
    totalViewCount: views.length,
    meanBlur,
    meanGlare,
    meanShadow,
    meanContrast,
    calValidRate,
    opticalSuccessPrior,
    priorCount,
    historyDecay,
  };
}

function computeDynamicActionBenefits({
  actionType,
  targetPanel,
  targetFields = [],
  views = [],
  panelMap = null,
  worstCell = null,
  currentDetectability = 0.35,
  negativeEvidence = {},
  minStatInterval = null,
  localCalibration = null,
  conflict = null,
  priorRecommendations = [],
  totalUnresolvedCount = 1,
}) {
  const hist = computeOpticalHistoryStats(views, targetPanel, priorRecommendations, actionType);
  const calValid = Boolean(localCalibration?.is_calibrated && localCalibration?.is_valid);
  const isUncalibratedInterval = Boolean(!minStatInterval || !minStatInterval.isValid);
  const intervalWidth =
    minStatInterval && minStatInterval.upperBoundMm != null && minStatInterval.lowerBoundMm != null
      ? Math.max(0.05, Number(minStatInterval.upperBoundMm) - Number(minStatInterval.lowerBoundMm))
      : 1.8;
  const thresholdMm = Math.max(1.0, Number(minStatInterval?.requiredMinMm || 2.0));
  const relWidth = Math.min(1.0, intervalWidth / thresholdMm);

  // Shrinkage gain in standard error from adding one independent observation
  const nEff = Math.max(1, hist.totalViewCount);
  const seShrinkGain = Math.min(1.0, (1 / Math.sqrt(nEff) - 1 / Math.sqrt(nEff + 1)) / 0.293);

  // Boundary overlap proximity around Rule 7 threshold
  let boundaryProximity = 0.65;
  if (minStatInterval && minStatInterval.isValid && minStatInterval.estimatedMm != null) {
    const sigma = Math.max(0.08, intervalWidth / 3.92);
    const zDist = Math.abs(Number(minStatInterval.estimatedMm) - thresholdMm) / sigma;
    boundaryProximity = Math.exp(-0.45 * zDist * zDist);
  }

  let deltaD = 0.4;
  let deltaSigma = 0.25;
  let deltaPErr = 0.6;
  let effort = 0.85;

  if (actionType === ActionType.RECAPTURE_CONFLICT) {
    const confA = Number(conflict?.confidenceA ?? conflict?.confidence ?? 0.72);
    const confB = Number(conflict?.confidenceB ?? 0.68);
    const disagreement = 1.0 - Math.abs(confA - confB) * 0.5;
    deltaD = Number((Math.max(0.2, Math.min(0.75, 0.30 + 0.35 * hist.opticalSuccessPrior)) * hist.historyDecay).toFixed(4));
    deltaSigma = Number(Math.max(0.18, Math.min(0.75, 0.25 + 0.50 * seShrinkGain)).toFixed(4));
    deltaPErr = Number(Math.max(0.35, Math.min(0.96, 0.55 + 0.40 * disagreement * hist.opticalSuccessPrior)).toFixed(4));
    effort = Number(Math.max(0.65, Math.min(1.10, 0.78 + (hist.panelViewCount > 0 ? 0.08 : 0.18))).toFixed(4));
  } else if (actionType === ActionType.CAPTURE_PANEL) {
    const fieldWeight = Math.min(1.0, 0.72 + 0.07 * targetFields.length);
    deltaD = Number((Math.min(0.95, (0.62 + 0.32 * hist.opticalSuccessPrior) * fieldWeight) * hist.historyDecay).toFixed(4));
    deltaSigma = Number(Math.max(0.15, Math.min(0.65, 0.22 * seShrinkGain + (calValid ? 0.16 : 0.08))).toFixed(4));
    deltaPErr = Number(Math.max(0.45, Math.min(0.95, 0.58 + 0.35 * hist.opticalSuccessPrior * (targetFields.length / Math.max(1, totalUnresolvedCount)))).toFixed(4));
    const panelTurnEffort = String(targetPanel).toUpperCase() === 'BACK' ? 1.0 : 0.9;
    effort = Number((panelTurnEffort + (calValid ? 0 : 0.08)).toFixed(4));
  } else if (actionType === ActionType.RECAPTURE_REGION) {
    const defects = worstCell?.factors || {};
    const glareArtifactWeight = 1.0 - Number(defects.fGlare ?? 1.0);
    const blurArtifactWeight = 1.0 - Number(defects.fBlur ?? 1.0);
    const shadowArtifactWeight = 1.0 - Number(defects.fShadow ?? 1.0);
    const recoverableArtifactBoost = Math.min(
      1.0,
      0.55 + 0.45 * Math.max(glareArtifactWeight, blurArtifactWeight, shadowArtifactWeight)
    );
    const targetAchievableD = calValid ? 0.90 : 0.78;
    const rawGap = Math.max(0.12, targetAchievableD - currentDetectability);
    deltaD = Number(Math.max(0.12, Math.min(0.90, rawGap * recoverableArtifactBoost * hist.historyDecay)).toFixed(4));
    deltaSigma = Number(Math.max(0.15, Math.min(0.75, 0.20 + 0.45 * relWidth * seShrinkGain)).toFixed(4));
    const lowQFrac = Number(negativeEvidence[targetFields[0]]?.lowQualityCellFraction ?? 0.35);
    deltaPErr = Number(Math.max(0.35, Math.min(0.92, (0.48 + 0.42 * lowQFrac) * hist.opticalSuccessPrior * hist.historyDecay)).toFixed(4));
    effort = Number((hist.panelViewCount > 0 ? 0.74 : 0.88).toFixed(4));
  } else if (actionType === ActionType.CLOSEUP_CALIBRATION) {
    const hasSubminRisk = targetFields.some((f) => Boolean(negativeEvidence[f]?.belowThresholdRisk));
    const rawHeadroom = hasSubminRisk ? 0.72 : Math.max(0.28, 0.88 - currentDetectability);
    deltaD = Number(Math.max(0.22, Math.min(0.85, rawHeadroom * hist.opticalSuccessPrior * hist.historyDecay)).toFixed(4));
    const calGain = isUncalibratedInterval ? 0.92 : Math.min(0.90, 0.35 + 0.55 * relWidth);
    deltaSigma = Number(Math.max(0.28, calGain * (calValid ? 0.88 : 1.0)).toFixed(4));
    deltaPErr = Number(
      Math.max(
        0.40,
        Math.min(0.95, (isUncalibratedInterval ? 0.84 : 0.45 + 0.48 * boundaryProximity) * hist.historyDecay)
      ).toFixed(4)
    );
    effort = Number((calValid ? 0.80 : 0.96).toFixed(4));
  }

  return {
    deltaD,
    deltaSigma,
    deltaPErr,
    effort,
  };
}

function scoreAction({
  deltaD,
  deltaSigma,
  deltaPErr,
  rUnres,
  effort,
  independence,
}) {
  const num =
    0.35 * Math.max(0, Math.min(1, deltaD)) +
    0.25 * Math.max(0, Math.min(1, deltaSigma)) +
    0.25 * Math.max(0, Math.min(1, deltaPErr)) +
    0.15 * Math.max(0, Math.min(1, rUnres));
  const raw = (num / Math.max(0.25, effort)) * Math.max(0.05, Math.min(1, independence));
  return Number(raw.toFixed(4));
}

/**
 * Evaluate candidate capture actions and determine stateful session termination status.
 */
export function evaluateAdaptiveCaptureAndTermination({
  negativeEvidence = {},
  detectabilitySummary = null,
  measurementIntervals = [],
  declarations = {},
  conflicts = [],
  views = [],
  packageShape = 'RECTANGULAR',
  capturesUsed = null,
  captureBudget = 6,
  stepIndex = 1,
  priorRecommendations = [],
  localCalibration = null,
  explicitlyCompleted = false,
  forceComplete = false,
  ablationFlags = {},
}) {
  const useAdaptiveCapture = ablationFlags.useAdaptiveCapture !== false;
  const effectiveCapturesUsed = capturesUsed != null ? Number(capturesUsed) : views.length;
  const effectiveBudget = Math.max(1, Number(captureBudget || 6));

  // Identify unresolved mandatory declarations
  const unresolvedDeclarations = [];
  for (const [fieldType, entry] of Object.entries(negativeEvidence || {})) {
    if (isMandatoryOrActiveUnresolved(fieldType, entry, declarations)) {
      unresolvedDeclarations.push({
        fieldType,
        ruleCode: entry.ruleCode || FIELD_TO_RULE_MAP[fieldType] || null,
        state: entry.state,
        reason: entry.explanation,
      });
    }
  }

  // Check Rule 7 measurement interval status
  const minStatInterval =
    (measurementIntervals || []).find((m) => m.fieldType === 'min_statutory') ||
    (measurementIntervals || [])[0] ||
    null;
  const rule7Unresolved = Boolean(
    minStatInterval &&
      (!minStatInterval.isValid ||
        minStatInterval.verdict === RuleStatus.NEEDS_REVIEW ||
        minStatInterval.consistencyFlag === 'INCONSISTENT_CALIBRATION')
  );

  if (rule7Unresolved) {
    unresolvedDeclarations.push({
      fieldType: 'font_size',
      ruleCode: 'RULE_7_FONT_SIZE',
      state: !minStatInterval.isValid ? 'UNCALIBRATED' : 'THRESHOLD_OVERLAP_OR_INCONSISTENT',
      reason:
        !minStatInterval.isValid
          ? 'Rule 7 physical font-height calibration is unavailable or invalid.'
          : `Rule 7 measurement interval [${minStatInterval.lowerBoundMm}, ${minStatInterval.upperBoundMm}] mm cannot definitively clear threshold or has inconsistent inter-view calibration.`,
    });
  }

  const totalUnresolvedCount = Math.max(1, unresolvedDeclarations.length);
  const candidates = [];

  // 1. Conflict recapture candidates
  for (const c of conflicts || []) {
    const targetPanel = c.panels?.[c.panels.length - 1] || 'BACK';
    const prior = countPriorSimilarActions(priorRecommendations, ActionType.RECAPTURE_CONFLICT, targetPanel);
    const iIndep = Math.pow(0.65, prior);
    const { deltaD, deltaSigma, deltaPErr, effort } = computeDynamicActionBenefits({
      actionType: ActionType.RECAPTURE_CONFLICT,
      targetPanel,
      targetFields: [c.field],
      views,
      negativeEvidence,
      minStatInterval,
      localCalibration,
      conflict: c,
      priorRecommendations,
      totalUnresolvedCount,
    });
    const rUnres = 1 / totalUnresolvedCount;
    const utilityScore = scoreAction({
      deltaD,
      deltaSigma,
      deltaPErr,
      rUnres,
      effort,
      independence: iIndep,
    });
    const guidance = buildGuidance({
      actionType: ActionType.RECAPTURE_CONFLICT,
      targetPanel,
      targetFields: [c.field],
      localCalibration,
    });

    candidates.push({
      stepIndex,
      actionType: ActionType.RECAPTURE_CONFLICT,
      targetPanel,
      targetRegion: null,
      targetFields: [c.field],
      expectedDetectabilityGain: deltaD,
      uncertaintyReduction: deltaSigma,
      decisionErrorReduction: deltaPErr,
      noveltyIndependence: Number(iIndep.toFixed(4)),
      captureEffort: effort,
      utilityScore,
      ...guidance,
      status: 'PENDING',
    });
  }

  // 2. Uncaptured panels -> CAPTURE_PANEL
  const uncapturedByPanel = new Map();
  for (const [fieldType, entry] of Object.entries(negativeEvidence || {})) {
    if (entry.state === NegativeEvidenceState.NOT_CAPTURED) {
      const capturedPanels = new Set(
        views.map((v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase())
      );
      const missingPanel =
        (entry.applicablePanels || []).find((p) => !capturedPanels.has(p)) ||
        (String(packageShape).toUpperCase() === 'CYLINDRICAL' ? 'BACK' : 'BACK');
      if (!uncapturedByPanel.has(missingPanel)) uncapturedByPanel.set(missingPanel, []);
      uncapturedByPanel.get(missingPanel).push(fieldType);
    }
  }

  for (const [panel, fields] of uncapturedByPanel.entries()) {
    const mandatoryTargeted = fields.filter((f) =>
      isMandatoryOrActiveUnresolved(f, negativeEvidence[f], declarations)
    );
    if (mandatoryTargeted.length === 0) continue;
    const prior = countPriorSimilarActions(priorRecommendations, ActionType.CAPTURE_PANEL, panel);
    const iIndep = Math.pow(0.7, prior);
    const { deltaD, deltaSigma, deltaPErr, effort } = computeDynamicActionBenefits({
      actionType: ActionType.CAPTURE_PANEL,
      targetPanel: panel,
      targetFields: mandatoryTargeted,
      views,
      negativeEvidence,
      minStatInterval,
      localCalibration,
      priorRecommendations,
      totalUnresolvedCount,
    });
    const rUnres = Math.min(1, mandatoryTargeted.length / totalUnresolvedCount);
    const utilityScore = scoreAction({
      deltaD,
      deltaSigma,
      deltaPErr,
      rUnres,
      effort,
      independence: iIndep,
    });
    const guidance = buildGuidance({
      actionType: ActionType.CAPTURE_PANEL,
      targetPanel: panel,
      targetFields: mandatoryTargeted,
      localCalibration,
    });

    candidates.push({
      stepIndex,
      actionType: ActionType.CAPTURE_PANEL,
      targetPanel: panel,
      targetRegion: null,
      targetFields: mandatoryTargeted,
      expectedDetectabilityGain: deltaD,
      uncertaintyReduction: deltaSigma,
      decisionErrorReduction: deltaPErr,
      noveltyIndependence: Number(iIndep.toFixed(4)),
      captureEffort: effort,
      utilityScore,
      ...guidance,
      status: 'PENDING',
    });
  }

  // 3. Unreadable / low-detectability / uncertain fields -> RECAPTURE_REGION or CLOSEUP_CALIBRATION
  if (useAdaptiveCapture) {
    const unreadableByPanel = new Map();
    let needsScaleCloseupPanel = null;
    const closeupFields = [];

    for (const [fieldType, entry] of Object.entries(negativeEvidence || {})) {
      if (
        entry.state === NegativeEvidenceState.UNREADABLE ||
        entry.state === NegativeEvidenceState.PRESENT_UNCERTAIN
      ) {
        if (!isMandatoryOrActiveUnresolved(fieldType, entry, declarations)) continue;
        const targetPanel = (entry.applicablePanels || ['PDP'])[0] || 'PDP';
        if (entry.belowThresholdRisk) {
          needsScaleCloseupPanel = needsScaleCloseupPanel || targetPanel;
          closeupFields.push(fieldType);
        } else {
          if (!unreadableByPanel.has(targetPanel)) unreadableByPanel.set(targetPanel, []);
          unreadableByPanel.get(targetPanel).push(fieldType);
        }
      }
    }

    for (const [panel, fields] of unreadableByPanel.entries()) {
      const sampleField = fields[0];
      const panelMap = detectabilitySummary?.byDeclaration?.[sampleField]?.panels?.[panel] || null;
      const worstCell = findLowestDetectabilityRegion(panelMap);
      const currentD = Number(
        negativeEvidence[sampleField]?.validatedDetectability ?? panelMap?.overallDetectability ?? 0.35
      );
      const prior = countPriorSimilarActions(priorRecommendations, ActionType.RECAPTURE_REGION, panel);
      const iIndep = Math.pow(0.65, prior);
      const { deltaD, deltaSigma, deltaPErr, effort } = computeDynamicActionBenefits({
        actionType: ActionType.RECAPTURE_REGION,
        targetPanel: panel,
        targetFields: fields,
        views,
        panelMap,
        worstCell,
        currentDetectability: currentD,
        negativeEvidence,
        minStatInterval,
        localCalibration,
        priorRecommendations,
        totalUnresolvedCount,
      });
      const rUnres = Math.min(1, fields.length / totalUnresolvedCount);
      const utilityScore = scoreAction({
        deltaD,
        deltaSigma,
        deltaPErr,
        rUnres,
        effort,
        independence: iIndep,
      });

      const targetRegion = {
        row: worstCell.row,
        col: worstCell.col,
        uMin: worstCell.uMin,
        vMin: worstCell.vMin,
        uMax: worstCell.uMax,
        vMax: worstCell.vMax,
      };
      const guidance = buildGuidance({
        actionType: ActionType.RECAPTURE_REGION,
        targetPanel: panel,
        targetRegion,
        targetFields: fields,
        localCalibration,
        reasons: panelMap?.lowDetectabilityReasons || worstCell.reasons || [],
      });

      candidates.push({
        stepIndex,
        actionType: ActionType.RECAPTURE_REGION,
        targetPanel: panel,
        targetRegion,
        targetFields: fields,
        expectedDetectabilityGain: Number(deltaD.toFixed(4)),
        uncertaintyReduction: deltaSigma,
        decisionErrorReduction: deltaPErr,
        noveltyIndependence: Number(iIndep.toFixed(4)),
        captureEffort: effort,
        utilityScore,
        ...guidance,
        status: 'PENDING',
      });
    }

    // 4. Close-up calibration for Rule 7 threshold overlap / uncalibrated / sub-minimum print
    if (rule7Unresolved || needsScaleCloseupPanel) {
      const panel = needsScaleCloseupPanel || 'PDP';
      const fields = closeupFields.length > 0 ? closeupFields : ['font_size'];
      const prior = countPriorSimilarActions(
        priorRecommendations,
        ActionType.CLOSEUP_CALIBRATION,
        panel
      );
      const iIndep = Math.pow(0.65, prior);
      const { deltaD, deltaSigma, deltaPErr, effort } = computeDynamicActionBenefits({
        actionType: ActionType.CLOSEUP_CALIBRATION,
        targetPanel: panel,
        targetFields: fields,
        views,
        negativeEvidence,
        minStatInterval,
        localCalibration,
        priorRecommendations,
        totalUnresolvedCount,
      });
      const rUnres = Math.min(1, fields.length / totalUnresolvedCount);
      const utilityScore = scoreAction({
        deltaD,
        deltaSigma,
        deltaPErr,
        rUnres,
        effort,
        independence: iIndep,
      });
      const guidance = buildGuidance({
        actionType: ActionType.CLOSEUP_CALIBRATION,
        targetPanel: panel,
        targetFields: fields,
        localCalibration,
      });

      candidates.push({
        stepIndex,
        actionType: ActionType.CLOSEUP_CALIBRATION,
        targetPanel: panel,
        targetRegion: null,
        targetFields: fields,
        expectedDetectabilityGain: deltaD,
        uncertaintyReduction: deltaSigma,
        decisionErrorReduction: deltaPErr,
        noveltyIndependence: Number(iIndep.toFixed(4)),
        captureEffort: effort,
        utilityScore,
        ...guidance,
        status: 'PENDING',
      });
    }
  }

  candidates.sort((a, b) => b.utilityScore - a.utilityScore);
  const topUtility = candidates.length > 0 ? candidates[0].utilityScore : 0;
  const evidenceSufficient = unresolvedDeclarations.length === 0;

  // Stateful Termination Decision Machine
  let sessionStatus;
  let terminationReason;

  if (forceComplete || (explicitlyCompleted && evidenceSufficient)) {
    sessionStatus = SessionLifecycleStatus.INSPECTION_COMPLETED;
    terminationReason = forceComplete
      ? `Inspector explicitly finalized inspection (${unresolvedDeclarations.length} unresolved item(s) retained for audit record).`
      : 'Inspection completed with sufficient verified evidence across all statutory requirements.';
  } else if (explicitlyCompleted && !evidenceSufficient) {
    sessionStatus = SessionLifecycleStatus.MANUAL_REVIEW_REQUIRED;
    terminationReason =
      `Inspection closed with ${unresolvedDeclarations.length} unresolved item(s): ` +
      unresolvedDeclarations.map((u) => `${u.fieldType} (${u.state})`).join(', ');
  } else if (evidenceSufficient) {
    sessionStatus = SessionLifecycleStatus.EVIDENCE_SUFFICIENT;
    terminationReason =
      'All mandatory declarations have verified presence/absence and Rule 7 measurement interval is resolved.';
  } else if (
    effectiveCapturesUsed < effectiveBudget &&
    candidates.length > 0 &&
    topUtility >= UTILITY_THRESHOLD
  ) {
    sessionStatus = SessionLifecycleStatus.ADDITIONAL_CAPTURE_REQUIRED;
    terminationReason =
      `Additional capture recommended (${candidates[0].actionType} on ${candidates[0].targetPanel}, utility=${topUtility.toFixed(2)}) ` +
      `to resolve ${unresolvedDeclarations.length} item(s): ` +
      unresolvedDeclarations.map((u) => u.fieldType).join(', ');
  } else {
    sessionStatus = SessionLifecycleStatus.MANUAL_REVIEW_REQUIRED;
    terminationReason =
      effectiveCapturesUsed >= effectiveBudget
        ? `Capture budget exhausted (${effectiveCapturesUsed}/${effectiveBudget}) with ${unresolvedDeclarations.length} unresolved item(s): ` +
          unresolvedDeclarations.map((u) => `${u.fieldType} (${u.state})`).join(', ')
        : `Marginal capture utility (${topUtility.toFixed(2)} < ${UTILITY_THRESHOLD}) with ${unresolvedDeclarations.length} unresolved item(s): ` +
          unresolvedDeclarations.map((u) => `${u.fieldType} (${u.state})`).join(', ');
  }

  return {
    sessionStatus,
    terminationReason,
    evidenceSufficient,
    capturesUsed: effectiveCapturesUsed,
    captureBudget: effectiveBudget,
    topUtility,
    captureRecommendations: candidates.slice(0, 5),
    unresolvedDeclarations,
  };
}
