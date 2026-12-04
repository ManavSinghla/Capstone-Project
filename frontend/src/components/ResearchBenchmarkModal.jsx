import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  listBenchmarkExperiments,
  runBenchmarkExperiment,
  downloadBenchmarkExport,
  getBenchmarkExportUrl,
} from '../services/api';
import { ShieldCheck, XCircle, AlertTriangle, FileText } from './Icons';
import { trapDialogFocusKeyDown } from '../services/clientComplianceEngine';

const DATASET_SCOPES = [
  { id: 'SIMULATED', label: 'Simulated Multi-View' },
  { id: 'SYNTHETIC', label: 'Synthetic OpenCV' },
  { id: 'REAL_WORLD', label: 'Real-World Annotated' },
];

const ABLATION_CONFIGS = [
  { id: 'full_system', label: 'Full System (All 15 Steps)' },
  { id: 'baseline', label: 'Baseline (All Modules Off)' },
  { id: 'no_detectability_mapping', label: 'Ablation: No Detectability Map' },
  { id: 'no_negative_evidence', label: 'Ablation: No Negative Evidence' },
  { id: 'no_adaptive_capture', label: 'Ablation: No Adaptive Capture' },
  { id: 'no_local_calibration', label: 'Ablation: No Local Calibration' },
  { id: 'no_uncertainty', label: 'Ablation: No Uncertainty CI' },
  { id: 'no_correlation_fusion', label: 'Ablation: No Correlation Fusion' },
];

