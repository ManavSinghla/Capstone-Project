import React from 'react';
import { AlertTriangle, CheckCircle, ShieldCheck } from './Icons';
import { summarizeProminenceRisks } from '../services/clientComplianceEngine';

export default function ProminenceRiskCard({ prominenceAnalysis = null }) {
  if (!prominenceAnalysis) return null;

  const summary = summarizeProminenceRisks(prominenceAnalysis);
  const {
    illuminationNormalized = false,
    glarePercentage = 0,
    shadowPercentage = 0,
    meanLocalContrast = 0,
    perViewSummaries = [],
    multiViewComparisons = null,
  } = prominenceAnalysis;

  return (
    <section
      aria-label="Lighting-Invariant Visual Prominence Analysis"
      className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-indigo-50 text-indigo-700 rounded-lg border border-indigo-100">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
              Lighting-Invariant Visual Prominence Breakdown
            </h3>
            <p className="text-[11px] text-slate-500">
              Separates capture lighting artifacts from genuine low printed prominence
            </p>
          </div>
        </div>
        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
          ADVISORY ONLY · NON-BINDING
        </span>
      </div>

      {/* Illumination & Contrast Telemetry */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Glare Region</span>
          <span className="text-xs font-bold text-slate-800">{Number(glarePercentage).toFixed(1)}%</span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Shadow Region</span>
          <span className="text-xs font-bold text-slate-800">{Number(shadowPercentage).toFixed(1)}%</span>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 border border-slate-200/80">
          <span className="text-[10px] text-slate-500 block">Mean Local Contrast</span>
          <span className="text-xs font-bold text-slate-800">
            {(Number(meanLocalContrast) * 100).toFixed(1)}%
            {illuminationNormalized ? ' (Norm)' : ''}
          </span>
        </div>
      </div>

      {/* 6 Separated Risk Indicators */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {summary.flags.map((item) => (
          <div
            key={item.key}
            className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
              item.active
                ? item.category === 'print'
                  ? 'bg-rose-50 border-rose-200 text-rose-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-slate-50 border-slate-200 text-slate-600'
            }`}
          >
            <span className="font-medium truncate">{item.label}</span>
            <span className="inline-flex items-center gap-1 font-bold text-[10px] shrink-0">
              {item.active ? (
                <>
                  <AlertTriangle className="w-3 h-3" />
                  FLAGGED
                </>
              ) : (
                <>
                  <CheckCircle className="w-3 h-3 text-emerald-600" />
                  CLEAR
                </>
              )}
            </span>
          </div>
        ))}
      </div>

      {/* Multi-View Lighting Comparison */}
      {(perViewSummaries.length > 1 || multiViewComparisons) && (
        <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1.5 text-[11px]">
          <span className="font-bold text-slate-700 block">
            Multi-View Lighting Comparison (Capture Artifact vs Printed Prominence)
          </span>
          {multiViewComparisons?.summary && (
            <p className="text-slate-600">{multiViewComparisons.summary}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {perViewSummaries.map((v, idx) => (
              <span
                key={`${v.imageId || idx}`}
                className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] text-slate-700"
              >
                {v.panelType}: glare {v.glarePercentage}%, shadow {v.shadowPercentage}%, contrast{' '}
                {(v.meanLocalContrast * 100).toFixed(0)}%
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Mandatory Non-Deception Advisory Disclaimer */}
      <p className="text-[10px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 leading-snug">
        <strong>Statutory Safeguard:</strong> ML and visual prominence indicators are strictly advisory legibility
        diagnostics. They do not classify intentional deception or substitute for calibrated physical verification.
      </p>
    </section>
  );
}
