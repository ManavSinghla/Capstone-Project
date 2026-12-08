/**
 * normalizer.js — Raw OCR text -> Structured Declaration Entities
 *
 * Accepts the array of text_blocks from the OCR service response
 * and parses each block into strongly typed declaration objects
 * under the Legal Metrology (Packaged Commodities) Rules, 2011.
 *
 * This module is PURE — zero external DB, network, or framework dependencies.
 * All regex patterns produce null on non-match (never throw).
 *
 * Returns: { fieldName: { rawText, normalizedValue, boundingBox, confidence, isUserOverridden? } }
 */

import { MIN_CONFIDENCE_THRESHOLD } from './types.js';

// --- Indian Currency Patterns (English + Hindi Devanagari + OCR glyph variants) ---
const CURRENCY_REGEX = '(?:rs\\.?|\\u20B9|inr|रु\\.?|रुपये)?';

const TAX_CLAUSE_PATTERN = /(?:incl(?:usive)?\.?\s*(?:of\s*)?all\s*tax(?:es)?|सभी\s*करों?\s*सहित)(?=$|[\s.,;:)\]])/i;

// --- Rule 6(1)(e): MRP ---------------------------------------------------------
// Mandatory format: MRP inclusive of all taxes.
// Handles split/stamped tokens ("MRP ₹ 64.00", "MRPE 64.00", "M.R.P. 64 . 00", Hindi MRP)
const MRP_LABEL_PREFIX = '(?:m\\.?r\\.?p\\.?|maximum\\s+retail\\s+price|अधिकतम\\s+खुदरा\\s+मूल्य|एम\\.?आर\\.?पी\\.?)';
const MRP_WITH_TAXES_PATTERN = new RegExp(
  `${MRP_LABEL_PREFIX}[\\s:.-]*(?:rs\\.?|\\u20B9|inr|रु\\.?|re\\.?|[efz])?\\s*([\\d,]+(?:\\s*\\.\\s*\\d{1,2})?)\\s*(?:\\/-)?\\s*(?:\\(?\\s*(?:incl(?:usive)?\\.?\\s*(?:of\\s*)?all\\s*tax(?:es)?|सभी\\s*करों?\\s*सहित)\\s*\\)?)`,
  'i'
);

// 2. Bare MRP without taxes phrase (triggers non-compliance in rule evaluation):
const MRP_BARE_PATTERN = new RegExp(
  `${MRP_LABEL_PREFIX}[\\s:.-]*(?:rs\\.?|\\u20B9|inr|रु\\.?|re\\.?|[efz])?\\s*([\\d,]+(?:\\s*\\.\\s*\\d{1,2})?)\\s*(?:\\/-)?`,
  'i'
);

// --- Rule 6(11): Unit Sale Price (USP) -----------------------------------------
// Accepts: "Unit Sale Price: Rs. 0.60/g", "UNIT SALE PRICE : ₹ 0.64 / g", Hindi USP
const USP_PATTERN = new RegExp(
  `(?:unit\\s*sale\\s*price|u\\.?s\\.?p\\.?|इकाई\\s*विक्रय\\s*मूल्य)[\\s:.-]*(?:rs\\.?|\\u20B9|inr|रु\\.?|re\\.?|[efz])?\\s*([\\d,]+(?:\\s*\\.\\s*\\d{1,4})?)\\s*(?:\\/|per\\s+|प्रति\\s+)\\s*(g|kg|gm|gms|ml|l|ltr|litres?|liters?|cm|m|meters?|metres?|no|nos?\\.?|pieces?|pcs|units?|u|n|ग्राम|किग्रा)(?=$|[\\s.,;:)/\\]])`,
  'i'
);

// --- Rule 6(1)(c): Net Quantity ------------------------------------------------
// Standard metric units under Second Schedule: g, kg, ml, l, m, cm, mm, N, U (plus Hindi labels)
const NET_QTY_PATTERN =
  /(?:net\s+(?:wt\.?|weight|qty\.?|quantity|content|vol\.?|volume)|शुद्ध\s*(?:वजन|भार|मात्रा)|कुल\s*वजन|qty\.?|weight|quantity|contents)\s*:?\s*([\d,]+(?:\.\d+)?)\s*(kg|g|gm|gms|grams?|l|ltr|litres?|liters?|ml|milli\s*litres?|cm|mm|m|meters?|metres?|nos?\.?|pieces?|pcs|units?|oz|ounces?|lbs?|pounds?|u|n|ग्राम|किलोग्राम|मिली|लीटर)(?=$|[\s.,;:)\]])/i;

