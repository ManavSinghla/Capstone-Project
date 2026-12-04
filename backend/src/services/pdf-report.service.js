/**
 * pdf-report.service.js — Government of India memo-styled PDF audit report generator
 *
 * Generates a Legal Metrology (Packaged Commodities) compliance audit memo
 * using PDFKit, conforming to FR-6.2 (Milestone 4).
 */

import PDFDocument from 'pdfkit';
import fs from 'fs';
import crypto from 'crypto';
import { analyzeSlackFill } from '../compliance-engine/slack-fill.js';
import { calculatePenaltiesAndNotice } from '../compliance-engine/penalty-calculator.js';

// --- Colour palette (Government of India document styling) ---
const COLOR_NAVY    = '#1A3660';   // Primary header & title block
const COLOR_SAFFRON = '#FF6600';   // India saffron accents
const COLOR_GREEN   = '#1A7340';   // Compliant verdicts
const COLOR_RED     = '#C0392B';   // Non-compliant verdicts
const COLOR_AMBER   = '#D4830A';   // Needs review
const COLOR_GREY    = '#5A6472';   // Secondary text
const COLOR_LIGHT   = '#F4F6F8';   // Table alternating rows
const COLOR_WHITE   = '#FFFFFF';

function statusColor(status) {
  if (!status) return COLOR_GREY;
  const s = String(status).toUpperCase();
  if (s === 'COMPLIANT') return COLOR_GREEN;
  if (s.includes('NON_COMPLIANT') || s.includes('NON-COMPLIANT')) return COLOR_RED;
  if (s === 'NOT_APPLICABLE') return COLOR_GREY;
  return COLOR_AMBER;
}

function statusLabel(status) {
  if (!status) return 'UNKNOWN';
  const s = String(status).toUpperCase();
  if (s === 'COMPLIANT') return 'COMPLIANT';
  if (s.includes('NON_COMPLIANT') || s.includes('NON-COMPLIANT')) return 'NON-COMPLIANT';
  if (s.includes('NEEDS_REVIEW') || s.includes('NEEDS REVIEW')) return 'NEEDS REVIEW';
  if (s === 'NOT_APPLICABLE') return 'NOT APPLICABLE';
  if (s === 'OCR_FAILED') return 'OCR FAILED';
  return s;
}

function safeStr(v, fallback = '—') {
  if (v === null || v === undefined) return fallback;
  const s = String(v).trim();
  return s.length > 0 ? s : fallback;
}

function formatConfidence(c) {
  if (c === null || c === undefined || Number.isNaN(Number(c))) return '—';
  return `${Math.round(Number(c) * 100)}%`;
}

function formatDimensions(packageShape, dimensions = {}) {
  const shape = String(packageShape || 'RECTANGULAR').toUpperCase();
  if (shape === 'CYLINDRICAL') {
    const h = Number(dimensions?.height_cm);
    const c = Number(dimensions?.circumference_cm);
    const d = Number(dimensions?.diameter_cm);

    const hStr = Number.isFinite(h) && h > 0 ? `${h} cm` : '—';
    if (Number.isFinite(c) && c > 0) {
      const calcDiam = (c / Math.PI).toFixed(2);
      return `Height: ${hStr} × Circumference: ${c} cm (Calc. Diameter: ${calcDiam} cm)`;
    }
    if (Number.isFinite(d) && d > 0) {
      const calcCirc = (d * Math.PI).toFixed(2);
      return `Height: ${hStr} × Diameter: ${d} cm (Calc. Circumference: ${calcCirc} cm)`;
    }
    return `Height: ${hStr} × Circumference: —`;
  }

  const h = dimensions?.height_cm > 0 ? `${dimensions.height_cm} cm` : '—';
  const w = dimensions?.width_cm > 0 ? `${dimensions.width_cm} cm` : '—';
  const d = dimensions?.depth_cm !== undefined && dimensions?.depth_cm !== null ? `${dimensions.depth_cm} cm` : '—';
  return `H: ${h} × W: ${w} × D: ${d}`;
}

function normalizedSummary(decl) {
  if (!decl || !decl.normalizedValue) return '—';
  const nv = decl.normalizedValue;
  if (typeof nv === 'string') return nv;
  const parts = [];
  if (nv.amount !== undefined) parts.push(`Rs. ${nv.amount}`);
  if (nv.inclTaxes !== undefined) parts.push(nv.inclTaxes ? 'incl. taxes' : 'taxes missing');
  if (nv.baseUnit) parts.push(`per ${nv.baseUnit}`);
  if (nv.magnitude !== undefined) parts.push(`${nv.magnitude} ${nv.unit || ''}`.trim());
  if (nv.formatted) {
    parts.push(nv.formatted);
  } else if (nv.month && nv.year) {
    parts.push(`${String(nv.month).padStart(2, '0')}/${nv.year}`);
  } else if (nv.durationValue) {
    parts.push(`${nv.durationValue} ${nv.durationUnit || ''}`.trim());
  }
  if (nv.country) parts.push(nv.country);
  if (nv.phone) parts.push(`Ph: ${nv.phone}`);
  if (nv.email) parts.push(`Email: ${nv.email}`);
  if (nv.name && !nv.phone) parts.push(nv.name);
  if (nv.pincode) parts.push(`PIN: ${nv.pincode}`);
  return parts.join(', ') || JSON.stringify(nv).slice(0, 80);
}

