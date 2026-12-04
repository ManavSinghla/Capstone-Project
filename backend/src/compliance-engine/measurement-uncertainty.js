/**
 * measurement-uncertainty.js — Feature 5: Multi-View Measurement Uncertainty Engine
 *
 * Pure JS module (zero Express, Prisma, Axios, or network imports).
 * Computes 95% confidence intervals [lowerBoundMm, upperBoundMm] for physical character
 * heights using deterministic seeded Monte Carlo (N = 1000) with positive scale clamping,
 * component uncertainty propagation (calibration, pixel quantization, glyph segmentation,
 * perspective/curvature, blur), inter-view z-consistency checks, and correlation-group
 * inverse-variance aggregation.
 */

import { RuleStatus } from './types.js';
import { requiredMinFontHeightMm } from './rules/rule-7-font-size.js';
import { parseBlockFields } from './normalizer.js';

const MONTE_CARLO_SAMPLES = 1000;
const CONFIDENCE_LEVEL = 0.95;

const DEFAULT_CAL_UNCERTAINTY = {
  ARUCO_MARKER: 0.03,
  PLANAR_HOMOGRAPHY: 0.06,
  CYLINDRICAL_RECTIFICATION: 0.08,
  PACKAGE_CONTOUR: 0.08,
  UNCALIBRATED: 0.25,
};

function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * Deterministic 32-bit FNV-1a hash + Mulberry32 PRNG seeded from inspectionId.
 */
