/**
 * clientComplianceEngine.js
 * Client-side evaluation fallback and preset definitions for the HITL Dashboard.
 */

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
        bounding_box: { x_min: 40, y_min: 30, x_max: 380, y_max: 75 },
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-2',
        text: 'Generic Name: Biscuits',
        confidence: 0.97,
        bounding_box: { x_min: 40, y_min: 85, x_max: 240, y_max: 115 },
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-3',
        text: 'Net Qty: 200 g',
        confidence: 0.96,
        bounding_box: { x_min: 40, y_min: 130, x_max: 200, y_max: 165 },
        fieldKey: 'net_quantity',
      },
      {
        id: 'tb-4',
        text: 'MRP Rs. 25.00 (Incl. of all taxes)',
        confidence: 0.99,
        bounding_box: { x_min: 40, y_min: 180, x_max: 420, y_max: 220 },
        fieldKey: 'mrp',
      },
      {
        id: 'tb-5',
        text: 'USP: Rs. 0.125 / g',
        confidence: 0.95,
        bounding_box: { x_min: 40, y_min: 235, x_max: 240, y_max: 270 },
        fieldKey: 'unit_sale_price',
      },
      {
        id: 'tb-6',
        text: 'Mfg Date: 10/2026',
        confidence: 0.94,
        bounding_box: { x_min: 40, y_min: 285, x_max: 220, y_max: 320 },
        fieldKey: 'mfg_date',
      },
      {
        id: 'tb-7',
        text: 'Best Before 6 Months from Mfg',
        confidence: 0.93,
        bounding_box: { x_min: 40, y_min: 335, x_max: 330, y_max: 370 },
        fieldKey: 'expiry_date',
      },
      {
        id: 'tb-8',
        text: 'Mfg by: Parle Products Pvt Ltd, V.S. Khandekar Marg, Vile Parle East, Mumbai, Maharashtra - 400057',
        confidence: 0.92,
        bounding_box: { x_min: 40, y_min: 385, x_max: 560, y_max: 445 },
        fieldKey: 'manufacturer',
      },
      {
        id: 'tb-9',
        text: 'Country of Origin: India',
        confidence: 0.97,
        bounding_box: { x_min: 40, y_min: 460, x_max: 260, y_max: 495 },
        fieldKey: 'country_of_origin',
      },
      {
        id: 'tb-10',
        text: 'Customer Care: 1800 22 7700 | care@parle.biz',
        confidence: 0.96,
        bounding_box: { x_min: 40, y_min: 510, x_max: 450, y_max: 545 },
        fieldKey: 'customer_care',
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
        bounding_box: { x_min: 50, y_min: 40, x_max: 350, y_max: 85 },
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-2',
        text: 'Net Wt: 85 g',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 100, x_max: 180, y_max: 135 },
        fieldKey: 'net_quantity',
      },
      {
        id: 'tb-3',
        text: 'MRP Rs. 40.00', // Missing inclusive of all taxes
        confidence: 0.99,
        bounding_box: { x_min: 50, y_min: 150, x_max: 220, y_max: 190 },
        fieldKey: 'mrp',
      },
      {
        id: 'tb-4',
        text: 'USP: Rs. 0.47 / g',
        confidence: 0.93,
        bounding_box: { x_min: 50, y_min: 205, x_max: 230, y_max: 240 },
        fieldKey: 'unit_sale_price',
      },
      {
        id: 'tb-5',
        text: 'Mfg: 11/2026',
        confidence: 0.96,
        bounding_box: { x_min: 50, y_min: 255, x_max: 190, y_max: 290 },
        fieldKey: 'mfg_date',
      },
      {
        id: 'tb-6',
        text: 'Customer Care Phone: +91-9876543210',
        confidence: 0.91,
        bounding_box: { x_min: 50, y_min: 305, x_max: 410, y_max: 340 },
        fieldKey: 'customer_care',
      },
      {
        id: 'tb-7',
        text: 'Mfg by: Snack Masters India, GIDC Industrial Estate, Vadodara, Gujarat - 390010',
        confidence: 0.94,
        bounding_box: { x_min: 50, y_min: 355, x_max: 560, y_max: 410 },
        fieldKey: 'manufacturer',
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
        bounding_box: { x_min: 40, y_min: 30, x_max: 350, y_max: 70 },
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-2',
        text: 'Net Qty: 100 g',
        confidence: 0.98,
        bounding_box: { x_min: 40, y_min: 85, x_max: 180, y_max: 120 },
        fieldKey: 'net_quantity',
      },
      {
        id: 'tb-3',
        text: 'MRP Rs. 299.00 (Inclusive of all taxes)',
        confidence: 0.96,
        bounding_box: { x_min: 40, y_min: 135, x_max: 430, y_max: 175 },
        fieldKey: 'mrp',
      },
      {
        id: 'tb-4',
        text: 'USP: Rs. 2.99 / g',
        confidence: 0.94,
        bounding_box: { x_min: 40, y_min: 190, x_max: 220, y_max: 225 },
        fieldKey: 'unit_sale_price',
      },
      {
        id: 'tb-5',
        text: 'Imported by: Global Confectionery Impex Ltd., DLF Cyber City, Gurugram, Haryana - 122002',
        confidence: 0.95,
        bounding_box: { x_min: 40, y_min: 240, x_max: 560, y_max: 300 },
        fieldKey: 'manufacturer',
      },
      {
        id: 'tb-6',
        text: 'Customer Care: care@globalimpex.in',
        confidence: 0.92,
        bounding_box: { x_min: 40, y_min: 315, x_max: 350, y_max: 350 },
        fieldKey: 'customer_care',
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
        bounding_box: { x_min: 40, y_min: 50, x_max: 340, y_max: 95 },
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-2',
        text: 'Net Content: 500 ml',
        confidence: 0.65,
        bounding_box: { x_min: 40, y_min: 110, x_max: 230, y_max: 145 },
        fieldKey: 'net_quantity',
      },
      {
        id: 'tb-3',
        text: 'MRP Rs. 75.00 (Incl. of all taxes)',
        confidence: 0.68,
        bounding_box: { x_min: 40, y_min: 160, x_max: 360, y_max: 200 },
        fieldKey: 'mrp',
      },
      {
        id: 'tb-4',
        text: 'USP: Rs. 0.15 / ml',
        confidence: 0.62,
        bounding_box: { x_min: 40, y_min: 215, x_max: 220, y_max: 250 },
        fieldKey: 'unit_sale_price',
      },
      {
        id: 'tb-5',
        text: 'Mfg Date: 08/2026',
        confidence: 0.69,
        bounding_box: { x_min: 40, y_min: 265, x_max: 180, y_max: 295 },
        fieldKey: 'mfg_date',
      },
      {
        id: 'tb-6',
        text: 'Best Before 12 Months from Mfg',
        confidence: 0.70,
        bounding_box: { x_min: 40, y_min: 310, x_max: 310, y_max: 340 },
        fieldKey: 'expiry_date',
      },
      {
        id: 'tb-7',
        text: 'Mfg by: Hydro Tech Beverages, Industrial Area, Solan, Himachal Pradesh - 173229',
        confidence: 0.73,
        bounding_box: { x_min: 40, y_min: 355, x_max: 520, y_max: 405 },
        fieldKey: 'manufacturer',
      },
      {
        id: 'tb-8',
        text: 'Country of Origin: India',
        confidence: 0.75,
        bounding_box: { x_min: 40, y_min: 415, x_max: 240, y_max: 445 },
        fieldKey: 'country_of_origin',
      },
      {
        id: 'tb-9',
        text: 'Customer Care: 1800 11 2233 | care@hydroblast.com',
        confidence: 0.74,
        bounding_box: { x_min: 40, y_min: 455, x_max: 420, y_max: 485 },
        fieldKey: 'customer_care',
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
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-2',
        text: 'Generic Name: Edible Vegetable Oil',
        confidence: 0.96,
        bounding_box: { x_min: 50, y_min: 85, x_max: 310, y_max: 115 },
        fieldKey: 'generic_name',
      },
      {
        id: 'tb-3',
        text: 'Net Quantity: 1 L',
        confidence: 0.97,
        bounding_box: { x_min: 50, y_min: 130, x_max: 210, y_max: 165 },
        fieldKey: 'net_quantity',
      },
      {
        id: 'tb-4',
        text: 'MRP Rs. 145.00 (inclusive of all taxes)',
        confidence: 0.99,
        bounding_box: { x_min: 50, y_min: 180, x_max: 410, y_max: 220 },
        fieldKey: 'mrp',
      },
      {
        id: 'tb-5',
        text: 'USP: Rs. 145.00 / l',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 235, x_max: 240, y_max: 268 },
        fieldKey: 'unit_sale_price',
      },
      {
        id: 'tb-6',
        text: 'Date of Packing: 09/2026',
        confidence: 0.94,
        bounding_box: { x_min: 50, y_min: 285, x_max: 250, y_max: 315 },
        fieldKey: 'mfg_date',
      },
      {
        id: 'tb-7',
        text: 'Best Before 9 Months from Packing',
        confidence: 0.93,
        bounding_box: { x_min: 50, y_min: 330, x_max: 330, y_max: 360 },
        fieldKey: 'expiry_date',
      },
      {
        id: 'tb-8',
        text: 'Manufactured by: Adani Wilmar Limited, Fortune House, Near Navrangpura Railway Crossing, Ahmedabad, Gujarat - 380009',
        confidence: 0.93,
        bounding_box: { x_min: 50, y_min: 380, x_max: 560, y_max: 440 },
        fieldKey: 'manufacturer',
      },
      {
        id: 'tb-9',
        text: 'Country of Origin: India',
        confidence: 0.98,
        bounding_box: { x_min: 50, y_min: 455, x_max: 240, y_max: 485 },
        fieldKey: 'country_of_origin',
      },
      {
        id: 'tb-10',
        text: 'Customer Care Toll Free: 1800 233 9999 | consumercare@adaniwilmar.in',
        confidence: 0.95,
        bounding_box: { x_min: 50, y_min: 500, x_max: 480, y_max: 535 },
        fieldKey: 'customer_care',
      },
    ],
  },
];

