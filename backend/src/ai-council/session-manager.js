/**
 * session-manager.js — AI Council Session Persistence & Authorization Manager
 *
 * Dual-mode persistence:
 *   - Uses PostgreSQL via Prisma when DATABASE_URL is reachable
 *   - Maintains bounded in-memory session storage with SHA-256 owner token verification
 *     so Render stateless deployments and unit tests run seamlessly without data loss across tests.
 */

import crypto from 'crypto';
import { prisma } from '../config/db.js';

export function hashOwnerId(ownerId = 'anonymous') {
  return crypto.createHash('sha256').update(String(ownerId)).digest('hex');
}

export class CouncilSessionManager {
  constructor({ maxSessions = 100, usePrisma = Boolean(process.env.DATABASE_URL) && process.env.NODE_ENV !== 'test' } = {}) {
    this.sessions = new Map();
    this.abortControllers = new Map();
    this.maxSessions = maxSessions;
    this.usePrisma = usePrisma;
  }

  createSessionRecord({ ownerId, inspectionId = null, mode, config, inputPayload, providerSummary }) {
    const id = `council-${crypto.randomUUID().slice(0, 12)}`;
    const ownerIdHash = hashOwnerId(ownerId);
    const now = new Date().toISOString();

    const record = {
      id,
      inspectionId,
      ownerIdHash,
      mode,
      status: 'RUNNING',
      providerSummary,
      configSnapshot: config,
      inputPayload,
      rounds: [],
      agentResponses: [],
      findings: [],
      finalDecision: null,
      consensusMetrics: null,
      comparisonMetrics: null,
      totalTokens: 0,
      totalApiCalls: 0,
      estimatedCostUsd: 0,
      durationMs: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.sessions.size >= this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest) {
        this.sessions.delete(oldest);
        this.abortControllers.delete(oldest);
      }
    }
    this.sessions.set(id, record);

    const controller = new AbortController();
    this.abortControllers.set(id, controller);

    // Best-effort non-blocking PostgreSQL persistence when DB is live
    if (this.usePrisma && prisma?.aiCouncilSession?.create) {
      prisma.aiCouncilSession
        .create({
          data: {
            id,
            inspectionId,
            ownerIdHash,
            mode,
            status: 'RUNNING',
            providerSummary,
            configSnapshot: config,
            inputPayload,
          },
        })
        .catch(() => { /* fallback gracefully when running statelessly without Postgres */ });
    }

    return { record, signal: controller.signal };
  }

  getAbortController(sessionId) {
    return this.abortControllers.get(sessionId) || null;
  }

  authorizeSession(sessionId, ownerId) {
    const record = this.sessions.get(sessionId);
    if (!record) return { found: false, authorized: false, session: null };
    const reqHash = hashOwnerId(ownerId);
    if (record.ownerIdHash !== reqHash) {
      return { found: true, authorized: false, session: null };
    }
    return { found: true, authorized: true, session: this.sanitizeSession(record) };
  }

  listSessionsForOwner(ownerId) {
    const reqHash = hashOwnerId(ownerId);
    const list = [];
    for (const s of this.sessions.values()) {
      if (s.ownerIdHash === reqHash) {
        list.push({
          id: s.id,
          inspectionId: s.inspectionId,
          mode: s.mode,
          status: s.status,
          finalDecision: s.finalDecision?.finalDecision || null,
          agreementPercentage: s.consensusMetrics?.agreementPercentage ?? null,
          durationMs: s.durationMs,
          totalTokens: s.totalTokens,
          totalApiCalls: s.totalApiCalls,
          createdAt: s.createdAt,
        });
      }
    }
    return list.reverse();
  }

  completeSession(sessionId, updates) {
    const record = this.sessions.get(sessionId);
    if (!record) return null;

    Object.assign(record, updates, { updatedAt: new Date().toISOString() });
    this.abortControllers.delete(sessionId);

    if (this.usePrisma && prisma?.aiCouncilSession?.update) {
      prisma.aiCouncilSession
        .update({
          where: { id: sessionId },
          data: {
            status: record.status,
            finalDecision: record.finalDecision,
            consensusMetrics: record.consensusMetrics,
            comparisonMetrics: record.comparisonMetrics,
            totalTokens: record.totalTokens || 0,
            totalApiCalls: record.totalApiCalls || 0,
            estimatedCostUsd: record.estimatedCostUsd || 0,
            durationMs: record.durationMs,
            errorMessage: record.errorMessage || null,
          },
        })
        .catch(() => { /* ignore if stateless */ });
    }

    return this.sanitizeSession(record);
  }

  cancelSession(sessionId, ownerId) {
    const auth = this.authorizeSession(sessionId, ownerId);
    if (!auth.found) return { status: 404, error: 'Session not found.' };
    if (!auth.authorized) return { status: 403, error: 'Unauthorized: you do not own this AI Council session.' };

    const record = this.sessions.get(sessionId);
    const controller = this.abortControllers.get(sessionId);
    if (controller) controller.abort();
    record.status = 'CANCELLED';
    record.errorMessage = 'Cancelled by user.';
    record.updatedAt = new Date().toISOString();
    this.abortControllers.delete(sessionId);

    return { status: 200, session: this.sanitizeSession(record) };
  }

  sanitizeSession(record) {
    if (!record) return null;
    const { ownerIdHash, ...safe } = record; // eslint-disable-line no-unused-vars
    return safe;
  }
}
