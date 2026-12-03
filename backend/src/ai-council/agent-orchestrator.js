/**
 * agent-orchestrator.js — Central AI Council Orchestrator
 *
 * Coordinates:
 *   - Provider resolution (LLM vs grounded neuro-symbolic council)
 *   - Quick single-agent baseline comparison alongside Council / Deep Analysis debate
 *   - Multi-round debate execution, budget tracking, SSE streaming, and session persistence
 */

import { env } from '../config/env.js';
import { AgentId, CouncilMode, buildCouncilConfig } from './types.js';
import { sanitizeUntrustedInspectionContext } from './response-validator.js';
import { AIProviderManager } from './providers/provider-manager.js';
import { PrimaryAnalystAgent } from './agents/primary-analyst.js';
import { CriticalReviewerAgent } from './agents/critical-reviewer.js';
import { AlternativePerspectiveAgent } from './agents/alternative-perspective.js';
import { EvidenceValidatorAgent } from './agents/evidence-validator.js';
import { FinalDecisionJudgeAgent } from './agents/final-judge.js';
import { DebateEngine } from './debate-engine.js';
import { CouncilEventStream } from './event-stream.js';
import { CouncilSessionManager } from './session-manager.js';

export class AgentOrchestrator {
  constructor({ customEnv = env, providerManager = null, sessionManager = null, eventStream = null } = {}) {
    this.env = customEnv;
    this.providerManager = providerManager || new AIProviderManager(customEnv);
    this.sessionManager = sessionManager || new CouncilSessionManager();
    this.eventStream = eventStream || new CouncilEventStream();

    this.agents = {
      [AgentId.PRIMARY_ANALYST]: new PrimaryAnalystAgent(this.providerManager),
      [AgentId.CRITICAL_REVIEWER]: new CriticalReviewerAgent(this.providerManager),
      [AgentId.ALTERNATIVE_PERSPECTIVE]: new AlternativePerspectiveAgent(this.providerManager),
      [AgentId.EVIDENCE_VALIDATOR]: new EvidenceValidatorAgent(this.providerManager),
      [AgentId.FINAL_DECISION_JUDGE]: new FinalDecisionJudgeAgent(this.providerManager),
    };

    this.debateEngine = new DebateEngine({
      agents: this.agents,
      eventStream: this.eventStream,
    });
  }

  getCatalog() {
    return this.providerManager.getSafeProviderCatalog();
  }

  /**
   * Starts a council session asynchronously (or awaited in synchronous test/call helper)
   * and returns the initial session handle immediately.
   */
  startSession({ ownerId, input = {}, configOverrides = {}, awaitCompletion = false }) {
    const config = buildCouncilConfig(configOverrides, this.env);
    const { sanitizedInput, injectionScan } = sanitizeUntrustedInspectionContext(input);
    const catalog = this.providerManager.getSafeProviderCatalog();

    const providerSummary = {
      defaultProvider: configOverrides.defaultProvider || catalog.defaultProvider,
      diversityType: Object.keys(config.agentModels || {}).length > 1
        ? 'MULTI_MODEL_DIVERSITY'
        : 'ROLE_BASED_DIVERSITY',
    };

    const { record, signal } = this.sessionManager.createSessionRecord({
      ownerId,
      inspectionId: sanitizedInput.inspectionId || null,
      mode: config.mode,
      config,
      inputPayload: { ...sanitizedInput, promptInjectionDetected: injectionScan.detected },
      providerSummary,
    });

    const executionPromise = this._executeSession({
      sessionId: record.id,
      sanitizedInput,
      config,
      signal,
    });

    if (awaitCompletion) {
      return executionPromise;
    }
    return {
      session: this.sessionManager.sanitizeSession(record),
      executionPromise,
    };
  }

