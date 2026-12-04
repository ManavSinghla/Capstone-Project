/**
 * api.router.js — Top-level API router
 * All routes are mounted under /api/v1 (set in app.js).
 * Conforms to PRD Section 9.1 & Milestone 4 Specifications.
 */

import { Router } from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import { runComplianceCheck, resolveAblationFlags } from '../compliance-engine/index.js';
import { normalizeDeclarations } from '../compliance-engine/normalizer.js';
import { reconcileMultiPanelObservations } from '../compliance-engine/cross-panel-reconciler.js';
import { assessEvidenceCompleteness, FIELD_TO_RULE_MAP } from '../compliance-engine/evidence-completeness.js';
import {
  computeAllDetectabilityMaps,
  synthesizeRegionTelemetry,
} from '../compliance-engine/detectability-map.js';
import { evaluateNegativeEvidence } from '../compliance-engine/negative-evidence.js';
import {
  computeMeasurementIntervals,
  evaluateIntervalVerdict,
} from '../compliance-engine/measurement-uncertainty.js';
import {
  evaluateAdaptiveCaptureAndTermination,
  SessionLifecycleStatus,
} from '../compliance-engine/adaptive-optimizer.js';
import { uploadMiddleware, magicNumberValidationMiddleware } from '../middlewares/upload.middleware.js';
import { attachInspectorContext, assertRecordAccess } from '../middlewares/auth.middleware.js';
import { sendImageToOcrService, reconcileViewsWithOcrService } from '../services/ocr-client.service.js';
import { sha256File, moveToInspectionDir } from '../services/file-storage.service.js';
import { generateCompliancePdfStream } from '../services/pdf-report.service.js';
import { analyzeSlackFill } from '../compliance-engine/slack-fill.js';
import { calculatePenaltiesAndNotice } from '../compliance-engine/penalty-calculator.js';
import {
  inspectionsStore,
  saveInspectionRecord,
  getInspectionRecord,
  SAFE_INSPECTION_ID_RE,
} from '../services/inspection-repository.service.js';
import {
  runBenchmarkExperiment,
  listBenchmarkExperiments,
  getBenchmarkExperiment,
  exportBenchmarkExperiment,
  createGroundTruthAnnotation,
  listGroundTruthAnnotations,
  getGroundTruthAnnotation,
  deleteGroundTruthAnnotation,
} from '../services/benchmark.service.js';
import { env } from '../config/env.js';

export { inspectionsStore, getInspectionRecord };

let cachedMlMetrics = null;
function loadMlMetrics() {
  if (cachedMlMetrics) return cachedMlMetrics;
  try {
    const raw = fs.readFileSync(new URL('../compliance-engine/ml-metrics.json', import.meta.url), 'utf-8');
    cachedMlMetrics = JSON.parse(raw);
  } catch {
    cachedMlMetrics = null;
  }
  return cachedMlMetrics;
}

const router = Router();
router.use((req, res, next) => (req.inspectorContext ? next() : attachInspectorContext(req, res, next)));

const ALLOWED_DECLARATION_FIELDS = new Set([
  'mrp',
  'unit_sale_price',
  'net_quantity',
  'mfg_date',
  'expiry_date',
  'manufacturer',
  'country_of_origin',
  'customer_care',
  'generic_name',
]);

export function enrichInspectionRecord(record) {
  if (!record) return null;
  const slackFill = analyzeSlackFill({
    packageShape: record.packageShape,
    dimensions: record.dimensions,
    netQuantityDecl: record.declarations?.net_quantity,
    genericName: record.declarations?.generic_name?.normalizedValue?.name || '',
    productName: record.productName,
  });

  const penaltyInfo = calculatePenaltiesAndNotice({
    inspectionId: record.inspectionId,
    productName: record.productName,
    brandName: record.brandName,
    manufacturerDecl: record.declarations?.manufacturer,
    evaluations: record.evaluations || [],
    overallStatus: record.overallStatus,
  });

  const merklePayload = `${record.inspectionId}:${record.productName}:${record.overallStatus}:${JSON.stringify(record.declarations || {})}:${JSON.stringify(record.evaluations || [])}`;
  const merkleHash = crypto.createHash('sha256').update(merklePayload).digest('hex');

  const declEntries = Object.entries(record.declarations || {});
  const mlRecoveredFields = declEntries
    .filter(([, val]) => val?.extractionSource === 'ML_HYBRID')
    .map(([key, val]) => ({ field: key, mlConfidence: val.mlConfidence ?? val.confidence }));
  const regexFieldsCount = declEntries.filter(([, val]) => val?.extractionSource !== 'ML_HYBRID').length;

  const mlAnalysis = record.mlAnalysis
    ? {
        ...record.mlAnalysis,
        ml_recovered_fields: mlRecoveredFields,
        regex_extracted_count: regexFieldsCount,
      }
    : mlRecoveredFields.length > 0
      ? {
          classifier_model: 'TfidfFeatureUnion+LogisticRegression',
          dark_pattern_model: 'StandardScaler+MLP(32,16)',
          blocks_classified: Array.isArray(record.textBlocks) ? record.textBlocks.length : 0,
          dark_pattern_score: 0,
          dark_pattern_risk: 'LOW',
          prominence_warnings: [],
          ml_recovered_fields: mlRecoveredFields,
          regex_extracted_count: regexFieldsCount,
        }
      : null;

  return {
    ...record,
    slackFill,
    penaltyInfo,
    mlAnalysis,
    merkleHash,
    digitalEvidenceCertificate: {
      statutoryAct: 'Section 63 Bharatiya Sakshya Adhiniyam, 2023',
      formerAct: 'Section 65B Indian Evidence Act, 1872',
      merkleHash,
      isTamperEvident: true,
      timestamp: record.createdAt || new Date().toISOString(),
    },
  };
}

function sanitizeInspection(record) {
  if (!record) return null;
  const enriched = enrichInspectionRecord(record);
  const { internalImagePath, ...safeRecord } = enriched; // eslint-disable-line no-unused-vars
  if (Array.isArray(safeRecord.images)) {
    safeRecord.images = safeRecord.images.map(({ filePath, rawOcrParsed, ...rest }) => rest); // eslint-disable-line no-unused-vars
  }
  return safeRecord;
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch { /* ignore */ }
}

// Verified legal rule catalog for LM(PC) Rules 2011 (as amended 2021/2022)
export const DEFAULT_RULES = [
  {
    id: 'rv-mrp-001',
    ruleCode: 'RULE_6_1_E_MRP',
    title: 'Maximum Retail Price (MRP) inclusive of all taxes',
    legalCitation: 'Rule 6(1)(e) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-usp-001',
    ruleCode: 'RULE_6_11_USP',
    title: 'Unit Sale Price (USP) per standard base unit',
    legalCitation: 'Rule 6(11) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 779(E), 2021 & GSR 247(E), 2022',
    isProvisional: true, // Matches prisma/seed.js & docs/legal_references.md until gazette exemptions verified
    isActive: true,
  },
  {
    id: 'rv-font-001',
    ruleCode: 'RULE_7_FONT_SIZE',
    title: 'Minimum numeral and letter font height based on PDP area',
    legalCitation: 'Rule 7, Table-I of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-mfg-001',
    ruleCode: 'RULE_6_1_A_MANUFACTURER',
    title: 'Name and complete address of manufacturer or packer',
    legalCitation: 'Rule 6(1)(a) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-origin-001',
    ruleCode: 'RULE_6_1_AA_ORIGIN',
    title: 'Country of origin for imported goods',
    legalCitation: 'Rule 6(1)(aa) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-generic-001',
    ruleCode: 'RULE_6_1_B_GENERIC_NAME',
    title: 'Generic or common name of the commodity',
    legalCitation: 'Rule 6(1)(b) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-qty-001',
    ruleCode: 'RULE_6_1_C_NET_QUANTITY',
    title: 'Net quantity in standard metric units',
    legalCitation: 'Rule 6(1)(c) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-mfgdate-001',
    ruleCode: 'RULE_6_1_D_MFG_DATE',
    title: 'Month and year of manufacture or packing',
    legalCitation: 'Rule 6(1)(d) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-expiry-001',
    ruleCode: 'RULE_6_1_DA_EXPIRY',
    title: 'Best before or use-by date for consumption',
    legalCitation: 'Rule 6(1)(da) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 830(E), dated 3 September 2011',
    isProvisional: false,
    isActive: true,
  },
  {
    id: 'rv-care-001',
    ruleCode: 'RULE_6_2_CUSTOMER_CARE',
    title: 'Customer care details for consumer grievance redressal',
    legalCitation: 'Rule 6(2) of the Legal Metrology (Packaged Commodities) Rules, 2011',
    gazetteRef: 'GSR 779(E), 2021',
    isProvisional: false,
    isActive: true,
  },
];

