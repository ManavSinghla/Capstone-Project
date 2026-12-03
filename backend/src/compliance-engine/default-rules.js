/**
 * default-rules.js — Verified Statutory Rule Catalog for LM(PC) Rules 2011 (as amended 2021/2022)
 * Separated from Express routes so both API handlers and the AI Council Evidence Validator
 * can import without circular dependencies.
 */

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
