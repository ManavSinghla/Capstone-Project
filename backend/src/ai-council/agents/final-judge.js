/**
 * final-judge.js — Agent 5: Final Decision Judge
 * Reviews complete multi-round transcript, objections, revisions, and Evidence Validator findings.
 * Rejects unsupported majority votes when stronger legal/OCR evidence contradicts them.
 * Returns INCONCLUSIVE when evidence is insufficient rather than forcing agreement.
 */

import { AGENT_METADATA, AgentId, ComplianceVerdict } from '../types.js';
import { BaseCouncilAgent } from './base-agent.js';

export class FinalDecisionJudgeAgent extends BaseCouncilAgent {
  constructor(providerManager) {
    super(AGENT_METADATA[AgentId.FINAL_DECISION_JUDGE], providerManager);
  }

  async adjudicate({ sanitizedInput, peerResponses, consensusSummary, config, budgetState, signal }) {
    return this.executeRound({
      roundNumber: (consensusSummary?.roundsCompleted || 4) + 1,
      phase: 'ADJUDICATION',
      sanitizedInput,
      peerResponses,
      consensusSummary,
      config,
      budgetState,
      signal,
      deterministicRunner: ({ sanitizedInput: inp, peerResponses: peers, consensusSummary: cons }) =>
        this._adjudicateDeterministic({ inp, peers, cons }),
    });
  }

