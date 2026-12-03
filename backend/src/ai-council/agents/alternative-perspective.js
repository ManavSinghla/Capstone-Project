/**
 * alternative-perspective.js — Agent 3: Alternative Perspective Agent
 * Examines regulatory applicability exceptions (Food/FSSAI Explanation III, domestic vs imported origin),
 * ML-hybrid recovery beyond regex, and cross-declaration consistency (USP arithmetic & date logic).
 */

import { AGENT_METADATA, AgentId, ComplianceVerdict } from '../types.js';
import { BaseCouncilAgent } from './base-agent.js';

export class AlternativePerspectiveAgent extends BaseCouncilAgent {
  constructor(providerManager) {
    super(AGENT_METADATA[AgentId.ALTERNATIVE_PERSPECTIVE], providerManager);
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
        this._altDeterministic({ roundNumber, phase: p, inp, peers, crits, prior }),
    });
  }

  _altDeterministic({ roundNumber, phase, inp, peers, crits, prior }) {
    const decls = inp.declarations || {};
    const blocks = inp.textBlocks || [];

    if (phase === 'INDEPENDENT') {
      const findings = [];
      const supportingEvidence = [];
      const assumptions = [];

      // 1. Cross-field USP mathematical consistency check (alternative quantitative angle)
      if (decls.mrp?.normalizedValue?.amount && decls.net_quantity?.normalizedValue?.magnitude && decls.unit_sale_price?.normalizedValue?.amount) {
        const mrpAmt = decls.mrp.normalizedValue.amount;
        const qty = decls.net_quantity.normalizedValue.magnitude;
        const unit = String(decls.net_quantity.normalizedValue.unit || '').toLowerCase();
        const uspAmt = decls.unit_sale_price.normalizedValue.amount;
        const uspUnit = String(decls.unit_sale_price.normalizedValue.baseUnit || '').toLowerCase();

        if (unit === uspUnit && qty > 0) {
          const expectedUsp = mrpAmt / qty;
          const diff = Math.abs(expectedUsp - uspAmt);
          findings.push({
            findingId: 'F-AP-1',
            category: 'CROSS_FIELD_USP_MATH',
            ruleCode: 'RULE_6_11_USP',
            claim: diff <= 0.05
              ? `Arithmetic cross-check confirms MRP (${mrpAmt}) / Net Qty (${qty}${unit}) = ₹${expectedUsp.toFixed(2)}/${unit} matches declared USP ₹${uspAmt}.`
              : `Arithmetic discrepancy: MRP (${mrpAmt}) / Net Qty (${qty}${unit}) implies ₹${expectedUsp.toFixed(2)}/${unit}, differing from declared USP ₹${uspAmt}.`,
            severity: diff <= 0.05 ? 'INFO' : 'MEDIUM',
            verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW, // Provisional under Rule 6(11)
            evidenceStatus: 'VERIFIED_FACT',
            evidenceRefs: [`MRP=${mrpAmt}`, `Qty=${qty}${unit}`, `USP=${uspAmt}/${uspUnit}`],
          });
        }
      }

      // 2. ML-Hybrid Field Recovery Audit
      const mlRecovered = Object.entries(decls).filter(([, v]) => v?.extractionSource === 'ML_HYBRID');
      if (mlRecovered.length > 0) {
        findings.push({
          findingId: 'F-AP-2',
          category: 'NEURO_SYMBOLIC_RECOVERY',
          ruleCode: null,
          claim: `ML semantic classifier recovered ${mlRecovered.length} declaration(s) omitted by strict regexes (${mlRecovered.map(([k]) => k).join(', ')}). Requires human confirmation because keyword prefixes were absent.`,
          severity: 'MEDIUM',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: mlRecovered.map(([k, v]) => `${k}: conf=${v.mlConfidence ?? v.confidence}`),
        });
      }

      // 3. FSSAI / Food Article Explanation III & Category Nuance
      const hasFssaiText = blocks.some((b) => /fssai|lic\.?\s*no/i.test(b.text || ''));
      if (hasFssaiText || String(inp.productCategory).toUpperCase() === 'FOOD_FSSAI') {
        findings.push({
          findingId: 'F-AP-3',
          category: 'FOOD_CATEGORY_EXEMPTION',
          ruleCode: 'RULE_6_1_A_MANUFACTURER',
          claim: 'Food/FSSAI context detected on label. Rule 6(1)(a) Explanation III requires checking FSSAI Food Safety labelling applicability rather than treating LM(PC) manufacturer rules identically to non-food packages.',
          severity: 'MEDIUM',
          verdictImpact: ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: blocks.filter((b) => /fssai/i.test(b.text || '')).map((b) => b.text),
        });
      }

      // 4. Imported vs Domestic Origin Ambiguity
      if (!decls.country_of_origin && decls.manufacturer?.normalizedValue?.role === 'importer') {
        findings.push({
          findingId: 'F-AP-4',
          category: 'IMPORTED_ORIGIN_REQUIREMENT',
          ruleCode: 'RULE_6_1_AA_ORIGIN',
          claim: 'Package declares an Importer without Country of Origin, triggering mandatory Rule 6(1)(aa) verification.',
          severity: 'HIGH',
          verdictImpact: ComplianceVerdict.NON_COMPLIANT,
          evidenceStatus: 'VERIFIED_FACT',
          evidenceRefs: [decls.manufacturer.rawText || 'importer'],
        });
      }

      if (findings.length === 0) {
        findings.push({
          findingId: 'F-AP-1',
          category: 'EDGE_CASE_REVIEW',
          ruleCode: null,
          claim: `Alternative review evaluated ${blocks.length} OCR blocks for cross-field math, ML recovery, and category exemptions.`,
          severity: 'INFO',
          verdictImpact: blocks.length === 0 ? ComplianceVerdict.INCONCLUSIVE : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
          evidenceStatus: blocks.length === 0 ? 'EVIDENCE_UNAVAILABLE' : 'ASSUMPTION',
          evidenceRefs: [`productCategory=${inp.productCategory}`],
        });
      }

      supportingEvidence.push(...findings.flatMap((f) => f.evidenceRefs).slice(0, 6));
      assumptions.push('Applicable exemptions and package category profiles must be confirmed before final enforcement.');

      const hasFail = findings.some((f) => f.verdictImpact === ComplianceVerdict.NON_COMPLIANT);
      return {
        proposedDecision: blocks.length === 0
          ? ComplianceVerdict.INCONCLUSIVE
          : hasFail
          ? ComplianceVerdict.NON_COMPLIANT
          : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
        findings,
        supportingEvidence,
        assumptions,
        agreements: [],
        disagreements: [],
        counterarguments: ['Regulatory applicability differs across retail, food/FSSAI, imported, and e-commerce packages.'],
        confidenceEstimate: 0.76,
        unresolvedIssues: [],
      };
    }

    if (phase === 'CRITICISM') {
      const agreements = [];
      const disagreements = [];
      for (const peer of peers) {
        if (peer.agentId === this.agentId || !peer.data) continue;
        for (const f of peer.data.findings || []) {
          if (f.ruleCode === 'RULE_6_1_A_MANUFACTURER' && (String(inp.productCategory).toUpperCase() === 'FOOD_FSSAI' || blocks.some((b) => /fssai/i.test(b.text || '')))) {
            disagreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'PARTIAL_CORRECTION',
              rationale: 'Food product signals (FSSAI) require evaluating Rule 6(1)(a) Explanation III rather than applying generic non-food enforcement.',
              proposedCorrection: 'Route manufacturer check under Food/FSSAI review policy.',
            });
          } else if (f.evidenceStatus === 'VERIFIED_FACT') {
            agreements.push({
              targetFindingId: f.findingId,
              targetAgentId: peer.agentId,
              stance: 'AGREE',
              rationale: `Alternative analysis concurs with ${f.findingId} based on label evidence.`,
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

    // REVISION
    const hasConfirmedImporterFailure = (prior?.data?.findings || []).some(
      (f) => f.ruleCode === 'RULE_6_1_AA_ORIGIN' && f.verdictImpact === ComplianceVerdict.NON_COMPLIANT
    );
    return {
      ...(prior?.data || {}),
      roundNumber,
      proposedDecision: blocks.length === 0
        ? ComplianceVerdict.INCONCLUSIVE
        : hasConfirmedImporterFailure
        ? ComplianceVerdict.NON_COMPLIANT
        : ComplianceVerdict.NEEDS_MANUAL_REVIEW,
      counterarguments: crits.map((c) => `Considered peer feedback (${c.targetFindingId}): ${c.rationale}`).slice(0, 5),
    };
  }
}
