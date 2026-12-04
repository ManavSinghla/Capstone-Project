import React from 'react';
import { AlertTriangle, CheckCircle, ShieldCheck } from './Icons';

export default function MLInsightsCard({
  mlAnalysis = null,
  prominenceAnalysis = null,
  onOpenBenchmarks,
  onOpenResearchBenchmarks,
}) {
  if (!mlAnalysis) return null;

  const {
    classifier_model = 'TfidfFeatureUnion+LogisticRegression',
    dark_pattern_model = 'StandardScaler+MLP(32,16)',
    blocks_classified = 0,
    dark_pattern_score = 0,
    dark_pattern_risk = 'LOW',
    prominence_warnings = [],
    ml_recovered_fields = [],
    regex_extracted_count = 0,
  } = mlAnalysis;

  const isHigh = dark_pattern_risk === 'HIGH';
  const isMedium = dark_pattern_risk === 'MEDIUM';

  const riskBadge = isHigh
    ? 'bg-rose-600 text-white'
    : isMedium
    ? 'bg-amber-500 text-white'
    : 'bg-emerald-600 text-white';

  const scorePct = Math.round(Number(dark_pattern_score || 0) * 100);
  const activeRiskCount = prominenceAnalysis?.riskIndicators
    ? Object.values(prominenceAnalysis.riskIndicators).filter(Boolean).length
    : null;

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-indigo-50 text-indigo-700 rounded-lg border border-indigo-100">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 flex flex-wrap items-center gap-1.5">
              Neuro-Symbolic ML &amp; Visual Prominence Risk
              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                Advisory Only · Never Classifies Deception
              </span>
            </h3>
            <p className="text-[11px] text-slate-500">
              {classifier_model} + {dark_pattern_model} (uncalibrated raw scores)
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${riskBadge}`}>
            Prominence Risk: {dark_pattern_risk} ({scorePct}%)
          </span>
          {onOpenBenchmarks && (
            <button
              type="button"
              onClick={onOpenBenchmarks}
              className="text-[10px] font-semibold px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer"
            >
              Model Metrics
            </button>
          )}
          {onOpenResearchBenchmarks && (
            <button
              type="button"
              onClick={onOpenResearchBenchmarks}
              className="text-[10px] font-semibold px-2 py-0.5 rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 cursor-pointer"
            >
              Ablation Suite
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Blocks Classified</span>
          <span className="text-xs font-bold text-slate-800">{blocks_classified}</span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Regex / ML Hybrid</span>
          <span className="text-xs font-bold text-indigo-700">
            {regex_extracted_count} / {ml_recovered_fields.length}
          </span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">
            {activeRiskCount !== null ? '6-Factor Risk Flags' : 'Legibility Clarity'}
          </span>
          <span className={`text-xs font-extrabold ${isHigh ? 'text-rose-600' : isMedium ? 'text-amber-600' : 'text-emerald-700'}`}>
            {activeRiskCount !== null ? `${activeRiskCount} / 6 Active` : `${100 - scorePct}% Clear`}
          </span>
        </div>
      </div>

      {ml_recovered_fields.length > 0 && (
        <div className="p-2.5 rounded-lg bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-900">
          <strong className="font-semibold">ML Hybrid Field Recovery:</strong> Recovered{' '}
          {ml_recovered_fields
            .map((f) => `${f.field.replace(/_/g, ' ')} (${Math.round(f.mlConfidence * 100)}%)`)
            .join(', ')}{' '}
          without explicit keyword prefixes.
        </div>
      )}

      {prominence_warnings.length > 0 ? (
        <div className={`p-2.5 rounded-lg text-[11px] leading-snug flex items-start gap-2 ${
          isHigh
            ? 'bg-rose-50 text-rose-800 border border-rose-200'
            : 'bg-amber-50 text-amber-800 border border-amber-200'
        }`}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <ul className="list-disc pl-4 space-y-0.5">
            {prominence_warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="p-2.5 rounded-lg text-[11px] leading-snug flex items-start gap-2 bg-emerald-50 text-emerald-800 border border-emerald-200">
          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            No low-prominence or fine-print crowding warnings flagged across extracted statutory declarations (advisory visual heuristic; never classifies intentional deception).
          </div>
        </div>
      )}
    </div>
  );
}
