#!/usr/bin/env node
/**
 * Zero-dependency PNG pixel art acceptance checker, even-grid validator,
 * visual grid overlay generator, and dual-background previewer.
 * Supports 1/2/4/8-bit non-interlaced PNGs (Grayscale, RGB, Indexed, Gray+Alpha, RGBA).
 *
 * Usage:
 *   node scripts/pixelart_check.mjs check-grid <input.png> [--scale N] [--overlay grid.png] [--json]
 *   node scripts/pixelart_check.mjs inspect <input.png> [--even] [--scale N] [--json]
 *   node scripts/pixelart_check.mjs preview <input.png> <output.png> [--scale N] [--light #F2F3F5] [--dark #181A20] [--gap 16]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function loadPngBuffer(filePath) {
  const rawBuf = fs.readFileSync(filePath);
  if (rawBuf.length >= 8 && rawBuf.subarray(0, 8).equals(PNG_SIG)) {
    return rawBuf;
  }

  const tmpPng = path.join(
    os.tmpdir(),
    `pixelart_check_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}.png`,
  );
  const absInput = path.resolve(filePath);

  const tryConvert = (cmd, args, extraEnv = {}) => {
    const res = spawnSync(cmd, args, {
      stdio: 'ignore',
      env: { ...process.env, ...extraEnv },
      shell: false,
    });
    return res.status === 0 && fs.existsSync(tmpPng);
  };

  try {
    const pyScript = 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGBA").save(sys.argv[2], "PNG")';
    const converted =
      tryConvert('python3', ['-c', pyScript, absInput, tmpPng]) ||
      tryConvert('python', ['-c', pyScript, absInput, tmpPng]) ||
      tryConvert('magick', [absInput, tmpPng]) ||
      tryConvert('ffmpeg', ['-y', '-loglevel', 'error', '-i', absInput, tmpPng]) ||
      (process.platform === 'win32' && tryConvert(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Add-Type -AssemblyName System.Drawing; $b = [System.Drawing.Bitmap]::FromFile($env:PA_SRC); $b.Save($env:PA_DST, [System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose()',
        ],
        { PA_SRC: absInput, PA_DST: tmpPng },
      ));

    if (!converted) {
      throw new Error(
        `Input is not a PNG (${filePath}) and automatic conversion failed. Convert to PNG or install Pillow/ffmpeg/ImageMagick.`,
      );
    }
    return fs.readFileSync(tmpPng);
  } finally {
    if (fs.existsSync(tmpPng)) {
      fs.rmSync(tmpPng, { force: true });
    }
  }
}

function decodePng(filePath) {
  const buf = loadPngBuffer(filePath);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error(`Not a valid PNG file: ${filePath}`);
  }

  let offset = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}" in ${filePath}`);
    }
    const data = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!ihdr) throw new Error('Missing IHDR chunk');
  if (ihdr.interlace !== 0) throw new Error('Interlaced PNGs are not supported');
  if (![1, 2, 4, 8].includes(ihdr.bitDepth)) {
    throw new Error(`Unsupported bit depth: ${ihdr.bitDepth} (supported: 1, 2, 4, 8)`);
  }

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByType[ihdr.colorType];
  if (!channels) throw new Error(`Unsupported color type: ${ihdr.colorType}`);

  const { width, height, bitDepth, colorType } = ihdr;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bitsPerPixel = channels * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const expectedLen = (rowBytes + 1) * height;
  if (raw.length < expectedLen) {
    throw new Error(`Corrupt IDAT stream (expected >= ${expectedLen} bytes, got ${raw.length})`);
  }

  const unfilter = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const srcOff = y * (rowBytes + 1);
    const filterType = raw[srcOff];
    const dstOff = y * rowBytes;
    const prevOff = (y - 1) * rowBytes;

    for (let x = 0; x < rowBytes; x++) {
      const filt = raw[srcOff + 1 + x];
      const a = x >= bpp ? unfilter[dstOff + x - bpp] : 0;
      const b = y > 0 ? unfilter[prevOff + x] : 0;
      const c = (x >= bpp && y > 0) ? unfilter[prevOff + x - bpp] : 0;

      let val;
      if (filterType === 0) val = filt;
      else if (filterType === 1) val = (filt + a) & 0xff;
      else if (filterType === 2) val = (filt + b) & 0xff;
      else if (filterType === 3) val = (filt + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (filt + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unknown PNG filter type: ${filterType}`);

      unfilter[dstOff + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);

  const readSample = (rowStart, pxIdx) => {
    if (bitDepth === 8) return unfilter[rowStart + pxIdx];
    const bitPos = pxIdx * bitDepth;
    const byteVal = unfilter[rowStart + (bitPos >> 3)];
    const shift = 8 - bitDepth - (bitPos & 7);
    const mask = (1 << bitDepth) - 1;
    return (byteVal >> shift) & mask;
  };

  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const outIdx = (y * width + x) * 4;
      if (colorType === 6) {
        const i = rowStart + x * 4;
        rgba[outIdx] = unfilter[i];
        rgba[outIdx + 1] = unfilter[i + 1];
        rgba[outIdx + 2] = unfilter[i + 2];
        rgba[outIdx + 3] = unfilter[i + 3];
      } else if (colorType === 2) {
        const i = rowStart + x * 3;
        const r = unfilter[i];
        const g = unfilter[i + 1];
        const b = unfilter[i + 2];
        let a = 255;
        if (trns && trns.length >= 6) {
          const tr = trns.readUInt16BE(0);
          const tg = trns.readUInt16BE(2);
          const tb = trns.readUInt16BE(4);
          if (r === tr && g === tg && b === tb) a = 0;
        }
        rgba[outIdx] = r;
        rgba[outIdx + 1] = g;
        rgba[outIdx + 2] = b;
        rgba[outIdx + 3] = a;
      } else if (colorType === 3) {
        if (!palette) throw new Error('Indexed PNG missing PLTE chunk');
        const idx = readSample(rowStart, x);
        const pOff = idx * 3;
        rgba[outIdx] = palette[pOff] ?? 0;
        rgba[outIdx + 1] = palette[pOff + 1] ?? 0;
        rgba[outIdx + 2] = palette[pOff + 2] ?? 0;
        rgba[outIdx + 3] = (trns && idx < trns.length) ? trns[idx] : 255;
      } else if (colorType === 0) {
        const maxVal = (1 << bitDepth) - 1;
        const rawG = readSample(rowStart, x);
        const g = Math.round((rawG * 255) / maxVal);
        let a = 255;
        if (trns && trns.length >= 2 && rawG === trns.readUInt16BE(0)) a = 0;
        rgba[outIdx] = g;
        rgba[outIdx + 1] = g;
        rgba[outIdx + 2] = g;
        rgba[outIdx + 3] = a;
      } else if (colorType === 4) {
        const i = rowStart + x * 2;
        const g = unfilter[i];
        rgba[outIdx] = g;
        rgba[outIdx + 1] = g;
        rgba[outIdx + 2] = g;
        rgba[outIdx + 3] = unfilter[i + 1];
      }
    }
  }

  return { width, height, rgba };
}

function makeChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng({ width, height, rgba }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = width * 4 + 1;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y++) {
    const dst = y * rowStride;
    raw[dst] = 0; // filter None
    const src = y * width * 4;
    raw.set(rgba.subarray(src, src + width * 4), dst + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function packRgba(rgba, idx) {
  return (
    ((rgba[idx] << 24) |
      (rgba[idx + 1] << 16) |
      (rgba[idx + 2] << 8) |
      rgba[idx + 3]) >>> 0
  );
}

function inspectCells(img, scale) {
  const { width, height, rgba } = img;
  if (scale <= 1 || width % scale !== 0 || height % scale !== 0) {
    return {
      validDivisor: false,
      totalCells: 0,
      uniformCells: 0,
      uniformity: 0,
      visibleCells: 0,
      visibleUniformity: 0,
      brokenCells: [],
    };
  }
  const cols = width / scale;
  const rows = height / scale;
  let uniformCells = 0;
  let visibleCells = 0;
  let visibleUniformCells = 0;
  const totalCells = cols * rows;
  const brokenCells = [];

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const startX = cx * scale;
      const startY = cy * scale;
      const baseColor = packRgba(rgba, (startY * width + startX) * 4);
      let same = true;
      let hasVisible = false;
      for (let dy = 0; dy < scale; dy++) {
        const y = startY + dy;
        for (let dx = 0; dx < scale; dx++) {
          const x = startX + dx;
          const idx = (y * width + x) * 4;
          if (rgba[idx + 3] > 0) hasVisible = true;
          if (packRgba(rgba, idx) !== baseColor) {
            same = false;
          }
        }
      }
      if (hasVisible) {
        visibleCells++;
        if (same) visibleUniformCells++;
      }
      if (same) {
        uniformCells++;
      } else {
        brokenCells.push({ cellX: cx, cellY: cy, pixelX: startX, pixelY: startY });
      }
    }
  }

  return {
    validDivisor: true,
    totalCells,
    uniformCells,
    uniformity: totalCells > 0 ? uniformCells / totalCells : 0,
    visibleCells,
    visibleUniformity: visibleCells > 0 ? visibleUniformCells / visibleCells : 0,
    brokenCells,
  };
}

function detectGridScale(img) {
  const { width, height } = img;
  const maxCandidate = Math.min(64, Math.floor(Math.min(width, height) / 2));
  let bestUniformScale = 1;
  let bestEvenUniformScale = 1;
  let bestCloseScale = null;
  let bestCloseScore = 0;
  let bestCloseEvenScale = null;
  let bestCloseEvenScore = 0;
  let foundHighClose = false;
  let foundHighCloseEven = false;

  for (let s = maxCandidate; s >= 2; s--) {
    if (width % s !== 0 || height % s !== 0) continue;
    const res = inspectCells(img, s);
    if (res.uniformity === 1) {
      if (bestUniformScale === 1) bestUniformScale = s;
      if (s % 2 === 0 && bestEvenUniformScale === 1) bestEvenUniformScale = s;
    } else {
      const score = res.visibleCells > 0 ? res.visibleUniformity : res.uniformity;
      if (!foundHighClose && (score >= 0.9 || score > bestCloseScore)) {
        bestCloseScore = score;
        bestCloseScale = s;
        if (score >= 0.9) foundHighClose = true;
      }
      if (
        s % 2 === 0 &&
        !foundHighCloseEven &&
        (score >= 0.9 || score > bestCloseEvenScore)
      ) {
        bestCloseEvenScore = score;
        bestCloseEvenScale = s;
        if (score >= 0.9) foundHighCloseEven = true;
      }
    }
  }

  return {
    exactScale: bestUniformScale,
    exactEvenScale: bestEvenUniformScale,
    approximateScale: bestCloseScale,
    approximateUniformity: Number(bestCloseScore.toFixed(4)),
    approximateEvenScale: bestCloseEvenScale,
    approximateEvenUniformity: Number(bestCloseEvenScore.toFixed(4)),
  };
}

function findOddTransitions(img, mod = 2) {
  const { width, height, rgba } = img;
  let oddXEdges = 0;
  let oddYEdges = 0;
  const oddXSamples = [];
  const oddYSamples = [];

  for (let y = 0; y < height; y++) {
    for (let x = 1; x < width; x++) {
      const prev = packRgba(rgba, (y * width + (x - 1)) * 4);
      const cur = packRgba(rgba, (y * width + x) * 4);
      if (cur !== prev && x % mod !== 0) {
        oddXEdges++;
        if (oddXSamples.length < 10) oddXSamples.push([x, y]);
      }
    }
  }

  for (let y = 1; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const prev = packRgba(rgba, ((y - 1) * width + x) * 4);
      const cur = packRgba(rgba, (y * width + x) * 4);
      if (cur !== prev && y % mod !== 0) {
        oddYEdges++;
        if (oddYSamples.length < 10) oddYSamples.push([x, y]);
      }
    }
  }

  return { oddXEdges, oddYEdges, oddXSamples, oddYSamples };
}

function writeGridOverlay(img, scale, brokenCells, outputPath) {
  const { width, height, rgba } = img;
  // Upscale 1:1 if scale >= 4, or 2x if scale <= 2 so grid lines are easy to see without hiding cell contents
  const renderScale = scale <= 2 ? 2 : 1;
  const outW = width * renderScale;
  const outH = height * renderScale;
  const outRgba = new Uint8Array(outW * outH * 4);

  const brokenSet = new Set(brokenCells.map((c) => `${c.cellX},${c.cellY}`));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      // Composite transparent background onto subtle neutral checkerboard for visibility
      const checker = (((x >> 2) + (y >> 2)) & 1) === 0 ? 225 : 205;
      const sa = rgba[src + 3] / 255;
      let r = Math.round(rgba[src] * sa + checker * (1 - sa));
      let g = Math.round(rgba[src + 1] * sa + checker * (1 - sa));
      let b = Math.round(rgba[src + 2] * sa + checker * (1 - sa));

      const cx = Math.floor(x / scale);
      const cy = Math.floor(y / scale);
      if (brokenSet.has(`${cx},${cy}`)) {
        // Tint pseudo-pixel / broken cells in bright red
        r = Math.round(r * 0.4 + 255 * 0.6);
        g = Math.round(g * 0.4);
        b = Math.round(b * 0.4);
      }

      for (let dy = 0; dy < renderScale; dy++) {
        for (let dx = 0; dx < renderScale; dx++) {
          const ox = x * renderScale + dx;
          const oy = y * renderScale + dy;
          const isGridLine =
            (ox % (scale * renderScale) === 0) ||
            (oy % (scale * renderScale) === 0);
          const dst = (oy * outW + ox) * 4;
          if (isGridLine) {
            // Cyan grid lines, or bright yellow border on broken cells
            const isBroken = brokenSet.has(`${cx},${cy}`);
            outRgba[dst] = isBroken ? 255 : 0;
            outRgba[dst + 1] = isBroken ? 230 : 210;
            outRgba[dst + 2] = isBroken ? 0 : 255;
            outRgba[dst + 3] = 255;
          } else {
            outRgba[dst] = r;
            outRgba[dst + 1] = g;
            outRgba[dst + 2] = b;
            outRgba[dst + 3] = 255;
          }
        }
      }
    }
  }

  fs.writeFileSync(outputPath, encodePng({ width: outW, height: outH, rgba: outRgba }));
  return { outputPath, gridScale: scale, renderScale, outSize: `${outW}x${outH}` };
}

function checkEvenGrid(filePath, opts = {}) {
  const img = decodePng(filePath);
  const { width, height } = img;
  const grid = detectGridScale(img);
  const issues = [];

  let targetScale = opts.scale || null;
  if (targetScale !== null) {
    if (targetScale < 2 || targetScale % 2 !== 0) {
      issues.push({
        code: 'ODD_SCALE_TARGET',
        message: `Requested --scale ${targetScale} is not an even integer >= 2.`,
      });
    }
  } else {
    if (grid.exactEvenScale >= 2) {
      targetScale = grid.exactEvenScale;
    } else if (grid.approximateEvenScale && grid.approximateEvenUniformity >= 0.7) {
      targetScale = grid.approximateEvenScale;
    } else {
      targetScale = 2;
    }
  }

  if (width % 2 !== 0 || height % 2 !== 0) {
    issues.push({
      code: 'ODD_DIMENSIONS',
      message: `Image size ${width}x${height} is not even-aligned (width and height must be divisible by 2).`,
    });
  }

  if (targetScale >= 2 && (width % targetScale !== 0 || height % targetScale !== 0)) {
    issues.push({
      code: 'NOT_DIVISIBLE_BY_SCALE',
      message: `Image size ${width}x${height} is not divisible by grid scale ${targetScale}.`,
    });
  }

  const cellEval = inspectCells(img, targetScale);
  const parityCheck = findOddTransitions(img, targetScale >= 2 && targetScale % 2 === 0 ? targetScale : 2);

  if (cellEval.validDivisor && cellEval.brokenCells.length > 0) {
    issues.push({
      code: 'PSEUDO_PIXEL_DETECTED',
      message: `${cellEval.brokenCells.length} of ${cellEval.totalCells} ${targetScale}x${targetScale} cell(s) are non-uniform (pseudo-pixels / mixels / odd offsets). Sample pixel coords: ${JSON.stringify(cellEval.brokenCells.slice(0, 10).map((c) => [c.pixelX, c.pixelY]))}`,
    });
  } else if (!cellEval.validDivisor && (parityCheck.oddXEdges > 0 || parityCheck.oddYEdges > 0)) {
    issues.push({
      code: 'ODD_PIXEL_TRANSITIONS',
      message: `Detected ${parityCheck.oddXEdges} horizontal and ${parityCheck.oddYEdges} vertical color transitions off the ${targetScale}px grid (pseudo-pixels / sub-grid misalignment).`,
    });
  }

  if (grid.exactScale >= 2 && grid.exactScale % 2 !== 0 && grid.exactEvenScale === 1) {
    issues.push({
      code: 'ODD_NATIVE_GRID_SCALE',
      message: `Detected uniform grid scale is odd (${grid.exactScale}x), not an even grid multiple.`,
    });
  }

  let overlayInfo = null;
  if (opts.overlay) {
    overlayInfo = writeGridOverlay(img, targetScale, cellEval.brokenCells, opts.overlay);
  }

  return {
    file: filePath,
    width,
    height,
    evenDimensions: width % 2 === 0 && height % 2 === 0,
    checkedEvenScale: targetScale,
    exactUniformScale: grid.exactScale,
    exactEvenUniformScale: grid.exactEvenScale,
    totalCells: cellEval.totalCells,
    brokenCellCount: cellEval.brokenCells.length,
    brokenCellSamples: cellEval.brokenCells.slice(0, 10),
    oddXEdges: parityCheck.oddXEdges,
    oddYEdges: parityCheck.oddYEdges,
    overlay: overlayInfo,
    status: issues.length === 0 ? 'PASS' : 'NEEDS_FIX',
    issues,
  };
}

function rgbSaturationValue(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const s = max === 0 ? 0 : (max - min) / max;
  return { s, v: max };
}

function analyzeSoftWarnings(img, logicalScale) {
  const { width, height, rgba } = img;
  const scale = Math.max(1, logicalScale || 1);
  const cols = Math.floor(width / scale);
  const rows = Math.floor(height / scale);

  let visibleLogical = 0;
  let highSatLogical = 0;
  const cellColors = new Uint32Array(cols * rows);
  const cellAlpha = new Uint8Array(cols * rows);

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const px = cx * scale;
      const py = cy * scale;
      const i = (py * width + px) * 4;
      const a = rgba[i + 3];
      const idx = cy * cols + cx;
      cellAlpha[idx] = a;
      cellColors[idx] = packRgba(rgba, i);
      if (a > 0) {
        visibleLogical++;
        const { s, v } = rgbSaturationValue(rgba[i], rgba[i + 1], rgba[i + 2]);
        if (s > 0.75 && v > 0.4) {
          highSatLogical++;
        }
      }
    }
  }

  let isolatedCount = 0;
  const isolatedSamples = [];
  let checkerCount = 0;
  let doubleCount = 0;
  const doubleSamples = [];

  const colorAt = (x, y) => {
    if (x < 0 || y < 0 || x >= cols || y >= rows) return null;
    const i = y * cols + x;
    return cellAlpha[i] > 0 ? cellColors[i] : null;
  };

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const idx = cy * cols + cx;
      if (cellAlpha[idx] === 0) continue;
      const cur = cellColors[idx];

      let sameNeighbor = false;
      for (let dy = -1; dy <= 1 && !sameNeighbor; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          if (cellColors[ny * cols + nx] === cur) {
            sameNeighbor = true;
            break;
          }
        }
      }
      if (!sameNeighbor) {
        isolatedCount++;
        if (isolatedSamples.length < 10) isolatedSamples.push([cx * scale, cy * scale]);
      }

      // Detect L-shaped staircase doubles (ghosting/doubles on 1px lines)
      let isDouble = false;
      for (const [dx, dy] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
        if (
          colorAt(cx + dx, cy) === cur &&
          colorAt(cx, cy + dy) === cur &&
          colorAt(cx + dx, cy + dy) !== cur &&
          colorAt(cx - dx, cy) !== cur &&
          colorAt(cx, cy - dy) !== cur &&
          (
            colorAt(cx + dx, cy - dy) === cur ||
            colorAt(cx - dx, cy + dy) === cur ||
            colorAt(cx + 2 * dx, cy - dy) === cur ||
            colorAt(cx - dx, cy + 2 * dy) === cur
          )
        ) {
          isDouble = true;
          break;
        }
      }
      if (isDouble) {
        doubleCount++;
        if (doubleSamples.length < 10) doubleSamples.push([cx * scale, cy * scale]);
      }

      if (cx + 1 < cols && cy + 1 < rows) {
        const c00 = cur;
        const c10 = cellColors[cy * cols + (cx + 1)];
        const c01 = cellColors[(cy + 1) * cols + cx];
        const c11 = cellColors[(cy + 1) * cols + (cx + 1)];
        if (
          cellAlpha[cy * cols + (cx + 1)] > 0 &&
          cellAlpha[(cy + 1) * cols + cx] > 0 &&
          cellAlpha[(cy + 1) * cols + (cx + 1)] > 0 &&
          c00 === c11 &&
          c10 === c01 &&
          c00 !== c10
        ) {
          checkerCount++;
        }
      }
    }
  }

  const warnings = [];
  const highSaturationRatio = visibleLogical > 0 ? highSatLogical / visibleLogical : 0;
  const isolatedRatio = visibleLogical > 0 ? isolatedCount / visibleLogical : 0;
  const checkerDitherRatio = visibleLogical > 0 ? checkerCount / visibleLogical : 0;

  if (visibleLogical >= 16 && highSaturationRatio > 0.3) {
    warnings.push({
      code: 'HIGH_SATURATION_AREA',
      message: `${(highSaturationRatio * 100).toFixed(1)}% of visible area uses high saturation (S > 0.75, V > 0.40). Unless explicitly requested by the user, prefer desaturated midtones and avoid large high-saturation blocks.`,
    });
  }

  if (isolatedCount >= 5 && isolatedRatio >= 0.02) {
    warnings.push({
      code: 'ISOLATED_NOISE_PIXELS',
      message: `${isolatedCount} isolated 1-cell pixel(s) detected with no matching 8-neighbor (samples: ${JSON.stringify(isolatedSamples)}). Check for stray noise or unnecessary detail.`,
    });
  }

  if (checkerCount >= 12 && checkerDitherRatio > 0.15) {
    warnings.push({
      code: 'EXCESSIVE_DITHERING',
      message: `${(checkerDitherRatio * 100).toFixed(1)}% of visible pixels form 2x2 checkerboard dithering. Keep dithering restrained and localized to avoid a muddy/noisy look.`,
    });
  }

  if (doubleCount > 0) {
    warnings.push({
      code: 'POSSIBLE_LINE_DOUBLES',
      message: `${doubleCount} staircase L-double pixel(s) detected on 1-cell strokes (samples: ${JSON.stringify(doubleSamples)}). Clean up extra corner pixels for pixel-perfect lines without doubles/jaggies.`,
    });
  }

  return {
    highSaturationRatio: Number(highSaturationRatio.toFixed(4)),
    isolatedNoiseCount: isolatedCount,
    isolatedNoiseSamples: isolatedSamples,
    checkerboardDitherRatio: Number(checkerDitherRatio.toFixed(4)),
    lineDoublesCount: doubleCount,
    lineDoublesSamples: doubleSamples,
    warnings,
  };
}

function inspectImage(filePath, opts = {}) {
  const img = decodePng(filePath);
  const { width, height, rgba } = img;
  const totalPixels = width * height;

  const uniqueVisibleRgb = new Set();
  let semiTransparent = 0;
  let transparent = 0;
  let pureBlackVisible = 0;
  const semiSamples = [];
  const blackSamples = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const a = rgba[i + 3];

      if (a === 0) {
        transparent++;
        continue;
      }

      uniqueVisibleRgb.add((r << 16) | (g << 8) | b);

      if (a < 255) {
        semiTransparent++;
        if (semiSamples.length < 10) semiSamples.push([x, y, a]);
      }

      if (r === 0 && g === 0 && b === 0) {
        pureBlackVisible++;
        if (blackSamples.length < 10) blackSamples.push([x, y, a]);
      }
    }
  }

  const grid = detectGridScale(img);
  const effectiveWidth = Math.round(width / (grid.exactScale > 1 ? grid.exactScale : 1));
  const effectiveHeight = Math.round(height / (grid.exactScale > 1 ? grid.exactScale : 1));

  const visiblePixels = totalPixels - transparent;
  const logicalScale = grid.exactScale >= 2 ? grid.exactScale : 1;
  const semiLogical = Math.ceil(semiTransparent / (logicalScale * logicalScale));
  const semiRatio = visiblePixels > 0 ? semiTransparent / visiblePixels : 0;

  const issues = [];
  const extraWarnings = [];

  if (pureBlackVisible > 0) {
    issues.push({
      code: 'PURE_BLACK_VISIBLE',
      message: `${pureBlackVisible} visible pure-black (#000000) pixel(s) found. Replace pure black with light-aware shadow/outline colors (samples: ${JSON.stringify(blackSamples)}).`,
    });
  }
  if (semiTransparent > 0) {
    if (semiLogical > 12 || semiRatio > 0.05) {
      issues.push({
        code: 'EXCESSIVE_ANTI_ALIASING',
        message: `${semiTransparent} semi-transparent pixel(s) (${(semiRatio * 100).toFixed(1)}% of visible area, ~${semiLogical} logical cells). Excessive anti-aliasing makes pixel art muddy/dirty (samples: ${JSON.stringify(semiSamples)}).`,
      });
    } else {
      extraWarnings.push({
        code: 'MINOR_ANTI_ALIASING',
        message: `${semiTransparent} semi-transparent pixel(s) detected (~${semiLogical} logical cell(s), ${(semiRatio * 100).toFixed(1)}%). Confirm this is intentional restrained anti-aliasing rather than accidental blur (samples: ${JSON.stringify(semiSamples)}).`,
      });
    }
  }
  if (uniqueVisibleRgb.size > 25) {
    extraWarnings.push({
      code: 'EXCESSIVE_PALETTE_COLORS',
      message: `${uniqueVisibleRgb.size} visible palette colors detected. Unless explicitly requested by the user, keep total colors around 2–25.`,
    });
  }
  if (
    grid.exactScale === 1 &&
    width >= 64 &&
    height >= 64 &&
    grid.approximateScale !== null &&
    grid.approximateScale >= 2 &&
    grid.approximateUniformity >= 0.88
  ) {
    issues.push({
      code: 'NEAR_GRID_MISALIGNMENT',
      message: `Looks like ${grid.approximateScale}x upscaled pixel art (${(grid.approximateUniformity * 100).toFixed(1)}% block uniformity) with misaligned/mixed pixels. Verify with Pixel Art Fixer and redraw misaligned parts at target resolution.`,
    });
  }

  let evenReport = null;
  if (opts.even) {
    evenReport = checkEvenGrid(filePath, { scale: opts.scale || null });
    for (const issue of evenReport.issues) {
      issues.push(issue);
    }
  }

  const soft = analyzeSoftWarnings(img, logicalScale);

  return {
    file: filePath,
    width,
    height,
    evenDimensions: width % 2 === 0 && height % 2 === 0,
    totalPixels,
    visiblePaletteColors: uniqueVisibleRgb.size,
    transparentPixels: transparent,
    semiTransparentPixels: semiTransparent,
    pureBlackVisiblePixels: pureBlackVisible,
    pureBlackSamples: blackSamples,
    semiTransparentSamples: semiSamples,
    exactIntegerGridScale: grid.exactScale,
    exactEvenGridScale: grid.exactEvenScale,
    effectiveNativeSize: `${effectiveWidth}x${effectiveHeight}`,
    highSaturationRatio: soft.highSaturationRatio,
    isolatedNoiseCount: soft.isolatedNoiseCount,
    checkerboardDitherRatio: soft.checkerboardDitherRatio,
    lineDoublesCount: soft.lineDoublesCount,
    evenGridCheck: evenReport,
    status: issues.length === 0 ? 'PASS' : 'NEEDS_FIX',
    issues,
    warnings: [...extraWarnings, ...soft.warnings],
  };
}

function parseHexColor(hex) {
  const clean = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid hex color: ${hex} (expected #RRGGBB)`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function createDualPreview(inputPath, outputPath, opts) {
  const img = decodePng(inputPath);
  const { width, height, rgba } = img;
  const scale = Math.max(1, opts.scale || 1);
  const gap = Math.max(0, opts.gap ?? 16);
  const padding = Math.max(0, opts.padding ?? 16);

  const lightRgb = parseHexColor(opts.light);
  const darkRgb = parseHexColor(opts.dark);

  const panelW = width * scale + padding * 2;
  const panelH = height * scale + padding * 2;
  const outW = panelW * 2 + gap;
  const outH = panelH;
  const outRgba = new Uint8Array(outW * outH * 4);

  for (let i = 0; i < outRgba.length; i += 4) {
    outRgba[i] = 128;
    outRgba[i + 1] = 128;
    outRgba[i + 2] = 128;
    outRgba[i + 3] = 255;
  }

  const fillPanel = (offsetX, bgRgb) => {
    for (let y = 0; y < panelH; y++) {
      for (let x = 0; x < panelW; x++) {
        const dst = (y * outW + (offsetX + x)) * 4;
        outRgba[dst] = bgRgb[0];
        outRgba[dst + 1] = bgRgb[1];
        outRgba[dst + 2] = bgRgb[2];
        outRgba[dst + 3] = 255;
      }
    }

    for (let sy = 0; sy < height; sy++) {
      for (let sx = 0; sx < width; sx++) {
        const src = (sy * width + sx) * 4;
        const sr = rgba[src];
        const sg = rgba[src + 1];
        const sb = rgba[src + 2];
        const sa = rgba[src + 3] / 255;
        if (sa === 0) continue;

        const r = Math.round(sr * sa + bgRgb[0] * (1 - sa));
        const g = Math.round(sg * sa + bgRgb[1] * (1 - sa));
        const b = Math.round(sb * sa + bgRgb[2] * (1 - sa));

        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const ox = offsetX + padding + sx * scale + dx;
            const oy = padding + sy * scale + dy;
            const dst = (oy * outW + ox) * 4;
            outRgba[dst] = r;
            outRgba[dst + 1] = g;
            outRgba[dst + 2] = b;
            outRgba[dst + 3] = 255;
          }
        }
      }
    }
  };

  fillPanel(0, lightRgb);
  fillPanel(panelW + gap, darkRgb);

  fs.writeFileSync(outputPath, encodePng({ width: outW, height: outH, rgba: outRgba }));
  return {
    input: inputPath,
    output: outputPath,
    inputSize: `${width}x${height}`,
    previewScale: scale,
    lightBg: opts.light,
    darkBg: opts.dark,
    outputSize: `${outW}x${outH}`,
  };
}

function renderSheetBaselineOverlay(img, frameW, frameH, frames, dominantBottomY, logicalScale, outputPath) {
  const { width, rgba } = img;
  const cols = width / frameW;
  const renderScale = logicalScale <= 2 && frameW <= 64 ? 4 : (frameW <= 64 ? 2 : 1);
  const cellW = frameW * renderScale;
  const cellH = frameH * renderScale;
  const outW = cols * cellW;
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const outH = rows * cellH;
  const outRgba = new Uint8Array(outW * outH * 4);

  const frameMap = new Map(frames.map((f) => [f.frameIndex, f]));

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const bg = ((r + c) & 1) === 0 ? [238, 240, 244] : [224, 228, 234];
      const offX = c * cellW;
      const offY = r * cellH;

      for (let fy = 0; fy < frameH; fy++) {
        for (let fx = 0; fx < frameW; fx++) {
          const sx = c * frameW + fx;
          const sy = r * frameH + fy;
          const src = (sy * width + sx) * 4;
          const sa = rgba[src + 3] / 255;
          const pr = Math.round(rgba[src] * sa + bg[0] * (1 - sa));
          const pg = Math.round(rgba[src + 1] * sa + bg[1] * (1 - sa));
          const pb = Math.round(rgba[src + 2] * sa + bg[2] * (1 - sa));

          for (let dy = 0; dy < renderScale; dy++) {
            for (let dx = 0; dx < renderScale; dx++) {
              const ox = offX + fx * renderScale + dx;
              const oy = offY + fy * renderScale + dy;
              const dst = (oy * outW + ox) * 4;
              outRgba[dst] = pr;
              outRgba[dst + 1] = pg;
              outRgba[dst + 2] = pb;
              outRgba[dst + 3] = 255;
            }
          }
        }
      }

      // Frame border (subtle gray)
      for (let x = 0; x < cellW; x++) {
        const dTop = (offY * outW + (offX + x)) * 4;
        outRgba[dTop] = 160; outRgba[dTop + 1] = 165; outRgba[dTop + 2] = 175;
      }
      for (let y = 0; y < cellH; y++) {
        const dLeft = ((offY + y) * outW + offX) * 4;
        outRgba[dLeft] = 160; outRgba[dLeft + 1] = 165; outRgba[dLeft + 2] = 175;
      }

      // Draw bounding box in cyan for non-empty frame
      const f = frameMap.get(idx);
      if (f && !f.empty) {
        const bx0 = offX + f.minX * renderScale;
        const bx1 = offX + (f.maxX + 1) * renderScale - 1;
        const by0 = offY + f.minY * renderScale;
        const by1 = offY + (f.maxY + 1) * renderScale - 1;
        for (let x = bx0; x <= bx1; x++) {
          for (const y of [by0, by1]) {
            const dst = (y * outW + x) * 4;
            outRgba[dst] = 0; outRgba[dst + 1] = 180; outRgba[dst + 2] = 220;
          }
        }
        for (let y = by0; y <= by1; y++) {
          for (const x of [bx0, bx1]) {
            const dst = (y * outW + x) * 4;
            outRgba[dst] = 0; outRgba[dst + 1] = 180; outRgba[dst + 2] = 220;
          }
        }
      }

      // Draw ground baseline ruler in bright red across entire frame width
      if (dominantBottomY !== null) {
        const baseScreenY = offY + Math.min(cellH - 1, (dominantBottomY + 1) * renderScale - 1);
        for (let x = 0; x < cellW; x++) {
          const dst = (baseScreenY * outW + (offX + x)) * 4;
          outRgba[dst] = 235; outRgba[dst + 1] = 40; outRgba[dst + 2] = 40;
        }
      }
    }
  }

  fs.writeFileSync(outputPath, encodePng({ width: outW, height: outH, rgba: outRgba }));
  return { outputPath, renderScale, outSize: `${outW}x${outH}` };
}

function median(nums) {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function checkSheet(filePath, opts = {}) {
  const img = decodePng(filePath);
  const { width, height, rgba } = img;

  let frameW = opts.frameW || null;
  let frameH = opts.frameH || null;
  if ((!frameW || !frameH) && opts.cols && opts.rows) {
    frameW = Math.floor(width / opts.cols);
    frameH = Math.floor(height / opts.rows);
  }
  if (!frameW || !frameH || frameW <= 0 || frameH <= 0) {
    throw new Error('Must specify valid --frame-w & --frame-h, or --cols & --rows');
  }

  const issues = [];
  const warnings = [];
  if (width % frameW !== 0 || height % frameH !== 0) {
    issues.push({
      code: 'SHEET_DIMENSION_MISMATCH',
      message: `Sheet size ${width}x${height} is not evenly divisible by frame size ${frameW}x${frameH}.`,
    });
    return {
      file: filePath,
      width,
      height,
      frameSize: `${frameW}x${frameH}`,
      status: 'NEEDS_FIX',
      issues,
      warnings,
      frames: [],
    };
  }

  const cols = width / frameW;
  const rows = height / frameH;
  const grid = detectGridScale(img);
  const logicalScale = grid.exactScale >= 2 ? grid.exactScale : 1;

  const frames = [];
  const nonEmpty = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const frameIndex = r * cols + c;
      let minX = frameW;
      let minY = frameH;
      let maxX = -1;
      let maxY = -1;
      let sumX = 0;
      let visiblePixels = 0;

      for (let fy = 0; fy < frameH; fy++) {
        for (let fx = 0; fx < frameW; fx++) {
          const sx = c * frameW + fx;
          const sy = r * frameH + fy;
          const a = rgba[(sy * width + sx) * 4 + 3];
          if (a === 0) continue;
          visiblePixels++;
          sumX += fx;
          if (fx < minX) minX = fx;
          if (fx > maxX) maxX = fx;
          if (fy < minY) minY = fy;
          if (fy > maxY) maxY = fy;
        }
      }

      if (visiblePixels === 0) {
        frames.push({ frameIndex, row: r, col: c, empty: true });
      } else {
        const entry = {
          frameIndex,
          row: r,
          col: c,
          empty: false,
          minX,
          minY,
          maxX,
          maxY,
          bottomY: maxY,
          centerX: Number((sumX / visiblePixels).toFixed(2)),
          visiblePixels,
          logicalArea: Number((visiblePixels / (logicalScale * logicalScale)).toFixed(2)),
        };
        frames.push(entry);
        nonEmpty.push(entry);
      }
    }
  }

  if (nonEmpty.length === 0) {
    issues.push({
      code: 'NO_VISIBLE_FRAMES',
      message: 'All frames in sprite sheet are completely transparent.',
    });
  }

  let dominantBottomY = null;
  let medianArea = 0;
  let medianCenterX = 0;

  if (nonEmpty.length > 0) {
    const bottomCounts = new Map();
    for (const f of nonEmpty) {
      bottomCounts.set(f.bottomY, (bottomCounts.get(f.bottomY) || 0) + 1);
    }
    let bestBottomCount = -1;
    for (const [by, cnt] of bottomCounts.entries()) {
      if (cnt > bestBottomCount || (cnt === bestBottomCount && by > dominantBottomY)) {
        bestBottomCount = cnt;
        dominantBottomY = by;
      }
    }

    medianArea = median(nonEmpty.map((f) => f.logicalArea));
    medianCenterX = median(nonEmpty.map((f) => f.centerX));

    const belowGround = [];
    const aboveGround = [];
    const volumeJumps = [];
    const centerDrifts = [];

    for (const f of nonEmpty) {
      const diffLogicalY = Math.round((f.bottomY - dominantBottomY) / logicalScale);
      f.bottomOffsetLogical = diffLogicalY;
      if (diffLogicalY > 0) {
        belowGround.push(`#${f.frameIndex}(+${diffLogicalY}px)`);
      } else if (diffLogicalY < 0) {
        aboveGround.push(`#${f.frameIndex}(${diffLogicalY}px)`);
      }

      if (medianArea > 0) {
        const areaDelta = Math.abs(f.logicalArea - medianArea) / medianArea;
        if (areaDelta > 0.35) {
          volumeJumps.push(`#${f.frameIndex}(${f.logicalArea} vs med ${medianArea})`);
        }
      }

      const centerDeltaLogical = Math.abs(f.centerX - medianCenterX) / logicalScale;
      if (centerDeltaLogical > 2) {
        centerDrifts.push(`#${f.frameIndex}(dx=${centerDeltaLogical.toFixed(1)}px)`);
      }
    }

    if (belowGround.length > 0) {
      issues.push({
        code: 'FOOT_BELOW_BASELINE',
        message: `Frame(s) sink below dominant ground baseline (y=${dominantBottomY}): ${belowGround.join(', ')}. Fix foot baseline alignment.`,
      });
    }
    if (aboveGround.length > 0) {
      warnings.push({
        code: 'FOOT_ABOVE_BASELINE',
        message: `Frame(s) sit above dominant ground baseline (y=${dominantBottomY}): ${aboveGround.join(', ')}. Verify if intentional airborne/step pose or unintended foot drift.`,
      });
    }
    if (volumeJumps.length > 0) {
      warnings.push({
        code: 'FRAME_VOLUME_VARIATION',
        message: `Frame(s) differ >35% from median visible area (${medianArea} logical px): ${volumeJumps.join(', ')}. Check torso/volume consistency.`,
      });
    }
    if (centerDrifts.length > 0) {
      warnings.push({
        code: 'HORIZONTAL_CENTER_DRIFT',
        message: `Frame(s) horizontal center drifts >2 logical px from median (${medianCenterX.toFixed(1)}): ${centerDrifts.join(', ')}. Check anchor alignment.`,
      });
    }
  }

  let overlayInfo = null;
  if (opts.baselineOut) {
    overlayInfo = renderSheetBaselineOverlay(
      img,
      frameW,
      frameH,
      frames,
      dominantBottomY,
      logicalScale,
      opts.baselineOut,
    );
  }

  return {
    file: filePath,
    width,
    height,
    frameSize: `${frameW}x${frameH}`,
    gridLayout: `${cols}x${rows}`,
    logicalScale,
    nonEmptyFrameCount: nonEmpty.length,
    emptyFrameCount: frames.length - nonEmpty.length,
    dominantGroundBaselineY: dominantBottomY,
    medianLogicalArea: medianArea,
    baselineOverlay: overlayInfo,
    status: issues.length === 0 ? 'PASS' : 'NEEDS_FIX',
    issues,
    warnings,
    frames,
  };
}

function printUsage() {
  console.log(`Usage:
  node pixelart_check.mjs check-grid <input.png> [--scale N] [--overlay grid.png] [--json]
  node pixelart_check.mjs check-sheet <sheet.png> (--frame-w W --frame-h H | --cols C --rows R) [--baseline-out out.png] [--json]
  node pixelart_check.mjs inspect <input.png> [--even] [--scale N] [--json]
  node pixelart_check.mjs preview <input.png> <output.png> [--scale N] [--light #F2F3F5] [--dark #181A20] [--gap 16]`);
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printUsage();
    process.exit(0);
  }

  if (cmd === 'check-grid') {
    const filePath = args[1];
    if (!filePath) {
      printUsage();
      process.exit(1);
    }
    const opts = { scale: null, overlay: null };
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--scale' && args[i + 1]) { opts.scale = parseInt(args[i + 1], 10); i++; }
      else if (args[i] === '--overlay' && args[i + 1]) { opts.overlay = args[i + 1]; i++; }
    }
    const asJson = args.includes('--json');
    const report = checkEvenGrid(filePath, opts);
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`File: ${report.file}`);
      console.log(`Size: ${report.width}x${report.height} (even dimensions: ${report.evenDimensions})`);
      console.log(`Checked Even Grid Scale: ${report.checkedEvenScale}x (exact even scale: ${report.exactEvenUniformScale}x)`);
      console.log(`Broken / Pseudo-Pixel Cells: ${report.brokenCellCount} / ${report.totalCells}`);
      if (report.overlay) {
        console.log(`Grid Overlay Saved: ${report.overlay.outputPath} (${report.overlay.outSize})`);
      }
      console.log(`Status: ${report.status}`);
      for (const issue of report.issues) {
        console.log(`  - [${issue.code}] ${issue.message}`);
      }
      if ((report.warnings || []).length > 0) {
        console.log(`Warnings:`);
        for (const w of report.warnings) {
          console.log(`  - [${w.code}] ${w.message}`);
        }
      }
    }
    process.exit(report.status === 'PASS' ? 0 : 2);
  }

  if (cmd === 'check-sheet') {
    const filePath = args[1];
    if (!filePath) {
      printUsage();
      process.exit(1);
    }
    const opts = { frameW: null, frameH: null, cols: null, rows: null, baselineOut: null };
    for (let i = 2; i < args.length; i++) {
      const flag = args[i];
      const val = args[i + 1];
      if (flag === '--frame-w' && val) { opts.frameW = parseInt(val, 10); i++; }
      else if (flag === '--frame-h' && val) { opts.frameH = parseInt(val, 10); i++; }
      else if (flag === '--cols' && val) { opts.cols = parseInt(val, 10); i++; }
      else if (flag === '--rows' && val) { opts.rows = parseInt(val, 10); i++; }
      else if (flag === '--baseline-out' && val) { opts.baselineOut = val; i++; }
    }
    const asJson = args.includes('--json');
    const report = checkSheet(filePath, opts);
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`File: ${report.file}`);
      console.log(`Sheet: ${report.width}x${report.height} | Frame: ${report.frameSize} | Grid: ${report.gridLayout}`);
      console.log(`Frames: ${report.nonEmptyFrameCount} active, ${report.emptyFrameCount} empty | Dominant Ground Y: ${report.dominantGroundBaselineY}`);
      if (report.baselineOverlay) {
        console.log(`Baseline Overlay Saved: ${report.baselineOverlay.outputPath} (${report.baselineOverlay.outSize})`);
      }
      console.log(`Status: ${report.status}`);
      for (const issue of report.issues) {
        console.log(`  - [${issue.code}] ${issue.message}`);
      }
      if (report.warnings.length > 0) {
        console.log(`Warnings:`);
        for (const w of report.warnings) {
          console.log(`  - [${w.code}] ${w.message}`);
        }
      }
    }
    process.exit(report.status === 'PASS' ? 0 : 2);
  }

  if (cmd === 'inspect') {
    const filePath = args[1];
    if (!filePath) {
      printUsage();
      process.exit(1);
    }
    const opts = { even: args.includes('--even'), scale: null };
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--scale' && args[i + 1]) { opts.scale = parseInt(args[i + 1], 10); i++; }
    }
    const asJson = args.includes('--json');
    const report = inspectImage(filePath, opts);
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`File: ${report.file}`);
      console.log(`Size: ${report.width}x${report.height} (native: ${report.effectiveNativeSize}, exact grid scale: ${report.exactIntegerGridScale}x, exact even scale: ${report.exactEvenGridScale}x)`);
      console.log(`Visible Palette Colors: ${report.visiblePaletteColors}`);
      console.log(`Pure Black (#000000) Visible Pixels: ${report.pureBlackVisiblePixels}`);
      console.log(`Alpha: ${report.semiTransparentPixels} semi-transparent, ${report.transparentPixels} transparent`);
      console.log(`Status: ${report.status}`);
      for (const issue of report.issues) {
        console.log(`  - [${issue.code}] ${issue.message}`);
      }
      if ((report.warnings || []).length > 0) {
        console.log(`Warnings:`);
        for (const w of report.warnings) {
          console.log(`  - [${w.code}] ${w.message}`);
        }
      }
    }
    process.exit(report.status === 'PASS' ? 0 : 2);
  }

  if (cmd === 'preview') {
    const inputPath = args[1];
    const outputPath = args[2];
    if (!inputPath || !outputPath) {
      printUsage();
      process.exit(1);
    }
    const opts = {
      scale: 1,
      light: '#F2F3F5',
      dark: '#181A20',
      gap: 16,
      padding: 16,
    };
    for (let i = 3; i < args.length; i++) {
      const flag = args[i];
      const val = args[i + 1];
      if (flag === '--scale' && val) { opts.scale = parseInt(val, 10); i++; }
      else if (flag === '--light' && val) { opts.light = val; i++; }
      else if (flag === '--dark' && val) { opts.dark = val; i++; }
      else if (flag === '--gap' && val) { opts.gap = parseInt(val, 10); i++; }
      else if (flag === '--padding' && val) { opts.padding = parseInt(val, 10); i++; }
    }
    const result = createDualPreview(inputPath, outputPath, opts);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.error(`Unknown command: ${cmd}`);
  printUsage();
  process.exit(1);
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
  decodePng,
  encodePng,
  packRgba,
  detectGridScale,
  checkEvenGrid,
  inspectImage,
  analyzeSoftWarnings,
  checkSheet,
  createDualPreview,
  parseHexColor,
  rgbSaturationValue,
};

if (isMainModule()) {
  main();
}