// Fallback short net qty pattern (e.g. "200 g", "500 ml" when label is concise)
const NET_QTY_SHORT_PATTERN =
  /^([\d,]+(?:\.\d+)?)\s*(kg|g|gm|gms|l|ltr|ml|cm|mm|m|nos?|pcs|units?)\b/i;

// --- Rule 6(1)(d): Month & Year of Manufacture / Packing -----------------------
// 1. Numeric: "Mfg: 10/2026", "Mfd on 05/2024", "Date of Mfg: 15/10/2026", "PKD 03/24"
const MFG_NUMERIC_PATTERN =
  /(?:mfg\.?|mfd\.?|manufactured|packing|packed|pkd)\s*(?:date|on)?\s*:?\s*(?:(\d{1,2})[\/\-])?(\d{1,2})[\/\-](\d{2,4})/i;

// 2. Named month: "Mfg: OCT 2024", "Mfg. Date OCT. 2025", "Manufactured: October 2026"
const MFG_TEXT_PATTERN =
  /(?:mfg\.?|mfd\.?|manufactured|packing|packed|pkd|उत्पादन|निर्माण)\s*(?:date|on|तिथि)?\s*:?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[\s\.\/\-]+(\d{2,4})/i;

// --- Rule 6(1)(da): Expiry Date / Best Before ----------------------------------
// 1. Explicit Expiry: "Expiry Date: 10/2027", "EXP: 12/2025", "Best Before: 06/2026", "Use by: 15/08/2026"
const EXPIRY_NUMERIC_PATTERN =
  /(?:exp\.?|expiry|best\s+before|use\s+by|समाप्ति)\s*(?:date|तिथि)?\s*:?\s*(?:(\d{1,2})[\/\-])?(\d{1,2})[\/\-](\d{2,4})/i;

// 2. Named month expiry: "Best Before: Nov 2026", "EXPIRY DATE SEPT. 2027"
const EXPIRY_TEXT_PATTERN =
  /(?:exp\.?|expiry|best\s+before|use\s+by|समाप्ति)\s*(?:date|तिथि)?\s*:?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[\s\.\/\-]+(\d{2,4})/i;

// 3. Duration phrase: "Best Before 12 Months from Mfg", "Use within 180 days of pkd"
const EXPIRY_DURATION_PATTERN =
  /(?:best\s+before|use\s+within)\s*:?\s*(\d+)\s*(months?|days?|years?)\s*(?:from\s+(?:mfg|packing|pkd|date\s+of\s+mfg))?/i;

// --- Rule 6(1)(a): Manufacturer / Packer Name & Postal Address ------------------
// Identifies manufacturer/packer/importer lead-ins and postal address
const MFG_ADDRESS_PATTERN =
  /(?:mfg\.?\s*(?:&|and)?\s*pkd\.?\s*by|manufactured\s*(?:&|and)?\s*packed\s*by|manufactured\s*by|mfd\.?\s*by|packed\s*by|pkd\.?\s*by|marketed\s*by|mktd\.?\s*by|imported\s*by)\s*:?\s*([^\n\r]+)/i;

// Indian 6-digit postal PIN code (e.g. 110001, 560001, 400 099, 173229)
const INDIAN_PINCODE_PATTERN = /\b([1-9][0-9]{2}\s?[0-9]{3})\b/;

// Common Indian States for address validation
const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh',
  'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka',
  'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram',
  'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu',
  'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Delhi', 'Chandigarh', 'Puducherry'
];

// --- Rule 6(1)(aa): Country of Origin ------------------------------------------
const COUNTRY_ORIGIN_PATTERN =
  /(?:country\s+of\s+origin|made\s+in|product\s+of|origin)\s*:?\s*([a-zA-Z\s]{3,25})/i;

// --- Rule 6(1)(b): Generic / Common Name ---------------------------------------
const GENERIC_NAME_PATTERN =
  /(?:generic\s+name|commodity|product\s+name|item|सामान्य\s+नाम)\s*:?\s*([\p{L}0-9\s\(\)\-]{2,50})/iu;

// --- Rule 6(2): Consumer Care Details ------------------------------------------
const PHONE_PATTERN =
  /(?:\+91[-\s]?)?[6-9]\d{9}|(?:1800|1860)[-\s]?\d{2,4}[-\s]?\d{3,4}(?:[-\s]?\d{3,4})?|1[0-9]{3}[-\s]?[0-9]{3}[-\s]?[0-9]{4}|0\d{2,4}[-\s]?\d{6,8}/;
