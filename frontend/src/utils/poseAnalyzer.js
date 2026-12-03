/**
 * poseAnalyzer.js — Pure JS real-time pose, framing, sharpness, glare & motion analyzer
 *
 * Analyzes downscaled RGBA video frames (e.g. 160x120) to determine when a user
 * is holding a packaged commodity steady in the proper pose inside the guide frame,
 * triggering crisp automatic multi-panel capture without needing external WASM models.
 */

export function extractLuminanceGrid(rgbaData, width, height) {
  const len = width * height;
  const luma = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const base = i * 4;
    luma[i] = 0.299 * rgbaData[base] + 0.587 * rgbaData[base + 1] + 0.114 * rgbaData[base + 2];
  }
  return luma;
}

/**
 * Downscales full luma grid into a compact 20x15 pose signature for duplicate-face detection
 * so sequential auto-capture waits until the package is rotated/turned to another surface.
 */
export function computePoseSignature(luma, width, height, gridW = 20, gridH = 15) {
  const sig = new Float32Array(gridW * gridH);
  const cellW = width / gridW;
  const cellH = height / gridH;

  let mean = 0;
  for (let gy = 0; gy < gridH; gy += 1) {
    for (let gx = 0; gx < gridW; gx += 1) {
      const startX = Math.floor(gx * cellW);
      const endX = Math.min(width, Math.max(startX + 1, Math.floor((gx + 1) * cellW)));
      const startY = Math.floor(gy * cellH);
      const endY = Math.min(height, Math.max(startY + 1, Math.floor((gy + 1) * cellH)));

      let sum = 0;
      let count = 0;
      for (let y = startY; y < endY; y += 1) {
        const rowOffset = y * width;
        for (let x = startX; x < endX; x += 1) {
          sum += luma[rowOffset + x];
          count += 1;
        }
      }
      const val = count > 0 ? sum / count : 0;
      sig[gy * gridW + gx] = val;
      mean += val;
    }
  }

  mean /= sig.length || 1;
  for (let i = 0; i < sig.length; i += 1) {
    sig[i] -= mean;
  }
  return sig;
}

export function compareSignatures(sigA, sigB) {
  if (!sigA || !sigB || sigA.length !== sigB.length) return 999;
  let diffSum = 0;
  for (let i = 0; i < sigA.length; i += 1) {
    diffSum += Math.abs(sigA[i] - sigB[i]);
  }
  return Number((diffSum / sigA.length).toFixed(2));
}

