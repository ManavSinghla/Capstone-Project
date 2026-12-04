import React, { useState } from 'react';
import {
  Box,
  CheckCircle,
  AlertTriangle,
  AlertCircle,
  UploadCloud,
  Camera,
  ChevronDown,
  ChevronUp,
} from './Icons';
import { DECLARATION_LABELS } from '../services/clientComplianceEngine';

const PANEL_LABELS = {
  PDP: 'PDP (Front)',
  BACK: 'Back Panel',
  SIDE_LEFT: 'Left Side',
  SIDE_RIGHT: 'Right Side',
  TOP: 'Top',
  BOTTOM: 'Bottom',
};

function formatBbox(box) {
  if (!box) return '—';
  return `[${Math.round(box.x_min ?? 0)}, ${Math.round(box.y_min ?? 0)}, ${Math.round(box.x_max ?? 0)}, ${Math.round(box.y_max ?? 0)}]`;
}

export default function MultiPanelCoverageCard({
  multiPanelSummary,
  uploadedImages = [],
  evidenceCorrelationGroups = [],
  activePanelIndex = 0,
  onSelectPanelIndex,
  onRequestCapturePanel,
  onOpenCameraForPanel,
  isProcessing = false,
}) {
  const [showProvenance, setShowProvenance] = useState(false);

  if (!multiPanelSummary) return null;

  const {
    panelCount = uploadedImages.length || 1,
    allPanelsCovered = false,
    coveredPanels = [],
    missingRequiredPanels = [],
    coverageRatio = 0,
    surfaces = [],
    registration = {},
    captureGuidance = null,
    conflicts = [],
    overallMeanDetectability = null,
  } = multiPanelSummary;

  const coveragePct = Math.round((Number(coverageRatio) || 0) * 100);
  const effectiveViews = registration?.effective_distinct_views ?? panelCount;
  const duplicateIds = new Set(registration?.duplicate_view_ids || []);
  const groups = Array.isArray(evidenceCorrelationGroups) ? evidenceCorrelationGroups : [];
  const totalDuplicates = groups.reduce((acc, g) => acc + Number(g.duplicateCount ?? 0), 0);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-col gap-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Box className="w-4 h-4 text-indigo-600 shrink-0" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Multi-Surface Evidence Coverage &amp; Fusion
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              allPanelsCovered
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            {allPanelsCovered ? `Required Panels Verified (${coveragePct}%)` : `${coveragePct}% Required Surfaces`}
          </span>
          {overallMeanDetectability != null && (
            <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">
              Mean Det: {Math.round(Number(overallMeanDetectability) * 100)}%
            </span>
          )}
          <span className="text-[11px] font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full">
            {effectiveViews}/{panelCount} independent view{panelCount === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      {/* Surface Status Grid */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
        {(surfaces.length > 0
          ? surfaces
          : ['PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM'].map((pt) => ({
              panel_type: pt,
              status: coveredPanels.includes(pt)
                ? 'CAPTURED'
                : missingRequiredPanels.includes(pt)
                ? 'REQUIRED_UNCAPTURED'
                : 'OPTIONAL_UNCAPTURED',
            }))
        ).map((surf) => {
          const isCaptured = surf.status === 'CAPTURED';
          const isRequiredMissing = surf.status === 'REQUIRED_UNCAPTURED';
          const shortLabel = surf.panel_type.replace('SIDE_', 'S.');
          return (
            <button
              key={surf.panel_type}
              type="button"
              disabled={isProcessing}
              onClick={() => onRequestCapturePanel?.(surf.panel_type)}
              title={`Click to upload ${PANEL_LABELS[surf.panel_type] || surf.panel_type}`}
              className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                isCaptured
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                  : isRequiredMissing
                  ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                  : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
              }`}
            >
              {isCaptured && <CheckCircle className="w-3 h-3 text-emerald-600 shrink-0" />}
              {isRequiredMissing && <AlertCircle className="w-3 h-3 text-amber-600 shrink-0" />}
              <span className="truncate">{shortLabel}</span>
            </button>
          );
        })}
      </div>

      {/* Captured Image Tabs to inspect boxes on each panel */}
      {uploadedImages.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100">
          <span className="text-[11px] font-semibold text-slate-500 mr-1">Inspect View:</span>
          {uploadedImages.map((img, idx) => {
            const isActive = idx === activePanelIndex;
            const isDup = duplicateIds.has(img.id);
            return (
              <button
                key={img.id || idx}
                type="button"
                onClick={() => onSelectPanelIndex?.(idx)}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {img.panelType || 'PDP'} #{idx + 1}
                {img.panelAutoDetected ? ' · Auto' : ''}
                {isDup ? ' (Dup)' : ''}
              </button>
            );
          })}
        </div>
      )}

      {/* Evidence Correlation Groups & Provenance Drawer */}
      {groups.length > 0 && (
        <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-slate-700">
              <strong className="text-slate-900">Correlation-Aware Evidence Fusion:</strong>{' '}
              {groups.length} group(s) · {totalDuplicates} duplicate obs down-weighted
            </div>
            <button
              type="button"
              aria-expanded={showProvenance}
              onClick={() => setShowProvenance((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900 cursor-pointer"
            >
              {showProvenance ? 'Hide Provenance' : 'Inspect Provenance'}
              {showProvenance ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {showProvenance && (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pt-1 border-t border-slate-200">
              {groups.map((grp) => (
                <div key={grp.id} className="bg-white rounded border border-slate-200 p-2 text-[10px] space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-bold text-slate-800">
                      {DECLARATION_LABELS[grp.fieldType] || grp.fieldType}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono">
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
                        N_eff: {Number(grp.effectiveIndependentCount ?? 1).toFixed(2)}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                        Dups: {grp.duplicateCount ?? 0}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                        Uncalib Conf: {Math.round(Number(grp.fusedConfidence ?? 0) * 100)}%
                      </span>
                    </div>
                  </div>
                  {Array.isArray(grp.provenanceSummary) &&
                    grp.provenanceSummary.map((prov, pIdx) => (
                      <div key={`${prov.imageId}-${pIdx}`} className="text-slate-600 font-mono pl-2 border-l-2 border-slate-200">
                        [{prov.panelType}] img:{String(prov.imageId).slice(0, 8)} · raw:{formatBbox(prov.rawBboxPx)}
                        {prov.rectifiedBboxPx ? ` · rect:${formatBbox(prov.rectifiedBboxPx)}` : ''} ·{' '}
                        {prov.processingHistory?.calibrationMethod || 'UNCALIBRATED'}
                      </div>
                    ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Cross-Panel Conflicts */}
      {conflicts.length > 0 && (
        <div role="alert" className="rounded-lg bg-rose-50 border border-rose-200 p-2.5 flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>Cross-Panel Declaration Conflict Detected ({conflicts.length})</span>
          </div>
          {conflicts.map((c, idx) => (
            <p key={idx} className="text-[11px] text-rose-700 leading-snug pl-5">
              <strong className="uppercase">{c.field.replace(/_/g, ' ')}:</strong> {c.summary} — routed to{' '}
              <span className="font-semibold">NEEDS_REVIEW</span> until verified.
            </p>
          ))}
        </div>
      )}

      {/* Adaptive Capture Guidance */}
      {captureGuidance && captureGuidance.actions?.length > 0 && (
        <div className="rounded-lg bg-indigo-50/70 border border-indigo-200 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="text-[11px] text-indigo-950 leading-snug">
            <span className="font-bold text-indigo-800 block mb-0.5">
              Adaptive Guidance — Next Capture: {PANEL_LABELS[captureGuidance.recommended_next_panel] || captureGuidance.recommended_next_panel}
            </span>
            {captureGuidance.summary}
          </div>
          {captureGuidance.recommended_next_panel && (onRequestCapturePanel || onOpenCameraForPanel) && (
            <div className="shrink-0 flex items-center gap-1.5">
              {onOpenCameraForPanel && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => onOpenCameraForPanel(captureGuidance.recommended_next_panel)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-emerald-400" />
                  Cam
                </button>
              )}
              {onRequestCapturePanel && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => onRequestCapturePanel(captureGuidance.recommended_next_panel, true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  Add {captureGuidance.recommended_next_panel}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
