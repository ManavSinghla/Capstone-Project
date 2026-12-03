/**
 * evidence-validator.js — Agent 4: Evidence and Validation Agent
 * Ground-truth validator executing the authoritative Compliance Engine and cross-checking
 * every peer claim against actual database/rule definitions and image telemetry.
 * Never fabricates evidence or citations.
 */

import { AGENT_METADATA, AgentId, ComplianceVerdict } from '../types.js';
import { BaseCouncilAgent } from './base-agent.js';
import { runComplianceCheck } from '../../compliance-engine/index.js';
import { DEFAULT_RULES } from '../../compliance-engine/default-rules.js';

export class EvidenceValidatorAgent extends BaseCouncilAgent {
  constructor(providerManager) {
    super(AGENT_METADATA[AgentId.EVIDENCE_VALIDATOR], providerManager);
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
        this._validateDeterministic({ roundNumber, phase: p, inp, peers, crits, prior }),
    });
  }

  _validateDeterministic({ roundNumber, phase, inp, peers, crits, prior }) {
    const hasDecls = Object.keys(inp.declarations || {}).length > 0;
    const hasBlocks = (inp.textBlocks || []).length > 0;

    if (!hasDecls && !hasBlocks) {
      return {
        proposedDecision: ComplianceVerdict.INCONCLUSIVE,
        findings: [
          {
            findingId: 'F-EV-1',
            category: 'EVIDENCE_SUFFICIENCY',
            ruleCode: null,
            claim: 'Validation blocked: zero extracted declarations and zero OCR text blocks available.',
            severity: 'HIGH',
            verdictImpact: ComplianceVerdict.INCONCLUSIVE,
            evidenceStatus: 'EVIDENCE_UNAVAILABLE',
            evidenceRefs: ['declarations=0', 'textBlocks=0'],
          },
        ],
        supportingEvidence: ['No source evidence present to verify statutory rules.'],
        assumptions: [],
        agreements: [],
        disagreements: [],
        counterarguments: ['Cannot emit COMPLIANT or NON_COMPLIANT without measurable label evidence.'],
        confidenceEstimate: 0.95,
        unresolvedIssues: ['Provide valid OCR textBlocks or label declarations.'],
      };
    }

    const rawCheck = runComplianceCheck({
      declarations: hasDecls ? inp.declarations : undefined,
      textBlocks: !hasDecls ? inp.textBlocks : undefined,
      pdpAreaSqCm: inp.pdpAreaSqCm,
      ruleVersions: DEFAULT_RULES,
      context: {
        minObservedFontHeightMm: inp.fontCalibration?.is_calibrated
          ? inp.fontCalibration.min_statutory_font_mm
          : null,
        fontCalibration: inp.fontCalibration || null,
        panelType: inp.panelType || 'PDP',
        allPanelsCovered: Boolean(inp.allPanelsCovered),
        productCategory: inp.productCategory,
      },
    });

    // Evidentiary gate: when OCR image quality is degraded (blur/glare/low confidence) OR only one panel
    // was uploaded (allPanelsCovered=false), an ABSENT text block (!ev.evidenceSnippet) cannot legally prove
    // non-compliance — downgrade absent-only NON_COMPLIANT to NEEDS_REVIEW so blurry/single-panel traps are safe.
    const quality = inp.quality || {};
    const blocks = inp.textBlocks || [];
    const lowConfCount = blocks.filter((b) => typeof b.confidence === 'number' && b.confidence < 0.75).length;
    const degradedOcr = Boolean(quality.isBlurry || quality.isOverexposed || (blocks.length > 0 && lowConfCount === blocks.length));

    const guardedEvals = rawCheck.evaluations.map((ev) => {
      if (ev.status === 'NON_COMPLIANT' && !ev.evidenceSnippet && (degradedOcr || !inp.allPanelsCovered)) {
        return {
          ...ev,
          status: 'NEEDS_REVIEW',
          explanation: `${ev.explanation} [Downgraded to NEEDS_REVIEW: cannot assert statutory omission solely from ${degradedOcr ? 'blurry/low-confidence OCR' : 'single-panel upload'} without full clear panel capture.]`,
        };
      }
      return ev;
    });

    const overallStatus = guardedEvals.some((e) => e.status === 'NON_COMPLIANT')
      ? 'NON_COMPLIANT'
      : guardedEvals.some((e) => e.status === 'NEEDS_REVIEW')
      ? 'NEEDS_REVIEW'
      : 'COMPLIANT';

    const authCheck = { ...rawCheck, evaluations: guardedEvals, overallStatus };

    if (phase === 'INDEPENDENT') {
      const findings = authCheck.evaluations.map((ev, idx) => ({
        findingId: `F-EV-${idx + 1}`,
        category: 'DETERMINISTIC_RULE_CHECK',
        ruleCode: ev.ruleCode,
        claim: `${ev.ruleCode} -> ${ev.status}: ${ev.explanation}`,
        severity: ev.status === 'NON_COMPLIANT' ? 'HIGH' : ev.status === 'NEEDS_REVIEW' ? 'MEDIUM' : 'INFO',
        verdictImpact: ev.status === 'NON_COMPLIANT'
          ? ComplianceVerdict.NON_COMPLIANT
          : ev.status === 'NEEDS_REVIEW'
          ? ComplianceVerdict.NEEDS_MANUAL_REVIEW
          : ComplianceVerdict.COMPLIANT,
        evidenceStatus: ev.evidenceSnippet ? 'VERIFIED_FACT' : (ev.status === 'NEEDS_REVIEW' ? 'EVIDENCE_UNAVAILABLE' : 'VERIFIED_FACT'),
        evidenceRefs: ev.evidenceSnippet ? [ev.evidenceSnippet, ev.legalCitation || ev.ruleCode] : [ev.legalCitation || ev.ruleCode],
      }));

      const mappedDecision = authCheck.overallStatus === 'NON_COMPLIANT'
        ? ComplianceVerdict.NON_COMPLIANT
        : authCheck.overallStatus === 'NEEDS_REVIEW'
        ? ComplianceVerdict.NEEDS_MANUAL_REVIEW
        : ComplianceVerdict.COMPLIANT;

      return {
        proposedDecision: mappedDecision,
        findings,
        supportingEvidence: findings.filter((f) => f.evidenceStatus === 'VERIFIED_FACT').map((f) => f.claim).slice(0, 8),
        assumptions: [],
        agreements: [],
        disagreements: [],
        counterarguments: [],
        confidenceEstimate: 0.94,
        unresolvedIssues: authCheck.evaluations
          .filter((e) => e.status === 'NEEDS_REVIEW')
          .map((e) => `${e.ruleCode}: requires human/calibration review`),
      };
    }

    if (phase === 'CRITICISM') {
      const agreements = [];
      const disagreements = [];
      const evalByCode = Object.fromEntries(authCheck.evaluations.map((e) => [e.ruleCode, e]));

      for (const peer of peers) {
        if (peer.agentId === this.agentId || !peer.data) continue;
        for (const f of peer.data.findings || []) {
          if (!f.ruleCode || !evalByCode[f.ruleCode]) {
            agreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: f.evidenceStatus === 'VERIFIED_FACT' ? 'AGREE' : 'PARTIAL_CORRECTION',
              rationale: 'Contextual finding noted alongside deterministic rule ledger.',
              proposedCorrection: null,
            });
            continue;
          }

          const authEv = evalByCode[f.ruleCode];
          const authImpact = authEv.status === 'NON_COMPLIANT'
            ? ComplianceVerdict.NON_COMPLIANT
            : authEv.status === 'NEEDS_REVIEW'
            ? ComplianceVerdict.NEEDS_MANUAL_REVIEW
            : ComplianceVerdict.COMPLIANT;

          if (f.verdictImpact !== authImpact) {
            disagreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'DISAGREE',
              rationale: `Authoritative ${f.ruleCode} evaluator gives ${authImpact} (${authEv.explanation}), contradicting ${f.verdictImpact}.`,
              proposedCorrection: `Align ${f.findingId} with authoritative verdict ${authImpact}.`,
            });
          } else {
            agreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'AGREE',
              rationale: `Validated against authoritative rule ${f.ruleCode} (${authEv.legalCitation}).`,
              proposedCorrection: null,
            });
          }
        }
      }

      return {
        ...prior.data,
        roundNumber,
        agreements: agreements.slice(0, 12),
        disagreements: disagreements.slice(0, 12),
      };
    }

    // REVISION
    const mappedDecision = authCheck.overallStatus === 'NON_COMPLIANT'
      ? ComplianceVerdict.NON_COMPLIANT
      : authCheck.overallStatus === 'NEEDS_REVIEW'
      ? ComplianceVerdict.NEEDS_MANUAL_REVIEW
      : ComplianceVerdict.COMPLIANT;

    return {
      ...(prior?.data || {}),
      roundNumber,
      proposedDecision: mappedDecision,
      counterarguments: crits.map((c) => `Validated ${c.targetFindingId}: ${c.rationale}`).slice(0, 5),
    };
  }
}
