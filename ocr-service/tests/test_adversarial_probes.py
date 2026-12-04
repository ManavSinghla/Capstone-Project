"""
test_adversarial_probes.py - Adversarial & boundary regression tests for OCR service:
  1. Extreme glare (>40% L>245), heavy Gaussian blur, low contrast, tiny glyphs,
     and 1x1 / 2x2 / grayscale / 4-channel RGBA PNG HTTP inputs
  2. Cylindrical curvature extremes (|phi| > 58 deg, missing/non-positive height_cm,
     degenerate silhouettes, out-of-bounds bbox scale lookup)
  3. Duplicate vs cropped/rotated near-duplicate vs genuinely distinct view registration
  4. PackageShape = OTHER without ArUco (no fabricated px/mm or mm, is_valid=False,
     qualitative guidance only)
  5. Multi-view glare artifact vs genuine low printed prominence separation
"""

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.engines.base import AbstractOCREngine
from app.main import app
from app.preprocessing.font_calibrator import calibrate_and_measure_fonts
from app.preprocessing.local_calibrator import (
    calibrate_local_geometry,
    lookup_local_scale_for_bbox,
)
from app.preprocessing.prominence_analyzer import analyze_illumination_prominence
from app.preprocessing.quality_checker import (
    assess_quality,
    compute_dhash,
    compute_region_telemetry,
)
from app.schemas.ocr_schemas import BoundingBox, TextBlock
from app.vision.capture_guidance import generate_capture_guidance
from app.vision.package_surface_mapper import map_package_surface
from app.vision.view_registration import compare_two_views, register_package_views


class _FreshMockEngine(AbstractOCREngine):
    """Non-mutating mock OCR engine returning fresh TextBlock copies per call."""

    def extract(self, image: np.ndarray) -> list[TextBlock]:
        return [
            TextBlock(
                id="probe-mrp",
                text="MRP Rs. 120.00 (Incl. of all taxes)",
                confidence=0.98,
                bounding_box=BoundingBox(x_min=40, y_min=80, x_max=220, y_max=110),
                estimated_font_height_px=24.0,
            ),
            TextBlock(
                id="probe-qty",
                text="Net Wt: 200 g",
                confidence=0.96,
                bounding_box=BoundingBox(x_min=40, y_min=40, x_max=180, y_max=70),
                estimated_font_height_px=20.0,
            ),
        ]


def test_extreme_glare_blur_low_contrast_and_tiny_glyph_telemetry():
    # Extreme glare: L > 245 covering 50% of image
    glare_img = np.ones((400, 400, 3), dtype=np.uint8) * 180
    cv2.putText(glare_img, "MRP Rs. 99.00", (40, 220), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (20, 20, 20), 2)
    glare_img[0:200, 0:400] = (253, 253, 253)
    q_glare = assess_quality(glare_img)
    assert q_glare["glare_percentage"] >= 40.0

    mrp_blk = TextBlock(
        id="b1",
        text="MRP Rs. 99.00",
        confidence=0.6,
        bounding_box=BoundingBox(x_min=35, y_min=190, x_max=260, y_max=235),
        ml_prediction="MRP",
        ml_confidence=0.95,
    )
    prom_glare = analyze_illumination_prominence(glare_img, 1.0, [mrp_blk], blur_score=q_glare["blur_score"])
    assert prom_glare["risk_indicators"]["glareAffected"] is True
    assert prom_glare["risk_indicators"]["lowPrintedProminence"] is False
    assert prom_glare["risk_indicators"]["advisoryOnly"] is True

    # Heavy Gaussian blur
    sharp = np.ones((400, 400, 3), dtype=np.uint8) * 230
    cv2.rectangle(sharp, (40, 40), (360, 360), (20, 20, 20), 3)
    cv2.putText(sharp, "MRP Rs. 50.00", (70, 200), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (10, 10, 10), 2)
    blurred = cv2.GaussianBlur(sharp, (31, 31), 10.0)
    q_blur = assess_quality(blurred)
    assert q_blur["is_blurry"] is True
    assert q_blur["blur_score"] < 10.0
    prom_blur = analyze_illumination_prominence(blurred, 1.0, [mrp_blk], blur_score=q_blur["blur_score"])
    assert prom_blur["risk_indicators"]["poorImageResolution"] is True
    assert prom_blur["risk_indicators"]["uncertainVisualEvidence"] is True

    # Low contrast + dense tiny glyphs (fine_text_edge_density)
    tiny_img = np.ones((400, 400, 3), dtype=np.uint8) * 200
    cv2.putText(tiny_img, "MRP Rs. 20", (50, 80), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (188, 188, 188), 1)
    for y in range(308, 395, 7):
        cv2.putText(tiny_img, "0123456789abc", (302, y), cv2.FONT_HERSHEY_SIMPLEX, 0.25, (10, 10, 10), 1)
    tel = compute_region_telemetry(tiny_img, 1.0)
    assert len(tel) == 16
    low_cell = next(c for c in tel if c["row"] == 0 and c["col"] == 0)
    fine_cell = next(c for c in tel if c["row"] == 3 and c["col"] == 3)
    assert low_cell["contrast_score"] < 0.05
    assert fine_cell["fine_text_edge_density"] >= 0.035


