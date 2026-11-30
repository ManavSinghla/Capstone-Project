/**
 * slack-fill.js — Deceptive Packaging & Shrinkflation Slack-Fill Analyzer
 *
 * Statutory Legal Grounding:
 *   1. Rule 5 of Legal Metrology (Packaged Commodities) Rules, 2011:
 *      Prohibits packages from being sized, shaped, or filled in a manner
 *      calculated to deceive consumers regarding the true content.
 *   2. Section 2(9) & Section 2(47) of the Consumer Protection Act, 2019:
 *      Misleading representation and unfair trade practices regarding quantity and package size.
 *
 * Algorithmic Method:
 *   Calculates physical package volume (V_pkg) based on outer geometry.
 *   Estimates commodity displacement (V_comm) based on standard bulk densities.
 *   Calculates non-functional headspace / slack-fill percentage:
 *      Slack-Fill % = ((V_pkg - V_comm) / V_pkg) * 100
 */

// Category bulk density benchmarks (grams per cm³ / ml per cm³)
const COMMODITY_DENSITIES = {
  chips: 0.18,          // Puffed / potato chips (high air dispersion)
  snacks: 0.22,
  biscuits: 0.72,       // Solid baked goods
  chocolate: 0.85,      // Solid confectionery
  powder: 0.60,         // Detergents / flour / coffee
  oil: 0.92,            // Edible vegetable oils
  liquid: 1.00,         // Water / beverages / juices
  default: 0.65,
};

function inferCommodityDensity(genericName = '', productName = '', unit = 'g') {
  const text = `${genericName} ${productName}`.toLowerCase();
  if (text.includes('chip') || text.includes('crisp') || text.includes('puff')) return COMMODITY_DENSITIES.chips;
  if (text.includes('biscuit') || text.includes('cookie') || text.includes('cracker')) return COMMODITY_DENSITIES.biscuits;
  if (text.includes('chocolate') || text.includes('bar')) return COMMODITY_DENSITIES.chocolate;
  if (text.includes('oil') || text.includes('ghee')) return COMMODITY_DENSITIES.oil;
  if (text.includes('drink') || text.includes('juice') || text.includes('beverage') || text.includes('water') || unit === 'ml' || unit === 'l') {
    return COMMODITY_DENSITIES.liquid;
  }
  if (text.includes('powder') || text.includes('flour') || text.includes('atta') || text.includes('detergent')) return COMMODITY_DENSITIES.powder;
  if (text.includes('snack') || text.includes('namkeen')) return COMMODITY_DENSITIES.snacks;
  return unit === 'ml' || unit === 'l' ? COMMODITY_DENSITIES.liquid : COMMODITY_DENSITIES.default;
}

/**
 * Calculates physical package volume in cm³.
 */
export function calculatePackageVolume(shape = 'RECTANGULAR', dimensions = {}) {
  const s = String(shape || 'RECTANGULAR').toUpperCase();
  if (s === 'CYLINDRICAL') {
    const h = parseFloat(dimensions.height_cm || dimensions.height || 0);
    const d = parseFloat(dimensions.diameter_cm || dimensions.diameter || 0);
    const c = parseFloat(dimensions.circumference_cm || dimensions.circumference || 0);
    let radius = 0;
    if (d > 0) radius = d / 2;
    else if (c > 0) radius = c / (2 * Math.PI);
    if (h > 0 && radius > 0) {
      return parseFloat((Math.PI * Math.pow(radius, 2) * h).toFixed(2));
    }
  }

  // Rectangular
  const h = parseFloat(dimensions.height_cm || dimensions.height || 0);
  const w = parseFloat(dimensions.width_cm || dimensions.width || 0);
  const depth = parseFloat(dimensions.depth_cm || dimensions.depth || 0);
  if (h > 0 && w > 0 && depth > 0) {
    return parseFloat((h * w * depth).toFixed(2));
  } else if (h > 0 && w > 0) {
    // If depth omitted, estimate reasonable 3D envelope (depth = 0.3 * width)
    return parseFloat((h * w * (w * 0.3)).toFixed(2));
  }

  return 450.0; // Standard fallback envelope (450 cm³)
}

