/**
 * auth.middleware.js — Optional HMAC-SHA256 inspector scoping & owner isolation
 *
 * Preserves legacy unauthenticated access for anonymous/demo/preset routes
 * while enforcing strict cryptographic token verification when AUTH_SECRET is set
 * and owner-based record isolation across owned inspections and benchmarks.
 */

import crypto from 'crypto';
import { env } from '../config/env.js';

const DEV_FALLBACK_SECRET = 'legal-metrology-dev-local-hmac-key';
const SAFE_INSPECTOR_ID_RE = /^[a-zA-Z0-9._:@-]{1,128}$/;

function getConfiguredAuthSecret() {
  return String(process.env.AUTH_SECRET ?? env.AUTH_SECRET ?? '').trim();
}

/**
 * Issues an HMAC-SHA256 signed inspector token:
 * `<base64url(json_payload)>.<hmac_sha256_hex>`
 */
export function issueInspectorToken(subject, options = {}) {
  const opts = typeof options === 'string' ? { secret: options } : (options || {});
  const payloadInput =
    typeof subject === 'string'
      ? { inspectorId: subject, role: opts.role || 'INSPECTOR' }
      : (subject || {});

  const inspectorId = String(payloadInput.inspectorId || '').trim();
  if (!inspectorId || !SAFE_INSPECTOR_ID_RE.test(inspectorId)) {
    throw new Error('issueInspectorToken requires a valid non-empty inspectorId.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expiresInSec = Number.isFinite(Number(opts.expiresInSec ?? payloadInput.expiresInSec))
    ? Number(opts.expiresInSec ?? payloadInput.expiresInSec)
    : 86400;

  const payload = {
    inspectorId,
    role: String(payloadInput.role || opts.role || 'INSPECTOR').toUpperCase(),
    iat: nowSec,
    exp: nowSec + expiresInSec,
  };

  const secret = String(opts.secret ?? getConfiguredAuthSecret() ?? '').trim() || DEV_FALLBACK_SECRET;
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signatureHex = crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');

  return `${payloadB64}.${signatureHex}`;
}

/**
 * Verifies an HMAC-SHA256 signed inspector token.
 * Returns decoded payload or null if invalid/forged/expired.
 */
export function verifyInspectorToken(token, explicitSecret) {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 2) return null;

  const [payloadB64, sigHex] = parts;
  if (!payloadB64 || !sigHex || !/^[0-9a-f]+$/i.test(sigHex)) {
    return null;
  }

  const configuredSecret = getConfiguredAuthSecret();
  const secret = explicitSecret
    ? String(explicitSecret)
    : (configuredSecret || DEV_FALLBACK_SECRET);

  const expectedHex = crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
  const sigBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const jsonStr = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const payload = JSON.parse(jsonStr);
    if (!payload || typeof payload.inspectorId !== 'string') return null;

    const inspectorId = payload.inspectorId.trim();
    if (!inspectorId || !SAFE_INSPECTOR_ID_RE.test(inspectorId)) return null;

    if (payload.exp !== undefined && payload.exp !== null) {
      const nowSec = Math.floor(Date.now() / 1000);
      const expNum = Number(payload.exp);
      if (!Number.isFinite(expNum) || expNum <= nowSec) {
        return null;
      }
    }

    return {
      inspectorId,
      role: String(payload.role || 'INSPECTOR').toUpperCase(),
      iat: payload.iat ?? null,
      exp: payload.exp ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Non-breaking inspector scoping middleware.
 * - When AUTH_SECRET is set: enforces signed Bearer/x-owner-token and ignores unsigned x-inspector-id.
 * - When AUTH_SECRET is unset: accepts signed tokens OR x-inspector-id / x-owner-token for dev/test isolation.
 * - Unauthenticated callers remain { inspectorId: null, role: 'GUEST', isAuthenticated: false }.
 */
export function attachInspectorContext(req, res, next) {
  const authHeader = req.headers?.authorization;
  const bearerMatch = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
  const bearerToken = bearerMatch ? bearerMatch[1].trim() : '';

  const ownerTokenHeader =
    typeof req.headers?.['x-owner-token'] === 'string' ? req.headers['x-owner-token'].trim() : '';
  const inspectorIdHeader =
    typeof req.headers?.['x-inspector-id'] === 'string' ? req.headers['x-inspector-id'].trim() : '';

  const configuredSecret = getConfiguredAuthSecret();

  if (configuredSecret) {
    const token = bearerToken || ownerTokenHeader;
    if (token) {
      const verified = verifyInspectorToken(token, configuredSecret);
      if (!verified) {
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired inspector authentication token.',
        });
      }
      req.inspectorContext = {
        inspectorId: verified.inspectorId,
        role: verified.role,
        isAuthenticated: true,
      };
      return next();
    }

    // Raw x-inspector-id is intentionally ignored when AUTH_SECRET is set.
    req.inspectorContext = {
      inspectorId: null,
      role: 'GUEST',
      isAuthenticated: false,
    };
    return next();
  }

  // Dev/Test mode (AUTH_SECRET unset)
  const tokenCandidate = bearerToken || ownerTokenHeader;
  if (tokenCandidate) {
    if (tokenCandidate.includes('.')) {
      const verified = verifyInspectorToken(tokenCandidate, DEV_FALLBACK_SECRET);
      if (!verified) {
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired inspector authentication token.',
        });
      }
      req.inspectorContext = {
        inspectorId: verified.inspectorId,
        role: verified.role,
        isAuthenticated: true,
      };
      return next();
    }

    if (bearerToken) {
      return res.status(401).json({
        success: false,
        error: 'Malformed Bearer inspector token.',
      });
    }

    if (SAFE_INSPECTOR_ID_RE.test(ownerTokenHeader)) {
      req.inspectorContext = {
        inspectorId: ownerTokenHeader,
        role: 'INSPECTOR',
        isAuthenticated: true,
      };
      return next();
    }
  }

  if (inspectorIdHeader && SAFE_INSPECTOR_ID_RE.test(inspectorIdHeader)) {
    req.inspectorContext = {
      inspectorId: inspectorIdHeader,
      role: 'INSPECTOR',
      isAuthenticated: true,
    };
    return next();
  }

  req.inspectorContext = {
    inspectorId: null,
    role: 'GUEST',
    isAuthenticated: false,
  };
  return next();
}

export const inspectorContextMiddleware = attachInspectorContext;

/**
 * Enforces owner-based isolation for inspections, annotations, and experiments.
 * Throws a 403 Error when an owned non-preset record is accessed by another inspector/guest.
 */
export function assertRecordAccess(record, inspectorContext) {
  if (!record) return true;
  if (record.id && String(record.id).startsWith('insp-preset-')) {
    return true;
  }
  if (!record.ownerId) {
    return true;
  }
  if (inspectorContext?.role === 'ADMIN') {
    return true;
  }
  if (inspectorContext?.inspectorId && inspectorContext.inspectorId === record.ownerId) {
    return true;
  }

  const err = new Error('Forbidden: you do not have access to this record.');
  err.statusCode = 403;
  err.status = 403;
  throw err;
}
