"""
test_preprocessing.py - Unit tests for image preprocessing and quality assessment

Tests blur calculation, glare estimation, CLAHE contrast enhancement,
deskewing, and adaptive binarization using synthetic OpenCV image buffers.
"""

import cv2
import numpy as np
from app.preprocessing.quality_checker import (
    compute_blur_score,
    compute_glare_percentage,
    assess_quality,
    BLUR_THRESHOLD,
)
from app.preprocessing.image_cleaner import (
    to_grayscale,
    apply_clahe,
    denoise,
    adaptive_threshold,
    deskew,
    preprocess,
    preprocess_color_ocr,
)


def make_sharp_image() -> np.ndarray:
    """Creates a high-contrast synthetic image with sharp geometric edges."""
    img = np.zeros((200, 200, 3), dtype=np.uint8)
    # Add high-contrast white rectangles and text
    cv2.rectangle(img, (20, 20), (180, 80), (255, 255, 255), -1)
    cv2.putText(img, "TEST MRP", (30, 60), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    return img


def make_blurry_image() -> np.ndarray:
    """Creates an intentionally blurred image using heavy Gaussian blur."""
    sharp = make_sharp_image()
    return cv2.GaussianBlur(sharp, (31, 31), 0)


def make_glare_image() -> np.ndarray:
    """Creates an image with high percentage of saturated white glare pixels."""
    img = np.full((100, 100, 3), 250, dtype=np.uint8)
    return img


def test_quality_checker_detects_sharp_vs_blurry():
    sharp = make_sharp_image()
    blurry = make_blurry_image()

    score_sharp = compute_blur_score(sharp)
    score_blurry = compute_blur_score(blurry)

    assert score_sharp > score_blurry
    assert score_sharp >= BLUR_THRESHOLD

    report_sharp = assess_quality(sharp)
    assert report_sharp["is_blurry"] is False

    report_blurry = assess_quality(blurry)
    assert report_blurry["is_blurry"] is True
    assert report_blurry["blur_score"] < BLUR_THRESHOLD


def test_quality_checker_detects_glare():
    glare = make_glare_image()
    pct = compute_glare_percentage(glare)
    assert pct >= 95.0

    dark = np.zeros((100, 100, 3), dtype=np.uint8)
    assert compute_glare_percentage(dark) == 0.0


def test_to_grayscale():
    bgr = np.zeros((50, 50, 3), dtype=np.uint8)
    gray = to_grayscale(bgr)
    assert len(gray.shape) == 2

    # Idempotent on already grayscale
    assert to_grayscale(gray).shape == (50, 50)


def test_clahe_enhances_contrast():
    gray = np.full((100, 100), 128, dtype=np.uint8)
    # Put low contrast gradient
    gray[20:80, 20:80] = 135
    clahe_out = apply_clahe(gray)
    assert clahe_out.shape == gray.shape
    # CLAHE spreads the histogram
    assert clahe_out.max() > 135 or clahe_out.min() < 128


def test_denoise_preserves_shape():
    img = make_sharp_image()
    gray = to_grayscale(img)
    denoised = denoise(gray)
    assert denoised.shape == gray.shape


def test_adaptive_threshold_binarizes():
    img = make_sharp_image()
    gray = to_grayscale(img)
    binarized = adaptive_threshold(gray)
    unique_vals = set(np.unique(binarized))
    # Binarized should only contain 0 and 255
    assert unique_vals.issubset({0, 255})


def test_preprocess_pipeline():
    img = make_sharp_image()

    # Default: contrast enhanced grayscale
    out_default = preprocess(img, binarize=False)
    assert len(out_default.shape) == 2
    assert out_default.shape[:2] == img.shape[:2]

    # Binarized option
    out_bin = preprocess(img, binarize=True)
    assert set(np.unique(out_bin)).issubset({0, 255})


def test_deskew_preserves_horizontal_wide_label_without_90deg_rotation():
    """Regression test: wide white-background labels must not be rotated 90 degrees."""
    img = np.full((200, 500, 3), 255, dtype=np.uint8)
    cv2.putText(img, "MRP Rs. 50.00 (Incl. of all taxes)", (20, 100), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    out = deskew(img)
    assert out.shape == img.shape
    # Horizontal band around y=100 must still contain dark text pixels across x=[20..450]
    row_min = out[80:120, 20:450].min()
    assert row_min < 50
    # Top/bottom bands must remain white (text wasn't rotated vertically)
    assert out[10:40, 200:300].min() > 200


def test_preprocess_color_ocr_preserves_channels_and_upscales():
    img = make_sharp_image()
    out, up = preprocess_color_ocr(img, enhance_resolution=False)
    assert len(out.shape) == 3
    assert out.shape[2] == 3
    assert up == 1.0

    out_hi, up_hi = preprocess_color_ocr(img, enhance_resolution=True)
    assert up_hi > 1.0
    assert out_hi.shape[0] > img.shape[0]
    assert out_hi.shape[2] == 3


def test_extract_rotated_vertical_blocks_recovers_white_band_mrp_and_dates():
    """Verify 90-degree rotated vertical white-stamped strip OCR recovery."""
    import PIL.Image as PilImage
    import PIL.ImageDraw as PilDraw
    import PIL.ImageFont as PilFont
    from app.engines.rapid_engine import RapidOCREngine
    from app.engines.multiorient_hindi_ocr import extract_rotated_vertical_blocks

    bg = np.full((620, 480, 3), (30, 30, 150), dtype=np.uint8)
    pil = PilImage.fromarray(cv2.cvtColor(bg, cv2.COLOR_BGR2RGB))

    strip = PilImage.new("RGB", (460, 130), (242, 242, 240))
    sdraw = PilDraw.Draw(strip)
    font = PilFont.load_default()
    sdraw.text((16, 20), "MRP Rs. 64.00", font=font, fill=(25, 25, 25))
    sdraw.text((16, 55), "OCT. 2025", font=font, fill=(35, 35, 35))
    sdraw.text((220, 20), "EXPIRY DATE SEPT. 2027", font=font, fill=(25, 25, 25))
    pil.paste(strip.rotate(90, expand=True), (165, 80))

    scene = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
    engine = RapidOCREngine()
    initial = engine.extract(scene)
    enhanced = extract_rotated_vertical_blocks(engine, scene, initial)
    joined = " ".join(b.text for b in enhanced)
    assert "64.00" in joined
    assert "2027" in joined


def test_extract_hindi_blocks_recovers_devanagari_when_tesseract_hin_available():
    """Verify Devanagari OCR extraction runs and preserves English blocks."""
    import glob
    import PIL.Image as PilImage
    import PIL.ImageDraw as PilDraw
    import PIL.ImageFont as PilFont
    from app.engines.multiorient_hindi_ocr import (
        _get_tesseract_hindi_config,
        extract_hindi_blocks,
    )
    from app.schemas.ocr_schemas import BoundingBox, TextBlock

    bin_path, _ = _get_tesseract_hindi_config()
    if not bin_path:
        return

    deva_fonts = (
        glob.glob("/System/Library/Fonts/*Devanagari*")
        + glob.glob("/System/Library/Fonts/Supplemental/*Devanagari*")
        + glob.glob("/usr/share/fonts/**/Noto*Devanagari*.ttf", recursive=True)
    )
    if not deva_fonts:
        return

    img = np.full((240, 520, 3), (240, 240, 240), dtype=np.uint8)
    pil = PilImage.fromarray(img)
    draw = PilDraw.Draw(pil)
    draw.text((30, 60), "अधिकतम खुदरा मूल्य", font=PilFont.truetype(deva_fonts[0], 34), fill=(20, 20, 20))
    bgr = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)

    existing_eng = TextBlock(
        id="eng-1",
        text="MRP Rs. 64.00",
        confidence=0.98,
        bounding_box=BoundingBox(x_min=30, y_min=170, x_max=220, y_max=210),
        estimated_font_height_px=24.0,
    )
    out = extract_hindi_blocks(bgr, [existing_eng])
    texts = [b.text for b in out]
    assert any("MRP Rs. 64.00" in t for t in texts)
    assert any(any("\u0900" <= ch <= "\u097f" for ch in t) for t in texts)

