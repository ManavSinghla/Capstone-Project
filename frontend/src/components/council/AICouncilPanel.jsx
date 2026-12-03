import React, { useEffect, useRef, useState } from 'react';
import {
  cancelCouncilSession,
  fetchCouncilConfig,
  fetchCouncilSession,
  listCouncilSessions,
  openCouncilEventStream,
  retryCouncilSession,
  startCouncilSession,
} from '../../services/api';
import AgentCardsGrid from './AgentCardsGrid';
import DebateTimeline from './DebateTimeline';
import FinalDecisionPanel from './FinalDecisionPanel';
import CouncilComparisonView from './CouncilComparisonView';
import { Sparkles, AlertTriangle } from '../Icons';

export default function AICouncilPanel({ currentInspection }) {
  const [configMeta, setConfigMeta] = useState(null);
  const [mode, setMode] = useState('COUNCIL');
  const [selectedProvider, setSelectedProvider] = useState('auto');
  const [activeSession, setActiveSession] = useState(null);
  const [historySessions, setHistorySessions] = useState([]);
  const [events, setEvents] = useState([]);
  const [agentStates, setAgentStates] = useState({});
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState(null);

  const esRef = useRef(null);

  const closeStream = () => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  };

  useEffect(() => {
    fetchCouncilConfig()
      .then((res) => setConfigMeta(res))
      .catch(() => { /* backend offline handled cleanly on start */ });

    listCouncilSessions()
      .then((res) => setHistorySessions(res.sessions || []))
      .catch(() => {});

    return () => closeStream();
  }, []);

  const hydrateAgentStatesFromSession = (session) => {
    const map = {};
    for (const r of session?.agentResponses || []) {
      map[r.agentId] = {
        status: r.ok === false ? 'FAILED' : 'COMPLETED',
        findingsCount: r.data?.findings?.length ?? 0,
        confidenceEstimate: r.data?.confidenceEstimate,
        executionTimeMs: r.executionTimeMs,
        providerUsed: r.providerUsed,
        modelUsed: r.modelUsed,
      };
    }
    setAgentStates(map);
  };

  const subscribeToSession = (sessionId) => {
    closeStream();
    const es = openCouncilEventStream(sessionId);
    esRef.current = es;

    const pushEv = (type, raw) => {
      try {
        const parsed = JSON.parse(raw);
        setEvents((prev) => [...prev, { ...parsed, type }]);

        if (type === 'agent_started') {
          setAgentStates((prev) => ({
            ...prev,
            [parsed.agentId]: { ...(prev[parsed.agentId] || {}), status: 'ANALYSING' },
          }));
        } else if (type === 'agent_completed' || type === 'agent_failed') {
          setAgentStates((prev) => ({
            ...prev,
            [parsed.agentId]: {
              ...(prev[parsed.agentId] || {}),
              status: parsed.status || (type === 'agent_completed' ? 'COMPLETED' : 'FAILED'),
              findingsCount: parsed.findingsCount ?? prev[parsed.agentId]?.findingsCount ?? 0,
              confidenceEstimate: parsed.confidenceEstimate ?? prev[parsed.agentId]?.confidenceEstimate,
              executionTimeMs: parsed.executionTimeMs,
              providerUsed: parsed.providerUsed || prev[parsed.agentId]?.providerUsed,
              modelUsed: parsed.modelUsed || prev[parsed.agentId]?.modelUsed,
            },
          }));
        } else if (type === 'session_completed' || type === 'session_failed' || type === 'session_cancelled') {
          closeStream();
          setIsRunning(false);
          fetchCouncilSession(sessionId)
            .then((res) => {
              if (res.session) {
                setActiveSession(res.session);
                hydrateAgentStatesFromSession(res.session);
              }
            })
            .catch(() => {});
          listCouncilSessions()
            .then((res) => setHistorySessions(res.sessions || []))
            .catch(() => {});
        }
      } catch {
        // ignore malformed keepalive
      }
    };

    const eventTypes = [
      'round_started',
      'agent_started',
      'agent_completed',
      'agent_failed',
      'critique_logged',
      'consensus_updated',
      'judge_verdict',
      'session_completed',
      'session_failed',
      'session_cancelled',
    ];
    for (const t of eventTypes) {
      es.addEventListener(t, (e) => pushEv(t, e.data));
    }
    es.onerror = () => {
      // Fallback poll if SSE closes unexpectedly
      fetchCouncilSession(sessionId)
        .then((res) => {
          if (res.session && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(res.session.status)) {
            setActiveSession(res.session);
            hydrateAgentStatesFromSession(res.session);
            setIsRunning(false);
            closeStream();
          }
        })
        .catch(() => {});
    };
  };

  const handleStart = async () => {
    setError(null);
    setEvents([]);
    setAgentStates({});
    setIsRunning(true);

    try {
      const res = await startCouncilSession({
        inspectionId: currentInspection?.inspectionId || null,
        mode,
        input: currentInspection,
        config: {
          defaultProvider: selectedProvider,
        },
      });
      setActiveSession(res.session);
      subscribeToSession(res.session.id);
    } catch (err) {
      setIsRunning(false);
      setError(err.message || 'Failed to start AI Council session.');
    }
  };

  const handleCancel = async () => {
    if (!activeSession?.id) return;
    try {
      const res = await cancelCouncilSession(activeSession.id);
      closeStream();
      setIsRunning(false);
      if (res.session) setActiveSession(res.session);
    } catch (err) {
      setError(err.message || 'Failed to cancel session.');
    }
  };

  const handleRetry = async () => {
    if (!activeSession?.id) return;
    setError(null);
    setEvents([]);
    setAgentStates({});
    setIsRunning(true);
    try {
      const res = await retryCouncilSession(activeSession.id);
      setActiveSession(res.session);
      subscribeToSession(res.session.id);
    } catch (err) {
      setIsRunning(false);
      setError(err.message || 'Failed to retry session.');
    }
  };

  const handleLoadPastSession = async (sessionId) => {
    if (!sessionId) return;
    setError(null);
    closeStream();
    try {
      const res = await fetchCouncilSession(sessionId);
      if (res.session) {
        setActiveSession(res.session);
        hydrateAgentStatesFromSession(res.session);
      }
    } catch (err) {
      setError(err.message || 'Could not load past session.');
    }
  };

  const selectedModeMeta = configMeta?.modes?.find((m) => m.id === mode);
  const providers = configMeta?.catalog?.providers || [];

  return (
    <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col gap-4 p-4 sm:p-5">
      {/* Header & User Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
              AI Council — Multi-Agent Collaborative Intelligence
            </h2>
            <p className="text-[11px] text-slate-500">
              5 independent Legal Metrology agents debate, challenge, validate &amp; adjudicate the current inspection
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select AI Council mode"
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            disabled={isRunning}
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 font-semibold text-slate-800"
          >
            <option value="QUICK">Quick Mode (1 Agent)</option>
            <option value="COUNCIL">AI Council Mode (5 Agents · 5 Rounds)</option>
            <option value="DEEP_ANALYSIS">Deep Analysis Mode (Extended)</option>
          </select>

          <select
            aria-label="Select AI Provider"
            value={selectedProvider}
            onChange={(e) => setSelectedProvider(e.target.value)}
            disabled={isRunning}
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 text-slate-700"
          >
            <option value="auto">Provider: Auto ({configMeta?.catalog?.defaultProvider || 'neuro-symbolic'})</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.configured}>
                {p.label} {p.configured ? '(Ready)' : '(Key Missing)'}
              </option>
            ))}
          </select>

          {!isRunning ? (
            <button
              type="button"
              onClick={handleStart}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs cursor-pointer"
            >
              Convene AI Council
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCancel}
              className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs cursor-pointer"
            >
              Cancel Debate
            </button>
          )}

          {activeSession && !isRunning && (
            <button
              type="button"
              onClick={handleRetry}
              className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold border border-slate-200 cursor-pointer"
            >
              Retry
            </button>
          )}

          {historySessions.length > 0 && (
            <select
              aria-label="Load past AI Council session"
              value={activeSession?.id || ''}
              onChange={(e) => handleLoadPastSession(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-slate-700 max-w-[180px]"
            >
              <option value="">History ({historySessions.length})</option>
              {historySessions.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.mode} · {h.finalDecision || h.status} ({h.id.slice(-6)})
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Cost/Execution Estimate Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2">
        <span>
          <strong>Target Commodity:</strong> {currentInspection?.productName || 'Active Inspection'} ·{' '}
          <strong>Est. Calls:</strong> ~{selectedModeMeta?.estimatedApiCalls ?? 13} ·{' '}
          <strong>Active Provider:</strong>{' '}
          {activeSession?.providerSummary?.defaultProvider || configMeta?.catalog?.defaultProvider || 'neuro-symbolic'}{' '}
          ({activeSession?.providerSummary?.diversityType === 'MULTI_MODEL_DIVERSITY' ? 'Multi-Model Diversity' : 'Role-Based Diversity'})
        </span>
        {activeSession && (
          <span className="font-mono text-[10px]">
            Status: <strong>{activeSession.status}</strong> · Calls: {activeSession.totalApiCalls || 0} · Tokens: {activeSession.totalTokens || 0}
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 5 Agent Cards */}
      <AgentCardsGrid agents={configMeta?.agents || []} agentStates={agentStates} />

      {/* Live Debate & Final Decision */}
      <DebateTimeline events={events} />

      <FinalDecisionPanel session={activeSession} />

      <CouncilComparisonView comparison={activeSession?.comparisonMetrics} />
    </section>
  );
}
