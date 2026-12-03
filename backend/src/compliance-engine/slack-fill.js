/**
 * slack-fill.js — Advisory Volumetric Headspace & Rule 23 Deceptive-Package Screening
 *
 * Statutory Legal Grounding:
 *   1. Rule 23 of Legal Metrology (Packaged Commodities) Rules, 2011 (Deceptive Packages):
 *      Prohibits packages designed, formed, or filled so as to give an exaggerated or
 *      misleading impression of quantity, while recognizing technologically justified
 *      headspace for product protection or filling machinery. (Rule 5 governs standard
 *      quantities and is distinct from deceptive package shape/fill.)
 *   2. Section 2(9) & Section 2(47) of the Consumer Protection Act, 2019:
 *      Consumer right to accurate quantity disclosures and unfair trade practices.
 *
 * IMPORTANT LIMITATION:
 *   A packaging photograph + outer envelope dimensions CANNOT establish actual internal
 *   cavity volume, actual net product volume, or whether headspace is functionally required.
 *   This module emits an ADVISORY SCREENING SIGNAL for physical inspection triage only,
 *   never a statutory proof of Rule 23 violation.
 */

// Heuristic category bulk density assumptions (g/cm³ or ml/cm³)
const COMMODITY_DENSITIES = {
  chips:     { density: 0.18, note: 'Heuristic benchmark: puffed snack chips (~0.18 g/cm³)', reasons: ['Nitrogen cushion for fragile chip protection', 'Product settling during transit'] },
  snacks:    { density: 0.22, note: 'Heuristic benchmark: dry extruded snacks (~0.22 g/cm³)', reasons: ['Fragile snack cushioning', 'High-speed vertical form-fill-seal clearance'] },
  biscuits:  { density: 0.72, note: 'Heuristic benchmark: baked biscuits/cookies (~0.72 g/cm³)', reasons: ['Internal tray/rib protection against breakage'] },
  chocolate: { density: 0.85, note: 'Heuristic benchmark: solid confectionery (~0.85 g/cm³)', reasons: ['Thermal/foil wrapper clearance'] },
  powder:    { density: 0.60, note: 'Heuristic benchmark: powders/flours (~0.60 g/cm³)', reasons: ['Post-fill powder settling', 'Auger filling headspace'] },
  oil:       { density: 0.92, note: 'Heuristic benchmark: edible vegetable oil (~0.92 g/cm³)', reasons: ['Thermal liquid expansion allowance'] },
  liquid:    { density: 1.00, note: 'Heuristic benchmark: aqueous beverage (~1.00 g/cm³)', reasons: ['Liquid thermal expansion & neck-space allowance'] },
  default:   { density: 0.65, note: 'Generic dry-commodity fallback density (~0.65 g/cm³)', reasons: ['Packaging protection or machinery filling clearance'] },
};

function inferCommodityDensityInfo(genericName = '', productName = '', unit = 'g') {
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
  return (unit === 'ml' || unit === 'l') ? COMMODITY_DENSITIES.liquid : COMMODITY_DENSITIES.default;
}

/**
 * Computes estimated outer envelope volume in cm³ and reports geometry source.
 * Also preserves numeric return for backwards compatibility when called directly,
 * while calculatePackageVolumeDetails exposes provenance.
 */
export function calculatePackageVolumeDetails(shape = 'RECTANGULAR', dimensions = {}) {
  const s = String(shape || 'RECTANGULAR').toUpperCase();
  if (s === 'CYLINDRICAL') {
    const h = parseFloat(dimensions.height_cm || dimensions.height || 0);
    const d = parseFloat(dimensions.diameter_cm || dimensions.diameter || 0);
    const c = parseFloat(dimensions.circumference_cm || dimensions.circumference || 0);
    let radius = 0;
    if (d > 0) radius = d / 2;
    else if (c > 0) radius = c / (2 * Math.PI);
    if (h > 0 && radius > 0) {
      return {
        volumeCm3: parseFloat((Math.PI * Math.pow(radius, 2) * h).toFixed(2)),
        geometrySource: 'USER_DECLARED_DIMENSIONS',
      };
    }
  }

  const h = parseFloat(dimensions.height_cm || dimensions.height || 0);
  const w = parseFloat(dimensions.width_cm || dimensions.width || 0);
  const depth = parseFloat(dimensions.depth_cm || dimensions.depth || 0);
  if (h > 0 && w > 0 && depth > 0) {
    return {
      volumeCm3: parseFloat((h * w * depth).toFixed(2)),
      geometrySource: 'USER_DECLARED_DIMENSIONS',
    };
  }
  if (h > 0 && w > 0) {
    return {
      volumeCm3: parseFloat((h * w * (w * 0.3)).toFixed(2)),
      geometrySource: 'PARTIAL_DIMENSION_ESTIMATE',
    };
  }

  return {
    volumeCm3: null,
    geometrySource: 'UNVERIFIED_MISSING_DIMENSIONS',
  };
}

export function calculatePackageVolume(shape = 'RECTANGULAR', dimensions = {}) {
  return calculatePackageVolumeDetails(shape, dimensions).volumeCm3 ?? 0;
}

