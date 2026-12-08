/**
 * detectability-map.js — Feature 1: Declaration-Specific Detectability Mapping & Heatmap
 *
 * Pure JS module (zero Express, Prisma, Axios, or network imports).
 * Partitions every package panel into a 4x4 normalized (u, v) grid and computes
 * declaration-specific cell detectability from local resolution, blur, glare,
 * shadow, contrast, perspective, curvature, and calibration validity, while keeping
 * coverageScore and overallDetectability strictly separated.
 */

import fs from 'fs';
import { requiredMinFontHeightMm } from './rules/rule-7-font-size.js';
import { FIELD_TO_RULE_MAP } from './evidence-completeness.js';

let CALIBRATED_DETECTABILITY_MODEL = {
  modelVersion: 'calibrated_logistic_v2_loglinear_ppocrv4',
  featureOrder: ['logRes', 'logBlur', 'logGlare', 'logShadow', 'logContrast', 'logGeom', 'logMin'],
  weights: {
    logRes: 0.75,
    logBlur: 0.65,
    logGlare: 0.65,
    logShadow: 0.35,
    logContrast: 0.55,
    logGeom: 0.50,
    logMin: 0.85,
  },
  intercept: 2.4,
  declarationProfiles: {
    mrp: { targetScaleFactor: 0.72, minFloorMm: 1.0, blurExponent: 1.05, contrastExponent: 1.1, glareExponent: 1.05, curvatureExponent: 1.0 },
    net_quantity: { targetScaleFactor: 0.7, minFloorMm: 1.0, blurExponent: 1.0, contrastExponent: 1.05, glareExponent: 1.0, curvatureExponent: 1.0 },
    unit_sale_price: { targetScaleFactor: 0.62, minFloorMm: 0.85, blurExponent: 1.15, contrastExponent: 1.1, glareExponent: 1.05, curvatureExponent: 1.05 },
    generic_name: { targetScaleFactor: 0.75, minFloorMm: 1.0, blurExponent: 0.95, contrastExponent: 1.0, glareExponent: 1.0, curvatureExponent: 0.95 },
    mfg_date: { targetScaleFactor: 0.58, minFloorMm: 0.8, blurExponent: 1.25, contrastExponent: 1.25, glareExponent: 1.2, curvatureExponent: 1.1 },
    expiry_date: { targetScaleFactor: 0.58, minFloorMm: 0.8, blurExponent: 1.25, contrastExponent: 1.25, glareExponent: 1.2, curvatureExponent: 1.1 },
    manufacturer: { targetScaleFactor: 0.55, minFloorMm: 0.75, blurExponent: 1.3, contrastExponent: 1.18, glareExponent: 1.08, curvatureExponent: 1.2 },
    customer_care: { targetScaleFactor: 0.55, minFloorMm: 0.75, blurExponent: 1.28, contrastExponent: 1.2, glareExponent: 1.1, curvatureExponent: 1.15 },
    country_of_origin: { targetScaleFactor: 0.6, minFloorMm: 0.85, blurExponent: 1.12, contrastExponent: 1.1, glareExponent: 1.05, curvatureExponent: 1.05 },
  },
};

try {
  const weightsRaw = fs.readFileSync(
    new URL('./calibrated-detectability-weights.json', import.meta.url),
    'utf-8'
  );
  const parsed = JSON.parse(weightsRaw);
  if (parsed && parsed.weights && typeof parsed.intercept === 'number') {
    CALIBRATED_DETECTABILITY_MODEL = parsed;
  }
} catch {
  // Keep synchronized fallback constants if file unavailable
}

export const DECLARATION_OPTICAL_PROFILES = CALIBRATED_DETECTABILITY_MODEL.declarationProfiles;

function sigmoid(z) {
  const clipped = Math.max(-30, Math.min(30, Number(z) || 0));
  return 1 / (1 + Math.exp(-clipped));
}

export const STANDARD_PANELS = Object.freeze([
  'PDP',
  'BACK',
  'SIDE_LEFT',
  'SIDE_RIGHT',
  'TOP',
  'BOTTOM',
]);

