# Mathematical Formulation

Every equation in this document corresponds directly to the implemented runtime code across `backend/src/compliance-engine/` and `ocr-service/app/`.

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 1. Declaration-Specific Detectability (`detectability-map.js`)

### 1.1 Statutory and Declaration-Specific Character Height Targets
For Principal Display Panel (PDP) area $A_{\text{PDP}}$ ($\text{cm}^2$), Rule 7 Table-I (`rule-7-font-size.js`) defines the piecewise-constant statutory minimum character height:
$$h_{\text{stat}}(A_{\text{PDP}}) = \begin{cases} 1.0\text{ mm}, & A_{\text{PDP}} \le 50 \\ 1.5\text{ mm}, & 50 < A_{\text{PDP}} \le 100 \\ 2.5\text{ mm}, & 100 < A_{\text{PDP}} \le 500 \\ 4.0\text{ mm}, & 500 < A_{\text{PDP}} \le 2500 \\ 6.0\text{ mm}, & A_{\text{PDP}} > 2500 \end{cases}$$
When $A_{\text{PDP}}$ is unavailable (`null` or $\le 0$), the system assigns conservative reference $h_{\text{stat}} = 2.5\text{ mm}$. Unlike a uniform multiplier, `detectability-map.js` applies declaration-specific typographic profiles $\mathcal{P}(d) = (\alpha_d,\, h_{\min,d},\, \beta_d,\, \gamma_d,\, \eta_d,\, \zeta_d)$ fitted across all 9 statutory declarations (`DECLARATION_OPTICAL_PROFILES` in `calibrated-detectability-weights.json`):
$$h_{\text{eff}}(d) = \max\!\left(h_{\min,d},\; \alpha_d \cdot h_{\text{stat}}\right)\text{ mm}$$
where $\alpha_d \in [0.55, 0.75]$ and $h_{\min,d} \in [0.75, 1.00]\text{ mm}$ (for example: `generic_name` $(0.75, 1.0)$, `mrp` $(0.72, 1.0)$, `net_quantity` $(0.70, 1.0)$, `mfg_date`/`expiry_date` $(0.58, 0.80)$, `manufacturer`/`customer_care` $(0.55, 0.75)$).

### 1.2 Cell-Level Optical & Geometric Factors
Each panel $p$ is partitioned into a $4 \times 4$ grid of cells $c = (r, k)$ covering normalized surface coordinates $u \in [k/4, (k+1)/4],\; v \in [r/4, (r+1)/4]$. Let $\text{cov}_{c,v} \in [0, 1]$ be cell coverage in view $v$, and let $s_{c,v}$ be the calibrated local scale ($\text{px/mm}$). With minimum reliable OCR glyph height $p_{\min} = 12.0\text{ px}$ and declaration-specific sensitivity exponents $(\beta_d, \gamma_d, \eta_d, \zeta_d)$:

1. **Resolution Factor $f_{\text{res}}$:**
   $$f_{\text{res}}(d, c, v) = \begin{cases} \text{clip}\!\left(\dfrac{h_{\text{eff}}(d)\cdot s_{c,v}}{12.0},\; 0,\; 1\right), & \text{if cell } c \text{ has valid } s_{c,v} > 0 \\ \text{clip}\!\left(\dfrac{p_{\text{obs}}(c,v)}{12.0},\; 0.55,\; 1.0\right), & \text{if uncalibrated and high-conf block } (\ge 0.80)\text{ decoded} \\ 0.55, & \text{otherwise (uncalibrated scale)} \end{cases}$$
2. **Blur Factor $f_{\text{blur}}$** (Laplacian variance $\text{blur}_{c,v}$, exponent $\beta_d \in [0.95, 1.30]$):
   $$f_{\text{blur}}(d, c, v) = \left[\text{clip}\!\left(\frac{\text{blur}_{c,v}}{110.0},\; 0.15,\; 1.0\right)\right]^{\beta_d}$$
