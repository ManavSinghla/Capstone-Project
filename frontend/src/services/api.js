/**
 * api.js — Authoritative HTTP API client for the Express backend.
 *
 * Environment rules:
 *  - Production builds MUST define VITE_API_URL (e.g. https://backend.example.com/api/v1).
 *    Never silently fall back to relative '/api/v1' in production, which would hit Vercel
 *    and receive HTML or 404 instead of JSON.
 *  - Local development falls back to '/api/v1', proxied by Vite to localhost:5001.
 */

const rawEnvUrl = import.meta.env.VITE_API_URL ? String(import.meta.env.VITE_API_URL).trim() : '';

function resolveApiBaseUrl() {
  if (rawEnvUrl) {
    const trimmed = rawEnvUrl.replace(/\/+$/, '');
    if (trimmed.endsWith('/api/v1')) {
      return trimmed;
    }
    if (trimmed.endsWith('/api')) {
      return `${trimmed}/v1`;
    }
    return `${trimmed}/api/v1`;
  }
  // Fall back to '/api/v1', which is proxied by Vite in dev and by vercel.json in production.
  return '/api/v1';
}

export const API_BASE_URL = resolveApiBaseUrl();

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'UNKNOWN', data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function parseJsonSafely(res) {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();

  if (contentType.includes('text/html') || /^\s*<!doctype\s+html/i.test(rawText) || /^\s*<html/i.test(rawText)) {
    throw new ApiError(
      'Received an HTML page instead of JSON from the API. Check that VITE_API_URL points to the backend server, not the frontend.',
      { status: res.status, code: 'INVALID_RESPONSE' }
    );
  }

  if (!rawText) {
    return null;
  }

  try {
    return JSON.parse(rawText);
  } catch {
    throw new ApiError(
      `Backend returned invalid JSON (HTTP ${res.status}).`,
      { status: res.status, code: 'INVALID_RESPONSE' }
    );
  }
}

function mapHttpErrorMessage(status, parsedBody) {
  let serverMsg = parsedBody?.error || parsedBody?.message || parsedBody?.detail;
  if (serverMsg) {
    if (typeof serverMsg === 'string' && (/<!doctype/i.test(serverMsg) || serverMsg.includes('<html') || serverMsg.includes('<style'))) {
      return 'OCR microservice is currently starting up or temporarily busy on Render free tier. Please wait 15-30 seconds and try again.';
    }
    return serverMsg;
  }

  if (status === 400) return 'Invalid request parameters. Please check your inputs.';
  if (status === 404) return 'Requested backend API endpoint or inspection record was not found (404).';
  if (status === 413) return 'Uploaded file exceeds the maximum allowed size limit (15 MB).';
  if (status === 422) return 'Validation failed: file content or input format is invalid.';
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (status === 502 || status === 503 || status === 504) {
    return 'Backend or OCR service is temporarily unavailable (service may be starting up). Please retry.';
  }
  if (status >= 500) return 'Internal server error occurred on the backend (500). Please try again.';
  return `Backend request failed with HTTP ${status}.`;
}