export const DetectabilityBucket = Object.freeze({
  GREEN: 'GREEN',
  YELLOW: 'YELLOW',
  RED: 'RED',
  GREY: 'GREY',
});

export const DEFAULT_APPLICABLE_PANELS = Object.freeze({
  mrp: ['PDP'],
  net_quantity: ['PDP'],
  unit_sale_price: ['PDP'],
  generic_name: ['PDP'],
  manufacturer: ['PDP', 'BACK'],
  customer_care: ['PDP', 'BACK'],
  mfg_date: ['PDP', 'BACK'],
  expiry_date: ['PDP', 'BACK'],
  country_of_origin: ['PDP', 'BACK'],
});

export const STATUTORY_FIELDS = Object.freeze(Object.keys(DEFAULT_APPLICABLE_PANELS));

const GRID_ROWS = 4;
const GRID_COLS = 4;
const MIN_OCR_GLYPH_PX = 12.0;
const UNCALIBRATED_RES_CAP = 0.55;
const FALLBACK_STATUTORY_MIN_MM = 2.5;

function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

export function getDetectabilityBucket(coverageScore, detectability) {
  if (!Number.isFinite(coverageScore) || coverageScore <= 0) {
    return DetectabilityBucket.GREY;
  }
  if (detectability >= 0.72) return DetectabilityBucket.GREEN;
  if (detectability >= 0.40) return DetectabilityBucket.YELLOW;
  return DetectabilityBucket.RED;
}

/**
 * Compute statutory and effective sub-minimum character target heights in mm.
 */
export function getDeclarationOpticalProfile(fieldType = null) {
  const key = fieldType ? String(fieldType).trim().toLowerCase() : null;
  if (key && DECLARATION_OPTICAL_PROFILES[key]) {
    return DECLARATION_OPTICAL_PROFILES[key];
  }
  return {
    targetScaleFactor: 0.7,
    minFloorMm: 1.0,
    blurExponent: 1.0,
    contrastExponent: 1.0,
    glareExponent: 1.0,
    curvatureExponent: 1.0,
  };
}

export function computeTargetCharHeightsMm(pdpAreaSqCm, fieldType = null) {
  const hasValidArea =
    typeof pdpAreaSqCm === 'number' && Number.isFinite(pdpAreaSqCm) && pdpAreaSqCm > 0;
  const statutoryMinCharMm = hasValidArea
    ? requiredMinFontHeightMm(pdpAreaSqCm)
    : FALLBACK_STATUTORY_MIN_MM;
  const profile = getDeclarationOpticalProfile(fieldType);
  const effectiveTargetCharMm = Number(
    Math.max(profile.minFloorMm ?? 1.0, (profile.targetScaleFactor ?? 0.7) * statutoryMinCharMm).toFixed(4)
  );
  return { statutoryMinCharMm, effectiveTargetCharMm };
}

function extractNormalizedBox(block, imgWidth, imgHeight) {
  const nsc = block?.normalized_surface_coords || block?.normalizedSurfaceCoords;
  if (
    nsc &&
    Number.isFinite(Number(nsc.u_min)) &&
    Number.isFinite(Number(nsc.v_min)) &&
    Number.isFinite(Number(nsc.u_max)) &&
    Number.isFinite(Number(nsc.v_max))
  ) {
    return {
      uMin: clamp(Number(nsc.u_min), 0, 1),
      vMin: clamp(Number(nsc.v_min), 0, 1),
      uMax: clamp(Number(nsc.u_max), 0, 1),
      vMax: clamp(Number(nsc.v_max), 0, 1),
    };
  }

  const bbox = block?.bounding_box || block?.boundingBox;
  if (bbox && imgWidth > 0 && imgHeight > 0) {
    return {
      uMin: clamp(Number(bbox.x_min ?? 0) / imgWidth, 0, 1),
      vMin: clamp(Number(bbox.y_min ?? 0) / imgHeight, 0, 1),
      uMax: clamp(Number(bbox.x_max ?? 0) / imgWidth, 0, 1),
      vMax: clamp(Number(bbox.y_max ?? 0) / imgHeight, 0, 1),
    };
  }

  return null;
}