3. **Glare & Shadow Factors $f_{\text{glare}}, f_{\text{shadow}}$** (cell masks $\gamma_{c,v}, \psi_{c,v} \in [0, 1]$, glare exponent $\gamma_d \in [1.0, 1.20]$):
   $$f_{\text{glare}}(d, c, v) = \left[\text{clip}\!\left(1 - 1.6\,\gamma_{c,v},\; 0.05,\; 1.0\right)\right]^{\gamma_d}, \qquad f_{\text{shadow}}(c, v) = \text{clip}\!\left(1 - 1.3\,\psi_{c,v},\; 0.10,\; 1.0\right)$$
4. **Local Contrast Factor $f_{\text{contrast}}$** (exponent $\eta_d \in [1.0, 1.25]$):
   $$C_{\text{loc}}(c, v) = \text{clip}\!\left(0.5\,\frac{p_{95} - p_5}{\max(1, p_{95} + p_5)} + 0.5\,\frac{\sigma(I_{c,v})}{128.0},\; 0,\; 1\right), \qquad f_{\text{contrast}}(d, c, v) = \left[\text{clip}\!\left(\frac{C_{\text{loc}}(c, v)}{0.25},\; 0.15,\; 1.0\right)\right]^{\eta_d}$$
5. **Geometric Foreshortening & Curvature Factor $f_{\text{geom}}$** (perspective tilt $\theta_{c,v}$, curvature penalty $\kappa_{c,v}$, exponent $\zeta_d \in [0.95, 1.20]$):
   $$f_{\text{geom}}(d, c, v) = \left[\text{clip}\!\left(\max\!\left(0.20,\; \cos\!\left(\min(75^\circ, |\theta_{c,v}|)\right)\right) \cdot (1 - 0.45\,\kappa_{c,v}),\; 0.10,\; 1.0\right)\right]^{\zeta_d}$$

### 1.3 Empirically Calibrated Detectability & Correlation-Aware Multi-View Merge
Let $D_{\text{raw}} = \text{cov}_{c,v} \cdot f_{\text{res}} f_{\text{blur}} f_{\text{glare}} f_{\text{shadow}} f_{\text{contrast}} f_{\text{geom}}$, bottleneck factor $f_{\min} = \min(f_{\text{res}}, f_{\text{blur}}, f_{\text{glare}}, f_{\text{shadow}}, f_{\text{contrast}}, f_{\text{geom}})$, and geometric mean $f_{\text{geo}} = (\max(10^{-4}, \prod f_k))^{1/6}$. Rather than using $D_{\text{raw}}$ directly as a probability, `detectability-map.js` evaluates an empirically fitted monotonic L2 logistic + Platt-calibrated predictor (`ml/calibrate_detectability.py`, trained/validated on 270 entity-disjoint PP-OCRv4 patches):
$$D^{(d)}_{c,v} = \begin{cases} \min\!\left(0.55,\; \text{cov}_{c,v} \cdot \sigma(\mathbf{w}^\top \boldsymbol{\phi}(d,c,v) + b)\right), & \text{if uncalibrated and no decoded high-conf block} \\ \text{clip}\!\left(\text{cov}_{c,v} \cdot \sigma(\mathbf{w}^\top \boldsymbol{\phi}(d,c,v) + b),\; 0,\; 1\right), & \text{otherwise} \end{cases}$$
where $\boldsymbol{\phi} = [D_{\text{raw}}/\text{cov},\, f_{\min},\, f_{\text{geo}},\, f_{\text{res}},\, f_{\text{blur}},\, f_{\text{glare}},\, f_{\text{shadow}},\, f_{\text{contrast}},\, f_{\text{geom}}]^\top$ (and `ablationFlags.useCalibratedDetectability === false` reverts to $D_{\text{raw}}$ for ablation). Given correlation groups $G$:
$$D^{(d)}_{c,g} = \max_{v \in g} D^{(d)}_{c,v}, \qquad D^{(d)}_{c,\text{merged}} = 1 - \prod_{g \in G} \left(1 - D^{(d)}_{c,g}\right), \qquad \text{cov}_{c,\text{merged}} = \max_{v} \text{cov}_{c,v}$$
Panel-level coverage and detectability are the unweighted means over the $16$ cells, and the 4-color heatmap bucket is:
$$\text{Bucket}(c) = \begin{cases} \text{GREY}, & \text{cov}_{c,\text{merged}} \le 0 \\ \text{GREEN}, & \text{cov}_{c,\text{merged}} > 0 \land D^{(d)}_{c,\text{merged}} \ge 0.72 \\ \text{YELLOW}, & \text{cov}_{c,\text{merged}} > 0 \land 0.40 \le D^{(d)}_{c,\text{merged}} < 0.72 \\ \text{RED}, & \text{cov}_{c,\text{merged}} > 0 \land D^{(d)}_{c,\text{merged}} < 0.40 \end{cases}$$

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 2. Negative Evidence Verification (`negative-evidence.js`)

