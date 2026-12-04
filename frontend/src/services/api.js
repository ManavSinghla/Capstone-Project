/**
 * api.js — Authoritative HTTP API client for the Express backend.
 *
 * Environment rules:
 *  - Production builds MUST define VITE_API_URL (e.g. https://backend.example.com/api/v1).
 *    Never silently fall back to relative '/api/v1' in production, which would hit Vercel
 *    and receive HTML or 404 instead of JSON.
 *  - Local development falls back to '/api/v1', proxied by Vite to localhost:5001.
 */

const rawEnvUrl =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL
    ? String(import.meta.env.VITE_API_URL).trim()
    : '';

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
  return '/api/v1';
}

export const API_BASE_URL = resolveApiBaseUrl();

export const INSPECTOR_AUTH_STORAGE_KEYS = Object.freeze({
  inspectorId: 'lm_inspector_id',
  ownerToken: 'lm_owner_token',
  bearerToken: 'lm_bearer_token',
});

let memoryAuthConfig = {
  inspectorId: '',
  ownerToken: '',
  bearerToken: '',
};

function resolveStorage(explicitStorage) {
  if (explicitStorage) return explicitStorage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function getInspectorAuthConfig(explicitStorage = null) {
  const storage = resolveStorage(explicitStorage);
  if (storage && typeof storage.getItem === 'function') {
    const inspectorId = String(storage.getItem(INSPECTOR_AUTH_STORAGE_KEYS.inspectorId) || '').trim();
    const ownerToken = String(storage.getItem(INSPECTOR_AUTH_STORAGE_KEYS.ownerToken) || '').trim();
    const bearerToken = String(storage.getItem(INSPECTOR_AUTH_STORAGE_KEYS.bearerToken) || '').trim();
    if (inspectorId || ownerToken || bearerToken) {
      return { inspectorId, ownerToken, bearerToken };
    }
  }
  return { ...memoryAuthConfig };
}

export function setInspectorAuthConfig(config = {}, explicitStorage = null) {
  const next = {
    inspectorId: String(config.inspectorId || '').trim(),
    ownerToken: String(config.ownerToken || '').trim(),
    bearerToken: String(config.bearerToken || '').trim(),
  };
  memoryAuthConfig = next;
  const storage = resolveStorage(explicitStorage);
  if (storage && typeof storage.setItem === 'function' && typeof storage.removeItem === 'function') {
    for (const [field, key] of Object.entries(INSPECTOR_AUTH_STORAGE_KEYS)) {
      if (next[field]) storage.setItem(key, next[field]);
      else storage.removeItem(key);
    }
  }
  return next;
}

export function clearInspectorAuthConfig(explicitStorage = null) {
  return setInspectorAuthConfig({ inspectorId: '', ownerToken: '', bearerToken: '' }, explicitStorage);
}

/**
 * Builds optional inspector authentication & owner-isolation headers
 * (`Authorization: Bearer ...`, `x-owner-token`, `x-inspector-id`).
 */
export function buildInspectorAuthHeaders(configOrStorage = null) {
  const isConfigObj =
    configOrStorage &&
    typeof configOrStorage === 'object' &&
    ('inspectorId' in configOrStorage || 'ownerToken' in configOrStorage || 'bearerToken' in configOrStorage);

  const cfg = isConfigObj
    ? {
        inspectorId: String(configOrStorage.inspectorId || '').trim(),
        ownerToken: String(configOrStorage.ownerToken || '').trim(),
        bearerToken: String(configOrStorage.bearerToken || '').trim(),
      }
    : getInspectorAuthConfig(configOrStorage);

  const headers = {};
  if (cfg.bearerToken) {
    headers.Authorization = /^Bearer\s+/i.test(cfg.bearerToken)
      ? cfg.bearerToken
      : `Bearer ${cfg.bearerToken}`;
  }
  if (cfg.ownerToken) {
    headers['x-owner-token'] = cfg.ownerToken;
  }
  if (cfg.inspectorId) {
    headers['x-inspector-id'] = cfg.inspectorId;
  }
  return headers;
}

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
  const serverMsg = parsedBody?.error || parsedBody?.message || parsedBody?.detail;
  if (serverMsg) {
    if (typeof serverMsg === 'string' && (/<!doctype/i.test(serverMsg) || serverMsg.includes('<html') || serverMsg.includes('<style'))) {
      return 'OCR microservice is currently starting up or temporarily busy on Render free tier. Please wait 15-30 seconds and try again.';
    }
    return serverMsg;
  }

  if (status === 400) return 'Invalid request parameters. Please check your inputs.';
  if (status === 401) return 'Authentication failed: invalid or expired inspector token (401).';
  if (status === 403) return 'Access denied: this inspection or benchmark belongs to another inspector (403).';
  if (status === 404) return 'Requested backend API endpoint or inspection record was not found (404).';
  if (status === 409) return 'Inspection session is already completed. Reopen the session to add further captures (409).';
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
  const authHeaders = buildInspectorAuthHeaders();
  const mergedHeaders = { ...authHeaders, ...headers };

  let res;
  try {
    res = await fetch(`${API_BASE_URL}${endpoint}`, {
      method,
      body,
      headers: mergedHeaders,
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
        'Received HTML instead of a downloadable document. Verify VITE_API_URL configuration.',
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

export function createInspectionSession(payload) {
  return apiRequest('/inspections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  });
}

export function getInspection(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}`, {
    timeoutMs: 20000,
  });
}

export function processInspection(formData) {
  return apiRequest('/inspections/process', {
    method: 'POST',
    body: formData,
    timeoutMs: 120000,
  });
}

export function appendCaptureToInspection(inspectionId, formData) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/captures`, {
    method: 'POST',
    body: formData,
    timeoutMs: 120000,
  });
}

export function completeInspectionSession(inspectionId, payload = {}) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 25000,
  });
}

