"""
test_prominence_and_registration.py - Tests for:
  - 64-bit dHash & Hamming distance
  - 4x4 RegionTelemetry (blur, glare, shadow, contrast, fine_text_edge_density)
  - Illumination-normalized visual prominence & 6 separated advisory risk indicators
  - Multi-view lighting comparison (glare artifact vs low printed prominence)
  - ORB+RANSAC+dHash registration transforms & correlation group clustering
  - Guidance numerical vs qualitative gating on localCalibration.isValid
  - Extended /process-image and /reconcile-views HTTP contracts
"""

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.engines.mock_engine import MockOCREngine
from app.main import app
from app.preprocessing.prominence_analyzer import analyze_illumination_prominence
from app.preprocessing.quality_checker import (
    compute_dhash,
    compute_region_telemetry,
    hamming_distance_dhash,
)
from app.schemas.ocr_schemas import BoundingBox, TextBlock
from app.vision import (
    estimate_surface_coverage,
    generate_capture_guidance,
    map_package_surface,
    register_package_views,
)


def _make_textured_card(label: str, shift_x: int = 0) -> np.ndarray:
    img = np.ones((400, 320, 3), dtype=np.uint8) * 238
    cv2.rectangle(img, (25 + shift_x, 25), (295 + shift_x, 375), (25, 25, 25), 3)
    cv2.putText(img, label, (48 + shift_x, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (15, 15, 15), 2)
    cv2.putText(img, "MRP Rs. 50.00", (48 + shift_x, 185), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (10, 10, 10), 2)
    cv2.circle(img, (220 + shift_x, 290), 34, (55, 55, 55), 2)
    cv2.line(img, (50 + shift_x, 250), (150 + shift_x, 330), (30, 30, 30), 2)
    return img


def test_dhash_and_region_telemetry_metrics():
    img_a = _make_textured_card("BISCUIT")
    img_b = _make_textured_card("BISCUIT", shift_x=2)
    img_c = np.zeros((400, 320, 3), dtype=np.uint8)
    cv2.circle(img_c, (160, 200), 90, (220, 220, 220), -1)

    h_a = compute_dhash(img_a)
    h_b = compute_dhash(img_b)
    h_c = compute_dhash(img_c)

    assert len(h_a) == 16
    assert hamming_distance_dhash(h_a, h_a) == 0
    assert hamming_distance_dhash(h_a, h_b) <= 8
    assert hamming_distance_dhash(h_a, h_c) > 10

    # Inject specular glare in top-left and deep shadow in bottom-right
    telemetry_img = img_a.copy()
    telemetry_img[0:100, 0:80] = (252, 252, 252)
    telemetry_img[300:400, 240:320] = (12, 12, 12)
    # Add fine dense print in cell (1, 1)
    for dy in range(110, 185, 8):
        cv2.putText(telemetry_img, "abc123xyz", (85, dy), cv2.FONT_HERSHEY_SIMPLEX, 0.3, (10, 10, 10), 1)

    cells = compute_region_telemetry(telemetry_img, 1.0, None, None)
    assert len(cells) == 16
    top_left = next(c for c in cells if c["row"] == 0 and c["col"] == 0)
    bot_right = next(c for c in cells if c["row"] == 3 and c["col"] == 3)
    fine_cell = next(c for c in cells if c["row"] == 1 and c["col"] == 1)

    assert top_left["glare_ratio"] >= 0.85
    assert bot_right["shadow_ratio"] >= 0.85
    assert fine_cell["fine_text_edge_density"] >= 0.035


def test_glare_vs_low_printed_prominence_separation():
    # Image 1: Clear high-contrast printed text except one glare hotspot covering MRP
    glare_img = np.ones((400, 400, 3), dtype=np.uint8) * 235
    cv2.putText(glare_img, "BRAND HERO", (60, 80), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (15, 15, 15), 3)
    cv2.putText(glare_img, "MRP Rs. 50.00", (60, 220), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (15, 15, 15), 2)
    glare_img[180:250, 50:290] = (252, 252, 252)  # Specular glare wipes out MRP region

    blocks = [
        TextBlock(
            id="hero",
            text="BRAND HERO",
            confidence=0.98,
            bounding_box=BoundingBox(x_min=55, y_min=45, x_max=320, y_max=95),
            estimated_font_height_px=38.0,
            ml_prediction="OTHER_NOISE",
            ml_confidence=0.9,
        ),
        TextBlock(
            id="mrp",
            text="MRP Rs. 50.00",
            confidence=0.65,
            bounding_box=BoundingBox(x_min=55, y_min=185, x_max=280, y_max=240),
            estimated_font_height_px=20.0,
            measured_font_height_mm=2.0,
            ml_prediction="MRP",
            ml_confidence=0.95,
        ),
    ]
    prom_glare = analyze_illumination_prominence(
        glare_img, 1.0, blocks, local_calibration={"is_calibrated": True, "is_valid": True, "global_px_per_mm": 10.0}, blur_score=160.0
    )
    ri_glare = prom_glare["risk_indicators"]
    assert ri_glare["advisoryOnly"] is True
    assert ri_glare["intentionalDeceptionClassified"] is False
    assert ri_glare["glareAffected"] is True
    assert ri_glare["uncertainVisualEvidence"] is True
    assert ri_glare["lowPrintedProminence"] is False

    # Image 2: Clean even lighting, but MRP is printed with ultra-low faint grey contrast
    low_contrast_img = np.ones((400, 400, 3), dtype=np.uint8) * 210
    cv2.putText(low_contrast_img, "BRAND HERO", (60, 80), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (15, 15, 15), 3)
    cv2.putText(low_contrast_img, "MRP Rs. 50.00", (60, 220), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (196, 196, 196), 1)
    blocks_low = [
        blocks[0],
        blocks[1].model_copy(update={"estimated_font_height_px": 10.0, "measured_font_height_mm": 1.0}),
    ]
    prom_low = analyze_illumination_prominence(
        low_contrast_img, 1.0, blocks_low, local_calibration={"is_calibrated": True, "is_valid": True, "global_px_per_mm": 10.0}, blur_score=160.0
    )
    ri_low = prom_low["risk_indicators"]
    assert ri_low["advisoryOnly"] is True
    assert ri_low["glareAffected"] is False
    assert ri_low["lowPrintedProminence"] is True
    assert ri_low["insufficientCharacterHeight"] is True


def test_duplicate_orb_ransac_dhash_clustering_and_multi_view_lighting():
    img_front = _make_textured_card("FRONT PDP")
    img_dup = _make_textured_card("FRONT PDP", shift_x=2)
    img_back = np.ones((400, 320, 3), dtype=np.uint8) * 230
    cv2.putText(img_back, "Mfg by: Acme Pvt Ltd", (30, 120), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (10, 10, 10), 2)
    cv2.putText(img_back, "Customer Care: 18001122", (30, 240), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (10, 10, 10), 2)

    b_front = TextBlock(id="f1", text="MRP Rs. 50.00", confidence=0.98, bounding_box=BoundingBox(x_min=48, y_min=160, x_max=230, y_max=195))
    b_back = TextBlock(id="b1", text="Mfg by: Acme Pvt Ltd", confidence=0.96, bounding_box=BoundingBox(x_min=30, y_min=95, x_max=280, y_max=130))

    upd_f1, smap_f1 = map_package_surface(img_front, 1.0, [b_front], declared_panel_type="PDP")
    upd_f2, smap_f2 = map_package_surface(img_dup, 1.0, [b_front], declared_panel_type="PDP")
    upd_bk, smap_bk = map_package_surface(img_back, 1.0, [b_back], declared_panel_type="BACK")

    views = [
        {
            "image_id": "v_front_glare",
            "panel_type": "PDP",
            "quality": {"blur_score": 190.0, "glare_percentage": 22.0},
            "perceptual_hash": compute_dhash(img_front),
            "surface_map": smap_f1,
            "text_blocks": [{"text": "MRP Rs. 50.00", **upd_f1[0]}],
            "illumination_prominence": {
                "illumination_normalized": True,
                "glare_percentage": 22.0,
                "shadow_percentage": 0.0,
                "mean_local_contrast": 0.28,
                "per_block_contrast": [{"predicted_field": "MRP", "local_contrast": 0.20, "glare_ratio": 0.45, "shadow_ratio": 0.0}],
                "risk_indicators": {"advisoryOnly": True, "glareAffected": True},
            },
        },
        {
            "image_id": "v_front_clean",
            "panel_type": "PDP",
            "quality": {"blur_score": 210.0, "glare_percentage": 1.0},
            "perceptual_hash": compute_dhash(img_dup),
            "surface_map": smap_f2,
            "text_blocks": [{"text": "MRP Rs. 50.00", **upd_f2[0]}],
            "illumination_prominence": {
                "illumination_normalized": True,
                "glare_percentage": 1.0,
                "shadow_percentage": 0.0,
                "mean_local_contrast": 0.65,
                "per_block_contrast": [{"predicted_field": "MRP", "local_contrast": 0.68, "glare_ratio": 0.0, "shadow_ratio": 0.0}],
                "risk_indicators": {"advisoryOnly": True, "glareAffected": False},
            },
        },
        {
            "image_id": "v_back",
            "panel_type": "BACK",
            "quality": {"blur_score": 185.0, "glare_percentage": 1.5},
            "perceptual_hash": compute_dhash(img_back),
            "surface_map": smap_bk,
            "text_blocks": [{"text": "Mfg by: Acme Pvt Ltd", **upd_bk[0]}],
        },
    ]

    reg = register_package_views(views)
    assert "v_front_glare" in reg["duplicate_view_ids"]
    assert reg["effective_distinct_views"] == 2
    assert len(reg["correlation_groups"]) == 2
    assert any(set(g["view_ids"]) == {"v_front_glare", "v_front_clean"} for g in reg["correlation_groups"])
    assert len(reg["registration_transforms"]) == 3

    mvp = reg["multi_view_prominence"]
    assert mvp["advisory_only"] is True
    assert "v_front_glare" in mvp["glare_artifact_views"]
    assert "v_front_clean" not in mvp["glare_artifact_views"]


def test_guidance_respects_local_calibration_validity():
    cov = {
        "covered_panels": ["PDP"],
        "missing_required_panels": ["BACK"],
        "coverage_ratio": 0.5,
        "all_required_surfaces_covered": False,
        "surfaces": [],
    }
    uncal_views = [
        {
            "image_id": "v1",
            "panel_type": "PDP",
            "quality": {"blur_score": 150.0, "glare_percentage": 2.0},
            "local_calibration": {"method": "UNCALIBRATED", "is_calibrated": False, "is_valid": False},
        }
    ]
    g_uncal = generate_capture_guidance(cov, uncal_views, ["mrp"])
    assert g_uncal["geometry_guidance_type"] == "QUALITATIVE"
    assert g_uncal["numerical_pose_hint"] is None

    cal_views = [
        {
            "image_id": "v1",
            "panel_type": "PDP",
            "quality": {"blur_score": 150.0, "glare_percentage": 2.0},
            "surface_map": {"perspective_skew_deg": 12.0},
            "local_calibration": {"method": "ARUCO_MARKER", "is_calibrated": True, "is_valid": True, "global_px_per_mm": 8.0},
        }
    ]
    g_cal = generate_capture_guidance(cov, cal_views, ["mrp"])
    assert g_cal["geometry_guidance_type"] == "NUMERICAL"
    assert g_cal["numerical_pose_hint"] is not None
    assert "tilt_deg" in g_cal["numerical_pose_hint"]
    assert "distance_delta_cm" in g_cal["numerical_pose_hint"]


def test_process_image_and_reconcile_views_return_m2_telemetry():
    app.state.ocr_engine = MockOCREngine()
    app.state.engine_name = "mock"
    app.state.is_mock = True
    client = TestClient(app)

    img = _make_textured_card("PACK")
    _, buf = cv2.imencode(".jpg", img)
    ocr_resp = client.post(
        "/api/v1/ocr/process-image",
        files={"file": ("pdp.jpg", buf.tobytes(), "image/jpeg")},
        data={"panel_type": "PDP"},
    )
    assert ocr_resp.status_code == 200
    body = ocr_resp.json()
    assert isinstance(body["perceptual_hash"], str) and len(body["perceptual_hash"]) == 16
    assert len(body["region_telemetry"]) == 16
    assert body["local_calibration"]["method"] == "UNCALIBRATED"
    assert body["illumination_prominence"]["illumination_normalized"] is True
    assert body["illumination_prominence"]["risk_indicators"]["advisoryOnly"] is True

    rec_resp = client.post(
        "/api/v1/ocr/reconcile-views",
        json={
            "package_shape": "RECTANGULAR",
            "views": [
                {
                    "image_id": "v1",
                    "panel_type": "PDP",
                    "perceptual_hash": body["perceptual_hash"],
                    "local_calibration": body["local_calibration"],
                    "illumination_prominence": body["illumination_prominence"],
                    "surface_map": body["surface_map"],
                    "text_blocks": body["text_blocks"],
                    "blur_score": body["image_metadata"]["blur_score"],
                    "glare_percentage": body["image_metadata"]["glare_percentage"],
                },
                {
                    "image_id": "v2",
                    "panel_type": "PDP",
                    "perceptual_hash": body["perceptual_hash"],
                    "local_calibration": body["local_calibration"],
                    "illumination_prominence": body["illumination_prominence"],
                    "surface_map": body["surface_map"],
                    "text_blocks": body["text_blocks"],
                    "blur_score": body["image_metadata"]["blur_score"],
                    "glare_percentage": body["image_metadata"]["glare_percentage"],
                },
            ],
            "detected_fields": ["mrp"],
        },
    )
    assert rec_resp.status_code == 200
    rec = rec_resp.json()
    assert len(rec["registration_transforms"]) == 1
    assert len(rec["correlation_groups"]) == 1
    assert rec["multi_view_prominence"]["advisory_only"] is True
