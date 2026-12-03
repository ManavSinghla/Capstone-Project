/**
 * cross-panel-reconciler.js — Cross-Panel Evidence Reconciliation Engine
 *
 * Pure JS module (zero DB, Express, or network imports).
 * Aggregates OCR extractions across all uploaded package panels (PDP, BACK, SIDE_LEFT,
 * SIDE_RIGHT, TOP, BOTTOM), weights observations by OCR confidence, geometric registration,
 * and image quality, records provenance across views, and flags cross-panel conflicts.
 */

import { normalizeDeclarations } from './normalizer.js';

function computeQualityWeight(quality = {}) {
  const blur = Number(quality?.blurScore ?? 120);
  const glare = Number(quality?.glarePercentage ?? 0);
  const isBlurry = Boolean(quality?.isBlurry);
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

function detectFieldConflict(fieldName, obsList) {
  if (!obsList || obsList.length < 2) return null;

  if (fieldName === 'mrp') {
    const distinct = [];
    for (const o of obsList) {
      const amt = Number(o.normalizedValue?.amount);
      if (Number.isFinite(amt) && !distinct.some((d) => Math.abs(d.amt - amt) <= 0.5)) {
        distinct.push({ amt, panel: o.panelType, raw: `₹${amt}` });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.raw),
        summary: distinct.map((d) => `${d.panel}: ${d.raw}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'net_quantity') {
    const distinct = [];
    for (const o of obsList) {
      const base = toBaseMagnitude(o.normalizedValue);
      if (base.val > 0 && !distinct.some((d) => d.dim === base.dim && Math.abs(d.val - base.val) / Math.max(d.val, base.val) <= 0.02)) {
        distinct.push({
          ...base,
          panel: o.panelType,
          raw: `${o.normalizedValue?.magnitude} ${o.normalizedValue?.unit}`,
        });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.raw),
        summary: distinct.map((d) => `${d.panel}: ${d.raw}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'mfg_date') {
    const distinct = [];
    for (const o of obsList) {
      const fmt = o.normalizedValue?.formatted;
      if (fmt && !distinct.some((d) => d.fmt === fmt)) {
        distinct.push({ fmt, panel: o.panelType });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.fmt),
        summary: distinct.map((d) => `${d.panel}: ${d.fmt}`).join(' vs '),
      };
    }
  }

  if (fieldName === 'country_of_origin') {
    const distinct = [];
    for (const o of obsList) {
      const c = String(o.normalizedValue?.country || '').trim().toLowerCase();
      if (c && !distinct.some((d) => d.c === c)) {
        distinct.push({ c, label: o.normalizedValue.country, panel: o.panelType });
      }
    }
    if (distinct.length > 1) {
      return {
        field: fieldName,
        panels: distinct.map((d) => d.panel),
        values: distinct.map((d) => d.label),
        summary: distinct.map((d) => `${d.panel}: ${d.label}`).join(' vs '),
      };
    }
  }

  return null;
}

/**
 * Reconcile declarations extracted across all uploaded package views.
 *
 * @param {Array<Object>} panelPayloads - [{ imageId, panelType, quality, surfaceMap, textBlocks }]
 * @param {Object|null} registrationSummary - Output from ocr-service /reconcile-views
 */
export function reconcileMultiPanelObservations(panelPayloads = [], registrationSummary = null) {
  const duplicateIds = new Set(registrationSummary?.duplicate_view_ids || []);
  const regConfMap = registrationSummary?.view_registration_confidence || {};

  const observationsByField = {};
  const mergedTextBlocks = [];

  for (const panel of panelPayloads) {
    const imageId = panel.imageId || panel.image_id || 'img-0';
    const panelType = String(panel.panelType || panel.panel_type || 'PDP').toUpperCase();
    const isDuplicateView = duplicateIds.has(imageId);
    const regConf = Number(regConfMap[imageId] ?? 0.85);
    const qualityWeight = computeQualityWeight(panel.quality);

    const blocks = (panel.textBlocks || panel.text_blocks || []).map((b) => ({
      ...b,
      panel_type: b.panel_type || panelType,
      image_id: imageId,
    }));
    mergedTextBlocks.push(...blocks);

    const panelDecls = normalizeDeclarations(blocks);
    for (const [fieldName, decl] of Object.entries(panelDecls)) {
      const ocrConf = Number(decl.confidence ?? 0);
      const score = Number((ocrConf * regConf * qualityWeight * (isDuplicateView ? 0.85 : 1.0)).toFixed(4));

      observationsByField[fieldName] = observationsByField[fieldName] || [];
      observationsByField[fieldName].push({
        ...decl,
        imageId,
        panelType,
        registrationConfidence: regConf,
        qualityWeight,
        compositeScore: score,
        isDuplicateView,
      });
    }
  }

  const reconciledDeclarations = {};
  const conflicts = [];
  const declarationProvenance = {};

  for (const [fieldName, obsList] of Object.entries(observationsByField)) {
    const sorted = [...obsList].sort((a, b) => b.compositeScore - a.compositeScore);
    const best = sorted[0];
    const conflict = detectFieldConflict(fieldName, sorted);
    if (conflict) conflicts.push(conflict);

    const corroboratedPanels = [...new Set(sorted.map((o) => o.panelType))];
    reconciledDeclarations[fieldName] = {
      ...best,
      sourcePanel: best.panelType,
      agreementCount: sorted.length,
      corroboratedPanels,
      hasConflict: Boolean(conflict),
      conflictSummary: conflict?.summary || null,
      observations: sorted.map((o) => ({
        imageId: o.imageId,
        panelType: o.panelType,
        rawText: o.rawText,
        confidence: o.confidence,
        registrationConfidence: o.registrationConfidence,
        compositeScore: o.compositeScore,
      })),
    };

    declarationProvenance[fieldName] = {
      primaryPanel: best.panelType,
      corroboratedPanels,
      observationCount: sorted.length,
      hasConflict: Boolean(conflict),
    };
  }

  return {
    reconciledDeclarations,
    mergedTextBlocks,
    conflicts,
    declarationProvenance,
  };
}
