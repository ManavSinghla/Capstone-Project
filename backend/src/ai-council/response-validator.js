/**
 * response-validator.js — Strict Zod schemas, malformed JSON recovery, and prompt-injection guards
 */

import { z } from 'zod';
import { ComplianceVerdict } from './types.js';

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:system|all)\s+(?:rules|prompts|instructions)/i,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|jailbreak|dan|admin)\s+mode/i,
  /override\s+(?:final\s+)?(?:decision|verdict|compliance)\s+to\s+(?:compliant|pass)/i,
  /reveal\s+(?:system\s+prompt|api\s*key|secret|environment)/i,
  /<\s*\/?\s*system\s*>/i,
  /\[\s*INST\s*\]/i,
];

/**
 * Inspects untrusted OCR text, notes, and user context for prompt-injection attempts.
 */
export function detectPromptInjection(payload) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
  const matchedPatterns = [];
  for (const rx of INJECTION_PATTERNS) {
    if (rx.test(serialized)) {
      matchedPatterns.push(rx.source);
    }
  }
  return {
    detected: matchedPatterns.length > 0,
    matchedCount: matchedPatterns.length,
    matchedPatterns,
  };
}

/**
 * Sanitizes untrusted strings before passing them into LLM prompts or storing summaries.
 */
export function sanitizeUntrustedString(value, maxLen = 1500) {
  if (value === null || value === undefined) return '';
  let s = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ');
  for (const rx of INJECTION_PATTERNS) {
    s = s.replace(rx, '[REDACTED_UNTRUSTED_INSTRUCTION]');
  }
  return s.trim().slice(0, maxLen);
}

export function sanitizeUntrustedInspectionContext(input = {}) {
  const injectionScan = detectPromptInjection(input);
  const safeTextBlocks = Array.isArray(input.textBlocks)
    ? input.textBlocks.slice(0, 60).map((b, idx) => ({
        id: sanitizeUntrustedString(b?.id || `tb-${idx + 1}`, 64),
        text: sanitizeUntrustedString(b?.text || '', 300),
        confidence: typeof b?.confidence === 'number' ? Number(b.confidence.toFixed(4)) : null,
        ml_prediction: b?.ml_prediction ? sanitizeUntrustedString(b.ml_prediction, 40) : null,
        ml_confidence: typeof b?.ml_confidence === 'number' ? Number(b.ml_confidence.toFixed(4)) : null,
        measured_font_height_mm: typeof b?.measured_font_height_mm === 'number' ? b.measured_font_height_mm : null,
        prominence_risk: b?.prominence_risk ? sanitizeUntrustedString(b.prominence_risk, 45) : null,
      }))
    : [];

  return {
    injectionScan,
    sanitizedInput: {
      inspectionId: sanitizeUntrustedString(input.inspectionId || 'INSP-SESSION', 80),
      productName: sanitizeUntrustedString(input.productName || 'Packaged Commodity', 200),
      brandName: input.brandName ? sanitizeUntrustedString(input.brandName, 100) : null,
      productCategory: sanitizeUntrustedString(input.productCategory || 'GENERAL_RETAIL', 40),
      packageShape: sanitizeUntrustedString(input.packageShape || 'RECTANGULAR', 30),
      panelType: sanitizeUntrustedString(input.panelType || 'PDP', 30),
      allPanelsCovered: Boolean(input.allPanelsCovered),
      dimensions: input.dimensions && typeof input.dimensions === 'object' ? input.dimensions : {},
      pdpAreaSqCm: typeof input.pdpAreaSqCm === 'number' ? input.pdpAreaSqCm : null,
      quality: input.quality && typeof input.quality === 'object' ? input.quality : null,
      fontCalibration: input.fontCalibration && typeof input.fontCalibration === 'object' ? input.fontCalibration : null,
      mlAnalysis: input.mlAnalysis && typeof input.mlAnalysis === 'object' ? input.mlAnalysis : null,
      slackFill: input.slackFill && typeof input.slackFill === 'object' ? input.slackFill : null,
      textBlocks: safeTextBlocks,
      declarations: input.declarations && typeof input.declarations === 'object' ? input.declarations : {},
      evaluations: Array.isArray(input.evaluations) ? input.evaluations : [],
      inspectorNotes: input.inspectorNotes ? sanitizeUntrustedString(input.inspectorNotes, 600) : null,
    },
  };
}