For applicable panel set $P_{\text{app}}(d)$:
- **Coverage Completeness:**
  $$C_{\text{app}}(d) = \frac{1}{|P_{\text{app}}(d)|}\sum_{p \in P_{\text{app}}(d)} \frac{|\{c \in p : \text{cov}_{c,\text{merged}} > 0\}|}{16}$$
  For `CYLINDRICAL` back-panel declarations, `azimuthCoverage` is never bypassed when `null`: if pre-registered `azimuth_coverage` is absent, both `evidence-completeness.js` and `negative-evidence.js` compute geometric angular ring union from per-view cylindrical calibration spans ($\le 116^\circ$ calibrated, $55^\circ$ uncalibrated). When independent views $V_{\text{ind}} < 3$ or measured $A_{\text{az}} < 0.85$, $C_{\text{app}}(d)$ is capped by $0.84 \cdot \min(\min(1, V_{\text{ind}}/3),\; \min(1, A_{\text{az}}))$. For `OTHER` shape without `BACK` or explicit `allPanelsCovered` and $V_{\text{ind}} < 2$, it is bounded by $0.84 \cdot (V_{\text{ind}} / 2)$.
- **Weak-Region-Sensitive Validated Detectability:** Let $\mu_{Q_{25}}(S)$ be the bottom-quartile mean, $d_{\min}(S) = \min(S)$, $\bar{\mu}(S)$ the arithmetic mean, and $f_{\text{low}}(S) = \frac{1}{|S|}|\{x \in S : x < 0.60\}|$. Defining per-set weak-region detectability:
  $$\mathcal{W}(S) = \min\!\left(\mu_{Q_{25}}(S),\; 0.55\,d_{\min}(S) + 0.45\,\bar{\mu}(S)\right) \cdot \left(1 - 0.35\,f_{\text{low}}(S)\right)$$
  the validated detectability across all cells $S_{\text{all}}$ and per-panel sets $S_p$ is:
  $$D_{\text{val}}(d) = \min\!\left(\mathcal{W}(S_{\text{all}}),\; \min_{p \in P_{\text{app}}(d)} \mathcal{W}(S_p)\right)$$
  so localized glared or blurred regions cannot be masked out by sharp regions elsewhere on the panel.
- **Sub-Minimum Print Risk (`belowThresholdRisk`):** For sub-minimum floor $h_{\text{submin}} = 0.80\text{ mm}$ and minimum resolvable height $h_{\text{res}}(c) = 12.0 / s_c$ ($\infty$ if uncalibrated):
  $$\text{belowThresholdRisk}(d) = \mathbb{I}\!\left[\min_{c : \text{cov}_c > 0} h_{\text{res}}(c) > 0.80\right] \lor \mathbb{I}\!\left[\exists\, c : \text{edge\_density}_c \ge 0.035 \land \text{matchedBlocks}_c = 0\right]$$
- **Negative Evidence Classification** (when no positive declaration observation or conflict exists):
  $$\text{State}(d) = \begin{cases} \text{NOT\_CAPTURED}, & C_{\text{app}}(d) < 0.85 \\ \text{UNREADABLE}, & C_{\text{app}}(d) \ge 0.85 \land \left(D_{\text{val}}(d) < 0.70 \lor \text{belowThresholdRisk}(d)\right) \\ \text{MISSING\_CONFIRMED}, & C_{\text{app}}(d) \ge 0.85 \land D_{\text{val}}(d) \ge 0.70 \land \neg\text{belowThresholdRisk}(d) \end{cases}$$

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 3. Local Geometric Calibration & Surface Rectification (`local_calibrator.py`)

