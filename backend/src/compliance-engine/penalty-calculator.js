/**
 * penalty-calculator.js — Statutory Penalties & Legal Notice Generator
 *
 * Governed by the Legal Metrology Act, 2009:
 *   1. Section 36(1): Penalty for manufacture, packing, import, sale, etc. of non-standard packages
 *      - First Offence: Fine up to ₹25,000
 *      - Second Offence: Fine up to ₹50,000
 *      - Subsequent Offences: Fine not less than ₹50,000 but which may extend to ₹1,00,000 or
 *        imprisonment for a term up to one year or both.
 *   2. Section 36(2): Penalty for manufacture or sale of commodities in non-standard units (Rule 6(1)(c))
 *   3. Section 48: Compounding of Offenses
 *      - Authorizes compounded settlement before or after institution of prosecution.
 *      - Compounding fee is typically sum not exceeding the maximum fine (min ₹10,000).
 */

export function calculatePenaltiesAndNotice({
  inspectionId = 'INSP-UNKNOWN',
  productName = 'Commodity',
  brandName = '',
  manufacturerDecl = null,
  evaluations = [],
  overallStatus = 'COMPLIANT',
  inspectorName = 'Authorized Enforcement Officer',
  officerDesignation = 'Inspector of Legal Metrology, Central/State Cell',
}) {
  const failedRules = evaluations.filter(
    (e) => (e.status || '').toUpperCase().includes('NON_COMPLIANT')
  );

  const reviewRules = evaluations.filter(
    (e) => (e.status || '').toUpperCase().includes('NEEDS_REVIEW')
  );

  const isViolating = overallStatus === 'NON_COMPLIANT' || failedRules.length > 0;

  if (!isViolating) {
    return {
      isViolating: false,
      violationsCount: 0,
      statutorySection: 'Section 36 of Legal Metrology Act, 2009',
      penaltyLiability: {
        firstOffenseMin: 0,
        firstOffenseMax: 0,
        secondOffenseMax: 0,
        subsequentOffenseMax: 0,
        recommendedCompoundingFee: 0,
      },
      noticeEligible: false,
      showCauseNoticeText: null,
    };
  }

  // Base fine per violated rule count
  const violationCount = Math.max(1, failedRules.length);
  const firstOffenseMax = 25000;
  const secondOffenseMax = 50000;
  const subsequentOffenseMax = 100000;

  // Recommended compounding fee under Section 48: minimum 50% of maximum fine
  const recommendedCompoundingFee = Math.min(25000, 10000 + (violationCount - 1) * 5000);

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

  const showCauseNoticeText =
`OFFICE OF THE INSPECTOR OF LEGAL METROLOGY
DEPARTMENT OF CONSUMER AFFAIRS, GOVERNMENT OF INDIA
FORM LM-SC-01 (STATUTORY SHOW-CAUSE NOTICE UNDER SECTION 36)

Notice Ref. No.: DCA/LM/SCN/${inspectionId}
Date: ${noticeDate}

TO:
${mfgName}
${mfgAddress}

SUBJECT: SHOW-CAUSE NOTICE FOR CONTRAVENTION OF THE LEGAL METROLOGY (PACKAGED COMMODITIES) RULES, 2011 READ WITH SECTION 36(1) OF THE LEGAL METROLOGY ACT, 2009.

Whereas an inspection of the pre-packaged commodity "${productName}"${brandName ? ` (Brand: ${brandName})` : ''} was carried out under Inspection Reference ID: ${inspectionId};

And whereas, upon statutory examination of the physical declarations on the packaging panels, the following non-compliances and contraventions were recorded:

${violationBullets}

NOW THEREFORE, take notice that your establishment is prima facie liable for statutory penal action under Section 36(1) of the Legal Metrology Act, 2009, punishable with:
   - For First Offence: Fine which may extend to TWENTY-FIVE THOUSAND RUPEES (₹25,000).
   - For Second Offence: Fine which may extend to FIFTY THOUSAND RUPEES (₹50,000).
   - For Subsequent Offences: Fine which may extend to ONE LAKH RUPEES (₹1,00,000) or imprisonment up to ONE YEAR, or both.

You are hereby called upon to SHOW CAUSE in writing within FIFTEEN (15) DAYS of receipt of this notice (on or before ${replyDueDate}), as to why criminal prosecution should not be initiated against you before the Competent Magistrate Court having jurisdiction.

COMPOUNDING PROVISION (SECTION 48):
If you wish to compound the aforesaid offence administratively without court trial under Section 48 of the Act, you may make an application to the undersigned authority. The estimated compounding fee is determined at ₹${recommendedCompoundingFee.toLocaleString('en-IN')}.

Issued under my hand and official seal on this day: ${noticeDate}.

__________________________________
${inspectorName}
${officerDesignation}
Legal Metrology Enforcement Division
Government of India`;

  return {
    isViolating: true,
    violationsCount: violationCount,
    statutorySection: 'Section 36(1) of Legal Metrology Act, 2009',
    penaltyLiability: {
      firstOffenseMin: 5000,
      firstOffenseMax,
      secondOffenseMax,
      subsequentOffenseMax,
      recommendedCompoundingFee,
    },
    noticeEligible: true,
    replyDueDate,
    showCauseNoticeText,
  };
}
