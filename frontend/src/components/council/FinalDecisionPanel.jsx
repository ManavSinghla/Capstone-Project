import React, { useState } from 'react';
import { CheckCircle, XCircle, AlertTriangle, ChevronDown, ChevronUp, ShieldCheck } from '../Icons';

export default function FinalDecisionPanel({ session = null }) {
  const [showAllAgents, setShowAllAgents] = useState(false);

  if (!session?.finalDecision) return null;

  const verdict = session.finalDecision;
  const consensus = session.consensusMetrics || {};
  const decision = verdict.finalDecision;

  const theme =
    decision === 'COMPLIANT'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
      : decision === 'NON_COMPLIANT'
      ? 'bg-rose-50 border-rose-200 text-rose-950'
      : 'bg-amber-50 border-amber-200 text-amber-950';

  const latestResponses = [];
  const seenAgents = new Set();
  for (const r of [...(session.agentResponses || [])].reverse()) {
    if (!seenAgents.has(r.agentId)) {
      seenAgents.add(r.agentId);
      latestResponses.push(r);
    }
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
      <div className={`px-5 py-4 border-b ${theme} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <span className="text-[10px] font-bold uppercase tracking-wider opacity-75">
            Final Decision Judge Verdict
          </span>
          <h3 className="text-lg font-extrabold tracking-tight mt-0.5">
            {decision.replace(/_/g, ' ')}
            {verdict.isInconclusive && ' (Insufficient Evidence)'}
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-bold text-slate-800">
            Agreement: {consensus.agreementPercentage ?? 0}%
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-bold text-indigo-700">
            Weighted Consensus: {Math.round((consensus.weightedConsensusScore || 0) * 100)}%
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-bold text-slate-800">
            Est. Confidence: {Math.round((verdict.estimatedConfidence || 0) * 100)}%
          </span>
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4 text-xs">
        <p className="text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-3">
          {verdict.decisionJustification}
        </p>

        {/* Consensus Scoring Weights */}
        {consensus.criteriaBreakdown && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
            {[
              ['Evidence (30%)', consensus.criteriaBreakdown.evidenceQuality],
              ['Logic (25%)', consensus.criteriaBreakdown.logicalCorrectness],
              ['Completeness (20%)', consensus.criteriaBreakdown.completeness],
              ['Validation (15%)', consensus.criteriaBreakdown.crossAgentValidation],
              ['Relevance (10%)', consensus.criteriaBreakdown.relevance],
            ].map(([label, val]) => (
              <div key={label} className="p-2 rounded-lg bg-slate-50 border border-slate-200/80">
                <span className="text-[10px] text-slate-500 block">{label}</span>
                <span className="text-xs font-extrabold text-slate-800">
                  {Math.round((val || 0) * 100)}%
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Verified Findings & Evidence */}
          <div className="space-y-2">
            <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
              <CheckCircle className="w-4 h-4 text-emerald-600" />
              Verified Findings ({verdict.verifiedFindings?.length || 0})
            </h4>
            <div className="space-y-1.5 max-h-52 overflow-y-auto">
              {(verdict.verifiedFindings || []).map((f) => (
                <div key={f.findingId} className="p-2 rounded-lg bg-emerald-50/50 border border-emerald-200/80 text-[11px]">
                  <span className="font-mono font-bold text-emerald-800">{f.findingId}</span>{' '}
                  <span className="text-slate-800">{f.claim}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Rejected Claims, Disagreements & Actions */}
          <div className="space-y-3">
            {verdict.rejectedFindings?.length > 0 && (
              <div className="space-y-1">
                <h4 className="font-bold text-rose-800 flex items-center gap-1.5">
                  <XCircle className="w-4 h-4 text-rose-600" />
                  Rejected Findings ({verdict.rejectedFindings.length})
                </h4>
                {verdict.rejectedFindings.map((r, i) => (
                  <div key={i} className="p-2 rounded bg-rose-50 border border-rose-200 text-[11px] text-rose-900">
                    <strong>{r.findingId}:</strong> {r.reason}
                  </div>
                ))}
              </div>
            )}

            {verdict.importantDisagreements?.length > 0 && (
              <div className="space-y-1">
                <h4 className="font-bold text-amber-800 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  Debate Disagreements &amp; Corrections
                </h4>
                <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-700">
                  {verdict.importantDisagreements.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-1">
              <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                Recommended Actions
              </h4>
              <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-700">
                {(verdict.recommendedActions || []).map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* Expandable Individual Agent Findings */}
        <div className="border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={() => setShowAllAgents((v) => !v)}
            className="text-xs font-semibold text-blue-700 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
          >
            {showAllAgents ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            {showAllAgents ? 'Hide Individual Agent Findings' : 'Inspect Individual Agent Findings'}
          </button>

          {showAllAgents && (
            <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
              {latestResponses.map((r) => (
                <div key={r.agentId} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between font-bold text-slate-900">
                    <span>{r.agentName}</span>
                    <span className="font-mono text-[10px] text-indigo-700">{r.data?.proposedDecision || r.status}</span>
                  </div>
                  {(r.data?.findings || []).map((f) => (
                    <div key={f.findingId} className="text-slate-700 border-l-2 border-slate-300 pl-2">
                      <strong>{f.findingId}</strong> ({f.evidenceStatus}): {f.claim}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