### 3.1 Planar Homography Jacobian Scale & Tilt (`ARUCO_MARKER`, `PLANAR_HOMOGRAPHY`)
Given forward homography $H_{\text{fwd}}: (x_{\text{px}}, y_{\text{px}}, 1)^\top \mapsto (X_{\text{mm}}, Y_{\text{mm}}, 1)^\top$ (subject to corner aspect ratio $\in [0.55, 1.85]$, Hartley-normalized $\kappa(H_{\text{norm}}) < 10^4$, and RMS reprojection error $< 2.5\text{ px}$) and inverse $M = H_{\text{fwd}}^{-1}$, at world point $(x_{\text{mm}}, y_{\text{mm}})$ corresponding to cell center $(x_{\text{px}}, y_{\text{px}})$:
$$u = M_{00}x_{\text{mm}} + M_{01}y_{\text{mm}} + M_{02}, \quad v = M_{10}x_{\text{mm}} + M_{11}y_{\text{mm}} + M_{12}, \quad w = M_{20}x_{\text{mm}} + M_{21}y_{\text{mm}} + M_{22}$$
The $2 \times 2$ projective Jacobian $J(x_{\text{mm}}, y_{\text{mm}}) = \frac{\partial (u/w,\, v/w)}{\partial (x_{\text{mm}},\, y_{\text{mm}})}$ has entries:
$$J_{00} = \frac{M_{00}w - uM_{20}}{w^2},\; J_{01} = \frac{M_{01}w - uM_{21}}{w^2},\; J_{10} = \frac{M_{10}w - vM_{20}}{w^2},\; J_{11} = \frac{M_{11}w - vM_{21}}{w^2}$$
The local isotropic scale ($\text{px/mm}$) and local perspective tilt angle $\theta$ are:
$$s_{\text{local}} = \sqrt{|\det(J)|}, \qquad \theta_{\text{tilt}} = \arccos\!\left(\min\!\left(1.0,\; \frac{\sigma_{\min}(J)}{\max(10^{-8}, \sigma_{\max}(J))}\right)\right)$$
where $\sigma_{\max}(J), \sigma_{\min}(J)$ are the singular values of $J$. Each cell scale is clamped within $[0.25\,s_{\text{global}},\, 4.0\,s_{\text{global}}]$.

### 3.2 Cylindrical Surface Calibration & Rectification (`CYLINDRICAL_RECTIFICATION`)
For bounding box $(x, y, bw, bh)$ and declared cylinder height $H_{\text{mm}} = 10 \cdot \text{height\_cm}$:
$$s_y = \frac{bh}{H_{\text{mm}}}, \qquad R_{\text{px}} = \frac{bw}{2}, \qquad x_c = x + R_{\text{px}}$$
For normalized horizontal coordinate $u \in [0, 1]$, azimuth $\phi(u) = \arcsin(\text{clip}(2u - 1,\, -0.999,\, 0.999))$:
$$s_{\text{local}}(c) = s_y \sqrt{\max(0.15,\; \cos \phi_{\text{center}})}, \qquad \text{cell\_is\_valid}(c) \iff |\phi_{\text{limb}}(c)| \le 58^\circ$$
Inverse cylindrical arc rectification maps output pixel $x_{\text{rect}} \in [-R_{\text{px}}\phi_{\max},\; +R_{\text{px}}\phi_{\max}]$ ($\phi_{\max} = 58^\circ$) back to source coordinate:
$$x_{\text{src}}(x_{\text{rect}}) = x_c + R_{\text{px}} \sin\!\left(\frac{x_{\text{rect}}}{R_{\text{px}}}\right)$$

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 4. Multi-View Measurement Uncertainty & Rule 7 (`measurement-uncertainty.js`, `rule-7-font-size.js`)

