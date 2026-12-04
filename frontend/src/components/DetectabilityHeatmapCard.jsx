import React, { useState } from 'react';
import { Eye, AlertTriangle } from './Icons';
import {
  STATUTORY_DECLARATION_FIELDS,
  DECLARATION_LABELS,
  NEGATIVE_EVIDENCE_META,
  mapDetectabilityBucket,
  getDetectabilityBucketUi,
} from '../services/clientComplianceEngine';

export default function DetectabilityHeatmapCard({
  detectabilitySummary = null,
  negativeEvidence = null,
}) {
  const [selectedField, setSelectedField] = useState('mrp');
  const [selectedPanel, setSelectedPanel] = useState(null);
  const [focusedCell, setFocusedCell] = useState(null);

  if (!detectabilitySummary || !detectabilitySummary.byDeclaration) {
    return null;
  }

  const fieldData =
    detectabilitySummary.byDeclaration[selectedField] ||
    detectabilitySummary.byDeclaration.mrp ||
    Object.values(detectabilitySummary.byDeclaration)[0];

  if (!fieldData) return null;

  const neEntry = negativeEvidence?.[selectedField] || negativeEvidence?.[fieldData.fieldType] || null;
  const neMeta = neEntry ? NEGATIVE_EVIDENCE_META[neEntry.state] || NEGATIVE_EVIDENCE_META.NOT_CAPTURED : null;

  const panelKeys = Object.keys(fieldData.panels || {});
  const activePanel =
    selectedPanel && fieldData.panels?.[selectedPanel]
      ? selectedPanel
      : fieldData.applicablePanels?.find((p) => fieldData.panels?.[p]) || panelKeys[0] || 'PDP';
  const activePanelMap = fieldData.panels?.[activePanel] || null;

  const covPct = Math.round(Number(fieldData.coverageScore ?? 0) * 100);
  const detPct = Math.round(Number(fieldData.overallDetectability ?? 0) * 100);
  const panelCovPct = activePanelMap ? Math.round(Number(activePanelMap.coverageScore ?? 0) * 100) : covPct;
  const panelDetPct = activePanelMap ? Math.round(Number(activePanelMap.overallDetectability ?? 0) * 100) : detPct;

  const cells = activePanelMap?.regionCells || [];
  const activeCell = focusedCell || cells[0] || null;

  const handleCellKeyDown = (e, idx) => {
    const row = Math.floor(idx / 4);
    const col = idx % 4;
    let nextIdx = null;
    if (e.key === 'ArrowRight') nextIdx = row * 4 + Math.min(3, col + 1);
    else if (e.key === 'ArrowLeft') nextIdx = row * 4 + Math.max(0, col - 1);
    else if (e.key === 'ArrowDown') nextIdx = Math.min(3, row + 1) * 4 + col;
    else if (e.key === 'ArrowUp') nextIdx = Math.max(0, row - 1) * 4 + col;

    if (nextIdx !== null && cells[nextIdx]) {
      e.preventDefault();
      setFocusedCell(cells[nextIdx]);
      const parent = e.currentTarget.parentElement;
      const targetBtn = parent?.children?.[nextIdx];
      targetBtn?.focus();
    }
  };

  return (
    <section
      aria-label="Declaration-Specific Detectability Heatmap"
      className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3"
    >
      {/* Header & Declaration Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-blue-50 text-blue-700 rounded-lg border border-blue-100">
            <Eye className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
              Declaration-Specific Detectability Heatmap (4×4)
            </h3>
            <p className="text-[11px] text-slate-500">
              Separates spatial coverage from glyph-level optical detectability &amp; negative evidence
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <label htmlFor="heatmap-declaration-select" className="text-[11px] font-semibold text-slate-600">
            Declaration:
          </label>
          <select
            id="heatmap-declaration-select"
            value={selectedField}
            onChange={(e) => {
              setSelectedField(e.target.value);
              setFocusedCell(null);
            }}
            className="text-xs font-semibold bg-white border border-slate-300 rounded-md px-2 py-1 text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {STATUTORY_DECLARATION_FIELDS.map((f) => (
              <option key={f} value={f}>
                {DECLARATION_LABELS[f] || f}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Separated Coverage vs Detectability + 7-State Negative Evidence Badge */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200/80">
          <span className="text-[10px] font-semibold text-slate-500 block">Surface Coverage</span>
          <span className="text-sm font-extrabold text-slate-900">{panelCovPct}%</span>
          <span className="text-[10px] text-slate-500 block">
            Overall applicable: {covPct}%
          </span>
        </div>

        <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200/80">
          <span className="text-[10px] font-semibold text-slate-500 block">Optical Detectability</span>
          <span className="text-sm font-extrabold text-blue-700">{panelDetPct}%</span>
          <span className="text-[10px] text-slate-500 block">
            Target min: {fieldData.expectedMinCharMm ?? '—'} mm
          </span>
        </div>

        <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200/80 flex flex-col justify-between">
          <span className="text-[10px] font-semibold text-slate-500 block">Negative Evidence State</span>
          {neEntry ? (
            <span
              className={`mt-1 inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border w-fit ${neMeta?.badgeClass}`}
              title={neMeta?.description}
            >
              {neEntry.state}
            </span>
          ) : (
            <span className="text-xs font-semibold text-slate-600 mt-1">No telemetry</span>
          )}
        </div>
      </div>

      {neEntry?.belowThresholdRisk && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-start gap-2 text-[11px] text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <strong>Sub-Minimum Print Risk Detected:</strong>{' '}
            {neEntry.minResolvableCharMm
              ? `Local scale resolves >= ${neEntry.minResolvableCharMm.toFixed(2)} mm; 0.80 mm fine print cannot be ruled out.`
              : 'Uncalibrated local scale or unresolved fine-text edges prevent confirming declaration absence.'}
          </div>
        </div>
      )}

      {/* Panel Tabs */}
      {panelKeys.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Package panels">
          {panelKeys.map((pt) => {
            const pMap = fieldData.panels[pt];
            const isApp = (fieldData.applicablePanels || []).includes(pt);
            const isActive = pt === activePanel;
            return (
              <button
                key={pt}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  setSelectedPanel(pt);
                  setFocusedCell(null);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer min-h-[28px] ${
                  isActive
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {pt} ({Math.round((pMap?.overallDetectability ?? 0) * 100)}%)
                {isApp ? ' ★' : ''}
              </button>
            );
          })}
        </div>
      )}

      {/* 4x4 Heatmap Grid + Cell Inspector */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
        <div className="md:col-span-7">
          <div
            className="grid grid-cols-4 gap-1.5"
            role="grid"
            aria-label={`${activePanel} 4 by 4 detectability grid for ${selectedField}`}
          >
            {cells.map((cell, idx) => {
              const bucket = mapDetectabilityBucket(cell.coverageScore, cell.detectability, cell.bucket);
              const ui = getDetectabilityBucketUi(bucket);
              const isSelected = activeCell?.row === cell.row && activeCell?.col === cell.col;
              const cellCov = Math.round(Number(cell.coverageScore ?? 0) * 100);
              const cellDet = Math.round(Number(cell.detectability ?? 0) * 100);
              return (
                <button
                  key={`${cell.row}-${cell.col}`}
                  type="button"
                  onMouseEnter={() => setFocusedCell(cell)}
                  onFocus={() => setFocusedCell(cell)}
                  onClick={() => setFocusedCell(cell)}
                  onKeyDown={(e) => handleCellKeyDown(e, idx)}
                  aria-label={`Row ${cell.row + 1} Column ${cell.col + 1}, ${ui.label}, coverage ${cellCov} percent, detectability ${cellDet} percent`}
                  className={`rounded-lg border p-2 text-center transition-all cursor-pointer min-h-[52px] flex flex-col items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 focus-visible:ring-offset-1 ${ui.cellClass} ${
                    isSelected ? 'ring-2 ring-slate-900 ring-offset-1' : ''
                  }`}
                >
                  <span className="text-[11px] font-extrabold leading-none">{cellDet}%</span>
                  <span className="text-[9px] opacity-90 mt-0.5 font-mono">
                    C:{cellCov}%
                  </span>
                </button>
              );
            })}
          </div>

          {/* 4-Color Legend */}
          <div className="flex flex-wrap items-center gap-2 mt-2.5 text-[10px] text-slate-600">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" />
              Green (&ge;72%)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-amber-400 inline-block" />
              Yellow (40–71%)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-rose-500 inline-block" />
              Red (&lt;40%)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-slate-300 inline-block" />
              Grey (Uncaptured)
            </span>
          </div>
        </div>

        {/* Cell Telemetry Detail */}
        <div className="md:col-span-5 bg-slate-50 rounded-lg border border-slate-200 p-3 text-[11px] space-y-1.5">
          {activeCell ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                <span className="font-bold text-slate-800">
                  Cell ({activeCell.row + 1}, {activeCell.col + 1})
                </span>
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                    getDetectabilityBucketUi(
                      mapDetectabilityBucket(activeCell.coverageScore, activeCell.detectability, activeCell.bucket)
                    ).pillClass
                  }`}
                >
                  {mapDetectabilityBucket(activeCell.coverageScore, activeCell.detectability, activeCell.bucket)}
                </span>
              </div>
              <div className="flex justify-between text-slate-700">
                <span>Coverage:</span>
                <strong className="font-mono">{Math.round((activeCell.coverageScore ?? 0) * 100)}%</strong>
              </div>
              <div className="flex justify-between text-slate-700">
                <span>Detectability:</span>
                <strong className="font-mono">{Math.round((activeCell.detectability ?? 0) * 100)}%</strong>
              </div>
              <div className="flex justify-between text-slate-700">
                <span>Local Scale:</span>
                <strong className="font-mono">
                  {activeCell.localPxPerMm ? `${Number(activeCell.localPxPerMm).toFixed(2)} px/mm` : 'Uncalibrated'}
                </strong>
              </div>
              <div className="flex justify-between text-slate-700">
                <span>OCR Blocks / Fine Edges:</span>
                <strong className="font-mono">
                  {activeCell.matchedBlockCount ?? 0} / {((activeCell.fineTextEdgeDensity ?? 0) * 100).toFixed(1)}%
                </strong>
              </div>
              {Array.isArray(activeCell.reasons) && activeCell.reasons.length > 0 && (
                <div className="pt-1 border-t border-slate-200">
                  <span className="text-[10px] font-semibold text-slate-500 block mb-1">Limiting Factors:</span>
                  <div className="flex flex-wrap gap-1">
                    {activeCell.reasons.map((r) => (
                      <span
                        key={r}
                        className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[9px] text-slate-700"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="text-slate-500">Hover or focus any grid cell to inspect local optical telemetry.</p>
          )}
        </div>
      </div>
    </section>
  );
}