/**
 * Pipes the generated PDF directly to an output stream (e.g. Express `res`).
 */
export function generateCompliancePdfStream(options, outputStream) {
  const doc = buildCompliancePdfDocument(options);
  doc.pipe(outputStream);
  doc.end();
  return doc;
}

/**
 * Generates and resolves a complete Buffer of the PDF document.
 */
export function generateCompliancePdfBuffer(options) {
  return new Promise((resolve, reject) => {
    try {
      const doc = buildCompliancePdfDocument(options);
      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(err));
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Constructs the PDFDocument object with all sections, dynamic wrapping, and styling.
 */
export function buildCompliancePdfDocument(options = {}) {
  const {
    inspectionId = `INSP-${Date.now()}`,
    productName = 'Packaged Commodity',
    brandName = '',
    packageShape = 'RECTANGULAR',
    dimensions = {},
    pdpAreaSqCm = null,
    overallStatus = 'NEEDS_REVIEW',
    quality = {},
    declarations = {},
    evaluations = [],
    imagePath = null,
    isDemoMode = false,
    isMockOcr = false,
    inspectorName = 'Authorized Enforcement Officer',
    officerDesignation = 'Legal Metrology Inspector, Central/State Cell',
    sessionStatus = null,
    terminationReason = null,
    captureBudget = null,
    capturesUsed = null,
    detectabilitySummary = null,
    negativeEvidence = null,
    measurementIntervals = null,
    prominenceAnalysis = null,
    captureRecommendations = null,
  } = options;

  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 40, bottom: 48, left: 45, right: 45 },
    info: {
      Title: `Compliance Audit Report — ${inspectionId}`,
      Author: 'Legal Metrology Division, Department of Consumer Affairs',
      Subject: 'Legal Metrology (Packaged Commodities) Rules 2011 Compliance Audit',
      Creator: 'SIH-26034 Compliance Checker v1.0',
    },
    bufferPages: true,
  });

  const W = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const L = doc.page.margins.left;

  // --- SECTION 1: Letterhead ---
  doc.rect(L, 26, W, 4).fill(COLOR_SAFFRON);
  doc.rect(L, 32, W, 2).fill(COLOR_NAVY);

  doc.circle(L + 24, 62, 18).fill(COLOR_NAVY);
  doc.fillColor(COLOR_WHITE).fontSize(7).font('Helvetica-Bold').text('GoI', L + 16, 59);

  doc.fillColor(COLOR_NAVY).fontSize(11).font('Helvetica-Bold').text('GOVERNMENT OF INDIA', L + 52, 46);
  doc.fontSize(8.5).font('Helvetica').fillColor(COLOR_GREY).text('Ministry of Consumer Affairs, Food & Public Distribution', L + 52, 59);
  doc.fontSize(8).text('Department of Consumer Affairs — Legal Metrology Division', L + 52, 70);

  const now = new Date();
  const dateStr = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  doc.fillColor(COLOR_GREY).fontSize(8).font('Helvetica')
    .text(`Inspection ID: ${inspectionId}`, L, 46, { align: 'right', width: W })
    .text(`Date: ${dateStr} (${timeStr})`, L, 58, { align: 'right', width: W })
    .text('Form LM-PC-01 (Statutory Audit)', L, 70, { align: 'right', width: W });

  doc.moveTo(L, 86).lineTo(L + W, 86).strokeColor(COLOR_NAVY).lineWidth(1).stroke();

  doc.fillColor(COLOR_NAVY).fontSize(12).font('Helvetica-Bold')
    .text('STATUTORY PACKAGED COMMODITIES COMPLIANCE AUDIT MEMO', L, 94, { align: 'center', width: W });
  doc.fillColor(COLOR_GREY).fontSize(8).font('Helvetica')
    .text('Under the Legal Metrology Act, 2009 & Legal Metrology (Packaged Commodities) Rules, 2011', L, 108, { align: 'center', width: W });

  doc.y = 124;

  // Demo / Mock OCR Warning Banner (prevents non-production data impersonating real evidence)
  if (isDemoMode || isMockOcr) {
    const noticeText = isDemoMode
      ? 'NOTICE: GENERATED FROM DEMO SAMPLE PRESET — NOT AN OFFICIAL PRODUCT INSPECTION RECORD'
      : 'NOTICE: EXTRACTED USING MOCK OCR TEST ENGINE — NOT REAL PRODUCT LABEL RECOGNITION';
    doc.rect(L, doc.y, W, 20).fill('#FEF3C7');
    doc.rect(L, doc.y, W, 20).strokeColor(COLOR_AMBER).lineWidth(0.75).stroke();
    doc.fillColor('#92400E').fontSize(7.5).font('Helvetica-Bold')
      .text(noticeText, L + 6, doc.y + 6, { align: 'center', width: W - 12 });
    doc.y += 26;
  }

  // --- SECTION 2: Inspection Metadata Table ---
  drawSectionHeader(doc, L, W, '1. INSPECTION & COMMODITY IDENTIFICATION');

  const dimStr = formatDimensions(packageShape, dimensions);
  const pdpStr = (typeof pdpAreaSqCm === 'number' && pdpAreaSqCm > 0)
    ? `${pdpAreaSqCm.toFixed(2)} cm²`
    : 'Not computed (valid positive dimensions required)';

  const metaRows = [
    ['Inspection Reference', inspectionId],
    ['Inspection Timestamp', `${dateStr}, ${timeStr}`],
    ['Data Source Mode', isDemoMode ? 'Demo Preset (Sample)' : isMockOcr ? 'Mock OCR Engine (Test Mode)' : 'Real Label OCR + Inspector Review'],
    ['Commodity / Product Name', safeStr(productName)],
    ['Brand / Trade Name', safeStr(brandName)],
    ['Package Geometry', String(packageShape || 'RECTANGULAR').toUpperCase()],
    ['Package Dimensions', dimStr],
    ['Principal Display Panel (PDP) Area', pdpStr],
    ['Assigned Officer', safeStr(inspectorName)],
    ['Designation / Unit', safeStr(officerDesignation)],
    ['Overall Legal Metrology Status', statusLabel(overallStatus)],
  ];

  drawKeyValueTable(doc, L, W, metaRows, overallStatus);

  // --- SECTION 3: Quality Assessment (OpenCV) ---
  if (quality && (quality.blurScore !== undefined || quality.glarePercentage !== undefined)) {
    ensureSpace(doc, 100);
    drawSectionHeader(doc, L, W, '2. FORENSIC IMAGE QUALITY VERIFICATION (OpenCV)');
    const qualRows = [
      ['Laplacian Variance Blur Score', safeStr(quality.blurScore, 'N/A')],
      ['Blur Threshold Verdict', quality.isBlurry ? 'FLAGGED AS BLURRY (Score < 100)' : 'PASSED (Sharp / Legible)'],
      ['Overexposure / Glare Extent', quality.glarePercentage !== undefined ? `${quality.glarePercentage}%` : 'N/A'],
      ['Glare Threshold Verdict', quality.isOverexposed ? 'FLAGGED (Specular Glare Detected)' : 'PASSED (Uniform Lighting)'],
    ];
    drawKeyValueTable(doc, L, W, qualRows);
  }

  // --- SECTION 4: Image Exhibit (If Available on Disk) ---
  if (imagePath && fs.existsSync(imagePath)) {
    ensureSpace(doc, 220);
    drawSectionHeader(doc, L, W, '3. EVIDENCE EXHIBIT — PACKAGE PANEL PHOTOGRAPH');
    try {
      const imgMaxHeight = 165;
      doc.image(imagePath, L + (W - 260) / 2, doc.y + 4, { fit: [260, imgMaxHeight], align: 'center' });
      doc.y += imgMaxHeight + 10;
      doc.fillColor(COLOR_GREY).fontSize(7.5).font('Helvetica')
        .text(`Exhibit A: Photographic record captured for ${inspectionId}`, L, doc.y, { align: 'center', width: W });
      doc.y += 12;
    } catch {
      doc.fillColor(COLOR_GREY).fontSize(8).text('[Photograph stored in primary inspection docket]', L + 4, doc.y + 4);
      doc.y += 14;
    }
  }

  // --- SECTION 5: Mandatory Declaration Breakdown Table ---
  ensureSpace(doc, 90);
  drawSectionHeader(doc, L, W, '4. STATUTORY DECLARATIONS AUDIT BREAKDOWN (Rule 6)');

  const FIELD_LABELS = {
    mrp: 'Maximum Retail Price (MRP)',
    unit_sale_price: 'Unit Sale Price (USP)',
    net_quantity: 'Net Quantity',
    mfg_date: 'Date of Manufacture / Packing',
    expiry_date: 'Best Before / Expiry Date',
    manufacturer: 'Name & Address of Manufacturer/Packer',
    country_of_origin: 'Country of Origin',
    customer_care: 'Consumer Care Cell Details',
    generic_name: 'Generic / Common Name',
  };

  const declHeaders = ['Mandatory Field', 'Extracted OCR Text', 'Normalised Legal Value', 'Conf.', 'Source'];
  const declColWidths = [W * 0.21, W * 0.27, W * 0.30, W * 0.08, W * 0.14];

  drawTableHeader(doc, L, W, declHeaders, declColWidths);

  const declKeys = Object.keys(FIELD_LABELS);
  for (let i = 0; i < declKeys.length; i++) {
    const key = declKeys[i];
    const decl = declarations[key];
    const label = FIELD_LABELS[key];
    const rawText = decl ? safeStr(decl.rawText, '— not found —') : '— not found —';
    const normValue = decl ? normalizedSummary(decl) : '— missing —';
    const conf = decl ? formatConfidence(decl.confidence) : '0%';
    const source = decl ? (decl.isUserOverridden ? 'HITL Override' : 'OCR Extracted') : 'Missing';
    const isAlt = i % 2 === 1;
    drawTableRow(
      doc, L, W,
      [label, rawText, normValue, conf, source],
      declColWidths,
      isAlt,
      !decl,
      () => drawTableHeader(doc, L, W, declHeaders, declColWidths)
    );
  }
  doc.y += 10;

  // --- SECTION 6: Rule-by-Rule Compliance Verdicts Table ---
  ensureSpace(doc, 90);
  drawSectionHeader(doc, L, W, '5. STATUTORY RULE COMPLIANCE DETERMINATION');

  const evalHeaders = ['Rule Code', 'Legal Citation', 'Status', 'Statutory Finding / Reason'];
  const evalColWidths = [W * 0.20, W * 0.25, W * 0.15, W * 0.40];

  drawTableHeader(doc, L, W, evalHeaders, evalColWidths);

  if (!evaluations || evaluations.length === 0) {
    doc.fillColor(COLOR_GREY).fontSize(8).font('Helvetica').text('No automated rule evaluations recorded.', L + 6, doc.y + 6);
    doc.y += 18;
  } else {
    for (let i = 0; i < evaluations.length; i++) {
      const ev = evaluations[i];
      const ruleCode = safeStr(ev.ruleCode || ev.ruleId);
      const citation = safeStr(ev.legalCitation || ev.citation);
      const evStatus = safeStr(ev.status || ev.verdict);
      const explanation = safeStr(ev.explanation || ev.message || ev.detail);
      const isAlt = i % 2 === 1;
      const isNonCompliant = evStatus.toUpperCase().includes('NON_COMPLIANT') || evStatus.toUpperCase().includes('NON-COMPLIANT');
      drawTableRow(
        doc, L, W,
        [ruleCode, citation, statusLabel(evStatus), explanation],
        evalColWidths,
        isAlt,
        isNonCompliant,
        () => drawTableHeader(doc, L, W, evalHeaders, evalColWidths)
      );
    }
  }
  doc.y += 12;

  // --- SECTION 5A–5D: Evidence Stratification (Verified vs Estimated vs Negative Evidence vs Uncertain) ---
  const hasResearchTelemetry = Boolean(
    sessionStatus ||
      detectabilitySummary ||
      (negativeEvidence && Object.keys(negativeEvidence).length > 0) ||
      (Array.isArray(measurementIntervals) && measurementIntervals.length > 0) ||
      prominenceAnalysis
  );

  if (hasResearchTelemetry) {
    // 5A. Verified Results
    const verifiedEvals = (evaluations || []).filter(
      (e) => String(e.status || e.verdict || '').toUpperCase() === 'COMPLIANT'
    );
    const confirmedNonCompliant = (evaluations || []).filter(
      (e) => String(e.status || e.verdict || '').toUpperCase() === 'NON_COMPLIANT'
    );
    ensureSpace(doc, 80);
    drawSectionHeader(doc, L, W, '5A. VERIFIED RESULTS (HIGH-CONFIDENCE DETERMINATIONS)');
    const verifiedRows = [
      [
        'Session Lifecycle Status',
        sessionStatus
          ? `${sessionStatus}${capturesUsed != null && captureBudget != null ? ` (${capturesUsed}/${captureBudget} captures)` : ''}`
          : 'STANDARD_EVALUATION',
      ],
      ['Termination / Sufficiency Basis', safeStr(terminationReason, 'Evaluated against statutory ruleset')],
      [
        'Verified Compliant Rules',
        verifiedEvals.length > 0
          ? verifiedEvals.map((e) => e.ruleCode).join(', ')
          : 'None yet',
      ],
      [
        'Confirmed Non-Compliant Rules',
        confirmedNonCompliant.length > 0
          ? confirmedNonCompliant.map((e) => e.ruleCode).join(', ')
          : 'None',
      ],
    ];
    drawKeyValueTable(doc, L, W, verifiedRows, overallStatus);

    // 5B. Estimated Physical Measurements (95% Confidence Intervals)
    if (Array.isArray(measurementIntervals) && measurementIntervals.length > 0) {
      ensureSpace(doc, 90);
      drawSectionHeader(doc, L, W, '5B. ESTIMATED PHYSICAL MEASUREMENTS (95% CONFIDENCE INTERVALS)');
      const miHeaders = ['Field / Scope', 'Est. Height', '95% CI [Low, High]', 'Calibration & Consistency', 'Verdict'];
      const miWidths = [W * 0.18, W * 0.14, W * 0.24, W * 0.29, W * 0.15];
      drawTableHeader(doc, L, W, miHeaders, miWidths);
      measurementIntervals.slice(0, 10).forEach((mi, idx) => {
        const estStr = mi.isValid && mi.estimatedMm != null ? `${Number(mi.estimatedMm).toFixed(2)} mm` : 'Uncalibrated';
        const ciStr =
          mi.isValid && mi.lowerBoundMm != null && mi.upperBoundMm != null
            ? `[${Number(mi.lowerBoundMm).toFixed(2)}, ${Number(mi.upperBoundMm).toFixed(2)}] mm`
            : 'N/A (No fabricated value)';
        const calStr = `${safeStr(mi.calibrationMethod, 'UNCALIBRATED')} (${safeStr(mi.consistencyFlag, 'N/A')})`;
        drawTableRow(
          doc,
          L,
          W,
          [safeStr(mi.fieldType), estStr, ciStr, calStr, statusLabel(mi.verdict)],
          miWidths,
          idx % 2 === 1,
          mi.verdict === 'NON_COMPLIANT',
          () => drawTableHeader(doc, L, W, miHeaders, miWidths)
        );
      });
      doc.y += 8;
    }

    // 5C. Negative Evidence States & Detectability
    if (negativeEvidence && typeof negativeEvidence === 'object' && Object.keys(negativeEvidence).length > 0) {
      ensureSpace(doc, 90);
      drawSectionHeader(doc, L, W, '5C. NEGATIVE EVIDENCE STATES & DECLARATION DETECTABILITY');
      const neHeaders = ['Declaration', 'Evidence State', 'Coverage', 'Detectability', 'Manual Review'];
      const neWidths = [W * 0.20, W * 0.26, W * 0.16, W * 0.18, W * 0.20];
      drawTableHeader(doc, L, W, neHeaders, neWidths);
      const neEntries = Object.values(negativeEvidence);
      neEntries.forEach((ne, idx) => {
        const covPct = ne.coverageCompleteness != null ? `${Math.round(Number(ne.coverageCompleteness) * 100)}%` : '—';
        const detPct = ne.validatedDetectability != null ? `${Math.round(Number(ne.validatedDetectability) * 100)}%` : '—';
        const flagReview = ne.requiresManualReview ? 'REQUIRED' : 'No';
        drawTableRow(
          doc,
          L,
          W,
          [safeStr(ne.fieldType), safeStr(ne.state), covPct, detPct, flagReview],
          neWidths,
          idx % 2 === 1,
          ne.state === 'MISSING_CONFIRMED' || ne.state === 'CONFLICTING_EVIDENCE',
          () => drawTableHeader(doc, L, W, neHeaders, neWidths)
        );
      });
      doc.y += 8;
    }

    // 5D. Uncertain Predictions, Unresolved Declarations & Visual Prominence Advisories
    const uncertainEvals = (evaluations || []).filter(
      (e) => String(e.status || e.verdict || '').toUpperCase() === 'NEEDS_REVIEW'
    );
    const unresolvedNe = negativeEvidence
      ? Object.values(negativeEvidence).filter((ne) => ne.requiresManualReview)
      : [];
    ensureSpace(doc, 85);
    drawSectionHeader(doc, L, W, '5D. UNCERTAIN PREDICTIONS & MANUAL REVIEW REQUIRED');
    const uncertainRows = [
      [
        'Rules Requiring Manual Review',
        uncertainEvals.length > 0
          ? uncertainEvals.map((e) => `${e.ruleCode}`).join(', ')
          : 'None',
      ],
      [
        'Unresolved / Uncertain Declarations',
        unresolvedNe.length > 0
          ? unresolvedNe.map((u) => `${u.fieldType} (${u.state})`).join(', ')
          : 'None',
      ],
      [
        'Adaptive Capture Recommendations',
        Array.isArray(captureRecommendations) && captureRecommendations.length > 0
          ? captureRecommendations.slice(0, 2).map((r) => `${r.actionType} (${r.targetPanel || 'PACKAGE'}): ${r.guidanceText}`).join(' | ')
          : 'No additional captures pending',
      ],
    ];
    if (prominenceAnalysis) {
      const ri = prominenceAnalysis.riskIndicators || {};
      const activeRisks = Object.entries(ri)
        .filter(([, v]) => Boolean(v))
        .map(([k]) => k);
      uncertainRows.push([
        'Visual Prominence (Advisory Only)',
        activeRisks.length > 0
          ? `Flags: ${activeRisks.join(', ')} (Non-conclusive; lighting/capture factors separated)`
          : 'No prominence anomalies flagged (Advisory Only)',
      ]);
    }
    drawKeyValueTable(doc, L, W, uncertainRows, uncertainEvals.length > 0 ? 'NEEDS_REVIEW' : 'COMPLIANT');
  }

  // --- SECTION 6A: Deceptive Packaging & Slack-Fill Assessment (Rule 5 & CPA 2019) ---
  const slackFill = analyzeSlackFill({
    packageShape,
    dimensions,
    netQuantityDecl: declarations?.net_quantity,
    genericName: declarations?.generic_name?.normalizedValue?.name || '',
    productName,
  });

  const penaltyInfo = calculatePenaltiesAndNotice({
    inspectionId,
    productName,
    brandName,
    manufacturerDecl: declarations?.manufacturer,
    evaluations,
    overallStatus,
    inspectorName,
    officerDesignation,
  });

  const merklePayload = `${inspectionId}:${productName}:${overallStatus}:${JSON.stringify(declarations || {})}:${JSON.stringify(evaluations || [])}`;
  const merkleHash = crypto.createHash('sha256').update(merklePayload).digest('hex');

  ensureSpace(doc, 140);
  drawSectionHeader(doc, L, W, '6A. ADVISORY VOLUMETRIC HEADSPACE SCREENING (Rule 23 & CPA 2019)');

  const slackRows = [
    ['Envelope Volume Estimate', slackFill.packageVolumeCm3 ? `${slackFill.packageVolumeCm3.toFixed(1)} cm³ (${(slackFill.geometrySource || '').replace(/_/g, ' ')})` : 'Unavailable'],
    ['Est. Commodity Volume', slackFill.commodityVolumeCm3 ? `${slackFill.commodityVolumeCm3.toFixed(1)} cm³` : 'Unavailable'],
    ['Estimated Headspace', slackFill.maxAllowableHeadspace !== null ? `${slackFill.slackFillPercentage}%` : 'Unavailable'],
    ['Screening Reference Band', slackFill.maxAllowableHeadspace !== null ? `~${slackFill.maxAllowableHeadspace}% (Heuristic — not a statutory limit)` : 'N/A'],
    ['Screening Classification', (slackFill.screeningVerdict || slackFill.slackFillVerdict || 'SCREENING_UNAVAILABLE').replace(/_/g, ' ')],
    ['Physical Inspection Status', 'REQUIRED — Photo cannot confirm internal cavity or functional necessity'],
    ['Advisory Assessment', slackFill.explanation],
  ];
  drawKeyValueTable(doc, L, W, slackRows, slackFill.shrinkflationRisk === 'HIGH' ? 'NEEDS_REVIEW' : 'COMPLIANT');

  // --- SECTION 6B: Statutory Penal Liability Assessment (Section 36 & 48 LM Act, 2009 — 2026 Amended) ---
  if (penaltyInfo.isViolating) {
    ensureSpace(doc, 130);
    drawSectionHeader(doc, L, W, '6B. DRAFT PENALTY & IMPROVEMENT NOTICE ASSESSMENT (2026 Amended Act)');

    const penaltyRows = [
      ['Applicable Penal Provision', penaltyInfo.statutorySection],
      ['Law Version / Offence Tier', `${penaltyInfo.lawVersion || 'JAN_VISHWAS_2026'} · Declared Tier: ${penaltyInfo.offenceHistory || 'FIRST'}`],
      ['Total Clauses Flagged', `${penaltyInfo.violationsCount} Statutory Clauses Flagged`],
      ['First Offence Position', penaltyInfo.penaltyLiability.firstOffenseAction || 'Improvement Notice / Warning (Sec. 36(1))'],
      ['Second Offence Ceiling (36(1))', `Up to ₹${(penaltyInfo.penaltyLiability.secondOffenseMax || 500000).toLocaleString('en-IN')}`],
      ['Subsequent Offences (36(1))', `${penaltyInfo.penaltyLiability.subsequentOffenseRange || '₹25,00,000 – ₹50,00,000'} (Adjudication)`],
      ['Compounding (Sec. 48 Amended)', 'Requires Authorized Officer verification (no automated fixed fee)'],
      ['Draft Notice Status', `DRAFT ONLY — Requires Authorized Officer approval (Reply Window: ${penaltyInfo.replyDueDate})`],
    ];
    drawKeyValueTable(doc, L, W, penaltyRows, 'NEEDS_REVIEW');
  }

  // --- SECTION 7: Overall Verdict Banner ---
  ensureSpace(doc, 130);

  const bannerColor = statusColor(overallStatus);
  const bannerY = doc.y;
  doc.rect(L, bannerY, W, 46).fill(bannerColor);
  doc.fillColor(COLOR_WHITE).fontSize(14).font('Helvetica-Bold')
    .text(`FINAL VERDICT: ${statusLabel(overallStatus)}`, L, bannerY + 10, { align: 'center', width: W });

  const totalRules = evaluations.length;
  const passCount = evaluations.filter((e) => (e.status || e.verdict || '').toUpperCase() === 'COMPLIANT').length;
  const failCount = evaluations.filter((e) => (e.status || e.verdict || '').toUpperCase().includes('NON_COMPLIANT')).length;
  const reviewCount = evaluations.filter((e) => (e.status || e.verdict || '').toUpperCase().includes('REVIEW')).length;
  const naCount = evaluations.filter((e) => (e.status || e.verdict || '').toUpperCase() === 'NOT_APPLICABLE').length;

  const summaryParts = [
    `${passCount} Passed`,
    `${failCount} Non-Compliant`,
    `${reviewCount} Needs Review`,
  ];
  if (naCount > 0) summaryParts.push(`${naCount} N/A`);
  summaryParts.push(`${totalRules} Total Rules`);

  doc.fontSize(8.5).font('Helvetica')
    .text(summaryParts.join('  |  '), L, bannerY + 28, { align: 'center', width: W });
  doc.y = bannerY + 54;

  // --- SECTION 7A: Electronic Integrity Record (Supporting Sec. 63 BSA 2023) ---
  ensureSpace(doc, 75);
  drawSectionHeader(doc, L, W, '7A. DIGITAL INTEGRITY RECORD (Supporting Sec. 63 Bharatiya Sakshya Adhiniyam, 2023)');

  const bsaBoxY = doc.y;
  doc.rect(L, bsaBoxY, W, 58).strokeColor('#CCD0D5').lineWidth(0.5).stroke();
  doc.fillColor(COLOR_NAVY).fontSize(7.5).font('Helvetica-Bold')
    .text('EVIDENTIARY INTEGRITY DIGEST (SUPPORTING SECTION 63(4) BSA, 2023):', L + 6, bsaBoxY + 5);
  doc.fillColor('#333333').fontSize(6.5).font('Helvetica')
    .text(
      `This SHA-256 digest binds the inspection declarations and rule evaluation output for tamper-evident auditability under officer review (${safeStr(inspectorName)}). Full statutory admissibility under Section 63(4) BSA, 2023 requires device/system verification and formal officer certification.`,
      L + 6, bsaBoxY + 16, { width: W - 12 }
    );
  doc.fillColor(COLOR_NAVY).fontSize(7).font('Helvetica-Bold').text('CRYPTOGRAPHIC MERKLE AUDIT HASH (SHA-256):', L + 6, bsaBoxY + 38);
  doc.fillColor('#555555').fontSize(6.5).font('Courier').text(merkleHash, L + 6, bsaBoxY + 47, { width: W - 12 });
  doc.y = bsaBoxY + 66;

  // --- SECTION 8: Statutory Certification & Sign-off ---
  ensureSpace(doc, 115);

  const signY = doc.y + 4;
  const blockW = W * 0.48;

  doc.rect(L, signY, blockW, 72).strokeColor('#CCD0D5').lineWidth(0.5).stroke();
  doc.fillColor(COLOR_NAVY).fontSize(8).font('Helvetica-Bold').text('INSPECTOR SIGN-OFF', L + 8, signY + 6);
  doc.fillColor('#222222').fontSize(8).font('Helvetica')
    .text(`Name: ${safeStr(inspectorName)}`, L + 8, signY + 20, { width: blockW - 16, lineBreak: false })
    .text(`Designation: ${safeStr(officerDesignation)}`, L + 8, signY + 32, { width: blockW - 16, lineBreak: false })
    .text(`Verification Date: ${dateStr}`, L + 8, signY + 44, { width: blockW - 16, lineBreak: false })
    .text('Signature / e-Sign: ____________________', L + 8, signY + 56);

  const sealX = L + W - blockW;
  doc.rect(sealX, signY, blockW, 72).strokeColor('#CCD0D5').lineWidth(0.5).stroke();
  doc.circle(sealX + blockW / 2, signY + 36, 26).strokeColor(COLOR_NAVY).lineWidth(0.75).stroke();
  doc.fillColor(COLOR_NAVY).fontSize(7).font('Helvetica-Bold')
    .text('OFFICIAL RECORD SEAL', sealX, signY + 28, { align: 'center', width: blockW });
  doc.fillColor(COLOR_GREY).fontSize(6).font('Helvetica')
    .text('Legal Metrology Division', sealX, signY + 38, { align: 'center', width: blockW })
    .text('Ministry of Consumer Affairs, GoI', sealX, signY + 46, { align: 'center', width: blockW });

  doc.y = signY + 82;

  doc.fillColor(COLOR_GREY).fontSize(6.5).font('Helvetica')
    .text(
      'Notice: This inspection report is generated pursuant to Section 15 of the Legal Metrology Act, 2009. ' +
      'Findings combine automated optical character recognition with human-in-the-loop validation. ' +
      'Provisional rules or unmeasured requirements marked NEEDS REVIEW require manual officer confirmation.',
      L, doc.y, { align: 'justify', width: W }
    );

  // Add Page Numbers to all pages (lineBreak: false avoids triggering blank extra pages)
  const pageRange = doc.bufferedPageRange();
  for (let i = 0; i < pageRange.count; i++) {
    doc.switchToPage(i);
    doc.rect(L, doc.page.height - 36, W, 0.5).fill('#CCD0D5');
    doc.fillColor(COLOR_GREY).fontSize(7).font('Helvetica')
      .text(
        `Legal Metrology Form LM-PC-01  |  Inspection: ${inspectionId}  |  Page ${i + 1} of ${pageRange.count}`,
        L,
        doc.page.height - 30,
        { align: 'center', width: W, lineBreak: false }
      );
  }

  return doc;
}