export function patchDeclarationOverride(inspectionId, fieldName, payload) {
  return apiRequest(
    `/inspections/${encodeURIComponent(inspectionId)}/declarations/${encodeURIComponent(fieldName)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: 25000,
    }
  );
}

export function retryInspectionOcr(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/process`, {
    method: 'POST',
    timeoutMs: 120000,
  });
}

export function fetchDetectability(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/detectability`, {
    timeoutMs: 20000,
  });
}

export function fetchUncertainty(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/uncertainty`, {
    timeoutMs: 20000,
  });
}

export function fetchProminence(inspectionId) {
  return apiRequest(`/inspections/${encodeURIComponent(inspectionId)}/prominence`, {
    timeoutMs: 20000,
  });
}

export function warmupOcrService() {
  return apiRequest('/ocr/warmup', { timeoutMs: 8000 }).catch(() => null);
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

export function runBenchmarkExperiment(payload) {
  return apiRequest('/benchmarks/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 120000,
  });
}

export function listBenchmarkExperiments() {
  return apiRequest('/benchmarks/experiments', { timeoutMs: 20000 });
}

export function getBenchmarkExperiment(expId) {
  return apiRequest(`/benchmarks/experiments/${encodeURIComponent(expId)}`, {
    timeoutMs: 20000,
  });
}

export function getBenchmarkExportUrl(expId, format = 'json') {
  const fmt = ['json', 'csv', 'svg'].includes(String(format || '').toLowerCase())
    ? String(format).toLowerCase()
    : 'json';
  return `${API_BASE_URL}/benchmarks/experiments/${encodeURIComponent(expId)}/export?format=${encodeURIComponent(fmt)}`;
}

export function downloadBenchmarkExport(expId, format = 'json') {
  const fmt = ['json', 'csv', 'svg'].includes(String(format || '').toLowerCase())
    ? String(format).toLowerCase()
    : 'json';
  return apiRequest(
    `/benchmarks/experiments/${encodeURIComponent(expId)}/export?format=${encodeURIComponent(fmt)}`,
    { expectBlob: true, timeoutMs: 30000 }
  );
}

export function listAnnotations() {
  return apiRequest('/benchmarks/annotations', { timeoutMs: 20000 });
}

export function createAnnotation(payload) {
  return apiRequest('/benchmarks/annotations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 25000,
  });
}

export function deleteAnnotation(annId) {
  return apiRequest(`/benchmarks/annotations/${encodeURIComponent(annId)}`, {
    method: 'DELETE',
    timeoutMs: 20000,
  });
}