const EMAIL_PATTERN =
  /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;
const CARE_ADDRESS_PATTERN =
  /(?:consumer\s+care|customer\s+care|helpline|feedback|in\s+case\s+of\s+complaints)\s*:?\s*([^\n\r]*)/i;

// Month abbreviation map
const MONTH_MAP = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/**
 * Normalizes 2-digit or 4-digit year into full 4-digit number.
 * e.g. 24 -> 2024, 2026 -> 2026.
 */
function normalizeYear(yearStr) {
  const y = parseInt(yearStr, 10);
  if (y < 100) return 2000 + y;
  return y;
}

/**
 * Normalizes metric quantity unit string into standard symbol.
 */
function normalizeUnit(unitStr) {
  const u = unitStr.toLowerCase().trim();
  if (['g', 'gm', 'gms', 'gram', 'grams', 'ग्राम'].includes(u)) return 'g';
  if (['kg', 'kgs', 'kilogram', 'kilograms', 'किग्रा', 'किलोग्राम'].includes(u)) return 'kg';
  if (['ml', 'milli litres', 'millilitres', 'milliliters', 'मिली'].includes(u)) return 'ml';
  if (['l', 'ltr', 'litre', 'litres', 'liter', 'liters', 'लीटर'].includes(u)) return 'l';
  if (['cm', 'centimetre', 'centimeter'].includes(u)) return 'cm';
  if (['mm', 'millimetre', 'millimeter'].includes(u)) return 'mm';
  if (['m', 'meter', 'metre', 'meters', 'metres'].includes(u)) return 'm';
  if (['no', 'nos', 'number', 'piece', 'pieces', 'pcs', 'unit', 'units', 'u', 'n'].includes(u)) return 'number';
  return u;
}

/**
 * Extracts ALL Legal Metrology declarations present inside a single OCR block.
 * Supports lines containing multiple declarations (e.g. "Mfg: 09/26  Exp: 03/27"
 * or "Net Wt: 200 g  MRP Rs. 50.00 (incl. of all taxes)").
 */