export function createSeededPrng(seedStr = 'default-inspection') {
  let h = 2166136261 >>> 0;
  const s = String(seedStr);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let state = h || 123456789;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardNormal(rng) {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function resolveViewCalibration(view, useLocalCalibration = true) {
  const localCal =
    view.localCalibration || view.local_calibration || view.parsed?.localCalibration || null;
  const fontCal =
    view.fontCalibration || view.font_calibration || view.parsed?.fontCalibration || null;

  if (useLocalCalibration && localCal) {
    const isValid = Boolean(localCal.is_calibrated && localCal.is_valid !== false);
    const method = String(localCal.method || 'UNCALIBRATED').toUpperCase();
    const pxPerMm = Number(localCal.global_px_per_mm ?? localCal.globalPxPerMm ?? 0);
    if (!isValid || !Number.isFinite(pxPerMm) || pxPerMm <= 0 || method === 'UNCALIBRATED') {
      return {
        isValid: false,
        method: 'UNCALIBRATED',
        globalPxPerMm: null,
        localPxPerMmGrid: null,
        uncertaintyStdRatio: DEFAULT_CAL_UNCERTAINTY.UNCALIBRATED,
        distortionResidualPx: Number(localCal.distortion_residual_px ?? 0),
        fallbackReason: localCal.fallback_reason || 'Calibration invalid or uncalibrated',
      };
    }
    return {
      isValid: true,
      method,
      globalPxPerMm: pxPerMm,
      localPxPerMmGrid: localCal.local_px_per_mm_grid || localCal.localPxPerMmGrid || null,
      uncertaintyStdRatio: Number(
        localCal.uncertainty_std_ratio ??
          localCal.uncertaintyStdRatio ??
          DEFAULT_CAL_UNCERTAINTY[method] ??
          0.08
      ),
      distortionResidualPx: Number(localCal.distortion_residual_px ?? 0),
      fallbackReason: null,
    };
  }

  // Fallback to legacy font_calibration (e.g., mocked OCR responses without local_calibration)
  if (fontCal && fontCal.is_calibrated) {
    const method = String(fontCal.calibration_method || 'PACKAGE_CONTOUR').toUpperCase();
    const pxPerMm = Number(fontCal.pixels_per_mm ?? 0);
    const hasPx = Number.isFinite(pxPerMm) && pxPerMm > 0;
    return {
      isValid: true,
      method: method === 'UNCALIBRATED' ? 'PACKAGE_CONTOUR' : method,
      globalPxPerMm: hasPx ? pxPerMm : 10.0, // Legacy mock adapter when only min_statutory_font_mm is given
      isSyntheticScale: !hasPx,
      localPxPerMmGrid: null,
      uncertaintyStdRatio: 0.08,
      distortionResidualPx: 0,
      fallbackReason: null,
    };
  }

  return {
    isValid: false,
    method: 'UNCALIBRATED',
    globalPxPerMm: null,
    localPxPerMmGrid: null,
    uncertaintyStdRatio: DEFAULT_CAL_UNCERTAINTY.UNCALIBRATED,
    distortionResidualPx: 0,
    fallbackReason: 'No valid calibration reference available',
  };
}

function getLocalScaleForBlock(block, calInfo, imgDims = { width: 800, height: 600 }) {
  if (!calInfo.isValid) return null;
  const grid = calInfo.localPxPerMmGrid;
  if (Array.isArray(grid) && grid.length === 4) {
    const bbox = block?.bounding_box || block?.boundingBox;
    const nsc = block?.normalized_surface_coords || block?.normalizedSurfaceCoords;
    let u = 0.5;
    let v = 0.5;
    if (nsc && nsc.u_min != null && nsc.u_max != null) {
      u = clamp((Number(nsc.u_min) + Number(nsc.u_max)) / 2, 0, 0.999);
      v = clamp((Number(nsc.v_min) + Number(nsc.v_max)) / 2, 0, 0.999);
    } else if (bbox && imgDims.width > 0 && imgDims.height > 0) {
      u = clamp((Number(bbox.x_min ?? 0) + Number(bbox.x_max ?? 0)) / (2 * imgDims.width), 0, 0.999);
      v = clamp((Number(bbox.y_min ?? 0) + Number(bbox.y_max ?? 0)) / (2 * imgDims.height), 0, 0.999);
    }
    const row = Math.min(3, Math.max(0, Math.floor(v * 4)));
    const col = Math.min(3, Math.max(0, Math.floor(u * 4)));
    const cellPx = Number(grid[row]?.[col]);
    if (Number.isFinite(cellPx) && cellPx > 0) return cellPx;
  }
  return calInfo.globalPxPerMm;
}

function buildObservationUncertainty(obs) {
  const hPx = Math.max(1.0, Number(obs.heightPx));
  const s = Math.max(0.05, Number(obs.pxPerMm));
  const hMm = hPx / s;

  const uCal = clamp(Number(obs.uCal ?? 0.08), 0.01, 0.5);
  const uQuant = 1.0 / (Math.sqrt(12) * hPx);
  const conf = clamp(Number(obs.confidence ?? 0.9), 0.1, 1.0);
  const uSeg = 0.04 + 0.08 * (1.0 - conf);
  const curv = clamp(Number(obs.curvatureScore ?? 0), 0, 1);
  const rawSkew = Number(obs.perspectiveSkewDeg ?? 0);
  const skew = clamp(Number.isFinite(rawSkew) ? Math.abs(rawSkew) : 0, 0, 60);
  const rawDistRes = Number(obs.distortionResidualPx ?? 0);
  const distRes = Number.isFinite(rawDistRes) ? Math.max(0, rawDistRes) : 0;
  const uGeom = 0.015 + 0.06 * curv + 0.04 * (skew / 60) + Math.min(0.05, distRes / 100);
  const blurScore = Number(obs.blurScore ?? 120);
  const uBlur = clamp((110 - blurScore) / 110, 0, 1) * 0.06;

  const uObs = Math.sqrt(uQuant * uQuant + uSeg * uSeg + uGeom * uGeom + uBlur * uBlur);
  const sigmaPx = hPx * uObs;
  const sigmaMm = hMm * Math.sqrt(uCal * uCal + uObs * uObs);

  return {
    ...obs,
    heightPx: hPx,
    pxPerMm: s,
    heightMm: hMm,
    uCal,
    uQuant,
    uSeg,
    uGeom,
    uBlur,
    uObs,
    sigmaPx,
    sigmaMm,
  };
}

/**
 * Evaluate interval verdict against Rule 7 Table-I minimum required height.
 */
export function evaluateIntervalVerdict(interval, requiredMinMm) {
  if (
    !interval ||
    !interval.isValid ||
    interval.estimatedMm == null ||
    interval.lowerBoundMm == null ||
    interval.upperBoundMm == null ||
    requiredMinMm == null ||
    !Number.isFinite(Number(requiredMinMm))
  ) {
    return RuleStatus.NEEDS_REVIEW;
  }
  const req = Number(requiredMinMm);
  if (interval.lowerBoundMm >= req) return RuleStatus.COMPLIANT;
  if (interval.upperBoundMm < req) return RuleStatus.NON_COMPLIANT;
  return RuleStatus.NEEDS_REVIEW;
}

/**
 * Compute a MeasurementInterval for a single field given calibrated observations.
 */
export function computeFieldMeasurementInterval({
  fieldType,
  ruleCode = 'RULE_7_FONT_SIZE',
  observations = [],
  requiredMinMm = null,
  inspectionId = 'default-inspection',
  ablationFlags = {},
}) {
  const useUncertainty = ablationFlags.useUncertainty !== false;
  const useCorrelationFusion = ablationFlags.useCorrelationFusion !== false;

  const validObs = observations.filter(
    (o) => o.isValid && Number.isFinite(o.heightPx) && o.heightPx > 0 && Number.isFinite(o.pxPerMm) && o.pxPerMm > 0
  );

  if (validObs.length === 0) {
    return {
      fieldType,
      ruleCode,
      estimatedMm: null,
      lowerBoundMm: null,
      upperBoundMm: null,
      uncertaintyMm: null,
      requiredMinMm,
      confidenceLevel: CONFIDENCE_LEVEL,
      estimationMethod: useUncertainty ? `MONTE_CARLO_${MONTE_CARLO_SAMPLES}` : 'POINT_ESTIMATE_NO_UNCERTAINTY',
      calibrationMethod: 'UNCALIBRATED',
      evidenceSources: observations.map((o) => ({
        imageId: o.imageId,
        panelType: o.panelType,
        isValid: false,
        calibrationMethod: o.calibrationMethod || 'UNCALIBRATED',
      })),
      isValid: false,
      interViewConsistencyScore: null,
      consistencyFlag: 'UNCALIBRATED',
      verdict: RuleStatus.NEEDS_REVIEW,
    };
  }

  const enriched = validObs.map(buildObservationUncertainty);

  // Cluster by correlation group (or solo when correlation fusion is ablated off)
  const byGroup = new Map();
  enriched.forEach((o, idx) => {
    const gid = useCorrelationFusion ? o.correlationGroupId || `solo-${o.imageId || idx}` : `solo-${idx}`;
    if (!byGroup.has(gid)) byGroup.set(gid, []);
    byGroup.get(gid).push(o);
  });

  // Group-level representative summaries for inter-view consistency check
  const groupStats = [];
  for (const [gid, gObs] of byGroup.entries()) {
    const invVarSum = gObs.reduce((acc, o) => acc + 1 / Math.max(1e-6, o.sigmaMm * o.sigmaMm), 0);
    const meanMm =
      gObs.reduce((acc, o) => acc + o.heightMm / Math.max(1e-6, o.sigmaMm * o.sigmaMm), 0) /
      invVarSum;
    // Duplicate observations in same correlation group share calibration & cannot shrink variance below best single obs
    const minObsSigma = Math.min(...gObs.map((o) => o.sigmaMm));
    groupStats.push({
      gid,
      obs: gObs,
      meanMm,
      sigmaMm: minObsSigma,
      weight: 1 / Math.max(1e-6, minObsSigma * minObsSigma),
    });
  }

  // Inter-view consistency check z_ij = |h_i - h_j| / sqrt(sigma_i^2 + sigma_j^2)
  let maxZ = 0;
  for (let i = 0; i < groupStats.length; i += 1) {
    for (let j = i + 1; j < groupStats.length; j += 1) {
      const gi = groupStats[i];
      const gj = groupStats[j];
      const z = Math.abs(gi.meanMm - gj.meanMm) / Math.sqrt(gi.sigmaMm * gi.sigmaMm + gj.sigmaMm * gj.sigmaMm);
      if (z > maxZ) maxZ = z;
    }
  }

  let consistencyFlag = groupStats.length <= 1 ? 'SINGLE_VIEW' : 'CONSISTENT';
  let interViewConsistencyScore =
    groupStats.length <= 1 ? 1.0 : Number(Math.exp(-0.25 * Math.max(0, maxZ - 1.0)).toFixed(4));

  let interViewSpreadSigma = 0;
  if (groupStats.length > 1 && maxZ > 2.5) {
    consistencyFlag = 'INCONSISTENT_CALIBRATION';
    // Identify consensus median & down-weight the most inconsistent group
    const sortedMeans = [...groupStats].map((g) => g.meanMm).sort((a, b) => a - b);
    const medianMm = sortedMeans[Math.floor(sortedMeans.length / 2)];
    let worstIdx = 0;
    let worstDev = -1;
    groupStats.forEach((g, idx) => {
      const dev = Math.abs(g.meanMm - medianMm);
      if (dev > worstDev) {
        worstDev = dev;
        worstIdx = idx;
      }
    });
    groupStats[worstIdx].weight *= 0.25;
    interViewSpreadSigma = worstDev * 0.5;
  }

  // Point estimate (inverse-variance weighted mean across independent groups)
  const totalW = groupStats.reduce((acc, g) => acc + g.weight, 0);
  const pointEstimate = groupStats.reduce((acc, g) => acc + g.weight * g.meanMm, 0) / totalW;

  const calMethods = [...new Set(enriched.map((o) => o.calibrationMethod))];
  const primaryCalMethod = calMethods[0] || 'PACKAGE_CONTOUR';

  const evidenceSources = enriched.map((o) => ({
    imageId: o.imageId,
    panelType: o.panelType,
    correlationGroupId: o.correlationGroupId,
    calibrationMethod: o.calibrationMethod,
    heightPx: Number(o.heightPx.toFixed(2)),
    pxPerMm: Number(o.pxPerMm.toFixed(4)),
    heightMm: Number(o.heightMm.toFixed(4)),
    uCal: Number(o.uCal.toFixed(4)),
    uObs: Number(o.uObs.toFixed(4)),
  }));

  // Ablation mode: zero-uncertainty scalar comparison
  if (!useUncertainty) {
    const est = Number(pointEstimate.toFixed(4));
    const interval = {
      fieldType,
      ruleCode,
      estimatedMm: est,
      lowerBoundMm: est,
      upperBoundMm: est,
      uncertaintyMm: 0,
      requiredMinMm,
      confidenceLevel: CONFIDENCE_LEVEL,
      estimationMethod: 'POINT_ESTIMATE_NO_UNCERTAINTY',
      calibrationMethod: primaryCalMethod,
      evidenceSources,
      isValid: true,
      interViewConsistencyScore,
      consistencyFlag,
    };
    interval.verdict = evaluateIntervalVerdict(interval, requiredMinMm);
    return interval;
  }

  // Deterministic seeded Monte Carlo (N = 1000) with positive scale clamp
  const rng = createSeededPrng(`${inspectionId}:${fieldType}`);
  const draws = new Array(MONTE_CARLO_SAMPLES);

  for (let k = 0; k < MONTE_CARLO_SAMPLES; k += 1) {
    let num = 0;
    let den = 0;

    for (const g of groupStats) {
      // Shared calibration draw per correlation group so duplicates do not reduce calibration error
      const zCalGroup = sampleStandardNormal(rng);
      let gNum = 0;
      let gDen = 0;

      for (const o of g.obs) {
        const sTilde = Math.max(0.05, o.pxPerMm * Math.exp(zCalGroup * o.uCal));
        const hPxTilde = Math.max(1.0, o.heightPx + sampleStandardNormal(rng) * o.sigmaPx);
        const hMmTilde = hPxTilde / sTilde;
        const wObs = 1 / Math.max(1e-6, o.sigmaMm * o.sigmaMm);
        gNum += wObs * hMmTilde;
        gDen += wObs;
      }

      const hGroupDraw = gNum / gDen;
      num += g.weight * hGroupDraw;
      den += g.weight;
    }

    let combinedDraw = num / den;
    if (interViewSpreadSigma > 0) {
      combinedDraw = Math.max(0.05, combinedDraw + sampleStandardNormal(rng) * interViewSpreadSigma);
    }
    draws[k] = combinedDraw;
  }

  draws.sort((a, b) => a - b);
  const lowIdx = Math.floor(0.025 * MONTE_CARLO_SAMPLES); // 25
  const midIdx = Math.floor(0.5 * MONTE_CARLO_SAMPLES); // 500
  const highIdx = Math.min(MONTE_CARLO_SAMPLES - 1, Math.ceil(0.975 * MONTE_CARLO_SAMPLES) - 1); // 974

  const lowerBoundMm = Number(draws[lowIdx].toFixed(4));
  const upperBoundMm = Number(draws[highIdx].toFixed(4));
  const estimatedMm = Number(clamp(draws[midIdx], lowerBoundMm, upperBoundMm).toFixed(4));
  const uncertaintyMm = Number(((upperBoundMm - lowerBoundMm) / 2).toFixed(4));

  const interval = {
    fieldType,
    ruleCode,
    estimatedMm,
    lowerBoundMm,
    upperBoundMm,
    uncertaintyMm,
    requiredMinMm,
    confidenceLevel: CONFIDENCE_LEVEL,
    estimationMethod: `MONTE_CARLO_${MONTE_CARLO_SAMPLES}`,
    calibrationMethod: primaryCalMethod,
    evidenceSources,
    isValid: true,
    interViewConsistencyScore,
    consistencyFlag,
    maxInterViewZ: Number(maxZ.toFixed(4)),
  };
  interval.verdict = evaluateIntervalVerdict(interval, requiredMinMm);
  return interval;
}

/**
 * Compute measurement intervals across all statutory observations from multi-panel payloads.
 * Emits aggregate 'min_statutory' interval (governing Rule 7) + per-field intervals.
 */
export function computeMeasurementIntervals({
  panelPayloads = [],
  pdpAreaSqCm = null,
  inspectionId = 'default-inspection',
  viewCorrelationGroups = null,
  ablationFlags = {},
}) {
  const useLocalCalibration = ablationFlags.useLocalCalibration !== false;
  const requiredMinMm =
    typeof pdpAreaSqCm === 'number' && Number.isFinite(pdpAreaSqCm) && pdpAreaSqCm > 0
      ? requiredMinFontHeightMm(pdpAreaSqCm)
      : null;

  const obsByField = {};

  panelPayloads.forEach((panel, idx) => {
    const imageId = panel.imageId || panel.image_id || `img-${idx}`;
    const panelType = String(panel.panelType || panel.panel_type || 'PDP').toUpperCase();
    const correlationGroupId =
      (viewCorrelationGroups && viewCorrelationGroups[imageId]) ||
      panel.correlationGroupId ||
      `solo-${imageId}`;
    const quality = panel.quality || panel.image_metadata || {};
    const surfaceMap = panel.surfaceMap || panel.surface_map || {};
    const imgDims = panel.imageDimensions || panel.image_dimensions || { width: 800, height: 600 };
    const calInfo = resolveViewCalibration(panel, useLocalCalibration);

    const blocks = panel.textBlocks || panel.text_blocks || [];
    let matchedStatutoryBlocks = 0;

    for (const blk of blocks) {
      const parsed = parseBlockFields(blk);
      if (!parsed.length) continue;
      const estPx = Number(blk.estimated_font_height_px ?? 0);
      const measMm = Number(blk.measured_font_height_mm ?? 0);
      const localPxPerMm = getLocalScaleForBlock(blk, calInfo, imgDims);
      const heightPx =
        estPx > 0
          ? estPx
          : measMm > 0 && localPxPerMm > 0
          ? measMm * localPxPerMm
          : 0;

      if (heightPx <= 0) continue;
      matchedStatutoryBlocks += 1;

      for (const { fieldName } of parsed) {
        obsByField[fieldName] = obsByField[fieldName] || [];
        obsByField[fieldName].push({
          fieldType: fieldName,
          imageId,
          panelType,
          correlationGroupId,
          isValid: calInfo.isValid,
          calibrationMethod: calInfo.method,
          heightPx,
          pxPerMm: localPxPerMm,
          uCal: calInfo.uncertaintyStdRatio,
          confidence: blk.confidence ?? 0.9,
          curvatureScore: surfaceMap.curvatureScore ?? surfaceMap.curvature_score ?? 0,
          perspectiveSkewDeg: surfaceMap.perspectiveSkewDeg ?? surfaceMap.perspective_skew_deg ?? 0,
          distortionResidualPx: calInfo.distortionResidualPx,
          blurScore: quality.blurScore ?? quality.blur_score ?? 120,
        });
      }
    }

    // Legacy mock fallback (§3.2.C): use font_calibration.statutory_measurements or min_statutory_font_mm
    const fontCal = panel.fontCalibration || panel.font_calibration || panel.parsed?.fontCalibration;
    if (matchedStatutoryBlocks === 0 && fontCal?.is_calibrated) {
      const statList = Array.isArray(fontCal.statutory_measurements)
        ? fontCal.statutory_measurements
        : [];
      const fallbackPxPerMm = calInfo.globalPxPerMm || 10.0;
      if (statList.length > 0) {
        for (const sm of statList) {
          const fname = String(sm.field || 'mrp').toLowerCase();
          const hMm = Number(sm.height_mm ?? 0);
          const hPx = Number(sm.glyph_height_px ?? (hMm > 0 ? hMm * fallbackPxPerMm : 0));
          if (hPx <= 0) continue;
          obsByField[fname] = obsByField[fname] || [];
          obsByField[fname].push({
            fieldType: fname,
            imageId,
            panelType,
            correlationGroupId,
            isValid: calInfo.isValid,
            calibrationMethod: calInfo.method,
            heightPx: hPx,
            pxPerMm: fallbackPxPerMm,
            uCal: 0.08,
            confidence: 0.92,
            curvatureScore: surfaceMap.curvatureScore ?? surfaceMap.curvature_score ?? 0,
            perspectiveSkewDeg: surfaceMap.perspectiveSkewDeg ?? surfaceMap.perspective_skew_deg ?? 0,
            distortionResidualPx: calInfo.distortionResidualPx,
            blurScore: quality.blurScore ?? quality.blur_score ?? 120,
          });
        }
      } else if (Number(fontCal.min_statutory_font_mm) > 0) {
        const minMm = Number(fontCal.min_statutory_font_mm);
        obsByField._legacy_min_statutory = obsByField._legacy_min_statutory || [];
        obsByField._legacy_min_statutory.push({
          fieldType: 'min_statutory',
          imageId,
          panelType,
          correlationGroupId,
          isValid: calInfo.isValid,
          calibrationMethod: calInfo.method,
          heightPx: minMm * fallbackPxPerMm,
          pxPerMm: fallbackPxPerMm,
          uCal: 0.08,
          confidence: 0.92,
          curvatureScore: surfaceMap.curvatureScore ?? surfaceMap.curvature_score ?? 0,
          perspectiveSkewDeg: surfaceMap.perspectiveSkewDeg ?? surfaceMap.perspective_skew_deg ?? 0,
          distortionResidualPx: calInfo.distortionResidualPx,
          blurScore: quality.blurScore ?? quality.blur_score ?? 120,
        });
      }
    }
  });

  const perFieldIntervals = [];
  for (const [fieldName, obsList] of Object.entries(obsByField)) {
    if (fieldName === '_legacy_min_statutory') continue;
    perFieldIntervals.push(
      computeFieldMeasurementInterval({
        fieldType: fieldName,
        ruleCode: 'RULE_7_FONT_SIZE',
        observations: obsList,
        requiredMinMm,
        inspectionId,
        ablationFlags,
      })
    );
  }

  let minStatutoryInterval;
  if (perFieldIntervals.some((x) => x.isValid)) {
    const validFields = perFieldIntervals.filter((x) => x.isValid);
    validFields.sort((a, b) => a.lowerBoundMm - b.lowerBoundMm);
    const governing = validFields[0];
    minStatutoryInterval = {
      ...governing,
      fieldType: 'min_statutory',
      ruleCode: 'RULE_7_FONT_SIZE',
      governingField: governing.fieldType,
    };
  } else if (obsByField._legacy_min_statutory) {
    minStatutoryInterval = computeFieldMeasurementInterval({
      fieldType: 'min_statutory',
      ruleCode: 'RULE_7_FONT_SIZE',
      observations: obsByField._legacy_min_statutory,
      requiredMinMm,
      inspectionId,
      ablationFlags,
    });
  } else {
    // Uncalibrated or no statutory glyph observations
    const fallbackObs = Object.values(obsByField).flat();
    minStatutoryInterval = computeFieldMeasurementInterval({
      fieldType: 'min_statutory',
      ruleCode: 'RULE_7_FONT_SIZE',
      observations: fallbackObs,
      requiredMinMm,
      inspectionId,
      ablationFlags,
    });
  }

  return [minStatutoryInterval, ...perFieldIntervals];
}
