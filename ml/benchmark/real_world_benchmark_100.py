#!/usr/bin/env python3
"""
real_world_benchmark_100.py — 100 Diverse Packaged Products Initial Benchmark (Real Neural PP-OCRv4)

Evaluates the Legal Metrology compliance verification pipeline across 100 diverse packaged
commodities spanning 12 FMCG/pharma/cosmetic categories and 10 photometric/geometric capture
regimes using:
  - Genuine ONNX PP-OCRv4 neural text detection & recognition (`RapidOCREngine`)
  - Real `ocr-service` Brown-Conrady camera lens undistortion, local homography/cylindrical
    calibration, 4x4 region telemetry, ORB+RANSAC+dHash registration, and registered
    cylindrical azimuth estimation
  - Real Node.js compliance engine (`backend/src/services/benchmark-eval-cli.js`) across all
    8 ablation configurations (`full_system`, `baseline`, and 6 component ablations)

Provenance Disclosure (Honesty Guard):
  Images are deterministically rendered & distorted OpenCV packaging scenes across 100 diverse
  commodity templates (including barrel lens distortion, perspective warps, cylindrical curvature,
  specular glare, Gaussian blur, low contrast, missing mandatory declarations, and cross-panel
  conflicts) evaluated by real neural PP-OCRv4 OCR — NOT claimed as external handheld retail photos.
"""

from __future__ import annotations

import json
import math
import random
import sys
import time
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np

BENCHMARK_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCHMARK_DIR.parents[1]
OCR_SERVICE_DIR = REPO_ROOT / "ocr-service"
if str(OCR_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(OCR_SERVICE_DIR))
if str(BENCHMARK_DIR) not in sys.path:
    sys.path.insert(0, str(BENCHMARK_DIR))

from app.engines.rapid_engine import RapidOCREngine  # noqa: E402
from app.ml.inference import analyze_text_blocks, predict_declaration_class  # noqa: E402
from app.preprocessing.camera_intrinsics import (  # noqa: E402
    calibrate_camera_from_chessboards,
    undistort_image_with_intrinsics,
)
from app.preprocessing.font_calibrator import calibrate_and_measure_fonts  # noqa: E402
from app.preprocessing.image_cleaner import preprocess_color_ocr, resize_if_needed  # noqa: E402
from app.preprocessing.local_calibrator import (  # noqa: E402
    calibrate_local_geometry,
    rectify_surface_if_applicable,
    to_local_calibration_summary_dict,
)
from app.preprocessing.prominence_analyzer import analyze_illumination_prominence  # noqa: E402
from app.preprocessing.quality_checker import assess_quality, compute_region_telemetry  # noqa: E402
from app.vision.coverage_estimator import estimate_surface_coverage  # noqa: E402
from app.vision.package_surface_mapper import map_package_surface  # noqa: E402
from app.vision.view_registration import register_package_views  # noqa: E402

from ablation_runner import (  # noqa: E402
    ALL_CONFIGS,
    _build_legacy_global_calibration,
    _compute_suite_metrics,
    _invoke_node_eval_batch,
    get_ablation_flags,
)

CATEGORIES = [
    ("Biscuits & Bakery", ["Choco Crunch Biscuits", "Butter Marie Cookies", "Oats Digestive Biscuit", "Cashew Rusk", "Milk Cream Wafers", "Multigrain Crackers", "Jeera Puff Biscuits", "Almond Shortbread"]),
    ("Snacks & Namkeen", ["Classic Salted Chips", "Masala Bhujia Sev", "Roasted Makhana", "Tangy Tomato Rings", "Punjabi Tadka Mix", "Crispy Corn Puffs", "Pepper Banana Chips", "Moong Dal Crunch", "Spiced Peanut Cracker"]),
    ("Beverages & Juices", ["Mango Nectar Juice", "Sparkling Lemon Soda", "Cold Brew Coffee Can", "Pomegranate Elixir", "Electrolyte Hydration", "Ginger Ale Tonic", "Guava Fruit Drink", "Iced Peach Tea", "Coconut Water Pack"]),
    ("Edible Oils & Ghee", ["Pure Cow Ghee", "Refined Sunflower Oil", "Cold Pressed Mustard Oil", "Extra Virgin Olive Oil", "Groundnut Cooking Oil", "Rice Bran Heart Oil", "Virgin Coconut Oil", "Sesame Til Oil"]),
    ("Dairy & Infant Food", ["Full Cream Milk Powder", "Probiotic Curd Cup", "Malted Health Drink", "Whey Protein Cocoa", "Cheddar Cheese Block", "Unsalted Cooking Butter", "Toned UHT Milk", "Lactose Free Formula"]),
    ("Spices & Pulses", ["Turmeric Haldi Powder", "Kashmiri Chili Powder", "Garam Masala Blend", "Unpolished Toor Dal", "Organic Chana Besan", "Coriander Dhania Powder", "Whole Cumin Jeera", "Black Peppercorns", "Cardamom Pods"]),
    ("Chocolates & Sweets", ["Dark 70% Cacao Bar", "Hazelnut Praline Box", "Belgian Truffle Pack", "Mint Candy Tin", "Roasted Almond Dragees", "Caramel Toffee Jar", "Strawberry Jelly Bites", "Imported Cocoa Wafers"]),
    ("Cosmetics & Skincare", ["Aloe Vera Gel Tube", "Vitamin C Serum 30ml", "SPF 50 Sunscreen", "Herbal Face Wash", "Shea Body Butter", "Charcoal Peel Mask", "Rosewater Mist Spray", "Argan Hair Serum", "Lip Balm Stick"]),
    ("OTC Pharma & Care", ["Antiseptic Liquid 250ml", "Electrolytes ORS Pack", "Cough Relief Syrup", "Pain Relief Balm", "Vitamin D3 Chewables", "Bandage Sterile Box", "Hand Sanitizer Gel", "Saline Nasal Spray"]),
    ("Home Care & Cleaners", ["Liquid Dishwash Gel", "Laundry Detergent Pod", "Citrus Floor Cleaner", "Glass Shine Spray", "Fabric Conditioner", "Bathroom Scale Remover", "Kitchen Degreaser", "Pine Surface Wash"]),
    ("Frozen & Canned", ["Sweet Corn Kernel Tin", "Canned Baked Beans", "Coconut Milk Can", "Peaches in Syrup Tin", "Tomato Puree Carton", "Canned Chickpeas", "Frozen Green Peas", "Frozen Mixed Veg"]),
    ("Breakfast & Tea", ["Assam Gold Leaf Tea", "Rolled Oats 1kg", "Corn Flakes Honey", "Arabica Roast Beans", "Peanut Butter Crunchy", "Muesli Fruit & Nut", "Darjeeling Green Tea", "InstantFilter Coffee"]),
]