export function estimateSideFromFrame({
  rgbaData,
  width,
  height,
  roiX1,
  roiX2,
  roiY1,
  roiY2,
  capturedPanels = [],
}) {
  let satSum = 0;
  let roiCount = 0;
  let barcodePixels = 0;
  let fineTextPixels = 0;
  let minEx = roiX2;
  let maxEx = roiX1;
  let minEy = roiY2;
  let maxEy = roiY1;
  let edgeHits = 0;

  // Compute luma locally for fast gradient + HSV saturation pass
  const lumaAt = (px, py) => {
    const b = (py * width + px) * 4;
    return 0.299 * rgbaData[b] + 0.587 * rgbaData[b + 1] + 0.114 * rgbaData[b + 2];
  };

  for (let y = Math.max(1, roiY1); y < Math.min(height - 1, roiY2); y += 1) {
    for (let x = Math.max(1, roiX1); x < Math.min(width - 1, roiX2); x += 1) {
      const base = (y * width + x) * 4;
      const r = rgbaData[base];
      const g = rgbaData[base + 1];
      const bl = rgbaData[base + 2];
      const mx = Math.max(r, g, bl);
      const mn = Math.min(r, g, bl);
      satSum += mx > 0 ? (mx - mn) / mx : 0;
      roiCount += 1;

      const gx = Math.abs(lumaAt(x + 1, y) - lumaAt(x - 1, y));
      const gy = Math.abs(lumaAt(x, y + 1) - lumaAt(x, y - 1));
      const grad = gx + gy;

      if (grad > 28) {
        edgeHits += 1;
        if (x < minEx) minEx = x;
        if (x > maxEx) maxEx = x;
        if (y < minEy) minEy = y;
        if (y > maxEy) maxEy = y;
      }
      if (gx > 28 && gx > 2.0 * gy) barcodePixels += 1;
      if (grad > 20 && grad < 95) fineTextPixels += 1;
    }
  }

  const roiW = Math.max(1, roiX2 - roiX1);
  const roiH = Math.max(1, roiY2 - roiY1);
  const satMean = roiCount > 0 ? satSum / roiCount : 0;
  const barcodeScore = roiCount > 0 ? barcodePixels / roiCount : 0;
  const fineTextDensity = roiCount > 0 ? fineTextPixels / roiCount : 0;

  const spanW = edgeHits > 10 ? (maxEx - minEx) / roiW : 0.7;
  const spanH = edgeHits > 10 ? (maxEy - minEy) / roiH : 0.7;
  const boxAspect = spanH > 0.05 ? ((maxEx - minEx) / Math.max(1, maxEy - minEy)) : 1.0;

  const sideCandidate =
    capturedPanels.includes('SIDE_LEFT') && !capturedPanels.includes('SIDE_RIGHT')
      ? 'SIDE_RIGHT'
      : 'SIDE_LEFT';
  const capCandidate =
    capturedPanels.includes('TOP') && !capturedPanels.includes('BOTTOM')
      ? 'BOTTOM'
      : 'TOP';

  const scores = {
    PDP: 0.45,
    BACK: 0.4,
    [sideCandidate]: 0.25,
    [capCandidate]: 0.15,
  };
  let bestReason = 'Front hero display layout';

  if (edgeHits > 14 && spanW < 0.56 && spanH >= 0.48 && boxAspect < 0.68) {
    scores[sideCandidate] += 1.45;
  } else if (edgeHits > 10 && spanW < 0.54 && spanH < 0.52) {
    scores[capCandidate] += 1.25;
  }

  if (barcodeScore >= 0.045) {
    scores.BACK += 1.25;
  }
  if (fineTextDensity >= 0.14 && satMean < 0.22) {
    scores.BACK += 0.75;
  }
  if (satMean >= 0.22) {
    scores.PDP += 0.9;
  }
  if (!capturedPanels.includes('PDP') && boxAspect >= 0.68 && satMean >= 0.16 && barcodeScore < 0.045) {
    scores.PDP += 0.45;
  } else if (capturedPanels.includes('PDP') && !capturedPanels.includes('BACK')) {
    scores.BACK += 0.35;
  }

  let bestPanel = 'PDP';
  let maxScore = -Infinity;
  let expSum = 0;
  const exps = {};
  for (const [k, v] of Object.entries(scores)) {
    if (v > maxScore) {
      maxScore = v;
      bestPanel = k;
    }
  }
  for (const [k, v] of Object.entries(scores)) {
    const e = Math.exp(v - maxScore);
    exps[k] = e;
    expSum += e;
  }
  const confidence = Number(((exps[bestPanel] || 1) / (expSum || 1)).toFixed(2));

  if (bestPanel === 'BACK') {
    bestReason =
      barcodeScore >= 0.045
        ? 'Barcode stripe pattern & disclosure face'
        : 'Dense text / regulatory disclosure side';
  } else if (bestPanel === sideCandidate) {
    bestReason = 'Narrow vertical side-panel geometry';
  } else if (bestPanel === capCandidate) {
    bestReason = 'Compact top lid / bottom base geometry';
  } else {
    bestReason = satMean >= 0.22 ? 'Vibrant front hero display panel' : 'Primary display panel geometry';
  }

  return {
    panelType: bestPanel,
    confidence,
    reason: bestReason,
    metrics: {
      satMean: Number(satMean.toFixed(3)),
      barcodeScore: Number(barcodeScore.toFixed(4)),
      fineTextDensity: Number(fineTextDensity.toFixed(3)),
      boxAspect: Number(boxAspect.toFixed(2)),
    },
  };
}

