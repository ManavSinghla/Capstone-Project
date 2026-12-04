/**
 * inspection-repository.service.js — Dual-Mode Persistence Repository
 *
 * Manages:
 *  1. Inspection session persistence:
 *     - Bounded LRU in-memory cache (`inspectionsStore`, capped at 100 inspections)
 *     - Disk JSON snapshots at `STORAGE_DIR/{id}/session.json`
 *     - Optional PostgreSQL relational persistence across all domain tables
 *       when `ENABLE_DB_PERSISTENCE === 'true'` and `getPrismaClient()` connects.
 *  2. Research Benchmark & Ground-Truth Annotation persistence:
 *     - Isolated under `BENCHMARK_DIR` (`STORAGE_DIR/_benchmarks/experiments` & `annotations`)
 *       so inspection LRU eviction NEVER deletes benchmark experiments or annotations.
 *     - Optional Prisma persistence for `BenchmarkExperiment` and `GroundTruthAnnotation`.
 */

import fs from 'fs';
import path from 'path';
import { env } from '../config/env.js';
import { getPrismaClient } from '../config/db.js';

// ponytail: single-instance LRU Map capped at 100 sessions; DB persistence handles multi-instance scale when enabled.
export const inspectionsStore = new Map();
export const MAX_STORED_INSPECTIONS = 100;
export const SAFE_INSPECTION_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

const VALID_PANEL_ENUM = new Set(['PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM']);
const VALID_CAL_METHOD_ENUM = new Set([
  'ARUCO_MARKER',
  'PLANAR_HOMOGRAPHY',
  'CYLINDRICAL_RECTIFICATION',
  'PACKAGE_CONTOUR',
  'UNCALIBRATED',
]);
const VALID_RULE_STATUS_ENUM = new Set(['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_REVIEW', 'NOT_APPLICABLE']);
const VALID_SESSION_STATUS_ENUM = new Set([
  'INSPECTION_IN_PROGRESS',
  'ADDITIONAL_CAPTURE_REQUIRED',
  'EVIDENCE_SUFFICIENT',
  'MANUAL_REVIEW_REQUIRED',
  'INSPECTION_COMPLETED',
]);
const VALID_NE_STATE_ENUM = new Set([
  'PRESENT_VERIFIED',
  'PRESENT_UNCERTAIN',
  'CONFLICTING_EVIDENCE',
  'UNREADABLE',
  'NOT_CAPTURED',
  'MISSING_CONFIRMED',
  'NOT_APPLICABLE',
]);
const VALID_BUCKET_ENUM = new Set(['GREEN', 'YELLOW', 'RED', 'GREY']);
const VALID_SHAPE_ENUM = new Set(['RECTANGULAR', 'CYLINDRICAL', 'OTHER']);

function normalizePanelEnum(v) {
  const s = String(v || 'PDP').toUpperCase();
  return VALID_PANEL_ENUM.has(s) ? s : 'PDP';
}

function normalizeShapeEnum(v) {
  const s = String(v || 'RECTANGULAR').toUpperCase();
  return VALID_SHAPE_ENUM.has(s) ? s : 'RECTANGULAR';
}

function normalizeOverallStatusEnum(v) {
  const s = String(v || 'PROCESSING').toUpperCase();
  if (s === 'COMPLIANT' || s === 'NON_COMPLIANT' || s === 'NEEDS_REVIEW' || s === 'PROCESSING') {
    return s;
  }
  return 'NEEDS_REVIEW';
}

export function getBenchmarkDir() {
  const override = String(process.env.BENCHMARK_DIR || '').trim();
  return override || env.BENCHMARK_DIR || path.join(env.STORAGE_DIR, '_benchmarks');
}

function ensureBenchmarkSubdirs() {
  const base = getBenchmarkDir();
  const expDir = path.join(base, 'experiments');
  const annDir = path.join(base, 'annotations');
  fs.mkdirSync(expDir, { recursive: true });
  fs.mkdirSync(annDir, { recursive: true });
  return { base, expDir, annDir };
}

/**
 * Persists an inspection session to in-memory LRU cache, disk JSON snapshot,
 * and optionally PostgreSQL via Prisma when ENABLE_DB_PERSISTENCE === 'true'.
 */
