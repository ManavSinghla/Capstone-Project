/**
 * penalty-calculator.js — Statutory Notice & Penalty Assessment (2026 Legal Position)
 *
 * Governed by the Legal Metrology Act, 2009 as amended by the
 * Jan Vishwas (Amendment of Provisions) Act (effective 1 May 2026):
 *   1. Section 36(1) — Packaging & declaration contraventions:
 *      - First Offence: Improvement Notice / Warning granting a rectification period
 *      - Second Offence: Monetary penalty up to ₹5,00,000
 *      - Subsequent Offences: Escalated penalty (₹25,00,000 – ₹50,00,000, subject to officer adjudication)
 *   2. Section 36(2) — Short weight / incorrect net quantity declaration:
 *      - Attracts direct monetary penalty from the first offence (not covered by warning-only relief)
 *   3. Section 48 — Substituted Compounding Provisions:
 *      - Prescribed compounding fees must be determined/verified by an Authorized Legal Metrology
 *        Officer; this tool never fabricates a binding compounding figure.
 *
 * All generated notices are strictly marked DRAFT pending Authorized Officer review.
 */

export function calculatePenaltiesAndNotice({
  inspectionId = 'INSP-UNKNOWN',
  productName = 'Commodity',
  brandName = '',
  manufacturerDecl = null,
  evaluations = [],
  overallStatus = 'COMPLIANT',
  offenceHistory = 'FIRST',
  lawVersion = 'JAN_VISHWAS_2026',
  inspectorName = 'Authorized Enforcement Officer',
  officerDesignation = 'Inspector of Legal Metrology, Central/State Cell',
}) {
  const failedRules = evaluations.filter(
    (e) => (e.status || '').toUpperCase().includes('NON_COMPLIANT')
  );

  const isViolating = overallStatus === 'NON_COMPLIANT' || failedRules.length > 0;

  if (!isViolating) {
    return {
      isViolating: false,
      violationsCount: 0,
      lawVersion,
      offenceHistory,
      statutorySection: 'Section 36 of Legal Metrology Act, 2009 (Jan Vishwas 2026 Amended)',
      applicableProvisions: [],
      requiresOfficerApproval: false,
      isDraftNotice: false,
      penaltyLiability: {
        firstOffenseAction: 'No Action Required',
        firstOffenseMin: 0,
        firstOffenseMax: 0,
        secondOffenseMax: 0,
        subsequentOffenseRange: null,
        compoundingStatus: 'NOT_APPLICABLE',
        recommendedCompoundingFee: null,
      },
      noticeEligible: false,
      showCauseNoticeText: null,
    };
  }

  const violationCount = Math.max(1, failedRules.length);
  const hasNetQtyViolation = failedRules.some((r) => r.ruleCode === 'RULE_6_1_C_NET_QUANTITY');
  const hasLabelViolation = failedRules.some((r) => r.ruleCode !== 'RULE_6_1_C_NET_QUANTITY');

  const applicableProvisions = [];
  if (hasLabelViolation) applicableProvisions.push('Section 36(1) (Packaging & Declaration Lapses)');
  if (hasNetQtyViolation) applicableProvisions.push('Section 36(2) (Net Quantity / Measure Contravention)');

  const statutorySection = applicableProvisions.length > 0
    ? `${applicableProvisions.join(' & ')} — Legal Metrology Act, 2009 (as amended eff. 1 May 2026)`
    : 'Section 36(1) of Legal Metrology Act, 2009 (as amended eff. 1 May 2026)';

  const mfgName = manufacturerDecl?.normalizedValue?.name || 'The Managing Director / Authorized Signatory';
  const mfgAddress = manufacturerDecl?.normalizedValue?.address || 'Address of Record';

  const now = new Date();
  const noticeDate = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });
  const replyDueDate = new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  const violationBullets = failedRules
    .map(
      (r, idx) =>
        `   ${idx + 1}. ${r.ruleCode}: ${r.title}\n      Statutory Reference: ${r.legalCitation}\n      Finding: ${r.explanation}`
    )
    .join('\n\n');

  const normalizedHistory = String(offenceHistory || 'FIRST').toUpperCase();
  const isFirstOffenceOnly36_1 = normalizedHistory === 'FIRST' && !hasNetQtyViolation;

  const firstOffenseAction = hasNetQtyViolation
    ? 'Direct Monetary Penalty under Sec. 36(2) (Officer Verification Required)'
    : 'Improvement Notice / Warning with Rectification Window (Sec. 36(1))';

  const noticeTypeHeading = isFirstOffenceOnly36_1
    ? 'DRAFT IMPROVEMENT NOTICE / WARNING UNDER SECTION 36(1)'
    : 'DRAFT STATUTORY NOTICE UNDER SECTION 36(1) / 36(2)';

  const actionClause = isFirstOffenceOnly36_1
    ? `Under the Jan Vishwas (Amendment of Provisions) Act amendments effective 1 May 2026, a verified first-time contravention under Section 36(1) is eligible for an IMPROVEMENT NOTICE granting a reasonable period (15 days, on or before ${replyDueDate}) to rectify the packaging declarations and submit proof of compliance before monetary penalties apply.\n\nEscalation Warning (Repeat / Subsequent Offences under Section 36(1)):\n   - Second Offence: Monetary penalty up to ₹5,00,000.\n   - Subsequent Offences: Fine between ₹25,00,000 and ₹50,00,000 (subject to statutory adjudication).`
    : `Applicable Statutory Framework (Effective 1 May 2026):\n   - Section 36(1): First Offence -> Improvement Notice; Second Offence -> Penalty up to ₹5,00,000; Subsequent Offences -> ₹25,00,000 to ₹50,00,000.\n   - Section 36(2) (Net Quantity / Short-Weight): Attracts direct monetary penalty from the first offence.\n\nYou are called upon to respond in writing within FIFTEEN (15) DAYS (on or before ${replyDueDate}).`;

  const showCauseNoticeText =
