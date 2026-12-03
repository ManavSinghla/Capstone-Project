import React from 'react';
import { CheckCircle, AlertTriangle, XCircle, Scale } from '../Icons';

export default function DebateTimeline({ events = [] }) {
  if (events.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-5 text-center text-xs text-slate-500">
        Start an AI Council session to watch live round-by-round agent analysis, cross-criticism, revisions, and adjudication.
      </div>
    );
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
        <span className="text-xs font-bold text-slate-800">
          Live Multi-Round Debate Transcript ({events.length} backend events)
        </span>
        <span className="text-[10px] font-mono text-slate-500">SSE Real-Time Execution</span>
      </div>

      <div className="p-3.5 max-h-[360px] overflow-y-auto space-y-2 text-xs">
        {events.map((ev, idx) => {
          if (ev.type === 'round_started') {
            return (
              <div
                key={`${ev.id || idx}-round`}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold text-[11px] flex items-center justify-between"
              >
                <span>Round {ev.roundNumber}: {ev.roundName}</span>
                <span className="text-[10px] text-slate-300 font-mono">
                  {ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString() : ''}
                </span>
              </div>
            );
          }

          if (ev.type === 'critique_logged') {
            const isAgree = ev.stance === 'AGREE';
            return (
              <div
                key={`${ev.id || idx}-crit`}
                className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${
                  isAgree
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {isAgree ? (
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-bold">
                    {ev.challengerAgentId} &rarr; {ev.targetAgentId}{' '}
                    <span className="font-mono px-1.5 py-0.2 rounded bg-white/80 border border-current/20">
                      [{ev.stance} on {ev.targetFindingId}]
                    </span>
                  </div>
                  <p className="mt-0.5">{ev.rationale}</p>
                  {ev.proposedCorrection && (
                    <p className="mt-0.5 font-semibold text-[10px]">
                      Proposed correction: {ev.proposedCorrection}
                    </p>
                  )}
                </div>
              </div>
            );
          }

          if (ev.type === 'agent_failed') {
            return (
              <div
                key={`${ev.id || idx}-fail`}
                className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-900 flex items-start gap-2"
              >
                <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <strong>{ev.agentName} failed (Round {ev.roundNumber}):</strong> {ev.error}
                </div>
              </div>
            );
          }

          if (ev.type === 'consensus_updated') {
            return (
              <div
                key={`${ev.id || idx}-cons`}
                className="p-2.5 rounded-lg bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-900 flex items-center justify-between"
              >
                <span>
                  <strong>Consensus Check (Round {ev.roundNumber}):</strong> Score{' '}
                  {(ev.weightedConsensusScore * 100).toFixed(1)}% · Agreement {ev.agreementPercentage}%
                </span>
                <span className="font-mono text-[10px] font-bold">
                  {ev.earlyStopRecommended ? 'EARLY STOP READY' : 'CONTINUE TO ADJUDICATION'}
                </span>
              </div>
            );
          }

          if (ev.type === 'judge_verdict') {
            return (
              <div
                key={`${ev.id || idx}-judge`}
                className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[11px] text-amber-950 flex items-center gap-2 font-semibold"
              >
                <Scale className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  Final Judge Verdict: {ev.finalDecision} (Est. Confidence: {Math.round((ev.estimatedConfidence || 0) * 100)}%)
                </span>
              </div>
            );
          }

          if (ev.type === 'agent_completed') {
            return (
              <div
                key={`${ev.id || idx}-comp`}
                className="px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700 flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  <strong>{ev.agentName}</strong> completed Round {ev.roundNumber} &rarr;{' '}
                  <span className="font-mono font-semibold">{ev.proposedDecision || 'VERIFIED'}</span>
                </span>
                <span className="text-[10px] text-slate-500 font-mono">
                  {ev.findingsCount ?? 0} findings · {ev.executionTimeMs ?? 0}ms
                </span>
              </div>
            );
          }

          return null;
        })}
      </div>
    </div>
  );
}
