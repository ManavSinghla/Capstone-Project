/**
* ocr-client.service.js - HTTP client communicating with Python FastAPI OCR service
*
* Uses native fetch (Node 18+) with streaming multipart FormData.
* Keeps OCR service isolated: no shared disk mounts or external npm packages required.
*/

import fs from 'fs';
import path from 'path';
import { env } from '../config/env.js';

/**
 * Sends an image file from disk to the OCR microservice.
 *
 * @param {string} filePath - Absolute path to the image file on server
 * @param {string} panelType - PanelType enum ('PDP', 'BACK', etc.)
 * @returns {Promise<Object>}
 */
export async function sendImageToOcrService(filePath, panelType = 'PDP', calibrationOptions = {}) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Image file not found at path: ${filePath}`);
  }

  const fileName = path.basename(filePath);
  const fileBytes = await fs.promises.readFile(filePath);

  const maxHttpAttempts = 3;
  const maxNetworkAttempts = 2;
  let lastError;

  for (let attempt = 1; attempt <= maxHttpAttempts; attempt++) {
    // Recreate Blob and FormData for each attempt to avoid consumed stream issues
    const fileBlob = new Blob([fileBytes]);
    const formData = new FormData();
    formData.append('file', fileBlob, fileName);
    formData.append('panel_type', panelType);
    formData.append(
      'enhance_resolution',
      String(calibrationOptions?.enhanceResolution !== false)
    );
    if (calibrationOptions?.height_cm) {
      formData.append('package_height_cm', String(calibrationOptions.height_cm));
    }
    if (calibrationOptions?.width_cm) {
      formData.append('package_width_cm', String(calibrationOptions.width_cm));
    }
    if (calibrationOptions?.packageShape) {
      formData.append('package_shape', String(calibrationOptions.packageShape));
    }
    if (calibrationOptions?.referenceMarkerMm) {
      formData.append('reference_marker_mm', String(calibrationOptions.referenceMarkerMm));
    }

    try {
      const response = await fetch(env.OCR_SERVICE_URL, {
        method: 'POST',
        body: formData,
        headers: {
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(env.OCR_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = await response.text();
        let detail = '';

        // If the upstream reverse proxy (Render / Cloudflare) returned an HTML error page (502 / 503)
        if (
          response.headers.get('content-type')?.includes('text/html') ||
          /^\s*<!doctype/i.test(errorText) ||
          /^\s*<html/i.test(errorText)
        ) {
          if (response.status === 502 || response.status === 503 || response.status === 504) {
            detail = 'OCR service is temporarily unavailable (container waking up or restarting). Please retry in 30 seconds.';
          } else {
            detail = `HTTP ${response.status} HTML error page from reverse proxy.`;
          }
        } else {
          try {
            const json = JSON.parse(errorText);
            detail = json.detail || json.message || errorText;
          } catch {
            detail = errorText.slice(0, 300);
          }
        }

        // Retry on 502/503/504 (Render free-tier cold-start / container wakeup)
        if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxHttpAttempts) {
          console.warn(`[OCR RETRY] OCR service returned ${response.status}. Retrying in 4s (attempt ${attempt}/${maxHttpAttempts})...`);
          await new Promise((r) => setTimeout(r, 4000));
          continue;
        }

        throw new Error(`OCR service HTTP ${response.status}: ${detail}`);
      }

      return await response.json();
    } catch (error) {
      lastError = error;
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new Error(
          `OCR request timed out after ${env.OCR_TIMEOUT_MS}ms. The image may be too large or the service is waking up.`
        );
      }
      if (error.cause?.code === 'ECONNREFUSED' || error.message.includes('fetch failed')) {
        if (attempt < maxNetworkAttempts) {
          console.warn(`[OCR RETRY] Connection failed. Retrying in 3s (attempt ${attempt}/${maxNetworkAttempts})...`);
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        throw new Error(
          `OCR service unreachable at ${env.OCR_SERVICE_URL}. Ensure the Python FastAPI service is running.`
        );
      }
      throw error;
    }
  }

  throw lastError;
}

/**
 * Calls the OCR service /reconcile-views endpoint to perform geometric ORB
 * view registration, multi-surface coverage estimation, and adaptive capture
 * guidance across multiple uploaded panels.
 *
 * Gracefully returns null if the endpoint is unreachable or times out so
 * pure-JS reconciliation in the backend continues uninterrupted.
 *
 * @param {Object} payload - ReconcileViewsRequest body
 * @returns {Promise<Object|null>}
 */
export async function reconcileViewsWithOcrService(payload) {
  if (!payload || !Array.isArray(payload.views) || payload.views.length === 0) {
    return null;
  }

  const baseUrl = String(env.OCR_SERVICE_URL || 'http://localhost:8000/api/v1/ocr/process-image');
  const reconcileUrl = baseUrl.replace(/\/api\/v1\/ocr\/process-image\/?$/, '/api/v1/ocr/reconcile-views');

  try {
    const response = await fetch(reconcileUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Calls the OCR service /calibrate-and-rectify endpoint to obtain local geometric
 * calibration, 4x4 region telemetry, and rectification metadata without running full OCR.
 *
 * Gracefully returns null if unreachable or errored.
 *
 * @param {string} filePath
 * @param {Object} [options]
 * @returns {Promise<Object|null>}
 */
export async function calibrateAndRectifyWithOcrService(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return null;
  }

  const baseUrl = String(env.OCR_SERVICE_URL || 'http://localhost:8000/api/v1/ocr/process-image');
  const calUrl = baseUrl.replace(/\/api\/v1\/ocr\/process-image\/?$/, '/api/v1/ocr/calibrate-and-rectify');

  try {
    const fileBytes = await fs.promises.readFile(filePath);
    const formData = new FormData();
    formData.append('file', new Blob([fileBytes]), path.basename(filePath));
    formData.append('package_shape', String(options.packageShape || 'RECTANGULAR'));
    formData.append('panel_type', String(options.panelType || 'PDP'));
    if (options.height_cm) {
      formData.append('package_height_cm', String(options.height_cm));
    }
    if (options.width_cm) {
      formData.append('package_width_cm', String(options.width_cm));
    }
    if (options.referenceMarkerMm) {
      formData.append('reference_marker_mm', String(options.referenceMarkerMm));
    }
    if (options.includePreview) {
      formData.append('include_preview', 'true');
    }

    const response = await fetch(calUrl, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch {
    return null;
  }
}