`[DRAFT — FOR INSPECTOR REVIEW ONLY · REQUIRES AUTHORIZED OFFICER APPROVAL BEFORE ISSUANCE]

OFFICE OF THE INSPECTOR OF LEGAL METROLOGY
DEPARTMENT OF CONSUMER AFFAIRS, GOVERNMENT OF INDIA
${noticeTypeHeading}

Draft Ref. No.: DCA/LM/DRAFT/${inspectionId}
Date: ${noticeDate}
Applicable Law Version: Legal Metrology Act, 2009 (Jan Vishwas Amendment, eff. 1 May 2026)
Offence History Tier (Declared): ${normalizedHistory}

TO:
${mfgName}
${mfgAddress}

SUBJECT: ${noticeTypeHeading} FOR CONTRAVENTION OF THE LEGAL METROLOGY (PACKAGED COMMODITIES) RULES, 2011.

Whereas an inspection screen of the pre-packaged commodity "${productName}"${brandName ? ` (Brand: ${brandName})` : ''} was carried out under Inspection Reference ID: ${inspectionId};

And whereas, the following prima facie non-compliances were flagged for officer review:

${violationBullets}

${actionClause}

COMPOUNDING PROVISION (SECTION 48 — AMENDED):
Section 48 has been substituted under the 2026 amendments. Any applicable compounding fee or settlement terms MUST be verified and fixed strictly by an Authorized Officer according to the prescribed schedule and verified offence history; automated estimates are disabled.

NOTE: This is an automated DRAFT generated for decision-support. It does NOT constitute an enforceable statutory notice until verified and signed by an Authorized Legal Metrology Officer.

__________________________________
${inspectorName} (Reviewing Authority)
${officerDesignation}
Legal Metrology Enforcement Division`;

  return {
    isViolating: true,
    violationsCount: violationCount,
    lawVersion,
    offenceHistory: normalizedHistory,
    statutorySection,
    applicableProvisions,
    requiresOfficerApproval: true,
    isDraftNotice: true,
    noticeType: isFirstOffenceOnly36_1 ? 'IMPROVEMENT_NOTICE_DRAFT' : 'PENALTY_NOTICE_DRAFT',
    penaltyLiability: {
      firstOffenseAction,
      firstOffenseMin: 0,
      firstOffenseMax: hasNetQtyViolation ? 100000 : 0,
      secondOffenseMax: 500000,
      subsequentOffenseRange: '₹25,00,000 – ₹50,00,000',
      compoundingStatus: 'OFFICER_DETERMINATION_REQUIRED',
      recommendedCompoundingFee: null,
    },
    noticeEligible: true,
    replyDueDate,
    showCauseNoticeText,
  };
}
