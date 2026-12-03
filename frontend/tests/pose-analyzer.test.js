import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFramePose } from '../src/utils/poseAnalyzer.js';

function makeRgbaFrame(width, height, pixelFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const val = pixelFn(x, y);
      const base = (y * width + x) * 4;
      data[base] = val;
      data[base + 1] = val;
      data[base + 2] = val;
      data[base + 3] = 255;
    }
  }
  return data;
}

describe('Real-Time Pose & Auto-Capture Analyzer', () => {
  const W = 160;
  const H = 120;

  test('rejects empty uniform background frame with NO_PACKAGE', () => {
    const blank = makeRgbaFrame(W, H, () => 180);
    const res = analyzeFramePose({ rgbaData: blank, width: W, height: H, targetPanel: 'PDP' });
    assert.equal(res.checks.hasPackage, false);
    assert.equal(res.ready, false);
    assert.equal(res.statusCode, 'NO_PACKAGE');
  });

  test('locks READY when sharp centered high-contrast package label is held steady', () => {
    const labelFrame = makeRgbaFrame(W, H, (x, y) => {
      const inBox = x >= 32 && x < 128 && y >= 20 && y < 100;
      if (!inBox) return 220;
      return ((x + y * 2) % 4 === 0) ? 40 : 210;
    });

    const first = analyzeFramePose({ rgbaData: labelFrame, width: W, height: H, targetPanel: 'PDP' });
    assert.equal(first.checks.isSteady, false);

    const steady = analyzeFramePose({
      rgbaData: labelFrame,
      width: W,
      height: H,
      prevLuma: first.luma,
      targetPanel: 'PDP',
    });

    assert.equal(steady.checks.hasPackage, true);
    assert.equal(steady.checks.isCentered, true);
    assert.equal(steady.checks.isSharp, true);
    assert.equal(steady.checks.lowGlare, true);
    assert.equal(steady.checks.isSteady, true);
    assert.equal(steady.ready, true);
    assert.equal(steady.statusCode, 'READY');
  });

  test('flags high specular glare frames and blocks auto-capture', () => {
    const glareFrame = makeRgbaFrame(W, H, (x, y) => {
      if (x >= 32 && x < 128 && y >= 20 && y < 65) return 252;
      if (x >= 32 && x < 128 && y >= 65 && y < 100) return ((x + y) % 3 === 0) ? 30 : 220;
      return 120;
    });

    const first = analyzeFramePose({ rgbaData: glareFrame, width: W, height: H });
    const steady = analyzeFramePose({ rgbaData: glareFrame, width: W, height: H, prevLuma: first.luma });
    assert.equal(steady.checks.lowGlare, false);
    assert.equal(steady.ready, false);
    assert.equal(steady.statusCode, 'GLARE');
  });

  test('prevents duplicate auto-capture until package is rotated to a distinct surface pose', () => {
    const frontFrame = makeRgbaFrame(W, H, (x, y) => {
      if (x >= 30 && x < 130 && y >= 18 && y < 102) {
        const base = y < 60 ? 220 : 140;
        return ((x + y) % 4 === 0) ? Math.max(20, base - 100) : base;
      }
      return 210;
    });

    const first = analyzeFramePose({ rgbaData: frontFrame, width: W, height: H });
    const lockedFront = analyzeFramePose({
      rgbaData: frontFrame,
      width: W,
      height: H,
      prevLuma: first.luma,
      targetPanel: 'PDP',
    });
    assert.equal(lockedFront.ready, true);

    // Same pose again with requireNewPose = true -> should wait for package turn!
    const samePose = analyzeFramePose({
      rgbaData: frontFrame,
      width: W,
      height: H,
      prevLuma: lockedFront.luma,
      lastCapturedSignature: lockedFront.signature,
      requireNewPose: true,
      targetPanel: 'BACK',
    });
    assert.equal(samePose.checks.isNewPose, false);
    assert.equal(samePose.ready, false);
    assert.equal(samePose.statusCode, 'WAIT_NEW_POSE');

    // Rotated back face pattern with distinct top/bottom illumination
    const backFrame = makeRgbaFrame(W, H, (x, y) => {
      if (x >= 30 && x < 130 && y >= 18 && y < 102) {
        const base = y >= 60 ? 220 : 120;
        return ((x + y) % 4 === 0) ? Math.max(15, base - 95) : base;
      }
      return 140;
    });
    const back1 = analyzeFramePose({ rgbaData: backFrame, width: W, height: H });
    const lockedBack = analyzeFramePose({
      rgbaData: backFrame,
      width: W,
      height: H,
      prevLuma: back1.luma,
      lastCapturedSignature: lockedFront.signature,
      requireNewPose: true,
      targetPanel: 'BACK',
    });
    assert.equal(lockedBack.checks.isNewPose, true);
    assert.equal(lockedBack.ready, true);
  });
});