// --- Layout Helpers ---

function ensureSpace(doc, neededHeight) {
  const maxBottom = doc.page.height - doc.page.margins.bottom;
  if (doc.y + neededHeight > maxBottom) {
    doc.addPage();
  }
}

function drawSectionHeader(doc, L, W, title) {
  ensureSpace(doc, 32);
  const y = doc.y;
  doc.rect(L, y, W, 16).fill(COLOR_NAVY);
  doc.fillColor(COLOR_WHITE).fontSize(8).font('Helvetica-Bold').text(title, L + 6, y + 4);
  doc.y = y + 20;
}

function drawKeyValueTable(doc, L, W, rows, highlightStatus) {
  const keyW = W * 0.35;
  const valW = W * 0.65;

  for (let i = 0; i < rows.length; i++) {
    const [key, val] = rows[i];
    const keyStr = String(key || '');
    const valStr = String(val || '—');

    doc.fontSize(7.5).font('Helvetica-Bold');
    const keyH = doc.heightOfString(keyStr, { width: keyW - 10 });
    doc.fontSize(7.5).font(keyStr.includes('Status') ? 'Helvetica-Bold' : 'Helvetica');
    const valH = doc.heightOfString(valStr, { width: valW - 10 });
    const rowH = Math.max(16, Math.ceil(Math.max(keyH, valH)) + 7);

    ensureSpace(doc, rowH);
    const y = doc.y;
    const bg = i % 2 === 0 ? COLOR_WHITE : COLOR_LIGHT;
    doc.rect(L, y, W, rowH).fill(bg);

    doc.fillColor(COLOR_NAVY).fontSize(7.5).font('Helvetica-Bold')
      .text(keyStr, L + 5, y + 4, { width: keyW - 10 });

    const valCol = keyStr.includes('Status') ? statusColor(highlightStatus) : '#222222';
    doc.fillColor(valCol).fontSize(7.5).font(keyStr.includes('Status') ? 'Helvetica-Bold' : 'Helvetica')
      .text(valStr, L + keyW + 5, y + 4, { width: valW - 10 });

    doc.rect(L, y, W, rowH).strokeColor('#E2E6EA').lineWidth(0.4).stroke();
    doc.y = y + rowH;
  }
  doc.y += 6;
}

