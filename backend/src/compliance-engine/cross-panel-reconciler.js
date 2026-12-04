/**
 * cross-panel-reconciler.js — Feature 6: Correlation-Aware Multi-View Evidence Fusion
 *
 * Pure JS module (zero DB, Express, or network imports).
 * Aggregates OCR extractions across all uploaded package views, clusters correlated
 * or duplicate observations into EvidenceCorrelationGroups (bounding effective sample count
 * N_eff(g) <= 1.35), retains all conflicting values with full provenance, and marks raw
 * OCR/classifier scores as uncalibrated confidences.
 */

import { normalizeDeclarations } from './normalizer.js';

const MAX_GROUP_EFFECTIVE_COUNT = 1.35;

function computeQualityWeight(quality = {}) {
  const blur = Number(quality?.blurScore ?? quality?.blur_score ?? 120);
  const glare = Number(quality?.glarePercentage ?? quality?.glare_percentage ?? 0);
  const isBlurry = Boolean(quality?.isBlurry ?? quality?.is_blurry);
  const blurScore = Math.max(0.3, Math.min(1.0, blur / 120)) * (isBlurry ? 0.65 : 1.0);
  const glareScore = Math.max(0.35, 1.0 - glare / 85);
  return Number((blurScore * glareScore).toFixed(4));
}

function toBaseMagnitude(norm = {}) {
  const mag = Number(norm.magnitude || 0);
  const u = String(norm.unit || '').toLowerCase();
  if (u === 'kg' || u === 'l') return { val: mag * 1000, dim: u === 'kg' ? 'mass' : 'vol' };
  if (u === 'g' || u === 'ml') return { val: mag, dim: u === 'g' ? 'mass' : 'vol' };
  if (u === 'm') return { val: mag * 100, dim: 'len' };
  if (u === 'cm') return { val: mag, dim: 'len' };
  return { val: mag, dim: u };
}