export function analyzeFramePose({
  rgbaData,
  width,
  height,
  prevLuma = null,
  lastCapturedSignature = null,
  requireNewPose = false,
  targetPanel = 'PDP',
  capturedPanels = [],
}) {
  const luma = extractLuminanceGrid(rgbaData, width, height);
  const signature = computePoseSignature(luma, width, height);

  // Target center ROI matching the on-screen pose guide frame
  const roiX1 = Math.floor(width * 0.16);
  const roiX2 = Math.floor(width * 0.84);
  const roiY1 = Math.floor(height * 0.12);
  const roiY2 = Math.floor(height * 0.88);
  const midX = Math.floor((roiX1 + roiX2) / 2);
  const midY = Math.floor((roiY1 + roiY2) / 2);

  let roiCount = 0;
  let edgePixels = 0;
  let glarePixels = 0;
  let lapSum = 0;
  let lapSqSum = 0;
  let borderEdges = 0;
  let borderCount = 0;

  let qLeft = 0;
  let qRight = 0;
  let qTop = 0;
  let qBottom = 0;

  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = row + x;
      const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
      const gy = Math.abs(luma[idx + width] - luma[idx - width]);
      const grad = gx + gy;
      const isEdge = grad > 24;

      const inRoi = x >= roiX1 && x < roiX2 && y >= roiY1 && y < roiY2;
      if (inRoi) {
        roiCount += 1;
        if (luma[idx] > 244) glarePixels += 1;

        if (isEdge) {
          edgePixels += 1;
          if (x < midX) qLeft += 1;
          else qRight += 1;
          if (y < midY) qTop += 1;
          else qBottom += 1;
        }

        const lap =
          luma[idx - 1] +
          luma[idx + 1] +
          luma[idx - width] +
          luma[idx + width] -
          4 * luma[idx];
        lapSum += lap;
        lapSqSum += lap * lap;
      } else {
        borderCount += 1;
        if (isEdge) borderEdges += 1;
      }
    }
  }

  const edgeDensity = roiCount > 0 ? edgePixels / roiCount : 0;
  const borderDensity = borderCount > 0 ? borderEdges / borderCount : 0;
  const glarePct = roiCount > 0 ? (glarePixels / roiCount) * 100 : 0;
  const lapMean = roiCount > 0 ? lapSum / roiCount : 0;
  const sharpnessVar = roiCount > 0 ? Math.max(0, lapSqSum / roiCount - lapMean * lapMean) : 0;

  // Frame-to-frame motion MAD inside ROI
  let motionMad = 0;
  if (prevLuma && prevLuma.length === luma.length) {
    let diffSum = 0;
    let diffCount = 0;
    for (let y = roiY1; y < roiY2; y += 2) {
      const row = y * width;
      for (let x = roiX1; x < roiX2; x += 2) {
        diffSum += Math.abs(luma[row + x] - prevLuma[row + x]);
        diffCount += 1;
      }
    }
    motionMad = diffCount > 0 ? diffSum / diffCount : 99;
  } else {
    motionMad = 99;
  }

  // Balance & centering check across left/right and top/bottom halves of ROI
  const horizBalance = edgePixels > 12 ? Math.min(qLeft, qRight) / Math.max(1, Math.max(qLeft, qRight)) : 0;
  const vertBalance = edgePixels > 12 ? Math.min(qTop, qBottom) / Math.max(1, Math.max(qTop, qBottom)) : 0;

  const hasPackage = edgeDensity >= 0.055 && edgePixels >= 18;
  const isCentered = hasPackage && horizBalance >= 0.14 && vertBalance >= 0.12 && edgeDensity >= borderDensity * 0.7;
  const isSharp = sharpnessVar >= 36;
  const lowGlare = glarePct <= 18;
  const isSteady = prevLuma !== null && motionMad <= 6.2;

  const poseChangeScore = lastCapturedSignature
    ? compareSignatures(signature, lastCapturedSignature)
    : 999;
  const isNewPose = !requireNewPose || !lastCapturedSignature || poseChangeScore >= 10.5;

  const predictedSide = estimateSideFromFrame({
    rgbaData,
    width,
    height,
    roiX1,
    roiX2,
    roiY1,
    roiY2,
    capturedPanels,
  });

  const displayTarget = targetPanel === 'AUTO' ? predictedSide.panelType : targetPanel;
  const ready = hasPackage && isCentered && isSharp && lowGlare && isSteady && isNewPose;

  let guidance = `Ready — hold ${displayTarget} steady to auto-capture`;
  let statusCode = 'READY';

  if (requireNewPose && lastCapturedSignature && !isNewPose) {
    guidance =
      targetPanel === 'AUTO'
        ? 'Turn/rotate package to show another side'
        : `Turn/rotate package to show the ${targetPanel} surface`;
    statusCode = 'WAIT_NEW_POSE';
  } else if (!hasPackage) {
    guidance =
      targetPanel === 'AUTO'
        ? 'Hold any package side inside the frame (auto-identifying...)'
        : `Hold the ${targetPanel} side of the package inside the frame`;
    statusCode = 'NO_PACKAGE';
  } else if (!lowGlare) {
    guidance = 'High glare detected — tilt package slightly away from light';
    statusCode = 'GLARE';
  } else if (!isCentered) {
    if (qLeft > qRight * 3.5) guidance = 'Center package — shift slightly right';
    else if (qRight > qLeft * 3.5) guidance = 'Center package — shift slightly left';
    else guidance = 'Center the label flat inside the guide box';
    statusCode = 'ALIGN_POSE';
  } else if (!isSharp) {
    guidance = 'Move slightly back/forward until label text looks sharp';
    statusCode = 'BLURRY';
  } else if (!isSteady) {
    guidance = 'Hold package steady in position...';
    statusCode = 'MOVING';
  }

  return {
    luma,
    signature,
    predictedSide,
    metrics: {
      edgeDensity: Number(edgeDensity.toFixed(4)),
      sharpnessVar: Number(sharpnessVar.toFixed(1)),
      glarePct: Number(glarePct.toFixed(1)),
      motionMad: Number(motionMad.toFixed(2)),
      poseChangeScore,
      horizBalance: Number(horizBalance.toFixed(2)),
      vertBalance: Number(vertBalance.toFixed(2)),
    },
    checks: {
      hasPackage,
      isCentered,
      isSharp,
      lowGlare,
      isSteady,
      isNewPose,
    },
    ready,
    statusCode,
    guidance,
  };
}