  async _executeSession({ sessionId, sanitizedInput, config, signal }) {
    const startMs = Date.now();
    const budgetState = {
      maxApiCalls: config.maxApiCalls,
      maxCostUsd: config.maxCostUsd,
      apiCallsMade: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };

    try {
      const debateRes = await this.debateEngine.runDebate({
        sessionId,
        sanitizedInput,
        config,
        budgetState,
        signal,
      });

      const durationMs = Math.max(1, Date.now() - startMs);

      // Compute Side-by-Side Comparison: Single-Agent Round 1 Analyst vs Multi-Agent Council Judge
      const primaryR1 = debateRes.agentResponses.find(
        (r) => r.agentId === AgentId.PRIMARY_ANALYST && r.roundNumber === 1
      );
      const comparisonMetrics = this._buildComparisonMetrics({
        mode: config.mode,
        primaryR1,
        councilDecision: debateRes.finalDecision,
        consensusMetrics: debateRes.consensusMetrics,
        budgetState,
        totalDurationMs: durationMs,
      });

      const completed = this.sessionManager.completeSession(sessionId, {
        status: signal.aborted ? 'CANCELLED' : 'COMPLETED',
        rounds: debateRes.rounds,
        agentResponses: debateRes.agentResponses,
        findings: debateRes.consensusMetrics.findingLedger,
        finalDecision: debateRes.finalDecision,
        consensusMetrics: debateRes.consensusMetrics,
        comparisonMetrics,
        totalTokens: budgetState.totalTokens,
        totalApiCalls: budgetState.apiCallsMade,
        estimatedCostUsd: budgetState.estimatedCostUsd,
        durationMs,
      });

      return completed;
    } catch (err) {
      const durationMs = Math.max(1, Date.now() - startMs);
      const status = signal.aborted ? 'CANCELLED' : 'FAILED';
      this.eventStream.emitEvent(sessionId, status === 'CANCELLED' ? 'session_cancelled' : 'session_failed', {
        error: err.message,
      });
      return this.sessionManager.completeSession(sessionId, {
        status,
        durationMs,
        totalTokens: budgetState.totalTokens,
        totalApiCalls: budgetState.apiCallsMade,
        estimatedCostUsd: budgetState.estimatedCostUsd,
        errorMessage: err.message,
      });
    }
  }

  _buildComparisonMetrics({ mode, primaryR1, councilDecision, consensusMetrics, budgetState, totalDurationMs }) {
    const singleDecision = primaryR1?.data?.proposedDecision || 'INCONCLUSIVE';
    const singleFindingsCount = primaryR1?.data?.findings?.length || 0;
    const singleTimeMs = primaryR1?.executionTimeMs || 1;
    const multiFindingsCount = councilDecision?.verifiedFindings?.length || 0;
    const rejectedCount = councilDecision?.rejectedFindings?.length || 0;
    const disputesCount = councilDecision?.importantDisagreements?.length || 0;

    return {
      mode,
      singleAgent: {
        decision: singleDecision,
        findingsCount: singleFindingsCount,
        confidence: primaryR1?.data?.confidenceEstimate ?? 0,
        responseTimeMs: singleTimeMs,
        apiCalls: 1,
        tokensUsed: primaryR1?.tokensUsed || 0,
      },
      aiCouncil: {
        decision: councilDecision?.finalDecision || 'INCONCLUSIVE',
        findingsCount: multiFindingsCount,
        rejectedFindingsCount: rejectedCount,
        disputesResolvedCount: disputesCount,
        agreementPercentage: consensusMetrics?.agreementPercentage ?? 0,
        weightedConsensusScore: consensusMetrics?.weightedConsensusScore ?? 0,
        confidence: councilDecision?.estimatedConfidence ?? 0,
        responseTimeMs: totalDurationMs,
        apiCalls: budgetState.apiCallsMade,
        tokensUsed: budgetState.totalTokens,
        estimatedCostUsd: budgetState.estimatedCostUsd,
      },
      decisionChangedByDebate: singleDecision !== councilDecision?.finalDecision,
      correctionsIdentified: rejectedCount + (consensusMetrics?.findingStats?.revised || 0),
    };
  }
}
