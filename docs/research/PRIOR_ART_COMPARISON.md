# Prior Art Comparison

**Methodology & Verification Notice:**  
All patent comparisons below are grounded strictly in verified bibliographic data and publicly indexed abstract/summary disclosures recorded during project lookups (`PATENT_NOTES.md`, retrieved 2026-12-04, supplemented by public search verification). Where full verbatim legal claim text was not directly exposed in public search summaries, this document **explicitly avoids citing specific claim numbers or guessing unverified dependent claim limitations**; direct full-text inspection on WIPO PATENTSCOPE, USPTO Patent Public Search, EPO Espacenet, or Google Patents is required before any formal legal freedom-to-operate or patentability opinion.  
**Neutrality Statement:** This comparison documents technical similarities and architectural differences relative to publicly indexed disclosures; it makes **no** claims of legal patentability, global uniqueness, or unprecedentedness.

---

## 1. Indexed Prior-Art References Summary

| Reference | Retrieved Title | Applicant / Assignee | Verified Dates / Status | Public Lookup Portal |
|---|---|---|---|---|
| **WO2025022453A1** | *Checking compliance of a packaged product* | Browndome Consulting Private Limited | Priority: 2023-07-25; Pub: 2025-01-30 (PCT A1) | [WIPO PATENTSCOPE](https://patentscope.wipo.int/search/en/detail.jsf?docId=WO2025022453) / [Google Patents](https://patents.google.com/patent/WO2025022453A1/en) |
| **WO2025145023A1** | *Product authentication using packaging* | Systech International / Sys-Tech Solutions | PCT A1 (2025 pub.; exact filing/pub dates unindexed in summary—verify on WIPO) | [WIPO PATENTSCOPE](https://patentscope.wipo.int/search/en/detail.jsf?docId=WO2025145023) / [Google Patents](https://patents.google.com/patent/WO2025145023A1/en) |
| **US10083369B2** | *Active view planning by deep learning* | Ricoh Company, Ltd. (Inventors: Ivana Tosic, Logan Courtney, Noah Bedard) | Priority/Filing: 2016-07-01; Pub/Grant: 2018-09-25 (Granted US B2) | [USPTO / Google Patents](https://patents.google.com/patent/US10083369B2/en) |
| **US11151679B2** | *Systems and methods for monitoring packaging quality issues* | Walmart Apollo, LLC (Inventor: Andrew B. Millhouse) | Filing: 2017-11-22; Grant: 2021-10-19 (Granted US B2) | [USPTO / Google Patents](https://patents.google.com/patent/US11151679B2/en) |
| **US9043349B1** | *Image-based character recognition* | A9.com, Inc. (Inventors: Xiaofan Lin, Arnab Sanat Kumar Dhua, Douglas Ryan Gray, Yu Lou) | Granted US B1 (exact filing/grant dates unindexed in summary—verify on USPTO) | [USPTO / Google Patents](https://patents.google.com/patent/US9043349B1/en) |
| **US10068155B2** | *Verification of optical character recognition results* | ABBYY Development LLC | Granted US B2 (exact filing/grant dates unindexed in summary—verify on USPTO) | [USPTO / Google Patents](https://patents.google.com/patent/US10068155B2/en) |
| **US12063442B2** | *Optimized path planning for defect inspection based on effective region coverage* | Hong Kong Applied Science and Technology Research Institute (ASTRI) (Inventors: Tai Wai David Chik, Chi Shing Wong) | Granted US B2 (exact filing/grant dates unindexed in summary—verify on USPTO) | [USPTO / Google Patents](https://patents.google.com/patent/US12063442B2/en) |
| **EP4483135A1** | *System, apparatus and method for providing 3D surface measurements with precision indication capabilities and use thereof* | Creaform Inc. (Inventors: Marc Viala, Eric St Pierre, et al.) | Pub: 2025-01-01 (EP A1) | [EPO Espacenet / Google Patents](https://patents.google.com/patent/EP4483135A1/en) |

*Note: Full verbatim legal claim text for all 8 documents was not directly indexed in the automated search summaries; detailed claim-by-claim chart mapping requires downloading the published specification/claims PDF from WIPO/USPTO/EPO.*

---

## 2. Technical Comparison Against Publicly Indexed Disclosures

### 2.1 Packaged-Product Regulatory Compliance (`WO2025022453A1`)
- **Publicly Indexed Scope:** Label parsing, attribute mapping, regulatory rule cross-referencing, and compliance reporting for packaged consumer products.
- **Technical Differences in Our System:**
  - Rather than treating missing OCR output as direct regulatory non-compliance, our system computes a **$4 \times 4$ declaration-specific detectability matrix** parameterized by statutory minimum character height (Rule 7 Table-I) and passes it through a **7-state Negative Evidence Verification Engine** (`negative-evidence.js`) with explicit `belowThresholdRisk` ($0.80\text{ mm}$ resolution floor + `fine_text_edge_density`) to distinguish `NOT_CAPTURED` and `UNREADABLE` from `MISSING_CONFIRMED`.
  - Adds local geometric calibration (`local_calibrator.py`) and seeded Monte Carlo 95% interval decision logic (`rule-7-font-size.js`), correlation-aware duplicate clustering ($N_{\text{eff}} \le 1.35$), and benefit-to-effort adaptive recapture guidance.
- **Verification Caveat:** Full PCT claim text of `WO2025022453A1` is not indexed here and requires WIPO PATENTSCOPE inspection to verify whether any dependent disclosures address multi-view quality gating.

### 2.2 Packaging Authentication & Track-and-Trace (`WO2025145023A1`)
- **Publicly Indexed Scope:** Supply-chain security, anti-counterfeit product authentication, serialized identifier/marker reading, and machine-vision OCR/OCV track-and-trace verification.
- **Technical Differences in Our System:**
  - Targets **statutory Legal Metrology declaration compliance** (MRP, Net Quantity, USP, Manufacturer/PIN, Dates, Customer Care, Origin, Rule 7 font height) across arbitrary multi-panel consumer photography rather than serialized authentication codes or track-and-trace cryptographic signatures.
  - Solves open-world absence verification (`NOT_CAPTURED` vs. `UNREADABLE` vs. `MISSING_CONFIRMED`) and physical character-height interval estimation across planar and cylindrical packaging without requiring pre-registered brand serialization databases.
- **Verification Caveat:** Full PCT claim text of `WO2025145023A1` was not retrieved via search index and requires direct WIPO lookup.

### 2.3 Deep-Learning Active View Planning (`US10083369B2`)
- **Publicly Indexed Scope:** Uses neural networks operating on visual observations to predict viewpoint utility or next camera trajectories and output robotic/imaging control commands.
- **Technical Differences in Our System:**
  - Uses an **explicit, interpretable regulatory utility formulation** (`adaptive-optimizer.js`) driven by statutory panel applicability, declaration-specific $4 \times 4$ detectability gaps ($\Delta D$), Monte Carlo font-height uncertainty reduction ($\Delta \sigma_{\text{meas}}$), decision-error reduction ($\Delta P_{\text{err}}$), and unresolved mandatory fields ($R_{\text{unres}}$)—requiring no end-to-end neural viewpoint policy training.
  - Emits metric pose hints (`tilt_deg`, `distance_delta_cm`) strictly gated on verified `localCalibration.isValid` and falls back to qualitative guidance when uncalibrated, terminating via a deterministic 5-state regulatory evidence machine (`SessionLifecycleStatus`) rather than robotic trajectory completion.

### 2.4 Delivery-Vehicle Packaging Quality Monitoring (`US11151679B2`)
- **Publicly Indexed Scope:** Sensor/camera monitoring of physical packaging defects and structural anomalies (crushing, damage) on packages loaded onto delivery vehicles to trigger alerts or rerouting.
- **Technical Differences in Our System:**
  - Inspects **printed statutory declarations, local optical readability, and physical glyph heights** for consumer-protection metrology rather than structural box damage during logistics loading.
  - Introduces cylindrical arc rectification ($|\phi| \le 58^\circ$), illumination-normalized prominence separation, and negative-evidence-gated compliance rules.

### 2.5 Image-Based Character Recognition & Catalog Matching (`US9043349B1`)
- **Publicly Indexed Scope:** Mobile/camera OCR that isolates text blocks, analyzes spatial/geometric layout, and refines/matches recognized strings against structured catalogs/databases.
- **Technical Differences in Our System:**
  - Operates as an **open-set metrology compliance auditor** rather than catalog entity matching: it performs local Jacobian/cylindrical `px/mm` calibration, models why expected text may be *absent* from OCR output (`belowThresholdRisk`, glare/shadow/blur), and evaluates physical character height uncertainty intervals against statutory Table-I thresholds.

### 2.6 Human-in-the-Loop OCR Verification (`US10068155B2`)
- **Publicly Indexed Scope:** Embeds OCR character bitmaps into routine user text-interaction workflows to verify OCR correctness via human responses.
- **Technical Differences in Our System:**
  - Our HITL editor (`HITLDeclarationEditor.jsx` + `PATCH /inspections/:id/declarations/:fieldName`) is an explicit regulatory audit override with `overrideReason` provenance that atomically re-runs Negative Evidence Verification (Step 11), interval Rule 7 checks, and adaptive termination (Steps 12–14), rather than crowdsourced/task-embedded character bitmap verification.

### 2.7 Effective-Region Path Planning for Optical Defect Inspection (`US12063442B2`)
- **Publicly Indexed Scope:** Projects camera FOV patches onto a 3D surface and uses a neural network to predict an "effective region" (non-blurred, neither underexposed nor overexposed) from 3D geometric characterization to optimize inspection path planning.
- **Technical Differences in Our System:**
  - Rather than a generic surface-wide "effective region" classifier for physical defect inspection, our detectability model is **declaration-specific** ($D^{(d)}_{c,v}$ conditioned on Rule 7 target character height $h_{\text{eff}}(d)$ and local `px/mm` scale, so the same $4 \times 4$ region can be `GREEN` for $3.0\text{ mm}$ headlines yet `RED`/`belowThresholdRisk` for $1.0\text{ mm}$ statutory text).
  - Separately tracks `coverageScore` vs. `overallDetectability`, merges across ORB+RANSAC+dHash correlation groups ($D_{\text{merged}} = 1 - \prod_g (1 - D_{c,g})$), and feeds directly into 7-state negative evidence verification and adaptive capture optimization without 3D CAD mesh priors or robotic path execution.

### 2.8 3D Surface Measurements with Precision Indication (`EP4483135A1`)
- **Publicly Indexed Scope:** 3D photogrammetric surface measurement using optical tracking of visual targets on an object and reference surface to compute a spatial precision volume satisfying a predefined threshold and rendering GUI precision indicators.
- **Technical Differences in Our System:**
  - Performs **2D monocular / multi-view packaged-commodity inspection** using ArUco/contour homographies and cylindrical arc unwarping rather than 3D photogrammetric target-tracked point clouds.
  - Propagates calibration, quantization, segmentation, curvature, and blur errors through a deterministic seeded Monte Carlo ($N = 1000$) engine with inter-view $z$-consistency gating to produce 95% confidence intervals directly compared against Indian LM(PC) Rule 7 Table-I thresholds (`COMPLIANT` / `NON_COMPLIANT` / `NEEDS_REVIEW`).

---

## 3. Summary Differentiation Matrix

| System Feature | `WO2025022453A1` | `WO2025145023A1` | `US10083369B2` | `US11151679B2` | `US9043349B1` | `US10068155B2` | `US12063442B2` | `EP4483135A1` | **Our System** |
|---|---|---|---|---|---|---|---|---|---|
| LM(PC) Regulatory Rule Evaluation | Partial (generic) | No | No | No | No | No | No | No | **Yes (10 rules + provisional gate)** |
| Declaration-Specific $4\times 4$ Detectability | Unverified | No | No | No | No | No | Generic effective region | Precision volume | **Yes ($h_{\text{eff}}(d) \cdot \text{px/mm}$)** |
| 7-State Negative Evidence + `belowThresholdRisk` | Unverified | No | No | No | No | No | No | No | **Yes (`negative-evidence.js`)** |
| Regulation-Driven Benefit/Effort Capture | No | No | NN active view | No | No | No | NN defect path | No | **Yes (`adaptive-optimizer.js`)** |
| Monte Carlo Font Interval + Rule 7 Gate | No | No | No | No | No | No | No | 3D precision UI | **Yes ($N=1000$ seeded MC)** |
| Duplicate Correlation Clustering ($N_{\text{eff}} \le 1.35$) | No | No | No | No | No | No | No | No | **Yes (ORB+RANSAC+dHash)** |
| Lighting-Invariant Prominence Separation | No | No | No | No | No | No | Exposure mask | No | **Yes ($L_{\text{refl}}$ + 6 risk flags)** |
