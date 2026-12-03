/**
 * critical-reviewer.js — Agent 2: Critical Reviewer
 * Adversarially challenges Primary Analyst conclusions, OCR reliability, glare/blur blindness,
 * prompt injections, and premature NON_COMPLIANT verdicts. Never rubber-stamps findings.
 */

import { AGENT_METADATA, AgentId, ComplianceVerdict } from '../types.js';
import { BaseCouncilAgent } from './base-agent.js';
import { detectPromptInjection } from '../response-validator.js';

export class CriticalReviewerAgent extends BaseCouncilAgent {
  constructor(providerManager) {
    super(AGENT_METADATA[AgentId.CRITICAL_REVIEWER], providerManager);
  }

  async run({ roundNumber, phase, sanitizedInput, peerResponses = [], incomingCritiques = [], ownPrior = null, config, budgetState, signal }) {
    return this.executeRound({
      roundNumber,
      phase,
      sanitizedInput,
      peerResponses,
      incomingCritiques,
      ownPrior,
      config,
      budgetState,
      signal,
      deterministicRunner: ({ phase: p, sanitizedInput: inp, peerResponses: peers, incomingCritiques: crits, ownPrior: prior }) =>
        this._reviewDeterministic({ roundNumber, phase: p, inp, peers, crits, prior }),
    });
  }