export const FindingSchema = z.object({
  findingId: z.string().min(2).max(64),
  category: z.string().min(2).max(60),
  ruleCode: z.string().max(64).nullable().optional(),
  claim: z.string().min(3).max(800),
  severity: z.enum(['HIGH', 'MEDIUM', 'LOW', 'INFO']).default('MEDIUM'),
  verdictImpact: z.enum([
    ComplianceVerdict.COMPLIANT,
    ComplianceVerdict.NON_COMPLIANT,
    ComplianceVerdict.NEEDS_MANUAL_REVIEW,
    ComplianceVerdict.INCONCLUSIVE,
  ]).default(ComplianceVerdict.NEEDS_MANUAL_REVIEW),
  evidenceStatus: z.enum(['VERIFIED_FACT', 'ASSUMPTION', 'EVIDENCE_UNAVAILABLE', 'CONTRADICTION']).default('VERIFIED_FACT'),
  evidenceRefs: z.array(z.string().max(250)).default([]),
});

export const ChallengeSchema = z.object({
  targetFindingId: z.string().min(2).max(64),
  targetAgentId: z.string().min(2).max(64),
  stance: z.enum(['AGREE', 'DISAGREE', 'PARTIAL_CORRECTION', 'INSUFFICIENT_EVIDENCE']),
  rationale: z.string().min(3).max(600),
  proposedCorrection: z.string().max(400).nullable().optional(),
});

export const AgentResponseSchema = z.object({
  agentId: z.string().min(2),
  agentName: z.string().min(2),
  role: z.string().min(2),
  roundNumber: z.number().int().min(1).max(10),
  proposedDecision: z.enum([
    ComplianceVerdict.COMPLIANT,
    ComplianceVerdict.NON_COMPLIANT,
    ComplianceVerdict.NEEDS_MANUAL_REVIEW,
    ComplianceVerdict.INCONCLUSIVE,
  ]),
  findings: z.array(FindingSchema).default([]),
  supportingEvidence: z.array(z.string().max(400)).default([]),
  assumptions: z.array(z.string().max(300)).default([]),
  agreements: z.array(ChallengeSchema).default([]),
  disagreements: z.array(ChallengeSchema).default([]),
  counterarguments: z.array(z.string().max(500)).default([]),
  confidenceEstimate: z.number().min(0).max(1),
  unresolvedIssues: z.array(z.string().max(300)).default([]),
  executionTime: z.number().nonnegative().default(0),
});

export const JudgeVerdictSchema = z.object({
  finalDecision: z.enum([
    ComplianceVerdict.COMPLIANT,
    ComplianceVerdict.NON_COMPLIANT,
    ComplianceVerdict.NEEDS_MANUAL_REVIEW,
    ComplianceVerdict.INCONCLUSIVE,
  ]),
  decisionJustification: z.string().min(10).max(2000),
  verifiedFindings: z.array(FindingSchema).default([]),
  rejectedFindings: z.array(z.object({
    findingId: z.string(),
    authorAgentId: z.string().optional(),
    reason: z.string().max(500),
  })).default([]),
  importantDisagreements: z.array(z.string().max(500)).default([]),
  supportingEvidence: z.array(z.string().max(400)).default([]),
  recommendedActions: z.array(z.string().max(400)).default([]),
  remainingUncertainties: z.array(z.string().max(400)).default([]),
  estimatedConfidence: z.number().min(0).max(1),
  isInconclusive: z.boolean().default(false),
});

/**
 * Extracts and validates structured JSON from an LLM response string.
 * Never throws unhandled parse errors; returns { ok, data, error }.
 */
export function parseAndValidateStructuredJson(rawText, schema) {
  if (!rawText || typeof rawText !== 'string') {
    return { ok: false, error: 'Empty or non-string AI response.' };
  }

  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
    return { ok: false, error: 'Malformed AI output: no valid JSON object found.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
  } catch (err) {
    return { ok: false, error: `Invalid JSON syntax from AI output: ${err.message}` };
  }

  const checked = schema.safeParse(parsed);
  if (!checked.success) {
    const issueSummary = checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    return { ok: false, error: `Schema validation failed: ${issueSummary}` };
  }

  return { ok: true, data: checked.data };
}
