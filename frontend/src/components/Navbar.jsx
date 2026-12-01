import React from 'react';
import { ShieldCheck, FileText } from './Icons';

export default function Navbar({
  overallStatus,
  dataSource,
  presets,
  activePresetId,
  onSelectPreset,
  isProcessing,
  isEvaluating,
  onExportPdf,
  isExportingPdf,
  canExportPdf,
  onOpenMlModal,
}) {
  const getStatusBadge = () => {
    switch (overallStatus) {
      case 'COMPLIANT':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            COMPLIANT
          </span>
        );
      case 'NON_COMPLIANT':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-100 text-rose-800 border border-rose-300 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            NON-COMPLIANT
          </span>
        );
      case 'NEEDS_REVIEW':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-amber-500" />
            NEEDS REVIEW
          </span>
        );
      case 'OCR_FAILED':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-100 text-rose-800 border border-rose-300 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-rose-600" />
            OCR FAILED
          </span>
        );
      case 'EVALUATION_UNAVAILABLE':
      case 'BACKEND_UNAVAILABLE':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-200 text-slate-800 border border-slate-300 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-slate-500" />
            BACKEND OFFLINE
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
            {isProcessing ? 'PROCESSING...' : isEvaluating ? 'EVALUATING...' : 'READY'}
          </span>
        );
    }
  };

  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-40 shadow-xs">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2.5 min-h-[3rem]">
          {/* Logo & Identity */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-lg bg-blue-700 text-white flex items-center justify-center font-bold shadow-sm">
              <ShieldCheck className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h1 className="text-sm sm:text-base font-bold text-slate-900 leading-tight truncate">
                  Legal Metrology Inspector
                </h1>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                  SIH-26034
                </span>
                {dataSource === 'DEMO_PRESET' && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                    DEMO MODE
                  </span>
                )}
                {dataSource === 'MOCK_OCR' && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-300">
                    MOCK OCR
                  </span>
                )}
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 truncate">
                Packaged Commodities Rules 2011 · Ministry of Consumer Affairs
              </p>
            </div>
          </div>

          {/* Controls: Preset Switcher, Status & PDF */}
          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-between lg:justify-end">
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg p-1 min-w-0 w-full sm:w-auto">
              <label htmlFor="preset-select" className="text-xs font-medium text-slate-500 pl-1.5 hidden md:inline shrink-0">
                Demo Case:
              </label>
              <select
                id="preset-select"
                aria-label="Select inspection mode or demo test case"
                className="text-xs bg-white border border-slate-200 rounded-md px-2 py-1.5 text-slate-800 font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 w-full sm:w-56 lg:w-64 truncate min-h-[28px]"
                value={activePresetId || ''}
                onChange={(e) => onSelectPreset(e.target.value)}
                disabled={isProcessing}
              >
                <option value="">Real Inspection (Upload / Manual)</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    [Demo] {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {getStatusBadge()}

              {onOpenMlModal && (
                <button
                  type="button"
                  onClick={onOpenMlModal}
                  title="View training datasets, Regex vs ML ablation study, and model metrics"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-all cursor-pointer min-h-[30px]"
                >
                  <span>ML & Dataset</span>
                </button>
              )}

              {onExportPdf && (
                <button
                  type="button"
                  onClick={onExportPdf}
                  disabled={isExportingPdf || !canExportPdf}
                  title={
                    canExportPdf
                      ? 'Export official Government of India compliance memo PDF'
                      : 'Complete backend evaluation before exporting PDF'
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed shadow-xs transition-all cursor-pointer min-h-[30px]"
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                  <span>{isExportingPdf ? 'Exporting...' : 'Export Memo'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
