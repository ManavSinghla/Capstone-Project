/**
 * types.js — Shared constants, role definitions, modes & configurable defaults for AI Council
 */

export const AgentId = Object.freeze({
  PRIMARY_ANALYST: 'primary_analyst',
  CRITICAL_REVIEWER: 'critical_reviewer',
  ALTERNATIVE_PERSPECTIVE: 'alternative_perspective',
  EVIDENCE_VALIDATOR: 'evidence_validator',
  FINAL_DECISION_JUDGE: 'final_decision_judge',
});

export const SPECIALIST_AGENT_IDS = Object.freeze([
  AgentId.PRIMARY_ANALYST,
  AgentId.CRITICAL_REVIEWER,
  AgentId.ALTERNATIVE_PERSPECTIVE,
  AgentId.EVIDENCE_VALIDATOR,
]);

export const CouncilMode = Object.freeze({
  QUICK: 'QUICK',
  COUNCIL: 'COUNCIL',
  DEEP_ANALYSIS: 'DEEP_ANALYSIS',
});

export const ComplianceVerdict = Object.freeze({
  COMPLIANT: 'COMPLIANT',
  NON_COMPLIANT: 'NON_COMPLIANT',
  NEEDS_MANUAL_REVIEW: 'NEEDS_MANUAL_REVIEW',
  INCONCLUSIVE: 'INCONCLUSIVE',
});

export const DEFAULT_EVALUATION_WEIGHTS = Object.freeze({
  evidenceQuality: 0.30,
  logicalCorrectness: 0.25,
  completeness: 0.20,
  crossAgentValidation: 0.15,
  relevance: 0.10,
});

export const AGENT_METADATA = Object.freeze({
  [AgentId.PRIMARY_ANALYST]: {
    agentId: AgentId.PRIMARY_ANALYST,
    agentName: 'Primary Legal Metrology Analyst',
    role: 'Primary Analyst',
    accentColor: 'blue',
    icon: 'Scale',
    temperature: 0.2,
    description: 'Extracts core statutory patterns, evaluates declarations, and forms the baseline compliance verdict.',
  },
  [AgentId.CRITICAL_REVIEWER]: {
    agentId: AgentId.CRITICAL_REVIEWER,
    agentName: 'Critical Compliance Reviewer',
    role: 'Critical Reviewer',
    accentColor: 'rose',
    icon: 'AlertTriangle',
    temperature: 0.35,
    description: 'Adversarially challenges assumptions, flags OCR hallucinations, contradictions, and unsupported NON_COMPLIANT jumps.',
  },
  [AgentId.ALTERNATIVE_PERSPECTIVE]: {
    agentId: AgentId.ALTERNATIVE_PERSPECTIVE,
    agentName: 'Alternative Interpretation Strategist',
    role: 'Alternative Perspective Agent',
    accentColor: 'violet',
    icon: 'Sparkles',
    temperature: 0.45,
    description: 'Evaluates food/FSSAI exemptions, multi-panel omissions, imported/e-commerce profiles, and overlooked edge cases.',
  },
  [AgentId.EVIDENCE_VALIDATOR]: {
    agentId: AgentId.EVIDENCE_VALIDATOR,
    agentName: 'Statutory Evidence & Rule Validator',
    role: 'Evidence and Validation Agent',
    accentColor: 'emerald',
    icon: 'ShieldCheck',
    temperature: 0.1,
    description: 'Cross-checks every finding deterministically against LM(PC) Rules 2011/2026, USP arithmetic, font calibration, and OCR telemetry.',
  },
  [AgentId.FINAL_DECISION_JUDGE]: {
    agentId: AgentId.FINAL_DECISION_JUDGE,
    agentName: 'Final Adjudication Judge',
    role: 'Final Decision Judge',
    accentColor: 'amber',
    icon: 'FileText',
    temperature: 0.15,
    description: 'Adjudicates competing arguments strictly on evidence quality & legal grounding; rejects unsupported majorities.',
  },
});

export function buildCouncilConfig(overrides = {}, envDefaults = {}) {
  const mode = Object.values(CouncilMode).includes(overrides.mode)
    ? overrides.mode
    : CouncilMode.COUNCIL;

  const defaultRounds =
    mode === CouncilMode.QUICK
      ? 1
      : mode === CouncilMode.DEEP_ANALYSIS
      ? Math.min(7, Number(overrides.maxRounds || 6))
      : Math.min(5, Number(overrides.maxRounds || envDefaults.AI_COUNCIL_MAX_ROUNDS || 5));

  const rawWeights = { ...DEFAULT_EVALUATION_WEIGHTS, ...(overrides.evaluationWeights || {}) };
  const weightSum =
    Number(rawWeights.evidenceQuality) +
    Number(rawWeights.logicalCorrectness) +
    Number(rawWeights.completeness) +
    Number(rawWeights.crossAgentValidation) +
    Number(rawWeights.relevance);

  const normalizedWeights =
    weightSum > 0
      ? {
          evidenceQuality: Number((rawWeights.evidenceQuality / weightSum).toFixed(4)),
          logicalCorrectness: Number((rawWeights.logicalCorrectness / weightSum).toFixed(4)),
          completeness: Number((rawWeights.completeness / weightSum).toFixed(4)),
          crossAgentValidation: Number((rawWeights.crossAgentValidation / weightSum).toFixed(4)),
          relevance: Number((rawWeights.relevance / weightSum).toFixed(4)),
        }
      : { ...DEFAULT_EVALUATION_WEIGHTS };

  return {
    mode,
    maxRounds: Math.max(1, Math.min(7, defaultRounds)),
    consensusThreshold: Math.max(
      0.5,
      Math.min(0.99, Number(overrides.consensusThreshold ?? envDefaults.AI_COUNCIL_CONSENSUS_THRESHOLD ?? 0.75))
    ),
    evaluationWeights: normalizedWeights,
    maxTokensPerAgent: Math.max(
      200,
      Math.min(8192, Number(overrides.maxTokensPerAgent ?? envDefaults.AI_COUNCIL_MAX_TOKENS_PER_AGENT ?? 1400))
    ),
    timeoutMs: Math.max(
      1000,
      Math.min(60000, Number(overrides.timeoutMs ?? envDefaults.AI_COUNCIL_TIMEOUT_MS ?? 20000))
    ),
    maxRetries: Math.max(
      0,
      Math.min(3, Number(overrides.maxRetries ?? envDefaults.AI_COUNCIL_MAX_RETRIES ?? 1))
    ),
    maxApiCalls: Math.max(
      1,
      Math.min(50, Number(overrides.maxApiCalls ?? envDefaults.AI_COUNCIL_MAX_API_CALLS ?? 25))
    ),
    maxCostUsd: Math.max(
      0,
      Math.min(10, Number(overrides.maxCostUsd ?? envDefaults.AI_COUNCIL_MAX_COST_USD ?? 0.5))
    ),
    agentModels: overrides.agentModels || {},
  };
}
