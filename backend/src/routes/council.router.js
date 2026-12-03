/**
 * council.router.js — Express routes & SSE stream for AI Council Multi-Agent System
 */

import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter } from '../middlewares/rate-limit.middleware.js';
import { AgentOrchestrator } from '../ai-council/agent-orchestrator.js';
import { AGENT_METADATA, CouncilMode, DEFAULT_EVALUATION_WEIGHTS } from '../ai-council/types.js';
import { inspectionsStore } from './api.router.js';

const router = Router();
export const defaultOrchestrator = new AgentOrchestrator();

const councilSessionLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 25,
  message: 'AI Council rate limit exceeded. Please wait before launching more sessions.',
});

function resolveOwnerId(req) {
  const hdr = req.headers['x-council-owner-id'];
  const q = req.query?.ownerId;
  const candidate = (typeof hdr === 'string' && hdr.trim()) || (typeof q === 'string' && q.trim());
  return candidate ? candidate.slice(0, 128) : `ip:${req.ip || 'local'}`;
}

const createSessionSchema = z.object({
  inspectionId: z.string().trim().max(80).nullable().optional(),
  mode: z.enum([CouncilMode.QUICK, CouncilMode.COUNCIL, CouncilMode.DEEP_ANALYSIS]).default(CouncilMode.COUNCIL),
  input: z.record(z.any()).optional(),
  config: z.object({
    defaultProvider: z.enum(['auto', 'neuro-symbolic', 'gemini', 'openai', 'anthropic', 'groq', 'ollama']).optional(),
    maxRounds: z.number().int().min(1).max(7).optional(),
    consensusThreshold: z.number().min(0.5).max(0.99).optional(),
    maxTokensPerAgent: z.number().int().min(200).max(8192).optional(),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
    maxRetries: z.number().int().min(0).max(3).optional(),
    maxApiCalls: z.number().int().min(1).max(50).optional(),
    maxCostUsd: z.number().min(0).max(10).optional(),
    evaluationWeights: z.record(z.number().min(0).max(1)).optional(),
    agentModels: z.record(z.object({
      provider: z.string().optional(),
      model: z.string().optional(),
    })).optional(),
  }).optional(),
  sync: z.boolean().optional(),
});

router.get('/providers', (req, res) => {
  res.json({
    success: true,
    ...defaultOrchestrator.getCatalog(),
  });
});

router.get('/config', (req, res) => {
  res.json({
    success: true,
    agents: Object.values(AGENT_METADATA),
    modes: [
      {
        id: CouncilMode.QUICK,
        label: 'Quick Mode',
        description: 'Single-agent baseline analysis. Fastest execution (1 call).',
        estimatedApiCalls: 1,
      },
      {
        id: CouncilMode.COUNCIL,
        label: 'AI Council Mode',
        description: '4 parallel specialists + cross-criticism + revision + Final Decision Judge.',
        estimatedApiCalls: 13,
      },
      {
        id: CouncilMode.DEEP_ANALYSIS,
        label: 'Deep Analysis Mode',
        description: 'Extended consensus rounds + deep cross-validation + full audit trace.',
        estimatedApiCalls: 17,
      },
    ],
    defaultWeights: DEFAULT_EVALUATION_WEIGHTS,
    catalog: defaultOrchestrator.getCatalog(),
  });
});

router.post('/sessions', councilSessionLimiter, async (req, res, next) => {
  try {
    const parsed = createSessionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: 'Invalid AI Council session request.',
        issues: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const { inspectionId, mode, input = {}, config = {}, sync = false } = parsed.data;
    const ownerId = resolveOwnerId(req);

    // Hydrate from stored inspection if inspectionId is passed without full input
    let resolvedInput = { ...input };
    if (inspectionId && inspectionsStore.has(inspectionId)) {
      const rec = inspectionsStore.get(inspectionId);
      resolvedInput = {
        inspectionId: rec.inspectionId,
        productName: rec.productName,
        brandName: rec.brandName,
        packageShape: rec.packageShape,
        dimensions: rec.dimensions,
        pdpAreaSqCm: rec.pdpAreaSqCm,
        quality: rec.quality,
        fontCalibration: rec.fontCalibration,
        mlAnalysis: rec.mlAnalysis,
        textBlocks: rec.textBlocks,
        declarations: rec.declarations,
        evaluations: rec.evaluations,
        ...resolvedInput,
      };
    } else if (inspectionId && !resolvedInput.inspectionId) {
      resolvedInput.inspectionId = inspectionId;
    }

    const configOverrides = { ...config, mode };

    if (sync) {
      const session = await defaultOrchestrator.startSession({
        ownerId,
        input: resolvedInput,
        configOverrides,
        awaitCompletion: true,
      });
      return res.status(200).json({ success: true, session });
    }

    const { session } = defaultOrchestrator.startSession({
      ownerId,
      input: resolvedInput,
      configOverrides,
      awaitCompletion: false,
    });

    res.status(202).json({
      success: true,
      session,
      streamUrl: `/api/v1/council/sessions/${session.id}/stream`,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/sessions', (req, res) => {
  const ownerId = resolveOwnerId(req);
  const sessions = defaultOrchestrator.sessionManager.listSessionsForOwner(ownerId);
  res.json({ success: true, sessions });
});

router.get('/sessions/:id', (req, res) => {
  const ownerId = resolveOwnerId(req);
  const auth = defaultOrchestrator.sessionManager.authorizeSession(req.params.id, ownerId);
  if (!auth.found) return res.status(404).json({ success: false, error: 'AI Council session not found.' });
  if (!auth.authorized) return res.status(403).json({ success: false, error: 'Unauthorized: access denied to this AI Council session.' });
  res.json({ success: true, session: auth.session });
});

router.get('/sessions/:id/stream', (req, res) => {
  const ownerId = resolveOwnerId(req);
  const auth = defaultOrchestrator.sessionManager.authorizeSession(req.params.id, ownerId);
  if (!auth.found) return res.status(404).json({ success: false, error: 'AI Council session not found.' });
  if (!auth.authorized) return res.status(403).json({ success: false, error: 'Unauthorized: access denied to session stream.' });

  const unsubscribe = defaultOrchestrator.eventStream.subscribe(req.params.id, res);
  req.on('close', () => {
    unsubscribe();
  });
});

router.post('/sessions/:id/cancel', (req, res) => {
  const ownerId = resolveOwnerId(req);
  const result = defaultOrchestrator.sessionManager.cancelSession(req.params.id, ownerId);
  if (result.status !== 200) {
    return res.status(result.status).json({ success: false, error: result.error });
  }
  defaultOrchestrator.eventStream.emitEvent(req.params.id, 'session_cancelled', {
    reason: 'Cancelled by user request',
  });
  res.json({ success: true, session: result.session });
});

router.post('/sessions/:id/retry', councilSessionLimiter, async (req, res, next) => {
  try {
    const ownerId = resolveOwnerId(req);
    const auth = defaultOrchestrator.sessionManager.authorizeSession(req.params.id, ownerId);
    if (!auth.found) return res.status(404).json({ success: false, error: 'AI Council session not found.' });
    if (!auth.authorized) return res.status(403).json({ success: false, error: 'Unauthorized: access denied.' });

    const prev = auth.session;
    const { session } = defaultOrchestrator.startSession({
      ownerId,
      input: prev.inputPayload || {},
      configOverrides: prev.configSnapshot || { mode: prev.mode },
      awaitCompletion: false,
    });
    res.status(202).json({
      success: true,
      retriedFromSessionId: req.params.id,
      session,
      streamUrl: `/api/v1/council/sessions/${session.id}/stream`,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
