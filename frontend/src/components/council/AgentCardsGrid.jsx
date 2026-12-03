import React from 'react';
import { Scale, AlertTriangle, Sparkles, ShieldCheck, FileText } from '../Icons';

const ICON_MAP = {
  Scale,
  AlertTriangle,
  Sparkles,
  ShieldCheck,
  FileText,
};

const THEME_MAP = {
  blue: {
    border: 'border-blue-200',
    iconBg: 'bg-blue-50 text-blue-700 border-blue-200',
    accent: 'text-blue-700',
  },
  rose: {
    border: 'border-rose-200',
    iconBg: 'bg-rose-50 text-rose-700 border-rose-200',
    accent: 'text-rose-700',
  },
  violet: {
    border: 'border-violet-200',
    iconBg: 'bg-violet-50 text-violet-700 border-violet-200',
    accent: 'text-violet-700',
  },
  emerald: {
    border: 'border-emerald-200',
    iconBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    accent: 'text-emerald-700',
  },
  amber: {
    border: 'border-amber-200',
    iconBg: 'bg-amber-50 text-amber-700 border-amber-200',
    accent: 'text-amber-700',
  },
};

const DEFAULT_AGENTS = [
  { agentId: 'primary_analyst', agentName: 'Primary Legal Metrology Analyst', role: 'Primary Analyst', accentColor: 'blue', icon: 'Scale' },
  { agentId: 'critical_reviewer', agentName: 'Critical Compliance Reviewer', role: 'Critical Reviewer', accentColor: 'rose', icon: 'AlertTriangle' },
  { agentId: 'alternative_perspective', agentName: 'Alternative Interpretation Strategist', role: 'Alternative Perspective Agent', accentColor: 'violet', icon: 'Sparkles' },
  { agentId: 'evidence_validator', agentName: 'Statutory Evidence & Rule Validator', role: 'Evidence and Validation Agent', accentColor: 'emerald', icon: 'ShieldCheck' },
  { agentId: 'final_decision_judge', agentName: 'Final Adjudication Judge', role: 'Final Decision Judge', accentColor: 'amber', icon: 'FileText' },
];

export default function AgentCardsGrid({ agents = DEFAULT_AGENTS, agentStates = {} }) {
  const list = agents.length > 0 ? agents : DEFAULT_AGENTS;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
      {list.map((agent) => {
        const state = agentStates[agent.agentId] || {};
        const status = state.status || 'IDLE';
        const theme = THEME_MAP[agent.accentColor] || THEME_MAP.blue;
        const Icon = ICON_MAP[agent.icon] || ShieldCheck;

        const statusBadge =
          status === 'ANALYSING'
            ? 'bg-blue-100 text-blue-800 border-blue-300 animate-pulse'
            : status === 'COMPLETED'
            ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
            : status === 'FAILED'
            ? 'bg-rose-100 text-rose-800 border-rose-200'
            : 'bg-slate-100 text-slate-600 border-slate-200';

        return (
          <div
            key={agent.agentId}
            className={`bg-white rounded-xl border ${theme.border} shadow-xs p-3.5 flex flex-col justify-between gap-2.5`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className={`p-2 rounded-lg border ${theme.iconBg} shrink-0`}>
                <Icon className="w-4 h-4" />
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusBadge}`}>
                {status}
              </span>
            </div>

            <div>
              <h4 className="text-xs font-bold text-slate-900 leading-snug">{agent.agentName}</h4>
              <p className={`text-[10px] font-semibold ${theme.accent} mt-0.5`}>{agent.role}</p>
            </div>

            <div className="grid grid-cols-3 gap-1 pt-2 border-t border-slate-100 text-center">
              <div>
                <span className="text-[9px] text-slate-400 block">Findings</span>
                <span className="text-xs font-bold text-slate-800">{state.findingsCount ?? 0}</span>
              </div>
              <div>
                <span className="text-[9px] text-slate-400 block">Conf.</span>
                <span className="text-xs font-bold text-slate-800">
                  {state.confidenceEstimate !== undefined && state.confidenceEstimate !== null
                    ? `${Math.round(state.confidenceEstimate * 100)}%`
                    : '—'}
                </span>
              </div>
              <div>
                <span className="text-[9px] text-slate-400 block">Time</span>
                <span className="text-xs font-bold text-slate-800">
                  {state.executionTimeMs !== undefined ? `${state.executionTimeMs}ms` : '—'}
                </span>
              </div>
            </div>

            {state.modelUsed && (
              <div className="text-[9px] font-mono text-slate-400 truncate" title={`${state.providerUsed}: ${state.modelUsed}`}>
                {state.providerUsed} · {state.modelUsed}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