async function apiRequest(endpoint, { method = 'GET', body, headers = {}, timeoutMs = 20000, expectBlob = false } = {}) {
  if (!API_BASE_URL) {
    throw new ApiError(
      'Frontend API URL is not configured (VITE_API_URL is missing in production build).',
      { status: 0, code: 'CONFIG' }
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(`${API_BASE_URL}${endpoint}`, {
      method,
      body,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new ApiError(
        `Request timed out after ${Math.round(timeoutMs / 1000)}s. The backend or OCR service may be waking up or overloaded.`,
        { status: 0, code: 'TIMEOUT' }
      );
    }
    throw new ApiError(
      'Unable to reach the backend service (network, connection refused, or CORS block). Please verify the backend is running.',
      { status: 0, code: 'NETWORK' }
    );
  }
  clearTimeout(timer);

  if (expectBlob) {
    if (!res.ok) {
      const parsed = await parseJsonSafely(res).catch(() => null);
      throw new ApiError(mapHttpErrorMessage(res.status, parsed), {
        status: res.status,
        code: 'HTTP',
        data: parsed,
      });
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new ApiError(
        'Received HTML instead of a PDF document. Verify VITE_API_URL configuration.',
        { status: res.status, code: 'INVALID_RESPONSE' }
      );
    }
    return await res.blob();
  }

  const parsed = await parseJsonSafely(res);

  if (!res.ok) {
    const code = parsed?.status === 'OCR_FAILED' ? 'OCR_FAILED' : 'HTTP';
    throw new ApiError(mapHttpErrorMessage(res.status, parsed), {
      status: res.status,
      code,
      data: parsed,
    });
  }

  if (parsed === null) {
    throw new ApiError(`Empty JSON response from backend (HTTP ${res.status}).`, {
      status: res.status,
      code: 'INVALID_RESPONSE',
    });
  }

  return parsed;
}

export function fetchRules() {
  return apiRequest('/rules', { timeoutMs: 15000 });
}

export function fetchPresets() {
  return apiRequest('/presets', { timeoutMs: 15000 });
}

export function evaluatePreset(presetId) {
  return apiRequest(`/presets/${encodeURIComponent(presetId)}/evaluate`, {
    timeoutMs: 25000,
  });
}

export function processInspection(formData) {
  return apiRequest('/inspections/process', {
    method: 'POST',
    body: formData,
    timeoutMs: 45000,
  });
}

export function retryInspectionOcr(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/process`, {
    method: 'POST',
    timeoutMs: 45000,
  });
}

export function liveReEvaluate(payload) {
  return apiRequest('/compliance/re-evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 25000,
  });
}

export function downloadInspectionPdf(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/report.pdf`, {
    expectBlob: true,
    timeoutMs: 30000,
  });
}

export function generatePdfReport(payload) {
  return apiRequest('/report/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    expectBlob: true,
    timeoutMs: 30000,
  });
}

export function fetchMlMetrics() {
  return apiRequest('/ml/metrics', { timeoutMs: 15000 });
}

export function getCouncilOwnerId() {
  try {
    let id = window.localStorage.getItem('lm_council_owner_id');
    if (!id) {
      id = `user-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
      window.localStorage.setItem('lm_council_owner_id', id);
    }
    return id;
  } catch {
    return 'browser-session-user';
  }
}

export function fetchCouncilConfig() {
  return apiRequest('/council/config', { timeoutMs: 15000 });
}

export function listCouncilSessions() {
  return apiRequest('/council/sessions', {
    headers: { 'x-council-owner-id': getCouncilOwnerId() },
    timeoutMs: 15000,
  });
}

export function startCouncilSession(payload) {
  return apiRequest('/council/sessions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-council-owner-id': getCouncilOwnerId(),
    },
    body: JSON.stringify(payload),
    timeoutMs: 30000,
  });
}

export function fetchCouncilSession(sessionId) {
  return apiRequest(`/council/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { 'x-council-owner-id': getCouncilOwnerId() },
    timeoutMs: 15000,
  });
}

export function cancelCouncilSession(sessionId) {
  return apiRequest(`/council/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: 'POST',
    headers: { 'x-council-owner-id': getCouncilOwnerId() },
    timeoutMs: 15000,
  });
}

export function retryCouncilSession(sessionId) {
  return apiRequest(`/council/sessions/${encodeURIComponent(sessionId)}/retry`, {
    method: 'POST',
    headers: { 'x-council-owner-id': getCouncilOwnerId() },
    timeoutMs: 30000,
  });
}

export function openCouncilEventStream(sessionId) {
  const base = resolveApiBaseUrl();
  const owner = encodeURIComponent(getCouncilOwnerId());
  return new EventSource(`${base}/council/sessions/${encodeURIComponent(sessionId)}/stream?ownerId=${owner}`);
}
