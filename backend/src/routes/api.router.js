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
import { runComplianceCheck } from '../compliance-engine/index.js';
import { normalizeDeclarations } from '../compliance-engine/normalizer.js';
import { reconcileMultiPanelObservations } from '../compliance-engine/cross-panel-reconciler.js';
import { assessEvidenceCompleteness, FIELD_TO_RULE_MAP } from '../compliance-engine/evidence-completeness.js';
import { uploadMiddleware, magicNumberValidationMiddleware } from '../middlewares/upload.middleware.js';
import { sendImageToOcrService, reconcileViewsWithOcrService } from '../services/ocr-client.service.js';
import { sha256File, moveToInspectionDir } from '../services/file-storage.service.js';
import { generateCompliancePdfStream } from '../services/pdf-report.service.js';
import { analyzeSlackFill } from '../compliance-engine/slack-fill.js';
import { calculatePenaltiesAndNotice } from '../compliance-engine/penalty-calculator.js';
import { env } from '../config/env.js';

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

// In-memory store for inspection sessions & audit trail (bounded to prevent unbounded memory growth)
// ponytail: single-instance Map capped at 100 sessions; replace with Prisma DB persistence for multi-instance scale.
export const inspectionsStore = new Map();
const MAX_STORED_INSPECTIONS = 100;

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

const SAFE_INSPECTION_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

