"""
image_cleaner.py - OpenCV image preprocessing pipeline

Applies a sequence of transformations to improve OCR accuracy on packaging labels:
  1. Convert to grayscale
  2. Contrast Limited Adaptive Histogram Equalization (CLAHE) for glare/shadows
  3. Bilateral filter (reduces noise while keeping text edges sharp)
  4. Deskew (detects and corrects small rotational tilts)
  5. Optional adaptive binarization

Stateless pure functions operating on numpy arrays.
"""

import cv2
import numpy as np


def resize_if_needed(image: np.ndarray, max_dim: int = 800) -> tuple[np.ndarray, float]:
    """
    Resizes image maintaining aspect ratio if larger than max_dim.
    Reduces memory footprint by up to 90% for high-res smartphone photos,
    preventing out-of-memory crashes on free-tier containers.
    Returns (resized_image, scale_factor).
    """
    h, w = image.shape[:2]
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        return cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_AREA), scale
    return image, 1.0


def to_grayscale(image: np.ndarray) -> np.ndarray:
    """Converts a BGR image to grayscale if not already single-channel."""
    if len(image.shape) == 3:
        return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    return image


def apply_clahe(
    image: np.ndarray,
    clip_limit: float = 2.0,
    tile_grid_size: tuple[int, int] = (8, 8),
) -> np.ndarray:
    """
    Applies Contrast Limited Adaptive Histogram Equalization (CLAHE).
    Normalizes local illumination and enhances contrast on foil and glossy packs.
    """
    gray = to_grayscale(image)
    clahe = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=tile_grid_size)
    return clahe.apply(gray)


def denoise(image: np.ndarray) -> np.ndarray:
    """Bilateral filter — reduces noise while keeping text edges sharp."""
    return cv2.bilateralFilter(image, d=9, sigmaColor=75, sigmaSpace=75)


def adaptive_threshold(image: np.ndarray) -> np.ndarray:
    """Binarize with adaptive Gaussian thresholding for uneven lighting."""
    return cv2.adaptiveThreshold(
        image,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        blockSize=11,
        C=2,
    )


def deskew(image: np.ndarray) -> np.ndarray:
    """
    Detect and correct small rotational skew (+/- 0.5 to +/- 15 degrees).
    Uses Otsu-inverted foreground pixels (text/edges rather than bright white
    background) in (x, y) order, and ignores extreme angles so normal photos
    are never accidentally rotated by 90 degrees.
    """
    gray = to_grayscale(image)
    # Invert with Otsu so dark text becomes foreground (255) and bright background is 0
    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    ys, xs = np.where(thresh > 0)
    if len(xs) < 20:
        return image

    # minAreaRect expects (x, y) points
    pts = np.column_stack((xs, ys)).astype(np.float32)
    rect = cv2.minAreaRect(pts)
    angle = rect[-1]

    # Normalize across OpenCV versions into [-45, 45]
    if angle < -45:
        angle = 90 + angle
    elif angle > 45:
        angle = angle - 90

    # Only correct genuine slight skew (0.5° .. 15°); PaddleOCR angle_cls handles 90/180°
    if abs(angle) < 0.5 or abs(angle) > 15.0:
        return image

    h, w = image.shape[:2]
    center = (w // 2, h // 2)
    m = cv2.getRotationMatrix2D(center, angle, 1.0)
    return cv2.warpAffine(
        image,
        m,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )


def preprocess(image: np.ndarray, binarize: bool = False) -> np.ndarray:
    """
    Runs the standard preprocessing pipeline for packaging OCR.

    Args:
        image: Input BGR numpy array from cv2.imdecode().
        binarize: If True, returns 1-bit adaptive thresholded image.
                 If False (default), returns contrast-enhanced CLAHE grayscale,
                 which preserves anti-aliased font strokes for deep learning OCR.

    Returns:
        Preprocessed image array.
    """
    gray = to_grayscale(image)
    enhanced = apply_clahe(gray, clip_limit=2.5)
    denoised = denoise(enhanced)
    deskewed = deskew(denoised)

    if binarize:
        return adaptive_threshold(deskewed)

    return deskewed


def preprocess_color_ocr(image: np.ndarray, enhance_resolution: bool = True) -> tuple[np.ndarray, float]:
    """
    Lightweight Render-safe photo enhancer & color-preserving OCR preprocessor.

    Runs inside 512MB RAM / CPU containers using fast OpenCV primitives:
      1. Optionally super-samples small/webcam photos gently up to 1280px max dim
      2. Flattens uneven shadow / room lighting via fast 1/4-scale illumination division
      3. Normalizes local contrast in LAB L-channel (preserving hue contrast)
      4. Sharpens thin declaration font strokes via mild unsharp masking
      5. Corrects slight rotational tilt (+/- 0.5 to 15 degrees) without cropping
    Returns (processed_bgr, upscaling_factor).
    """
    work = image
    up_scale = 1.0
    h, w = work.shape[:2]

    if enhance_resolution and max(h, w) < 1200:
        up_scale = min(1.5, 1280.0 / float(max(1, max(h, w))))
        if up_scale > 1.05:
            work = cv2.resize(
                work,
                (max(1, int(round(w * up_scale))), max(1, int(round(h * up_scale)))),
                interpolation=cv2.INTER_CUBIC,
            )

    if len(work.shape) == 3 and work.shape[2] >= 3:
        lab = cv2.cvtColor(work, cv2.COLOR_BGR2LAB)
        l_ch, a_ch, b_ch = cv2.split(lab)

        # Fast 1/4-scale illumination estimate to lift dark shadows cleanly
        lh, lw = l_ch.shape[:2]
        small_l = cv2.resize(l_ch, (max(8, lw // 4), max(8, lh // 4)), interpolation=cv2.INTER_AREA)
        illum_small = cv2.GaussianBlur(small_l, (15, 15), 0)
        illum = cv2.resize(illum_small, (lw, lh), interpolation=cv2.INTER_LINEAR)
        flat_l = np.clip((l_ch.astype(np.float32) * 185.0) / np.maximum(25.0, illum.astype(np.float32)), 0, 255).astype(np.uint8)
        blended_l = cv2.addWeighted(l_ch, 0.55, flat_l, 0.45, 0)

        clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
        l_eq = clahe.apply(blended_l)
        enhanced = cv2.cvtColor(cv2.merge((l_eq, a_ch, b_ch)), cv2.COLOR_LAB2BGR)
    else:
        enhanced = apply_clahe(work, clip_limit=2.2)

    # Light unsharp mask sharpens 1-2px font strokes instead of blurring them away
    blurred = cv2.GaussianBlur(enhanced, (0, 0), sigmaX=1.0)
    sharpened = cv2.addWeighted(enhanced, 1.45, blurred, -0.45, 0)
    deskewed = deskew(sharpened)
    return deskewed, up_scale