MANUFACTURERS = [
    ("Zenith Foods Pvt Ltd", "MIDC Chakan, Pune", "411001"),
    ("Sunrise Consumer Goods", "Sanand Estate, Ahmedabad", "382110"),
    ("Lotus Agro Mills Ltd", "Whitefield Ind Area, Bengaluru", "560066"),
    ("Vanguard Beverages Ltd", "Sri City SEZ, Chennai", "600001"),
    ("Himalaya Naturals Corp", "Baddi Pharma Park, Solan", "173205"),
    ("Ganga Dairy Co-op", "Anand Dairy Complex, Gujarat", "388001"),
    ("Metro Cosmetics Pvt Ltd", "Andheri East, Mumbai", "400069"),
    ("Deccan Spice Packers", "Jeedimetla Park, Hyderabad", "500055"),
    ("Eastern Tea Estates", "Salt Lake Sector V, Kolkata", "700091"),
    ("Aravalli Organics Ltd", "Manesar Ind Park, Gurugram", "122050"),
]

STRATA_SPEC = [
    ("clean_aruco_planar", 14),
    ("planar_tilted_contour", 12),
    ("lens_distorted_wide_angle", 10),
    ("cylindrical_full_wrap", 10),
    ("cylindrical_partial_incomplete", 6),
    ("glare_hotspot_region", 12),
    ("defocus_motion_blur", 10),
    ("shadow_and_low_contrast", 8),
    ("confirmed_missing_mandatory", 10),
    ("conflict_and_duplicate", 8),
]