export function saveInspectionRecord(id, record) {
  if (!id || !record) return record;

  if (inspectionsStore.has(id)) {
    // Refresh LRU insertion order
    inspectionsStore.delete(id);
  } else if (inspectionsStore.size >= MAX_STORED_INSPECTIONS) {
    const oldestKey = inspectionsStore.keys().next().value;
    if (oldestKey) {
      inspectionsStore.delete(oldestKey);
      if (oldestKey !== '_benchmarks' && SAFE_INSPECTION_ID_RE.test(oldestKey)) {
        const oldDir = path.join(env.STORAGE_DIR, oldestKey);
        try {
          fs.rmSync(oldDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }
  inspectionsStore.set(id, record);

  if (SAFE_INSPECTION_ID_RE.test(id) && !id.startsWith('insp-preset-') && !record.isDemoMode) {
    try {
      const dir = path.join(env.STORAGE_DIR, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(record), 'utf-8');
    } catch {
      /* ignore ephemeral FS errors */
    }

    // Optional relational DB persistence (non-blocking best-effort)
    persistInspectionToDb(record).catch((err) => {
      console.warn(`[DB] Non-blocking inspection persist warning (${id}): ${err.message}`);
    });
  }

  return record;
}

/**
 * Retrieves an inspection record from memory or disk snapshot.
 */
export function getInspectionRecord(id) {
  if (!id) return null;
  if (inspectionsStore.has(id)) {
    const existing = inspectionsStore.get(id);
    // Refresh LRU position
    inspectionsStore.delete(id);
    inspectionsStore.set(id, existing);
    return existing;
  }
  if (!SAFE_INSPECTION_ID_RE.test(id)) return null;
  try {
    const sessionFile = path.join(env.STORAGE_DIR, id, 'session.json');
    if (fs.existsSync(sessionFile)) {
      const raw = fs.readFileSync(sessionFile, 'utf-8');
      const parsed = JSON.parse(raw);
      inspectionsStore.set(id, parsed);
      return parsed;
    }
  } catch {
    /* ignore corrupt or missing snapshot */
  }
  return null;
}

/**
 * Explicitly loads an inspection from PostgreSQL if not in memory/disk.
 */
export async function getInspectionRecordAsync(id) {
  const local = getInspectionRecord(id);
  if (local) return local;
  const prisma = getPrismaClient();
  if (!prisma || !id) return null;
  try {
    const row = await prisma.inspection.findUnique({
      where: { id },
      include: {
        images: true,
        declarations: true,
        evaluations: { include: { ruleVersion: true } },
        detectabilityMaps: true,
        measurementIntervals: true,
        correlationGroups: true,
        captureRecommendations: true,
        complianceEvidence: true,
      },
    });
    if (!row) return null;
    const negativeEvidence = {};
    for (const ce of row.complianceEvidence || []) {
      if (ce.fieldType) {
        negativeEvidence[ce.fieldType] = {
          fieldType: ce.fieldType,
          ruleCode: ce.ruleCode,
          state: ce.negativeEvidenceState,
          ruleStatus: ce.ruleStatus,
          coverageCompleteness: ce.coverageCompleteness,
          validatedDetectability: ce.validatedDetectability,
          expectedMinCharMm: ce.expectedMinCharMm,
          belowThresholdRisk: ce.belowThresholdRisk,
          explanation: ce.decisionExplanation,
          requiresManualReview: ce.requiresManualReview,
          provenanceChain: ce.provenanceChain || [],
        };
      }
    }

    const reconstructed = {
      inspectionId: row.id,
      ownerId: row.ownerId || null,
      productName: row.productName,
      brandName: row.brandName,
      packageShape: row.packageShape,
      dimensions: row.dimensions || {},
      pdpAreaSqCm: row.pdpAreaSqCm > 0 ? row.pdpAreaSqCm : null,
      overallStatus: row.overallStatus,
      sessionStatus: row.sessionStatus,
      captureBudget: row.captureBudget,
      capturesUsed: row.capturesUsed,
      terminationReason: row.terminationReason,
      pipelineStep: row.pipelineStep,
      overallConfidence: row.overallConfidence,
      calibrationSummary: row.calibrationSummary ?? null,
      localCalibrations: Array.isArray(row.calibrationSummary) ? row.calibrationSummary : null,
      fontCalibration: !Array.isArray(row.calibrationSummary) ? (row.calibrationSummary ?? null) : null,
      detectabilitySummary: row.detectabilitySummary ?? null,
      evidenceSummary: row.evidenceSummary ?? null,
      multiPanelSummary: row.evidenceSummary ?? null,
      allPanelsCovered: Boolean(row.evidenceSummary?.allPanelsCovered),
      prominenceSummary: row.prominenceSummary ?? null,
      prominenceAnalysis: row.prominenceSummary ?? null,
      negativeEvidence: Object.keys(negativeEvidence).length > 0 ? negativeEvidence : null,
      complianceDecisionEvidence: row.complianceEvidence || [],
      createdAt: row.createdAt?.toISOString?.() || new Date().toISOString(),
      images: (row.images || []).map((img) => ({
        id: img.id,
        filePath: img.filePath,
        sha256: img.fileHashSha256,
        panelType: img.panelType,
        mimeType: img.mimeType,
        sizeBytes: img.fileSizeBytes,
        perceptualHash: img.perceptualHash,
        glarePercentage: img.glarePercentage,
        shadowPercentage: img.shadowPercentage,
        localContrastMean: img.localContrastMean,
        rectificationApplied: img.rectificationApplied,
        viewOrder: img.viewOrder,
      })),
      declarations: Object.fromEntries(
        (row.declarations || []).map((d) => [
          d.fieldName,
          {
            rawText: d.rawText,
            normalizedValue: d.normalizedValue,
            boundingBox: d.boundingBox,
            confidence: d.confidence,
            isUserOverridden: d.isUserOverridden,
            overrideReason: d.overrideReason,
          },
        ])
      ),
      evaluations: (row.evaluations || []).map((ev) => ({
        ruleCode: ev.ruleVersion?.ruleCode || ev.ruleVersionId,
        ruleVersionId: ev.ruleVersionId,
        status: ev.status,
        explanation: ev.explanation,
        evidenceSnippet: ev.evidenceSnippet,
        metadata: ev.metadata,
      })),
      measurementIntervals: row.measurementIntervals || [],
      evidenceCorrelationGroups: row.correlationGroups || [],
      captureRecommendations: row.captureRecommendations || [],
    };
    inspectionsStore.set(id, reconstructed);
    return reconstructed;
  } catch {
    return null;
  }
}

/**
 * Relational persistence across all 14 domain tables in schema.prisma.
 * Safe no-op when ENABLE_DB_PERSISTENCE !== 'true' or DB is unavailable.
 */
export async function persistInspectionToDb(record) {
  const prisma = getPrismaClient();
  if (!prisma || !record?.inspectionId) return false;

  const inspectionId = record.inspectionId;
  const sessionStatus = VALID_SESSION_STATUS_ENUM.has(record.sessionStatus)
    ? record.sessionStatus
    : 'INSPECTION_IN_PROGRESS';

  await prisma.inspection.upsert({
    where: { id: inspectionId },
    update: {
      ownerId: record.ownerId ?? null,
      productName: record.productName || 'Packaged Commodity',
      brandName: record.brandName ?? null,
      packageShape: normalizeShapeEnum(record.packageShape),
      dimensions: record.dimensions || {},
      pdpAreaSqCm: Number.isFinite(Number(record.pdpAreaSqCm)) && Number(record.pdpAreaSqCm) > 0
        ? Number(record.pdpAreaSqCm)
        : 0,
      overallStatus: normalizeOverallStatusEnum(record.overallStatus),
      sessionStatus,
      captureBudget: Number(record.captureBudget ?? 6),
      capturesUsed: Number(record.capturesUsed ?? 0),
      terminationReason: record.terminationReason ?? null,
      pipelineStep: Number(record.pipelineStep ?? 0),
      calibrationSummary: record.localCalibrations ?? record.fontCalibration ?? null,
      detectabilitySummary: record.detectabilitySummary ?? null,
      evidenceSummary: record.multiPanelSummary ?? null,
      prominenceSummary: record.prominenceAnalysis ?? null,
    },
    create: {
      id: inspectionId,
      ownerId: record.ownerId ?? null,
      productName: record.productName || 'Packaged Commodity',
      brandName: record.brandName ?? null,
      packageShape: normalizeShapeEnum(record.packageShape),
      dimensions: record.dimensions || {},
      pdpAreaSqCm: Number.isFinite(Number(record.pdpAreaSqCm)) && Number(record.pdpAreaSqCm) > 0
        ? Number(record.pdpAreaSqCm)
        : 0,
      overallStatus: normalizeOverallStatusEnum(record.overallStatus),
      sessionStatus,
      captureBudget: Number(record.captureBudget ?? 6),
      capturesUsed: Number(record.capturesUsed ?? 0),
      terminationReason: record.terminationReason ?? null,
      pipelineStep: Number(record.pipelineStep ?? 0),
      calibrationSummary: record.localCalibrations ?? record.fontCalibration ?? null,
      detectabilitySummary: record.detectabilitySummary ?? null,
      evidenceSummary: record.multiPanelSummary ?? null,
      prominenceSummary: record.prominenceAnalysis ?? null,
    },
  });

  // Upsert UploadedImage + PackageSurface + LocalCalibrationRecord + SurfaceRegion
  const images = Array.isArray(record.images) ? record.images : [];
  for (let idx = 0; idx < images.length; idx += 1) {
    const img = images[idx];
    const imgId = img.id;
    if (!imgId) continue;

    const panelEnum = normalizePanelEnum(img.panelType);
    const dims = img.imageDimensions || img.rawOcrParsed?.imageDimensions || null;

    await prisma.uploadedImage.upsert({
      where: { id: imgId },
      update: {
        panelType: panelEnum,
        imageWidthPx: dims?.width ?? null,
        imageHeightPx: dims?.height ?? null,
        blurScore: img.quality?.blurScore ?? null,
        perceptualHash: img.perceptualHash ?? null,
        glarePercentage: img.quality?.glarePercentage ?? null,
        shadowPercentage: img.quality?.shadowPercentage ?? null,
        localContrastMean: img.quality?.localContrastMean ?? null,
        rectificationApplied: Boolean(img.localCalibration?.is_valid),
        viewOrder: idx,
        rawOcrResult: img.rawOcrParsed ?? null,
      },
      create: {
        id: imgId,
        inspectionId,
        filePath: img.filePath || `${inspectionId}/${img.filename || imgId}`,
        fileHashSha256: img.sha256 || 'unknown',
        panelType: panelEnum,
        mimeType: img.mimeType || 'image/jpeg',
        fileSizeBytes: Number(img.sizeBytes || 0),
        imageWidthPx: dims?.width ?? null,
        imageHeightPx: dims?.height ?? null,
        blurScore: img.quality?.blurScore ?? null,
        perceptualHash: img.perceptualHash ?? null,
        glarePercentage: img.quality?.glarePercentage ?? null,
        shadowPercentage: img.quality?.shadowPercentage ?? null,
        localContrastMean: img.quality?.localContrastMean ?? null,
        rectificationApplied: Boolean(img.localCalibration?.is_valid),
        viewOrder: idx,
        rawOcrResult: img.rawOcrParsed ?? null,
      },
    });
  }

  // Upsert ExtractedDeclarations
  for (const [fieldName, decl] of Object.entries(record.declarations || {})) {
    if (!decl) continue;
    await prisma.extractedDeclaration.upsert({
      where: { inspectionId_fieldName: { inspectionId, fieldName } },
      update: {
        rawText: String(decl.rawText || ''),
        normalizedValue: decl.normalizedValue || {},
        boundingBox: decl.boundingBox ?? null,
        confidence: Number(decl.confidence ?? 0),
        isUserOverridden: Boolean(decl.isUserOverridden),
        overrideReason: decl.overrideReason ?? null,
      },
      create: {
        inspectionId,
        fieldName,
        rawText: String(decl.rawText || ''),
        normalizedValue: decl.normalizedValue || {},
        boundingBox: decl.boundingBox ?? null,
        confidence: Number(decl.confidence ?? 0),
        isUserOverridden: Boolean(decl.isUserOverridden),
        overrideReason: decl.overrideReason ?? null,
      },
    });
  }

  // Replace snapshot child collections cleanly for incremental updates
  await prisma.surfaceRegion.deleteMany({ where: { inspectionId } });
  await prisma.localCalibrationRecord.deleteMany({ where: { inspectionId } });
  await prisma.imageRegistrationTransform.deleteMany({ where: { inspectionId } });
  await prisma.packageSurface.deleteMany({ where: { inspectionId } });
  await prisma.crossPanelConflict.deleteMany({ where: { inspectionId } });
  await prisma.captureGuidanceEvent.deleteMany({ where: { inspectionId } });
  await prisma.detectabilityMap.deleteMany({ where: { inspectionId } });
  await prisma.complianceDecisionEvidence.deleteMany({ where: { inspectionId } });
  await prisma.measurementInterval.deleteMany({ where: { inspectionId } });
  await prisma.evidenceCorrelationGroup.deleteMany({ where: { inspectionId } });
  await prisma.declarationObservation.deleteMany({ where: { inspectionId } });
  await prisma.captureRecommendation.deleteMany({ where: { inspectionId } });

  const surfaceRows = [];
  for (let idx = 0; idx < images.length; idx += 1) {
    const img = images[idx];
    const sm = img.surfaceMap || {};
    const panelEnum = normalizePanelEnum(img.panelType);
    const surface = await prisma.packageSurface.create({
      data: {
        inspectionId,
        uploadedImageId: img.id || null,
        panelType: panelEnum,
        relationToPrimary: idx === 0 ? 'PRIMARY_ANCHOR' : 'REGISTERED_VIEW',
        coverageWeight: Number(sm.surface_area_ratio ?? 1.0),
        regConfidence: Number(
          record.multiPanelSummary?.registration?.view_registration_confidence?.[img.id] ?? 1.0
        ),
        curvatureScore: Number(sm.curvature_score ?? 0),
        isCurvedSurface: Boolean(sm.is_curved_surface),
        perspectiveSkewDeg: Number(sm.perspective_skew_deg ?? 0),
        surfaceSummary: sm || null,
      },
    });
    surfaceRows.push({ img, surface });

    const localCal = img.localCalibration || img.rawOcrParsed?.localCalibration || null;
    if (localCal && img.id) {
      const calMethod = VALID_CAL_METHOD_ENUM.has(String(localCal.method || '').toUpperCase())
        ? String(localCal.method).toUpperCase()
        : 'UNCALIBRATED';
      await prisma.localCalibrationRecord.create({
        data: {
          inspectionId,
          uploadedImageId: img.id,
          panelType: panelEnum,
          method: calMethod,
          isCalibrated: Boolean(localCal.is_calibrated),
          isValid: Boolean(localCal.is_valid),
          homographyMatrix: localCal.homography_matrix ?? null,
          cylindricalParams: localCal.cylindrical_params ?? null,
          globalPxPerMm: localCal.global_px_per_mm ?? null,
          localPxPerMmGrid: localCal.local_px_per_mm_grid ?? null,
          distortionResidualPx: localCal.distortion_residual_px ?? null,
          arucoMarkerIds: localCal.aruco_marker_ids ?? null,
          referenceBboxPx: localCal.reference_bbox_px ?? null,
          uncertaintyStdRatio: localCal.uncertainty_std_ratio ?? null,
          fallbackReason: localCal.fallback_reason ?? null,
        },
      });
    }

    const regionCells = img.regionTelemetry || img.rawOcrParsed?.regionTelemetry || [];
    if (Array.isArray(regionCells) && regionCells.length > 0) {
      await prisma.surfaceRegion.createMany({
        data: regionCells.map((c, cIdx) => ({
          inspectionId,
          packageSurfaceId: surface.id,
          uploadedImageId: img.id || null,
          panelType: panelEnum,
          regionRow: Number.isInteger(c.row) ? c.row : Math.floor(cIdx / 4),
          regionCol: Number.isInteger(c.col) ? c.col : cIdx % 4,
          uMin: Number(c.u_min ?? 0),
          vMin: Number(c.v_min ?? 0),
          uMax: Number(c.u_max ?? 0.25),
          vMax: Number(c.v_max ?? 0.25),
          coverageScore: Number(c.coverage_score ?? 1.0),
          sharpnessScore: Number(c.blur_score ?? 0),
          glareRatio: Number(c.glare_ratio ?? 0),
          shadowRatio: Number(c.shadow_ratio ?? 0),
          contrastScore: Number(c.contrast_score ?? 0),
          curvaturePenalty: Number(c.curvature_penalty ?? 0),
          perspectiveAngleDeg: Number(c.perspective_angle_deg ?? 0),
          effectivePxPerMm: c.local_px_per_mm ?? null,
          isRectified: Boolean(c.is_rectified),
        })),
      });
    }
  }

  // Registration transforms
  const imageIdsSet = new Set(images.map((i) => i.id).filter(Boolean));
  const regTransforms = record.multiPanelSummary?.registration?.registration_transforms || [];
  for (const t of regTransforms) {
    const src = t.source_image_id || t.sourceImageId;
    const dst = t.target_image_id || t.targetImageId;
    if (!imageIdsSet.has(src) || !imageIdsSet.has(dst)) continue;
    await prisma.imageRegistrationTransform.create({
      data: {
        inspectionId,
        sourceImageId: src,
        targetImageId: dst,
        relationship: String(t.relationship || 'SAME_PANEL_OVERLAP'),
        homographyMatrix: t.homography_matrix ?? null,
        orbGoodMatches: Number(t.orb_good_matches ?? 0),
        ransacInliers: Number(t.ransac_inliers ?? 0),
        textJaccard: Number(t.text_jaccard ?? 0),
        phashDistance: t.phash_distance ?? null,
        overlapRatio: Number(t.overlap_ratio ?? 0),
        viewpointSimilarity: Number(t.viewpoint_similarity ?? 0),
        correlationGroupId: t.correlation_group_id ?? null,
      },
    });
  }

  // EvidenceCorrelationGroup & DeclarationObservation
  const groupDbIdByKey = new Map();
  for (const g of record.evidenceCorrelationGroups || []) {
    const createdGroup = await prisma.evidenceCorrelationGroup.create({
      data: {
        inspectionId,
        fieldType: g.fieldType,
        normalizedSignature: g.normalizedSignature || '',
        memberObservationIds: g.memberObservationIds || [],
        memberImageIds: g.memberImageIds || [],
        effectiveIndependentCount: Number(g.effectiveIndependentCount ?? 1),
        duplicateCount: Number(g.duplicateCount ?? 0),
        fusedConfidence: Number(g.fusedConfidence ?? 0),
        hasValueConflict: Boolean(g.hasValueConflict),
        conflictValues: g.conflictValues ?? null,
        provenanceSummary: g.provenanceSummary || [],
      },
    });
    groupDbIdByKey.set(`${g.fieldType}:${g.id}`, createdGroup.id);
    groupDbIdByKey.set(g.fieldType, createdGroup.id);
  }

  for (const [fieldType, decl] of Object.entries(record.declarations || {})) {
    for (let idx = 0; idx < (decl?.observations || []).length; idx += 1) {
      const obs = decl.observations[idx];
      await prisma.declarationObservation.create({
        data: {
          inspectionId,
          uploadedImageId: imageIdsSet.has(obs.imageId) ? obs.imageId : null,
          correlationGroupId: groupDbIdByKey.get(fieldType) || null,
          panelType: normalizePanelEnum(obs.panelType),
          fieldType,
          rawText: String(obs.rawText || ''),
          normalizedValue: decl.normalizedValue ? JSON.stringify(decl.normalizedValue) : null,
          ocrConfidence: Number(obs.confidence ?? 0),
          viewRegConfidence: Number(obs.registrationConfidence ?? 1),
          weightedScore: Number(obs.compositeScore ?? 0),
          rawBboxPx: obs.rawBboxPx ?? null,
          rectifiedBboxPx: obs.rectifiedBboxPx ?? null,
          extractionSource: obs.processingHistory?.extractionSource ?? null,
          processingHistory: obs.processingHistory ?? null,
          isSelectedPrimary: idx === 0,
        },
      });
    }
  }

  // CrossPanelConflict
  for (const c of record.multiPanelSummary?.conflicts || []) {
    await prisma.crossPanelConflict.create({
      data: {
        inspectionId,
        fieldType: c.field,
        ruleCode: null,
        distinctValues: c.values || [],
        severity: 'HIGH',
        resolved: false,
      },
    });
  }

  // DetectabilityMap
  for (const dm of record.detectabilitySummary?.maps || []) {
    const bucket = VALID_BUCKET_ENUM.has(dm.statusBucket) ? dm.statusBucket : 'GREY';
    await prisma.detectabilityMap.create({
      data: {
        inspectionId,
        fieldType: dm.fieldType,
        ruleCode: dm.ruleCode ?? null,
        panelType: dm.panelType ? normalizePanelEnum(dm.panelType) : null,
        gridRows: Number(dm.gridRows ?? 4),
        gridCols: Number(dm.gridCols ?? 4),
        regionCells: dm.regionCells || [],
        overallDetectability: Number(dm.overallDetectability ?? 0),
        coverageScore: Number(dm.coverageScore ?? 0),
        expectedMinCharMm: dm.expectedMinCharMm ?? null,
        statusBucket: bucket,
        uncapturedFraction: Number(dm.uncapturedFraction ?? 0),
        lowDetectabilityReasons: dm.lowDetectabilityReasons ?? null,
      },
    });
  }

  // MeasurementInterval
  const intervalDbIdByRule = new Map();
  for (const mi of record.measurementIntervals || []) {
    const verdict = VALID_RULE_STATUS_ENUM.has(mi.verdict) ? mi.verdict : 'NEEDS_REVIEW';
    const createdMi = await prisma.measurementInterval.create({
      data: {
        inspectionId,
        ruleCode: mi.ruleCode || 'RULE_7_FONT_SIZE',
        fieldType: mi.fieldType || 'min_statutory',
        estimatedMm: mi.estimatedMm ?? null,
        lowerBoundMm: mi.lowerBoundMm ?? null,
        upperBoundMm: mi.upperBoundMm ?? null,
        uncertaintyMm: mi.uncertaintyMm ?? null,
        requiredMinMm: mi.requiredMinMm ?? null,
        confidenceLevel: Number(mi.confidenceLevel ?? 0.95),
        estimationMethod: String(mi.estimationMethod || 'MONTE_CARLO_1000'),
        calibrationMethod: String(mi.calibrationMethod || 'UNCALIBRATED'),
        evidenceSources: mi.evidenceSources || [],
        isValid: Boolean(mi.isValid),
        interViewConsistencyScore: mi.interViewConsistencyScore ?? null,
        consistencyFlag: mi.consistencyFlag ?? null,
        verdict,
      },
    });
    if (mi.fieldType === 'min_statutory') {
      intervalDbIdByRule.set('RULE_7_FONT_SIZE', createdMi.id);
    }
  }

  // CaptureRecommendation + CaptureGuidanceEvent
  for (const rec of record.captureRecommendations || []) {
    await prisma.captureRecommendation.create({
      data: {
        inspectionId,
        stepIndex: Number(rec.stepIndex ?? 0),
        actionType: String(rec.actionType || 'CAPTURE_PANEL'),
        targetPanel: rec.targetPanel ? normalizePanelEnum(rec.targetPanel) : null,
        targetRegion: rec.targetRegion ?? null,
        targetFields: rec.targetFields || [],
        expectedDetectabilityGain: Number(rec.expectedDetectabilityGain ?? 0),
        uncertaintyReduction: Number(rec.uncertaintyReduction ?? 0),
        decisionErrorReduction: Number(rec.decisionErrorReduction ?? 0),
        noveltyIndependence: Number(rec.noveltyIndependence ?? 1),
        captureEffort: Number(rec.captureEffort ?? 1),
        utilityScore: Number(rec.utilityScore ?? 0),
        geometryGuidanceType: String(rec.geometryGuidanceType || 'QUALITATIVE'),
        guidanceText: String(rec.guidanceText || ''),
        numericalPoseHint: rec.numericalPoseHint ?? null,
        status: String(rec.status || 'PENDING'),
      },
    });

    await prisma.captureGuidanceEvent.create({
      data: {
        inspectionId,
        action: String(rec.actionType || 'CAPTURE_PANEL'),
        recommendedPanel: rec.targetPanel ? normalizePanelEnum(rec.targetPanel) : null,
        priorityScore: Number(rec.utilityScore ?? 0),
        reason: String(rec.guidanceText || ''),
        satisfied: rec.status === 'SATISFIED',
      },
    });
  }

  // ComplianceDecisionEvidence
  for (const ev of record.complianceDecisionEvidence || []) {
    const neState = VALID_NE_STATE_ENUM.has(ev.negativeEvidenceState)
      ? ev.negativeEvidenceState
      : 'NOT_CAPTURED';
    const rStatus = VALID_RULE_STATUS_ENUM.has(ev.ruleStatus) ? ev.ruleStatus : 'NEEDS_REVIEW';
    await prisma.complianceDecisionEvidence.create({
      data: {
        inspectionId,
        ruleCode: ev.ruleCode,
        fieldType: ev.fieldType ?? null,
        negativeEvidenceState: neState,
        ruleStatus: rStatus,
        coverageCompleteness: Number(ev.coverageCompleteness ?? 0),
        validatedDetectability: Number(ev.validatedDetectability ?? 0),
        expectedMinCharMm: ev.expectedMinCharMm ?? null,
        belowThresholdRisk: Boolean(ev.belowThresholdRisk),
        correlationGroupId: ev.fieldType ? groupDbIdByKey.get(ev.fieldType) ?? null : null,
        measurementIntervalId: intervalDbIdByRule.get(ev.ruleCode) ?? null,
        decisionExplanation: String(ev.decisionExplanation || ''),
        requiresManualReview: Boolean(ev.requiresManualReview),
        provenanceChain: ev.provenanceChain || [],
      },
    });
  }

  return true;
}

// =============================================================================
//  BenchmarkExperiment & GroundTruthAnnotation Persistence (BENCHMARK_DIR)
//  Completely isolated from MAX_STORED_INSPECTIONS LRU eviction.
// =============================================================================

export async function saveBenchmarkExperimentRecord(exp) {
  if (!exp?.id) throw new Error('Benchmark experiment requires id');
  const { expDir } = ensureBenchmarkSubdirs();
  const safeId = path.basename(String(exp.id));
  fs.writeFileSync(path.join(expDir, `${safeId}.json`), JSON.stringify(exp, null, 2), 'utf-8');

  const prisma = getPrismaClient();
  if (prisma) {
    try {
      await prisma.benchmarkExperiment.upsert({
        where: { id: safeId },
        update: {
          ownerId: exp.ownerId ?? null,
          experimentName: exp.experimentName,
          datasetScope: exp.datasetScope,
          ablationConfig: exp.ablationConfig,
          sampleCount: Number(exp.sampleCount ?? 0),
          metrics: exp.metrics || {},
          perConditionMetrics: exp.perConditionMetrics ?? null,
          chartsData: exp.chartsData ?? null,
          durationMs: Number(exp.durationMs ?? 0),
          environmentMeta: exp.environmentMeta ?? null,
        },
        create: {
          id: safeId,
          ownerId: exp.ownerId ?? null,
          experimentName: exp.experimentName,
          datasetScope: exp.datasetScope,
          ablationConfig: exp.ablationConfig,
          sampleCount: Number(exp.sampleCount ?? 0),
          metrics: exp.metrics || {},
          perConditionMetrics: exp.perConditionMetrics ?? null,
          chartsData: exp.chartsData ?? null,
          durationMs: Number(exp.durationMs ?? 0),
          environmentMeta: exp.environmentMeta ?? null,
        },
      });
    } catch (err) {
      console.warn(`[DB] BenchmarkExperiment persist warning: ${err.message}`);
    }
  }
  return exp;
}

export function getBenchmarkExperimentRecord(expId) {
  if (!expId) return null;
  const { expDir } = ensureBenchmarkSubdirs();
  const safeId = path.basename(String(expId));
  const filePath = path.join(expDir, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export function listBenchmarkExperimentRecords(inspectorContext = null) {
  const { expDir } = ensureBenchmarkSubdirs();
  const files = fs.readdirSync(expDir).filter((f) => f.endsWith('.json'));
  const items = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(expDir, f), 'utf-8'));
      if (rec.ownerId && inspectorContext?.role !== 'ADMIN' && inspectorContext?.inspectorId !== rec.ownerId) {
        continue;
      }
      items.push(rec);
    } catch {
      /* ignore corrupt file */
    }
  }
  items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return items;
}

export async function saveGroundTruthAnnotationRecord(ann) {
  if (!ann?.id) throw new Error('GroundTruthAnnotation requires id');
  const { annDir } = ensureBenchmarkSubdirs();
  const safeId = path.basename(String(ann.id));
  fs.writeFileSync(path.join(annDir, `${safeId}.json`), JSON.stringify(ann, null, 2), 'utf-8');

  const prisma = getPrismaClient();
  if (prisma) {
    try {
      await prisma.groundTruthAnnotation.upsert({
        where: { id: safeId },
        update: {
          ownerId: ann.ownerId ?? null,
          imageHashSha256: ann.imageHashSha256,
          imageLabel: ann.imageLabel,
          datasetSource: ann.datasetSource,
          packageShape: normalizeShapeEnum(ann.packageShape),
          dimensions: ann.dimensions || {},
          panelType: normalizePanelEnum(ann.panelType),
          declarations: ann.declarations || {},
          missingFields: ann.missingFields || [],
          unreadableFields: ann.unreadableFields || [],
          measuredFontHeightsMm: ann.measuredFontHeightsMm ?? null,
          prominenceLabels: ann.prominenceLabels ?? null,
          annotatorId: ann.annotatorId ?? null,
          notes: ann.notes ?? null,
        },
        create: {
          id: safeId,
          ownerId: ann.ownerId ?? null,
          imageHashSha256: ann.imageHashSha256,
          imageLabel: ann.imageLabel,
          datasetSource: ann.datasetSource,
          packageShape: normalizeShapeEnum(ann.packageShape),
          dimensions: ann.dimensions || {},
          panelType: normalizePanelEnum(ann.panelType),
          declarations: ann.declarations || {},
          missingFields: ann.missingFields || [],
          unreadableFields: ann.unreadableFields || [],
          measuredFontHeightsMm: ann.measuredFontHeightsMm ?? null,
          prominenceLabels: ann.prominenceLabels ?? null,
          annotatorId: ann.annotatorId ?? null,
          notes: ann.notes ?? null,
        },
      });
    } catch (err) {
      console.warn(`[DB] GroundTruthAnnotation persist warning: ${err.message}`);
    }
  }
  return ann;
}

export function getGroundTruthAnnotationRecord(annId) {
  if (!annId) return null;
  const { annDir } = ensureBenchmarkSubdirs();
  const safeId = path.basename(String(annId));
  const filePath = path.join(annDir, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export function listGroundTruthAnnotationRecords(inspectorContext = null) {
  const { annDir } = ensureBenchmarkSubdirs();
  const files = fs.readdirSync(annDir).filter((f) => f.endsWith('.json'));
  const items = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(annDir, f), 'utf-8'));
      if (rec.ownerId && inspectorContext?.role !== 'ADMIN' && inspectorContext?.inspectorId !== rec.ownerId) {
        continue;
      }
      items.push(rec);
    } catch {
      /* ignore corrupt file */
    }
  }
  items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return items;
}

export async function deleteGroundTruthAnnotationRecord(annId) {
  if (!annId) return false;
  const { annDir } = ensureBenchmarkSubdirs();
  const safeId = path.basename(String(annId));
  const filePath = path.join(annDir, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);

  const prisma = getPrismaClient();
  if (prisma) {
    try {
      await prisma.groundTruthAnnotation.deleteMany({ where: { id: safeId } });
    } catch {
      /* ignore */
    }
  }
  return true;
}