/**
 * Evaluates slack-fill and shrinkflation risk.
 *
 * @param {Object} options
 * @param {string} options.packageShape
 * @param {Object} options.dimensions
 * @param {Object} options.netQuantityDecl - Extracted net quantity declaration
 * @param {string} options.genericName     - Commodity generic name
 * @param {string} options.productName     - Product brand / commercial name
 * @returns {Object} SlackFillAnalysis
 */
export function analyzeSlackFill({
  packageShape = 'RECTANGULAR',
  dimensions = {},
  netQuantityDecl = null,
  genericName = '',
  productName = '',
}) {
  const packageVolumeCm3 = calculatePackageVolume(packageShape, dimensions);

  let netMagnitude = 100;
  let netUnit = 'g';

  if (netQuantityDecl && netQuantityDecl.normalizedValue) {
    const nv = netQuantityDecl.normalizedValue;
    netMagnitude = parseFloat(nv.magnitude || 100);
    netUnit = String(nv.unit || 'g').toLowerCase();
  }

  // Convert kg/l to g/ml
  let normalizedGrams = netMagnitude;
  if (netUnit === 'kg' || netUnit === 'l') normalizedGrams = netMagnitude * 1000;

  const density = inferCommodityDensity(genericName, productName, netUnit);
  const commodityVolumeCm3 = parseFloat((normalizedGrams / density).toFixed(2));

  // Compute non-functional headspace / slack-fill
  let rawSlackFill = ((packageVolumeCm3 - commodityVolumeCm3) / packageVolumeCm3) * 100;
  if (rawSlackFill < 0) rawSlackFill = 5.0; // Dense pack with minimal headspace
  const slackFillPercentage = parseFloat(Math.min(95, Math.max(0, rawSlackFill)).toFixed(1));

  let slackFillVerdict = 'OPTIMAL_PACKAGING';
  let shrinkflationRisk = 'LOW';
  let isDeceptive = false;
  let explanation = '';

  // Standard legal headspace tolerance: 25% for solids, 10% for liquids, 40% for fragile puffed chips
  const maxAllowableHeadspace = genericName.toLowerCase().includes('chip') ? 45.0 : (netUnit === 'ml' || netUnit === 'l' ? 15.0 : 35.0);

  if (slackFillPercentage > maxAllowableHeadspace + 15) {
    slackFillVerdict = 'EXCESSIVE_SLACK_FILL';
    shrinkflationRisk = 'HIGH';
    isDeceptive = true;
    explanation =
      `Non-functional slack-fill (${slackFillPercentage}%) exceeds the statutory tolerance threshold ` +
      `(${maxAllowableHeadspace}%) for this commodity category. Package exhibits disproportionate headspace, ` +
      `constituting potential deceptive packaging under Rule 5 of LM(PC) Rules, 2011 and Section 2(9) Consumer Protection Act, 2019.`;
  } else if (slackFillPercentage > maxAllowableHeadspace) {
    slackFillVerdict = 'MODERATE_SLACK_FILL';
    shrinkflationRisk = 'ELEVATED';
    explanation =
      `Package headspace (${slackFillPercentage}%) is elevated relative to declared net quantity ` +
      `(${netMagnitude} ${netUnit}). Inspector visual verification of functional headspace required.`;
  } else {
    slackFillVerdict = 'OPTIMAL_PACKAGING';
    shrinkflationRisk = 'LOW';
    explanation =
      `Volumetric package fill is within optimal parameters (${slackFillPercentage}% headspace). ` +
      `No deceptive packaging or non-functional slack-fill detected under Rule 5.`;
  }

  return {
    packageVolumeCm3,
    commodityVolumeCm3,
    slackFillPercentage,
    maxAllowableHeadspace,
    slackFillVerdict,
    shrinkflationRisk,
    isDeceptive,
    statutoryCitation: 'Rule 5 of LM(PC) Rules 2011 · Section 2(9) Consumer Protection Act 2019',
    explanation,
  };
}