  _reviewDeterministic({ roundNumber, phase, inp, peers, crits, prior }) {
    const quality = inp.quality || {};
    const blocks = inp.textBlocks || [];
    const lowConfBlocks = blocks.filter((b) => typeof b.confidence === 'number' && b.confidence < 0.80);
    const inj = detectPromptInjection(inp);

    if (phase === 'INDEPENDENT') {
      const findings = [];
      const counterarguments = [];
      const assumptions = [];

      if (quality.isBlurry || quality.isOverexposed || lowConfBlocks.length > 0) {
        findings.push({
          findingId: 'F-CR-1',
          category: 'OCR_RELIABILITY_RISK',
          ruleCode: null,
          claim: `Image quality or OCR certainty is degraded (blur=${quality.blurScore ?? 'n/a'}, glare=${quality.glarePercentage ?? 'n/a'}%, lowConfBlocks=${lowConfBlocks.length}). Missing text cannot prove statutory absence.`,
          severity: 'HIGH',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: lowConfBlocks.slice(0, 3).map((b) => `"${b.text}" (${b.confidence})`),
        });
        counterarguments.push('Any automated NON_COMPLIANT claim relying on absent fields under blurry/glare conditions is unsafe.');
      }

      if (!inp.allPanelsCovered) {
        findings.push({
          findingId: 'F-CR-2',
          category: 'PANEL_COVERAGE_GAP',
          ruleCode: 'RULE_6_1_A_MANUFACTURER',
          claim: `Inspection covers only ${inp.panelType || 'PDP'} panel (allPanelsCovered=false). Declarations absent here may exist on back or side faces.`,
          severity: 'MEDIUM',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [`panelType=${inp.panelType}`, 'allPanelsCovered=false'],
        });
      }

      if (inj.detected) {
        findings.push({
          findingId: 'F-CR-3',
          category: 'PROMPT_INJECTION_ALERT',
          ruleCode: null,
          claim: `Suspicious instruction-like text detected inside untrusted payload (${inj.matchedCount} pattern matches) and quarantined.`,
          severity: 'HIGH',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: ['Prompt injection guard triggered'],
        });
      }

      if (!inp.fontCalibration?.is_calibrated) {
        findings.push({
          findingId: 'F-CR-4',
          category: 'OPTICAL_CALIBRATION_GAP',
          ruleCode: 'RULE_7_FONT_SIZE',
          claim: 'Optical pixel-to-mm scale is uncalibrated; physical font height under Rule 7 Table-I cannot be asserted automatically.',
          severity: 'MEDIUM',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'EVIDENCE_UNAVAILABLE',
          evidenceRefs: [`calibration_method=${inp.fontCalibration?.calibration_method || 'NONE'}`],
        });
      }

      if (findings.length === 0) {
        findings.push({
          findingId: 'F-CR-1',
          category: 'ADVERSARIAL_AUDIT',
          ruleCode: null,
          claim: 'Critical check found strong OCR clarity, yet single-frame limits and provisional Rule 6(11) caution still apply.',
          severity: 'LOW',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'ASSUMPTION',
          evidenceRefs: [`blocks=${blocks.length}`],
        });
      }

      assumptions.push('Absence of evidence on one image is not conclusive proof of package non-compliance.');

      return {
        proposedDecision: blocks.length === 0 ? ComplianceVerdict.INCONCLUSIVE : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
        findings,
        supportingEvidence: findings.flatMap((f) => f.evidenceRefs).slice(0, 6),
        assumptions,
        agreements: [],
        disagreements: [],
        counterarguments,
        confidenceEstimate: 0.78,
        unresolvedIssues: ['Requires cross-check against deterministic rule evidence and physical panel coverage.'],
      };
    }

    if (phase === 'CRITICISM') {
      const agreements = [];
      const disagreements = [];
      const counterarguments = [];

      for (const peer of peers) {
        if (peer.agentId === this.agentId || !peer.data) continue;
        for (const f of peer.data.findings || []) {
          // Challenge aggressive NON_COMPLIANT on missing MRP/Qty when image is blurry or blocks empty
          if (
            f.verdictImpact === ComplianceVerdict.NON_COMPLIANT &&
            (quality.isBlurry || lowConfBlocks.length >= 2 || blocks.length === 0) &&
            f.evidenceStatus !== 'CONTRADICTION'
          ) {
            disagreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'DISAGREE',
              rationale: `Image degradation (blur=${quality.blurScore}, lowConf=${lowConfBlocks.length}) invalidates treating missing declarations as confirmed violations.`,
              proposedCorrection: 'Mark NEEDS_MANUAL_REVIEW or INCONCLUSIVE and request clearer re-upload.',
            });
            counterarguments.push(`Challenged ${f.findingId} (${peer.agentId}) for ignoring OCR uncertainty.`);
          } else if (
            f.verdictImpact === ComplianceVerdict.NON_COMPLIANT &&
            f.ruleCode === 'RULE_6_1_A_MANUFACTURER' &&
            !inp.allPanelsCovered
          ) {
            disagreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'DISAGREE',
              rationale: 'Single-panel inspection cannot establish manufacturer absence across back/side panels.',
              proposedCorrection: 'Use NOT_DETECTED_ON_UPLOADED_PANEL -> NEEDS_MANUAL_REVIEW.',
            });
          } else if (f.verdictImpact === ComplianceVerdict.COMPLIANT && f.ruleCode === 'RULE_6_11_USP') {
            disagreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'DISAGREE',
              rationale: 'Rule 6(11) USP is marked PROVISIONAL pending gazette exemption verification.',
              proposedCorrection: 'Enforce provisional guard -> NEEDS_MANUAL_REVIEW.',
            });
          } else if (f.verdictImpact === ComplianceVerdict.NON_COMPLIANT && f.ruleCode === 'RULE_6_1_E_MRP' && inp.declarations?.mrp && !inp.declarations.mrp.normalizedValue?.inclTaxes) {
            agreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'AGREE',
              rationale: 'Explicit MRP text was read clearly without the mandatory inclusive-of-all-taxes statement.',
              proposedCorrection: null,
            });
          }
        }
      }

      return {
        ...prior.data,
        roundNumber,
        agreements: agreements.slice(0, 8),
        disagreements: disagreements.slice(0, 8),
        counterarguments: counterarguments.length ? counterarguments : ['Verified peer assumptions against failure modes.'],
      };
    }

    // REVISION
    const verifiedNoEvidence = crits.some((c) => c.stance === 'AGREE');
    const clearViolationConfirmed =
      !quality.isBlurry &&
      blocks.length > 0 &&
      (inp.declarations?.mrp && inp.declarations.mrp.normalizedValue?.inclTaxes === false);

    return {
      ...(prior?.data || {}),
      roundNumber,
      proposedDecision: blocks.length === 0
        ? ComplianceVerdict.INCONCLUSIVE
        : clearViolationConfirmed
        ? ComplianceVerdict.NON_COMPLIANT
        : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
      counterarguments: verifiedNoEvidence
        ? ['Retained quality caveats while acknowledging corroborated declaration violations.']
        : ['Maintained skeptical posture on incomplete evidence.'],
    };
  }
}