function boxesOverlapCell(box, uMin, vMin, uMax, vMax) {
  if (!box) return false;
  return box.uMin < uMax && box.uMax > uMin && box.vMin < vMax && box.vMax > vMin;
}

/**
 * Legacy Mock & Missing-Telemetry Fallback Adapter (§3.2.C):
 * Synthesizes deterministic 4x4 region_telemetry from image_metadata/quality and surface_map
 * when mocked OCR responses omit region_telemetry.
 */
export function synthesizeRegionTelemetry(view = {}) {
  const quality = view.quality || view.image_metadata || view.parsed?.quality || {};
  const surfaceMap = view.surfaceMap || view.surface_map || view.parsed?.surfaceMap || {};
  const localCal =
    view.localCalibration || view.local_calibration || view.parsed?.localCalibration || null;
  const fontCal =
    view.fontCalibration || view.font_calibration || view.parsed?.fontCalibration || null;
  const imgDims =
    view.imageDimensions ||
    view.image_dimensions ||
    view.parsed?.imageDimensions || { width: 800, height: 600 };

  const blurScore = Number(quality.blurScore ?? quality.blur_score ?? 120);
  const rawGlare =
    quality.glareRatio ??
    quality.glare_ratio ??
    (quality.glarePercentage ?? quality.glare_percentage ?? 0) / 100;
  const glareRatio = clamp(Number(rawGlare), 0, 1);

  const rawShadow =
    quality.shadowRatio ??
    quality.shadow_ratio ??
    (quality.shadowPercentage ?? quality.shadow_percentage ?? 0) / 100;
  const shadowRatio = clamp(Number(rawShadow), 0, 1);

  const contrastScore = clamp(
    Number(quality.localContrastMean ?? quality.local_contrast_mean ?? 0.35),
    0.05,
    1.0
  );
  const curvatureScore = clamp(
    Number(surfaceMap.curvatureScore ?? surfaceMap.curvature_score ?? 0),
    0,
    1
  );
  const perspectiveDeg = Number(
    surfaceMap.perspectiveSkewDeg ?? surfaceMap.perspective_skew_deg ?? 0
  );

  const pxGrid = localCal?.local_px_per_mm_grid || localCal?.localPxPerMmGrid || null;
  const globalPxPerMm =
    localCal?.global_px_per_mm ??
    localCal?.globalPxPerMm ??
    fontCal?.pixels_per_mm ??
    fontCal?.pixelsPerMm ??
    null;

  const textBlocks = view.textBlocks || view.text_blocks || [];
  const cells = [];

  for (let row = 0; row < GRID_ROWS; row += 1) {
    for (let col = 0; col < GRID_COLS; col += 1) {
      const uMin = col / GRID_COLS;
      const vMin = row / GRID_ROWS;
      const uMax = (col + 1) / GRID_COLS;
      const vMax = (row + 1) / GRID_ROWS;

      let localPxPerMm = null;
      if (Array.isArray(pxGrid) && Array.isArray(pxGrid[row]) && pxGrid[row][col] != null) {
        localPxPerMm = Number(pxGrid[row][col]);
      } else if (Number.isFinite(Number(globalPxPerMm)) && Number(globalPxPerMm) > 0) {
        localPxPerMm = Number(globalPxPerMm);
      }

      // Cylindrical limb penalty if curved surface and outer columns
      const isOuterCol = col === 0 || col === GRID_COLS - 1;
      const cellCurvaturePenalty =
        curvatureScore > 0 && isOuterCol
          ? clamp(curvatureScore * 1.15, 0, 1)
          : curvatureScore;

      let matchedBlockCount = 0;
      let highConfDecoded = false;
      for (const blk of textBlocks) {
        const box = extractNormalizedBox(blk, imgDims.width, imgDims.height);
        if (boxesOverlapCell(box, uMin, vMin, uMax, vMax)) {
          matchedBlockCount += 1;
          if (Number(blk.confidence ?? 0) >= 0.8) highConfDecoded = true;
        }
      }

      cells.push({
        row,
        col,
        u_min: uMin,
        v_min: vMin,
        u_max: uMax,
        v_max: vMax,
        coverage_score: 1.0,
        blur_score: blurScore,
        glare_ratio: glareRatio,
        shadow_ratio: shadowRatio,
        contrast_score: contrastScore,
        local_px_per_mm: localPxPerMm,
        perspective_angle_deg: perspectiveDeg,
        curvature_penalty: cellCurvaturePenalty,
        fine_text_edge_density: 0.0,
        is_rectified: Boolean(localCal?.is_valid && localCal?.method !== 'UNCALIBRATED'),
        matched_block_count: matchedBlockCount,
        has_decoded_high_conf_block: highConfDecoded,
      });
    }
  }

  return cells;
}

