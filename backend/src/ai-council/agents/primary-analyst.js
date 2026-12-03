/**
 * primary-analyst.js — Agent 1: Primary Analyst
 * Performs independent extraction analysis, rule-level pattern recognition, and baseline verdict.
 */

import { AGENT_METADATA, AgentId, ComplianceVerdict } from '../types.js';
import { BaseCouncilAgent } from './base-agent.js';

export class PrimaryAnalystAgent extends BaseCouncilAgent {
  constructor(providerManager) {
    super(AGENT_METADATA[AgentId.PRIMARY_ANALYST], providerManager);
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
        this._analyzeDeterministic({ roundNumber, phase: p, inp, peers, crits, prior }),
    });
  }

  _analyzeDeterministic({ roundNumber, phase, inp, peers, crits, prior }) {
    const decls = inp.declarations || {};
    const evals = inp.evaluations || [];
    const blocks = inp.textBlocks || [];

    if (phase === 'INDEPENDENT') {
      const findings = [];
      const supportingEvidence = [];
      const assumptions = [];
      const unresolvedIssues = [];

      if (blocks.length === 0 && Object.keys(decls).length === 0) {
        findings.push({
          findingId: 'F-PA-1',
          category: 'INPUT_COMPLETENESS',
          ruleCode: null,
          claim: 'No OCR text blocks or declarations are present in the input payload.',
          severity: 'HIGH',
          verdictImpact: ComplianceVerdict.INCONCLUSIVE,
          evidenceStatus: 'EVIDENCE_UNAVAILABLE',
          evidenceRefs: ['textBlocks: 0', 'declarations: 0'],
        });
        return {
          proposedDecision: ComplianceVerdict.INCONCLUSIVE,
          findings,
          supportingEvidence: ['No readable label text detected.'],
          assumptions: ['Cannot evaluate LM(PC) rules without OCR tokens or manual declarations.'],
          agreements: [],
          disagreements: [],
          counterarguments: [],
          confidenceEstimate: 0.25,
          unresolvedIssues: ['Missing label OCR text and manual declarations.'],
        };
      }

      // Check MRP
      if (decls.mrp) {
        const incl = Boolean(decls.mrp.normalizedValue?.inclTaxes);
        findings.push({
          findingId: 'F-PA-1',
          category: 'MRP_DECLARATION',
          ruleCode: 'RULE_6_1_E_MRP',
          claim: incl
            ? `MRP detected ("${decls.mrp.rawText}") with inclusive-of-all-taxes phrase.`
            : `MRP detected ("${decls.mrp.rawText}") WITHOUT mandatory "inclusive of all taxes" phrase.`,
          severity: incl ? 'INFO' : 'HIGH',
          verdictImpact: incl ? ComplianceVerdict.COMPLIANT : ComplianceVerdict.NON_COMPLIANT,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [decls.mrp.rawText || 'mrp'],
        });
        supportingEvidence.push(`MRP rawText="${decls.mrp.rawText}" (conf=${decls.mrp.confidence})`);
      } else {
        findings.push({
          findingId: 'F-PA-1',
          category: 'MRP_DECLARATION',
          ruleCode: 'RULE_6_1_E_MRP',
          claim: 'No MRP declaration identified in extracted declarations.',
          severity: 'HIGH',
          verdictImpact: ComplianceVerdict.NON_COMPLIANT,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [`Evaluated ${blocks.length} OCR blocks`],
        });
      }

      // Check Net Quantity
      if (decls.net_quantity) {
        const std = decls.net_quantity.normalizedValue?.isStandardUnit !== false;
        findings.push({
          findingId: 'F-PA-2',
          category: 'NET_QUANTITY',
          ruleCode: 'RULE_6_1_C_NET_QUANTITY',
          claim: std
            ? `Standard metric net quantity detected: ${decls.net_quantity.normalizedValue?.magnitude} ${decls.net_quantity.normalizedValue?.unit}.`
            : `Non-standard net quantity unit detected: ${decls.net_quantity.normalizedValue?.unit}.`,
          severity: std ? 'INFO' : 'HIGH',
          verdictImpact: std ? ComplianceVerdict.COMPLIANT : ComplianceVerdict.NON_COMPLIANT,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [decls.net_quantity.rawText || 'net_quantity'],
        });
      } else {
        findings.push({
          findingId: 'F-PA-2',
          category: 'NET_QUANTITY',
          ruleCode: 'RULE_6_1_C_NET_QUANTITY',
          claim: 'Net quantity declaration not detected on uploaded label.',
          severity: 'HIGH',
          verdictImpact: ComplianceVerdict.NON_COMPLIANT,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [`Evaluated ${blocks.length} OCR blocks`],
        });
      }

      // Check Manufacturer
      if (decls.manufacturer) {
        const hasPin = Boolean(decls.manufacturer.normalizedValue?.pincode);
        findings.push({
          findingId: 'F-PA-3',
          category: 'MANUFACTURER',
          ruleCode: 'RULE_6_1_A_MANUFACTURER',
          claim: hasPin
            ? `Manufacturer/packer detected with PIN ${decls.manufacturer.normalizedValue.pincode}.`
            : 'Manufacturer text detected without a 6-digit Indian postal PIN code.',
          severity: hasPin ? 'INFO' : 'MEDIUM',
          verdictImpact: hasPin ? ComplianceVerdict.COMPLIANT : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [decls.manufacturer.rawText || 'manufacturer'],
        });
      } else {
        findings.push({
          findingId: 'F-PA-3',
          category: 'MANUFACTURER',
          ruleCode: 'RULE_6_1_A_MANUFACTURER',
          claim: 'Manufacturer/packer details not detected on uploaded panel.',
          severity: 'MEDIUM',
          verdictImpact: inp.allPanelsCovered ? ComplianceVerdict.NON_COMPLIANT : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: inp.allPanelsCovered ? 'VERIFIED_FACT' : 'ASSUMPTION',
          evidenceRefs: [`panelType=${inp.panelType}, allPanelsCovered=${inp.allPanelsCovered}`],
        });
        if (!inp.allPanelsCovered) {
          assumptions.push('Only a single panel may have been uploaded; manufacturer details could exist on back/side panels.');
        }
      }

      const failedEval = evals.some((e) => e.status === 'NON_COMPLIANT');
      const reviewEval = evals.some((e) => e.status === 'NEEDS_REVIEW');
      const hasFailFinding = findings.some((f) => f.verdictImpact === ComplianceVerdict.NON_COMPLIANT);
      const proposedDecision = (failedEval || hasFailFinding)
        ? ComplianceVerdict.NON_COMPLIANT
        : reviewEval || findings.some((f) => f.verdictImpact === ComplianceVerdict.NEEDS_MANUAL_REVIEW)
        ? ComplianceVerdict.NEEDS_MANUAL_REVIEW
        : ComplianceVerdict.COMPLIANT;

      if (inp.quality?.isBlurry) unresolvedIssues.push(`Image blur score low (${inp.quality.blurScore}).`);
      if (!inp.fontCalibration?.is_calibrated) unresolvedIssues.push('Rule 7 physical font height is uncalibrated.');

      return {
        proposedDecision,
        findings,
        supportingEvidence,
        assumptions: assumptions.length ? assumptions : ['Evaluated against extracted declarations and active rule catalog.'],
        agreements: [],
        disagreements: [],
        counterarguments: [],
        confidenceEstimate: Number((inp.quality?.isBlurry ? 0.62 : 0.82).toFixed(2)),
        unresolvedIssues,
      };
    }

    if (phase === 'CRITICISM') {
      const agreements = [];
      const disagreements = [];
      for (const peer of peers) {
        if (peer.agentId === this.agentId || !peer.data) continue;
        for (const f of peer.data.findings || []) {
          if (f.verdictImpact === ComplianceVerdict.NON_COMPLIANT && f.evidenceStatus === 'ASSUMPTION') {
            disagreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'DISAGREE',
              rationale: 'Cannot assert NON_COMPLIANT solely from an unverified assumption.',
              proposedCorrection: 'Downgrade to NEEDS_MANUAL_REVIEW until physical or multi-panel evidence is confirmed.',
            });
          } else if (f.evidenceStatus === 'VERIFIED_FACT') {
            agreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'AGREE',
              rationale: `Finding ${f.findingId} aligns with direct extracted label evidence.`,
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
      };
    }

    // REVISION phase
    const updatedFindings = (prior?.data?.findings || []).map((f) => {
      const strongChallenge = crits.find(
        (c) => c.targetFindingId === f.findingId && (c.stance === 'DISAGREE' || c.stance === 'PARTIAL_CORRECTION' || c.stance === 'INSUFFICIENT_EVIDENCE')
      );
      if (strongChallenge && f.verdictImpact === ComplianceVerdict.NON_COMPLIANT && (inp.quality?.isBlurry || !inp.allPanelsCovered && f.ruleCode === 'RULE_6_1_A_MANUFACTURER')) {
        return {
          ...f,
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'ASSUMPTION',
          claim: `${f.claim} [Revised after critique ${strongChallenge.targetAgentId}: routed to manual review]`,
        };
      }
      return f;
    });

    const hasFail = updatedFindings.some((f) => f.verdictImpact === ComplianceVerdict.NON_COMPLIANT);
    const hasReview = updatedFindings.some((f) => f.verdictImpact === ComplianceVerdict.NEEDS_MANUAL_REVIEW);
    const revisedDecision = updatedFindings.some((f) => f.verdictImpact === ComplianceVerdict.INCONCLUSIVE)
      ? ComplianceVerdict.INCONCLUSIVE
      : hasFail
      ? ComplianceVerdict.NON_COMPLIANT
      : hasReview
      ? ComplianceVerdict.NEEDS_MANUAL_REVIEW
      : ComplianceVerdict.COMPLIANT;

    return {
      ...(prior?.data || {}),
      roundNumber,
      proposedDecision: revisedDecision,
      findings: updatedFindings,
      counterarguments: crits.map((c) => `Addressed ${c.targetFindingId}: ${c.rationale}`).slice(0, 6),
    };
  }
}