def test_http_endpoints_handle_1x1_tiny_grayscale_and_rgba_pngs():
    app.state.ocr_engine = _FreshMockEngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    variants = [
        ("1x1_bgr.png", np.full((1, 1, 3), 128, dtype=np.uint8)),
        ("2x2_bgr.png", np.full((2, 2, 3), 200, dtype=np.uint8)),
        ("1x1_gray.png", np.full((1, 1), 128, dtype=np.uint8)),
        ("100x100_gray.png", np.full((100, 100), 180, dtype=np.uint8)),
        ("100x100_rgba.png", np.full((100, 100, 4), 200, dtype=np.uint8)),
    ]
    for filename, arr in variants:
        ok, buf = cv2.imencode(".png", arr)
        assert ok
        r_ocr = client.post(
            "/api/v1/ocr/process-image",
            files={"file": (filename, buf.tobytes(), "image/png")},
            data={"panel_type": "PDP"},
        )
        assert r_ocr.status_code == 200, f"{filename} failed process-image: {r_ocr.text}"
        body = r_ocr.json()
        assert len(body["region_telemetry"]) == 16
        assert body["local_calibration"]["method"] == "UNCALIBRATED"

        r_cal = client.post(
            "/api/v1/ocr/calibrate-and-rectify",
            files={"file": (filename, buf.tobytes(), "image/png")},
            data={"package_shape": "RECTANGULAR", "package_height_cm": "15", "package_width_cm": "10"},
        )
        assert r_cal.status_code == 200, f"{filename} failed calibrate-and-rectify: {r_cal.text}"
        assert r_cal.json()["local_calibration"]["is_valid"] is False


