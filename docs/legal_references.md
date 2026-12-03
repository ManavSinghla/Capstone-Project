# Legal References and Verification Status

## Primary Authority

**Legal Metrology Act, 2009 (No. 1 of 2010)** & **Legal Metrology (Packaged Commodities) Rules, 2011**
- Principal Rules Notified vide: `GSR 830(E)`, dated 3 September 2011
- Ministry: Ministry of Consumer Affairs, Food and Public Distribution
- Authoritative sources: India Code (`www.indiacode.nic.in`), e-Gazette India (`egazette.gov.in`), Department of Consumer Affairs (`consumeraffairs.gov.in`)

---

## Key Statutory Amendments Tracked

| Amendment / Act | Gazette / Statutory Reference | Effective Date | Key Provisions & System Mapping |
| :--- | :--- | :--- | :--- |
| LM(PC) Amendment Rules, 2021 | `GSR 779(E)`, 2021 | Verified | Unit Sale Price (USP) declaration; Consumer Care mandate |
| LM(PC) Amendment Rules, 2022 | `GSR 247(E)`, 2022 | Verified | USP base-unit clarifications & Rule 5 standard quantity revisions |
| LM(PC) (First Amendment) Rules, 2026 | `GSR 128(E)`, 13 Feb 2026 | — | Inserted `Rule 6(10A)` requiring searchable/sortable country-of-origin filters on e-commerce entities for imported listings |
| LM(PC) (Second Amendment) Rules, 2026 | `GSR 312(E)`, 27 Apr 2026 | 1 Jul 2027 (Rule 6(10A)) | Modified commencement timeline for `Rule 6(10A)` e-commerce filter compliance |
| **Jan Vishwas (Amendment of Provisions) Act** (LM Act Amendments) | Amended Sec. 36 & Sec. 48 | **1 May 2026** | **Sec. 36(1)** first-time packaging/declaration contraventions trigger an **Improvement Notice / Warning**; second offence up to ₹5 lakh; subsequent escalated penalties. **Sec. 36(2)** (short weight/net quantity) retains direct first-offence penalty. **Sec. 48** compounding provisions substituted (requires Authorised Officer determination). |
| LM(PC) (Fourth Amendment) Rules, 2026 | `GSR 826(E)`, 21 Sep 2026 | 21 Sep 2026 | Mandatory vegetarian (green dot) / non-vegetarian (red/brown dot) origin marking on PDP for soaps, shampoos, toothpastes, and cosmetics/toiletries |

---

## Rule-by-Rule Verification & Evidence Status

| Rule Code | Legal Basis | Status | Key Constraints Implemented |
| :--- | :--- | :--- | :--- |
| `RULE_6_1_A_MANUFACTURER` | Rule 6(1)(a) LM(PC) Rules 2011 | VERIFIED (Panel-Aware) | Returns `NEEDS_REVIEW` (`NOT_DETECTED_ON_UPLOADED_PANEL`) on single-panel uploads unless `allPanelsCovered: true`; respects Explanation III food/FSSAI boundary |
| `RULE_6_1_AA_ORIGIN` | Rule 6(1)(aa) LM(PC) Rules 2011 | VERIFIED | Country of origin for imported commodities |
| `RULE_6_1_B_GENERIC_NAME` | Rule 6(1)(b) LM(PC) Rules 2011 | VERIFIED | Generic/common name of the commodity |
| `RULE_6_1_C_NET_QUANTITY` | Rule 6(1)(c) LM(PC) Rules 2011 | VERIFIED | Standard SI metric units (`g`, `kg`, `ml`, `l`, `cm`, `m`, `number`) |
| `RULE_6_1_D_MFG_DATE` | Rule 6(1)(d) LM(PC) Rules 2011 | VERIFIED | Month and year of manufacture/packing |
| `RULE_6_1_DA_EXPIRY` | Rule 6(1)(da) LM(PC) Rules 2011 | VERIFIED | Best before / use-by date (applicable categories) |
| `RULE_6_1_E_MRP` | Rule 6(1)(e) LM(PC) Rules 2011 | VERIFIED | MRP inclusive of all taxes |
| `RULE_6_2_CUSTOMER_CARE` | Rule 6(2) LM(PC) Rules 2011 | VERIFIED | Consumer care phone / toll-free / email / contact address |
| `RULE_6_11_USP` | Rule 6(11) as amended 2021/2022 | **PROVISIONAL** | Hard-guarded: always emits `NEEDS_REVIEW` until exemption boundaries verified |
| `RULE_7_FONT_SIZE` | Rule 7 + Table-I LM(PC) Rules 2011 | VERIFIED | 5-tier minimum font height vs PDP area (`cm²`); never fabricates `mm` without ArUco/contour calibration |
| Volumetric Screening | Rule 23 (Deceptive Packages) · CPA Sec. 2(9), 2(47) | **ADVISORY ONLY** | Outer-envelope screening estimate only; never auto-declares Rule 23 deception without physical cavity inspection |

---

## System Scope & Legal Limitations

1. **Decision-Support Only**: Automated outputs, including draft Improvement Notices (`penalty-calculator.js`) and visual legibility scores, do **not** constitute binding legal determinations and require Authorised Legal Metrology Officer review.
2. **Physical Limitations**: A single photograph cannot establish actual net weight (`Sec. 36(2)`), internal package cavity/functional headspace (`Rule 23`), or declarations printed on unphotographed back/side panels.
3. **Electronic Evidence**: SHA-256 / Merkle digests support tamper-evident integrity verification, while full statutory admissibility under **Section 63(4) of Bharatiya Sakshya Adhiniyam, 2023** requires system verification and formal officer certification.