function normalizeViewRegionCells(view, ablationFlags = {}) {
  const rawCells =
    view.regionTelemetry || view.region_telemetry || view.parsed?.regionTelemetry || null;
  const localCal =
    view.localCalibration || view.local_calibration || view.parsed?.localCalibration || null;
  const fontCal =
    view.fontCalibration || view.font_calibration || view.parsed?.fontCalibration || null;
  const imgDims =
    view.imageDimensions ||
    view.image_dimensions ||
    view.parsed?.imageDimensions || { width: 800, height: 600 };
  const textBlocks = view.textBlocks || view.text_blocks || [];

  const useLocalCalibration = ablationFlags.useLocalCalibration !== false;
  const baseCells =
    Array.isArray(rawCells) && rawCells.length === GRID_ROWS * GRID_COLS
      ? rawCells
      : synthesizeRegionTelemetry(view);

  // If local calibration is ablated off, strip local grid and rectification boost
  const fallbackGlobalPx = fontCal?.is_calibrated ? Number(fontCal.pixels_per_mm ?? null) : null;

  return baseCells.map((cell, idx) => {
    const row = Number.isInteger(cell.row) ? cell.row : Math.floor(idx / GRID_COLS);
    const col = Number.isInteger(cell.col) ? cell.col : idx % GRID_COLS;
    const uMin = Number(cell.u_min ?? col / GRID_COLS);
    const vMin = Number(cell.v_min ?? row / GRID_ROWS);
    const uMax = Number(cell.u_max ?? (col + 1) / GRID_COLS);
    const vMax = Number(cell.v_max ?? (row + 1) / GRID_ROWS);

    let matchedBlockCount = Number(cell.matched_block_count ?? 0);
    let highConfDecoded = Boolean(cell.has_decoded_high_conf_block);
    let maxMatchedBlockPx = 0;

    for (const blk of textBlocks) {
      const box = extractNormalizedBox(blk, imgDims.width, imgDims.height);
      if (boxesOverlapCell(box, uMin, vMin, uMax, vMax)) {
        matchedBlockCount += 1;
        if (Number(blk.confidence ?? 0) >= 0.8) highConfDecoded = true;
        const estPx = Number(blk.estimated_font_height_px ?? 0);
        if (estPx > maxMatchedBlockPx) maxMatchedBlockPx = estPx;
      }
    }

    let localPxPerMm =
      cell.local_px_per_mm != null && Number.isFinite(Number(cell.local_px_per_mm))
        ? Number(cell.local_px_per_mm)
        : null;

    if (!useLocalCalibration) {
      localPxPerMm =
        fallbackGlobalPx && Number.isFinite(fallbackGlobalPx) && fallbackGlobalPx > 0
          ? fallbackGlobalPx
          : null;
    }

    const calIsValid = useLocalCalibration
      ? localCal
        ? Boolean(localCal.is_calibrated && localCal.is_valid !== false)
        : Boolean(localPxPerMm && localPxPerMm > 0)
      : Boolean(fallbackGlobalPx && fallbackGlobalPx > 0);

    const cellValid = cell.is_valid !== false && (localPxPerMm != null && localPxPerMm > 0) && calIsValid;

    return {
      row,
      col,
      uMin,
      vMin,
      uMax,
      vMax,
      coverageScore: clamp(Number(cell.coverage_score ?? cell.cov ?? 1.0), 0, 1),
      blurScore: Number(cell.blur_score ?? cell.sharpness_score ?? 120),
      glareRatio: clamp(Number(cell.glare_ratio ?? 0), 0, 1),
      shadowRatio: clamp(Number(cell.shadow_ratio ?? 0), 0, 1),
      contrastScore: clamp(Number(cell.contrast_score ?? 0.35), 0, 1),
      perspectiveAngleDeg: Number(cell.perspective_angle_deg ?? 0),
      curvaturePenalty: clamp(Number(cell.curvature_penalty ?? 0), 0, 1),
      localPxPerMm: cellValid ? localPxPerMm : null,
      isCalibrated: cellValid,
      fineTextEdgeDensity: clamp(Number(cell.fine_text_edge_density ?? 0), 0, 1),
      isRectified: useLocalCalibration ? Boolean(cell.is_rectified) : false,
      matchedBlockCount,
      hasDecodedHighConfBlock: highConfDecoded,
      maxMatchedBlockPx,
    };
  });
}

