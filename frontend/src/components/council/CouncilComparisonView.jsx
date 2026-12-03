import React from 'react';
import { Scale } from '../Icons';

export default function CouncilComparisonView({ comparison = null }) {
  if (!comparison) return null;

  const { singleAgent = {}, aiCouncil = {}, decisionChangedByDebate = false, correctionsIdentified = 0 } = comparison;

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-slate-100 text-slate-700 rounded-lg border border-slate-200">
            <Scale className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-800">
              Single-Agent Quick Baseline vs. Multi-Agent AI Council
            </h3>
            <p className="text-[11px] text-slate-500">
              Measured execution telemetry, corrections caught, and API resource comparison
            </p>
          </div>
        </div>
        {decisionChangedByDebate && (
          <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
            VERDICT CORRECTED BY DEBATE
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
          <div className="font-bold text-slate-700">Single-Agent Baseline (Primary Analyst R1)</div>
          <div className="flex justify-between"><span>Decision:</span><strong className="font-mono">{singleAgent.decision}</strong></div>
          <div className="flex justify-between"><span>Findings Produced:</span><strong>{singleAgent.findingsCount}</strong></div>
          <div className="flex justify-between"><span>Response Time:</span><strong>{singleAgent.responseTimeMs} ms</strong></div>
          <div className="flex justify-between"><span>API Calls / Tokens:</span><strong>{singleAgent.apiCalls} call / {singleAgent.tokensUsed} tok</strong></div>
        </div>

        <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-1.5">
          <div className="font-bold text-indigo-900">AI Council ({aiCouncil.agreementPercentage}% Agreement)</div>
          <div className="flex justify-between"><span>Final Verdict:</span><strong className="font-mono">{aiCouncil.decision}</strong></div>
          <div className="flex justify-between">
            <span>Verified Findings / Corrections:</span>
            <strong>{aiCouncil.findingsCount} / {correctionsIdentified} caught</strong>
          </div>
          <div className="flex justify-between"><span>Total Debate Time:</span><strong>{aiCouncil.responseTimeMs} ms</strong></div>
          <div className="flex justify-between">
            <span>API Calls / Tokens:</span>
            <strong>{aiCouncil.apiCalls} calls / {aiCouncil.tokensUsed} tok</strong>
          </div>
        </div>
      </div>
    </div>
  );
}