function fmtPct(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function fmtNum(v, unit = '') {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return `${Number(v).toFixed(3)}${unit}`;
}

export default function ResearchBenchmarkModal({ isOpen, onClose }) {
  const [activeScope, setActiveScope] = useState('SIMULATED');
  const [selectedAblation, setSelectedAblation] = useState('full_system');
  const [experiments, setExperiments] = useState([]);
  const [selectedExpId, setSelectedExpId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [exportingFmt, setExportingFmt] = useState(null);
  const [error, setError] = useState(null);

  const closeBtnRef = useRef(null);
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);

  const loadExperiments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listBenchmarkExperiments();
      const list = Array.isArray(res.experiments) ? res.experiments : [];
      setExperiments(list);
      if (list.length > 0 && !selectedExpId) {
        setSelectedExpId(list[0].id);
      }
    } catch (err) {
      setError(err.message || 'Failed to load benchmark experiments.');
    } finally {
      setLoading(false);
    }
  }, [selectedExpId]);

  useEffect(() => {
    if (!isOpen) return undefined;
    previousFocusRef.current = document.activeElement;
    loadExperiments();
    closeBtnRef.current?.focus();
    const onKeyDown = (e) => trapDialogFocusKeyDown(e, dialogRef.current, onClose);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose, loadExperiments]);

  if (!isOpen) return null;

  const scopedExperiments = experiments.filter((e) => e.datasetScope === activeScope);
  const activeExp =
    scopedExperiments.find((e) => e.id === selectedExpId) || scopedExperiments[0] || null;

  // Latest run per ablation config for side-by-side comparison within activeScope
  const latestByAblation = {};
  for (const exp of scopedExperiments) {
    if (!latestByAblation[exp.ablationConfig]) {
      latestByAblation[exp.ablationConfig] = exp;
    }
  }

  const handleRunSingle = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await runBenchmarkExperiment({
        datasetScope: activeScope,
        ablationConfig: selectedAblation,
        experimentName: `${activeScope} · ${selectedAblation}`,
      });
      if (res.experiment) {
        setExperiments((prev) => [res.experiment, ...prev.filter((p) => p.id !== res.experiment.id)]);
        setSelectedExpId(res.experiment.id);
      }
    } catch (err) {
      setError(err.message || 'Benchmark execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleRunAllAblations = async () => {
    setRunning(true);
    setError(null);
    try {
      const created = [];
      for (const cfg of ABLATION_CONFIGS) {
        const res = await runBenchmarkExperiment({
          datasetScope: activeScope,
          ablationConfig: cfg.id,
          experimentName: `${activeScope} · ${cfg.id}`,
        });
        if (res.experiment) created.push(res.experiment);
      }
      if (created.length > 0) {
        setExperiments((prev) => {
          const ids = new Set(created.map((c) => c.id));
          return [...created.reverse(), ...prev.filter((p) => !ids.has(p.id))];
        });
        setSelectedExpId(created[0].id);
      }
    } catch (err) {
      setError(err.message || 'Ablation suite run failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleExport = async (expId, fmt) => {
    setExportingFmt(fmt);
    setError(null);
    try {
      const blob = await downloadBenchmarkExport(expId, fmt);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `benchmark-${expId}.${fmt}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      setError(`Export (${fmt.toUpperCase()}) failed: ${err.message}`);
    } finally {
      setExportingFmt(null);
    }
  };

  const bars =
    activeExp?.chartsData?.bars && activeExp.chartsData.bars.length > 0
      ? activeExp.chartsData.bars
      : activeExp?.metrics
      ? [
          { label: 'Extraction F1', value: activeExp.metrics.extractionF1 },
          { label: 'False Non-Comp.', value: activeExp.metrics.falseNonComplianceRate },
          { label: 'False Missing', value: activeExp.metrics.falseMissingDeclarationRate },
          { label: 'Manual Review', value: activeExp.metrics.manualReviewRate },
          { label: 'Interval Cov.', value: activeExp.metrics.measurementIntervalCoverage },
        ].filter((b) => b.value != null)
      : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Research Benchmarking and Ablation Dashboard"
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-700 text-white flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900">
                Research Benchmarking &amp; 8-Config Ablation Dashboard
              </h2>
              <p className="text-[11px] text-slate-500">
                Strictly separated Synthetic, Simulated, and Real-World evaluations · Zero fabricated metrics
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close research benchmarks modal"
            className="text-slate-500 hover:text-slate-800 p-1.5 rounded-lg hover:bg-slate-200/60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <XCircle className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {error && (
            <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Dataset Scope Tabs + Execution Controls */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Benchmark dataset scope">
              {DATASET_SCOPES.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  role="tab"
                  aria-selected={activeScope === sc.id}
                  onClick={() => setActiveScope(sc.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                    activeScope === sc.id
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {sc.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="ablation-config-select" className="sr-only">
                Ablation Configuration
              </label>
              <select
                id="ablation-config-select"
                value={selectedAblation}
                onChange={(e) => setSelectedAblation(e.target.value)}
                disabled={running}
                className="text-xs bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium text-slate-800"
              >
                {ABLATION_CONFIGS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={running}
                onClick={handleRunSingle}
                className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {running ? 'Running...' : 'Run Selected'}
              </button>

              <button
                type="button"
                disabled={running}
                onClick={handleRunAllAblations}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {running ? 'Running Suite...' : 'Run All 8 Ablations'}
              </button>
            </div>
          </div>

          {loading && scopedExperiments.length === 0 && (
            <div className="py-8 text-center text-slate-500">Loading stored benchmark experiments...</div>
          )}

          {/* Honest Empty State */}
          {!loading && scopedExperiments.length === 0 && (
            <div className="p-6 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-center space-y-2">
              <p className="text-sm font-bold text-slate-800">
                No {activeScope} Benchmark Runs Recorded Yet
              </p>
              <p className="text-xs text-slate-600 max-w-xl mx-auto">
                {activeScope === 'REAL_WORLD'
                  ? 'Real-world experiments evaluate GroundTruthAnnotation records only. Annotate real package images first, or run to record NO_REAL_WORLD_ANNOTATIONS_YET.'
                  : 'Click "Run Selected" or "Run All 8 Ablations" to execute the genuine compliance & detectability pipeline.'}
              </p>
            </div>
          )}

          {/* Active Experiment Detail + Bar Chart + Export */}
          {activeExp && (
            <section className="space-y-3 border border-slate-200 rounded-xl p-4 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{activeExp.experimentName}</h3>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                      Scope: {activeExp.datasetScope}
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
                      {activeExp.ablationConfig}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Samples: <strong>{activeExp.sampleCount}</strong> · Status:{' '}
                    <strong>{activeExp.status || 'COMPLETED'}</strong> · Duration:{' '}
                    <strong>{activeExp.durationMs ?? 0} ms</strong>
                    {activeExp.environmentMeta?.ocrEngineMode
                      ? ` · Engine: ${activeExp.environmentMeta.ocrEngineMode}`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {['json', 'csv', 'svg'].map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      disabled={Boolean(exportingFmt)}
                      onClick={() => handleExport(activeExp.id, fmt)}
                      title={`Download ${getBenchmarkExportUrl(activeExp.id, fmt)}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 cursor-pointer"
                    >
                      <FileText className="w-3 h-3" />
                      {exportingFmt === fmt ? '...' : fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              {activeExp.status === 'NO_REAL_WORLD_ANNOTATIONS_YET' ? (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2 text-xs">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    <strong>NO_REAL_WORLD_ANNOTATIONS_YET:</strong> 0 ground-truth real-world annotations found. Open the
                    Ground-Truth Annotator to label real packaged commodity images without fabricating scores.
                  </span>
                </div>
              ) : (
                bars.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                      Visual Metrics Chart ({activeExp.datasetScope})
                    </span>
                    <div className="space-y-2">
                      {bars.map((b) => {
                        const pct = Math.max(0, Math.min(100, Number(b.value || 0) * 100));
                        return (
                          <div key={b.label} className="grid grid-cols-12 items-center gap-2 text-[11px]">
                            <span className="col-span-4 sm:col-span-3 font-medium text-slate-700 truncate">
                              {b.label}
                            </span>
                            <div className="col-span-6 sm:col-span-7 h-4 bg-slate-100 rounded border border-slate-200 overflow-hidden">
                              <div
                                className="h-full bg-blue-600 transition-all duration-300"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="col-span-2 text-right font-mono font-bold text-slate-800">
                              {pct.toFixed(1)}%
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )
              )}
            </section>
          )}

          {/* Side-by-Side 8-Config Ablation Table */}
          <section className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              8-Config Ablation Comparison ({activeScope})
            </h3>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 font-semibold">Ablation Config</th>
                    <th className="py-2 px-2 font-semibold text-right">Samples</th>
                    <th className="py-2 px-2 font-semibold text-right">F1</th>
                    <th className="py-2 px-2 font-semibold text-right">False Non-Comp.</th>
                    <th className="py-2 px-2 font-semibold text-right">False Missing</th>
                    <th className="py-2 px-2 font-semibold text-right">Manual Review</th>
                    <th className="py-2 px-2 font-semibold text-right">Font MAE</th>
                    <th className="py-2 px-2 font-semibold text-right">Interval Cov.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ABLATION_CONFIGS.map((cfg) => {
                    const row = latestByAblation[cfg.id];
                    const m = row?.metrics || {};
                    const isSelected = activeExp?.id && row?.id === activeExp.id;
                    return (
                      <tr
                        key={cfg.id}
                        className={`${row ? 'hover:bg-blue-50/50' : 'opacity-60'} ${
                          isSelected ? 'bg-blue-50' : ''
                        }`}
                      >
                        <td className="py-2 px-3 font-mono font-semibold text-slate-800">
                          {row ? (
                            <button
                              type="button"
                              onClick={() => setSelectedExpId(row.id)}
                              aria-pressed={Boolean(isSelected)}
                              className="text-left font-mono font-semibold text-blue-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded cursor-pointer"
                            >
                              {cfg.id}
                            </button>
                          ) : (
                            cfg.id
                          )}
                        </td>
                        <td className="py-2 px-2 text-right">{row ? row.sampleCount : '—'}</td>
                        <td className="py-2 px-2 text-right font-bold text-blue-700">{fmtPct(m.extractionF1)}</td>
                        <td className="py-2 px-2 text-right">{fmtPct(m.falseNonComplianceRate)}</td>
                        <td className="py-2 px-2 text-right">{fmtPct(m.falseMissingDeclarationRate)}</td>
                        <td className="py-2 px-2 text-right">{fmtPct(m.manualReviewRate)}</td>
                        <td className="py-2 px-2 text-right">{fmtNum(m.fontHeightMaeMm, ' mm')}</td>
                        <td className="py-2 px-2 text-right">{fmtPct(m.measurementIntervalCoverage)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
