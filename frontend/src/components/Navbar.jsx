import React, { useState } from 'react';
import { ShieldCheck, FileText, Tag } from './Icons';
import { getInspectorAuthConfig, setInspectorAuthConfig, clearInspectorAuthConfig } from '../services/api';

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
  onOpenResearchBenchmarks,
  onOpenAnnotator,
}) {
  const [authOpen, setAuthOpen] = useState(false);
  const [authCfg, setAuthCfg] = useState(() => getInspectorAuthConfig());

  const hasAuth = Boolean(authCfg.inspectorId || authCfg.ownerToken || authCfg.bearerToken);

  const handleSaveAuth = (e) => {
    e.preventDefault();
    const saved = setInspectorAuthConfig(authCfg);
    setAuthCfg(saved);
    setAuthOpen(false);
  };

  const handleClearAuth = () => {
    const cleared = clearInspectorAuthConfig();
    setAuthCfg(cleared);
    setAuthOpen(false);
  };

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
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2 relative">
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

          {/* Controls: Preset Switcher, Status, Research Modals, Auth & PDF */}
          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-between lg:justify-end">
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg p-1 min-w-0 w-full sm:w-auto">
              <label htmlFor="preset-select" className="text-xs font-medium text-slate-500 pl-1.5 hidden md:inline shrink-0">
                Demo Case:
              </label>
              <select
                id="preset-select"
                aria-label="Select inspection mode or demo test case"
                className="text-xs bg-white border border-slate-200 rounded-md px-2 py-1.5 text-slate-800 font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 w-full sm:w-48 lg:w-56 truncate min-h-[28px]"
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

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {getStatusBadge()}

              {onOpenResearchBenchmarks && (
                <button
                  type="button"
                  onClick={onOpenResearchBenchmarks}
                  title="Open 8-config Research Benchmarking & Ablation Dashboard"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-all cursor-pointer min-h-[30px]"
                >
                  <span>Benchmarks</span>
                </button>
              )}

              {onOpenAnnotator && (
                <button
                  type="button"
                  onClick={onOpenAnnotator}
                  title="Open Real-World Ground-Truth Annotator"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-all cursor-pointer min-h-[30px]"
                >
                  <Tag className="w-3.5 h-3.5 shrink-0" />
                  <span>Annotator</span>
                </button>
              )}

              {onOpenMlModal && (
                <button
                  type="button"
                  onClick={onOpenMlModal}
                  title="View training datasets, Regex vs ML ablation study, and model metrics"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-all cursor-pointer min-h-[30px]"
                >
                  <span>ML &amp; Dataset</span>
                </button>
              )}

              <button
                type="button"
                aria-expanded={authOpen}
                onClick={() => setAuthOpen((v) => !v)}
                title="Configure optional Inspector ID / Owner Token headers"
                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer min-h-[30px] ${
                  hasAuth
                    ? 'bg-slate-800 text-white border-slate-700'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <span>{hasAuth ? authCfg.inspectorId || 'Auth Set' : 'Inspector Auth'}</span>
              </button>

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

        {/* Optional Inspector Auth Context Popover */}
        {authOpen && (
          <form
            onSubmit={handleSaveAuth}
            className="mt-2 p-3 rounded-xl bg-white border border-slate-300 shadow-lg grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs"
          >
            <div>
              <label htmlFor="auth-inspector-id" className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                x-inspector-id (Dev Isolation)
              </label>
              <input
                id="auth-inspector-id"
                type="text"
                value={authCfg.inspectorId}
                onChange={(e) => setAuthCfg((p) => ({ ...p, inspectorId: e.target.value }))}
                placeholder="e.g. INSP-DEL-01"
                className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
              />
            </div>
            <div>
              <label htmlFor="auth-owner-token" className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                x-owner-token (HMAC)
              </label>
              <input
                id="auth-owner-token"
                type="password"
                value={authCfg.ownerToken}
                onChange={(e) => setAuthCfg((p) => ({ ...p, ownerToken: e.target.value }))}
                placeholder="Optional signed token"
                className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
              />
            </div>
            <div>
              <label htmlFor="auth-bearer-token" className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                Authorization Bearer
              </label>
              <input
                id="auth-bearer-token"
                type="password"
                value={authCfg.bearerToken}
                onChange={(e) => setAuthCfg((p) => ({ ...p, bearerToken: e.target.value }))}
                placeholder="Optional bearer token"
                className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
              />
            </div>
            <div className="flex items-end gap-1.5">
              <button
                type="submit"
                className="flex-1 py-1.5 px-2 rounded bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                onClick={handleClearAuth}
                className="py-1.5 px-2 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 font-semibold cursor-pointer"
              >
                Clear
              </button>
            </div>
          </form>
        )}
      </div>
    </header>
  );
}