export function calculateClientPdpArea(shape, dimensions = {}) {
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

  const h = Number(dimensions.height_cm || 0);
  if (!Number.isFinite(h) || h <= 0) return null;

  if (s === 'CYLINDRICAL') {
    const c = Number(dimensions.circumference_cm || 0);
    if (Number.isFinite(c) && c > 0) return parseFloat((0.4 * h * c).toFixed(2));
    const d = Number(dimensions.diameter_cm || 0);
    if (Number.isFinite(d) && d > 0) return parseFloat((0.4 * h * Math.PI * d).toFixed(2));
    return null;
  }

  const w = Number(dimensions.width_cm || 0);
  if (Number.isFinite(w) && w > 0) return parseFloat((h * w).toFixed(2));
  return null;
}

export function validateDimensionsClient(shape, dims = {}) {
  const s = String(shape || 'RECTANGULAR').toUpperCase();
  if (!['RECTANGULAR', 'CYLINDRICAL', 'OTHER'].includes(s)) {
    return 'Select a valid package shape (Rectangular, Cylindrical, or Other).';
  }

  if (s === 'OTHER') {
    if (!dims || typeof dims !== 'object') return null;
    if (dims.pdpAreaSqCm !== undefined && dims.pdpAreaSqCm !== null && dims.pdpAreaSqCm !== '') {
      const areaVal = Number(dims.pdpAreaSqCm);
      if (!Number.isFinite(areaVal) || areaVal <= 0) {
        return 'Enter a positive Explicit PDP Area (cm²).';
      }
    }
    for (const key of ['height_cm', 'width_cm', 'depth_cm', 'diameter_cm', 'circumference_cm']) {
      if (dims[key] !== undefined && dims[key] !== null && dims[key] !== '') {
        const val = Number(dims[key]);
        if (!Number.isFinite(val) || val < 0) {
          return `Enter a non-negative value for ${key.replace(/_/g, ' ')}.`;
        }
      }
    }
    return null;
  }

  const h = Number(dims?.height_cm);
  if (!Number.isFinite(h) || h <= 0) return 'Enter a positive Height (cm).';
  if (s === 'CYLINDRICAL') {
    const c = Number(dims?.circumference_cm);
    const d = Number(dims?.diameter_cm);
    if ((!Number.isFinite(c) || c <= 0) && (!Number.isFinite(d) || d <= 0)) {
      return 'Enter a positive Circumference (cm).';
    }
  } else {
    const w = Number(dims?.width_cm);
    if (!Number.isFinite(w) || w <= 0) return 'Enter a positive Width (cm).';
  }
  return null;
}