function tokenizeBlocks(blocks = []) {
  const tokens = new Set();
  for (const b of blocks) {
    const words = String(b?.text || '')
      .toLowerCase()
      .replace(/[^a-z0-9.\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    for (const w of words) tokens.add(w);
  }
  return tokens;
}

function tokenJaccard(setA, setB) {
  if (!setA.size && !setB.size) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function buildViewCorrelationClusters(panelPayloads = [], registrationSummary = null, useCorrelationFusion = true) {
  const viewIds = panelPayloads.map((p, idx) => p.imageId || p.image_id || `img-${idx}`);
  const panelByView = {};
  const tokensByView = {};

  panelPayloads.forEach((p, idx) => {
    const vid = viewIds[idx];
    panelByView[vid] = String(p.panelType || p.panel_type || 'PDP').toUpperCase();
    tokensByView[vid] = tokenizeBlocks(p.textBlocks || p.text_blocks || []);
  });

  if (!useCorrelationFusion) {
    const viewToGroup = {};
    const groupMeta = {};
    viewIds.forEach((vid, i) => {
      const gid = `cg-solo-${i + 1}`;
      viewToGroup[vid] = gid;
      groupMeta[gid] = { groupId: gid, memberImageIds: [vid], meanSimilarity: 0 };
    });
    return { viewToGroup, groupMeta };
  }

  // Union-Find over viewIds
  const parent = Object.fromEntries(viewIds.map((v) => [v, v]));
  const pairSims = [];

  function find(x) {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  }
  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  }

  // 1. Explicit correlation groups from registrationSummary if provided
  const explicitGroups = registrationSummary?.correlation_groups || registrationSummary?.correlationGroups;
  if (Array.isArray(explicitGroups)) {
    for (const g of explicitGroups) {
      const members = (g.member_image_ids || g.memberImageIds || []).filter((id) => parent[id] !== undefined);
      for (let i = 1; i < members.length; i += 1) {
        union(members[0], members[i]);
        pairSims.push({ a: members[0], b: members[i], sim: Number(g.viewpoint_similarity ?? 0.9) });
      }
    }
  }

  // 2. Geometric registration transforms (ORB+RANSAC / dHash / overlap + viewpoint similarity)
  const transforms =
    registrationSummary?.registration_transforms ||
    registrationSummary?.registrationTransforms ||
    registrationSummary?.pairwise_registrations ||
    [];
  let hasGeometricEdges = false;

  for (const t of transforms) {
    const src = t.source_image_id || t.sourceImageId || t.view_a || t.image_a;
    const dst = t.target_image_id || t.targetImageId || t.view_b || t.image_b;
    if (!src || !dst || parent[src] === undefined || parent[dst] === undefined) continue;
    hasGeometricEdges = true;
    const rel = String(t.relationship || '').toUpperCase();
    const overlap = Number(t.overlap_ratio ?? t.overlapRatio ?? 0);
    const vpSim = Number(t.viewpoint_similarity ?? t.viewpointSimilarity ?? 0);
    if (rel === 'SAME_SURFACE_DUPLICATE' || (overlap >= 0.55 && vpSim >= 0.7)) {
      union(src, dst);
      pairSims.push({ a: src, b: dst, sim: Math.max(vpSim, overlap) });
    }
  }

  // 3. Duplicate view IDs reported by registrationSummary
  const dupIds = registrationSummary?.duplicate_view_ids || [];
  for (const dupId of dupIds) {
    if (parent[dupId] === undefined) continue;
    const dupPanel = panelByView[dupId];
    const anchor = viewIds.find((vid) => vid !== dupId && !dupIds.includes(vid) && panelByView[vid] === dupPanel)
      || viewIds.find((vid) => vid !== dupId && !dupIds.includes(vid));
    if (anchor) {
      union(anchor, dupId);
      pairSims.push({ a: anchor, b: dupId, sim: 0.92 });
    }
  }

  // 4. Pure-JS fallback when no geometric registration transforms exist (§3.2.C)
  if (!hasGeometricEdges && !explicitGroups && dupIds.length === 0 && viewIds.length > 1) {
    for (let i = 0; i < viewIds.length; i += 1) {
      for (let j = i + 1; j < viewIds.length; j += 1) {
        const va = viewIds[i];
        const vb = viewIds[j];
        if (panelByView[va] === panelByView[vb]) {
          const jacc = tokenJaccard(tokensByView[va], tokensByView[vb]);
          if (jacc >= 0.75) {
            union(va, vb);
            pairSims.push({ a: va, b: vb, sim: jacc });
          }
        }
      }
    }
  }

  const rootToMembers = new Map();
  for (const vid of viewIds) {
    const r = find(vid);
    if (!rootToMembers.has(r)) rootToMembers.set(r, []);
    rootToMembers.get(r).push(vid);
  }

  const viewToGroup = {};
  const groupMeta = {};
  let gIdx = 1;
  for (const members of rootToMembers.values()) {
    const gid = `cg-${gIdx}`;
    gIdx += 1;
    const sims = pairSims.filter((p) => members.includes(p.a) && members.includes(p.b)).map((p) => p.sim);
    const meanSimilarity =
      sims.length > 0
        ? sims.reduce((a, b) => a + b, 0) / sims.length
        : members.length > 1
        ? 0.85
        : 0;
    for (const m of members) {
      viewToGroup[m] = gid;
    }
    groupMeta[gid] = {
      groupId: gid,
      memberImageIds: members,
      meanSimilarity: Number(meanSimilarity.toFixed(4)),
    };
  }

  return { viewToGroup, groupMeta };
}

function detectFieldConflict(fieldName, obsList) {
  if (!obsList || obsList.length < 2) return null;

  if (fieldName === 'mrp') {
    const distinct = [];
    for (const o of obsList) {
      const amt = Number(o.normalizedValue?.amount);
      if (Number.isFinite(amt) && !distinct.some((d) => Math.abs(d.amt - amt) <= 0.5)) {
        distinct.push({ amt, panel: o.panelType, imageId: o.imageId, raw: `₹${amt}` });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.raw),
        imageIds: distinct.map((d) => d.imageId),
        summary: distinct.map((d) => `${d.panel}: ${d.raw}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'net_quantity') {
    const distinct = [];
    for (const o of obsList) {
      const base = toBaseMagnitude(o.normalizedValue);
      if (
        base.val > 0 &&
        !distinct.some(
          (d) =>
            d.dim === base.dim &&
            Math.abs(d.val - base.val) / Math.max(d.val, base.val) <= 0.02
        )
      ) {
        distinct.push({
          ...base,
          panel: o.panelType,
          imageId: o.imageId,
          raw: `${o.normalizedValue?.magnitude} ${o.normalizedValue?.unit}`,
        });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.raw),
        imageIds: distinct.map((d) => d.imageId),
        summary: distinct.map((d) => `${d.panel}: ${d.raw}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'mfg_date' || fieldName === 'expiry_date') {
    const distinct = [];
    for (const o of obsList) {
      const fmt = o.normalizedValue?.formatted;
      if (fmt && !distinct.some((d) => d.fmt.toLowerCase() === fmt.toLowerCase())) {
        distinct.push({ fmt, panel: o.panelType, imageId: o.imageId });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.fmt),
        imageIds: distinct.map((d) => d.imageId),
        summary: distinct.map((d) => `${d.panel}: ${d.fmt}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'country_of_origin') {
    const distinct = [];
    for (const o of obsList) {
      const c = String(o.normalizedValue?.country || '').trim().toLowerCase();
      if (c && !distinct.some((d) => d.c === c)) {
        distinct.push({
          c,
          label: o.normalizedValue.country,
          panel: o.panelType,
          imageId: o.imageId,
        });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.label),
        imageIds: distinct.map((d) => d.imageId),
        summary: distinct.map((d) => `${d.panel}: ${d.label}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'manufacturer') {
    const distinct = [];
    for (const o of obsList) {
      const pin = String(o.normalizedValue?.pincode || '').trim();
      const name = String(o.normalizedValue?.name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      const sig = pin || name;
      if (!sig) continue;
      const matchesExisting = distinct.some((d) => {
        if (pin && d.pin) return pin === d.pin;
        return name && d.name && (name.includes(d.name) || d.name.includes(name));
      });
      if (!matchesExisting) {
        distinct.push({
          pin,
          name,
          label: o.normalizedValue?.name ? `${o.normalizedValue.name}${pin ? ` (${pin})` : ''}` : pin,
          panel: o.panelType,
          imageId: o.imageId,
        });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.label),
        imageIds: distinct.map((d) => d.imageId),
        summary: distinct.map((d) => `${d.panel}: ${d.label}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'customer_care') {
    const distinct = [];
    for (const o of obsList) {
      const phone = String(o.normalizedValue?.phone || '').replace(/\D/g, '');
      const email = String(o.normalizedValue?.email || '').trim().toLowerCase();
      if (!phone && !email) continue;
      const matchesExisting = distinct.some((d) => {
        const phoneMatch = phone && d.phone && phone.slice(-7) === d.phone.slice(-7);
        const emailMatch = email && d.email && email === d.email;
        if (phone && d.phone && !phoneMatch) return false;
        if (email && d.email && !emailMatch) return false;
        return phoneMatch || emailMatch;
      });
      if (!matchesExisting) {
        const label = [o.normalizedValue?.phone, o.normalizedValue?.email].filter(Boolean).join(' / ');
        distinct.push({ phone, email, label, panel: o.panelType, imageId: o.imageId });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.label),
        imageIds: distinct.map((d) => d.imageId),
        summary: distinct.map((d) => `${d.panel}: ${d.label}`).join(' vs '),
      };
    }
  }

  return null;
}

function normalizedSignatureFor(fieldName, decl) {
  const nv = decl?.normalizedValue || {};
  if (fieldName === 'mrp') return `mrp:${nv.amount ?? 'na'}:${Boolean(nv.inclTaxes)}`;
  if (fieldName === 'net_quantity') return `qty:${nv.magnitude ?? 'na'}:${nv.unit ?? 'na'}`;
  if (fieldName === 'mfg_date' || fieldName === 'expiry_date') return `${fieldName}:${nv.formatted ?? 'na'}`;
  if (fieldName === 'country_of_origin') return `origin:${String(nv.country || '').toLowerCase()}`;
  if (fieldName === 'manufacturer') return `mfg:${nv.pincode || String(nv.name || '').toLowerCase()}`;
  if (fieldName === 'customer_care') return `care:${nv.phone || ''}|${nv.email || ''}`;
  return `${fieldName}:${String(decl?.rawText || '').slice(0, 32).toLowerCase()}`;
}

/**
 * Reconcile declarations extracted across all uploaded package views.
 *
 * @param {Array<Object>} panelPayloads - [{ imageId, panelType, quality, surfaceMap, textBlocks }]
 * @param {Object|null} registrationSummary - Output from ocr-service /reconcile-views
 * @param {Object} [options] - Optional { ablationFlags }
 */
export function reconcileMultiPanelObservations(
  panelPayloads = [],
  registrationSummary = null,
  options = {}
) {
  const useCorrelationFusion = options?.ablationFlags?.useCorrelationFusion !== false;
  const duplicateIds = new Set(registrationSummary?.duplicate_view_ids || []);
  const regConfMap = registrationSummary?.view_registration_confidence || {};

  const { viewToGroup, groupMeta } = buildViewCorrelationClusters(
    panelPayloads,
    registrationSummary,
    useCorrelationFusion
  );

  const observationsByField = {};
  const mergedTextBlocks = [];

  panelPayloads.forEach((panel, idx) => {
    const imageId = panel.imageId || panel.image_id || `img-${idx}`;
    const panelType = String(panel.panelType || panel.panel_type || 'PDP').toUpperCase();
    const isDuplicateView = duplicateIds.has(imageId);
    const regConf = Number(regConfMap[imageId] ?? 0.85);
    const qualityWeight = computeQualityWeight(panel.quality);
    const correlationGroupId = viewToGroup[imageId] || `cg-solo-${idx + 1}`;
    const localCal =
      panel.localCalibration || panel.local_calibration || panel.parsed?.localCalibration || null;
    const isRectified = Boolean(
      localCal?.is_valid && localCal?.method && localCal.method !== 'UNCALIBRATED'
    );

    const blocks = (panel.textBlocks || panel.text_blocks || []).map((b) => ({
      ...b,
      panel_type: b.panel_type || panelType,
      image_id: imageId,
      correlation_group_id: correlationGroupId,
    }));
    mergedTextBlocks.push(...blocks);

    const panelDecls = normalizeDeclarations(blocks);
    for (const [fieldName, decl] of Object.entries(panelDecls)) {
      const ocrConf = Number(decl.confidence ?? 0);
      const score = Number(
        (ocrConf * regConf * qualityWeight * (isDuplicateView ? 0.85 : 1.0)).toFixed(4)
      );

      observationsByField[fieldName] = observationsByField[fieldName] || [];
      observationsByField[fieldName].push({
        ...decl,
        observationId: `obs-${fieldName}-${imageId}-${observationsByField[fieldName].length + 1}`,
        imageId,
        panelType,
        correlationGroupId,
        registrationConfidence: regConf,
        qualityWeight,
        compositeScore: score,
        isDuplicateView,
        isUncalibratedConfidence: true,
        rawBboxPx: decl.boundingBox || null,
        rectifiedBboxPx: isRectified ? decl.boundingBox || null : null,
        processingHistory: {
          ocrEngine: panel.ocrEngine || panel.parsed?.ocrEngine || 'paddleocr',
          extractionSource: decl.extractionSource || 'REGEX',
          calibrationMethod: localCal?.method || (panel.fontCalibration?.calibration_method ?? 'UNCALIBRATED'),
          isRectified,
        },
      });
    }
  });

  const reconciledDeclarations = {};
  const conflicts = [];
  const declarationProvenance = {};
  const evidenceCorrelationGroups = [];

  for (const [fieldName, obsList] of Object.entries(observationsByField)) {
    const sorted = [...obsList].sort((a, b) => b.compositeScore - a.compositeScore);
    const best = sorted[0];
    const conflict = detectFieldConflict(fieldName, sorted);
    if (conflict) conflicts.push(conflict);

    // Group observations of this field by view correlationGroupId
    const byGroup = new Map();
    for (const o of sorted) {
      const gid = useCorrelationFusion ? o.correlationGroupId : `solo-${o.observationId}`;
      if (!byGroup.has(gid)) byGroup.set(gid, []);
      byGroup.get(gid).push(o);
    }

    let effectiveIndependentCount = 0;
    let prodComplement = 1.0;

    for (const [gid, gObs] of byGroup.entries()) {
      const meta = groupMeta[gid];
      const sim = meta?.meanSimilarity ?? 0.85;
      const nEffGroup =
        gObs.length <= 1
          ? 1.0
          : Math.min(MAX_GROUP_EFFECTIVE_COUNT, 1.0 + 0.35 * (1.0 - Math.max(0, Math.min(1, sim))));
      effectiveIndependentCount += nEffGroup;

      // Within a correlated group, take the max raw score rather than summing duplicates
      const maxGroupConf = Math.max(...gObs.map((o) => Number(o.confidence ?? 0)));
      const clampedConf = Math.max(0, Math.min(0.99, maxGroupConf));
      prodComplement *= 1 - clampedConf;

      evidenceCorrelationGroups.push({
        id: `${gid}-${fieldName}`,
        fieldType: fieldName,
        normalizedSignature: normalizedSignatureFor(fieldName, gObs[0]),
        memberObservationIds: gObs.map((o) => o.observationId),
        memberImageIds: [...new Set(gObs.map((o) => o.imageId))],
        effectiveIndependentCount: Number(nEffGroup.toFixed(4)),
        duplicateCount: Math.max(0, gObs.length - 1),
        fusedConfidence: Number(clampedConf.toFixed(4)),
        isUncalibratedConfidence: true,
        hasValueConflict: Boolean(conflict),
        conflictValues: conflict ? conflict.values : null,
        provenanceSummary: gObs.map((o) => ({
          imageId: o.imageId,
          panelType: o.panelType,
          rawText: o.rawText,
          rawBboxPx: o.rawBboxPx,
          rectifiedBboxPx: o.rectifiedBboxPx,
          processingHistory: o.processingHistory,
        })),
      });
    }

    const fusedConfidence = Number(Math.min(0.99, 1 - prodComplement).toFixed(4));
    const corroboratedPanels = [...new Set(sorted.map((o) => o.panelType))];

    reconciledDeclarations[fieldName] = {
      ...best,
      sourcePanel: best.panelType,
      agreementCount: sorted.length,
      effectiveIndependentCount: Number(effectiveIndependentCount.toFixed(4)),
      fusedConfidence,
      isUncalibratedConfidence: true,
      corroboratedPanels,
      hasConflict: Boolean(conflict),
      conflictSummary: conflict?.summary || null,
      conflictValues: conflict?.values || null,
      observations: sorted.map((o) => ({
        observationId: o.observationId,
        imageId: o.imageId,
        panelType: o.panelType,
        correlationGroupId: o.correlationGroupId,
        rawText: o.rawText,
        confidence: o.confidence,
        registrationConfidence: o.registrationConfidence,
        compositeScore: o.compositeScore,
        isDuplicateView: o.isDuplicateView,
        isUncalibratedConfidence: true,
        rawBboxPx: o.rawBboxPx,
        rectifiedBboxPx: o.rectifiedBboxPx,
        processingHistory: o.processingHistory,
      })),
    };

    declarationProvenance[fieldName] = {
      primaryPanel: best.panelType,
      corroboratedPanels,
      observationCount: sorted.length,
      effectiveIndependentCount: Number(effectiveIndependentCount.toFixed(4)),
      correlationGroupCount: byGroup.size,
      hasConflict: Boolean(conflict),
    };
  }

  return {
    reconciledDeclarations,
    mergedTextBlocks,
    conflicts,
    declarationProvenance,
    evidenceCorrelationGroups,
    viewCorrelationGroups: viewToGroup,
  };
}