def test_cylindrical_missing_height_degenerate_silhouettes_and_limb_rejection():
    cyl_img = np.ones((560, 460, 3), dtype=np.uint8) * 245
    cv2.rectangle(cyl_img, (110, 60), (350, 460), (35, 35, 35), -1)
    cv2.rectangle(cyl_img, (116, 66), (344, 454), (220, 220, 220), -1)

    for bad_h in (None, 0.0, -10.0):
        cal_bad = calibrate_local_geometry(
            cyl_img, 1.0, package_height_cm=bad_h, package_width_cm=8.0, package_shape="CYLINDRICAL"
        )
        assert cal_bad["method"] == "UNCALIBRATED"
        assert cal_bad["is_calibrated"] is False
        assert cal_bad["is_valid"] is False
        assert cal_bad["global_px_per_mm"] is None

    # Thin sliver silhouette (<18% area / <16px width) and L-shaped non-rectangular silhouette
    sliver = np.ones((500, 400, 3), dtype=np.uint8) * 245
    cv2.rectangle(sliver, (195, 20), (205, 480), (20, 20, 20), -1)
    assert calibrate_local_geometry(sliver, 1.0, package_height_cm=20.0, package_shape="CYLINDRICAL")["method"] == "UNCALIBRATED"

    l_shape = np.ones((400, 400, 3), dtype=np.uint8) * 245
    pts = np.array([[50, 50], [350, 50], [350, 120], [120, 120], [120, 350], [50, 350]], dtype=np.int32)
    cv2.fillPoly(l_shape, [pts], (20, 20, 20))
    assert calibrate_local_geometry(l_shape, 1.0, package_height_cm=20.0, package_shape="CYLINDRICAL")["method"] == "UNCALIBRATED"

    # Valid cylinder: |phi| > 58 deg limb cells invalid, center valid, out-of-bounds clamped to limb -> invalid
    cal_ok = calibrate_local_geometry(cyl_img, 1.0, package_height_cm=20.0, package_shape="CYLINDRICAL")
    assert cal_ok["method"] == "CYLINDRICAL_RECTIFICATION"
    assert lookup_local_scale_for_bbox(cal_ok, {"x_min": 112, "y_min": 200, "x_max": 145, "y_max": 230}, 460, 560) == (None, False)
    assert lookup_local_scale_for_bbox(cal_ok, {"x_min": 315, "y_min": 200, "x_max": 348, "y_max": 230}, 460, 560) == (None, False)
    center_scale, center_valid = lookup_local_scale_for_bbox(cal_ok, {"x_min": 200, "y_min": 200, "x_max": 260, "y_max": 230}, 460, 560)
    assert center_valid is True and center_scale is not None and center_scale > 0