export function requiredMinFontHeightMm(pdpAreaSqCm) {
  if (!pdpAreaSqCm || pdpAreaSqCm <= 0) return null;
  if (pdpAreaSqCm <= 50) return 1.0;
  if (pdpAreaSqCm <= 100) return 1.5;
  if (pdpAreaSqCm <= 500) return 2.5;
  if (pdpAreaSqCm <= 2500) return 4.0;
  return 6.0;
}

export const STATUTORY_DECLARATION_FIELDS = Object.freeze([
  'mrp',
  'net_quantity',
  'unit_sale_price',
  'mfg_date',
  'expiry_date',
  'manufacturer',
  'country_of_origin',
  'customer_care',
  'generic_name',
]);

export const DECLARATION_LABELS = Object.freeze({
  mrp: 'MRP (Incl. Taxes)',
  net_quantity: 'Net Quantity',
  unit_sale_price: 'Unit Sale Price (USP)',
  mfg_date: 'Mfg / Packing Date',
  expiry_date: 'Best Before / Expiry',
  manufacturer: 'Manufacturer / Packer',
  country_of_origin: 'Country of Origin',
  customer_care: 'Customer Care',
  generic_name: 'Generic / Common Name',
});

export const NEGATIVE_EVIDENCE_META = Object.freeze({
  PRESENT_VERIFIED: {
    label: 'Present · Verified',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    description: 'Declaration detected and verified with high confidence.',
  },
  PRESENT_UNCERTAIN: {
    label: 'Present · Uncertain',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
    description: 'Candidate text detected with low OCR/semantic confidence; requires review.',
  },
  CONFLICTING_EVIDENCE: {
    label: 'Conflicting Evidence',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-300',
    description: 'Distinct values extracted across different package views.',
  },
  UNREADABLE: {
    label: 'Unreadable / Low Detectability',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    description: 'Surface was captured, but blur, glare, resolution, or sub-minimum print prevents confirming absence.',
  },
  NOT_CAPTURED: {
    label: 'Not Captured (<85% Cov)',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
    description: 'Applicable package surface has incomplete coverage; absence cannot be confirmed.',
  },
  MISSING_CONFIRMED: {
    label: 'Missing Confirmed',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-300',
    description: 'Applicable surfaces achieved >=85% coverage & >=70% detectability with no declaration found.',
  },
  NOT_APPLICABLE: {
    label: 'Not Applicable',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
    description: 'Statutory requirement does not apply to this commodity classification.',
  },
});