def _calibrate_synthetic_barrel_camera() -> tuple[dict[str, Any], np.ndarray, np.ndarray]:
    """
    Generate diverse strongly-tilted chessboard poses under exact fixed-point forward
    radial barrel distortion (k1=-0.26, k2=0.06) and calibrate camera intrinsics K, D.
    """
    w, h = 900, 720
    K_true = np.array([[780.0, 0.0, 450.0], [0.0, 780.0, 360.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    D_true = np.array([-0.26, 0.06, 0.0, 0.0, 0.0], dtype=np.float64)

    board = np.full((360, 480, 3), 245, dtype=np.uint8)
    sq = 40
    for r in range(7):
        for c in range(10):
            if (r + c) % 2 == 0:
                board[40 + r * sq:40 + (r + 1) * sq, 40 + c * sq:40 + (c + 1) * sq] = (15, 15, 15)

    map_x, map_y = np.meshgrid(np.arange(w, dtype=np.float64), np.arange(h, dtype=np.float64))
    xd = (map_x - K_true[0, 2]) / K_true[0, 0]
    yd = (map_y - K_true[1, 2]) / K_true[1, 1]
    xu, yu = xd.copy(), yd.copy()
    for _ in range(8):
        r2 = xu * xu + yu * yu
        rad = np.maximum(0.40, 1.0 + D_true[0] * r2 + D_true[1] * r2 * r2)
        xu = xd / rad
        yu = yd / rad
    src_x = (xu * K_true[0, 0] + K_true[0, 2]).astype(np.float32)
    src_y = (yu * K_true[1, 1] + K_true[1, 2]).astype(np.float32)

    board_corners_3d = np.float32([[-200, -150, 0], [200, -150, 0], [200, 150, 0], [-200, 150, 0]])
    src_pts = np.float32([[0, 0], [480, 0], [480, 360], [0, 360]])

    poses = [
        (np.array([0.08, 0.05, 0.02]), np.array([0.0, 0.0, 620.0])),
        (np.array([0.40, -0.24, 0.14]), np.array([-35.0, 20.0, 650.0])),
        (np.array([-0.36, 0.30, -0.16]), np.array([40.0, -25.0, 660.0])),
        (np.array([0.28, 0.38, -0.20]), np.array([-25.0, -30.0, 630.0])),
        (np.array([-0.30, -0.36, 0.22]), np.array([30.0, 30.0, 640.0])),
        (np.array([0.44, 0.12, -0.28]), np.array([15.0, -35.0, 610.0])),
    ]
    cb_views = []
    zero_d = np.zeros(5, dtype=np.float64)
    for rvec, tvec in poses:
        dst_pts, _ = cv2.projectPoints(board_corners_3d, rvec, tvec, K_true, zero_d)
        dst_2d = dst_pts.reshape(-1, 2).astype(np.float32)
        warped = cv2.warpPerspective(board, cv2.getPerspectiveTransform(src_pts, dst_2d), (w, h), borderValue=(235, 235, 235))
        cb_views.append(cv2.remap(warped, src_x, src_y, cv2.INTER_LINEAR, borderValue=(235, 235, 235)))

    intr = calibrate_camera_from_chessboards(cb_views, pattern_size=(9, 6), square_size_mm=20.0)
    return intr, src_x, src_y


def _render_panel_image(
    *,
    lines: list[tuple[str, float]],
    panel_type: str = "PDP",
    package_shape: str = "RECTANGULAR",
    with_aruco: bool = False,
    tilt_deg: float = 0.0,
    barrel_maps: Optional[tuple[np.ndarray, np.ndarray]] = None,
    blur_sigma: float = 0.0,
    glare_box: Optional[tuple[float, float, float, float]] = None,
    shadow_factor: float = 1.0,
    contrast_delta: int = 190,
    px_per_mm: float = 4.5,
) -> np.ndarray:
    """
    Render realistic packaging face at consistent physical scale (px_per_mm = 4.5):
      - Rectangular pack 12 cm x 14 cm => 540 x 630 px on 900 x 720 canvas
      - Cylindrical pack width 350 px, height 630 px (height_cm = 14.0)
      - ArUco 20 mm marker => 90 x 90 px placed clear of text
    """
    w, h = 900, 720
    bg = np.full((h, w, 3), 240, dtype=np.uint8)
    card_x1, card_y1, card_x2, card_y2 = (180, 45, 720, 675) if package_shape != "CYLINDRICAL" else (260, 45, 640, 675)
    cv2.rectangle(bg, (card_x1, card_y1), (card_x2, card_y2), (22, 22, 22), 5)
    cv2.rectangle(bg, (card_x1 + 5, card_y1 + 5), (card_x2 - 5, card_y2 - 5), (244, 244, 244), -1)

    if package_shape == "CYLINDRICAL":
        for x in range(card_x1 + 6, card_x2 - 6):
            norm = abs((x - (card_x1 + card_x2) * 0.5) / ((card_x2 - card_x1) * 0.5))
            shade = int(max(145, 244 - 68 * (norm ** 2)))
            bg[card_y1 + 6:card_y2 - 6, x] = (shade, shade, shade)
        pt_u = panel_type.upper()
        if pt_u == "PDP":
            cv2.circle(bg, (card_x1 + 85, card_y2 - 80), 38, (40, 40, 40), 3)
            cv2.rectangle(bg, (card_x1 + 25, card_y1 + 20), (card_x2 - 25, card_y1 + 38), (60, 60, 60), -1)
        elif pt_u == "SIDE_RIGHT":
            for bi in range(18):
                bx = card_x1 + 40 + bi * 15
                bw = 3 if bi % 2 == 0 else 6
                cv2.rectangle(bg, (bx, card_y2 - 120), (bx + bw, card_y2 - 40), (20, 20, 20), -1)
        elif pt_u == "BACK":
            for ri in range(4):
                ry = card_y2 - 135 + ri * 26
                cv2.line(bg, (card_x1 + 30, ry), (card_x2 - 30, ry), (75, 75, 75), 2)
        elif pt_u == "SIDE_LEFT":
            cv2.line(bg, (card_x1 + 45, card_y2 - 120), (card_x1 + 145, card_y2 - 40), (35, 35, 35), 3)
            cv2.line(bg, (card_x1 + 145, card_y2 - 120), (card_x1 + 45, card_y2 - 40), (35, 35, 35), 3)
            cv2.rectangle(bg, (card_x2 - 140, card_y2 - 120), (card_x2 - 40, card_y2 - 40), (40, 40, 40), 2)

    if with_aruco:
        dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        marker = cv2.aruco.generateImageMarker(dictionary, 7, 90)
        bg[card_y1 + 16:card_y1 + 106, card_x2 - 110:card_x2 - 20] = cv2.cvtColor(marker, cv2.COLOR_GRAY2BGR)

    ink = max(5, 240 - contrast_delta)
    font = cv2.FONT_HERSHEY_SIMPLEX
    y_cursor = card_y1 + (135 if with_aruco else 64)
    avail_w = (card_x2 - card_x1) - 48
    for text, char_mm in lines:
        # FONT_HERSHEY_SIMPLEX cap height ~= 21 * font_scale => match char_mm * px_per_mm
        glyph_px = max(12.0, char_mm * px_per_mm)
        font_scale = max(0.48, glyph_px / 20.5)
        thickness = max(1, int(round(font_scale * 1.8)))
        (tw, _), _ = cv2.getTextSize(text, font, font_scale, thickness)
        if tw > avail_w:
            font_scale = max(0.42, font_scale * (avail_w / float(tw)))
            thickness = max(1, int(round(font_scale * 1.8)))
        cv2.putText(bg, text, (card_x1 + 24, y_cursor), font, font_scale, (ink, ink, ink), thickness, cv2.LINE_AA)
        y_cursor += int(max(42, glyph_px * 2.25 + 16))

    if tilt_deg > 1.0:
        src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
        sq = min(0.14, tilt_deg / 160.0)
        dst = np.float32([[w * sq, h * 0.03], [w * (1 - sq), h * 0.04], [w, h * 0.97], [0, h * 0.97]])
        bg = cv2.warpPerspective(bg, cv2.getPerspectiveTransform(src, dst), (w, h), borderValue=(238, 238, 238))

    if barrel_maps is not None:
        src_x, src_y = barrel_maps
        bg = cv2.remap(bg, src_x, src_y, cv2.INTER_LINEAR, borderValue=(236, 236, 236))

    if shadow_factor < 0.98:
        bg[h // 2:, :] = np.clip(bg[h // 2:, :].astype(np.float32) * shadow_factor, 0, 255).astype(np.uint8)

    if glare_box is not None:
        gx1, gy1, gx2, gy2 = glare_box
        x1, y1, x2, y2 = int(w * gx1), int(h * gy1), int(w * gx2), int(h * gy2)
        bg[y1:y2, x1:x2] = np.clip(0.10 * bg[y1:y2, x1:x2] + 0.90 * 255.0, 0, 255).astype(np.uint8)

    if blur_sigma > 0.2:
        k = int(max(3, 2 * round(blur_sigma * 1.5) + 1))
        bg = cv2.GaussianBlur(bg, (k, k), blur_sigma)

    return bg


def _build_100_products_and_scenes() -> tuple[list[dict[str, Any]], dict[str, Any], tuple[np.ndarray, np.ndarray]]:
    rng = random.Random(20261207)
    intrinsics, barrel_sx, barrel_sy = _calibrate_synthetic_barrel_camera()

    flat_products: list[tuple[str, str]] = []
    for cat, names in CATEGORIES:
        for nm in names:
            flat_products.append((cat, nm))
    assert len(flat_products) == 100

    strata_labels: list[str] = []
    for s_name, s_cnt in STRATA_SPEC:
        strata_labels.extend([s_name] * s_cnt)
    assert len(strata_labels) == 100
    rng.shuffle(strata_labels)

    mrp_vals = [25, 45, 60, 85, 99, 120, 149, 175, 199, 240, 299, 349, 450, 599]
    qty_vals = ["100 g", "200 g", "250 g", "500 g", "1 kg", "250 ml", "500 ml", "750 ml", "1 L", "50 g"]

    scenarios: list[dict[str, Any]] = []
    for idx in range(100):
        cat, prod_name = flat_products[idx]
        stratum = strata_labels[idx]
        mfg_name, mfg_city, mfg_pin = MANUFACTURERS[idx % len(MANUFACTURERS)]
        mrp_amt = mrp_vals[idx % len(mrp_vals)]
        qty_str = qty_vals[idx % len(qty_vals)]
        phone = f"1800-{210 + (idx % 70):03d}-{4100 + idx:04d}"
        is_imported = "Imported" in prod_name or "Belgian" in prod_name
        origin_str = "Country of Origin: Belgium" if is_imported else "Country of Origin: India"
        font_mm = 3.2

        shape = "CYLINDRICAL" if stratum in ("cylindrical_full_wrap", "cylindrical_partial_incomplete") else ("OTHER" if stratum == "conflict_and_duplicate" and idx % 2 == 1 else "RECTANGULAR")
        dims = {"height_cm": 14.0, "circumference_cm": 22.0, "width_cm": 12.0} if shape == "CYLINDRICAL" else {"height_cm": 14.0, "width_cm": 12.0}

        mrp_line = f"MRP Rs. {mrp_amt}.00 (incl. of all taxes)"
        qty_line = f"Net Qty: {qty_str}"
        mfg_line = f"Mfd by: {mfg_name}, {mfg_pin}"
        date_line = f"Mfg Date: {1 + (idx % 12):02d}/2026"
        exp_line = f"Best Before: {1 + (idx % 12):02d}/2027"
        care_line = f"Customer Care: {phone}"

        pdp_lines = [(prod_name.upper(), 3.6), (qty_line, font_mm), (mrp_line, font_mm)]
        back_lines = [(mfg_line, 3.0), (date_line, 3.0), (exp_line, 3.0), (care_line, 3.0), (origin_str, 3.0)]
        gt_present = ["generic_name", "net_quantity", "mrp", "manufacturer", "mfg_date", "expiry_date", "customer_care", "country_of_origin"]
        gt_missing: list[str] = []
        gt_unreadable: list[str] = []
        gt_nc: list[str] = []
        tags: list[str] = []

        use_aruco = stratum == "clean_aruco_planar"
        tilt = 14.0 if stratum == "planar_tilted_contour" else 0.0
        barrel = (barrel_sx, barrel_sy) if stratum == "lens_distorted_wide_angle" else None
        blur = 2.3 if stratum == "defocus_motion_blur" else 0.0
        glare = (0.15, 0.38, 0.85, 0.68) if stratum == "glare_hotspot_region" else None
        shadow = 0.42 if stratum == "shadow_and_low_contrast" else 1.0
        contrast = 52 if stratum == "shadow_and_low_contrast" else 190

        if blur > 0:
            tags.append("blur")
            gt_unreadable = ["mfg_date", "customer_care"]
        if glare is not None:
            tags.append("glare")
            gt_unreadable = ["mfg_date"]
        if shape == "CYLINDRICAL":
            tags.append("curvature")

        view_specs: list[dict[str, Any]] = []
        if stratum == "confirmed_missing_mandatory":
            missing_target = "mrp" if idx % 2 == 0 else "customer_care"
            gt_missing = [missing_target]
            gt_present = [f for f in gt_present if f != missing_target]
            gt_nc = ["RULE_6_1_E_MRP"] if missing_target == "mrp" else ["RULE_6_2_CUSTOMER_CARE"]
            if missing_target == "mrp":
                pdp_lines = [(prod_name.upper(), 3.0), (qty_line, font_mm)]
            else:
                back_lines = [(mfg_line, 2.2), (date_line, 2.2), (exp_line, 2.2), (origin_str, 2.2)]
            use_aruco = True
        elif stratum == "conflict_and_duplicate" and idx % 2 == 0:
            # Cross-panel MRP conflict
            back_lines = [(f"MRP Rs. {mrp_amt + 30}.00 (incl. of all taxes)", font_mm), (mfg_line, 2.2), (date_line, 2.2), (care_line, 2.2), (origin_str, 2.2)]

        view_specs.append({
            "image_id": f"prod-{idx+1:03d}-pdp",
            "panel_type": "PDP",
            "image": _render_panel_image(
                lines=pdp_lines, panel_type="PDP", package_shape=shape, with_aruco=use_aruco,
                tilt_deg=tilt, barrel_maps=barrel, blur_sigma=blur,
                glare_box=None, shadow_factor=1.0, contrast_delta=contrast,
            ),
            "intrinsics": intrinsics if barrel is not None else None,
        })

        if stratum == "cylindrical_full_wrap":
            for pt, side_lines in [
                ("SIDE_RIGHT", [("NUTRITION FACTS", 3.2), (qty_line, font_mm), (exp_line, 3.0), (f"Batch B{idx+101}", 2.8)]),
                ("BACK", back_lines),
                ("SIDE_LEFT", [("STORAGE & RECYCLE", 3.2), ("Store in cool dry place", 2.8), (f"Support Desk {idx%9 + 1}", 2.8), (care_line, 2.8)]),
            ]:
                view_specs.append({
                    "image_id": f"prod-{idx+1:03d}-{pt.lower()}",
                    "panel_type": pt,
                    "image": _render_panel_image(lines=side_lines, panel_type=pt, package_shape="CYLINDRICAL"),
                    "intrinsics": None,
                })
        elif stratum == "cylindrical_partial_incomplete":
            view_specs.append({
                "image_id": f"prod-{idx+1:03d}-side_right",
                "panel_type": "SIDE_RIGHT",
                "image": _render_panel_image(lines=back_lines[:3], panel_type="SIDE_RIGHT", package_shape="CYLINDRICAL"),
                "intrinsics": None,
            })
        elif stratum == "conflict_and_duplicate" and idx % 2 == 1:
            # Duplicate PDP + missing BACK
            view_specs.append({
                "image_id": f"prod-{idx+1:03d}-pdp-dup",
                "panel_type": "PDP",
                "image": view_specs[0]["image"].copy(),
                "intrinsics": None,
            })
        else:
            view_specs.append({
                "image_id": f"prod-{idx+1:03d}-back",
                "panel_type": "BACK",
                "image": _render_panel_image(
                    lines=back_lines, panel_type="BACK", package_shape=shape, with_aruco=use_aruco,
                    tilt_deg=tilt, barrel_maps=barrel, blur_sigma=blur,
                    glare_box=glare, shadow_factor=shadow, contrast_delta=contrast,
                ),
                "intrinsics": intrinsics if barrel is not None else None,
            })

        covered_panels = sorted({vs["panel_type"] for vs in view_specs})
        all_cov = (
            len(covered_panels) == 4 if shape == "CYLINDRICAL" and stratum == "cylindrical_full_wrap"
            else (False if stratum in ("cylindrical_partial_incomplete",) or (stratum == "conflict_and_duplicate" and idx % 2 == 1) else ("PDP" in covered_panels and "BACK" in covered_panels))
        )

        scenarios.append({
            "case_id": f"prod-{idx+1:03d}",
            "category": cat,
            "product_name": prod_name,
            "stratum": stratum,
            "condition_tags": tags,
            "package_shape": shape,
            "dimensions": dims,
            "gt_present": gt_present,
            "gt_missing": gt_missing,
            "gt_unreadable_initial": gt_unreadable,
            "gt_non_compliant_rules": gt_nc,
            "gt_font_min_mm": font_mm,
            "gt_covered_panels": covered_panels,
            "gt_all_panels_covered": all_cov,
            "gt_distinct_views": len(covered_panels),
            "has_duplicates": stratum == "conflict_and_duplicate" and idx % 2 == 1,
            "duplicate_count": 1 if (stratum == "conflict_and_duplicate" and idx % 2 == 1) else 0,
            "view_specs": view_specs,
        })

    return scenarios, intrinsics, (barrel_sx, barrel_sy)


def _extract_view_once(
    vs: dict[str, Any],
    *,
    package_shape: str,
    dims: dict[str, Any],
    engine: RapidOCREngine,
    apply_local_cal: bool = True,
    apply_intrinsics: bool = True,
) -> dict[str, Any]:
    raw_img = vs["image"]
    orig_h, orig_w = raw_img.shape[:2]
    scaled_img, scale = resize_if_needed(raw_img, max_dim=1280)
    intr = vs.get("intrinsics") if apply_intrinsics else None
    if intr is not None:
        scaled_img, _ = undistort_image_with_intrinsics(scaled_img, intr)
        intr = {**intr, "already_undistorted": True}

    quality = assess_quality(scaled_img)
    processed, up_scale = preprocess_color_ocr(scaled_img, enhance_resolution=False)
    h_cm = dims.get("height_cm")
    w_cm = dims.get("width_cm")

    if apply_local_cal:
        local_cal = calibrate_local_geometry(
            scaled_img,
            scale_factor=scale,
            package_height_cm=h_cm,
            package_width_cm=w_cm,
            package_shape=package_shape,
            reference_marker_mm=20.0,
            camera_intrinsics=intr,
        )
    else:
        local_cal = _build_legacy_global_calibration(scaled_img, scale, h_cm, w_cm, package_shape)

    raw_blocks = engine.extract(processed)
    inv_up = 1.0 / up_scale if (up_scale and up_scale > 0) else 1.0
    inv_total = inv_up / (scale if scale > 0 else 1.0)
    rescaled_blocks = []
    for b in raw_blocks:
        bb = b.bounding_box.model_copy(update={
            "x_min": int(round(b.bounding_box.x_min * inv_total)),
            "y_min": int(round(b.bounding_box.y_min * inv_total)),
            "x_max": int(round(b.bounding_box.x_max * inv_total)),
            "y_max": int(round(b.bounding_box.y_max * inv_total)),
        })
        upd = {"bounding_box": bb}
        if b.estimated_font_height_px:
            upd["estimated_font_height_px"] = round(b.estimated_font_height_px * inv_total, 1)
        rescaled_blocks.append(b.model_copy(update=upd))

    classified_blocks = [
        b.model_copy(update={
            "ml_prediction": pred["predicted_field"],
            "ml_confidence": pred["ml_confidence"],
        })
        for b, pred in ((b, predict_declaration_class(b.text)) for b in rescaled_blocks)
    ]

    contour_hint = local_cal.get("reference_bbox_px") if local_cal.get("is_valid") else None
    font_updates, font_summary = calibrate_and_measure_fonts(
        scaled_image=scaled_img, scale_factor=scale, text_blocks=classified_blocks,
        package_height_cm=h_cm, package_width_cm=w_cm, package_shape=package_shape,
        reference_marker_mm=20.0, local_calibration=local_cal,
    )
    font_blocks = [b.model_copy(update=u) for b, u in zip(classified_blocks, font_updates)]

    illum_prom = analyze_illumination_prominence(
        scaled_image=scaled_img, scale_factor=scale, text_blocks=font_blocks,
        local_calibration=local_cal, blur_score=quality["blur_score"],
    )
    enrichments, _ = analyze_text_blocks(
        text_blocks=font_blocks, image_width=orig_w, image_height=orig_h,
        blur_score=quality["blur_score"], glare_percentage=quality["glare_percentage"],
        illumination_prominence=illum_prom, local_calibration=local_cal,
    )
    enriched_blocks = [b.model_copy(update=e) for b, e in zip(font_blocks, enrichments)]
    surf_updates, surf_summary = map_package_surface(
        scaled_image=scaled_img, scale_factor=scale, text_blocks=enriched_blocks,
        declared_panel_type=vs["panel_type"], package_shape=package_shape, contour_bbox_orig=contour_hint,
    )
    reg_telemetry = compute_region_telemetry(
        scaled_img, scale_factor=scale, surface_summary=surf_summary, local_calibration=local_cal,
    )

    final_blocks = []
    for b, u in zip(enriched_blocks, surf_updates):
        bd = b.model_dump()
        bd["panel_type"] = vs["panel_type"]
        bd["normalized_surface_coords"] = u["normalized_surface_coords"]
        final_blocks.append(bd)

    return {
        "imageId": vs["image_id"],
        "image_id": vs["image_id"],
        "panelType": vs["panel_type"],
        "panel_type": vs["panel_type"],
        "perceptualHash": quality["perceptual_hash"],
        "perceptual_hash": quality["perceptual_hash"],
        "imageDimensions": {"width": orig_w, "height": orig_h},
        "image_dimensions": {"width": orig_w, "height": orig_h},
        "quality": {
            "blurScore": quality["blur_score"],
            "blur_score": quality["blur_score"],
            "isBlurry": quality["is_blurry"],
            "is_blurry": quality["is_blurry"],
            "glarePercentage": quality["glare_percentage"],
            "glare_percentage": quality["glare_percentage"],
            "shadowPercentage": quality["shadow_percentage"],
            "shadow_percentage": quality["shadow_percentage"],
            "localContrastMean": illum_prom["mean_local_contrast"],
            "local_contrast_mean": illum_prom["mean_local_contrast"],
        },
        "surfaceMap": surf_summary,
        "surface_map": surf_summary,
        "localCalibration": to_local_calibration_summary_dict(local_cal),
        "local_calibration": to_local_calibration_summary_dict(local_cal),
        "fontCalibration": font_summary,
        "font_calibration": font_summary,
        "regionTelemetry": reg_telemetry,
        "region_telemetry": reg_telemetry,
        "illuminationProminence": illum_prom,
        "illumination_prominence": illum_prom,
        "textBlocks": final_blocks,
        "text_blocks": final_blocks,
        "ocrEngine": "rapidocr_ppocrv4",
    }


def main() -> None:
    t_total = time.perf_counter()
    engine = RapidOCREngine()
    scenarios, intrinsics, _ = _build_100_products_and_scenes()

    dataset_dir = REPO_ROOT / "datasets" / "packaged_products_100"
    samples_dir = dataset_dir / "sample_images"
    samples_dir.mkdir(parents=True, exist_ok=True)

    # Save manifest + 10 representative sample PNGs (one per challenge stratum)
    saved_strata: set[str] = set()
    manifest_items = []
    for sc in scenarios:
        manifest_items.append({
            "caseId": sc["case_id"],
            "category": sc["category"],
            "productName": sc["product_name"],
            "stratum": sc["stratum"],
            "packageShape": sc["package_shape"],
            "dimensions": sc["dimensions"],
            "gtPresent": sc["gt_present"],
            "gtMissing": sc["gt_missing"],
            "gtUnreadableInitial": sc["gt_unreadable_initial"],
            "gtNonCompliantRules": sc["gt_non_compliant_rules"],
            "gtAllPanelsCovered": sc["gt_all_panels_covered"],
        })
        if sc["stratum"] not in saved_strata:
            saved_strata.add(sc["stratum"])
            for vs in sc["view_specs"][:2]:
                out_png = samples_dir / f"{sc['case_id']}_{sc['stratum']}_{vs['panel_type'].lower()}.png"
                cv2.imwrite(str(out_png), vs["image"])

    (dataset_dir / "manifest.json").write_text(json.dumps({
        "datasetName": "packaged_products_100_ppocrv4",
        "totalProducts": len(scenarios),
        "ocrEngine": "RapidOCREngine_PP_OCRv4_ONNX",
        "cameraCalibration": {
            "rmsReprojectionErrorPx": intrinsics.get("rms_reprojection_error_px"),
            "distortionCoefficients": intrinsics.get("distortion_coefficients"),
            "cameraMatrix": intrinsics.get("camera_matrix"),
        },
        "strataCounts": dict(STRATA_SPEC),
        "products": manifest_items,
    }, indent=2), encoding="utf-8")

    # Cache calibrated and legacy-uncalibrated view payloads once (each product run through real PP-OCRv4)
    print(f"Running real RapidOCREngine across {len(scenarios)} diverse packaged products...", flush=True)
    cached_calibrated = []
    cached_legacy = []
    t_ocr0 = time.perf_counter()
    for sc in scenarios:
        cal_views = [
            _extract_view_once(vs, package_shape=sc["package_shape"], dims=sc["dimensions"], engine=engine, apply_local_cal=True, apply_intrinsics=True)
            for vs in sc["view_specs"]
        ]
        leg_views = [
            _extract_view_once(vs, package_shape=sc["package_shape"], dims=sc["dimensions"], engine=engine, apply_local_cal=False, apply_intrinsics=False)
            for vs in sc["view_specs"]
        ]
        for label, bucket_views, store in [("cal", cal_views, cached_calibrated), ("leg", leg_views, cached_legacy)]:
            reg = register_package_views(bucket_views) if len(bucket_views) > 1 else None
            if reg is not None:
                cov = estimate_surface_coverage(bucket_views, reg, package_shape=sc["package_shape"])
                reg["coverage"] = cov
                if cov.get("azimuth_coverage") is not None:
                    reg["azimuth_coverage"] = cov["azimuth_coverage"]
            store.append((sc, bucket_views, reg))
    ocr_elapsed_ms = (time.perf_counter() - t_ocr0) * 1000.0
    print(f"Real PP-OCRv4 extraction finished in {ocr_elapsed_ms / 1000.0:.2f}s", flush=True)

    # Evaluate all 8 ablation configurations through authentic Node.js compliance engine
    ablations: dict[str, Any] = {}
    for cfg_name in ALL_CONFIGS:
        flags = get_ablation_flags(cfg_name)
        src_list = cached_calibrated if flags["useLocalCalibration"] else cached_legacy
        node_cases = []
        for sc, views_payload, reg_summary in src_list:
            node_cases.append({
                "caseId": sc["case_id"],
                "inspectionId": f"b100-{cfg_name}-{sc['case_id']}",
                "packageShape": sc["package_shape"],
                "dimensions": sc["dimensions"],
                "views": views_payload,
                "registrationSummary": reg_summary,
                "captureBudget": 6,
                "capturesUsed": len(views_payload),
            })

        t_node = time.perf_counter()
        results = _invoke_node_eval_batch(node_cases, flags)
        node_ms = ((time.perf_counter() - t_node) * 1000.0) / max(1, len(results))

        records = []
        for (sc, views_payload, _), res in zip(src_list, results):
            records.append({
                "gt": sc,
                "result": res,
                "captures_used": len(views_payload),
                "elapsed_ms": (ocr_elapsed_ms / len(scenarios)) + node_ms,
                "final_gt_panels": set(sc["gt_covered_panels"]),
                "final_gt_all_covered": sc["gt_all_panels_covered"],
                "final_gt_distinct_views": sc["gt_distinct_views"],
                "final_gt_unreadable": set(sc["gt_unreadable_initial"]),
                "final_gt_uncaptured": set(),
            })
        metrics, per_cond = _compute_suite_metrics(records)

        # Also record per-stratum extraction F1 and calibration accuracy cleanly
        per_stratum: dict[str, dict[str, Any]] = {}
        for st_name, _ in STRATA_SPEC:
            st_recs = [r for r in records if r["gt"]["stratum"] == st_name]
            st_m, _ = _compute_suite_metrics(st_recs)
            per_stratum[st_name] = {
                "sampleCount": len(st_recs),
                "extractionF1": st_m.get("extractionF1"),
                "falseNonComplianceRate": st_m.get("falseNonComplianceRate"),
                "falseMissingDeclarationRate": st_m.get("falseMissingDeclarationRate"),
                "surfaceCoverageAccuracy": st_m.get("surfaceCoverageAccuracy"),
                "fontHeightMaeMm": st_m.get("fontHeightMaeMm"),
            }
        per_cond["byStratum"] = per_stratum
        ablations[cfg_name] = {
            "config": cfg_name,
            "ablationFlags": flags,
            "sampleCount": len(records),
            "status": "COMPLETED",
            "metrics": metrics,
            "perConditionMetrics": per_cond,
        }

    # Isolated Camera Intrinsics Ablation on the 10 lens-distorted wide-angle products
    lens_scs = [sc for sc in scenarios if sc["stratum"] == "lens_distorted_wide_angle"]
    rms_list_with = []
    rms_list_without = []
    plumb_with = []
    plumb_without = []
    for sc in lens_scs:
        img = sc["view_specs"][0]["image"]
        cal_with = calibrate_local_geometry(img, 1.0, package_height_cm=14.0, package_width_cm=12.0, package_shape="RECTANGULAR", camera_intrinsics=intrinsics)
        cal_without = calibrate_local_geometry(img, 1.0, package_height_cm=14.0, package_width_cm=12.0, package_shape="RECTANGULAR", camera_intrinsics=None)
        if cal_with.get("distortion_residual_px") is not None:
            rms_list_with.append(cal_with["distortion_residual_px"])
        if cal_without.get("distortion_residual_px") is not None:
            rms_list_without.append(cal_without["distortion_residual_px"])
        plumb_with.append(cal_with.get("plumbline_distortion_residual_px", 0.0))
        plumb_without.append(cal_without.get("plumbline_distortion_residual_px", 0.0))

    summary_payload = {
        "benchmarkName": "DIVERSE_100_PRODUCT_PACKAGING_BENCHMARK",
        "sampleCount": len(scenarios),
        "ocrEngineMode": "RAPIDOCR_ONNXRUNTIME_PP_OCRv4",
        "totalDurationSec": round(time.perf_counter() - t_total, 2),
        "cameraIntrinsicsStudy": {
            "wideAngleProductCount": len(lens_scs),
            "chessboardRmsReprojectionErrorPx": intrinsics.get("rms_reprojection_error_px"),
            "meanPlumblineResidualUncalibratedPx": round(float(np.mean(plumb_without)), 4) if plumb_without else None,
            "meanPlumblineResidualUndistortedPx": round(float(np.mean(plumb_with)), 4) if plumb_with else None,
            "meanHomographyResidualUncalibratedPx": round(float(np.mean(rms_list_without)), 4) if rms_list_without else None,
            "meanHomographyResidualUndistortedPx": round(float(np.mean(rms_list_with)), 4) if rms_list_with else None,
        },
        "ablations": ablations,
    }

    out_path = BENCHMARK_DIR / "results" / "benchmark_100_rapidocr.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary_payload, indent=2), encoding="utf-8")

    # Print concise summary table
    for cfg in ALL_CONFIGS:
        m = ablations[cfg]["metrics"]
        print(
            f"{cfg:30s} | F1={m['extractionF1']} | FNC={m['falseNonComplianceRate']} | "
            f"FMD={m['falseMissingDeclarationRate']} | MAE={m['fontHeightMaeMm']}mm | "
            f"IntCov={m['intervalCoverageRate']} | SurfCov={m['surfaceCoverageAccuracy']} | "
            f"DupSens={m['duplicateSensitivity']}",
            flush=True,
        )
    print(f"\nIntrinsics study: {json.dumps(summary_payload['cameraIntrinsicsStudy'])}", flush=True)
    print(f"Saved 100-product benchmark report to {out_path}", flush=True)


if __name__ == "__main__":
    main()