def test_view_registration_duplicate_cropped_rotated_vs_distinct_panels():
    img_pdp = np.ones((400, 320, 3), dtype=np.uint8) * 240
    cv2.rectangle(img_pdp, (20, 20), (300, 380), (20, 20, 20), 3)
    cv2.putText(img_pdp, "ACME BISCUITS", (40, 90), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (15, 15, 15), 2)
    cv2.putText(img_pdp, "Net Wt: 200 g", (40, 150), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (15, 15, 15), 2)
    cv2.putText(img_pdp, "MRP Rs. 50.00", (40, 210), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (15, 15, 15), 2)
    cv2.circle(img_pdp, (230, 310), 32, (55, 55, 55), 2)
    cv2.line(img_pdp, (40, 270), (150, 350), (30, 30, 30), 2)

    img_crop = img_pdp[30:370, 24:296].copy()
    rot_m = cv2.getRotationMatrix2D((160, 200), 15.0, 1.0)
    img_rot15 = cv2.warpAffine(img_pdp, rot_m, (320, 400), borderValue=(240, 240, 240))

    img_back = np.ones((400, 320, 3), dtype=np.uint8) * 215
    for row_i in range(8):
        cv2.line(img_back, (30, 40 + row_i * 42), (290, 40 + row_i * 42), (60, 60, 60), 1)
    cv2.putText(img_back, "Mfg by: Zenith Foods", (35, 75), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (10, 10, 10), 2)
    cv2.putText(img_back, "Country of Origin: India", (35, 245), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (10, 10, 10), 2)

    pdp_texts = ["ACME BISCUITS", "Net Wt: 200 g", "MRP Rs. 50.00"]
    pdp_bbs = [
        {"x_min": 38, "y_min": 65, "x_max": 230, "y_max": 100},
        {"x_min": 38, "y_min": 125, "x_max": 210, "y_max": 160},
        {"x_min": 38, "y_min": 185, "x_max": 220, "y_max": 220},
    ]

    def _view(vid, pt, img, texts, bbs):
        blks = [TextBlock(id=f"{vid}-{i}", text=t, confidence=0.95, bounding_box=BoundingBox(**bb)) for i, (t, bb) in enumerate(zip(texts, bbs))]
        upd, smap = map_package_surface(img, 1.0, blks, declared_panel_type=pt)
        q = assess_quality(img)
        return {
            "image_id": vid,
            "panel_type": pt,
            "quality": q,
            "perceptual_hash": q["perceptual_hash"],
            "image_dimensions": {"width": img.shape[1], "height": img.shape[0]},
            "surface_map": smap,
            "text_blocks": [{"text": t, "bounding_box": bb, **u} for t, bb, u in zip(texts, bbs, upd)],
        }

    v_orig = _view("orig", "PDP", img_pdp, pdp_texts, pdp_bbs)
    v_ident = _view("ident", "PDP", img_pdp.copy(), pdp_texts, pdp_bbs)
    v_crop = _view("crop", "PDP", img_crop, pdp_texts, [
        {"x_min": 14, "y_min": 35, "x_max": 206, "y_max": 70},
        {"x_min": 14, "y_min": 95, "x_max": 186, "y_max": 130},
        {"x_min": 14, "y_min": 155, "x_max": 196, "y_max": 190},
    ])
    v_rot15 = _view("rot15", "PDP", img_rot15, pdp_texts, pdp_bbs)
    v_back = _view("back", "BACK", img_back, ["Mfg by: Zenith Foods", "Country of Origin: India"], [
        {"x_min": 35, "y_min": 55, "x_max": 250, "y_max": 85},
        {"x_min": 35, "y_min": 225, "x_max": 260, "y_max": 255},
    ])

    assert compare_two_views(v_orig, v_ident)["relationship"] == "SAME_SURFACE_DUPLICATE"
    assert compare_two_views(v_orig, v_crop)["relationship"] == "SAME_SURFACE_DUPLICATE"
    assert compare_two_views(v_orig, v_rot15)["relationship"] == "SAME_SURFACE_DUPLICATE"
    assert compare_two_views(v_orig, v_back)["relationship"] == "DISTINCT_SURFACE"


def test_other_shape_without_aruco_never_fabricates_scale_and_emits_qualitative_guidance():
    img = np.ones((400, 400, 3), dtype=np.uint8) * 245
    cv2.rectangle(img, (60, 50), (340, 350), (30, 30, 30), 4)
    cv2.putText(img, "MRP Rs. 120.00", (90, 210), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (10, 10, 10), 2)

    cal = calibrate_local_geometry(img, 1.0, package_height_cm=15.0, package_width_cm=10.0, package_shape="OTHER")
    assert cal["method"] == "UNCALIBRATED"
    assert cal["is_calibrated"] is False
    assert cal["is_valid"] is False
    assert cal["global_px_per_mm"] is None
    assert cal["local_px_per_mm_grid"] is None

    blk = TextBlock(id="b1", text="MRP Rs. 120.00", confidence=0.95, bounding_box=BoundingBox(x_min=85, y_min=185, x_max=280, y_max=220))
    upd, f_sum = calibrate_and_measure_fonts(img, 1.0, [blk], package_height_cm=15.0, package_width_cm=10.0, package_shape="OTHER", local_calibration=cal)
    assert f_sum["is_calibrated"] is False
    assert f_sum["pixels_per_mm"] is None
    assert f_sum["min_statutory_font_mm"] is None
    assert upd[0]["measured_font_height_mm"] is None

    guidance = generate_capture_guidance(
        {"covered_panels": ["PDP"], "missing_required_panels": ["BACK"]},
        [{"image_id": "v1", "panel_type": "PDP", "local_calibration": cal}],
        ["mrp"],
    )
    assert guidance["geometry_guidance_type"] == "QUALITATIVE"
    assert guidance["numerical_pose_hint"] is None