### 4.1 Component Uncertainty Model
For observation $i$ with glyph height $h_{\text{px},i} = \max(1.0, \text{heightPx}_i)$ and local scale $s_i = \max(0.05, \text{pxPerMm}_i)$:
$$\begin{aligned}
u_{\text{cal},i} &= \text{clip}(\sigma_{\text{cal},i},\; 0.01,\; 0.50) \quad (\text{defaults: } 0.03\text{ ArUco},\; 0.06\text{ Planar},\; 0.08\text{ Cyl/Contour},\; 0.25\text{ Uncal}) \\
u_{\text{quant},i} &= \frac{1}{\sqrt{12}\; h_{\text{px},i}} \\
u_{\text{seg},i} &= 0.04 + 0.08\,(1 - \text{clip}(\text{conf}_i, 0.1, 1.0)) \\
u_{\text{geom},i} &= 0.015 + 0.06\,\kappa_i + 0.04\,\frac{\min(60, |\theta_i|)}{60} + \min\!\left(0.05,\; \frac{e_{\text{reproj},i}}{100}\right) \\
u_{\text{blur},i} &= 0.06 \cdot \text{clip}\!\left(\frac{110 - \text{blur}_i}{110},\; 0,\; 1\right)
\end{aligned}$$
Combined observation relative uncertainty and physical standard error are:
$$u_{\text{obs},i} = \sqrt{u_{\text{quant},i}^2 + u_{\text{seg},i}^2 + u_{\text{geom},i}^2 + u_{\text{blur},i}^2}, \qquad \sigma_{\text{px},i} = h_{\text{px},i}\,u_{\text{obs},i}, \qquad \sigma_{\text{mm},i} = \frac{h_{\text{px},i}}{s_i}\sqrt{u_{\text{cal},i}^2 + u_{\text{obs},i}^2}$$

### 4.2 Inter-View Consistency & Seeded Monte Carlo ($N = 1000$)
Within correlation group $g$, inverse-variance mean $\bar{h}_g$ has group error bounded below by $\sigma_g = \min_{i \in g} \sigma_{\text{mm},i}$ (preventing duplicate views from shrinking error), with group weight $w_g = 1/\max(10^{-6}, \sigma_g^2)$. Pairwise consistency across independent groups $i, j$ is:
$$z_{ij} = \frac{|\bar{h}_i - \bar{h}_j|}{\sqrt{\sigma_i^2 + \sigma_j^2}}, \qquad S_{\text{cons}} = \exp\!\left(-0.25\,\max(0,\, \max_{i<j} z_{ij} - 1.0)\right)$$
If $\max_{i<j} z_{ij} > 2.5$, `consistencyFlag = "INCONSISTENT_CALIBRATION"`, the group with largest deviation $d_{\max}$ from the group median has $w_{g^*} \leftarrow 0.25\,w_{g^*}$, and spread $\sigma_{\text{spread}} = 0.5\,d_{\max}$ is injected.

For Monte Carlo draw $k \in \{1, \dots, 1000\}$ (seeded deterministically via FNV-1a + Mulberry32 from `inspectionId:fieldType`), each group draws a shared calibration perturbation $z_{\text{cal},g}^{(k)} \sim \mathcal{N}(0, 1)$:
$$\tilde{s}_i^{(k)} = \max\!\left(0.05,\; s_i \exp\!\left(z_{\text{cal},g}^{(k)}\, u_{\text{cal},i}\right)\right), \qquad \tilde{h}_{\text{px},i}^{(k)} = \max\!\left(1.0,\; h_{\text{px},i} + \varepsilon_i^{(k)} \sigma_{\text{px},i}\right), \qquad \tilde{h}_{\text{mm},i}^{(k)} = \frac{\tilde{h}_{\text{px},i}^{(k)}}{\tilde{s}_i^{(k)}}$$
$$\tilde{H}^{(k)} = \frac{\sum_{g \in G} w_g \left(\frac{\sum_{i \in g} w_{\text{obs},i}\,\tilde{h}_{\text{mm},i}^{(k)}}{\sum_{i \in g} w_{\text{obs},i}}\right)}{\sum_{g \in G} w_g} + \eta^{(k)}\sigma_{\text{spread}}$$
Sorting $\{\tilde{H}^{(k)}\}_{k=1}^{1000}$, the $95\%$ interval is $[L, U] = [\tilde{H}_{(25)},\, \tilde{H}_{(974)}]$ (0-indexed), $\hat{h} = \tilde{H}_{(500)}$, and half-width $\delta = (U - L)/2$. Rule 7 (`rule-7-font-size.js`) decides:
$$\text{Verdict}(L, U, h_{\text{req}}) = \begin{cases} \text{NEEDS\_REVIEW}, & \neg\text{isValid} \lor (L < h_{\text{req}} \le U) \\ \text{COMPLIANT}, & \text{isValid} \land L \ge h_{\text{req}} \\ \text{NON\_COMPLIANT}, & \text{isValid} \land U < h_{\text{req}} \end{cases}$$

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 5. Correlation-Aware Evidence Fusion & View Registration (`view_registration.py`, `cross-panel-reconciler.js`)

