#!/usr/bin/env node
/**
 * Zero-dependency AI pixel-art cleaner and 1x1 grid reconstructor.
 * Pipeline per image:
 *   1. Detect backdrop & remove flat background via perimeter flood-fill (--bg auto|flood|keep|#RRGGBB).
 *   2. Measure edge transitions along X/Y to estimate visual pixel grid period & snap cut lines.
 *   3. Resample each logical cell via center-weighted mode/medoid into crisp native 1x1 pixels.
 *   4. Optionally merge JPEG color noise / quantize palette to <= maxColors (preserving small accents).
 *   5. Enforce clean binary alpha & decontaminate fringe halos; never emit #000000.
 *
 * Usage:
 *   node scripts/pixelart_clean.mjs <input> <output.png> [options]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodePng,
  encodePng,
  detectGridScale,
  inspectImage,
  parseHexColor,
} from './pixelart_check.mjs';

function rgbDistSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

function perceptualDistSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const rMean = (r1 + r2) * 0.5;
  const wR = 2 + rMean / 256;
  const wG = 4;
  const wB = 2 + (255 - rMean) / 256;
  return wR * dr * dr + wG * dg * dg + wB * db * db;
}

function liftPureBlack(r, g, b) {
  if (r === 0 && g === 0 && b === 0) {
    return [12, 10, 18];
  }
  return [r, g, b];
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function cloneImage(img) {
  return {
    width: img.width,
    height: img.height,
    rgba: new Uint8Array(img.rgba),
  };
}

function detectBorderBackground(img, opts = {}) {
  const { width, height, rgba } = img;
  const borderPixels = [];
  let borderTransparent = 0;

  for (let x = 0; x < width; x++) {
    borderPixels.push(x);
    if (height > 1) borderPixels.push((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    borderPixels.push(y * width);
    if (width > 1) borderPixels.push(y * width + (width - 1));
  }

  const opaqueBorder = [];
  for (const pIdx of borderPixels) {
    const i = pIdx * 4;
    if (rgba[i + 3] === 0) {
      borderTransparent++;
    } else {
      opaqueBorder.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    }
  }

  if (borderPixels.length > 0 && borderTransparent / borderPixels.length >= 0.6) {
    return { status: 'already-transparent', targetRgb: null, secondaryRgb: null, borderCoverage: 0 };
  }

  if (opts.bg && opts.bg.startsWith('#')) {
    return {
      status: 'explicit',
      targetRgb: parseHexColor(opts.bg),
      secondaryRgb: null,
      borderCoverage: 1,
    };
  }

  // Cluster opaque border pixels (tolerance ~ 18 RGB distance) to find dominant background color
  const clusters = [];
  const clusterTolSq = 18 * 18;
  for (const [r, g, b] of opaqueBorder) {
    let matched = null;
    for (const c of clusters) {
      if (rgbDistSq(r, g, b, c.rMean, c.gMean, c.bMean) <= clusterTolSq) {
        matched = c;
        break;
      }
    }
    if (matched) {
      matched.count++;
      matched.rSum += r;
      matched.gSum += g;
      matched.bSum += b;
      matched.rMean = matched.rSum / matched.count;
      matched.gMean = matched.gSum / matched.count;
      matched.bMean = matched.bSum / matched.count;
    } else {
      clusters.push({
        count: 1,
        rSum: r,
        gSum: g,
        bSum: b,
        rMean: r,
        gMean: g,
        bMean: b,
      });
    }
  }

  clusters.sort((a, b) => b.count - a.count);
  if (clusters.length === 0) {
    return { status: 'none', targetRgb: null, secondaryRgb: null, borderCoverage: 0 };
  }

  const primary = clusters[0];
  const targetRgb = [Math.round(primary.rMean), Math.round(primary.gMean), Math.round(primary.bMean)];
  const borderCoverage = opaqueBorder.length > 0 ? primary.count / opaqueBorder.length : 0;

  let secondaryRgb = null;
  let twoClusterCoverage = borderCoverage;
  if (clusters.length >= 2) {
    const sec = clusters[1];
    secondaryRgb = [Math.round(sec.rMean), Math.round(sec.gMean), Math.round(sec.bMean)];
    twoClusterCoverage = (primary.count + sec.count) / Math.max(1, opaqueBorder.length);
  }

  // Check corner agreement (2x2 corner patches)
  const cornerCoords = [
    [0, 0],
    [Math.max(0, width - 2), 0],
    [0, Math.max(0, height - 2)],
    [Math.max(0, width - 2), Math.max(0, height - 2)],
  ];
  let cornersMatching = 0;
  const cornerTolSq = 24 * 24;
  for (const [cx, cy] of cornerCoords) {
    let hit = false;
    for (let dy = 0; dy < 2 && cy + dy < height; dy++) {
      for (let dx = 0; dx < 2 && cx + dx < width; dx++) {
        const i = ((cy + dy) * width + (cx + dx)) * 4;
        if (rgba[i + 3] === 0) continue;
        if (rgbDistSq(rgba[i], rgba[i + 1], rgba[i + 2], targetRgb[0], targetRgb[1], targetRgb[2]) <= cornerTolSq) {
          hit = true;
        }
      }
    }
    if (hit) cornersMatching++;
  }

  return {
    status: 'detected',
    targetRgb,
    secondaryRgb,
    borderCoverage,
    twoClusterCoverage,
    cornersMatching,
  };
}

function removeBackgroundFloodFill(img, bgInfo, opts = {}) {
  const { width, height, rgba } = img;
  const mode = opts.bg || 'auto';

  if (mode === 'keep') {
    return { removedPixels: 0, bgApplied: false, bgHex: null, reason: 'bg-keep' };
  }
  if (bgInfo.status === 'already-transparent') {
    return { removedPixels: 0, bgApplied: false, bgHex: null, reason: 'already-transparent' };
  }
  if (!bgInfo.targetRgb) {
    return { removedPixels: 0, bgApplied: false, bgHex: null, reason: 'no-bg-detected' };
  }

  if (mode === 'auto') {
    const looksLikeIsolatedBackdrop =
      (bgInfo.borderCoverage >= 0.45 && bgInfo.cornersMatching >= 2) ||
      bgInfo.cornersMatching >= 3;
    if (!looksLikeIsolatedBackdrop) {
      return {
        removedPixels: 0,
        bgApplied: false,
        bgHex: null,
        reason: `full-bleed-or-mixed-border (coverage=${bgInfo.borderCoverage.toFixed(2)}, corners=${bgInfo.cornersMatching})`,
      };
    }
  }

  const tol = opts.bgTol ?? 22;
  const tolSq = tol * tol;
  const [tr, tg, tb] = bgInfo.targetRgb;
  const useChecker = Boolean(opts.bgChecker && bgInfo.secondaryRgb);
  const [sr, sg, sb] = bgInfo.secondaryRgb || [tr, tg, tb];

  const isBgColor = (idx) => {
    const a = rgba[idx + 3];
    if (a === 0) return true;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    if (rgbDistSq(r, g, b, tr, tg, tb) <= tolSq) return true;
    if (useChecker && rgbDistSq(r, g, b, sr, sg, sb) <= tolSq) return true;
    return false;
  };

  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (p) => {
    if (visited[p]) return;
    if (!isBgColor(p * 4)) return;
    visited[p] = 1;
    queue[tail++] = p;
  };

  for (let x = 0; x < width; x++) {
    trySeed(x);
    if (height > 1) trySeed((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(y * width);
    if (width > 1) trySeed(y * width + (width - 1));
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;

    if (x > 0) trySeed(p - 1);
    if (x + 1 < width) trySeed(p + 1);
    if (y > 0) trySeed(p - width);
    if (y + 1 < height) trySeed(p + width);
  }

  let removedPixels = 0;
  for (let p = 0; p < total; p++) {
    if (!visited[p]) continue;
    const i = p * 4;
    if (rgba[i + 3] > 0) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 0;
      removedPixels++;
    }
  }

  // Peel 2 passes of anti-aliased background-foreground blend fringe pixels on the raw edge
  // so light halo mixes (e.g. dark outline blended with light backdrop) don't pollute boundary cells
  for (let pass = 0; pass < 2; pass++) {
    const toPeel = [];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p = y * width + x;
        const i = p * 4;
        if (rgba[i + 3] === 0) continue;

        let touchesTrans = false;
        let interiorN = -1;
        const nbs = [p - 1, p + 1, p - width, p + width];
        for (const nb of nbs) {
          if (rgba[nb * 4 + 3] === 0) {
            touchesTrans = true;
          } else {
            // Prefer neighbor that itself isn't bordering transparent
            const nx = nb % width;
            const ny = (nb - nx) / width;
            if (nx > 0 && nx < width - 1 && ny > 0 && ny < height - 1) {
              const innerOpaque =
                rgba[(nb - 1) * 4 + 3] > 0 &&
                rgba[(nb + 1) * 4 + 3] > 0 &&
                rgba[(nb - width) * 4 + 3] > 0 &&
                rgba[(nb + width) * 4 + 3] > 0;
              if (innerOpaque || interiorN === -1) interiorN = nb;
            }
          }
        }
        if (!touchesTrans || interiorN === -1) continue;

        const fi = interiorN * 4;
        const fr = rgba[fi];
        const fg = rgba[fi + 1];
        const fb = rgba[fi + 2];
        const vr = fr - tr;
        const vg = fg - tg;
        const vb = fb - tb;
        const bfSq = vr * vr + vg * vg + vb * vb;
        if (bfSq < 48 * 48) continue;

        const pr = rgba[i] - tr;
        const pg = rgba[i + 1] - tg;
        const pb = rgba[i + 2] - tb;
        const t = (pr * vr + pg * vg + pb * vb) / bfSq;
        if (t <= 0 || t >= 0.58) continue;

        const perpR = pr - t * vr;
        const perpG = pg - t * vg;
        const perpB = pb - t * vb;
        const perpSq = perpR * perpR + perpG * perpG + perpB * perpB;
        if (perpSq <= 24 * 24) {
          toPeel.push(p);
        }
      }
    }
    if (toPeel.length === 0) break;
    for (const p of toPeel) {
      const i = p * 4;
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 0;
      removedPixels++;
    }
  }

  // Optional enclosed interior background holes (--fill-holes, strict tolerance to protect highlights/shirts)
  if (opts.fillHoles) {
    const holeTolSq = Math.min(12, Math.max(6, Math.floor(tol * 0.55))) ** 2;
    const seenHole = new Uint8Array(total);
    for (let p = 0; p < total; p++) {
      if (visited[p] || seenHole[p]) continue;
      const i = p * 4;
      if (rgba[i + 3] === 0) continue;
      if (rgbDistSq(rgba[i], rgba[i + 1], rgba[i + 2], tr, tg, tb) > holeTolSq) continue;

      const comp = [];
      let qh = 0;
      seenHole[p] = 1;
      comp.push(p);
      while (qh < comp.length) {
        const cur = comp[qh++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        const neighbors = [];
        if (cx > 0) neighbors.push(cur - 1);
        if (cx + 1 < width) neighbors.push(cur + 1);
        if (cy > 0) neighbors.push(cur - width);
        if (cy + 1 < height) neighbors.push(cur + width);
        for (const nb of neighbors) {
          if (visited[nb] || seenHole[nb]) continue;
          const ni = nb * 4;
          if (rgba[ni + 3] === 0) continue;
          if (rgbDistSq(rgba[ni], rgba[ni + 1], rgba[ni + 2], tr, tg, tb) <= holeTolSq) {
            seenHole[nb] = 1;
            comp.push(nb);
          }
        }
      }

      // Guard: only treat small/moderate interior holes adjacent to dark/medium outlines, not huge clothes
      if (comp.length <= Math.floor(total * 0.04)) {
        for (const hp of comp) {
          const hi = hp * 4;
          rgba[hi] = 0;
          rgba[hi + 1] = 0;
          rgba[hi + 2] = 0;
          rgba[hi + 3] = 0;
          removedPixels++;
        }
      }
    }
  }

  return {
    removedPixels,
    bgApplied: true,
    bgHex: rgbToHex(tr, tg, tb),
    reason: mode === 'explicit' ? 'explicit-flood-fill' : 'corner-flood-fill',
  };
}

function buildEdgeProfiles(img) {
  const { width, height, rgba } = img;
  const gradX = new Float64Array(width);
  const gradY = new Float64Array(height);

  const l1Diff = (i1, i2) => {
    const a1 = rgba[i1 + 3];
    const a2 = rgba[i2 + 3];
    if (a1 === 0 && a2 === 0) return 0;
    if ((a1 === 0) !== (a2 === 0)) return 255;
    return (
      Math.abs(rgba[i1] - rgba[i2]) +
      Math.abs(rgba[i1 + 1] - rgba[i2 + 1]) +
      Math.abs(rgba[i1 + 2] - rgba[i2 + 2])
    );
  };

  for (let y = 0; y < height; y++) {
    for (let x = 1; x < width; x++) {
      const i1 = (y * width + (x - 1)) * 4;
      const i2 = (y * width + x) * 4;
      const d = l1Diff(i1, i2);
      if (d > 24) gradX[x] += d;
    }
  }

  for (let x = 0; x < width; x++) {
    for (let y = 1; y < height; y++) {
      const i1 = ((y - 1) * width + x) * 4;
      const i2 = (y * width + x) * 4;
      const d = l1Diff(i1, i2);
      if (d > 24) gradY[y] += d;
    }
  }

  return { gradX, gradY };
}

function findLocalGradPeaks(grad) {
  let maxG = 0;
  for (let i = 1; i < grad.length; i++) {
    if (grad[i] > maxG) maxG = grad[i];
  }
  const thresh = Math.max(255, maxG * 0.04);
  const peaks = [];
  for (let i = 2; i < grad.length - 1; i++) {
    if (grad[i] >= thresh && grad[i] > grad[i - 1] && grad[i] >= grad[i + 1]) {
      peaks.push(i);
    }
  }
  return peaks;
}

function estimateAxisPeriod(grad, length) {
  let totalEnergy = 0;
  let minIdx = length;
  let maxIdx = 0;
  for (let i = 1; i < length; i++) {
    totalEnergy += grad[i];
    if (grad[i] > 0) {
      if (i < minIdx) minIdx = i;
      if (i > maxIdx) maxIdx = i;
    }
  }

  if (totalEnergy <= 0 || maxIdx <= minIdx) {
    return { period: 1, phase: 0, excessScore: 0, spacingMode: 1 };
  }

  // Extract true local gradient maxima along this axis (immune to 2px blurred transition edges)
  const peaks = findLocalGradPeaks(grad);
  const diffCounts = new Int32Array(33);
  const smallDiffs = [];
  for (let k = 1; k < peaks.length; k++) {
    const d = peaks[k] - peaks[k - 1];
    if (d >= 1 && d <= 32) {
      diffCounts[d]++;
      if (d <= 24) smallDiffs.push(d);
    }
  }

  let bestStep = 1;
  let bestStepCount = 0;
  for (let s = 2; s < diffCounts.length; s++) {
    if (diffCounts[s] > bestStepCount) {
      bestStepCount = diffCounts[s];
      bestStep = s;
    }
  }

  // If the majority of true edge peaks are already 1px-apart (impossible under upscaled blocks >=2),
  // or too few peaks exist, keep native 1x1
  if (peaks.length < 6) {
    return { period: 1, phase: 0, excessScore: 0, spacingMode: 1 };
  }

  // Estimate mean fundamental spacing from lower-half / dense peak intervals (skipping large solid spans > 1.8 * mode)
  let estBase = bestStep;
  const nearMode = smallDiffs.filter((d) => d >= Math.max(2, bestStep - 2) && d <= bestStep + 2);
  if (nearMode.length >= 4) {
    estBase = nearMode.reduce((a, b) => a + b, 0) / nearMode.length;
  }

  // Score candidate period p in [1.8, 24] using peak alignment fraction minus expected random baseline
  const evalPeriod = (p) => {
    const phaseSteps = Math.max(10, Math.min(60, Math.round(p * 6)));
    let bestPhi = 0;
    let bestCaptured = 0;
    const captureRadius = p >= 6 ? 1.0 : (p >= 3 ? 0.6 : 0.45);

    for (let ps = 0; ps < phaseSteps; ps++) {
      const phi = (ps / phaseSteps) * p;
      let captured = 0;
      const used = new Uint8Array(length);
      for (let pos = phi; pos < length; pos += p) {
        const lo = Math.max(1, Math.ceil(pos - captureRadius));
        const hi = Math.min(length - 1, Math.floor(pos + captureRadius));
        const nearest = Math.round(pos);
        if (nearest >= 1 && nearest < length && !used[nearest]) {
          captured += grad[nearest];
          used[nearest] = 1;
        }
        for (let c = lo; c <= hi; c++) {
          if (!used[c]) {
            const dist = Math.abs(c - pos);
            const w = Math.max(0, 1 - dist / (captureRadius + 0.35));
            captured += grad[c] * w * 0.55;
            used[c] = 1;
          }
        }
      }
      if (captured > bestCaptured) {
        bestCaptured = captured;
        bestPhi = phi;
      }
    }

    const effectiveWidth = p >= 6 ? 1.85 : (p >= 3 ? 1.15 : 1.0);
    const capturedFraction = bestCaptured / totalEnergy;
    const expectedRandom = Math.min(0.95, effectiveWidth / p);
    return {
      period: Number(p.toFixed(2)),
      phase: Number(bestPhi.toFixed(2)),
      capturedFraction,
      excessScore: capturedFraction - expectedRandom,
    };
  };

  let best = { period: 1, phase: 0, capturedFraction: 1, excessScore: 0 };
  const maxP = Math.min(24, Math.floor((maxIdx - minIdx) / 4));

  // Coarse sweep across [2, maxP] plus dense 0.05 sweep around peak-spacing estimate
  for (let p = 2; p <= maxP; p += 0.5) {
    const cand = evalPeriod(p);
    if (cand.excessScore > best.excessScore) best = cand;
  }

  const refineRanges = [];
  if (estBase >= 2 && estBase <= maxP) {
    refineRanges.push([Math.max(1.8, estBase - 0.8), Math.min(maxP, estBase + 0.8)]);
  }
  if (best.period >= 2) {
    refineRanges.push([Math.max(1.8, best.period - 0.8), Math.min(maxP, best.period + 0.8)]);
  }
  for (const [lo, hi] of refineRanges) {
    for (let p = lo; p <= hi; p += 0.05) {
      const cand = evalPeriod(p);
      if (cand.excessScore > best.excessScore) best = cand;
    }
  }

  // If peak-spacing histogram overwhelmingly points to estBase (e.g. 2.35x or 3.75x) while
  // global phase-locked sweep suffered gentle diffusion warp across a tall/wide canvas,
  // trust estBase when consecutive peaks rarely/never occur at 1px spacing
  const spacingRatio = smallDiffs.length > 0 ? nearMode.length / smallDiffs.length : 0;
  if (peaks.length >= 12 && estBase >= 1.9 && spacingRatio >= 0.45 && diffCounts[1] <= peaks.length * 0.08) {
    if (best.period < 1.8 || best.excessScore < 0.09) {
      const estEval = evalPeriod(estBase);
      best = {
        period: Number(estBase.toFixed(2)),
        phase: estEval.phase,
        excessScore: Math.max(estEval.excessScore, Number((spacingRatio * 0.35).toFixed(4))),
      };
    } else {
      const estEval = evalPeriod(estBase);
      if (estEval.excessScore >= 0.09 && best.excessScore - estEval.excessScore < 0.06) {
        best = estEval;
      }
    }
  }

  // Check if image looks genuinely 1x1 (many 1px adjacent transitions and low periodicity)
  if (best.period < 1.8 || best.excessScore < 0.08) {
    return { period: 1, phase: 0, excessScore: Number(best.excessScore.toFixed(4)), spacingMode: bestStep };
  }

  return {
    period: best.period,
    phase: best.phase,
    excessScore: Number(best.excessScore.toFixed(4)),
    spacingMode: Number(estBase.toFixed(2)),
    peakCount: peaks.length,
  };
}

function estimateGridSpec(img, opts = {}) {
  const { width, height } = img;
  if (opts.scale && opts.scale >= 1) {
    const s = Number(opts.scale);
    return {
      mode: 'explicit',
      periodX: s,
      periodY: s,
      phaseX: 0,
      phaseY: 0,
      gradX: null,
      gradY: null,
    };
  }

  const exact = detectGridScale(img);
  if (exact.exactScale >= 2) {
    return {
      mode: 'exact-uniform',
      periodX: exact.exactScale,
      periodY: exact.exactScale,
      phaseX: 0,
      phaseY: 0,
      gradX: null,
      gradY: null,
    };
  }

  const { gradX, gradY } = buildEdgeProfiles(img);
  const ax = estimateAxisPeriod(gradX, width);
  const ay = estimateAxisPeriod(gradY, height);

  if (ax.period === 1 && ay.period === 1) {
    return {
      mode: 'native-1x1',
      periodX: 1,
      periodY: 1,
      phaseX: 0,
      phaseY: 0,
      gradX,
      gradY,
      ax,
      ay,
    };
  }

  let px = ax.period;
  let py = ay.period;
  if (px === 1 && py >= 1.8 && ay.excessScore >= 0.14) px = py;
  if (py === 1 && px >= 1.8 && ax.excessScore >= 0.14) py = px;
  if (px >= 1.8 && py >= 1.8 && Math.abs(px - py) <= 0.25) {
    const avgP = Number(((px + py) * 0.5).toFixed(2));
    px = avgP;
    py = avgP;
  }

  return {
    mode: 'adaptive-periodic',
    periodX: px,
    periodY: py,
    phaseX: ax.phase,
    phaseY: ay.phase,
    gradX,
    gradY,
    ax,
    ay,
  };
}

function buildAxisCuts(length, period, phase, grad) {
  if (period <= 1) {
    const cuts = new Int32Array(length + 1);
    for (let i = 0; i <= length; i++) cuts[i] = i;
    return cuts;
  }

  // Phase-locked loop (PLL) grid cut tracker: follows fractional periods and local edge peaks
  // without losing count across large solid background/interior spans.
  const cuts = [0];
  let ideal = phase;
  while (ideal - period >= 0) {
    ideal -= period;
  }
  if (ideal < period * 0.35) {
    ideal += period;
  }

  let maxGrad = 0;
  if (grad) {
    for (let i = 1; i < grad.length; i++) {
      if (grad[i] > maxGrad) maxGrad = grad[i];
    }
  }
  const snapThresh = Math.max(255, maxGrad * 0.035);
  const searchRadius = period >= 3.2 ? Math.max(1, Math.floor(period * 0.34)) : 1;

  while (ideal < length - period * 0.45) {
    let chosen = Math.round(ideal);
    if (grad && chosen > 0 && chosen < length) {
      let bestC = chosen;
      let bestG = grad[chosen] || 0;
      const lo = Math.max(1, Math.round(ideal) - searchRadius);
      const hi = Math.min(length - 1, Math.round(ideal) + searchRadius);
      for (let c = lo; c <= hi; c++) {
        // Favor exact peak near ideal position
        const score = grad[c];
        if (score >= snapThresh && score > bestG * 1.05) {
          bestG = score;
          bestC = c;
        }
      }
      if (bestG >= snapThresh) {
        chosen = bestC;
        // Softly pull PLL phase toward observed edge peak (prevents cumulative drift on fractional periods)
        ideal = ideal * 0.45 + chosen * 0.55;
      }
    }

    const prev = cuts[cuts.length - 1];
    if (chosen - prev >= Math.max(1, Math.floor(period * 0.5))) {
      cuts.push(chosen);
    }
    ideal += period;
  }

  if (length - cuts[cuts.length - 1] >= Math.max(1, Math.floor(period * 0.45))) {
    cuts.push(length);
  } else {
    cuts[cuts.length - 1] = length;
  }

  return Int32Array.from(cuts);
}

function resampleToGrid(img, gridSpec, opts = {}) {
  const { width, height, rgba } = img;
  if (gridSpec.periodX <= 1 && gridSpec.periodY <= 1) {
    return cloneImage(img);
  }

  const preserveAlpha = opts.binaryAlpha === false;
  const alphaCutoff = preserveAlpha ? 1 : (opts.alphaThreshold ?? 128);

  const xCuts = buildAxisCuts(
    width,
    gridSpec.periodX,
    gridSpec.phaseX,
    gridSpec.mode === 'adaptive-periodic' ? gridSpec.gradX : null,
  );
  const yCuts = buildAxisCuts(
    height,
    gridSpec.periodY,
    gridSpec.phaseY,
    gridSpec.mode === 'adaptive-periodic' ? gridSpec.gradY : null,
  );

  const outW = xCuts.length - 1;
  const outH = yCuts.length - 1;
  const outRgba = new Uint8Array(outW * outH * 4);
  const clusterTolSq = 18 * 18;

  for (let cy = 0; cy < outH; cy++) {
    const y0 = yCuts[cy];
    const y1 = yCuts[cy + 1];
    const ch = y1 - y0;
    const cyMid0 = y0 + ch * 0.25;
    const cyMid1 = y0 + ch * 0.75;

    for (let cx = 0; cx < outW; cx++) {
      const x0 = xCuts[cx];
      const x1 = xCuts[cx + 1];
      const cw = x1 - x0;
      const cxMid0 = x0 + cw * 0.25;
      const cxMid1 = x0 + cw * 0.75;

      let transWeight = 0;
      let opaqueWeight = 0;
      const samples = [];

      for (let y = y0; y < y1; y++) {
        const yCenter = ch >= 3 && y >= cyMid0 && y <= cyMid1;
        for (let x = x0; x < x1; x++) {
          const xCenter = cw >= 3 && x >= cxMid0 && x <= cxMid1;
          const w = (xCenter && yCenter) ? 2 : 1;
          const i = (y * width + x) * 4;
          const a = rgba[i + 3];
          if (a < alphaCutoff) {
            transWeight += w;
          } else {
            opaqueWeight += w;
            samples.push({ r: rgba[i], g: rgba[i + 1], b: rgba[i + 2], a, w });
          }
        }
      }

      const outIdx = (cy * outW + cx) * 4;
      if (samples.length === 0 || opaqueWeight < transWeight) {
        outRgba[outIdx + 3] = 0;
        continue;
      }

      // Cluster opaque pixels in cell so JPEG noise merges cleanly before choosing weighted medoid
      const clusters = [];
      for (const s of samples) {
        let hit = null;
        for (const cl of clusters) {
          if (rgbDistSq(s.r, s.g, s.b, cl.rMean, cl.gMean, cl.bMean) <= clusterTolSq) {
            hit = cl;
            break;
          }
        }
        if (hit) {
          hit.weight += s.w;
          hit.rSum += s.r * s.w;
          hit.gSum += s.g * s.w;
          hit.bSum += s.b * s.w;
          hit.rMean = hit.rSum / hit.weight;
          hit.gMean = hit.gSum / hit.weight;
          hit.bMean = hit.bSum / hit.weight;
          hit.items.push(s);
        } else {
          clusters.push({
            weight: s.w,
            rSum: s.r * s.w,
            gSum: s.g * s.w,
            bSum: s.b * s.w,
            rMean: s.r,
            gMean: s.g,
            bMean: s.b,
            items: [s],
          });
        }
      }

      clusters.sort((a, b) => b.weight - a.weight);
      const top = clusters[0];

      // Pick exact sample color in winning cluster closest to cluster center (never invents intermediate color)
      let bestSample = top.items[0];
      let bestD = Infinity;
      for (const item of top.items) {
        const d = rgbDistSq(item.r, item.g, item.b, top.rMean, top.gMean, top.bMean) - item.w * 2;
        if (d < bestD) {
          bestD = d;
          bestSample = item;
        }
      }

      const [r, g, b] = liftPureBlack(bestSample.r, bestSample.g, bestSample.b);
      outRgba[outIdx] = r;
      outRgba[outIdx + 1] = g;
      outRgba[outIdx + 2] = b;
      outRgba[outIdx + 3] = preserveAlpha ? bestSample.a : 255;
    }
  }

  return { width: outW, height: outH, rgba: outRgba };
}

function quantizePalette(img, maxColors = 24) {
  if (!maxColors || maxColors <= 0) {
    return { quantized: false, colorsBefore: 0, colorsAfter: 0 };
  }

  const { width, height, rgba } = img;
  const total = width * height;
  const freq = new Map();

  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (rgba[i + 3] === 0) continue;
    const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
    freq.set(key, (freq.get(key) || 0) + 1);
  }

  const colorsBefore = freq.size;
  if (colorsBefore <= maxColors) {
    return { quantized: false, colorsBefore, colorsAfter: colorsBefore };
  }

  // Step 1: Greedy merge very close near-duplicate colors (dist <= 10 perceptual) weighted by frequency
  let entries = [...freq.entries()]
    .map(([key, count]) => ({
      key,
      r: (key >> 16) & 0xff,
      g: (key >> 8) & 0xff,
      b: key & 0xff,
      count,
    }))
    .sort((a, b) => b.count - a.count);

  const merged = [];
  for (const e of entries) {
    let target = null;
    for (const m of merged) {
      if (perceptualDistSq(e.r, e.g, e.b, m.r, m.g, m.b) <= 180) {
        target = m;
        break;
      }
    }
    if (target) {
      target.count += e.count;
    } else {
      merged.push({ ...e });
    }
  }

  let palette;
  if (merged.length <= maxColors) {
    palette = merged.map((m) => liftPureBlack(m.r, m.g, m.b));
  } else {
    // Step 2: Weighted Furthest-Point Seeding + K-Means using sqrt(count) so small critical accents
    // (eye highlights, gold buttons, hue-shifted outlines) are preserved!
    const points = merged.map((m) => ({
      r: m.r,
      g: m.g,
      b: m.b,
      weight: Math.max(1, Math.sqrt(m.count)),
      count: m.count,
    }));

    const seeds = [points[0]];
    while (seeds.length < maxColors) {
      let bestPt = null;
      let bestScore = -1;
      for (const pt of points) {
        let minDist = Infinity;
        for (const s of seeds) {
          const d = perceptualDistSq(pt.r, pt.g, pt.b, s.r, s.g, s.b);
          if (d < minDist) minDist = d;
        }
        // Favor colors far from existing seeds, lightly weighted by sqrt(count)
        const score = minDist * Math.pow(pt.weight, 0.35);
        if (score > bestScore) {
          bestScore = score;
          bestPt = pt;
        }
      }
      if (!bestPt) break;
      seeds.push(bestPt);
    }

    let centroids = seeds.map((s) => [s.r, s.g, s.b]);
    for (let iter = 0; iter < 10; iter++) {
      const accum = Array.from({ length: centroids.length }, () => ({ r: 0, g: 0, b: 0, w: 0 }));
      for (const pt of points) {
        let bestIdx = 0;
        let bestD = Infinity;
        for (let ci = 0; ci < centroids.length; ci++) {
          const c = centroids[ci];
          const d = perceptualDistSq(pt.r, pt.g, pt.b, c[0], c[1], c[2]);
          if (d < bestD) {
            bestD = d;
            bestIdx = ci;
          }
        }
        accum[bestIdx].r += pt.r * pt.weight;
        accum[bestIdx].g += pt.g * pt.weight;
        accum[bestIdx].b += pt.b * pt.weight;
        accum[bestIdx].w += pt.weight;
      }

      for (let ci = 0; ci < centroids.length; ci++) {
        if (accum[ci].w > 0) {
          centroids[ci] = liftPureBlack(
            Math.round(accum[ci].r / accum[ci].w),
            Math.round(accum[ci].g / accum[ci].w),
            Math.round(accum[ci].b / accum[ci].w),
          );
        }
      }
    }

    // Snap centroids to actual dominant color near each cluster to keep native hues crisp
    palette = centroids.map((c) => {
      let bestPt = null;
      let bestD = Infinity;
      for (const pt of points) {
        const d = perceptualDistSq(pt.r, pt.g, pt.b, c[0], c[1], c[2]);
        if (d < bestD) {
          bestD = d;
          bestPt = pt;
        }
      }
      return bestPt ? liftPureBlack(bestPt.r, bestPt.g, bestPt.b) : c;
    });
  }

  // Map every visible pixel to nearest palette color via cache
  const cache = new Map();
  const afterSet = new Set();

  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (rgba[i + 3] === 0) continue;
    const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
    let mapped = cache.get(key);
    if (!mapped) {
      let bestP = palette[0];
      let bestD = Infinity;
      for (const cand of palette) {
        const d = perceptualDistSq(rgba[i], rgba[i + 1], rgba[i + 2], cand[0], cand[1], cand[2]);
        if (d < bestD) {
          bestD = d;
          bestP = cand;
        }
      }
      mapped = bestP;
      cache.set(key, mapped);
    }
    rgba[i] = mapped[0];
    rgba[i + 1] = mapped[1];
    rgba[i + 2] = mapped[2];
    afterSet.add((mapped[0] << 16) | (mapped[1] << 8) | mapped[2]);
  }

  return { quantized: true, colorsBefore, colorsAfter: afterSet.size };
}

function cleanAlphaAndFringe(img, bgTargetRgb, opts = {}) {
  const { width, height, rgba } = img;
  const binaryAlpha = opts.binaryAlpha !== false;
  const alphaThresh = opts.alphaThreshold ?? 128;
  const total = width * height;
  let clearedSemi = 0;
  let liftedBlack = 0;

  // Record which pixels were originally weak semi-transparent in case any end up isolated outside sprite
  const origAlpha = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    origAlpha[p] = rgba[p * 4 + 3];
  }

  for (let p = 0; p < total; p++) {
    const i = p * 4;
    const a = rgba[i + 3];
    if (a === 0) continue;

    if (binaryAlpha && a < 255) {
      if (a < alphaThresh) {
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
        rgba[i + 3] = 0;
        clearedSemi++;
        continue;
      }

      // Decontaminate against background color if available before snapping alpha to 255
      if (bgTargetRgb && a > 0) {
        const af = a / 255;
        rgba[i] = Math.max(0, Math.min(255, Math.round((rgba[i] - (1 - af) * bgTargetRgb[0]) / af)));
        rgba[i + 1] = Math.max(0, Math.min(255, Math.round((rgba[i + 1] - (1 - af) * bgTargetRgb[1]) / af)));
        rgba[i + 2] = Math.max(0, Math.min(255, Math.round((rgba[i + 2] - (1 - af) * bgTargetRgb[2]) / af)));
      }
      rgba[i + 3] = 255;
      clearedSemi++;
    }

    if (rgba[i] === 0 && rgba[i + 1] === 0 && rgba[i + 2] === 0) {
      const [lr, lg, lb] = liftPureBlack(0, 0, 0);
      rgba[i] = lr;
      rgba[i + 1] = lg;
      rgba[i + 2] = lb;
      liftedBlack++;
    }
  }

  // Prune isolated 1px detached specks and light/background-tinted halo pixels clinging outside outlines
  let prunedDust = 0;
  if (bgTargetRgb) {
    const [br, bg, bb] = bgTargetRgb;
    const dustTolSq = 40 * 40;
    const isTransparentAt = (px, py) => {
      if (px < 0 || py < 0 || px >= width || py >= height) return true;
      return rgba[(py * width + px) * 4 + 3] === 0;
    };

    for (let pass = 0; pass < 2; pass++) {
      const toErase = [];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const i = p * 4;
          if (rgba[i + 3] === 0) continue;

          const pr = rgba[i];
          const pg = rgba[i + 1];
          const pb = rgba[i + 2];
          const distToBg = Math.sqrt(rgbDistSq(pr, pg, pb, br, bg, bb));

          let orthoOpaque = 0;
          let touchesTrans = false;
          const orthoNbs = [
            [x - 1, y],
            [x + 1, y],
            [x, y - 1],
            [x, y + 1],
          ];
          const opaqueOrtho = [];
          for (const [nx, ny] of orthoNbs) {
            if (isTransparentAt(nx, ny)) {
              touchesTrans = true;
            } else {
              orthoOpaque++;
              opaqueOrtho.push([nx, ny, ny * width + nx]);
            }
          }

          if (orthoOpaque === 0 && distToBg * distToBg <= dustTolSq) {
            toErase.push(p);
            continue;
          }

          if (!touchesTrans || distToBg > 95) continue;

          // Check 8-neighbors: count interior (non-boundary) or similar-colored opaque neighbors
          let similarOpaque8 = 0;
          let similarInterior8 = 0;
          let minNeighborDistFromBg = Infinity;
          let maxNeighborDistFromBg = 0;
          let bestAlignHit = false;

          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              const ny = y + dy;
              if (isTransparentAt(nx, ny)) continue;
              const np = ny * width + nx;
              const ni = np * 4;
              const nr = rgba[ni];
              const ng = rgba[ni + 1];
              const nb = rgba[ni + 2];
              const nd = Math.sqrt(rgbDistSq(nr, ng, nb, br, bg, bb));
              if (nd < minNeighborDistFromBg) minNeighborDistFromBg = nd;
              if (nd > maxNeighborDistFromBg) maxNeighborDistFromBg = nd;

              if (rgbDistSq(pr, pg, pb, nr, ng, nb) <= 55 * 55) {
                similarOpaque8++;
                const nTouchesTrans =
                  isTransparentAt(nx - 1, ny) ||
                  isTransparentAt(nx + 1, ny) ||
                  isTransparentAt(nx, ny - 1) ||
                  isTransparentAt(nx, ny + 1);
                if (!nTouchesTrans) similarInterior8++;
              }

              // Check linear B -> F anti-aliasing segment match against darker/stronger neighbor
              if (nd >= distToBg + 45) {
                const vr = nr - br;
                const vg = ng - bg;
                const vb = nb - bb;
                const bfSq = vr * vr + vg * vg + vb * vb;
                if (bfSq >= 50 * 50) {
                  const dr = pr - br;
                  const dg = pg - bg;
                  const db = pb - bb;
                  const t = (dr * vr + dg * vg + db * vb) / bfSq;
                  if (t >= -0.05 && t <= 0.62) {
                    const perpR = dr - t * vr;
                    const perpG = dg - t * vg;
                    const perpB = db - t * vb;
                    if (perpR * perpR + perpG * perpG + perpB * perpB <= 30 * 30) {
                      bestAlignHit = true;
                    }
                  }
                }
              }
            }
          }

          // Case 1: Isolated/thin outer fringe sitting strictly outside a much-further-from-bg outline
          if (bestAlignHit && similarInterior8 === 0 && similarOpaque8 <= 2) {
            toErase.push(p);
            continue;
          }

          // Case 2: Orthogonal neighbors are ALL much darker/farther from background (e.g. light halo dot on dark suit/socks)
          let allOrthoFarFromBg = opaqueOrtho.length > 0;
          for (const [, , np] of opaqueOrtho) {
            const ni = np * 4;
            const nd = Math.sqrt(rgbDistSq(rgba[ni], rgba[ni + 1], rgba[ni + 2], br, bg, bb));
            if (nd < distToBg + 45) {
              allOrthoFarFromBg = false;
              break;
            }
          }
          if (allOrthoFarFromBg && similarInterior8 === 0) {
            toErase.push(p);
          }
        }
      }
      if (toErase.length === 0) break;
      for (const p of toErase) {
        const i = p * 4;
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
        rgba[i + 3] = 0;
        prunedDust++;
      }
    }
  }

  return { clearedSemi, liftedBlack, prunedDust };
}

function removeStrayUniformSpeckles(img) {
  const { width, height, rgba } = img;
  const replacements = [];
  const maxDiffSq = 45 * 45;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3] === 0) continue;
      const curKey = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];

      const counts = new Map();
      let allOpaque = true;
      for (let dy = -1; dy <= 1 && allOpaque; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const ni = ((y + dy) * width + (x + dx)) * 4;
          if (rgba[ni + 3] === 0) {
            allOpaque = false;
            break;
          }
          const k = (rgba[ni] << 16) | (rgba[ni + 1] << 8) | rgba[ni + 2];
          counts.set(k, (counts.get(k) || 0) + 1);
        }
      }
      if (!allOpaque) continue;

      let domKey = -1;
      let domCount = 0;
      for (const [k, c] of counts.entries()) {
        if (c > domCount) {
          domCount = c;
          domKey = k;
        }
      }
      if (domCount >= 7 && domKey !== curKey) {
        const mr = (domKey >> 16) & 0xff;
        const mg = (domKey >> 8) & 0xff;
        const mb = domKey & 0xff;
        if (rgbDistSq(rgba[i], rgba[i + 1], rgba[i + 2], mr, mg, mb) <= maxDiffSq) {
          replacements.push([i, mr, mg, mb]);
        }
      }
    }
  }

  for (const [i, r, g, b] of replacements) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
  }
  return replacements.length;
}

function upscaleInteger(img, scale) {
  if (!scale || scale <= 1) return img;
  const s = Math.max(1, Math.round(scale));
  const outW = img.width * s;
  const outH = img.height * s;
  const outRgba = new Uint8Array(outW * outH * 4);

  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const src = (y * img.width + x) * 4;
      for (let dy = 0; dy < s; dy++) {
        for (let dx = 0; dx < s; dx++) {
          const dst = ((y * s + dy) * outW + (x * s + dx)) * 4;
          outRgba[dst] = img.rgba[src];
          outRgba[dst + 1] = img.rgba[src + 1];
          outRgba[dst + 2] = img.rgba[src + 2];
          outRgba[dst + 3] = img.rgba[src + 3];
        }
      }
    }
  }
  return { width: outW, height: outH, rgba: outRgba };
}

function cleanPixelArt(inputPath, outputPath, opts = {}) {
  const srcImg = decodePng(inputPath);
  const workImg = cloneImage(srcImg);

  // 1. Background detection & perimeter flood fill before resampling so border noise doesn't contaminate edges
  const bgInfo = detectBorderBackground(workImg, opts);
  const bgResult = removeBackgroundFloodFill(workImg, bgInfo, opts);

  // 2. Estimate grid period & cut lines (skip scaling if already native 1x1)
  const gridSpec = estimateGridSpec(workImg, opts);

  // 3. Center-weighted mode/medoid resample into native 1x1 logical grid
  const cleanedImg = resampleToGrid(workImg, gridSpec, opts);

  // 4. Clean residual alpha fringe + lift #000000 before quantization
  const fringePre = cleanAlphaAndFringe(cleanedImg, bgInfo.targetRgb, opts);

  // 5. Quantize palette to <= maxColors (default 24, matching Skill's 2-25 color rule)
  const maxColors = opts.maxColors === undefined ? 24 : opts.maxColors;
  const quantResult = quantizePalette(cleanedImg, maxColors);

  // Step 5.5: Remove stray 1px compression speckles inside uniform fills (>=7 identical opaque 8-neighbors & small color diff)
  const denoisedSpeckles = opts.denoise === false ? 0 : removeStrayUniformSpeckles(cleanedImg);

  // 6. Final alpha & #000000 sweep
  const fringePost = cleanAlphaAndFringe(cleanedImg, bgInfo.targetRgb, opts);

  // 7. Optional integer upscale (default 1 = true native 1x1 game-ready PNG)
  const outScale = opts.outScale && opts.outScale > 1 ? Math.round(opts.outScale) : 1;
  const finalImg = upscaleInteger(cleanedImg, outScale);

  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, encodePng(finalImg));

  // Run inspectImage on the final saved PNG to return full objective QA metrics
  const inspection = inspectImage(outputPath, { even: outScale >= 2 });

  return {
    input: inputPath,
    output: outputPath,
    inputSize: `${srcImg.width}x${srcImg.height}`,
    nativeCleanedSize: `${cleanedImg.width}x${cleanedImg.height}`,
    outputSize: `${finalImg.width}x${finalImg.height}`,
    outputScale: outScale,
    detectedGrid: {
      mode: gridSpec.mode,
      periodX: gridSpec.periodX,
      periodY: gridSpec.periodY,
      phaseX: gridSpec.phaseX,
      phaseY: gridSpec.phaseY,
    },
    background: bgResult,
    quantization: quantResult,
    denoisedSpeckles,
    fringeCleanup: {
      clearedSemiPixels: fringePre.clearedSemi + fringePost.clearedSemi,
      liftedPureBlackPixels: fringePre.liftedBlack + fringePost.liftedBlack,
      prunedDustPixels: fringePre.prunedDust + fringePost.prunedDust,
    },
    inspection,
  };
}

function parseArgs(args) {
  const positional = [];
  const opts = {
    bg: 'auto',
    bgTol: 22,
    bgChecker: false,
    fillHoles: false,
    scale: null,
    outScale: 1,
    maxColors: 24,
    binaryAlpha: true,
    alphaThreshold: 128,
    denoise: true,
    json: false,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = args[i + 1];
    if (a === '--bg' && next) { opts.bg = next; i++; }
    else if (a === '--bg-tol' && next) { opts.bgTol = parseInt(next, 10); i++; }
    else if (a === '--bg-checker') { opts.bgChecker = true; }
    else if (a === '--fill-holes') { opts.fillHoles = true; }
    else if (a === '--scale' && next) { opts.scale = parseFloat(next); i++; }
    else if (a === '--out-scale' && next) { opts.outScale = parseInt(next, 10); i++; }
    else if (a === '--max-colors' && next) { opts.maxColors = parseInt(next, 10); i++; }
    else if (a === '--keep-alpha') { opts.binaryAlpha = false; }
    else if (a === '--alpha-threshold' && next) { opts.alphaThreshold = parseInt(next, 10); i++; }
    else if (a === '--no-denoise') { opts.denoise = false; }
    else if (a === '--json') { opts.json = true; }
    else if (!a.startsWith('-')) { positional.push(a); }
    else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  return { positional, opts };
}

function printUsage() {
  console.log(`Usage:
  node pixelart_clean.mjs <input.{png,jpg,webp}> <output.png> [options]

Options:
  --scale N             Override detected grid block size (e.g. 4 or 8)
  --out-scale N         Integer upscale factor for output (default: 1 for native 1x1)
  --max-colors N        Max visible palette colors (default: 24; 0 to disable)
  --bg auto|flood|keep|#RRGGBB
                        Background handling (default: auto)
  --bg-tol N            Flood-fill RGB color tolerance (default: 22)
  --bg-checker          Also match secondary checkerboard corner color
  --fill-holes          Also remove tiny enclosed background-colored holes
  --keep-alpha          Preserve semi-transparent pixels instead of binary alpha
  --alpha-threshold N   Threshold for binary alpha snap (default: 128)
  --no-denoise          Disable stray uniform interior speckle cleanup
  --json                Output structured JSON report`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  const { positional, opts } = parseArgs(args);
  if (positional.length < 2) {
    printUsage();
    process.exit(1);
  }

  const report = cleanPixelArt(positional[0], positional[1], opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Cleaned: ${report.input} -> ${report.output}`);
    console.log(`Size: ${report.inputSize} -> native ${report.nativeCleanedSize} (output: ${report.outputSize})`);
    console.log(`Grid: ${report.detectedGrid.mode} (${report.detectedGrid.periodX}x${report.detectedGrid.periodY})`);
    console.log(`Background: ${report.background.reason} (${report.background.removedPixels} px removed)`);
    console.log(`Colors: ${report.inspection.visiblePaletteColors} (before quant: ${report.quantization.colorsBefore || report.inspection.visiblePaletteColors})`);
    console.log(`QA Status: ${report.inspection.status}`);
    for (const issue of report.inspection.issues) {
      console.log(`  - [ISSUE:${issue.code}] ${issue.message}`);
    }
    for (const w of report.inspection.warnings) {
      console.log(`  - [WARN:${w.code}] ${w.message}`);
    }
  }
  process.exit(report.inspection.status === 'PASS' ? 0 : 2);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const entryPath = path.resolve(process.argv[1]);
  if (process.platform === 'win32') {
    return selfPath.toLowerCase() === entryPath.toLowerCase();
  }
  return selfPath === entryPath;
}

export {
  cleanPixelArt,
  detectBorderBackground,
  removeBackgroundFloodFill,
  estimateGridSpec,
  resampleToGrid,
  quantizePalette,
  cleanAlphaAndFringe,
  upscaleInteger,
};

if (isMainModule()) {
  main();
}