export const SESSION_STATUS_META = Object.freeze({
  INSPECTION_IN_PROGRESS: {
    label: 'Inspection In Progress',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
    dotClass: 'bg-blue-500',
  },
  ADDITIONAL_CAPTURE_REQUIRED: {
    label: 'Additional Capture Required',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    dotClass: 'bg-amber-500',
  },
  EVIDENCE_SUFFICIENT: {
    label: 'Evidence Sufficient',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    dotClass: 'bg-emerald-500',
  },
  MANUAL_REVIEW_REQUIRED: {
    label: 'Manual Review Required',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-300',
    dotClass: 'bg-rose-500',
  },
  INSPECTION_COMPLETED: {
    label: 'Inspection Completed',
    badgeClass: 'bg-slate-800 text-white border-slate-700',
    dotClass: 'bg-emerald-400',
  },
});

export const PIPELINE_STEPS_15 = Object.freeze([
  'Image Acquisition',
  'Image Quality',
  'Shape & Surface',
  'Registration & Dedup',
  'Local Calibration',
  'OCR & Extraction',
  'Detectability Map',
  'Multi-View Fusion',
  'Font Uncertainty',
  'Visual Prominence',
  'Negative Evidence',
  'Compliance Rules',
  'Adaptive Capture',
  'Sufficiency Gate',
  'Audit Report',
]);