function evaluateViewCellDetectability(cell, effectiveTargetCharMm, ablationFlags = {}, fieldType = null) {
  const profile = getDeclarationOpticalProfile(fieldType);
  const cov = cell.coverageScore;
  if (cov <= 0) {
    return {
      cov: 0,
      detectability: 0,
      factors: { fRes: 0, fBlur: 0, fGlare: 0, fShadow: 0, fContrast: 0, fGeom: 0 },
      reasons: ['UNCAPTURED_REGION'],
    };
  }

  // Ablation toggle: when detectability mapping is disabled, coverage == detectability
  if (ablationFlags.useDetectabilityMapping === false) {
    return {
      cov,
      detectability: cov,
      factors: { fRes: 1, fBlur: 1, fGlare: 1, fShadow: 1, fContrast: 1, fGeom: 1 },
      reasons: [],
    };
  }

  let fRes;
  const reasons = [];
  if (cell.isCalibrated && cell.localPxPerMm > 0) {
    const pExp = effectiveTargetCharMm * cell.localPxPerMm;
    fRes = clamp(pExp / MIN_OCR_GLYPH_PX, 0, 1);
    if (fRes < 0.72) reasons.push('INSUFFICIENT_RESOLUTION');
  } else if (cell.hasDecodedHighConfBlock) {
    const pObs = cell.maxMatchedBlockPx > 0 ? cell.maxMatchedBlockPx : MIN_OCR_GLYPH_PX;
    fRes = clamp(pObs / MIN_OCR_GLYPH_PX, 0.55, 1.0);
  } else {
    fRes = UNCALIBRATED_RES_CAP;
    reasons.push('UNCALIBRATED_SCALE');
  }

  const fBlur = Math.pow(clamp(cell.blurScore / 110.0, 0.15, 1.0), profile.blurExponent ?? 1.0);
  if (fBlur < 0.72) reasons.push('HIGH_BLUR');

  const fGlare = Math.pow(clamp(1 - 1.6 * cell.glareRatio, 0.05, 1.0), profile.glareExponent ?? 1.0);
  if (fGlare < 0.72) reasons.push('GLARE_OCCLUSION');

  const fShadow = clamp(1 - 1.3 * cell.shadowRatio, 0.10, 1.0);
  if (fShadow < 0.72) reasons.push('SHADOW_OCCLUSION');

  const fContrast = Math.pow(clamp(cell.contrastScore / 0.25, 0.15, 1.0), profile.contrastExponent ?? 1.0);
  if (fContrast < 0.72) reasons.push('LOW_CONTRAST');

  const angleRad = degToRad(Math.min(75, Math.abs(cell.perspectiveAngleDeg)));
  const geomBase = Math.max(0.2, Math.cos(angleRad)) * (1 - 0.45 * cell.curvaturePenalty);
  const fGeom = Math.pow(clamp(geomBase, 0.1, 1.0), profile.curvatureExponent ?? 1.0);
  if (fGeom < 0.72) reasons.push('GEOMETRIC_DISTORTION');

  const rawProduct = clamp(cov * fRes * fBlur * fGlare * fShadow * fContrast * fGeom, 0, 1);
  const minFactor = Math.min(fRes, fBlur, fGlare, fShadow, fContrast, fGeom);
  const geoMean = Math.pow(Math.max(1e-4, fRes * fBlur * fGlare * fShadow * fContrast * fGeom), 1 / 6);

  let detectability;
  if (ablationFlags.useCalibratedDetectability === false) {
    detectability = rawProduct;
  } else {
    const w = CALIBRATED_DETECTABILITY_MODEL.weights;
    const b = CALIBRATED_DETECTABILITY_MODEL.intercept;
    const safeLog = (v) => Math.log(Math.max(0.05, Math.min(1.0, v)));
    // Backward-compatible with both log-linear and linear weights
    const logit =
      w.logRes != null
        ? (w.logRes || 0) * safeLog(fRes) +
          (w.logBlur || 0) * safeLog(fBlur) +
          (w.logGlare || 0) * safeLog(fGlare) +
          (w.logShadow || 0) * safeLog(fShadow) +
          (w.logContrast || 0) * safeLog(fContrast) +
          (w.logGeom || 0) * safeLog(fGeom) +
          (w.logMin || 0) * safeLog(minFactor) +
          b
        : (w.rawProduct || 0) * rawProduct +
          (w.fRes || 0) * fRes +
          (w.fBlur || 0) * fBlur +
          (w.fGlare || 0) * fGlare +
          (w.fShadow || 0) * fShadow +
          (w.fContrast || 0) * fContrast +
          (w.fGeom || 0) * fGeom +
          (w.minFactor || 0) * minFactor +
          (w.geoMean || 0) * geoMean +
          b;
    detectability = clamp(cov * sigmoid(logit), 0, 1);
    if (!cell.isCalibrated && !cell.hasDecodedHighConfBlock) {
      detectability = Math.min(detectability, UNCALIBRATED_RES_CAP);
    }
  }

  return {
    cov,
    detectability: Number(detectability.toFixed(4)),
    rawOpticalScore: Number(rawProduct.toFixed(4)),
    factors: {
      fRes: Number(fRes.toFixed(4)),
      fBlur: Number(fBlur.toFixed(4)),
      fGlare: Number(fGlare.toFixed(4)),
      fShadow: Number(fShadow.toFixed(4)),
      fContrast: Number(fContrast.toFixed(4)),
      fGeom: Number(fGeom.toFixed(4)),
      minFactor: Number(minFactor.toFixed(4)),
    },
    reasons,
  };
}