export function parseBlockFields(block) {
  const { text, confidence, bounding_box } = block;
  const base = { rawText: text, confidence, boundingBox: bounding_box };
  const matches = [];

  // 1. MRP (Check with tax clause first, then bare)
  const mrpTaxMatch = text.match(MRP_WITH_TAXES_PATTERN);
  if (mrpTaxMatch) {
    matches.push({
      fieldName: 'mrp',
      parsed: {
        ...base,
        normalizedValue: {
          amount: parseFloat(mrpTaxMatch[1].replace(/[,\s]/g, '')),
          currency: 'INR',
          inclTaxes: true,
        },
      },
    });
  } else {
    const mrpBareMatch = text.match(MRP_BARE_PATTERN);
    if (mrpBareMatch) {
      matches.push({
        fieldName: 'mrp',
        parsed: {
          ...base,
          normalizedValue: {
            amount: parseFloat(mrpBareMatch[1].replace(/[,\s]/g, '')),
            currency: 'INR',
            inclTaxes: false,
          },
        },
      });
    }
  }

  // 2. Unit Sale Price (USP)
  const uspMatch = text.match(USP_PATTERN);
  if (uspMatch) {
    const rawUnit = uspMatch[2].toLowerCase();
    matches.push({
      fieldName: 'unit_sale_price',
      parsed: {
        ...base,
        normalizedValue: {
          amount: parseFloat(uspMatch[1].replace(/[,\s]/g, '')),
          baseUnit: normalizeUnit(rawUnit),
          rawUnit,
          currency: 'INR',
        },
      },
    });
  }

  // 3. Net Quantity
  const qtyMatch = text.match(NET_QTY_PATTERN);
  if (qtyMatch) {
    const unit = normalizeUnit(qtyMatch[2]);
    matches.push({
      fieldName: 'net_quantity',
      parsed: {
        ...base,
        normalizedValue: {
          magnitude: parseFloat(qtyMatch[1].replace(/,/g, '')),
          unit,
          isStandardUnit: ['g', 'kg', 'ml', 'l', 'm', 'cm', 'number'].includes(unit),
        },
      },
    });
  }

  // 4. Manufacturing Date
  const mfgNumMatch = text.match(MFG_NUMERIC_PATTERN);
  if (mfgNumMatch) {
    const month = parseInt(mfgNumMatch[2], 10);
    const year = normalizeYear(mfgNumMatch[3]);
    if (month >= 1 && month <= 12) {
      matches.push({
        fieldName: 'mfg_date',
        parsed: {
          ...base,
          normalizedValue: {
            day: mfgNumMatch[1] ? parseInt(mfgNumMatch[1], 10) : null,
            month,
            year,
            formatted: `${String(month).padStart(2, '0')}/${year}`,
          },
        },
      });
    }
  } else {
    const mfgTextMatch = text.match(MFG_TEXT_PATTERN);
    if (mfgTextMatch) {
      const monthKey = mfgTextMatch[1].toLowerCase().slice(0, 3);
      const month = MONTH_MAP[monthKey] || 1;
      const year = normalizeYear(mfgTextMatch[2]);
      matches.push({
        fieldName: 'mfg_date',
        parsed: {
          ...base,
          normalizedValue: {
            month,
            year,
            formatted: `${String(month).padStart(2, '0')}/${year}`,
          },
        },
      });
    }
  }

  // 5. Expiry Date / Best Before
  const expDurationMatch = text.match(EXPIRY_DURATION_PATTERN);
  if (expDurationMatch) {
    matches.push({
      fieldName: 'expiry_date',
      parsed: {
        ...base,
        normalizedValue: {
          durationValue: parseInt(expDurationMatch[1], 10),
          durationUnit: expDurationMatch[2].toLowerCase(),
          isDuration: true,
          formatted: `Best before ${expDurationMatch[1]} ${expDurationMatch[2]} from mfg`,
        },
      },
    });
  } else {
    const expNumMatch = text.match(EXPIRY_NUMERIC_PATTERN);
    if (expNumMatch) {
      const m = parseInt(expNumMatch[2], 10);
      const y = normalizeYear(expNumMatch[3]);
      if (m >= 1 && m <= 12) {
        matches.push({
          fieldName: 'expiry_date',
          parsed: {
            ...base,
            normalizedValue: {
              day: expNumMatch[1] ? parseInt(expNumMatch[1], 10) : null,
              month: m,
              year: y,
              isDuration: false,
              formatted: `${String(m).padStart(2, '0')}/${y}`,
            },
          },
        });
      }
    } else {
      const expTextMatch = text.match(EXPIRY_TEXT_PATTERN);
      if (expTextMatch) {
        const monthKey = expTextMatch[1].toLowerCase().slice(0, 3);
        const m = MONTH_MAP[monthKey] || 1;
        const y = normalizeYear(expTextMatch[2]);
        matches.push({
          fieldName: 'expiry_date',
          parsed: {
            ...base,
            normalizedValue: {
              day: null,
              month: m,
              year: y,
              isDuration: false,
              formatted: `${String(m).padStart(2, '0')}/${y}`,
            },
          },
        });
      }
    }
  }

  // 6. Country of Origin
  const originMatch = text.match(COUNTRY_ORIGIN_PATTERN);
  if (originMatch) {
    const country = originMatch[1].trim();
    const isDomestic = /^india$/i.test(country);
    matches.push({
      fieldName: 'country_of_origin',
      parsed: {
        ...base,
        normalizedValue: {
          country,
          isDomestic,
        },
      },
    });
  }

  // 7. Generic / Common Name
  const genericMatch = text.match(GENERIC_NAME_PATTERN);
  if (genericMatch) {
    matches.push({
      fieldName: 'generic_name',
      parsed: {
        ...base,
        normalizedValue: {
          name: genericMatch[1].trim(),
        },
      },
    });
  }

  // 8. Explicit Manufacturer / Packer / Importer Address & Customer Care
  const mfgAddrMatch = text.match(MFG_ADDRESS_PATTERN);
  const pinMatch = text.match(INDIAN_PINCODE_PATTERN);
  const phone = text.match(PHONE_PATTERN);
  const email = text.match(EMAIL_PATTERN);
  const careAddress = text.match(CARE_ADDRESS_PATTERN);

  if (mfgAddrMatch || (pinMatch && !careAddress && !phone && !email)) {
    const fullText = text.trim();
    const roleMatch = fullText.match(/(mfg|manufactured|pkd|packed|marketed|imported)/i);
    let role = 'manufacturer';
    if (roleMatch) {
      const r = roleMatch[1].toLowerCase();
      if (r.startsWith('pk') || r.startsWith('pack')) role = 'packer';
      else if (r.startsWith('mk') || r.startsWith('mark')) role = 'marketer';
      else if (r.startsWith('imp')) role = 'importer';
    }

    let detectedState = null;
    for (const state of INDIAN_STATES) {
      if (new RegExp(`\\b${state}\\b`, 'i').test(fullText)) {
        detectedState = state;
        break;
      }
    }

    const pincode = pinMatch ? pinMatch[1].replace(/\s/g, '') : null;

    matches.push({
      fieldName: 'manufacturer',
      parsed: {
        ...base,
        normalizedValue: {
          role,
          name: mfgAddrMatch ? mfgAddrMatch[1].split(',')[0].trim() : fullText.split(',')[0].trim(),
          address: fullText,
          pincode,
          state: detectedState,
          hasPincode: Boolean(pincode),
        },
      },
    });
  }

  if (phone || email || (careAddress && careAddress[1]?.trim())) {
    matches.push({
      fieldName: 'customer_care',
      parsed: {
        ...base,
        extractionSource: 'REGEX',
        normalizedValue: {
          phone: phone ? phone[0] : null,
          email: email ? email[0] : null,
          address: careAddress && careAddress[1]?.trim() ? careAddress[1].trim() : null,
        },
      },
    });
  }

  if (matches.length > 0) {
    return matches;
  }

  // 10. Neuro-Symbolic ML Hybrid Recovery:
  // When explicit regex prefixes are missing or OCR-corrupted, use the trained
  // TF-IDF + LogisticRegression classifier prediction (ml_prediction) when confident.
  const mlField = block.ml_prediction;
  const mlConf = Number(block.ml_confidence ?? 0);
  if (mlField && mlField !== 'OTHER_NOISE' && mlConf >= 0.65) {
    const hybridBase = {
      ...base,
      extractionSource: 'ML_HYBRID',
      mlConfidence: mlConf,
      confidence: Math.min(Number(confidence ?? 0), mlConf),
    };

    if (mlField === 'MRP') {
      const numMatch = text.match(/(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
      const inclTaxes = TAX_CLAUSE_PATTERN.test(text);
      if (numMatch) {
        return [{
          fieldName: 'mrp',
          parsed: {
            ...hybridBase,
            normalizedValue: {
              amount: parseFloat(numMatch[1].replace(/,/g, '')),
              currency: 'INR',
              inclTaxes,
            },
          },
        }];
      }
    }

    if (mlField === 'NET_QUANTITY') {
      const qMatch = text.match(NET_QTY_SHORT_PATTERN) || text.match(/([\d,]+(?:\.\d+)?)\s*(kg|g|gm|gms|l|ltr|ml|cm|mm|m|oz|lb|nos?|pcs|units?)\b/i);
      if (qMatch) {
        const unit = normalizeUnit(qMatch[2]);
        return [{
          fieldName: 'net_quantity',
          parsed: {
            ...hybridBase,
            normalizedValue: {
              magnitude: parseFloat(qMatch[1].replace(/,/g, '')),
              unit,
              isStandardUnit: ['g', 'kg', 'ml', 'l', 'm', 'cm', 'number'].includes(unit),
            },
          },
        }];
      }
    }

    if (mlField === 'UNIT_SALE_PRICE') {
      const uMatch = text.match(/([\d,]+(?:\.\d{1,4})?)\s*(?:\/|per\s+)\s*(g|kg|ml|l|cm|m|unit|units|nos?|pcs)\b/i);
      if (uMatch) {
        const rawUnit = uMatch[2].toLowerCase();
        return [{
          fieldName: 'unit_sale_price',
          parsed: {
            ...hybridBase,
            normalizedValue: {
              amount: parseFloat(uMatch[1].replace(/,/g, '')),
              baseUnit: normalizeUnit(rawUnit),
              rawUnit,
              currency: 'INR',
            },
          },
        }];
      }
    }

    if (mlField === 'MANUFACTURER') {
      const fullText = text.trim();
      let detectedState = null;
      for (const state of INDIAN_STATES) {
        if (new RegExp(`\\b${state}\\b`, 'i').test(fullText)) {
          detectedState = state;
          break;
        }
      }
      const pMatch = fullText.match(INDIAN_PINCODE_PATTERN);
      const pincode = pMatch ? pMatch[1].replace(/\s/g, '') : null;
      return [{
        fieldName: 'manufacturer',
        parsed: {
          ...hybridBase,
          normalizedValue: {
            role: /imported/i.test(fullText) ? 'importer' : 'manufacturer',
            name: fullText.split(',')[0].trim(),
            address: fullText,
            pincode,
            state: detectedState,
            hasPincode: Boolean(pincode),
          },
        },
      }];
    }

    if (mlField === 'GENERIC_NAME' && text.trim().length >= 3) {
      return [{
        fieldName: 'generic_name',
        parsed: {
          ...hybridBase,
          normalizedValue: {
            name: text.trim(),
          },
        },
      }];
    }

    if (mlField === 'COUNTRY_OF_ORIGIN') {
      const cleaned = text.replace(/^(?:country\s+of\s+origin|made\s+in|product\s+of|origin)\s*:?\s*/i, '').trim();
      if (cleaned.length >= 3) {
        return [{
          fieldName: 'country_of_origin',
          parsed: {
            ...hybridBase,
            normalizedValue: {
              country: cleaned,
              isDomestic: /^india$/i.test(cleaned),
            },
          },
        }];
      }
    }

    if (mlField === 'MFG_DATE') {
      const dm = text.match(/(?:(\d{1,2})[\/\-])?(\d{1,2})[\/\-](\d{2,4})/);
      if (dm) {
        const month = parseInt(dm[2], 10);
        const year = normalizeYear(dm[3]);
        if (month >= 1 && month <= 12) {
          return [{
            fieldName: 'mfg_date',
            parsed: {
              ...hybridBase,
              normalizedValue: {
                day: dm[1] ? parseInt(dm[1], 10) : null,
                month,
                year,
                formatted: `${String(month).padStart(2, '0')}/${year}`,
              },
            },
          }];
        }
      }
    }

    if (mlField === 'EXPIRY_DATE') {
      const dm = text.match(/(?:(\d{1,2})[\/\-])?(\d{1,2})[\/\-](\d{2,4})/);
      if (dm) {
        const month = parseInt(dm[2], 10);
        const year = normalizeYear(dm[3]);
        if (month >= 1 && month <= 12) {
          return [{
            fieldName: 'expiry_date',
            parsed: {
              ...hybridBase,
              normalizedValue: {
                day: dm[1] ? parseInt(dm[1], 10) : null,
                month,
                year,
                isDuration: false,
                formatted: `${String(month).padStart(2, '0')}/${year}`,
              },
            },
          }];
        }
      }
    }
  }

  return [];
}

/**
 * Parses a single OCR text block into its primary declaration field.
 */
export function parseBlock(block) {
  return parseBlockFields(block)[0] || null;
}

/**
 * Normalizes an array of OCR text blocks into a declarations map.
 * Multi-block entity aggregation: merges related text blocks (e.g. phone in block 1,
 * email in block 2, or address multi-line continuation).
 *
 * @param {Array} textBlocks - Array of OCR text blocks
 * @returns {Object} Map of fieldName -> { rawText, normalizedValue, boundingBox, confidence }
 */
export function normalizeDeclarations(textBlocks = []) {
  const validBlocks = (textBlocks || []).filter((b) => b && b.text && String(b.text).trim());
  const declarations = {};

  function mergeParsed(fieldName, parsed) {
    if (!declarations[fieldName]) {
      declarations[fieldName] = parsed;
      return;
    }

    if (fieldName === 'customer_care') {
      const existing = declarations.customer_care;
      declarations.customer_care = {
        ...existing,
        rawText: existing.rawText === parsed.rawText ? existing.rawText : `${existing.rawText} | ${parsed.rawText}`,
        confidence: Math.max(existing.confidence, parsed.confidence),
        normalizedValue: {
          phone: parsed.normalizedValue.phone || existing.normalizedValue.phone,
          email: parsed.normalizedValue.email || existing.normalizedValue.email,
          address: parsed.normalizedValue.address || existing.normalizedValue.address,
        },
      };
    } else if (fieldName === 'manufacturer') {
      const existing = declarations.manufacturer;
      if (!existing.normalizedValue.pincode && parsed.normalizedValue.pincode) {
        declarations.manufacturer = {
          ...parsed,
          rawText: existing.rawText.includes(parsed.rawText)
            ? parsed.rawText
            : `${existing.rawText}\n${parsed.rawText}`,
          normalizedValue: {
            ...parsed.normalizedValue,
            name: existing.normalizedValue.name || parsed.normalizedValue.name,
            address: `${existing.normalizedValue.address}, ${parsed.normalizedValue.address}`,
          },
          confidence: Math.max(existing.confidence, parsed.confidence),
        };
      } else if (parsed.confidence > existing.confidence) {
        declarations.manufacturer = parsed;
      }
    } else if (
      fieldName === 'mrp' &&
      !declarations.mrp.normalizedValue.inclTaxes &&
      parsed.normalizedValue.inclTaxes
    ) {
      declarations.mrp = parsed;
    } else if (parsed.confidence > declarations[fieldName].confidence) {
      declarations[fieldName] = parsed;
    }
  }

  // Pass 1: Extract all declarations present on each individual block
  for (const block of validBlocks) {
    const results = parseBlockFields(block);
    for (const { fieldName, parsed } of results) {
      mergeParsed(fieldName, parsed);
    }
  }

  // Pass 2: Multi-line adjacent stitching (2-block & 3-block spans) for split labels
  // e.g. "MRP Rs. 50" + "(Inclusive of all taxes)", or "Manufactured by:" + "Company" + "PIN"
  for (let i = 0; i < validBlocks.length; i += 1) {
    const b1 = validBlocks[i];
    const b2 = validBlocks[i + 1];
    const b3 = validBlocks[i + 2];

    if (b2) {
      const pairText = `${b1.text.trim()} ${b2.text.trim()}`;
      const pairBlock = {
        ...b1,
        text: pairText,
        confidence: Math.min(Number(b1.confidence ?? 0.9), Number(b2.confidence ?? 0.9)),
      };
      const pairMatches = parseBlockFields(pairBlock);
      for (const { fieldName, parsed } of pairMatches) {
        if (!declarations[fieldName]) {
          mergeParsed(fieldName, parsed);
        } else if (fieldName === 'mrp' && !declarations.mrp.normalizedValue.inclTaxes && parsed.normalizedValue.inclTaxes) {
          mergeParsed('mrp', parsed);
        } else if (fieldName === 'manufacturer' && !declarations.manufacturer.normalizedValue.pincode && parsed.normalizedValue.pincode) {
          mergeParsed('manufacturer', parsed);
        }
      }
    }

    if (b2 && b3) {
      const t1 = b1.text.trim();
      if (/^(?:mfg|manufactured|packed|pkd|marketed|imported)/i.test(t1)) {
        const triText = `${t1} ${b2.text.trim()} ${b3.text.trim()}`;
        const triBlock = {
          ...b1,
          text: triText,
          confidence: Math.min(
            Number(b1.confidence ?? 0.9),
            Number(b2.confidence ?? 0.9),
            Number(b3.confidence ?? 0.9)
          ),
        };
        const triMatches = parseBlockFields(triBlock);
        for (const { fieldName, parsed } of triMatches) {
          if (fieldName === 'manufacturer' && (!declarations.manufacturer || !declarations.manufacturer.normalizedValue.pincode)) {
            mergeParsed('manufacturer', parsed);
          }
        }
      }
    }
  }

  // Pass 2B: Spatial Proximity & Vertical Column Stitching
  // Handles sideways/stamped white strips where "64.00" sits vertically above "MRP ₹"
  // or "0.64 / g" sits adjacent to "UNIT SALE PRICE : ₹" with other left-column blocks in between.
  const KEYWORD_STITCH_RE =
    /(?:m\.?r\.?p\.?|unit\s*sale\s*price|u\.?s\.?p\.?|mfg|mfd|exp|expiry|best\s+before|net\s*(?:wt|qty|weight)|lot\s*no|अधिकतम|इकाई|शुद्ध|उत्पादन|निर्माण|समाप्ति)/i;
  const fieldClaimedValueBlock = {};
  for (let i = 0; i < validBlocks.length; i += 1) {
    const b1 = validBlocks[i];
    if (!b1.bounding_box || !KEYWORD_STITCH_RE.test(b1.text)) continue;
    const bb1 = b1.bounding_box;
    const cx1 = 0.5 * (bb1.x_min + bb1.x_max);
    const cy1 = 0.5 * (bb1.y_min + bb1.y_max);
    const w1 = Math.max(12, bb1.x_max - bb1.x_min);
    const h1 = Math.max(12, bb1.y_max - bb1.y_min);

    const neighbors = [];
    for (let j = 0; j < validBlocks.length; j += 1) {
      if (i === j) continue;
      const b2 = validBlocks[j];
      const bb2 = b2.bounding_box;
      if (!bb2) continue;
      // Never stitch across two distinct statutory keywords (prevents "MFG.DATE" + "EXPIRYDATE")
      if (KEYWORD_STITCH_RE.test(b2.text) && !TAX_CLAUSE_PATTERN.test(b2.text)) continue;
      const cx2 = 0.5 * (bb2.x_min + bb2.x_max);
      const cy2 = 0.5 * (bb2.y_min + bb2.y_max);
      const w2 = Math.max(12, bb2.x_max - bb2.x_min);
      const h2 = Math.max(12, bb2.y_max - bb2.y_min);
      const dx = Math.abs(cx1 - cx2);
      const dy = Math.abs(cy1 - cy2);
      const refSize = Math.max(w1, h1, w2, h2, 24);
      const sameCol = dx <= Math.max(w1, w2, 30) * 1.6 && dy <= refSize * 2.5;
      const sameRow = dy <= Math.max(h1, h2, 24) * 1.6 && dx <= refSize * 2.5;
      if (sameCol || sameRow) {
        neighbors.push({ b2, j, dist: Math.hypot(dx, dy) });
      }
    }
    neighbors.sort((a, b) => a.dist - b.dist);

    for (const { b2, j } of neighbors.slice(0, 6)) {
      const candTexts = [
        `${b1.text.trim()} ${b2.text.trim()}`,
        `${b2.text.trim()} ${b1.text.trim()}`,
      ];
      for (const cand of candTexts) {
        const stBlock = {
          ...b1,
          text: cand,
          confidence: Math.min(Number(b1.confidence ?? 0.9), Number(b2.confidence ?? 0.9)),
        };
        for (const { fieldName, parsed } of parseBlockFields(stBlock)) {
          // Prevent a date value block (e.g. "SEPT.2027") already matched to EXPIRY from being claimed by MFG
          const opposingField =
            fieldName === 'mfg_date' ? 'expiry_date' : fieldName === 'expiry_date' ? 'mfg_date' : null;
          if (opposingField && fieldClaimedValueBlock[opposingField] === j) {
            continue;
          }
          if (!declarations[fieldName]) {
            mergeParsed(fieldName, parsed);
            fieldClaimedValueBlock[fieldName] = j;
          } else if (fieldName === 'mrp' && !declarations.mrp.normalizedValue.inclTaxes && parsed.normalizedValue.inclTaxes) {
            mergeParsed('mrp', parsed);
          } else if (fieldName === 'manufacturer' && !declarations.manufacturer.normalizedValue.pincode && parsed.normalizedValue.pincode) {
            mergeParsed('manufacturer', parsed);
          }
        }
      }
    }
  }

  // Pass 3: Standalone tax-clause block upgrade for split MRP + "(Inclusive of all taxes)" anywhere on same surface
  if (declarations.mrp && !declarations.mrp.normalizedValue.inclTaxes) {
    const taxBlock = validBlocks.find((b) => TAX_CLAUSE_PATTERN.test(b.text));
    if (taxBlock) {
      declarations.mrp = {
        ...declarations.mrp,
        rawText: `${declarations.mrp.rawText} ${taxBlock.text.trim()}`,
        normalizedValue: {
          ...declarations.mrp.normalizedValue,
          inclTaxes: true,
        },
      };
    }
  }

  // Pass 4: Standalone concise Net Quantity fallback (e.g. "200 g" or "500 ml" printed without "Net Wt" prefix)
  if (!declarations.net_quantity) {
    for (const block of validBlocks) {
      const m = block.text.trim().match(NET_QTY_SHORT_PATTERN);
      if (m) {
        const unit = normalizeUnit(m[2]);
        declarations.net_quantity = {
          rawText: block.text,
          confidence: block.confidence,
          boundingBox: block.bounding_box,
          normalizedValue: {
            magnitude: parseFloat(m[1].replace(/,/g, '')),
            unit,
            isStandardUnit: ['g', 'kg', 'ml', 'l', 'm', 'cm', 'number'].includes(unit),
          },
        };
        break;
      }
    }
  }

  return declarations;
}

/**
 * Checks if a declaration's confidence meets the minimum threshold.
 * Used by rules to decide between NON_COMPLIANT and NEEDS_REVIEW.
 *
 * @param {Object} declaration
 * @returns {boolean}
 */
export function isConfident(declaration) {
  if (!declaration) return false;
  if (declaration.isUserOverridden === true) return true;
  return Boolean(declaration.confidence >= MIN_CONFIDENCE_THRESHOLD);
}