export function mapDetectabilityBucket(coverageScore, detectability, explicitBucket = null) {
  const cov = Number(coverageScore ?? 0);
  const det = Number(detectability ?? 0);
  if (explicitBucket && ['GREEN', 'YELLOW', 'RED', 'GREY'].includes(explicitBucket)) {
    return explicitBucket;
  }
  if (!Number.isFinite(cov) || cov <= 0) return 'GREY';
  if (det >= 0.72) return 'GREEN';
  if (det >= 0.40) return 'YELLOW';
  return 'RED';
}

export function getDetectabilityBucketUi(bucket) {
  switch (bucket) {
    case 'GREEN':
      return {
        bucket: 'GREEN',
        label: 'Sufficient (>= 72%)',
        cellClass: 'bg-emerald-500/85 hover:bg-emerald-600 text-white border-emerald-600',
        pillClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      };
    case 'YELLOW':
      return {
        bucket: 'YELLOW',
        label: 'Uncertain (40%–72%)',
        cellClass: 'bg-amber-400/90 hover:bg-amber-500 text-slate-950 border-amber-500',
        pillClass: 'bg-amber-100 text-amber-900 border-amber-300',
      };
    case 'RED':
      return {
        bucket: 'RED',
        label: 'Insufficient (< 40%)',
        cellClass: 'bg-rose-500/85 hover:bg-rose-600 text-white border-rose-600',
        pillClass: 'bg-rose-100 text-rose-800 border-rose-300',
      };
    default:
      return {
        bucket: 'GREY',
        label: 'Not Captured (0% Cov)',
        cellClass: 'bg-slate-200 hover:bg-slate-300 text-slate-700 border-slate-300',
        pillClass: 'bg-slate-100 text-slate-700 border-slate-300',
      };
  }
}

/**
 * Computes normalized SVG/bar geometry [0..100%] for a MeasurementInterval
 * against the Rule 7 Table-I threshold without fabricating invalid/uncalibrated bounds.
 */
export function computeUncertaintyBarGeometry(interval, explicitMaxMm = null) {
  if (
    !interval ||
    !interval.isValid ||
    interval.estimatedMm == null ||
    interval.lowerBoundMm == null ||
    interval.upperBoundMm == null
  ) {
    return {
      isValid: false,
      domainMaxMm: explicitMaxMm || 6.0,
      lowerPct: null,
      upperPct: null,
      estPct: null,
      thresholdPct: interval?.requiredMinMm
        ? Math.min(96, Math.max(4, (Number(interval.requiredMinMm) / (explicitMaxMm || 6.0)) * 100))
        : null,
      overlapsThreshold: false,
      verdict: interval?.verdict || 'NEEDS_REVIEW',
    };
  }

  const lower = Number(interval.lowerBoundMm);
  const upper = Number(interval.upperBoundMm);
  const est = Number(interval.estimatedMm);
  const req = interval.requiredMinMm != null ? Number(interval.requiredMinMm) : null;

  const rawMax = Math.max(upper * 1.2, req ? req * 1.35 : 0, 3.5);
  const domainMaxMm = Number((explicitMaxMm && explicitMaxMm > rawMax ? explicitMaxMm : rawMax).toFixed(2));
  const toPct = (mm) => Number(Math.max(0, Math.min(100, (mm / domainMaxMm) * 100)).toFixed(2));

  const overlapsThreshold = req != null && lower < req && upper >= req;
  return {
    isValid: true,
    domainMaxMm,
    lowerPct: toPct(lower),
    upperPct: toPct(upper),
    estPct: toPct(est),
    thresholdPct: req != null ? toPct(req) : null,
    overlapsThreshold,
    verdict: interval.verdict || (req == null ? 'NEEDS_REVIEW' : lower >= req ? 'COMPLIANT' : upper < req ? 'NON_COMPLIANT' : 'NEEDS_REVIEW'),
  };
}

export const RULE_TO_FIELD_MAP = Object.freeze({
  RULE_6_1_E_MRP: 'mrp',
  RULE_6_11_USP: 'unit_sale_price',
  RULE_6_1_C_NET_QUANTITY: 'net_quantity',
  RULE_6_1_D_MFG_DATE: 'mfg_date',
  RULE_6_1_DA_EXPIRY: 'expiry_date',
  RULE_6_1_A_MANUFACTURER: 'manufacturer',
  RULE_6_1_AA_ORIGIN: 'country_of_origin',
  RULE_6_2_CUSTOMER_CARE: 'customer_care',
  RULE_6_1_B_GENERIC_NAME: 'generic_name',
});

