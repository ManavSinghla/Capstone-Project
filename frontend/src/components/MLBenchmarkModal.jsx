import React, { useEffect, useRef, useState } from 'react';
import { fetchMlMetrics } from '../services/api';
import { ShieldCheck, XCircle, AlertTriangle } from './Icons';
import { trapDialogFocusKeyDown } from '../services/clientComplianceEngine';

export default function MLBenchmarkModal({ isOpen, onClose }) {
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    previousFocusRef.current = document.activeElement;
    closeBtnRef.current?.focus();
    const onKeyDown = (e) => trapDialogFocusKeyDown(e, dialogRef.current, onClose);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || metrics) return;
    setLoading(true);
    setError(null);
    fetchMlMetrics()
      .then((res) => setMetrics(res))
      .catch((err) => setError(err.message || 'Failed to load ML metrics.'))
      .finally(() => setLoading(false));
  }, [isOpen, metrics]);

  if (!isOpen) return null;

  const decl = metrics?.models?.declaration_classifier;
  const vis = metrics?.models?.visual_prominence_scorer || metrics?.models?.dark_pattern_prominence_scorer;
  const ds = metrics?.datasets;
  const visDs = ds?.visual_prominence_dataset || ds?.dark_pattern_dataset;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Trained ML Models & Dataset Benchmarks"
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900">
                Trained Datasets &amp; Neuro-Symbolic ML Benchmarks
              </h2>
              <p className="text-[11px] text-slate-500">
                Entity-disjoint synthetic + OpenFoodFacts/Flipkart benchmark · Stratified splits
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="text-slate-500 hover:text-slate-800 p-1 rounded-lg hover:bg-slate-200/60 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            aria-label="Close modal"
          >
            <XCircle className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {loading && (
            <div className="py-12 text-center text-slate-500">Loading verified ML evaluation metrics...</div>
          )}

          {error && (
            <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">{error}</div>
          )}

          {metrics && (
            <>
              {/* Evaluation Scope Disclaimer */}
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Benchmark Scope:</strong> {metrics.evaluation_disclaimer || ds?.limitations_note}
                </div>
              </div>

              {/* Source Datasets */}
              <section className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  1. Source Datasets &amp; Leak-Free Benchmark Splits
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {ds?.source_datasets?.map((src) => (
                    <div key={src.name} className="p-3 rounded-xl border border-slate-200 bg-slate-50/70">
                      <div className="font-mono text-[11px] font-bold text-indigo-700 break-all">{src.name}</div>
                      <div className="text-[11px] font-semibold text-slate-800 mt-1">
                        {src.rows_fetched} real records sampled
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1">{src.usage}</p>
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-center">
                    <span className="text-[10px] text-slate-500 block">Declaration Benchmark</span>
                    <span className="text-sm font-extrabold text-slate-900">
                      {ds?.declaration_dataset?.total_samples} samples
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-center">
                    <span className="text-[10px] text-slate-500 block">Prominence Heuristic Set</span>
                    <span className="text-sm font-extrabold text-slate-900">
                      {visDs?.total_samples} layouts
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-center">
                    <span className="text-[10px] text-slate-500 block">Entity-Disjoint Split</span>
                    <span className="text-xs font-bold text-slate-800">
                      {ds?.declaration_dataset?.splits?.train} / {ds?.declaration_dataset?.splits?.val} / {ds?.declaration_dataset?.splits?.test}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-center">
                    <span className="text-[10px] text-slate-500 block">Statutory Classes</span>
                    <span className="text-sm font-extrabold text-indigo-700">
                      {ds?.declaration_dataset?.num_classes} LM(PC) classes
                    </span>
                  </div>
                </div>
              </section>

              {/* Baseline vs Trained ML Ablation */}
              <section className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  2. Ablation Study: Regex Baseline vs Trained Neuro-Symbolic ML
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-2">
                    <div className="font-bold text-slate-900">Model 1: Declaration Semantic Classifier</div>
                    <div className="text-[11px] text-slate-600">{decl?.model_type}</div>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="p-2 rounded bg-white border border-slate-200">
                        <span className="text-[10px] text-slate-500 block">Regex-Only Baseline F1</span>
                        <span className="text-sm font-bold text-rose-700">
                          {(decl?.test_metrics?.regex_baseline_macro_f1 * 100).toFixed(2)}%
                        </span>
                        <span className="text-[10px] text-slate-500 block">
                          Noisy OCR: {(decl?.test_metrics?.noisy_regex_macro_f1 * 100).toFixed(2)}%
                        </span>
                      </div>
                      <div className="p-2 rounded bg-white border border-emerald-300">
                        <span className="text-[10px] text-slate-500 block">Trained ML Test F1</span>
                        <span className="text-sm font-extrabold text-emerald-700">
                          {(decl?.test_metrics?.ml_macro_f1 * 100).toFixed(2)}%
                        </span>
                        <span className="text-[10px] text-emerald-700 block">
                          Noisy OCR: {(decl?.test_metrics?.noisy_ml_macro_f1 * 100).toFixed(2)}%
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-700 space-y-0.5">
                      <div>
                        5-Fold CV Macro-F1: <strong>{(decl?.cv_5fold_macro_f1_mean * 100).toFixed(2)}%</strong> (±{(decl?.cv_5fold_macro_f1_std * 100).toFixed(2)}%)
                      </div>
                      {decl?.test_metrics?.selective_accuracy_at_0_65 !== undefined && (
                        <div>
                          Abstention (&ge;0.65): <strong>{(decl.test_metrics.selective_accuracy_at_0_65 * 100).toFixed(2)}%</strong> acc @ {(decl.test_metrics.selective_coverage_at_0_65 * 100).toFixed(1)}% coverage
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="font-bold text-slate-900">Model 2: Visual Legibility &amp; Prominence Risk MLP</div>
                    <div className="text-[11px] text-slate-600">{vis?.model_type}</div>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="p-2 rounded bg-white border border-slate-200">
                        <span className="text-[10px] text-slate-500 block">Synthetic Test Accuracy</span>
                        <span className="text-sm font-extrabold text-indigo-700">
                          {(vis?.test_accuracy * 100).toFixed(2)}%
                        </span>
                      </div>
                      <div className="p-2 rounded bg-white border border-slate-200">
                        <span className="text-[10px] text-slate-500 block">Synthetic Macro-F1</span>
                        <span className="text-sm font-extrabold text-emerald-700">
                          {(vis?.test_macro_f1 * 100).toFixed(2)}%
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-700">
                      5-Fold CV Macro-F1: <strong>{(vis?.cv_5fold_macro_f1_mean * 100).toFixed(2)}%</strong> (±{(vis?.cv_5fold_macro_f1_std * 100).toFixed(2)}%) · Advisory visual prominence only
                    </div>
                  </div>
                </div>
              </section>

              {/* Per-class F1 Table */}
              <section className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  3. Per-Class Held-out Test Metrics (Entity-Disjoint Declaration Benchmark)
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-2 px-3 font-semibold">Statutory Field Class</th>
                        <th className="py-2 px-3 font-semibold text-right">Precision</th>
                        <th className="py-2 px-3 font-semibold text-right">Recall</th>
                        <th className="py-2 px-3 font-semibold text-right">F1-Score</th>
                        <th className="py-2 px-3 font-semibold text-right">Support</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {Object.entries(decl?.per_class_report || {}).map(([cls, stats]) => (
                        <tr key={cls} className="hover:bg-slate-50/70">
                          <td className="py-1.5 px-3 font-mono font-semibold text-slate-800">{cls}</td>
                          <td className="py-1.5 px-3 text-right">{(stats.precision * 100).toFixed(1)}%</td>
                          <td className="py-1.5 px-3 text-right">{(stats.recall * 100).toFixed(1)}%</td>
                          <td className="py-1.5 px-3 text-right font-bold text-emerald-700">{(stats.f1_score * 100).toFixed(1)}%</td>
                          <td className="py-1.5 px-3 text-right text-slate-500">{stats.support}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