/**
 * Advisory screening for excessive headspace / potential Rule 23 deceptive-package risk.
 * Never claims statutory proof without physical internal-volume & net-content verification.
 */
export function analyzeSlackFill({
  packageShape = 'RECTANGULAR',
  dimensions = {},
  netQuantityDecl = null,
  genericName = '',
  productName = '',
}) {
  const { volumeCm3: packageVolumeCm3, geometrySource } = calculatePackageVolumeDetails(packageShape, dimensions);
  const statutoryCitation = 'Rule 23 of LM(PC) Rules 2011 (Deceptive Packages) · Sec. 2(9) & 2(47) CPA 2019';

  if (!packageVolumeCm3 || !netQuantityDecl?.normalizedValue?.magnitude) {
    return {
      packageVolumeCm3: packageVolumeCm3 || 0,
      commodityVolumeCm3: 0,
      slackFillPercentage: 0,
      maxAllowableHeadspace: null,
      screeningVerdict: 'SCREENING_UNAVAILABLE',
      slackFillVerdict: 'SCREENING_UNAVAILABLE',
      shrinkflationRisk: 'UNVERIFIED',
      isDeceptive: false,
      isScreeningEstimateOnly: true,
      requiresPhysicalInspection: true,
      geometrySource,
      assumedDensityGPerCm3: null,
      densityAssumptionNote: 'Requires both outer package dimensions and extracted net quantity.',
      possibleFunctionalReasons: [],
      statutoryCitation,
      explanation:
        'Volumetric headspace screening requires complete physical dimensions (height, width, depth/circumference) and extracted net quantity. Image inspection alone cannot assess Rule 23 deceptive packaging.',
    };
  }

  const nv = netQuantityDecl.normalizedValue;
  const netMagnitude = parseFloat(nv.magnitude);
  const netUnit = String(nv.unit || 'g').toLowerCase();

  let normalizedGrams = netMagnitude;
  if (netUnit === 'kg' || netUnit === 'l') normalizedGrams = netMagnitude * 1000;

  const densityInfo = inferCommodityDensityInfo(genericName, productName, netUnit);
  const commodityVolumeCm3 = parseFloat((normalizedGrams / densityInfo.density).toFixed(2));

  let rawHeadspace = ((packageVolumeCm3 - commodityVolumeCm3) / packageVolumeCm3) * 100;
  if (rawHeadspace < 0) rawHeadspace = 5.0;
  const slackFillPercentage = parseFloat(Math.min(95, Math.max(0, rawHeadspace)).toFixed(1));

  // Heuristic screening reference band (not a statutory tolerance in LM(PC) Rules)
  const screeningReferenceBand = genericName.toLowerCase().includes('chip')
    ? 45.0
    : (netUnit === 'ml' || netUnit === 'l' ? 15.0 : 35.0);

  let screeningVerdict = 'WITHIN_SCREENING_ESTIMATE';
  let shrinkflationRisk = 'LOW';
  let explanation = '';

  if (slackFillPercentage > screeningReferenceBand + 15) {
    screeningVerdict = 'ELEVATED_SCREENING_RISK';
    shrinkflationRisk = 'HIGH';
    explanation =
      `Advisory screening estimate indicates ~${slackFillPercentage}% outer-envelope headspace ` +
      `against assumed density (${densityInfo.density} g/cm³). Because photos cannot confirm internal cavity ` +
      `volume or functional necessity (cushioning, settling, machine clearance), physical inspection is recommended to assess potential Rule 23 deceptive-package risk.`;
  } else if (slackFillPercentage > screeningReferenceBand) {
    screeningVerdict = 'MODERATE_SCREENING_RISK';
    shrinkflationRisk = 'ELEVATED';
    explanation =
      `Estimated outer-envelope headspace (~${slackFillPercentage}%) is moderately above the heuristic reference ` +
      `(~${screeningReferenceBand}%) for ${netMagnitude} ${netUnit}. Verify functionally necessary headspace physically before flagging Rule 23.`;
  } else {
    screeningVerdict = 'WITHIN_SCREENING_ESTIMATE';
    shrinkflationRisk = 'LOW';
    explanation =
      `Estimated volumetric fill (~${slackFillPercentage}% headspace using heuristic density ${densityInfo.density} g/cm³) ` +
      `falls within screening expectations. Note: actual internal cavity and net content require physical check.`;
  }

  return {
    packageVolumeCm3,
    commodityVolumeCm3,
    slackFillPercentage,
    maxAllowableHeadspace: screeningReferenceBand,
    screeningVerdict,
    slackFillVerdict: screeningVerdict,
    shrinkflationRisk,
    isDeceptive: false, // Never auto-declare statutory deception from an image estimate
    isScreeningEstimateOnly: true,
    requiresPhysicalInspection: true,
    geometrySource,
    assumedDensityGPerCm3: densityInfo.density,
    densityAssumptionNote: densityInfo.note,
    possibleFunctionalReasons: densityInfo.reasons,
    statutoryCitation,
    explanation,
  };
}