/**
 * Classifies each compliance rule result into Verified, Estimated, or Uncertain
 * for explainable statutory compliance reporting.
 */
export function classifyComplianceEvidenceTier(evaluation, negativeEvidence = null, measurementIntervals = []) {
  if (!evaluation) return { tier: 'UNCERTAIN', label: 'Uncertain / Unresolved' };

  if (evaluation.isProvisional) {
    return { tier: 'UNCERTAIN', label: 'Provisional / Unresolved' };
  }

  if (evaluation.ruleCode === 'RULE_7_FONT_SIZE') {
    const minInterval =
      (measurementIntervals || []).find((m) => m.fieldType === 'min_statutory') ||
      (measurementIntervals || [])[0] ||
      null;
    if (!minInterval || !minInterval.isValid) {
      return { tier: 'UNCERTAIN', label: 'Uncalibrated / Uncertain' };
    }
    if (evaluation.status === 'NEEDS_REVIEW') {
      return { tier: 'UNCERTAIN', label: 'Threshold-Overlapping Estimate' };
    }
    if (minInterval.calibrationMethod === 'ARUCO_MARKER') {
      return { tier: 'VERIFIED', label: 'Verified Fiducial Interval' };
    }
    return { tier: 'ESTIMATED', label: 'Estimated Interval (95% CI)' };
  }

  const field = RULE_TO_FIELD_MAP[evaluation.ruleCode];
  const ne = field && negativeEvidence ? negativeEvidence[field] : null;
  if (ne) {
    if (ne.state === 'PRESENT_VERIFIED' || ne.state === 'MISSING_CONFIRMED' || ne.state === 'NOT_APPLICABLE') {
      return { tier: 'VERIFIED', label: 'Verified Evidence' };
    }
    return { tier: 'UNCERTAIN', label: NEGATIVE_EVIDENCE_META[ne.state]?.label || 'Uncertain Evidence' };
  }

  if (evaluation.status === 'NEEDS_REVIEW') {
    return { tier: 'UNCERTAIN', label: 'Uncertain / Needs Review' };
  }
  return { tier: 'VERIFIED', label: 'Verified Rule Outcome' };
}

export const PROMINENCE_RISK_ITEMS = Object.freeze([
  { key: 'lowPrintedProminence', label: 'Low Printed Prominence', category: 'print' },
  { key: 'insufficientCharacterHeight', label: 'Insufficient Character Height', category: 'print' },
  { key: 'glareAffected', label: 'Specular Glare Artifact', category: 'lighting' },
  { key: 'shadowAffected', label: 'Shadow Occlusion Artifact', category: 'lighting' },
  { key: 'poorImageResolution', label: 'Poor Image Resolution / Blur', category: 'capture' },
  { key: 'uncertainVisualEvidence', label: 'Uncertain Visual Evidence', category: 'evidence' },
]);

export function summarizeProminenceRisks(prominenceAnalysis = null) {
  const ri = prominenceAnalysis?.riskIndicators || {};
  const flags = PROMINENCE_RISK_ITEMS.map((item) => ({
    ...item,
    active: Boolean(ri[item.key]),
  }));
  return {
    advisoryOnly: true,
    activeCount: flags.filter((f) => f.active).length,
    flags,
    hasLightingArtifact: Boolean(ri.glareAffected || ri.shadowAffected),
    hasGenuinePrintRisk: Boolean(ri.lowPrintedProminence || ri.insufficientCharacterHeight),
  };
}

export function trapDialogFocusKeyDown(e, dialogEl, onClose) {
  if (e.key === 'Escape') {
    e.preventDefault();
    onClose?.();
    return;
  }
  if (e.key !== 'Tab' || !dialogEl || typeof document === 'undefined') return;
  const focusables = Array.from(
    dialogEl.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first || !dialogEl.contains(document.activeElement)) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !dialogEl.contains(document.activeElement)) {
    e.preventDefault();
    first.focus();
  }
}


