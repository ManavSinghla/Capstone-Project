/**
 * consensus-engine.js — Deterministic Weighted Consensus & Structured Agreement Engine
 *
 * Weights (configurable):
 *   - evidenceQuality:       30%
 *   - logicalCorrectness:    25%
 *   - completeness:          20%
 *   - crossAgentValidation:  15%
 *   - relevance:             10%
 */

import { AgentId, ComplianceVerdict, DEFAULT_EVALUATION_WEIGHTS } from './types.js';

export function evaluateConsensus({
  agentResponses = [],
  allChallenges = [],
  roundsCompleted = 3,
  config = {},
}) {
  const weights = config.evaluationWeights || DEFAULT_EVALUATION_WEIGHTS;
  const threshold = Number(config.consensusThreshold ?? 0.75);

  const validAgents = agentResponses.filter((r) => r.ok && r.data);
  const failedAgents = agentResponses.filter((r) => !r.ok);

  // Build per-finding structured ledger
  const findingMap = new Map();
  for (const agent of validAgents) {
    for (const f of agent.data.findings || []) {
      findingMap.set(f.findingId, {
        findingId: f.findingId,
        authorAgentId: agent.agentId,
        finding: f,
        status: 'PROPOSED',
        challenges: [],
        rejectionReason: null,
      });
    }
  }

  // Attach challenges referencing findingId
  for (const ch of allChallenges) {
    const entry = findingMap.get(ch.targetFindingId);
    if (!entry) continue;
    entry.challenges.push(ch);
  }

  let acceptedCount = 0;
  let rejectedCount = 0;
  let disputedCount = 0;
  let revisedCount = 0;
  let verifiedFactCount = 0;
  let totalFindings = 0;

  for (const entry of findingMap.values()) {
    totalFindings += 1;
    if (entry.finding.evidenceStatus === 'VERIFIED_FACT') {
      verifiedFactCount += 1;
    }

    const validatorDisagree = entry.challenges.find(
      (c) => c.challengerAgentId === AgentId.EVIDENCE_VALIDATOR && c.stance === 'DISAGREE'
    );
    const agreeCount = entry.challenges.filter((c) => c.stance === 'AGREE').length;
    const disagreeCount = entry.challenges.filter(
      (c) => c.stance === 'DISAGREE' || c.stance === 'PARTIAL_CORRECTION' || c.stance === 'INSUFFICIENT_EVIDENCE'
    ).length;

    if (String(entry.finding.claim || '').includes('[Revised after critique')) {
      entry.status = 'REVISED';
      revisedCount += 1;
    } else if (validatorDisagree) {
      entry.status = 'REJECTED';
      entry.rejectionReason = validatorDisagree.rationale;
      rejectedCount += 1;
    } else if (disagreeCount > agreeCount && disagreeCount > 0) {
      entry.status = 'DISPUTED';
      disputedCount += 1;
    } else {
      entry.status = 'ACCEPTED';
      acceptedCount += 1;
    }
  }

  // 1. Evidence Quality (30%)
  const evidenceQualityScore = totalFindings > 0
    ? Math.min(1, (verifiedFactCount + 0.35 * (totalFindings - verifiedFactCount)) / totalFindings)
    : 0;

  // 2. Logical Correctness (25%)
  const logicalCorrectnessScore = totalFindings > 0
    ? Math.max(0, 1 - (rejectedCount * 0.25 + disputedCount * 0.12))
    : 0;

  // 3. Completeness (20%) — checks diversity of categories/rules covered + low failure rate
  const distinctCategories = new Set(
    Array.from(findingMap.values()).map((e) => e.finding.ruleCode || e.finding.category)
  );
  const categoryScore = Math.min(1, distinctCategories.size / 5);
  const agentHealthScore = agentResponses.length > 0 ? validAgents.length / agentResponses.length : 0;
  const completenessScore = Number((0.6 * categoryScore + 0.4 * agentHealthScore).toFixed(4));

  // 4. Cross-Agent Validation (15%) — structured finding agreement & decision alignment
  const decisionCounts = {};
  for (const a of validAgents) {
    const d = a.data.proposedDecision;
    decisionCounts[d] = (decisionCounts[d] || 0) + 1;
  }
  const sortedDecisions = Object.entries(decisionCounts).sort((a, b) => b[1] - a[1]);
  const majorityDecision = sortedDecisions[0]?.[0] || ComplianceVerdict.INCONCLUSIVE;
  const majorityCount = sortedDecisions[0]?.[1] || 0;
  const decisionAlignment = validAgents.length > 0 ? majorityCount / validAgents.length : 0;
  const findingAgreementRatio = totalFindings > 0 ? (acceptedCount + revisedCount) / totalFindings : 0;
  const crossAgentValidationScore = Number((0.5 * decisionAlignment + 0.5 * findingAgreementRatio).toFixed(4));

  // 5. Relevance (10%)
  const relevantCount = Array.from(findingMap.values()).filter(
    (e) => e.finding.ruleCode || /OCR|PANEL|CALIBRATION|QUALITY|LEGAL|USP|FOOD|INJECTION/i.test(e.finding.category)
  ).length;
  const relevanceScore = totalFindings > 0 ? relevantCount / totalFindings : 0;

  const weightedConsensusScore = Number(
    (
      weights.evidenceQuality * evidenceQualityScore +
      weights.logicalCorrectness * logicalCorrectnessScore +
      weights.completeness * completenessScore +
      weights.crossAgentValidation * crossAgentValidationScore +
      weights.relevance * relevanceScore
    ).toFixed(4)
  );

  const agreementPercentage = Math.round(decisionAlignment * 100);
  const hasHighSeverityDispute = Array.from(findingMap.values()).some(
    (e) => (e.status === 'DISPUTED' || e.status === 'REJECTED') && e.finding.severity === 'HIGH'
  );

  const consensusReached =
    weightedConsensusScore >= threshold &&
    !hasHighSeverityDispute &&
    failedAgents.length === 0;

  return {
    weightedConsensusScore,
    agreementPercentage,
    threshold,
    consensusReached,
    earlyStopRecommended: consensusReached,
    majorityDecision,
    decisionCounts,
    roundsCompleted,
    criteriaBreakdown: {
      evidenceQuality: Number(evidenceQualityScore.toFixed(4)),
      logicalCorrectness: Number(logicalCorrectnessScore.toFixed(4)),
      completeness: completenessScore,
      crossAgentValidation: crossAgentValidationScore,
      relevance: Number(relevanceScore.toFixed(4)),
    },
    findingStats: {
      total: totalFindings,
      accepted: acceptedCount,
      rejected: rejectedCount,
      disputed: disputedCount,
      revised: revisedCount,
    },
    findingLedger: Array.from(findingMap.values()),
  };
}