For two views $a, b$ with ORB+RANSAC inlier count $n_{\text{in}}$, homography sanity flag $\mathbb{I}_{\text{sane}}(H_{a\to b}) = \mathbb{I}[0.15 \le |\det H_{0:2,0:2}| \le 6.5 \land |H_{20}|, |H_{21}| < 1.2]$, text token Jaccard $J_{\text{text}}$, bounding-box IoU $\text{IoU}_{\text{box}}$, and 64-bit dHash Hamming distance $d_{\text{H}} \in [0, 64]$ (`contradictory_texts` blocks false dHash duplicate merging when both panels contain non-empty OCR text with $J_{\text{text}} < 0.25$):

For cylindrical packages (`estimate_cylindrical_azimuth_coverage` in `coverage_estimator.py`), non-duplicate views $v$ carry measured usable arc span $\Delta\phi_v \le 116^\circ$ from `cylindrical_params.cell_validity_grid` ($55^\circ$ conservative cap when uncalibrated). Chaining `OVERLAPPING_ADJACENT` shifts $\Delta\theta_{ab} = \text{clip}(-\Delta u_{ab}\cdot 0.85\,\Delta\phi_a,\, -105^\circ, 105^\circ)$ across sane homographies and merging arcs modulo $360^\circ$ produces measured $A_{\text{az}} = |\bigcup_v [\theta_v - \Delta\phi_v/2,\, \theta_v + \Delta\phi_v/2]| / 360^\circ$ and explicit uncovered angular gaps.
$$\text{geom\_overlap} = \min\!\left(1.0,\; \frac{n_{\text{in}}}{\max(8, \min(|\text{des}_a|, |\text{des}_b|))}\right), \qquad S_{\text{dHash}} = \max\!\left(0.0,\; 1 - \frac{d_{\text{H}}}{32.0}\right)$$
$$S_{\text{vp}}(a, b) = \min\!\left(1.0,\; 0.38\,\text{geom\_overlap} + 0.24\,J_{\text{text}} + 0.18\,\text{IoU}_{\text{box}} + 0.20\,S_{\text{dHash}}\right)$$
Within a connected-component `EvidenceCorrelationGroup` $g$ of size $m_g$ and mean viewpoint similarity $\bar{S}_g$, the bounded effective independent sample count and fused raw confidence are:
$$N_{\text{eff}}(g) = \begin{cases} 1.0, & m_g \le 1 \\ \min\!\left(1.35,\; 1.0 + 0.35\,(1.0 - \text{clip}(\bar{S}_g, 0, 1))\right), & m_g > 1 \end{cases}$$
$$c_g = \min\!\left(0.99,\; \max_{o \in g} c_o\right), \qquad c_{\text{fused}} = \min\!\left(0.99,\; 1 - \prod_{g \in G_f} (1 - c_g)\right)$$
Every fused confidence carries `isUncalibratedConfidence = true`.

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 6. Adaptive Capture Utility Function (`adaptive-optimizer.js`)