  _adjudicateDeterministic({ inp, peers, cons }) {
    const validPeers = peers.filter((p) => p.ok && p.data);
    const failedAgents = peers.filter((p) => !p.ok);
    const validator = validPeers.find((p) => p.agentId === AgentId.EVIDENCE_VALIDATOR);
    const reviewer = validPeers.find((p) => p.agentId === AgentId.CRITICAL_REVIEWER);

    const blocks = inp.textBlocks || [];
    const hasDecls = Object.keys(inp.declarations || {}).length > 0;

    // 1. Insufficient evidence gate
    if ((!hasDecls && blocks.length === 0) || validPeers.length === 0) {
      return {
        finalDecision: ComplianceVerdict.INCONCLUSIVE,
        decisionJustification:
          'Evidence is insufficient to adjudicate compliance: no readable OCR blocks or declarations were validated, or too many council agents failed.',
        verifiedFindings: [],
        rejectedFindings: [],
        importantDisagreements: failedAgents.map((a) => `${a.agentName} failed: ${a.error}`),
        supportingEvidence: [],
        recommendedActions: [
          'Capture a sharp, well-lit image of the commodity label and retry inspection.',
          'Provide declarations manually via HITL editor if image upload is unavailable.',
        ],
        remainingUncertainties: ['Zero verifiable label evidence available.'],
        estimatedConfidence: 0.15,
        isInconclusive: true,
      };
    }

    // 2. Gather verified vs rejected findings from consensus tracker
    const verifiedFindings = [];
    const rejectedFindings = [];
    const allDisagreements = [];

    for (const f of cons?.findingLedger || []) {
      if (f.status === 'REJECTED') {
        rejectedFindings.push({
          findingId: f.findingId,
          authorAgentId: f.authorAgentId,
          reason: f.rejectionReason || 'Contradicted by statutory rule verification or degraded evidence.',
        });
      } else {
        verifiedFindings.push(f.finding);
      }
      if (f.challenges?.some((c) => c.stance === 'DISAGREE' || c.stance === 'PARTIAL_CORRECTION')) {
        const ch = f.challenges.find((c) => c.stance === 'DISAGREE' || c.stance === 'PARTIAL_CORRECTION');
        allDisagreements.push(`${f.findingId} (${f.authorAgentId} vs ${ch.challengerAgentId}): ${ch.rationale}`);
      }
    }

    // 3. Reject unsupported majority: Evidence Validator + Critical Reviewer safeguards take precedence over blind voting
    let finalDecision = validator?.data?.proposedDecision || cons?.majorityDecision || ComplianceVerdict.NEEDS_MANUAL_REVIEW;
    let rejectionNote = '';

    const majorityDecision = cons?.majorityDecision;
    if (majorityDecision === ComplianceVerdict.COMPLIANT && validator?.data?.proposedDecision !== ComplianceVerdict.COMPLIANT) {
      finalDecision = validator?.data?.proposedDecision || ComplianceVerdict.NEEDS_MANUAL_REVIEW;
      rejectionNote = ' Overruled optimistic majority COMPLIANT vote because unresolved statutory rules (e.g. provisional Rule 6(11) or uncalibrated Rule 7) remain.';
    }

    if (
      majorityDecision === ComplianceVerdict.NON_COMPLIANT &&
      validator?.data?.proposedDecision !== ComplianceVerdict.NON_COMPLIANT &&
      reviewer?.data?.findings?.some((f) => f.category === 'OCR_RELIABILITY_RISK' || f.category === 'PANEL_COVERAGE_GAP')
    ) {
      finalDecision = ComplianceVerdict.NEEDS_MANUAL_REVIEW;
      rejectionNote = ' Overruled unsupported NON_COMPLIANT claim due to OCR blur/low-confidence or incomplete single-panel coverage.';
    }

    const activeViolations = (validator?.data?.findings || []).filter((f) => f.verdictImpact === ComplianceVerdict.NON_COMPLIANT);
    const reviewItems = (validator?.data?.findings || []).filter((f) => f.verdictImpact === ComplianceVerdict.NEEDS_MANUAL_REVIEW);

    const recommendedActions = [];
    if (activeViolations.length > 0) {
      for (const v of activeViolations) {
        recommendedActions.push(`Rectify verified breach (${v.ruleCode || v.category}): ${v.claim}`);
      }
    }
    if (!inp.allPanelsCovered) {
      recommendedActions.push('Upload back and side packaging panels so manufacturer/origin declarations are verified across the full package.');
    }
    if (!inp.fontCalibration?.is_calibrated) {
      recommendedActions.push('Place a 20 mm ArUco fiducial marker or full contrasting package silhouette to calibrate Rule 7 physical font height in mm.');
    }
    if (reviewItems.length > 0 && recommendedActions.length === 0) {
      recommendedActions.push('Complete Human-in-the-Loop inspector verification for fields marked NEEDS_REVIEW.');
    }

    const remainingUncertainties = Array.from(
      new Set([
        ...failedAgents.map((a) => `Incomplete agent input (${a.agentName}): ${a.error}`),
        ...validPeers.flatMap((p) => p.data.unresolvedIssues || []),
      ])
    ).slice(0, 10);

    const supportingEvidence = Array.from(
      new Set(validPeers.flatMap((p) => p.data.supportingEvidence || []))
    ).slice(0, 10);

    const isInconclusive = finalDecision === ComplianceVerdict.INCONCLUSIVE;
    const confidence = Number(
      Math.max(
        0.15,
        Math.min(
          0.96,
          (cons?.weightedConsensusScore || 0.75) - (failedAgents.length * 0.12) - (inp.quality?.isBlurry ? 0.10 : 0)
        )
      ).toFixed(4)
    );

    const justification =
      `Final verdict is ${finalDecision} following ${cons?.roundsCompleted || 4} structured debate rounds across ${validPeers.length} active specialist agents.` +
      (activeViolations.length > 0
        ? ` ${activeViolations.length} statutory non-compliance finding(s) were verified against authoritative LM(PC) rules.`
        : ` No verified statutory violations were confirmed across active rules; ${reviewItems.length} item(s) remain flagged for human review.`) +
      rejectionNote +
      (failedAgents.length > 0 ? ` Note: ${failedAgents.length} agent(s) failed gracefully and analysis is marked partially incomplete.` : '');

    return {
      finalDecision,
      decisionJustification: justification,
      verifiedFindings: verifiedFindings.slice(0, 20),
      rejectedFindings: rejectedFindings.slice(0, 10),
      importantDisagreements: allDisagreements.slice(0, 10),
      supportingEvidence,
      recommendedActions: recommendedActions.length ? recommendedActions : ['Archive signed inspection audit memo.'],
      remainingUncertainties,
      estimatedConfidence: confidence,
      isInconclusive,
    };
  }
}