function drawTableHeader(doc, L, W, headers, colWidths) {
  const rowH = 16;
  ensureSpace(doc, rowH + 18);
  const y = doc.y;
  doc.rect(L, y, W, rowH).fill(COLOR_NAVY);
  let x = L;
  for (let i = 0; i < headers.length; i++) {
    doc.fillColor(COLOR_WHITE).fontSize(7.5).font('Helvetica-Bold')
      .text(headers[i], x + 4, y + 4, { width: colWidths[i] - 8, lineBreak: false });
    x += colWidths[i];
  }
  doc.y = y + rowH;
}

function drawTableRow(doc, L, W, cells, colWidths, isAlt, isFlagged, onNewPage) {
  // Measure required wrapped height across all cells
  let maxH = 10;
  for (let i = 0; i < cells.length; i++) {
    const text = String(cells[i] || '');
    doc.fontSize(7).font(i === 2 ? 'Helvetica-Bold' : 'Helvetica');
    const h = doc.heightOfString(text, { width: colWidths[i] - 8 });
    if (h > maxH) maxH = h;
  }
  const rowH = Math.max(18, Math.ceil(maxH) + 8);

  const maxBottom = doc.page.height - doc.page.margins.bottom;
  if (doc.y + rowH > maxBottom) {
    doc.addPage();
    if (onNewPage) onNewPage();
  }

  const y = doc.y;
  const bg = isFlagged ? '#FDF2F0' : (isAlt ? COLOR_LIGHT : COLOR_WHITE);
  doc.rect(L, y, W, rowH).fill(bg);

  let x = L;
  for (let i = 0; i < cells.length; i++) {
    let col = '#222222';
    const text = String(cells[i] || '');
    if (text === 'COMPLIANT') col = COLOR_GREEN;
    else if (text.includes('NON-COMPLIANT') || text.includes('NON_COMPLIANT')) col = COLOR_RED;
    else if (text.includes('NEEDS REVIEW') || text === 'OCR FAILED') col = COLOR_AMBER;
    else if (text === 'NOT APPLICABLE') col = COLOR_GREY;

    doc.fillColor(col).fontSize(7).font(i === 2 ? 'Helvetica-Bold' : 'Helvetica')
      .text(text, x + 4, y + 4, { width: colWidths[i] - 8 });
    x += colWidths[i];
  }
  doc.rect(L, y, W, rowH).strokeColor('#E2E6EA').lineWidth(0.3).stroke();
  doc.y = y + rowH;
}
