/**
 * debate-engine.js — Multi-Round Debate Coordinator
 *
 * Orchestrates:
 *   Round 1: Independent Analysis (parallel, isolated)
 *   Round 2: Cross-Agent Criticism (referencing specific finding IDs)
 *   Round 3: Revision and Defence
 *   Round 4: Consensus Evaluation (with optional extra validation round in DEEP_ANALYSIS mode)
 *   Round 5: Final Adjudication (Final Decision Judge)
 */

import { AgentId, CouncilMode } from './types.js';
import { evaluateConsensus } from './consensus-engine.js';

export class DebateEngine {
  constructor({ agents, eventStream }) {
    this.agents = agents; // map agentId -> agent instance
    this.eventStream = eventStream;
  }

  async runDebate({ sessionId, sanitizedInput, config, budgetState, signal }) {
    const specialists = [
      this.agents[AgentId.PRIMARY_ANALYST],
      this.agents[AgentId.CRITICAL_REVIEWER],
      this.agents[AgentId.ALTERNATIVE_PERSPECTIVE],
      this.agents[AgentId.EVIDENCE_VALIDATOR],
    ];
    const judge = this.agents[AgentId.FINAL_DECISION_JUDGE];

    const rounds = [];
    const allAgentResponses = [];
    const allChallenges = [];

    const checkCancelled = () => {
      if (signal?.aborted) {
        throw new Error('AI Council session cancelled.');
      }
    };

    const emit = (eventType, data) => {
      this.eventStream?.emitEvent(sessionId, eventType, data);
    };

    // --- QUICK MODE (Single-agent baseline fast path) ---
    if (config.mode === CouncilMode.QUICK) {
      emit('round_started', { roundNumber: 1, roundName: 'Quick Single-Agent Analysis' });
      const analyst = this.agents[AgentId.PRIMARY_ANALYST];
      emit('agent_started', { roundNumber: 1, agentId: analyst.agentId, agentName: analyst.metadata.agentName });
      const r1 = await analyst.run({
        roundNumber: 1,
        phase: 'INDEPENDENT',
        sanitizedInput,
        config,
        budgetState,
        signal,
      });
      allAgentResponses.push(r1);
      emit(r1.ok ? 'agent_completed' : 'agent_failed', {
        roundNumber: 1,
        agentId: r1.agentId,
        agentName: r1.agentName,
        status: r1.ok ? 'COMPLETED' : 'FAILED',
        proposedDecision: r1.data?.proposedDecision,
        findingsCount: r1.data?.findings?.length || 0,
        confidenceEstimate: r1.data?.confidenceEstimate,
        executionTimeMs: r1.executionTimeMs,
        error: r1.error || null,
      });

      const consensus = evaluateConsensus({
        agentResponses: [r1],
        allChallenges: [],
        roundsCompleted: 1,
        config,
      });

      rounds.push({
        roundNumber: 1,
        roundName: 'Quick Single-Agent Analysis',
        status: r1.ok ? 'COMPLETED' : 'FAILED',
        summary: { mode: 'QUICK', proposedDecision: r1.data?.proposedDecision || 'INCONCLUSIVE' },
      });

      const quickVerdict = {
        finalDecision: r1.data?.proposedDecision || 'INCONCLUSIVE',
        decisionJustification: r1.ok
          ? `Quick Mode single-agent assessment completed by ${r1.agentName} without cross-agent debate.`
          : `Quick Mode failed: ${r1.error}`,
        verifiedFindings: r1.data?.findings || [],
        rejectedFindings: [],
        importantDisagreements: [],
        supportingEvidence: r1.data?.supportingEvidence || [],
        recommendedActions: r1.data?.unresolvedIssues || [],
        remainingUncertainties: r1.data?.unresolvedIssues || [],
        estimatedConfidence: r1.data?.confidenceEstimate ?? 0.2,
        isInconclusive: !r1.ok || r1.data?.proposedDecision === 'INCONCLUSIVE',
      };

      emit('session_completed', { finalDecision: quickVerdict.finalDecision, mode: 'QUICK' });
      return { rounds, agentResponses: allAgentResponses, consensusMetrics: consensus, finalDecision: quickVerdict };
    }

    // --- ROUND 1: Independent Analysis (parallel, isolated) ---
    checkCancelled();
    emit('round_started', { roundNumber: 1, roundName: 'Independent Analysis' });

    const r1Results = await Promise.all(
      specialists.map(async (agent) => {
        emit('agent_started', { roundNumber: 1, agentId: agent.agentId, agentName: agent.metadata.agentName });
        const res = await agent.run({
          roundNumber: 1,
          phase: 'INDEPENDENT',
          sanitizedInput,
          config,
          budgetState,
          signal,
        });
        emit(res.ok ? 'agent_completed' : 'agent_failed', {
          roundNumber: 1,
          agentId: res.agentId,
          agentName: res.agentName,
          providerUsed: res.providerUsed,
          modelUsed: res.modelUsed,
          status: res.ok ? 'COMPLETED' : 'FAILED',
          proposedDecision: res.data?.proposedDecision,
          findingsCount: res.data?.findings?.length || 0,
          confidenceEstimate: res.data?.confidenceEstimate,
          executionTimeMs: res.executionTimeMs,
          error: res.error || null,
        });
        return res;
      })
    );
    allAgentResponses.push(...r1Results);
    rounds.push({
      roundNumber: 1,
      roundName: 'Independent Analysis',
      status: 'COMPLETED',
      summary: {
        activeAgents: r1Results.filter((r) => r.ok).length,
        failedAgents: r1Results.filter((r) => !r.ok).length,
      },
    });

    // --- ROUND 2: Cross-Agent Criticism ---
    checkCancelled();
    emit('round_started', { roundNumber: 2, roundName: 'Cross-Agent Criticism' });

    const r2Results = await Promise.all(
      specialists.map(async (agent, idx) => {
        const prior = r1Results[idx];
        if (!prior.ok) return prior;
        emit('agent_started', { roundNumber: 2, agentId: agent.agentId, agentName: agent.metadata.agentName });
        const res = await agent.run({
          roundNumber: 2,
          phase: 'CRITICISM',
          sanitizedInput,
          peerResponses: r1Results.filter((p) => p.ok),
          ownPrior: prior,
          config,
          budgetState,
          signal,
        });
        if (res.ok && res.data) {
          for (const ag of res.data.agreements || []) {
            const c = { ...ag, challengerAgentId: agent.agentId, roundNumber: 2 };
            allChallenges.push(c);
            emit('critique_logged', c);
          }
          for (const dg of res.data.disagreements || []) {
            const c = { ...dg, challengerAgentId: agent.agentId, roundNumber: 2 };
            allChallenges.push(c);
            emit('critique_logged', c);
          }
        }
        emit(res.ok ? 'agent_completed' : 'agent_failed', {
          roundNumber: 2,
          agentId: res.agentId,
          agentName: res.agentName,
          status: res.ok ? 'COMPLETED' : 'FAILED',
          agreementsCount: res.data?.agreements?.length || 0,
          disagreementsCount: res.data?.disagreements?.length || 0,
          executionTimeMs: res.executionTimeMs,
          error: res.error || null,
        });
        return res;
      })
    );
    allAgentResponses.push(...r2Results);
    rounds.push({
      roundNumber: 2,
      roundName: 'Cross-Agent Criticism',
      status: 'COMPLETED',
      summary: { totalChallenges: allChallenges.length },
    });

    // --- ROUND 3: Revision & Defence ---
    checkCancelled();
    emit('round_started', { roundNumber: 3, roundName: 'Revision & Defence' });

    const r3Results = await Promise.all(
      specialists.map(async (agent, idx) => {
        const prior = r2Results[idx].ok ? r2Results[idx] : r1Results[idx];
        if (!prior.ok) return prior;
        const incoming = allChallenges.filter((c) => c.targetAgentId === agent.agentId);
        emit('agent_started', { roundNumber: 3, agentId: agent.agentId, agentName: agent.metadata.agentName });
        const res = await agent.run({
          roundNumber: 3,
          phase: 'REVISION',
          sanitizedInput,
          peerResponses: r2Results.filter((p) => p.ok),
          incomingCritiques: incoming,
          ownPrior: prior,
          config,
          budgetState,
          signal,
        });
        emit(res.ok ? 'agent_completed' : 'agent_failed', {
          roundNumber: 3,
          agentId: res.agentId,
          agentName: res.agentName,
          status: res.ok ? 'COMPLETED' : 'FAILED',
          proposedDecision: res.data?.proposedDecision,
          confidenceEstimate: res.data?.confidenceEstimate,
          executionTimeMs: res.executionTimeMs,
          error: res.error || null,
        });
        return res;
      })
    );
    allAgentResponses.push(...r3Results);
    rounds.push({
      roundNumber: 3,
      roundName: 'Revision & Defence',
      status: 'COMPLETED',
      summary: { revisedAgents: r3Results.filter((r) => r.ok).length },
    });

    // --- ROUND 4: Consensus Evaluation (with optional extra round in DEEP_ANALYSIS) ---
    checkCancelled();
    emit('round_started', { roundNumber: 4, roundName: 'Consensus Evaluation' });
    let latestSpecialistResponses = r3Results;
    let consensus = evaluateConsensus({
      agentResponses: latestSpecialistResponses,
      allChallenges,
      roundsCompleted: 4,
      config,
    });
    emit('consensus_updated', {
      roundNumber: 4,
      weightedConsensusScore: consensus.weightedConsensusScore,
      agreementPercentage: consensus.agreementPercentage,
      earlyStopRecommended: consensus.earlyStopRecommended,
      findingStats: consensus.findingStats,
    });
    rounds.push({
      roundNumber: 4,
      roundName: 'Consensus Evaluation',
      status: 'COMPLETED',
      summary: {
        weightedConsensusScore: consensus.weightedConsensusScore,
        agreementPercentage: consensus.agreementPercentage,
        earlyStop: consensus.earlyStopRecommended,
      },
    });

    // Optional Extra Validation Round in DEEP_ANALYSIS when threshold not yet reached & rounds allow
    let judgeRoundNumber = 5;
    if (config.mode === CouncilMode.DEEP_ANALYSIS && !consensus.earlyStopRecommended && config.maxRounds >= 6) {
      checkCancelled();
      emit('round_started', { roundNumber: 5, roundName: 'Deep Validation Reconciliation' });
      const rDeep = await Promise.all(
        specialists.map(async (agent, idx) => {
          const prior = latestSpecialistResponses[idx];
          if (!prior.ok) return prior;
          return agent.run({
            roundNumber: 5,
            phase: 'REVISION',
            sanitizedInput,
            peerResponses: latestSpecialistResponses.filter((p) => p.ok),
            incomingCritiques: allChallenges.filter((c) => c.targetAgentId === agent.agentId),
            ownPrior: prior,
            consensusSummary: consensus,
            config,
            budgetState,
            signal,
          });
        })
      );
      allAgentResponses.push(...rDeep);
      latestSpecialistResponses = rDeep;
      consensus = evaluateConsensus({
        agentResponses: latestSpecialistResponses,
        allChallenges,
        roundsCompleted: 5,
        config,
      });
      rounds.push({
        roundNumber: 5,
        roundName: 'Deep Validation Reconciliation',
        status: 'COMPLETED',
        summary: { weightedConsensusScore: consensus.weightedConsensusScore },
      });
      judgeRoundNumber = 6;
    }

    // --- FINAL ROUND: Final Decision Judge Adjudication ---
    checkCancelled();
    emit('round_started', { roundNumber: judgeRoundNumber, roundName: 'Final Adjudication' });
    emit('agent_started', {
      roundNumber: judgeRoundNumber,
      agentId: judge.agentId,
      agentName: judge.metadata.agentName,
    });

    const judgeResult = await judge.adjudicate({
      sanitizedInput,
      peerResponses: latestSpecialistResponses,
      consensusSummary: consensus,
      config,
      budgetState,
      signal,
    });

    allAgentResponses.push({
      ...judgeResult,
      roundNumber: judgeRoundNumber,
      data: judgeResult.ok
        ? {
            agentId: judge.agentId,
            agentName: judge.metadata.agentName,
            role: judge.metadata.role,
            roundNumber: judgeRoundNumber,
            proposedDecision: judgeResult.data.finalDecision,
            findings: judgeResult.data.verifiedFindings,
            supportingEvidence: judgeResult.data.supportingEvidence,
            assumptions: [],
            agreements: [],
            disagreements: [],
            counterarguments: judgeResult.data.importantDisagreements,
            confidenceEstimate: judgeResult.data.estimatedConfidence,
            unresolvedIssues: judgeResult.data.remainingUncertainties,
            executionTime: judgeResult.executionTimeMs,
          }
        : null,
    });

    const finalDecision = judgeResult.ok
      ? judgeResult.data
      : {
          finalDecision: 'INCONCLUSIVE',
          decisionJustification: `Final Adjudication Judge failed gracefully: ${judgeResult.error}. Consensus summary remains available for manual review.`,
          verifiedFindings: consensus.findingLedger.filter((f) => f.status === 'ACCEPTED').map((f) => f.finding),
          rejectedFindings: consensus.findingLedger.filter((f) => f.status === 'REJECTED').map((f) => ({
            findingId: f.findingId,
            authorAgentId: f.authorAgentId,
            reason: f.rejectionReason || 'Rejected during validation',
          })),
          importantDisagreements: [],
          supportingEvidence: [],
          recommendedActions: ['Inspect agent error logs or complete manual verification.'],
          remainingUncertainties: [`Judge invocation failed: ${judgeResult.error}`],
          estimatedConfidence: 0.2,
          isInconclusive: true,
        };

    emit(judgeResult.ok ? 'agent_completed' : 'agent_failed', {
      roundNumber: judgeRoundNumber,
      agentId: judge.agentId,
      agentName: judge.metadata.agentName,
      status: judgeResult.ok ? 'COMPLETED' : 'FAILED',
      proposedDecision: finalDecision.finalDecision,
      findingsCount: finalDecision.verifiedFindings?.length || 0,
      confidenceEstimate: finalDecision.estimatedConfidence,
      executionTimeMs: judgeResult.executionTimeMs,
      error: judgeResult.error || null,
    });

    rounds.push({
      roundNumber: judgeRoundNumber,
      roundName: 'Final Adjudication',
      status: judgeResult.ok ? 'COMPLETED' : 'FAILED',
      summary: {
        finalDecision: finalDecision.finalDecision,
        isInconclusive: finalDecision.isInconclusive,
      },
    });

    emit('judge_verdict', {
      finalDecision: finalDecision.finalDecision,
      estimatedConfidence: finalDecision.estimatedConfidence,
      isInconclusive: finalDecision.isInconclusive,
    });
    emit('session_completed', {
      finalDecision: finalDecision.finalDecision,
      agreementPercentage: consensus.agreementPercentage,
    });

    return {
      rounds,
      agentResponses: allAgentResponses,
      consensusMetrics: consensus,
      finalDecision,
    };
  }
}