/**
 * Compute merged 4x4 detectability map for a single (fieldType, panelType) pair.
 */
export function computePanelDetectabilityMap({
  views = [],
  fieldType,
  pdpAreaSqCm = null,
  panelType = 'PDP',
  viewCorrelationMap = null,
  ablationFlags = {},
}) {
  const normPanel = String(panelType || 'PDP').toUpperCase();
  const { statutoryMinCharMm, effectiveTargetCharMm } = computeTargetCharHeightsMm(pdpAreaSqCm, fieldType);
  const panelViews = (views || []).filter(
    (v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase() === normPanel
  );

  const useCorrelationFusion = ablationFlags.useCorrelationFusion !== false;
  const viewCellsList = panelViews.map((v, idx) => {
    const imageId = v.imageId || v.image_id || `view-${idx}`;
    let groupId = `solo-${imageId}`;
    if (useCorrelationFusion) {
      if (viewCorrelationMap && viewCorrelationMap[imageId]) {
        groupId = viewCorrelationMap[imageId];
      } else if (v.correlationGroupId) {
        groupId = v.correlationGroupId;
      }
    }
    return {
      imageId,
      groupId,
      cells: normalizeViewRegionCells(v, ablationFlags),
    };
  });

  const regionCells = [];
  const reasonCounts = new Map();
  let sumDetectability = 0;
  let sumCoverage = 0;
  let uncapturedCount = 0;

  for (let row = 0; row < GRID_ROWS; row += 1) {
    for (let col = 0; col < GRID_COLS; col += 1) {
      const idx = row * GRID_COLS + col;
      const uMin = col / GRID_COLS;
      const vMin = row / GRID_ROWS;
      const uMax = (col + 1) / GRID_COLS;
      const vMax = (row + 1) / GRID_ROWS;

      if (viewCellsList.length === 0) {
        uncapturedCount += 1;
        regionCells.push({
          row,
          col,
          uMin,
          vMin,
          uMax,
          vMax,
          coverageScore: 0,
          detectability: 0,
          bucket: DetectabilityBucket.GREY,
          localPxPerMm: null,
          fineTextEdgeDensity: 0,
          matchedBlockCount: 0,
          reasons: ['UNCAPTURED_REGION'],
        });
        continue;
      }

      const groupMaxD = new Map();
      let maxCov = 0;
      let bestPxPerMm = null;
      let maxFineTextEdgeDensity = 0;
      let totalMatchedBlocks = 0;
      let bestCellReasons = [];
      let bestCellFactors = null;
      let bestCellD = -1;

      for (const vc of viewCellsList) {
        const cell = vc.cells[idx];
        const evalRes = evaluateViewCellDetectability(cell, effectiveTargetCharMm, ablationFlags, fieldType);
        maxCov = Math.max(maxCov, evalRes.cov);
        totalMatchedBlocks += cell.matchedBlockCount;
        maxFineTextEdgeDensity = Math.max(maxFineTextEdgeDensity, cell.fineTextEdgeDensity);

        if (cell.localPxPerMm != null && (bestPxPerMm == null || cell.localPxPerMm > bestPxPerMm)) {
          bestPxPerMm = cell.localPxPerMm;
        }

        const prevGroupMax = groupMaxD.get(vc.groupId) ?? 0;
        if (evalRes.detectability >= prevGroupMax) {
          groupMaxD.set(vc.groupId, evalRes.detectability);
        }

        if (evalRes.detectability > bestCellD) {
          bestCellD = evalRes.detectability;
          bestCellReasons = evalRes.reasons;
          bestCellFactors = evalRes.factors;
        }
      }

      // Independent correlation group merge: D_merged = 1 - prod_g (1 - D_{c,g})
      let prodComplement = 1.0;
      for (const dGroup of groupMaxD.values()) {
        prodComplement *= 1 - clamp(dGroup, 0, 1);
      }
      const mergedD = Number(clamp(1 - prodComplement, 0, 1).toFixed(4));
      const bucket = getDetectabilityBucket(maxCov, mergedD);

      if (maxCov <= 0) uncapturedCount += 1;
      sumCoverage += maxCov;
      sumDetectability += mergedD;

      if (maxCov > 0 && mergedD < 0.72) {
        for (const r of bestCellReasons) {
          reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
        }
      }

      regionCells.push({
        row,
        col,
        uMin,
        vMin,
        uMax,
        vMax,
        coverageScore: Number(maxCov.toFixed(4)),
        detectability: mergedD,
        bucket,
        localPxPerMm: bestPxPerMm,
        fineTextEdgeDensity: Number(maxFineTextEdgeDensity.toFixed(4)),
        matchedBlockCount: totalMatchedBlocks,
        factors: bestCellFactors,
        reasons: bestCellReasons,
      });
    }
  }

  const totalCells = GRID_ROWS * GRID_COLS;
  const coverageScore = Number((sumCoverage / totalCells).toFixed(4));
  const overallDetectability = Number((sumDetectability / totalCells).toFixed(4));
  const uncapturedFraction = Number((uncapturedCount / totalCells).toFixed(4));
  const statusBucket = getDetectabilityBucket(coverageScore, overallDetectability);
  const lowDetectabilityReasons = [...reasonCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([reason]) => reason);

  return {
    fieldType,
    ruleCode: FIELD_TO_RULE_MAP[fieldType] || null,
    panelType: normPanel,
    gridRows: GRID_ROWS,
    gridCols: GRID_COLS,
    regionCells,
    overallDetectability,
    coverageScore,
    expectedMinCharMm: effectiveTargetCharMm,
    statutoryMinCharMm,
    statusBucket,
    uncapturedFraction,
    lowDetectabilityReasons,
    calibrationModelVersion:
      ablationFlags.useCalibratedDetectability === false
        ? 'naive_uncalibrated_product'
        : CALIBRATED_DETECTABILITY_MODEL.modelVersion,
  };
}

/**
 * Compute per-declaration and per-panel detectability maps across all statutory declarations.
 */
export function computeAllDetectabilityMaps({
  views = [],
  pdpAreaSqCm = null,
  packageShape = 'RECTANGULAR',
  viewCorrelationMap = null,
  fields = STATUTORY_FIELDS,
  panels = STANDARD_PANELS,
  ablationFlags = {},
}) {
  const capturedPanels = [
    ...new Set((views || []).map((v) => String(v.panelType || v.panel_type || 'PDP').toUpperCase())),
  ];
  const activePanels = [...new Set([...panels, ...capturedPanels])];
  const { statutoryMinCharMm, effectiveTargetCharMm } = computeTargetCharHeightsMm(pdpAreaSqCm);

  const maps = [];
  const byDeclaration = {};
  let sumOverallD = 0;

  for (const fieldType of fields) {
    const applicablePanels = DEFAULT_APPLICABLE_PANELS[fieldType] || ['PDP', 'BACK'];
    const panelsToEval = [...new Set(['PDP', 'BACK', ...applicablePanels, ...capturedPanels])];
    const panelMaps = {};

    for (const pt of activePanels) {
      if (!panelsToEval.includes(pt) && !capturedPanels.includes(pt)) continue;
      const map = computePanelDetectabilityMap({
        views,
        fieldType,
        pdpAreaSqCm,
        panelType: pt,
        viewCorrelationMap,
        ablationFlags,
      });
      panelMaps[pt] = map;
      maps.push(map);
    }

    const appPanelList =
      String(packageShape || 'RECTANGULAR').toUpperCase() === 'CYLINDRICAL' &&
      capturedPanels.length >= 1
        ? [...new Set([...applicablePanels.filter((p) => p === 'PDP' || capturedPanels.includes(p)), ...capturedPanels])]
        : applicablePanels;

    const appMaps = appPanelList.map((pt) => panelMaps[pt]).filter(Boolean);
    const meanCov =
      appMaps.length > 0
        ? Number((appMaps.reduce((acc, m) => acc + m.coverageScore, 0) / appMaps.length).toFixed(4))
        : 0;
    const meanD =
      appMaps.length > 0
        ? Number(
            (appMaps.reduce((acc, m) => acc + m.overallDetectability, 0) / appMaps.length).toFixed(4)
          )
        : 0;

    const reasons = [...new Set(appMaps.flatMap((m) => m.lowDetectabilityReasons || []))];
    sumOverallD += meanD;

    byDeclaration[fieldType] = {
      fieldType,
      ruleCode: FIELD_TO_RULE_MAP[fieldType] || null,
      expectedMinCharMm: effectiveTargetCharMm,
      statutoryMinCharMm,
      applicablePanels,
      panels: panelMaps,
      coverageScore: meanCov,
      overallDetectability: meanD,
      statusBucket: getDetectabilityBucket(meanCov, meanD),
      uncapturedFraction: Number((1 - meanCov).toFixed(4)),
      lowDetectabilityReasons: reasons,
    };
  }

  const overallMeanDetectability =
    fields.length > 0 ? Number((sumOverallD / fields.length).toFixed(4)) : 0;

  return {
    maps,
    byDeclaration,
    overallMeanDetectability,
    expectedMinCharMm: effectiveTargetCharMm,
    statutoryMinCharMm,
  };
}