def test_multiview_glare_vs_low_printed_prominence_differential():
    crisp = np.ones((400, 400, 3), dtype=np.uint8) * 238
    cv2.putText(crisp, "BRAND HERO", (50, 80), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (15, 15, 15), 3)
    cv2.putText(crisp, "MRP Rs. 50.00", (50, 220), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (15, 15, 15), 2)
    glared = crisp.copy()
    glared[160:340, 20:380] = (254, 254, 254)

    blks = [
        TextBlock(id="h", text="BRAND HERO", confidence=0.98, bounding_box=BoundingBox(x_min=45, y_min=45, x_max=300, y_max=95), estimated_font_height_px=34.0, ml_prediction="OTHER_NOISE", ml_confidence=0.9),
        TextBlock(id="m", text="MRP Rs. 50.00", confidence=0.70, bounding_box=BoundingBox(x_min=45, y_min=190, x_max=280, y_max=235), estimated_font_height_px=22.0, measured_font_height_mm=2.2, ml_prediction="MRP", ml_confidence=0.95),
    ]
    prom_g = analyze_illumination_prominence(glared, 1.0, blks, local_calibration={"is_calibrated": True, "is_valid": True, "global_px_per_mm": 10.0}, blur_score=160.0)
    prom_c = analyze_illumination_prominence(crisp, 1.0, blks, local_calibration={"is_calibrated": True, "is_valid": True, "global_px_per_mm": 10.0}, blur_score=160.0)
    _, smap_g = map_package_surface(glared, 1.0, blks, "PDP")
    _, smap_c = map_package_surface(crisp, 1.0, blks, "PDP")

    reg = register_package_views([
        {"image_id": "v_glare", "panel_type": "PDP", "perceptual_hash": compute_dhash(glared), "quality": assess_quality(glared), "surface_map": smap_g, "illumination_prominence": prom_g, "text_blocks": []},
        {"image_id": "v_crisp", "panel_type": "PDP", "perceptual_hash": compute_dhash(crisp), "quality": assess_quality(crisp), "surface_map": smap_c, "illumination_prominence": prom_c, "text_blocks": []},
    ])
    mvp = reg["multi_view_prominence"]
    assert mvp["advisory_only"] is True
    assert "v_glare" in mvp["glare_artifact_views"]
    assert "v_crisp" not in mvp["glare_artifact_views"]
    assert mvp["low_printed_prominence_blocks"] == []

    # Now two clean views with genuinely faint MRP print
    faint = np.ones((400, 400, 3), dtype=np.uint8) * 210
    cv2.putText(faint, "BRAND HERO", (50, 80), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (15, 15, 15), 3)
    cv2.putText(faint, "MRP Rs. 50.00", (50, 220), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (197, 197, 197), 1)
    blks_faint = [blks[0], blks[1].model_copy(update={"estimated_font_height_px": 10.0, "measured_font_height_mm": 1.0})]
    prom_f = analyze_illumination_prominence(faint, 1.0, blks_faint, local_calibration={"is_calibrated": True, "is_valid": True, "global_px_per_mm": 10.0}, blur_score=160.0)
    _, smap_f = map_package_surface(faint, 1.0, blks_faint, "PDP")
    reg_f = register_package_views([
        {"image_id": "v_f1", "panel_type": "PDP", "perceptual_hash": compute_dhash(faint), "quality": assess_quality(faint), "surface_map": smap_f, "illumination_prominence": prom_f, "text_blocks": []},
        {"image_id": "v_f2", "panel_type": "PDP", "perceptual_hash": compute_dhash(faint), "quality": assess_quality(faint), "surface_map": smap_f, "illumination_prominence": prom_f, "text_blocks": []},
    ])
    mvp_f = reg_f["multi_view_prominence"]
    assert mvp_f["glare_artifact_views"] == []
    assert any(b.get("predicted_field") == "MRP" for b in mvp_f["low_printed_prominence_blocks"])