For candidate action $a \in \{\text{CAPTURE\_PANEL},\, \text{RECAPTURE\_REGION},\, \text{CLOSEUP\_CALIBRATION},\, \text{RECAPTURE\_CONFLICT}\}$ with $k_{\text{prior}}$ prior similar recommendations on the same panel, `computeDynamicActionBenefits` and `computeOpticalHistoryStats` compute $\Delta D(a), \Delta\sigma_{\text{meas}}(a), \Delta P_{\text{err}}(a), \text{Effort}(a)$ dynamically from session optical quality prior $\eta_{\text{opt}}$, capture history decay $\eta_{\text{hist}} = e^{-0.32(n_{\text{panel}} - 1 + k_{\text{prior}})}$, measurement interval relative width $w_{\text{rel}} = (U-L)/h_{\text{stat}}$, sample-size standard-error shrinkage gain $(N_{\text{eff}}^{-1/2} - (N_{\text{eff}}+1)^{-1/2})/0.293$, Rule 7 boundary proximity $\exp(-0.45 z^2)$, and panel-turn transition cost:
$$I_{\text{indep}}(a) = \begin{cases} 0.70^{k_{\text{prior}}}, & a = \text{CAPTURE\_PANEL} \\ 0.65^{k_{\text{prior}}}, & \text{otherwise} \end{cases}$$
$$U(a) = \frac{0.35\,\Delta D(a) + 0.25\,\Delta \sigma_{\text{meas}}(a) + 0.25\,\Delta P_{\text{err}}(a) + 0.15\,R_{\text{unres}}(a)}{\max(0.25,\; \text{Effort}(a))} \cdot \text{clip}(I_{\text{indep}}(a),\, 0.05,\, 1.0)$$
where Additional Capture (`ADDITIONAL_CAPTURE_REQUIRED`) is requested only when unresolved items exist, `capturesUsed < captureBudget`, and $\max_a U(a) \ge 0.18$.

### 3.3 Camera Intrinsic Calibration & Lens Undistortion (`camera_intrinsics.py`)
Given $V_{\text{cb}} \ge 3$ chessboard views, `calibrate_camera_from_chessboards` refines corners (`cv2.cornerSubPix`) and solves pinhole matrix $K$ and Brown-Conrady distortion $\mathbf{D} = [k_1, k_2, p_1, p_2, k_3]$ (`cv2.calibrateCamera` with `CALIB_FIX_K3` when $V_{\text{cb}} < 10$ to avoid $r^6$ overfitting). For query resolution $(W, H)$, $(f_x, f_y, c_x, c_y)$ scale proportionally from calibration dimensions, and `undistort_image_with_intrinsics` unwarps frames via `getOptimalNewCameraMatrix(..., alpha=0.75)` + `initUndistortRectifyMap` + `remap` with neutral border median fill so package corners remain unclipped. When intrinsics are absent, `estimate_plumbline_radial_distortion` fits directional horizontal/vertical Sobel contours to linear and quadratic curves, reporting median boundary sag $e_{\text{plumb}}$ (flagging `suspected_lens_distortion` when $e_{\text{plumb}} \ge 2.2\text{ px}$).

---

## 7. Illumination Normalization & Visibility Consistency (`prominence_analyzer.py`)

In CIE LAB space, given $1/4$-scale downsampled $L_{\text{small}}$ and Gaussian kernel $k = \min(21, \max(3, \lfloor\min(w/4, h/4)/3\rfloor \mid 1))$:
$$L_{\text{illum}} = \text{Resize}_{\text{linear}}\!\left(\text{GaussianBlur}_{k\times k}(L_{\text{small}})\right), \qquad L_{\text{norm}} = \text{clip}\!\left(180.0 \cdot \frac{L}{\max(20.0, L_{\text{illum}})},\; 0,\; 255\right)$$
For each text block ROI split into $4$ horizontal strips with strip local contrasts $\{C_1, C_2, C_3, C_4\}$:
$$\text{visibility\_consistency} = \text{clip}\!\left(1.0 - 0.6\,\frac{\text{std}(C_1..C_4)}{\max(0.05,\; \text{mean}(C_1..C_4))},\; 0,\; 1\right)$$