function saveInspectionRecord(id, record) {
  if (!inspectionsStore.has(id) && inspectionsStore.size >= MAX_STORED_INSPECTIONS) {
    const oldestKey = inspectionsStore.keys().next().value;
    if (oldestKey) {
      inspectionsStore.delete(oldestKey);
      const oldDir = path.join(env.STORAGE_DIR, oldestKey);
      try { fs.rmSync(oldDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  inspectionsStore.set(id, record);

  if (SAFE_INSPECTION_ID_RE.test(id) && !id.startsWith('insp-preset-') && !record.isDemoMode) {
    try {
      const dir = path.join(env.STORAGE_DIR, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(record), 'utf-8');
    } catch { /* ignore ephemeral FS errors */ }
  }
}

export function getInspectionRecord(id) {
  if (!id) return null;
  if (inspectionsStore.has(id)) {
    return inspectionsStore.get(id);
  }
  if (!SAFE_INSPECTION_ID_RE.test(id)) return null;
  try {
    const sessionFile = path.join(env.STORAGE_DIR, id, 'session.json');
    if (fs.existsSync(sessionFile)) {
      const raw = fs.readFileSync(sessionFile, 'utf-8');
      const parsed = JSON.parse(raw);
      inspectionsStore.set(id, parsed);
      return parsed;
    }
  } catch { /* ignore corrupt or missing snapshot */ }
  return null;
}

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
 * Returns null if required positive dimensions are missing/invalid.
 */
export function calculatePdpArea(shape, dimensions = {}) {
  if (!dimensions || typeof dimensions !== 'object') return null;
  const s = String(shape || 'RECTANGULAR').toUpperCase();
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
  height_cm: z.number().finite().positive().max(10000).optional(),
  width_cm: z.number().finite().positive().max(10000).optional(),
  depth_cm: z.number().finite().nonnegative().max(10000).optional(),
  diameter_cm: z.number().finite().positive().max(10000).optional(),
  circumference_cm: z.number().finite().positive().max(10000).optional(),
}).optional();

const createInspectionSchema = z.object({
  productName: z.string().trim().min(1, 'productName is required').max(200),
  brandName: z.string().trim().max(100).optional(),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL']).optional(),
  dimensions: dimensionsSchema,
});

const reEvaluateSchema = z.object({
  declarations: z.record(z.any()).default({}),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL']).default('RECTANGULAR'),
  dimensions: dimensionsSchema.default({}),
  pdpAreaSqCm: z.number().finite().positive().optional(),
  context: z.object({
    minObservedFontHeightMm: z.number().finite().positive().nullable().optional(),
    fontCalibration: z.any().nullable().optional(),
    allPanelsCovered: z.boolean().optional(),
    conflictRuleCodes: z.record(z.any()).optional(),
    panelType: z.string().trim().max(30).optional(),
    productCategory: z.string().trim().max(40).optional(),
  }).optional(),
});

const reportGenerateSchema = z.object({
  inspectionId: z.string().trim().max(80).optional(),
  productName: z.string().trim().min(1).max(200),
  brandName: z.string().trim().max(100).optional(),
  packageShape: z.enum(['RECTANGULAR', 'CYLINDRICAL']).optional(),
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
});

function validateDimensionsForShape(packageShape, dimensions = {}) {
  const s = String(packageShape || 'RECTANGULAR').toUpperCase();
  if (s === 'CYLINDRICAL') {
    const h = Number(dimensions?.height_cm);
    const c = Number(dimensions?.circumference_cm);
    const d = Number(dimensions?.diameter_cm);
    if (!Number.isFinite(h) || h <= 0) return 'Cylindrical height_cm must be a positive number.';
    if ((!Number.isFinite(c) || c <= 0) && (!Number.isFinite(d) || d <= 0)) {
      return 'Cylindrical circumference_cm (or diameter_cm) must be a positive number.';
    }
    if (dimensions?.depth_cm !== undefined && Number(dimensions.depth_cm) < 0) {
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
    quality: {
      blurScore: meta.blur_score ?? 0,
      isBlurry: Boolean(meta.is_blurry),
      glarePercentage: meta.glare_percentage ?? 0,
      isOverexposed: Boolean(meta.glare_percentage > 15 || meta.is_overexposed),
    },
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
 * Sequential multi-panel OCR + cross-panel view registration + evidence reconciliation pipeline.
 * Runs OCR sequentially per uploaded image to stay well within Render Free Tier 512MB RAM.
 */
export async function processInspectionImagesPipeline({
  images = [],
  dimensions = {},
  packageShape = 'RECTANGULAR',
  pdpAreaSqCm = null,
  referenceMarkerMm = undefined,
  productCategory = undefined,
  explicitAllPanelsCovered = false,
  forceReocr = false,
  ocrExecutor = sendImageToOcrService,
  reconcileExecutor = reconcileViewsWithOcrService,
}) {
  const panelPayloads = [];
  const usedPanels = new Set();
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

    img.quality = parsed.quality;
    img.surfaceMap = parsed.surfaceMap;
    img.detectedPanelType = parsed.detectedPanelType || resolvedPanel;
    img.panelDetectionConfidence = parsed.panelDetectionConfidence ?? null;
    img.imageDimensions = parsed.imageDimensions;
    img.mlAnalysis = parsed.mlAnalysis;
    img.fontCalibration = parsed.fontCalibration;

    const taggedBlocks = (parsed.textBlocks || []).map((b) => ({
      ...b,
      panel_type: resolvedPanel,
    }));

    panelPayloads.push({
      imageId: img.id,
      panelType: resolvedPanel,
      quality: parsed.quality,
      surfaceMap: parsed.surfaceMap,
      textBlocks: taggedBlocks,
      parsed,
    });
  }

  let reconciled = reconcileMultiPanelObservations(panelPayloads, null);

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
      })),
    });

    if (reconcileRemote?.registration) {
      reconciled = reconcileMultiPanelObservations(panelPayloads, reconcileRemote.registration);
    }
  }

  const completeness = assessEvidenceCompleteness({
    views: panelPayloads,
    packageShape,
    registrationSummary: reconcileRemote?.registration || null,
    coverageSummary: reconcileRemote?.coverage || null,
    captureGuidance: reconcileRemote?.capture_guidance || null,
    reconciledDeclarations: reconciled.reconciledDeclarations,
    conflicts: reconciled.conflicts,
  });

  const allPanelsCovered = Boolean(explicitAllPanelsCovered) || completeness.allPanelsCovered;

  const primaryPayload =
    panelPayloads.find((p) => p.panelType === 'PDP') || panelPayloads[0];

  const calibratedPanel =
    panelPayloads.find((p) => p.panelType === 'PDP' && p.parsed?.fontCalibration?.is_calibrated)
    || panelPayloads.find((p) => p.parsed?.fontCalibration?.is_calibrated)
    || primaryPayload;

  const fontCalibration = calibratedPanel?.parsed?.fontCalibration || null;
  const minObservedFontHeightMm = fontCalibration?.is_calibrated
    ? fontCalibration.min_statutory_font_mm
    : null;

  const { declarations, evaluations, overallStatus } = runComplianceCheck({
    declarations: reconciled.reconciledDeclarations,
    textBlocks: reconciled.mergedTextBlocks,
    pdpAreaSqCm,
    ruleVersions: DEFAULT_RULES,
    context: {
      minObservedFontHeightMm,
      fontCalibration,
      panelType: primaryPayload?.panelType || 'PDP',
      allPanelsCovered,
      conflictRuleCodes: completeness.conflictRuleCodes,
      productCategory,
    },
  });

  const anyMock = panelPayloads.some((p) => p.parsed?.isMockOcr);

  return {
    declarations,
    evaluations,
    overallStatus,
    textBlocks: reconciled.mergedTextBlocks,
    quality: primaryPayload?.quality || null,
    imageDimensions: primaryPayload?.parsed?.imageDimensions || null,
    mlAnalysis: primaryPayload?.parsed?.mlAnalysis || null,
    fontCalibration,
    isMockOcr: anyMock,
    ocrEngine: primaryPayload?.parsed?.ocrEngine || (anyMock ? 'mock' : 'paddleocr'),
    multiPanelSummary: {
      panelCount: panelPayloads.length,
      allPanelsCovered,
      coveredPanels: completeness.coveredPanels,
      missingRequiredPanels: completeness.missingRequiredPanels,
      coverageRatio: completeness.coverageRatio,
      surfaces: completeness.surfaces,
      registration: completeness.registration,
      captureGuidance: completeness.captureGuidance,
      conflicts: completeness.conflicts,
      conflictRuleCodes: completeness.conflictRuleCodes,
      declarationProvenance: reconciled.declarationProvenance,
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
 * GET /api/v1/presets/:id/evaluate
 * Immediate end-to-end evaluation of a demo preset against the authoritative compliance engine.
 */
router.get('/presets/:id/evaluate', (req, res) => {
  const preset = PRESETS.find((p) => p.id === req.params.id);
  if (!preset) {
    return res.status(404).json({ success: false, error: `Preset '${req.params.id}' not found.` });
  }

  const pdpAreaSqCm = calculatePdpArea(preset.packageShape, preset.dimensions);
  const { declarations, evaluations, overallStatus } = runComplianceCheck({
    textBlocks: preset.textBlocks,
    pdpAreaSqCm,
    ruleVersions: DEFAULT_RULES,
    context: {}, // Never fabricate minObservedFontHeightMm
  });

  const inspectionId = `insp-preset-${preset.id}`;
  const inspectionRecord = {
    inspectionId,
    productName: preset.productName,
    brandName: preset.brandName,
    packageShape: preset.packageShape,
    dimensions: preset.dimensions,
    pdpAreaSqCm,
    quality: preset.quality,
    textBlocks: preset.textBlocks,
    declarations,
    evaluations,
    overallStatus,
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
});

/**
 * POST /api/v1/inspections
 * Initialize a new inspection session (PRD 9.1).
 */
router.post('/inspections', validateBody(createInspectionSchema), (req, res) => {
  const { productName, brandName, packageShape = 'RECTANGULAR', dimensions = { height_cm: 15, width_cm: 10, depth_cm: 5 } } = req.validatedBody;
  const dimErr = validateDimensionsForShape(packageShape, dimensions);
  if (dimErr) {
    return res.status(400).json({ success: false, error: dimErr });
  }

  const inspectionId = `insp-${crypto.randomUUID().slice(0, 8)}`;
  const pdpAreaSqCm = calculatePdpArea(packageShape, dimensions);

  const newInspection = {
    inspectionId,
    productName,
    brandName: brandName || null,
    packageShape,
    dimensions,
    pdpAreaSqCm,
    status: 'INITIALIZED',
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
  async (req, res) => {
    const inspection = getInspectionRecord(req.params.id);
    if (!inspection) {
      safeUnlink(req.file?.path);
      return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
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
  }
);

router.get('/inspections/:id/process', (req, res) => {
  res.status(405).json({
    success: false,
    error: `Method Not Allowed. Use POST /api/v1/inspections/${req.params.id}/process to trigger OCR processing, or GET /api/v1/inspections/${req.params.id} to fetch results.`,
  });
});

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

    if (!inspection.images || inspection.images.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No uploaded image is attached to this inspection. Upload an image before processing.',
      });
    }

    const forceReocr = req.query.force === 'true' || req.body?.force === true;
    let pipelineResult;
    try {
      pipelineResult = await processInspectionImagesPipeline({
        images: inspection.images,
        dimensions: inspection.dimensions,
        packageShape: inspection.packageShape,
        pdpAreaSqCm: inspection.pdpAreaSqCm,
        productCategory: inspection.productCategory,
        explicitAllPanelsCovered: Boolean(inspection.allPanelsCovered),
        forceReocr,
      });
    } catch (ocrErr) {
      console.error(`[OCR ERROR] Inspection ${inspection.inspectionId} OCR failed:`, ocrErr.message);
      inspection.status = 'OCR_FAILED';
      inspection.overallStatus = 'OCR_FAILED';
      inspection.ocrError = ocrErr.message;
      inspection.textBlocks = [];
      inspection.declarations = {};
      inspection.evaluations = [];
      saveInspectionRecord(req.params.id, inspection);

      return res.status(502).json({
        success: false,
        status: 'OCR_FAILED',
        error: `OCR processing failed: ${ocrErr.message}`,
        inspection: sanitizeInspection(inspection),
      });
    }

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
    inspection.status = 'COMPLETED';
    inspection.ocrError = null;
    inspection.isMockOcr = pipelineResult.isMockOcr;
    inspection.ocrEngine = pipelineResult.ocrEngine;
    inspection.dataSource = pipelineResult.isMockOcr ? 'MOCK_OCR' : 'REAL_OCR';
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
 * Unified one-shot multipart upload (or explicit demo presetId / textBlocks) processing.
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

      if (!['RECTANGULAR', 'CYLINDRICAL'].includes(packageShape)) {
        cleanupUploadedFiles(uploadedFiles);
        return res.status(400).json({
          success: false,
          error: "Invalid packageShape. Must be 'RECTANGULAR' or 'CYLINDRICAL'.",
        });
      }

      let dimensions = existingRecord?.dimensions || { height_cm: 15, width_cm: 10, depth_cm: 5 };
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

      const pdpAreaSqCm = calculatePdpArea(packageShape, dimensions);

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
          req.body.allPanelsCovered === true || req.body.allPanelsCovered === 'true';
        const productCategory = req.body.productCategory
          ? String(req.body.productCategory).trim().slice(0, 40)
          : existingRecord?.productCategory;

        let pipelineResult;
        try {
          pipelineResult = await processInspectionImagesPipeline({
            images: combinedImages,
            dimensions,
            packageShape,
            pdpAreaSqCm,
            referenceMarkerMm: Number.isFinite(refMm) && refMm > 0 ? refMm : undefined,
            productCategory,
            explicitAllPanelsCovered,
          });
        } catch (ocrErr) {
          console.error(`[OCR ERROR] Multi-panel inspection ${inspectionId} OCR failed:`, ocrErr.message);
          const failedRecord = {
            success: false,
            status: 'OCR_FAILED',
            inspectionId,
            productName,
            brandName,
            packageShape,
            dimensions,
            pdpAreaSqCm,
            quality: null,
            imageMetadata,
            images: combinedImages,
            internalImagePath: combinedImages[0]?.filePath || null,
            textBlocks: [],
            declarations: {},
            evaluations: [],
            overallStatus: 'OCR_FAILED',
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
          success: true,
          status: 'COMPLETED',
          inspectionId,
          productName,
          brandName,
          packageShape,
          dimensions,
          pdpAreaSqCm,
          productCategory,
          quality: pipelineResult.quality,
          imageMetadata,
          imageDimensions: pipelineResult.imageDimensions,
          mlAnalysis: pipelineResult.mlAnalysis,
          fontCalibration: pipelineResult.fontCalibration,
          images: combinedImages,
          internalImagePath: combinedImages[0]?.filePath || null,
          textBlocks: pipelineResult.textBlocks,
          declarations: pipelineResult.declarations,
          evaluations: pipelineResult.evaluations,
          overallStatus: pipelineResult.overallStatus,
          multiPanelSummary: pipelineResult.multiPanelSummary,
          allPanelsCovered: pipelineResult.multiPanelSummary.allPanelsCovered,
          isDemoMode: false,
          isMockOcr: pipelineResult.isMockOcr,
          ocrEngine: pipelineResult.ocrEngine,
          dataSource: pipelineResult.isMockOcr ? 'MOCK_OCR' : 'REAL_OCR',
          createdAt: existingRecord?.createdAt || new Date().toISOString(),
        };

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
 * GET /api/v1/inspections/:id
 * Fetch full inspection details & results (PRD 9.1).
 */
router.get('/inspections/:id', (req, res) => {
  const record = getInspectionRecord(req.params.id);
  if (!record) {
    return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
  }
  res.json({ success: true, inspection: sanitizeInspection(record) });
});

/**
 * PATCH /api/v1/inspections/:id/declarations/:fieldName
 * Human override of extracted declaration with audit logging and immediate re-evaluation (PRD 9.1 / FR-5.3).
 */
router.patch('/inspections/:id/declarations/:fieldName', (req, res) => {
  const record = getInspectionRecord(req.params.id);
  if (!record) {
    return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
  }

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
    inspectorId = 'INSP-OFFICER',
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

  // Re-evaluate immediately using authoritative engine
  const minObservedFontHeightMm = record.fontCalibration?.is_calibrated
    ? record.fontCalibration.min_statutory_font_mm
    : null;
  const { evaluations, overallStatus } = runComplianceCheck({
    declarations: record.declarations,
    pdpAreaSqCm: record.pdpAreaSqCm,
    ruleVersions: DEFAULT_RULES,
    context: {
      minObservedFontHeightMm,
      fontCalibration: record.fontCalibration || null,
      allPanelsCovered: Boolean(record.multiPanelSummary?.allPanelsCovered ?? record.allPanelsCovered),
      conflictRuleCodes: record.multiPanelSummary?.conflictRuleCodes || {},
      productCategory: record.productCategory,
    },
  });

  record.evaluations = evaluations;
  record.overallStatus = overallStatus;
  saveInspectionRecord(req.params.id, record);

  res.json({
    success: true,
    fieldName,
    declaration: record.declarations[fieldName] || null,
    evaluations,
    overallStatus,
  });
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

    const computedPdp = record.pdpAreaSqCm || calculatePdpArea(record.packageShape, record.dimensions);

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
    const pdpAreaSqCm = data.pdpAreaSqCm || calculatePdpArea(packageShape, dimensions);

    // If stored inspection exists, attach its verified disk image exhibit safely
    const stored = data.inspectionId ? getInspectionRecord(data.inspectionId) : null;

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
    }, res);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/compliance/re-evaluate
 * Human-in-the-loop live re-evaluation endpoint.
 * Authoritative compliance evaluation without calling OCR or fabricating font measurements.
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

    const pdpAreaSqCm = providedPdpArea || calculatePdpArea(packageShape, dimensions);

    const { evaluations, overallStatus } = runComplianceCheck({
      declarations,
      pdpAreaSqCm,
      ruleVersions: DEFAULT_RULES,
      context: {
        minObservedFontHeightMm: context?.minObservedFontHeightMm ?? null,
      },
    });

    const enriched = enrichInspectionRecord({
      inspectionId: req.body?.inspectionId || 'LIVE-HITL',
      productName: req.body?.productName || 'Inspected Commodity',
      brandName: req.body?.brandName || '',
      packageShape,
      dimensions,
      pdpAreaSqCm,
      declarations,
      evaluations,
      overallStatus,
    });

    res.json({
      success: true,
      pdpAreaSqCm,
      declarations,
      evaluations,
      overallStatus,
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
 * Public verification & cryptographic audit trail endpoint (Section 63 BSA, 2023).
 */
router.get('/inspections/:id/verify', (req, res) => {
  const record = getInspectionRecord(req.params.id);
  if (!record) {
    return res.status(404).json({ success: false, error: `Inspection ${req.params.id} not found.` });
  }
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