// Curated demo presets for testing the HITL Dashboard & Evaluation Dataset
export const PRESETS = [
  {
    id: 'preset-compliant-biscuit',
    name: 'Parle-G Glucose Biscuits (Fully Compliant)',
    productName: 'Parle-G Gold Biscuits',
    brandName: 'Parle',
    packageShape: 'RECTANGULAR',
    dimensions: { height_cm: 15, width_cm: 8, depth_cm: 4 },
    imageUrl: 'https://images.unsplash.com/photo-1558961363-fa8fdf82db35?auto=format&fit=crop&w=800&q=80',
    quality: { blurScore: 185.4, isBlurry: false, glarePercentage: 2.1, isOverexposed: false },
    textBlocks: [
      {
        id: 'tb-1',
        text: 'Parle-G Gold Glucose Biscuits',
        confidence: 0.98,
        bounding_box: { x_min: 50, y_min: 40, x_max: 350, y_max: 80 },
        estimated_font_height_px: 36,
      },
      {
        id: 'tb-2',
        text: 'Generic Name: Biscuits',
        confidence: 0.97,
        bounding_box: { x_min: 50, y_min: 90, x_max: 220, y_max: 120 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-3',
        text: 'Net Qty: 200 g',
        confidence: 0.96,
        bounding_box: { x_min: 50, y_min: 140, x_max: 180, y_max: 175 },
        estimated_font_height_px: 28,
      },
      {
        id: 'tb-4',
        text: 'MRP Rs. 25.00 (Incl. of all taxes)',
        confidence: 0.99,
        bounding_box: { x_min: 50, y_min: 190, x_max: 380, y_max: 230 },
        estimated_font_height_px: 32,
      },
      {
        id: 'tb-5',
        text: 'USP: Rs. 0.125 / g',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 240, x_max: 230, y_max: 275 },
        estimated_font_height_px: 26,
      },
      {
        id: 'tb-6',
        text: 'Mfg Date: 10/2026',
        confidence: 0.94,
        bounding_box: { x_min: 50, y_min: 290, x_max: 210, y_max: 325 },
        estimated_font_height_px: 25,
      },
      {
        id: 'tb-7',
        text: 'Best Before 6 Months from Mfg',
        confidence: 0.93,
        bounding_box: { x_min: 50, y_min: 340, x_max: 320, y_max: 375 },
        estimated_font_height_px: 25,
      },
      {
        id: 'tb-8',
        text: 'Mfg by: Parle Products Pvt Ltd, V.S. Khandekar Marg, Vile Parle East, Mumbai, Maharashtra - 400057',
        confidence: 0.92,
        bounding_box: { x_min: 50, y_min: 390, x_max: 540, y_max: 450 },
        estimated_font_height_px: 22,
      },
      {
        id: 'tb-9',
        text: 'Country of Origin: India',
        confidence: 0.97,
        bounding_box: { x_min: 50, y_min: 460, x_max: 240, y_max: 495 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-10',
        text: 'Customer Care: 1800 22 7700 | care@parle.biz',
        confidence: 0.96,
        bounding_box: { x_min: 50, y_min: 510, x_max: 420, y_max: 545 },
        estimated_font_height_px: 24,
      },
    ],
  },
  {
    id: 'preset-deceptive-mrp',
    name: 'Spicy Potato Chips (Non-Compliant: Missing Tax Inclusive Phrase)',
    productName: 'Crunchy Hot Masala Chips',
    brandName: 'Crunchies',
    packageShape: 'RECTANGULAR',
    dimensions: { height_cm: 20, width_cm: 12, depth_cm: 3 },
    imageUrl: 'https://images.unsplash.com/photo-1566478989037-eec170784d0b?auto=format&fit=crop&w=800&q=80',
    quality: { blurScore: 142.1, isBlurry: false, glarePercentage: 4.8, isOverexposed: false },
    textBlocks: [
      {
        id: 'tb-1',
        text: 'Hot Masala Potato Chips',
        confidence: 0.98,
        bounding_box: { x_min: 60, y_min: 50, x_max: 360, y_max: 95 },
        estimated_font_height_px: 36,
      },
      {
        id: 'tb-2',
        text: 'Net Wt: 85 g',
        confidence: 0.95,
        bounding_box: { x_min: 60, y_min: 110, x_max: 180, y_max: 145 },
        estimated_font_height_px: 26,
      },
      {
        id: 'tb-3',
        text: 'MRP Rs. 40.00',
        confidence: 0.99,
        bounding_box: { x_min: 60, y_min: 160, x_max: 220, y_max: 200 },
        estimated_font_height_px: 32,
      },
      {
        id: 'tb-4',
        text: 'USP: Rs. 0.47 / g',
        confidence: 0.93,
        bounding_box: { x_min: 60, y_min: 215, x_max: 230, y_max: 250 },
        estimated_font_height_px: 26,
      },
      {
        id: 'tb-5',
        text: 'Mfg: 11/2026',
        confidence: 0.96,
        bounding_box: { x_min: 60, y_min: 265, x_max: 190, y_max: 300 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-6',
        text: 'Customer Care Phone: +91-9876543210',
        confidence: 0.91,
        bounding_box: { x_min: 60, y_min: 315, x_max: 390, y_max: 350 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-7',
        text: 'Mfg by: Snack Masters India, GIDC Industrial Estate, Vadodara, Gujarat - 390010',
        confidence: 0.94,
        bounding_box: { x_min: 60, y_min: 365, x_max: 560, y_max: 420 },
        estimated_font_height_px: 22,
      },
    ],
  },
  {
    id: 'preset-imported-chocolate',
    name: 'Belgian Dark Chocolate (Non-Compliant: Importer without Origin)',
    productName: 'Noir 85% Dark Chocolate',
    brandName: 'ChocoArt',
    packageShape: 'RECTANGULAR',
    dimensions: { height_cm: 18, width_cm: 9, depth_cm: 1.5 },
    imageUrl: 'https://images.unsplash.com/photo-1549007994-cb92caebd54b?auto=format&fit=crop&w=800&q=80',
    quality: { blurScore: 160.0, isBlurry: false, glarePercentage: 1.5, isOverexposed: false },
    textBlocks: [
      {
        id: 'tb-1',
        text: 'Artisan Dark Chocolate Bar',
        confidence: 0.97,
        bounding_box: { x_min: 50, y_min: 40, x_max: 350, y_max: 80 },
        estimated_font_height_px: 32,
      },
      {
        id: 'tb-2',
        text: 'Net Qty: 100 g',
        confidence: 0.98,
        bounding_box: { x_min: 50, y_min: 95, x_max: 180, y_max: 130 },
        estimated_font_height_px: 26,
      },
      {
        id: 'tb-3',
        text: 'MRP Rs. 299.00 (Inclusive of all taxes)',
        confidence: 0.96,
        bounding_box: { x_min: 50, y_min: 145, x_max: 420, y_max: 185 },
        estimated_font_height_px: 30,
      },
      {
        id: 'tb-4',
        text: 'USP: Rs. 2.99 / g',
        confidence: 0.94,
        bounding_box: { x_min: 50, y_min: 200, x_max: 210, y_max: 235 },
        estimated_font_height_px: 25,
      },
      {
        id: 'tb-5',
        text: 'Imported by: Global Confectionery Impex Ltd., DLF Cyber City, Gurugram, Haryana - 122002',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 250, x_max: 560, y_max: 310 },
        estimated_font_height_px: 22,
      },
      {
        id: 'tb-6',
        text: 'Customer Care: care@globalimpex.in',
        confidence: 0.92,
        bounding_box: { x_min: 50, y_min: 325, x_max: 340, y_max: 360 },
        estimated_font_height_px: 24,
      },
    ],
  },
  {
    id: 'preset-blurry-low-confidence',
    name: 'Bottled Energy Drink (Needs Review: Blurry OCR Scan)',
    productName: 'Electrolyte Energy Spark',
    brandName: 'HydroBlast',
    packageShape: 'CYLINDRICAL',
    dimensions: { height_cm: 22, circumference_cm: 20 },
    imageUrl: 'https://images.unsplash.com/photo-1622543925917-763c34d1a86e?auto=format&fit=crop&w=800&q=80',
    quality: { blurScore: 68.2, isBlurry: true, glarePercentage: 12.5, isOverexposed: false },
    textBlocks: [
      {
        id: 'tb-1',
        text: 'HydroBlast Electrolyte Drink',
        confidence: 0.72,
        bounding_box: { x_min: 40, y_min: 60, x_max: 340, y_max: 105 },
        estimated_font_height_px: 34,
      },
      {
        id: 'tb-2',
        text: 'Generic Name: Electrolyte Drink',
        confidence: 0.71,
        bounding_box: { x_min: 40, y_min: 110, x_max: 280, y_max: 140 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-3',
        text: 'Net Content: 500 ml',
        confidence: 0.65,
        bounding_box: { x_min: 40, y_min: 150, x_max: 220, y_max: 180 },
        estimated_font_height_px: 26,
      },
      {
        id: 'tb-4',
        text: 'MRP Rs. 75.00 (Incl. of all taxes)',
        confidence: 0.68,
        bounding_box: { x_min: 40, y_min: 190, x_max: 360, y_max: 225 },
        estimated_font_height_px: 28,
      },
      {
        id: 'tb-5',
        text: 'USP: Rs. 0.15 / ml',
        confidence: 0.62,
        bounding_box: { x_min: 40, y_min: 235, x_max: 210, y_max: 270 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-6',
        text: 'Mfg Date: 08/2026',
        confidence: 0.69,
        bounding_box: { x_min: 40, y_min: 280, x_max: 180, y_max: 310 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-7',
        text: 'Best Before 12 Months from Mfg',
        confidence: 0.70,
        bounding_box: { x_min: 40, y_min: 320, x_max: 310, y_max: 350 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-8',
        text: 'Mfg by: Hydro Tech Beverages, Industrial Area, Solan, Himachal Pradesh - 173229',
        confidence: 0.73,
        bounding_box: { x_min: 40, y_min: 360, x_max: 520, y_max: 410 },
        estimated_font_height_px: 22,
      },
      {
        id: 'tb-9',
        text: 'Country of Origin: India',
        confidence: 0.75,
        bounding_box: { x_min: 40, y_min: 420, x_max: 240, y_max: 450 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-10',
        text: 'Customer Care: 1800 11 2233 | care@hydroblast.com',
        confidence: 0.74,
        bounding_box: { x_min: 40, y_min: 460, x_max: 420, y_max: 490 },
        estimated_font_height_px: 22,
      },
    ],
  },
  {
    id: 'preset-sunflower-oil',
    name: 'Fortune Sunflower Oil 1L Pouch (Fully Compliant)',
    productName: 'Refined Sunflower Oil',
    brandName: 'Fortune',
    packageShape: 'RECTANGULAR',
    dimensions: { height_cm: 26, width_cm: 15, depth_cm: 5 },
    imageUrl: 'https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=800&q=80',
    quality: { blurScore: 175.0, isBlurry: false, glarePercentage: 3.2, isOverexposed: false },
    textBlocks: [
      {
        id: 'tb-1',
        text: 'Fortune Sunlite Refined Sunflower Oil',
        confidence: 0.98,
        bounding_box: { x_min: 50, y_min: 30, x_max: 380, y_max: 75 },
        estimated_font_height_px: 38,
      },
      {
        id: 'tb-2',
        text: 'Generic Name: Edible Vegetable Oil',
        confidence: 0.96,
        bounding_box: { x_min: 50, y_min: 85, x_max: 310, y_max: 115 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-3',
        text: 'Net Quantity: 1 L',
        confidence: 0.97,
        bounding_box: { x_min: 50, y_min: 130, x_max: 210, y_max: 165 },
        estimated_font_height_px: 30,
      },
      {
        id: 'tb-4',
        text: 'MRP Rs. 145.00 (inclusive of all taxes)',
        confidence: 0.99,
        bounding_box: { x_min: 50, y_min: 180, x_max: 410, y_max: 220 },
        estimated_font_height_px: 32,
      },
      {
        id: 'tb-5',
        text: 'USP: Rs. 145.00 / l',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 235, x_max: 240, y_max: 268 },
        estimated_font_height_px: 26,
      },
      {
        id: 'tb-6',
        text: 'Date of Packing: 09/2026',
        confidence: 0.94,
        bounding_box: { x_min: 50, y_min: 285, x_max: 250, y_max: 315 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-7',
        text: 'Best Before 9 Months from Packing',
        confidence: 0.93,
        bounding_box: { x_min: 50, y_min: 330, x_max: 330, y_max: 360 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-8',
        text: 'Manufactured by: Adani Wilmar Limited, Fortune House, Near Navrangpura Railway Crossing, Ahmedabad, Gujarat - 380009',
        confidence: 0.93,
        bounding_box: { x_min: 50, y_min: 380, x_max: 560, y_max: 440 },
        estimated_font_height_px: 22,
      },
      {
        id: 'tb-9',
        text: 'Country of Origin: India',
        confidence: 0.98,
        bounding_box: { x_min: 50, y_min: 455, x_max: 240, y_max: 485 },
        estimated_font_height_px: 24,
      },
      {
        id: 'tb-10',
        text: 'Customer Care Toll Free: 1800 233 9999 | consumercare@adaniwilmar.in',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 500, x_max: 480, y_max: 535 },
        estimated_font_height_px: 22,
      },
    ],
  },
];

/**
 * Computes Principal Display Panel (PDP) area in cm² according to Rule 7.
 * - Rectangular: height * width
 * - Cylindrical: 0.4 * height * circumference (or 0.4 * height * pi * diameter_cm)
 * - Other (irregular): explicit pdpAreaSqCm if positive, else bounding envelope height * width if both positive, else null
 * Returns null if required positive dimensions are missing/invalid.
 */
export function calculatePdpArea(shape, dimensions = {}) {
  if (!dimensions || typeof dimensions !== 'object') return null;
  const s = String(shape || 'RECTANGULAR').toUpperCase();

  if (s === 'OTHER') {
    const explicitArea = Number(dimensions.pdpAreaSqCm ?? dimensions.pdp_area_sq_cm ?? 0);
    if (Number.isFinite(explicitArea) && explicitArea > 0) {
      return parseFloat(explicitArea.toFixed(2));
    }
    const h = Number(dimensions.height_cm ?? dimensions.height ?? 0);
    const w = Number(dimensions.width_cm ?? dimensions.width ?? 0);
    if (Number.isFinite(h) && h > 0 && Number.isFinite(w) && w > 0) {
      return parseFloat((h * w).toFixed(2));
    }
    return null;
  }

  const h = Number(dimensions.height_cm ?? dimensions.height ?? 0);
  if (!Number.isFinite(h) || h <= 0) return null;

  if (s === 'CYLINDRICAL') {
    const c = Number(dimensions.circumference_cm ?? dimensions.circumference ?? 0);
    if (Number.isFinite(c) && c > 0) return parseFloat((0.4 * h * c).toFixed(2));
    const d = Number(dimensions.diameter_cm ?? dimensions.diameter ?? 0);
    if (Number.isFinite(d) && d > 0) return parseFloat((0.4 * h * Math.PI * d).toFixed(2));
    return null;
  }

  const w = Number(dimensions.width_cm ?? dimensions.width ?? 0);
  if (Number.isFinite(w) && w > 0) return parseFloat((h * w).toFixed(2));
  return null;
}

// --- Zod Input Validation Schemas (NFR-3.1 & Milestone 4) ----------------------

const dimensionsSchema = z.object({
  height_cm: z.number().finite().nonnegative().max(10000).optional(),
  width_cm: z.number().finite().nonnegative().max(10000).optional(),
  depth_cm: z.number().finite().nonnegative().max(10000).optional(),
  diameter_cm: z.number().finite().nonnegative().max(10000).optional(),
  circumference_cm: z.number().finite().nonnegative().max(10000).optional(),
  pdpAreaSqCm: z.number().finite().positive().max(1000000).optional(),
}).optional();

const createInspectionSchema = z.object({
  productName: z.string().trim().min(1, 'productName is required').max(200),
  brandName: z.string().trim().max(100).optional(),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL', 'OTHER']).optional(),
  dimensions: dimensionsSchema,
  captureBudget: z.coerce.number().int().min(2).max(20).optional(),
});

const reEvaluateSchema = z.object({
  declarations: z.record(z.any()).default({}),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL', 'OTHER']).default('RECTANGULAR'),
  dimensions: dimensionsSchema.default({}),
  pdpAreaSqCm: z.number().finite().positive().nullable().optional(),
  context: z.object({
    minObservedFontHeightMm: z.number().finite().positive().nullable().optional(),
    fontCalibration: z.any().nullable().optional(),
    allPanelsCovered: z.boolean().optional(),
    conflictRuleCodes: z.record(z.any()).optional(),
    panelType: z.string().trim().max(30).optional(),
    productCategory: z.string().trim().max(40).optional(),
    measurementIntervals: z.array(z.any()).nullable().optional(),
    detectabilitySummary: z.any().nullable().optional(),
    negativeEvidence: z.record(z.any()).nullable().optional(),
    enableNegativeEvidenceGate: z.boolean().optional(),
  }).optional(),
});

const reportGenerateSchema = z.object({
  inspectionId: z.string().trim().max(80).optional(),
  productName: z.string().trim().min(1).max(200),
  brandName: z.string().trim().max(100).optional(),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL', 'OTHER']).optional(),
  dimensions: dimensionsSchema,
  pdpAreaSqCm: z.number().finite().nonnegative().nullable().optional(),
  overallStatus: z.string().optional(),
  declarations: z.record(z.any()).optional(),
  evaluations: z.array(z.any()).optional(),
  quality: z.any().nullable().optional(),
  isDemoMode: z.boolean().optional(),
  isMockOcr: z.boolean().optional(),
  dataSource: z.string().trim().max(40).optional(),
  inspectorName: z.string().trim().max(100).optional(),
  officerDesignation: z.string().trim().max(150).optional(),
  sessionStatus: z.string().optional(),
  terminationReason: z.string().nullable().optional(),
  captureBudget: z.number().int().optional(),
  capturesUsed: z.number().int().optional(),
  detectabilitySummary: z.any().nullable().optional(),
  negativeEvidence: z.any().nullable().optional(),
  measurementIntervals: z.array(z.any()).nullable().optional(),
  prominenceAnalysis: z.any().nullable().optional(),
  captureRecommendations: z.array(z.any()).nullable().optional(),
});

function validateDimensionsForShape(packageShape, dimensions = {}) {
  const s = String(packageShape || 'RECTANGULAR').toUpperCase();
  if (!['RECTANGULAR', 'CYLINDRICAL', 'OTHER'].includes(s)) {
    return "Invalid packageShape. Must be 'RECTANGULAR', 'CYLINDRICAL', or 'OTHER'.";
  }

  if (s === 'OTHER') {
    if (!dimensions || typeof dimensions !== 'object') return null;
    for (const key of ['height_cm', 'width_cm', 'depth_cm', 'diameter_cm', 'circumference_cm', 'pdpAreaSqCm']) {
      if (dimensions[key] !== undefined && dimensions[key] !== null && dimensions[key] !== '') {
        const val = Number(dimensions[key]);
        if (!Number.isFinite(val) || val < 0) {
          return `${key} must be a non-negative finite number for OTHER package shape.`;
        }
      }
    }
    return null;
  }

  if (s === 'CYLINDRICAL') {
    const h = Number(dimensions?.height_cm);
    const c = Number(dimensions?.circumference_cm);
    const d = Number(dimensions?.diameter_cm);
    if (!Number.isFinite(h) || h <= 0) return 'Cylindrical height_cm must be a positive number.';
    if ((!Number.isFinite(c) || c <= 0) && (!Number.isFinite(d) || d <= 0)) {
      return 'Cylindrical circumference_cm (or diameter_cm) must be a positive number.';
    }
    if (dimensions?.depth_cm !== undefined && (!Number.isFinite(Number(dimensions.depth_cm)) || Number(dimensions.depth_cm) < 0)) {
      return 'depth_cm cannot be negative.';
    }
    return null;
  }

  const h = Number(dimensions?.height_cm);
  const w = Number(dimensions?.width_cm);
  if (!Number.isFinite(h) || h <= 0) return 'Rectangular height_cm must be a positive number.';
  if (!Number.isFinite(w) || w <= 0) return 'Rectangular width_cm must be a positive number.';
  if (dimensions?.depth_cm !== undefined && (!Number.isFinite(Number(dimensions.depth_cm)) || Number(dimensions.depth_cm) < 0)) {
    return 'depth_cm must be zero or a positive number.';
  }
  return null;
}

function parseOcrPayload(ocrResult) {
  if (!ocrResult || !Array.isArray(ocrResult.text_blocks)) {
    throw new Error('OCR service returned an invalid response structure (missing text_blocks).');
  }
  const meta = ocrResult.image_metadata || ocrResult.quality || {};
  const illum = ocrResult.illumination_prominence || null;
  return {
    textBlocks: ocrResult.text_blocks,
    isMockOcr: Boolean(ocrResult.is_mock),
    ocrEngine: ocrResult.engine || (ocrResult.is_mock ? 'mock' : 'paddleocr'),
    mlAnalysis: ocrResult.ml_analysis || null,
    fontCalibration: ocrResult.font_calibration || null,
    surfaceMap: ocrResult.surface_map || null,
    detectedPanelType: ocrResult.detected_panel_type || ocrResult.surface_map?.detected_panel_type || null,
    panelDetectionConfidence:
      ocrResult.panel_detection_confidence ?? ocrResult.surface_map?.panel_detection_confidence ?? null,
    imageDimensions: (meta.width && meta.height) ? { width: meta.width, height: meta.height } : null,
    perceptualHash: ocrResult.perceptual_hash || null,
    regionTelemetry: Array.isArray(ocrResult.region_telemetry) ? ocrResult.region_telemetry : null,
    localCalibration: ocrResult.local_calibration || null,
    illuminationProminence: illum,
    quality: {
      blurScore: meta.blur_score ?? 0,
      isBlurry: Boolean(meta.is_blurry),
      glarePercentage: meta.glare_percentage ?? illum?.glare_percentage ?? 0,
      shadowPercentage: meta.shadow_percentage ?? illum?.shadow_percentage ?? 0,
      localContrastMean: illum?.mean_local_contrast ?? null,
      isOverexposed: Boolean((meta.glare_percentage ?? 0) > 15 || meta.is_overexposed),
    },
  };
}

function buildProminenceAnalysis(panelPayloads = [], multiViewProminence = null, mlAnalysis = null) {
  const perViewSummaries = panelPayloads.map((p) => {
    const illum = p.illuminationProminence || p.parsed?.illuminationProminence || null;
    const q = p.quality || {};
    const glarePct = Number(illum?.glare_percentage ?? q.glarePercentage ?? 0);
    const shadowPct = Number(illum?.shadow_percentage ?? q.shadowPercentage ?? 0);
    const contrast = Number(illum?.mean_local_contrast ?? q.localContrastMean ?? 0.35);
    const blur = Number(q.blurScore ?? 120);
    const ri = illum?.risk_indicators || {};
    const cal = p.localCalibration || p.parsed?.localCalibration || null;

    return {
      imageId: p.imageId,
      panelType: p.panelType,
      illuminationNormalized: illum ? Boolean(illum.illumination_normalized !== false) : false,
      glarePercentage: Number(glarePct.toFixed(2)),
      shadowPercentage: Number(shadowPct.toFixed(2)),
      meanLocalContrast: Number(contrast.toFixed(4)),
      riskIndicators: {
        lowPrintedProminence: Boolean(ri.low_printed_prominence || ri.lowPrintedProminence || contrast < 0.18),
        insufficientCharacterHeight: Boolean(ri.insufficient_character_height || ri.insufficientCharacterHeight),
        glareAffected: Boolean(ri.glare_affected || ri.glareAffected || glarePct > 15),
        shadowAffected: Boolean(ri.shadow_affected || ri.shadowAffected || shadowPct > 20),
        poorImageResolution: Boolean(ri.poor_image_resolution || ri.poorImageResolution || blur < 85),
        uncertainVisualEvidence: Boolean(
          ri.uncertain_visual_evidence || ri.uncertainVisualEvidence || (cal && !cal.is_valid)
        ),
      },
      perBlockContrast: illum?.per_block_contrast || [],
    };
  });

  const n = Math.max(1, perViewSummaries.length);
  const meanGlare = Number((perViewSummaries.reduce((a, v) => a + v.glarePercentage, 0) / n).toFixed(2));
  const meanShadow = Number((perViewSummaries.reduce((a, v) => a + v.shadowPercentage, 0) / n).toFixed(2));
  const meanContrast = Number((perViewSummaries.reduce((a, v) => a + v.meanLocalContrast, 0) / n).toFixed(4));

  const aggregatedRisks = {
    lowPrintedProminence: perViewSummaries.some((v) => v.riskIndicators.lowPrintedProminence),
    insufficientCharacterHeight: perViewSummaries.some((v) => v.riskIndicators.insufficientCharacterHeight),
    glareAffected: perViewSummaries.some((v) => v.riskIndicators.glareAffected),
    shadowAffected: perViewSummaries.some((v) => v.riskIndicators.shadowAffected),
    poorImageResolution: perViewSummaries.some((v) => v.riskIndicators.poorImageResolution),
    uncertainVisualEvidence: perViewSummaries.some((v) => v.riskIndicators.uncertainVisualEvidence),
  };

  return {
    advisoryOnly: true,
    illuminationNormalized: perViewSummaries.some((v) => v.illuminationNormalized),
    glarePercentage: meanGlare,
    shadowPercentage: meanShadow,
    meanLocalContrast: meanContrast,
    riskIndicators: aggregatedRisks,
    perViewSummaries,
    multiViewComparisons: multiViewProminence || null,
    warnings: mlAnalysis?.prominence_warnings || [],
  };
}

const VALID_PANEL_TYPES = new Set(['AUTO', 'PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM']);

function normalizePanelType(val) {
  const upper = String(val || 'PDP').trim().toUpperCase();
  return VALID_PANEL_TYPES.has(upper) ? upper : 'PDP';
}

function extractUploadedFiles(req) {
  if (req.file) return [req.file];
  if (Array.isArray(req.files)) return req.files;
  if (req.files && typeof req.files === 'object') {
    return [...(req.files.image || []), ...(req.files.images || [])];
  }
  return [];
}

function cleanupUploadedFiles(files = []) {
  for (const f of files) {
    safeUnlink(f?.path);
  }
}

function parsePanelTypesInput(body = {}, count = 1) {
  let list = [];
  if (body.panelTypes) {
    if (Array.isArray(body.panelTypes)) {
      list = body.panelTypes;
    } else if (typeof body.panelTypes === 'string') {
      try {
        const parsed = JSON.parse(body.panelTypes);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = body.panelTypes.split(',').map((s) => s.trim()).filter(Boolean);
      }
    }
  } else if (Array.isArray(body.panelType)) {
    list = body.panelType;
  } else if (body.panelType) {
    list = [body.panelType];
  }
  return Array.from({ length: count }, (_, idx) => normalizePanelType(list[idx] || list[0] || 'PDP'));
}

/**
 * Sequential 15-step stateful multi-panel OCR + view registration + detectability +
 * correlation-aware fusion + measurement uncertainty + prominence + negative evidence +
 * compliance + adaptive capture optimization pipeline.
 */
export async function processInspectionImagesPipeline({
  inspectionId = 'default-inspection',
  images = [],
  dimensions = {},
  packageShape = 'RECTANGULAR',
  pdpAreaSqCm = null,
  referenceMarkerMm = undefined,
  productCategory = undefined,
  explicitAllPanelsCovered = false,
  forceReocr = false,
  captureBudget = 6,
  stepIndex = 1,
  priorRecommendations = [],
  explicitlyCompleted = false,
  forceComplete = false,
  ablationConfig = undefined,
  ablationFlags: inputAblationFlags = undefined,
  ocrExecutor = sendImageToOcrService,
  reconcileExecutor = reconcileViewsWithOcrService,
}) {
  const ablationFlags = resolveAblationFlags(inputAblationFlags, ablationConfig);
  const panelPayloads = [];
  const usedPanels = new Set();

  // Steps 1–6: Sequential image acquisition, quality, surface estimation, calibration & OCR
  for (const img of images) {
    const requestedPanel = normalizePanelType(img.panelType);
    let parsed = (!forceReocr && img.rawOcrParsed) ? img.rawOcrParsed : null;
    if (!parsed) {
      const ocrResult = await ocrExecutor(img.filePath, requestedPanel, {
        height_cm: dimensions?.height_cm,
        width_cm: dimensions?.width_cm,
        packageShape,
        referenceMarkerMm,
      });
      parsed = parseOcrPayload(ocrResult);
      img.rawOcrParsed = parsed;
    }
    img.ocrProcessed = true;

    let resolvedPanel = requestedPanel;
    if (requestedPanel === 'AUTO') {
      let candidate = parsed.detectedPanelType || parsed.surfaceMap?.panel_type || 'PDP';
      if (candidate === 'AUTO') candidate = 'PDP';
      if (candidate === 'SIDE_LEFT' && usedPanels.has('SIDE_LEFT') && !usedPanels.has('SIDE_RIGHT')) {
        candidate = 'SIDE_RIGHT';
      } else if (candidate === 'TOP' && usedPanels.has('TOP') && !usedPanels.has('BOTTOM')) {
        candidate = 'BOTTOM';
      }
      resolvedPanel = normalizePanelType(candidate);
      if (resolvedPanel === 'AUTO') resolvedPanel = 'PDP';
      img.panelType = resolvedPanel;
      img.panelAutoDetected = true;
    }
    usedPanels.add(resolvedPanel);

    const taggedBlocks = (parsed.textBlocks || []).map((b) => ({
      ...b,
      panel_type: resolvedPanel,
    }));

    // Pure-JS fallback adapter when mocked ocrExecutor omits region_telemetry
    const regionTelemetry =
      Array.isArray(parsed.regionTelemetry) && parsed.regionTelemetry.length === 16
        ? parsed.regionTelemetry
        : synthesizeRegionTelemetry({
            quality: parsed.quality,
            surfaceMap: parsed.surfaceMap,
            localCalibration: parsed.localCalibration,
            fontCalibration: parsed.fontCalibration,
            imageDimensions: parsed.imageDimensions,
            textBlocks: taggedBlocks,
          });

    img.quality = parsed.quality;
    img.surfaceMap = parsed.surfaceMap;
    img.detectedPanelType = parsed.detectedPanelType || resolvedPanel;
    img.panelDetectionConfidence = parsed.panelDetectionConfidence ?? null;
    img.imageDimensions = parsed.imageDimensions;
    img.mlAnalysis = parsed.mlAnalysis;
    img.fontCalibration = parsed.fontCalibration;
    img.perceptualHash = parsed.perceptualHash;
    img.regionTelemetry = regionTelemetry;
    img.localCalibration = parsed.localCalibration;
    img.illuminationProminence = parsed.illuminationProminence;

    panelPayloads.push({
      imageId: img.id,
      panelType: resolvedPanel,
      quality: parsed.quality,
      surfaceMap: parsed.surfaceMap,
      textBlocks: taggedBlocks,
      parsed,
      ocrEngine: parsed.ocrEngine,
      perceptualHash: parsed.perceptualHash,
      regionTelemetry,
      localCalibration: parsed.localCalibration,
      fontCalibration: parsed.fontCalibration,
      illuminationProminence: parsed.illuminationProminence,
      imageDimensions: parsed.imageDimensions,
    });
  }

  // Step 4 & Step 8 (Initial): Pure-JS correlation clustering & conflict detection
  let reconciled = reconcileMultiPanelObservations(panelPayloads, null, { ablationFlags });

  let reconcileRemote = null;
  if (panelPayloads.length > 0 && typeof reconcileExecutor === 'function') {
    reconcileRemote = await reconcileExecutor({
      package_shape: packageShape,
      detected_fields: Object.keys(reconciled.reconciledDeclarations),
      conflict_fields: reconciled.conflicts.map((c) => c.field),
      views: panelPayloads.map((p) => ({
        image_id: p.imageId,
        panel_type: p.panelType,
        surface_map: p.surfaceMap || { panel_type: p.panelType, boundary_detected: false },
        text_blocks: p.textBlocks,
        blur_score: p.quality?.blurScore ?? 120,
        glare_percentage: p.quality?.glarePercentage ?? 0,
        perceptual_hash: p.perceptualHash || null,
        local_calibration: p.localCalibration || null,
        illumination_prominence: p.illuminationProminence || null,
        image_dimensions: p.imageDimensions || null,
      })),
    });

    if (reconcileRemote?.registration) {
      reconciled = reconcileMultiPanelObservations(panelPayloads, reconcileRemote.registration, {
        ablationFlags,
      });
    }
  }

  // Step 7: Declaration-specific 4x4 detectability mapping
  const detectabilitySummary = computeAllDetectabilityMaps({
    views: panelPayloads,
    pdpAreaSqCm,
    packageShape,
    viewCorrelationMap: reconciled.viewCorrelationGroups,
    ablationFlags,
  });

  // Step 9: Physical measurement uncertainty estimation (Monte Carlo 95% CI)
  const measurementIntervals = computeMeasurementIntervals({
    panelPayloads,
    pdpAreaSqCm,
    inspectionId,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    ablationFlags,
  });

  const primaryPayload =
    panelPayloads.find((p) => p.panelType === 'PDP') || panelPayloads[0];

  const calibratedPanel =
    panelPayloads.find((p) => p.panelType === 'PDP' && (p.localCalibration?.is_calibrated || p.parsed?.fontCalibration?.is_calibrated))
    || panelPayloads.find((p) => p.localCalibration?.is_calibrated || p.parsed?.fontCalibration?.is_calibrated)
    || primaryPayload;

  const fontCalibration = calibratedPanel?.parsed?.fontCalibration || null;
  const minObservedFontHeightMm = fontCalibration?.is_calibrated
    ? fontCalibration.min_statutory_font_mm
    : null;

  // Step 10: Lighting-invariant visual prominence analysis (advisoryOnly)
  const prominenceAnalysis = buildProminenceAnalysis(
    panelPayloads,
    reconcileRemote?.multi_view_prominence || reconcileRemote?.registration?.multi_view_prominence || null,
    primaryPayload?.parsed?.mlAnalysis || null
  );

  // Step 11: Negative evidence verification (7-state)
  const neRes = evaluateNegativeEvidence({
    declarations: reconciled.reconciledDeclarations,
    detectabilitySummary,
    views: panelPayloads,
    pdpAreaSqCm,
    packageShape,
    conflicts: reconciled.conflicts,
    ruleVersions: DEFAULT_RULES,
    registrationSummary: reconcileRemote?.registration || null,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    productCategory,
    explicitAllPanelsCovered,
    ablationFlags,
  });

  // Evidence completeness (with negative evidence & detectability summary)
  const completeness = assessEvidenceCompleteness({
    views: panelPayloads,
    packageShape,
    registrationSummary: reconcileRemote?.registration || null,
    coverageSummary: reconcileRemote?.coverage || null,
    captureGuidance: reconcileRemote?.capture_guidance || null,
    reconciledDeclarations: reconciled.reconciledDeclarations,
    conflicts: reconciled.conflicts,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    negativeEvidence: neRes.byField,
    detectabilitySummary,
  });

  const allPanelsCovered = Boolean(explicitAllPanelsCovered) || completeness.allPanelsCovered;

  // Legacy mock Rule 7 adapter: when a mock omits both local_calibration and pixels_per_mm
  // and only provides font_calibration: { is_calibrated: true, min_statutory_font_mm },
  // use scalar minObservedFontHeightMm for Rule 7 while still returning measurementIntervals.
  const hasRealCalibrationOrScale = panelPayloads.some(
    (p) => Boolean(p.localCalibration) || Number(p.fontCalibration?.pixels_per_mm) > 0
  );

  // Step 12: Regulatory compliance evaluation
  const complianceResult = runComplianceCheck({
    declarations: reconciled.reconciledDeclarations,
    textBlocks: reconciled.mergedTextBlocks,
    pdpAreaSqCm,
    ruleVersions: DEFAULT_RULES,
    context: {
      enableNegativeEvidenceGate: true,
      ablationFlags,
      ablationConfig,
      views: panelPayloads,
      packageShape,
      minObservedFontHeightMm,
      fontCalibration,
      measurementIntervals: hasRealCalibrationOrScale ? measurementIntervals : undefined,
      panelType: primaryPayload?.panelType || 'PDP',
      allPanelsCovered,
      conflicts: reconciled.conflicts,
      conflictRuleCodes: completeness.conflictRuleCodes,
      registrationSummary: reconcileRemote?.registration || null,
      viewCorrelationGroups: reconciled.viewCorrelationGroups,
      detectabilitySummary,
      negativeEvidence: neRes.byField,
      productCategory,
    },
  });

  // Steps 13 & 14: Adaptive next-capture optimization & stateful termination
  const primaryLocalCal =
    calibratedPanel?.localCalibration ||
    primaryPayload?.localCalibration ||
    null;

  const adaptive = evaluateAdaptiveCaptureAndTermination({
    negativeEvidence: neRes.byField,
    detectabilitySummary,
    measurementIntervals,
    declarations: complianceResult.declarations,
    conflicts: reconciled.conflicts,
    views: panelPayloads,
    packageShape,
    capturesUsed: panelPayloads.length,
    captureBudget,
    stepIndex,
    priorRecommendations,
    localCalibration: primaryLocalCal,
    explicitlyCompleted,
    forceComplete,
    ablationFlags,
  });

  const anyMock = panelPayloads.some((p) => p.parsed?.isMockOcr);
  const localCalibrations = panelPayloads.map((p) => ({
    imageId: p.imageId,
    panelType: p.panelType,
    ...(p.localCalibration || {
      method: p.fontCalibration?.is_calibrated ? 'PACKAGE_CONTOUR' : 'UNCALIBRATED',
      is_calibrated: Boolean(p.fontCalibration?.is_calibrated),
      is_valid: Boolean(p.fontCalibration?.is_calibrated),
      global_px_per_mm: p.fontCalibration?.pixels_per_mm ?? null,
    }),
  }));

  return {
    declarations: complianceResult.declarations,
    evaluations: complianceResult.evaluations,
    overallStatus: complianceResult.overallStatus,
    textBlocks: reconciled.mergedTextBlocks,
    quality: primaryPayload?.quality || null,
    imageDimensions: primaryPayload?.parsed?.imageDimensions || null,
    mlAnalysis: primaryPayload?.parsed?.mlAnalysis || null,
    fontCalibration,
    isMockOcr: anyMock,
    ocrEngine: primaryPayload?.parsed?.ocrEngine || (anyMock ? 'mock' : 'paddleocr'),
    pipelineStep: 15,
    sessionStatus: adaptive.sessionStatus,
    captureBudget: adaptive.captureBudget,
    capturesUsed: adaptive.capturesUsed,
    terminationReason: adaptive.terminationReason,
    unresolvedDeclarations: adaptive.unresolvedDeclarations,
    detectabilitySummary,
    measurementIntervals,
    negativeEvidence: neRes.byField,
    complianceDecisionEvidence: neRes.evidenceList,
    evidenceCorrelationGroups: reconciled.evidenceCorrelationGroups,
    viewCorrelationGroups: reconciled.viewCorrelationGroups,
    captureRecommendations: adaptive.captureRecommendations,
    localCalibrations,
    prominenceAnalysis,
    multiPanelSummary: {
      panelCount: panelPayloads.length,
      allPanelsCovered,
      coveredPanels: completeness.coveredPanels,
      missingRequiredPanels: completeness.missingRequiredPanels,
      coverageRatio: completeness.coverageRatio,
      independentViewCount: completeness.independentViewCount,
      surfaces: completeness.surfaces,
      registration: completeness.registration,
      captureGuidance: completeness.captureGuidance,
      conflicts: completeness.conflicts,
      conflictRuleCodes: completeness.conflictRuleCodes,
      declarationProvenance: reconciled.declarationProvenance,
      negativeEvidenceSummary: completeness.negativeEvidenceSummary,
      overallMeanDetectability: completeness.overallMeanDetectability,
    },
  };
}

function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: 'Validation error: invalid request payload.',
        issues: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    req.validatedBody = result.data;
    next();
  };
}

// --- API Routes --------------------------------------------------------------

/**
 * GET /api/v1/status
 * Health & readiness probe.
 */
router.get('/status', (req, res) => {
  res.json({
    success: true,
    message: 'Legal Metrology Compliance API is running.',
    milestone: 4,
    activeRulesCount: DEFAULT_RULES.length,
    presetsCount: PRESETS.length,
  });
});

/**
 * GET /api/v1/rules
 * List all active statutory rule definitions (PRD 9.1).
 */
router.get('/rules', (req, res) => {
  res.json({
    success: true,
    rules: DEFAULT_RULES,
  });
});

/**
 * GET /api/v1/presets
 * Return evaluation presets covering compliant and violation test cases.
 */
router.get('/presets', (req, res) => {
  res.json({
    success: true,
    presets: PRESETS,
  });
});

/**
 * GET / POST /api/v1/presets/:id/evaluate
 * Immediate end-to-end evaluation of a demo preset against the authoritative compliance engine.
 * Preserves legacy preset behavior without activating spatial negative-evidence blocking
 * unless explicitly requested via ?spatial=true or body.enableNegativeEvidenceGate=true.
 */
function evaluatePresetHandler(req, res) {
  const preset = PRESETS.find((p) => p.id === req.params.id);
  if (!preset) {
    return res.status(404).json({ success: false, error: `Preset '${req.params.id}' not found.` });
  }

  const pdpAreaSqCm = calculatePdpArea(preset.packageShape, preset.dimensions);
  const enableSpatial =
    req.query?.spatial === 'true' || req.body?.enableNegativeEvidenceGate === true;

  const checkResult = runComplianceCheck({
    textBlocks: preset.textBlocks,
    pdpAreaSqCm,
    ruleVersions: DEFAULT_RULES,
    context: enableSpatial
      ? { enableNegativeEvidenceGate: true, packageShape: preset.packageShape }
      : {}, // Never fabricate minObservedFontHeightMm
  });

  const inspectionId = `insp-preset-${preset.id}`;
  const inspectionRecord = {
    inspectionId,
    ownerId: null,
    productName: preset.productName,
    brandName: preset.brandName,
    packageShape: preset.packageShape,
    dimensions: preset.dimensions,
    pdpAreaSqCm,
    quality: preset.quality,
    textBlocks: preset.textBlocks,
    declarations: checkResult.declarations,
    evaluations: checkResult.evaluations,
    overallStatus: checkResult.overallStatus,
    ...(checkResult.negativeEvidence ? { negativeEvidence: checkResult.negativeEvidence } : {}),
    ...(checkResult.detectabilitySummary ? { detectabilitySummary: checkResult.detectabilitySummary } : {}),
    isDemoMode: true,
    isMockOcr: false,
    dataSource: 'DEMO_PRESET',
    imageDimensions: { width: 600, height: 600 },
    createdAt: new Date().toISOString(),
  };

  saveInspectionRecord(inspectionId, inspectionRecord);

  res.json({
    success: true,
    ...sanitizeInspection(inspectionRecord),
  });
}

router.get('/presets/:id/evaluate', evaluatePresetHandler);
router.post('/presets/:id/evaluate', evaluatePresetHandler);

/**
 * POST /api/v1/inspections
 * Initialize a new inspection session (PRD 9.1).
 */
router.post('/inspections', validateBody(createInspectionSchema), (req, res) => {
  const {
    productName,
    brandName,
    packageShape = 'RECTANGULAR',
    dimensions = packageShape === 'OTHER' ? {} : { height_cm: 15, width_cm: 10, depth_cm: 5 },
    captureBudget = 6,
  } = req.validatedBody;
  const dimErr = validateDimensionsForShape(packageShape, dimensions);
  if (dimErr) {
    return res.status(400).json({ success: false, error: dimErr });
  }

  const inspectionId = `insp-${crypto.randomUUID().slice(0, 8)}`;
  const pdpAreaSqCm = calculatePdpArea(packageShape, dimensions);
  const ownerId = req.inspectorContext?.inspectorId ?? null;

  const newInspection = {
    inspectionId,
    ownerId,
    productName,
    brandName: brandName || null,
    packageShape,
    dimensions,
    pdpAreaSqCm,
    pdpAreaSource:
      packageShape === 'OTHER'
        ? dimensions?.pdpAreaSqCm > 0
          ? 'EXPLICIT'
          : pdpAreaSqCm > 0
            ? 'IRREGULAR_ENVELOPE'
            : 'UNMEASURABLE'
        : 'MEASURED_DIMENSIONS',
    status: 'INITIALIZED',
    sessionStatus: SessionLifecycleStatus.INSPECTION_IN_PROGRESS,
    captureBudget,
    capturesUsed: 0,
    terminationReason: 'Inspection initialized; awaiting label captures.',
    pipelineStep: 0,
    images: [],
    declarations: {},
    evaluations: [],
    overallStatus: 'NEEDS_REVIEW',
    isDemoMode: false,
    isMockOcr: false,
    dataSource: 'REAL_OCR',
    createdAt: new Date().toISOString(),
  };

  saveInspectionRecord(inspectionId, newInspection);

  res.status(201).json({
    success: true,
    inspection: sanitizeInspection(newInspection),
  });
});

/**
 * POST /api/v1/inspections/:id/images
 * Upload package panel image (PRD 9.1) with magic number verification.
 */
router.post(
  '/inspections/:id/images',
  uploadMiddleware.single('image'),
  magicNumberValidationMiddleware,
  async (req, res, next) => {
    try {
      const inspection = getInspectionRecord(req.params.id);
      if (!inspection) {
        safeUnlink(req.file?.path);
        return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
      }

      try {
        assertRecordAccess(inspection, req.inspectorContext);
      } catch (authErr) {
        safeUnlink(req.file?.path);
        return res.status(authErr.statusCode || 403).json({ success: false, error: authErr.message });
      }

      if (!req.file) {
        return res.status(400).json({ success: false, error: 'No image file uploaded.' });
      }

      const sha256 = await sha256File(req.file.path);
      const relativePath = await moveToInspectionDir(req.file.path, inspection.inspectionId, req.file.filename);
      const storedPath = path.join(env.STORAGE_DIR, relativePath);

      const imageInfo = {
        id: crypto.randomUUID(),
        filename: req.file.filename,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        sha256,
        panelType: normalizePanelType(req.body.panelType),
        filePath: storedPath,
        ocrProcessed: false,
        uploadedAt: new Date().toISOString(),
      };

      inspection.images.push(imageInfo);
      inspection.internalImagePath = inspection.internalImagePath || storedPath;
      saveInspectionRecord(req.params.id, inspection);

      const { filePath, ...publicImageInfo } = imageInfo; // eslint-disable-line no-unused-vars
      res.json({
        success: true,
        image: publicImageInfo,
      });
    } catch (err) {
      safeUnlink(req.file?.path);
      next(err);
    }
  }
);

router.get('/inspections/:id/process', (req, res) => {
  res.status(405).json({
    success: false,
    error: `Method Not Allowed. Use POST /api/v1/inspections/${req.params.id}/process to trigger OCR processing, or GET /api/v1/inspections/${req.params.id} to fetch results.`,
  });
});

function applyPipelineResultToInspection(inspection, pipelineResult) {
  inspection.textBlocks = pipelineResult.textBlocks;
  inspection.quality = pipelineResult.quality;
  inspection.imageDimensions = pipelineResult.imageDimensions;
  inspection.mlAnalysis = pipelineResult.mlAnalysis;
  inspection.fontCalibration = pipelineResult.fontCalibration;
  inspection.declarations = pipelineResult.declarations;
  inspection.evaluations = pipelineResult.evaluations;
  inspection.overallStatus = pipelineResult.overallStatus;
  inspection.multiPanelSummary = pipelineResult.multiPanelSummary;
  inspection.allPanelsCovered = pipelineResult.multiPanelSummary.allPanelsCovered;
  inspection.sessionStatus = pipelineResult.sessionStatus;
  inspection.captureBudget = pipelineResult.captureBudget;
  inspection.capturesUsed = (inspection.images || []).filter((i) => i.ocrProcessed).length;
  inspection.terminationReason = pipelineResult.terminationReason;
  inspection.pipelineStep = pipelineResult.pipelineStep;
  inspection.unresolvedDeclarations = pipelineResult.unresolvedDeclarations;
  inspection.detectabilitySummary = pipelineResult.detectabilitySummary;
  inspection.measurementIntervals = pipelineResult.measurementIntervals;
  inspection.negativeEvidence = pipelineResult.negativeEvidence;
  inspection.complianceDecisionEvidence = pipelineResult.complianceDecisionEvidence;
  inspection.evidenceCorrelationGroups = pipelineResult.evidenceCorrelationGroups;
  inspection.viewCorrelationGroups = pipelineResult.viewCorrelationGroups;
  inspection.captureRecommendations = pipelineResult.captureRecommendations;
  inspection.captureRecommendationsHistory = [
    ...(inspection.captureRecommendationsHistory || []),
    ...(pipelineResult.captureRecommendations || []),
  ].slice(-30);
  inspection.localCalibrations = pipelineResult.localCalibrations;
  inspection.prominenceAnalysis = pipelineResult.prominenceAnalysis;
  inspection.status = 'COMPLETED';
  inspection.ocrError = null;
  inspection.isMockOcr = pipelineResult.isMockOcr;
  inspection.ocrEngine = pipelineResult.ocrEngine;
  inspection.dataSource = pipelineResult.isMockOcr ? 'MOCK_OCR' : 'REAL_OCR';
}

/**
 * POST /api/v1/inspections/:id/process
 * Trigger (or retry) OCR & compliance evaluation for an existing inspection session.
 * Never falls back silently to sample preset data when OCR fails.
 */
router.post('/inspections/:id/process', async (req, res, next) => {
  try {
    const inspection = getInspectionRecord(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(inspection, req.inspectorContext);

    if (!inspection.images || inspection.images.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No uploaded image is attached to this inspection. Upload an image before processing.',
      });
    }

    const forceReocr = req.query.force === 'true' || req.body?.force === true;
    const captureBudget = Number(req.body?.captureBudget ?? inspection.captureBudget ?? 6);
    const stepIndex = (inspection.pipelineStep || 0) + 1;

    let pipelineResult;
    try {
      pipelineResult = await processInspectionImagesPipeline({
        inspectionId: inspection.inspectionId,
        images: inspection.images,
        dimensions: inspection.dimensions,
        packageShape: inspection.packageShape,
        pdpAreaSqCm: inspection.pdpAreaSqCm,
        productCategory: inspection.productCategory,
        explicitAllPanelsCovered: Boolean(inspection.allPanelsCovered),
        forceReocr,
        captureBudget: Number.isFinite(captureBudget) ? Math.max(2, Math.min(20, captureBudget)) : 6,
        stepIndex,
        priorRecommendations: inspection.captureRecommendationsHistory || [],
      });
    } catch (ocrErr) {
      console.error(`[OCR ERROR] Inspection ${inspection.inspectionId} OCR failed:`, ocrErr.message);
      inspection.status = 'OCR_FAILED';
      inspection.overallStatus = 'OCR_FAILED';
      inspection.ocrError = ocrErr.message;
      inspection.textBlocks = [];
      inspection.declarations = {};
      inspection.evaluations = [];
      // Do NOT burn captureBudget on OCR_FAILED
      inspection.capturesUsed = (inspection.images || []).filter((i) => i.ocrProcessed).length;
      saveInspectionRecord(req.params.id, inspection);

      return res.status(502).json({
        success: false,
        status: 'OCR_FAILED',
        error: `OCR processing failed: ${ocrErr.message}`,
        inspection: sanitizeInspection(inspection),
      });
    }

    applyPipelineResultToInspection(inspection, pipelineResult);
    saveInspectionRecord(req.params.id, inspection);

    res.json({
      success: true,
      inspection: sanitizeInspection(inspection),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/inspections/process
 * Unified one-shot (or incremental via existingInspectionId) multipart upload processing.
 * Never falls back silently to sample data if OCR fails.
 */
router.post(
  '/inspections/process',
  uploadMiddleware.fields([
    { name: 'image', maxCount: 1 },
    { name: 'images', maxCount: 6 },
  ]),
  magicNumberValidationMiddleware,
  async (req, res, next) => {
    const uploadedFiles = extractUploadedFiles(req);
    try {
      const existingInspectionId = req.body.existingInspectionId
        ? String(req.body.existingInspectionId).trim()
        : null;
      const existingRecord = existingInspectionId ? getInspectionRecord(existingInspectionId) : null;

      if (existingInspectionId && !existingRecord && uploadedFiles.length === 0) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(404).json({
          success: false,
          error: `Existing inspection '${existingInspectionId}' not found.`,
        });
      }

      if (existingRecord) {
        assertRecordAccess(existingRecord, req.inspectorContext);
        if (
          existingRecord.sessionStatus === SessionLifecycleStatus.INSPECTION_COMPLETED &&
          req.body.reopen !== true &&
          req.body.reopen !== 'true'
        ) {
          cleanupUploadedFiles(uploadedFiles);
          return res.status(409).json({
            success: false,
            error: 'Inspection session is already completed. Pass reopen=true to add captures.',
          });
        }
      }

      const inspectionId = existingRecord
        ? existingRecord.inspectionId
        : existingInspectionId && SAFE_INSPECTION_ID_RE.test(existingInspectionId)
        ? existingInspectionId
        : `insp-${crypto.randomUUID().slice(0, 8)}`;

      const productName = req.body.productName
        ? String(req.body.productName).trim().slice(0, 200) || 'Uploaded Commodity Label'
        : existingRecord?.productName || 'Uploaded Commodity Label';
      const brandName = req.body.brandName
        ? String(req.body.brandName).trim().slice(0, 100)
        : existingRecord?.brandName || null;
      const packageShape = req.body.packageShape
        ? String(req.body.packageShape).toUpperCase()
        : existingRecord?.packageShape || 'RECTANGULAR';

      if (!['RECTANGULAR', 'CYLINDRICAL', 'OTHER'].includes(packageShape)) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(400).json({
          success: false,
          error: "Invalid packageShape. Must be 'RECTANGULAR', 'CYLINDRICAL', or 'OTHER'.",
        });
      }

      let dimensions =
        existingRecord?.dimensions ??
        (packageShape === 'OTHER' ? {} : { height_cm: 15, width_cm: 10, depth_cm: 5 });
      if (req.body.dimensions !== undefined) {
        if (typeof req.body.dimensions === 'string') {
          try {
            dimensions = JSON.parse(req.body.dimensions);
          } catch {
            cleanupUploadedFiles(uploadedFiles);
            return res.status(400).json({
              success: false,
              error: 'Invalid JSON in dimensions field.',
            });
          }
        } else if (typeof req.body.dimensions === 'object' && req.body.dimensions !== null) {
          dimensions = req.body.dimensions;
        } else {
          cleanupUploadedFiles(uploadedFiles);
          return res.status(400).json({ success: false, error: 'dimensions must be a JSON object.' });
        }
      }

      const dimErr = validateDimensionsForShape(packageShape, dimensions);
      if (dimErr) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(400).json({ success: false, error: dimErr });
      }

      let captureBudget = existingRecord?.captureBudget ?? 6;
      if (req.body.captureBudget !== undefined && req.body.captureBudget !== '') {
        const parsedBudget = Number(req.body.captureBudget);
        if (!Number.isInteger(parsedBudget) || parsedBudget < 2 || parsedBudget > 20) {
          cleanupUploadedFiles(uploadedFiles);
          return res.status(400).json({
            success: false,
            error: 'captureBudget must be an integer between 2 and 20.',
          });
        }
        captureBudget = parsedBudget;
      }

      const pdpAreaSqCm = calculatePdpArea(packageShape, dimensions);
      const ownerId = existingRecord
        ? existingRecord.ownerId ?? null
        : req.inspectorContext?.inspectorId ?? null;

      if (uploadedFiles.length > 0 || (existingRecord && existingRecord.images?.length > 0)) {
        const panelTypes = parsePanelTypesInput(req.body, uploadedFiles.length);
        const newImageEntries = [];

        for (let idx = 0; idx < uploadedFiles.length; idx += 1) {
          const file = uploadedFiles[idx];
          const sha256 = await sha256File(file.path);
          const relativePath = await moveToInspectionDir(file.path, inspectionId, file.filename);
          const storedPath = path.join(env.STORAGE_DIR, relativePath);

          newImageEntries.push({
            id: crypto.randomUUID(),
            inspectionId,
            filename: file.filename,
            originalName: file.originalname,
            sizeBytes: file.size,
            mimeType: file.mimetype,
            sha256,
            panelType: panelTypes[idx] || 'PDP',
            filePath: storedPath,
            ocrProcessed: false,
            uploadedAt: new Date().toISOString(),
          });
        }

        const combinedImages = [...(existingRecord?.images || []), ...newImageEntries];
        const primaryMetaSource = newImageEntries[0] || combinedImages[0];
        const imageMetadata = {
          inspectionId,
          filename: primaryMetaSource.filename,
          originalName: primaryMetaSource.originalName,
          sizeBytes: primaryMetaSource.sizeBytes,
          mimeType: primaryMetaSource.mimeType,
          sha256: primaryMetaSource.sha256,
        };

        const refMm = req.body.referenceMarkerMm ? Number(req.body.referenceMarkerMm) : undefined;
        const explicitAllPanelsCovered =
          Boolean(existingRecord?.explicitAllPanelsCovered) ||
          req.body.allPanelsCovered === true ||
          req.body.allPanelsCovered === 'true';
        const productCategory = req.body.productCategory
          ? String(req.body.productCategory).trim().slice(0, 40)
          : existingRecord?.productCategory;

        let pipelineResult;
        try {
          pipelineResult = await processInspectionImagesPipeline({
            inspectionId,
            images: combinedImages,
            dimensions,
            packageShape,
            pdpAreaSqCm,
            referenceMarkerMm: Number.isFinite(refMm) && refMm > 0 ? refMm : undefined,
            productCategory,
            explicitAllPanelsCovered,
            captureBudget,
            stepIndex: (existingRecord?.pipelineStep || 0) + 1,
            priorRecommendations: existingRecord?.captureRecommendationsHistory || [],
          });
        } catch (ocrErr) {
          console.error(`[OCR ERROR] Multi-panel inspection ${inspectionId} OCR failed:`, ocrErr.message);
          if (existingRecord) {
            for (const entry of newImageEntries) {
              safeUnlink(entry.filePath);
            }
          }
          const processedCount = (existingRecord?.images || []).filter((i) => i.ocrProcessed).length;
          const failedRecord = {
            ...(existingRecord || {}),
            success: false,
            status: 'OCR_FAILED',
            inspectionId,
            ownerId,
            productName,
            brandName,
            packageShape,
            dimensions,
            pdpAreaSqCm,
            quality: existingRecord?.quality || null,
            imageMetadata: existingRecord?.imageMetadata || imageMetadata,
            images: existingRecord ? existingRecord.images : combinedImages,
            internalImagePath: existingRecord
              ? (existingRecord.internalImagePath || existingRecord.images?.[0]?.filePath || null)
              : (combinedImages[0]?.filePath || null),
            textBlocks: existingRecord?.textBlocks || [],
            declarations: existingRecord?.declarations || {},
            evaluations: existingRecord?.evaluations || [],
            overallStatus: existingRecord ? existingRecord.overallStatus : 'OCR_FAILED',
            sessionStatus: existingRecord?.sessionStatus || SessionLifecycleStatus.INSPECTION_IN_PROGRESS,
            captureBudget,
            capturesUsed: processedCount,
            ocrError: ocrErr.message,
            isDemoMode: false,
            isMockOcr: false,
            dataSource: 'REAL_OCR',
            createdAt: existingRecord?.createdAt || new Date().toISOString(),
          };
          saveInspectionRecord(inspectionId, failedRecord);

          return res.status(502).json({
            success: false,
            status: 'OCR_FAILED',
            error: `OCR processing failed: ${ocrErr.message}`,
            ...sanitizeInspection(failedRecord),
          });
        }

        const inspectionRecord = {
          ...(existingRecord || {}),
          success: true,
          status: 'COMPLETED',
          inspectionId,
          ownerId,
          productName,
          brandName,
          packageShape,
          dimensions,
          pdpAreaSqCm,
          pdpAreaSource:
            packageShape === 'OTHER'
              ? dimensions?.pdpAreaSqCm > 0
                ? 'EXPLICIT'
                : pdpAreaSqCm > 0
                  ? 'IRREGULAR_ENVELOPE'
                  : 'UNMEASURABLE'
              : 'MEASURED_DIMENSIONS',
          productCategory,
          explicitAllPanelsCovered,
          imageMetadata,
          images: combinedImages,
          internalImagePath: combinedImages[0]?.filePath || null,
          isDemoMode: false,
          createdAt: existingRecord?.createdAt || new Date().toISOString(),
        };
        applyPipelineResultToInspection(inspectionRecord, pipelineResult);

        saveInspectionRecord(inspectionId, inspectionRecord);
        return res.json(sanitizeInspection(inspectionRecord));
      }

      // Non-file requests: must explicitly provide presetId (demo mode) or textBlocks
      let textBlocks = [];
      let quality = null;
      let isDemoMode = false;
      let dataSource = 'TEXT_BLOCKS';

      if (req.body.presetId) {
        const preset = PRESETS.find((p) => p.id === req.body.presetId);
        if (!preset) {
          return res.status(404).json({ success: false, error: `Preset '${req.body.presetId}' not found.` });
        }
        textBlocks = preset.textBlocks;
        quality = preset.quality;
        isDemoMode = true;
        dataSource = 'DEMO_PRESET';
      } else if (Array.isArray(req.body.textBlocks)) {
        textBlocks = req.body.textBlocks;
      } else {
        return res.status(400).json({
          success: false,
          error: 'No image file, presetId, or textBlocks provided.',
        });
      }

      const { declarations, evaluations, overallStatus } = runComplianceCheck({
        textBlocks,
        pdpAreaSqCm,
        ruleVersions: DEFAULT_RULES,
        context: {},
      });

      const inspectionRecord = {
        success: true,
        status: 'COMPLETED',
        inspectionId,
        ownerId,
        productName,
        brandName,
        packageShape,
        dimensions,
        pdpAreaSqCm,
        quality,
        imageMetadata: null,
        textBlocks,
        declarations,
        evaluations,
        overallStatus,
        sessionStatus: SessionLifecycleStatus.INSPECTION_COMPLETED,
        captureBudget,
        capturesUsed: 0,
        pipelineStep: 15,
        isDemoMode,
        isMockOcr: false,
        dataSource,
        createdAt: new Date().toISOString(),
      };

      saveInspectionRecord(inspectionId, inspectionRecord);
      return res.json(sanitizeInspection(inspectionRecord));
    } catch (error) {
      cleanupUploadedFiles(uploadedFiles);
      next(error);
    }
  }
);

/**
 * POST /api/v1/inspections/:id/captures
 * Incremental multi-view capture endpoint (Steps 1–15).
 * Appends new capture(s) to existing session, updates detectability/fusion/uncertainty/negative evidence.
 * Rejects 409 if sessionStatus === 'INSPECTION_COMPLETED' unless reopen=true.
 * Does NOT burn captureBudget on 400/422/OCR_FAILED.
 */
router.post(
  '/inspections/:id/captures',
  uploadMiddleware.fields([
    { name: 'image', maxCount: 1 },
    { name: 'images', maxCount: 6 },
  ]),
  magicNumberValidationMiddleware,
  async (req, res, next) => {
    const uploadedFiles = extractUploadedFiles(req);
    try {
      const existingRecord = getInspectionRecord(req.params.id);
      if (!existingRecord) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
      }

      assertRecordAccess(existingRecord, req.inspectorContext);

      const reopen = req.body?.reopen === true || req.body?.reopen === 'true';
      if (existingRecord.sessionStatus === SessionLifecycleStatus.INSPECTION_COMPLETED && !reopen) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(409).json({
          success: false,
          error: 'Inspection session is already completed. Pass reopen=true to add further captures.',
        });
      }

      if (uploadedFiles.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'At least one image file must be provided to /captures.',
        });
      }

      let captureBudget = existingRecord.captureBudget ?? 6;
      if (req.body.captureBudget !== undefined && req.body.captureBudget !== '') {
        const parsedBudget = Number(req.body.captureBudget);
        if (!Number.isInteger(parsedBudget) || parsedBudget < 2 || parsedBudget > 20) {
          cleanupUploadedFiles(uploadedFiles);
          return res.status(400).json({
            success: false,
            error: 'captureBudget must be an integer between 2 and 20.',
          });
        }
        captureBudget = parsedBudget;
      }

      const packageShape = req.body.packageShape
        ? String(req.body.packageShape).toUpperCase()
        : existingRecord.packageShape || 'RECTANGULAR';
      if (!['RECTANGULAR', 'CYLINDRICAL', 'OTHER'].includes(packageShape)) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(400).json({
          success: false,
          error: "Invalid packageShape. Must be 'RECTANGULAR', 'CYLINDRICAL', or 'OTHER'.",
        });
      }

      let dimensions = existingRecord.dimensions || {};
      if (req.body.dimensions !== undefined) {
        if (typeof req.body.dimensions === 'string') {
          try {
            dimensions = JSON.parse(req.body.dimensions);
          } catch {
            cleanupUploadedFiles(uploadedFiles);
            return res.status(400).json({ success: false, error: 'Invalid JSON in dimensions field.' });
          }
        } else if (typeof req.body.dimensions === 'object' && req.body.dimensions !== null) {
          dimensions = req.body.dimensions;
        } else {
          cleanupUploadedFiles(uploadedFiles);
          return res.status(400).json({ success: false, error: 'dimensions must be a JSON object.' });
        }
      }
      const dimErr = validateDimensionsForShape(packageShape, dimensions);
      if (dimErr) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(400).json({ success: false, error: dimErr });
      }

      const pdpAreaSqCm = calculatePdpArea(packageShape, dimensions);
      const panelTypes = parsePanelTypesInput(req.body, uploadedFiles.length);
      const newImageEntries = [];

      for (let idx = 0; idx < uploadedFiles.length; idx += 1) {
        const file = uploadedFiles[idx];
        const sha256 = await sha256File(file.path);
        const relativePath = await moveToInspectionDir(
          file.path,
          existingRecord.inspectionId,
          file.filename
        );
        const storedPath = path.join(env.STORAGE_DIR, relativePath);

        newImageEntries.push({
          id: crypto.randomUUID(),
          inspectionId: existingRecord.inspectionId,
          filename: file.filename,
          originalName: file.originalname,
          sizeBytes: file.size,
          mimeType: file.mimetype,
          sha256,
          panelType: panelTypes[idx] || 'PDP',
          filePath: storedPath,
          ocrProcessed: false,
          uploadedAt: new Date().toISOString(),
        });
      }

      const candidateImages = [...(existingRecord.images || []), ...newImageEntries];
      const refMm = req.body.referenceMarkerMm ? Number(req.body.referenceMarkerMm) : undefined;
      const productCategory = req.body.productCategory
        ? String(req.body.productCategory).trim().slice(0, 40)
        : existingRecord.productCategory;
      const explicitAllPanelsCovered =
        Boolean(existingRecord.explicitAllPanelsCovered) ||
        req.body.allPanelsCovered === true ||
        req.body.allPanelsCovered === 'true';

      let pipelineResult;
      try {
        pipelineResult = await processInspectionImagesPipeline({
          inspectionId: existingRecord.inspectionId,
          images: candidateImages,
          dimensions,
          packageShape,
          pdpAreaSqCm,
          referenceMarkerMm: Number.isFinite(refMm) && refMm > 0 ? refMm : undefined,
          productCategory,
          explicitAllPanelsCovered,
          captureBudget,
          stepIndex: (existingRecord.pipelineStep || 0) + 1,
          priorRecommendations: existingRecord.captureRecommendationsHistory || [],
        });
      } catch (ocrErr) {
        // Clean up failed new upload files so failed OCR does NOT burn budget or corrupt session
        for (const entry of newImageEntries) {
          safeUnlink(entry.filePath);
        }
        const currentCapturesUsed = (existingRecord.images || []).filter((i) => i.ocrProcessed).length;
        existingRecord.capturesUsed = currentCapturesUsed;
        existingRecord.captureBudget = captureBudget;
        existingRecord.ocrError = ocrErr.message;
        saveInspectionRecord(existingRecord.inspectionId, existingRecord);

        return res.status(502).json({
          success: false,
          status: 'OCR_FAILED',
          error: `OCR processing failed: ${ocrErr.message}`,
          inspectionId: existingRecord.inspectionId,
          capturesUsed: currentCapturesUsed,
          captureBudget,
          inspection: sanitizeInspection(existingRecord),
        });
      }

      existingRecord.packageShape = packageShape;
      existingRecord.dimensions = dimensions;
      existingRecord.pdpAreaSqCm = pdpAreaSqCm;
      existingRecord.productCategory = productCategory;
      existingRecord.explicitAllPanelsCovered = explicitAllPanelsCovered;
      existingRecord.images = candidateImages;
      existingRecord.internalImagePath = existingRecord.internalImagePath || candidateImages[0]?.filePath || null;
      applyPipelineResultToInspection(existingRecord, pipelineResult);

      saveInspectionRecord(existingRecord.inspectionId, existingRecord);
      const safe = sanitizeInspection(existingRecord);
      return res.json({
        success: true,
        ...safe,
        inspection: safe,
      });
    } catch (error) {
      cleanupUploadedFiles(uploadedFiles);
      next(error);
    }
  }
);

/**
 * POST /api/v1/inspections/:id/complete
 * Explicitly transitions session to INSPECTION_COMPLETED (or MANUAL_REVIEW_REQUIRED if
 * unresolved mandatory items remain and forceComplete !== true).
 */
router.post('/inspections/:id/complete', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);

    const forceComplete = Boolean(req.body?.forceComplete);
    const customReason = req.body?.terminationReason ? String(req.body.terminationReason).trim() : null;

    let sessionStatus;
    let terminationReason;
    let unresolvedDeclarations = record.unresolvedDeclarations || [];

    if (record.negativeEvidence && Object.keys(record.negativeEvidence).length > 0) {
      const adaptive = evaluateAdaptiveCaptureAndTermination({
        negativeEvidence: record.negativeEvidence,
        detectabilitySummary: record.detectabilitySummary || null,
        measurementIntervals: record.measurementIntervals || [],
        declarations: record.declarations || {},
        conflicts: record.multiPanelSummary?.conflicts || [],
        views: (record.images || []).map((i) => ({ imageId: i.id, panelType: i.panelType })),
        packageShape: record.packageShape || 'RECTANGULAR',
        capturesUsed: record.capturesUsed ?? (record.images || []).filter((i) => i.ocrProcessed).length,
        captureBudget: record.captureBudget ?? 6,
        stepIndex: (record.pipelineStep || 0) + 1,
        explicitlyCompleted: true,
        forceComplete,
      });
      sessionStatus = adaptive.sessionStatus;
      terminationReason = customReason || adaptive.terminationReason;
      unresolvedDeclarations = adaptive.unresolvedDeclarations;
    } else {
      const unresolvedMandatory = (record.evaluations || [])
        .filter((e) => !e.isProvisional && e.status === 'NEEDS_REVIEW')
        .map((e) => ({
          fieldType: e.ruleCode,
          ruleCode: e.ruleCode,
          state: 'NEEDS_REVIEW',
          reason: e.explanation,
        }));
      unresolvedDeclarations = unresolvedMandatory;
      if (forceComplete || unresolvedMandatory.length === 0) {
        sessionStatus = SessionLifecycleStatus.INSPECTION_COMPLETED;
        terminationReason =
          customReason ||
          (unresolvedMandatory.length === 0
            ? 'Inspection completed cleanly.'
            : `Inspection forcibly completed (${unresolvedMandatory.length} unresolved item(s) flagged).`);
      } else {
        sessionStatus = SessionLifecycleStatus.MANUAL_REVIEW_REQUIRED;
        terminationReason =
          customReason ||
          `Inspection closed with ${unresolvedMandatory.length} unresolved mandatory item(s).`;
      }
    }

    record.sessionStatus = sessionStatus;
    record.terminationReason = terminationReason;
    record.unresolvedDeclarations = unresolvedDeclarations;
    if (sessionStatus === SessionLifecycleStatus.INSPECTION_COMPLETED) {
      record.completedAt = new Date().toISOString();
    }

    saveInspectionRecord(req.params.id, record);
    const safe = sanitizeInspection(record);
    return res.json({
      success: true,
      sessionStatus,
      terminationReason,
      unresolvedDeclarations,
      inspection: safe,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/inspections/:id
 * Fetch full inspection details & results (PRD 9.1).
 */
router.get('/inspections/:id', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);
    res.json({ success: true, inspection: sanitizeInspection(record) });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/inspections/:id/detectability
 */
router.get('/inspections/:id/detectability', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);
    res.json({
      success: true,
      inspectionId: record.inspectionId,
      detectabilitySummary: record.detectabilitySummary || null,
      negativeEvidence: record.negativeEvidence || null,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/inspections/:id/uncertainty
 */
router.get('/inspections/:id/uncertainty', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);
    res.json({
      success: true,
      inspectionId: record.inspectionId,
      measurementIntervals: record.measurementIntervals || [],
      localCalibrations: record.localCalibrations || [],
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/inspections/:id/prominence
 */
router.get('/inspections/:id/prominence', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);
    res.json({
      success: true,
      inspectionId: record.inspectionId,
      prominenceAnalysis: record.prominenceAnalysis || null,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/v1/inspections/:id/declarations/:fieldName
 * Human override of extracted declaration with audit logging and atomic Steps 11–14 re-evaluation.
 */
router.patch('/inspections/:id/declarations/:fieldName', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);

    const { fieldName } = req.params;
    if (!ALLOWED_DECLARATION_FIELDS.has(fieldName)) {
      return res.status(400).json({
        success: false,
        error: `Invalid declaration field '${fieldName}'.`,
      });
    }

    const {
      normalizedValue,
      reset = false,
      overrideReason = 'Inspector Manual Correction',
      inspectorId = req.inspectorContext?.inspectorId || 'INSP-OFFICER',
    } = req.body || {};

    if (reset === true) {
      delete record.declarations[fieldName];
    } else {
      if (!normalizedValue || typeof normalizedValue !== 'object' || Array.isArray(normalizedValue)) {
        return res.status(400).json({ success: false, error: 'normalizedValue object is required.' });
      }

      const currentDecl = record.declarations[fieldName] || {
        rawText: 'Manual Field Entry',
        confidence: 1.0,
        boundingBox: { x_min: 50, y_min: 50, x_max: 300, y_max: 90 },
      };

      record.declarations[fieldName] = {
        ...currentDecl,
        hasConflict: false,
        conflictSummary: null,
        isUserOverridden: true,
        overrideReason,
        overriddenBy: inspectorId,
        overriddenAt: new Date().toISOString(),
        normalizedValue,
      };
    }

    if (record.multiPanelSummary) {
      const resolvedRuleCode = FIELD_TO_RULE_MAP[fieldName];
      record.multiPanelSummary.conflicts = (record.multiPanelSummary.conflicts || []).filter(
        (c) => c.field !== fieldName
      );
      if (resolvedRuleCode && record.multiPanelSummary.conflictRuleCodes) {
        delete record.multiPanelSummary.conflictRuleCodes[resolvedRuleCode];
      }
    }

    const minObservedFontHeightMm = record.fontCalibration?.is_calibrated
      ? record.fontCalibration.min_statutory_font_mm
      : null;
    const allPanelsCovered = Boolean(record.multiPanelSummary?.allPanelsCovered ?? record.allPanelsCovered);
    const conflictRuleCodes = record.multiPanelSummary?.conflictRuleCodes || {};
    const hasSpatialTelemetry = Boolean(
      record.detectabilitySummary || record.negativeEvidence || record.complianceDecisionEvidence
    );

    if (hasSpatialTelemetry) {
      // Re-run Steps 11–14 atomically
      const views = (record.images || []).map((img) => ({
        imageId: img.id,
        panelType: img.panelType,
        surfaceMap: img.surfaceMap,
        localCalibration: img.localCalibration,
      }));

      // Re-evaluate measurement interval verdicts against pdpAreaSqCm
      if (Array.isArray(record.measurementIntervals) && record.measurementIntervals.length > 0) {
        const requiredMm =
          typeof record.pdpAreaSqCm === 'number' && record.pdpAreaSqCm > 0
            ? (record.pdpAreaSqCm <= 50 ? 1.0 : record.pdpAreaSqCm <= 100 ? 1.5 : record.pdpAreaSqCm <= 500 ? 2.5 : record.pdpAreaSqCm <= 2500 ? 4.0 : 6.0)
            : null;
        record.measurementIntervals = record.measurementIntervals.map((mi) => ({
          ...mi,
          requiredMinMm: requiredMm,
          verdict: evaluateIntervalVerdict(mi, requiredMm),
        }));
      }

      const neRes = evaluateNegativeEvidence({
        declarations: record.declarations,
        detectabilitySummary: record.detectabilitySummary || null,
        views,
        pdpAreaSqCm: record.pdpAreaSqCm,
        packageShape: record.packageShape || 'RECTANGULAR',
        conflicts: record.multiPanelSummary?.conflicts || [],
        conflictRuleCodes,
        ruleVersions: DEFAULT_RULES,
        registrationSummary: record.multiPanelSummary?.registration || null,
        viewCorrelationGroups: record.viewCorrelationGroups || null,
        productCategory: record.productCategory,
        explicitAllPanelsCovered: allPanelsCovered,
      });

      const hasRealCal = (record.images || []).some(
        (img) => Boolean(img.localCalibration) || Number(img.fontCalibration?.pixels_per_mm) > 0
      );

      const complianceRes = runComplianceCheck({
        declarations: record.declarations,
        pdpAreaSqCm: record.pdpAreaSqCm,
        ruleVersions: DEFAULT_RULES,
        context: {
          enableNegativeEvidenceGate: true,
          minObservedFontHeightMm,
          fontCalibration: record.fontCalibration || null,
          measurementIntervals: hasRealCal ? record.measurementIntervals : undefined,
          allPanelsCovered,
          conflictRuleCodes,
          productCategory: record.productCategory,
          detectabilitySummary: record.detectabilitySummary || neRes.detectabilitySummary,
          negativeEvidence: neRes.byField,
        },
      });

      record.negativeEvidence = neRes.byField;
      record.complianceDecisionEvidence = neRes.evidenceList;
      record.evaluations = complianceRes.evaluations;
      record.overallStatus = complianceRes.overallStatus;

      if (record.sessionStatus !== SessionLifecycleStatus.INSPECTION_COMPLETED) {
        const adaptive = evaluateAdaptiveCaptureAndTermination({
          negativeEvidence: neRes.byField,
          detectabilitySummary: record.detectabilitySummary || neRes.detectabilitySummary,
          measurementIntervals: record.measurementIntervals || [],
          declarations: record.declarations,
          conflicts: record.multiPanelSummary?.conflicts || [],
          views,
          packageShape: record.packageShape || 'RECTANGULAR',
          capturesUsed: record.capturesUsed ?? (record.images || []).filter((i) => i.ocrProcessed).length,
          captureBudget: record.captureBudget ?? 6,
          stepIndex: (record.pipelineStep || 0) + 1,
          priorRecommendations: record.captureRecommendationsHistory || [],
        });
        record.captureRecommendations = adaptive.captureRecommendations;
        record.sessionStatus = adaptive.sessionStatus;
        record.terminationReason = adaptive.terminationReason;
        record.unresolvedDeclarations = adaptive.unresolvedDeclarations;
      }
    } else {
      const { evaluations, overallStatus } = runComplianceCheck({
        declarations: record.declarations,
        pdpAreaSqCm: record.pdpAreaSqCm,
        ruleVersions: DEFAULT_RULES,
        context: {
          minObservedFontHeightMm,
          fontCalibration: record.fontCalibration || null,
          allPanelsCovered,
          conflictRuleCodes,
          productCategory: record.productCategory,
        },
      });
      record.evaluations = evaluations;
      record.overallStatus = overallStatus;
    }

    saveInspectionRecord(req.params.id, record);

    res.json({
      success: true,
      fieldName,
      declaration: record.declarations[fieldName] || null,
      evaluations: record.evaluations,
      overallStatus: record.overallStatus,
      ...(record.negativeEvidence ? { negativeEvidence: record.negativeEvidence } : {}),
      ...(record.measurementIntervals ? { measurementIntervals: record.measurementIntervals } : {}),
      ...(record.captureRecommendations ? { captureRecommendations: record.captureRecommendations } : {}),
      ...(record.sessionStatus ? { sessionStatus: record.sessionStatus } : {}),
      ...(record.terminationReason ? { terminationReason: record.terminationReason } : {}),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/inspections/:id/report.pdf
 * Export generated legal compliance PDF as binary stream (PRD 9.1 & FR-6.2).
 */
router.get('/inspections/:id/report.pdf', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({
        success: false,
        error: `Inspection '${req.params.id}' not found. Cannot generate report.`,
      });
    }
    assertRecordAccess(record, req.inspectorContext);

    const computedPdp = record.pdpAreaSqCm ?? calculatePdpArea(record.packageShape, record.dimensions);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="compliance-memo-${req.params.id}.pdf"`);

    generateCompliancePdfStream({
      inspectionId: record.inspectionId || req.params.id,
      productName: record.productName || 'Packaged Commodity',
      brandName: record.brandName || '',
      packageShape: record.packageShape || 'RECTANGULAR',
      dimensions: record.dimensions || {},
      pdpAreaSqCm: computedPdp,
      overallStatus: record.overallStatus || 'NEEDS_REVIEW',
      quality: record.quality || {},
      declarations: record.declarations || {},
      evaluations: record.evaluations || [],
      imagePath: record.internalImagePath || null,
      isDemoMode: Boolean(record.isDemoMode),
      isMockOcr: Boolean(record.isMockOcr),
      inspectorName: req.query.inspector || 'Authorized Legal Metrology Inspector',
      officerDesignation: 'Legal Metrology Division, Department of Consumer Affairs',
      sessionStatus: record.sessionStatus || null,
      terminationReason: record.terminationReason || null,
      captureBudget: record.captureBudget ?? null,
      capturesUsed: record.capturesUsed ?? null,
      detectabilitySummary: record.detectabilitySummary || null,
      negativeEvidence: record.negativeEvidence || null,
      measurementIntervals: record.measurementIntervals || null,
      prominenceAnalysis: record.prominenceAnalysis || null,
      captureRecommendations: record.captureRecommendations || null,
    }, res);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/report/generate
 * Direct stateless PDF generation endpoint from live client inspection payload (FR-6.2).
 */
router.post('/report/generate', validateBody(reportGenerateSchema), (req, res, next) => {
  try {
    const data = req.validatedBody;
    const inspectionId = data.inspectionId || `INSP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const packageShape = data.packageShape || 'RECTANGULAR';
    const dimensions = data.dimensions || {};
    const pdpAreaSqCm = data.pdpAreaSqCm ?? calculatePdpArea(packageShape, dimensions);

    // If stored inspection exists, verify access and attach its verified disk image exhibit safely
    const stored = data.inspectionId ? getInspectionRecord(data.inspectionId) : null;
    if (stored) {
      assertRecordAccess(stored, req.inspectorContext);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="compliance-memo-${inspectionId}.pdf"`);

    generateCompliancePdfStream({
      inspectionId,
      productName: data.productName,
      brandName: data.brandName || '',
      packageShape,
      dimensions,
      pdpAreaSqCm,
      overallStatus: data.overallStatus || 'NEEDS_REVIEW',
      quality: data.quality || {},
      declarations: data.declarations || {},
      evaluations: data.evaluations || [],
      imagePath: stored?.internalImagePath || null,
      isDemoMode: Boolean(data.isDemoMode),
      isMockOcr: Boolean(data.isMockOcr),
      inspectorName: data.inspectorName || 'Authorized Legal Metrology Inspector',
      officerDesignation: data.officerDesignation || 'Legal Metrology Division, Central/State Cell',
      sessionStatus: data.sessionStatus ?? stored?.sessionStatus ?? null,
      terminationReason: data.terminationReason ?? stored?.terminationReason ?? null,
      captureBudget: data.captureBudget ?? stored?.captureBudget ?? null,
      capturesUsed: data.capturesUsed ?? stored?.capturesUsed ?? null,
      detectabilitySummary: data.detectabilitySummary ?? stored?.detectabilitySummary ?? null,
      negativeEvidence: data.negativeEvidence ?? stored?.negativeEvidence ?? null,
      measurementIntervals: data.measurementIntervals ?? stored?.measurementIntervals ?? null,
      prominenceAnalysis: data.prominenceAnalysis ?? stored?.prominenceAnalysis ?? null,
      captureRecommendations: data.captureRecommendations ?? stored?.captureRecommendations ?? null,
    }, res);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/compliance/re-evaluate
 * Human-in-the-loop live re-evaluation endpoint.
 * Preserves and forwards allPanelCovered, conflictRuleCodes, fontCalibration, productCategory,
 * measurementIntervals, detectabilitySummary, and negativeEvidence.
 */
router.post('/compliance/re-evaluate', validateBody(reEvaluateSchema), (req, res, next) => {
  try {
    const {
      declarations = {},
      packageShape = 'RECTANGULAR',
      dimensions = {},
      pdpAreaSqCm: providedPdpArea,
      context = {},
    } = req.validatedBody;

    const dimErr = validateDimensionsForShape(packageShape, dimensions);
    if (dimErr) {
      return res.status(400).json({ success: false, error: dimErr });
    }

    const pdpAreaSqCm = providedPdpArea ?? calculatePdpArea(packageShape, dimensions);
    const hasSpatialContext = Boolean(
      context?.enableNegativeEvidenceGate || context?.detectabilitySummary || context?.negativeEvidence
    );

    const checkRes = runComplianceCheck({
      declarations,
      pdpAreaSqCm,
      ruleVersions: DEFAULT_RULES,
      context: {
        minObservedFontHeightMm: context?.minObservedFontHeightMm ?? null,
        fontCalibration: context?.fontCalibration ?? null,
        allPanelsCovered: context?.allPanelsCovered,
        conflictRuleCodes: context?.conflictRuleCodes || {},
        panelType: context?.panelType || 'PDP',
        productCategory: context?.productCategory,
        measurementIntervals: context?.measurementIntervals ?? undefined,
        detectabilitySummary: context?.detectabilitySummary ?? undefined,
        // If detectabilitySummary is provided without locking negativeEvidence, recompute NE from updated declarations
        negativeEvidence: context?.detectabilitySummary ? undefined : (context?.negativeEvidence ?? undefined),
        enableNegativeEvidenceGate: hasSpatialContext,
        packageShape,
      },
    });

    const enriched = enrichInspectionRecord({
      inspectionId: req.body?.inspectionId || 'LIVE-HITL',
      productName: req.body?.productName || 'Inspected Commodity',
      brandName: req.body?.brandName || '',
      packageShape,
      dimensions,
      pdpAreaSqCm,
      declarations: checkRes.declarations,
      evaluations: checkRes.evaluations,
      overallStatus: checkRes.overallStatus,
    });

    res.json({
      success: true,
      pdpAreaSqCm,
      declarations: checkRes.declarations,
      evaluations: checkRes.evaluations,
      overallStatus: checkRes.overallStatus,
      ...(checkRes.detectabilitySummary ? { detectabilitySummary: checkRes.detectabilitySummary } : {}),
      ...(checkRes.negativeEvidence ? { negativeEvidence: checkRes.negativeEvidence } : {}),
      slackFill: enriched?.slackFill || null,
      penaltyInfo: enriched?.penaltyInfo || null,
      merkleHash: enriched?.merkleHash || null,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/inspections/:id/verify
 * Verification & cryptographic audit trail endpoint (Section 63 BSA, 2023).
 * Unowned & preset records remain publicly verifiable; owned records enforce owner/admin access.
 */
router.get('/inspections/:id/verify', (req, res, next) => {
  try {
    const record = getInspectionRecord(req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
    }
    assertRecordAccess(record, req.inspectorContext);
    const enriched = enrichInspectionRecord(record);
    res.json({
      success: true,
      verification: {
        inspectionId: enriched.inspectionId,
        productName: enriched.productName,
        brandName: enriched.brandName,
        overallStatus: enriched.overallStatus,
        merkleHash: enriched.merkleHash,
        statutoryEvidenceSection: 'Section 63 of Bharatiya Sakshya Adhiniyam, 2023',
        isTamperEvident: true,
        slackFill: enriched.slackFill,
        penaltyInfo: enriched.penaltyInfo,
        createdAt: enriched.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

// =============================================================================
//  Benchmark Experiments & Ground-Truth Annotations API (/api/v1/benchmarks/*)
// =============================================================================

const runBenchmarkSchema = z.object({
  experimentName: z.string().trim().max(200).optional(),
  datasetScope: z.enum(['SYNTHETIC', 'SIMULATED', 'REAL_WORLD']).default('SIMULATED'),
  ablationConfig: z.string().trim().max(80).default('full_system'),
});

const createAnnotationSchema = z.object({
  imageHashSha256: z.string().trim().min(8).max(128),
  imageLabel: z.string().trim().min(1).max(200),
  datasetSource: z.string().trim().max(100).default('MANUAL_UPLOAD'),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL', 'OTHER']).default('RECTANGULAR'),
  dimensions: z.record(z.any()).default({}),
  panelType: z.enum(['PDP', 'BACK', 'SIDE_LEFT', 'SIDE_RIGHT', 'TOP', 'BOTTOM']).default('PDP'),
  declarations: z.record(z.any()).default({}),
  missingFields: z.array(z.string()).default([]),
  unreadableFields: z.array(z.string()).default([]),
  measuredFontHeightsMm: z.record(z.number().finite().positive()).nullable().optional(),
  prominenceLabels: z.record(z.any()).nullable().optional(),
  annotatorId: z.string().trim().max(128).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

router.get('/benchmarks/experiments', (req, res, next) => {
  try {
    const experiments = listBenchmarkExperiments(req.inspectorContext);
    res.json({ success: true, experiments });
  } catch (err) {
    next(err);
  }
});

router.post('/benchmarks/run', validateBody(runBenchmarkSchema), async (req, res, next) => {
  try {
    const experiment = await runBenchmarkExperiment({
      ...req.validatedBody,
      inspectorContext: req.inspectorContext,
    });
    res.status(201).json({ success: true, experiment });
  } catch (err) {
    next(err);
  }
});

router.get('/benchmarks/experiments/:expId', (req, res, next) => {
  try {
    const exp = getBenchmarkExperiment(req.params.expId);
    if (!exp) {
      return res.status(404).json({ success: false, error: `Benchmark experiment '${req.params.expId}' not found.` });
    }
    assertRecordAccess(exp, req.inspectorContext);
    res.json({ success: true, experiment: exp });
  } catch (err) {
    next(err);
  }
});

router.get('/benchmarks/experiments/:expId/export', (req, res, next) => {
  try {
    const exp = getBenchmarkExperiment(req.params.expId);
    if (!exp) {
      return res.status(404).json({ success: false, error: `Benchmark experiment '${req.params.expId}' not found.` });
    }
    assertRecordAccess(exp, req.inspectorContext);
    const fmt = String(req.query.format || 'json').toLowerCase();
    if (!['json', 'csv', 'svg'].includes(fmt)) {
      return res.status(400).json({ success: false, error: "format must be 'json', 'csv', or 'svg'." });
    }
    const exported = exportBenchmarkExperiment(exp, fmt);
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.body);
  } catch (err) {
    next(err);
  }
});

router.get('/benchmarks/annotations', (req, res, next) => {
  try {
    const annotations = listGroundTruthAnnotations(req.inspectorContext);
    res.json({ success: true, annotations });
  } catch (err) {
    next(err);
  }
});

router.post('/benchmarks/annotations', validateBody(createAnnotationSchema), async (req, res, next) => {
  try {
    const annotation = await createGroundTruthAnnotation(req.validatedBody, req.inspectorContext);
    res.status(201).json({ success: true, annotation });
  } catch (err) {
    next(err);
  }
});

router.delete('/benchmarks/annotations/:annId', async (req, res, next) => {
  try {
    const ann = getGroundTruthAnnotation(req.params.annId);
    if (!ann) {
      return res.status(404).json({ success: false, error: `Annotation '${req.params.annId}' not found.` });
    }
    assertRecordAccess(ann, req.inspectorContext);
    await deleteGroundTruthAnnotation(req.params.annId);
    res.json({ success: true, deletedId: req.params.annId });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/penalties/calculate
 * Standalone statutory penalty & compounding calculator.
 */
router.post('/penalties/calculate', (req, res) => {
  const penaltyInfo = calculatePenaltiesAndNotice(req.body);
  res.json({ success: true, penaltyInfo });
});

/**
 * GET /api/v1/ml/metrics
 * Returns real dataset composition, regex vs ML ablation benchmarks, and model architecture metadata.
 */
router.get('/ml/metrics', (req, res) => {
  const metrics = loadMlMetrics();
  if (!metrics) {
    return res.status(404).json({ success: false, error: 'ML evaluation report not available.' });
  }
  res.json({ success: true, ...metrics });
});

/**
 * GET /api/v1/ocr/warmup
 * Non-blocking ping to wake up the OCR microservice container on Render free tier.
 */
router.get('/ocr/warmup', (req, res) => {
  const healthUrl = env.OCR_SERVICE_URL.replace(/\/api\/v1\/ocr\/process-image\/?$/, '/health');
  fetch(healthUrl, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  res.json({ success: true, warming: true });
});

export default router;
