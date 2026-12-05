import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'skills', 'pixelart-creation-helper', 'scripts', 'pixelart_check.mjs');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelart-check-test-'));

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function writeTestPng(filePath, width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowStride = width * 4 + 1;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowStride] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * rowStride + 1);
  }
  const png = Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
}

function makeScaledSprite(gridW, gridH, scale) {
  const w = gridW * scale;
  const h = gridH * scale;
  const rgba = new Uint8Array(w * h * 4);
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      const inside = gx >= 3 && gx <= gridW - 4 && gy >= 3 && gy <= gridH - 4;
      const eye = (gx === 5 || gx === gridW - 6) && gy === 6;
      const color = eye ? [240, 235, 220, 255] : (inside ? [180, 120, 110, 255] : [40, 36, 56, 255]);
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((gy * scale + dy) * w + (gx * scale + dx)) * 4;
          rgba[i] = color[0];
          rgba[i + 1] = color[1];
          rgba[i + 2] = color[2];
          rgba[i + 3] = color[3];
        }
      }
    }
  }
  return { w, h, rgba };
}

try {
  // Test 1: Clean 4x upscaled 16x16 -> 64x64 passes check-grid
  const s4 = makeScaledSprite(16, 16, 4);
  const clean4Path = path.join(TMP_DIR, 'clean_4x.png');
  writeTestPng(clean4Path, s4.w, s4.h, s4.rgba);
  const r1 = spawnSync(process.execPath, [SCRIPT, 'check-grid', clean4Path, '--json'], { encoding: 'utf8' });
  assert.equal(r1.status, 0, `Expected 0, got ${r1.status}: ${r1.stdout} ${r1.stderr}`);
  const j1 = JSON.parse(r1.stdout);
  assert.equal(j1.status, 'PASS');
  assert.equal(j1.checkedEvenScale, 4);
  assert.equal(j1.brokenCellCount, 0);

  // Test 2: Inject a 1px pseudo-pixel inside clean_4x -> check-grid fails + writes overlay PNG
  const pseudoRgba = new Uint8Array(s4.rgba);
  const pxIdx = (17 * s4.w + 17) * 4;
  pseudoRgba[pxIdx] = 255;
  pseudoRgba[pxIdx + 1] = 255;
  pseudoRgba[pxIdx + 2] = 0;
  pseudoRgba[pxIdx + 3] = 255;
  const pseudoPath = path.join(TMP_DIR, 'pseudo_4x.png');
  const overlayPath = path.join(TMP_DIR, 'overlay_4x.png');
  writeTestPng(pseudoPath, s4.w, s4.h, pseudoRgba);

  const r2 = spawnSync(process.execPath, [SCRIPT, 'check-grid', pseudoPath, '--overlay', overlayPath, '--json'], { encoding: 'utf8' });
  assert.equal(r2.status, 2, `Expected 2, got ${r2.status}`);
  const j2 = JSON.parse(r2.stdout);
  assert.equal(j2.status, 'NEEDS_FIX');
  assert.equal(j2.brokenCellCount, 1);
  assert.deepEqual(j2.brokenCellSamples[0], { cellX: 4, cellY: 4, pixelX: 16, pixelY: 16 });
  assert.ok(fs.existsSync(overlayPath), 'Expected overlay PNG to be written');

  // Test 3: Odd scale (3x -> 48x48) must fail even-grid check
  const s3 = makeScaledSprite(16, 16, 3);
  const oddScalePath = path.join(TMP_DIR, 'odd_3x.png');
  writeTestPng(oddScalePath, s3.w, s3.h, s3.rgba);
  const r3 = spawnSync(process.execPath, [SCRIPT, 'check-grid', oddScalePath, '--json'], { encoding: 'utf8' });
  assert.equal(r3.status, 2, `Expected 2 for odd 3x scale, got ${r3.status}`);
  const j3 = JSON.parse(r3.stdout);
  assert.equal(j3.status, 'NEEDS_FIX');
  assert.ok(j3.issues.some((i) => i.code === 'PSEUDO_PIXEL_DETECTED' || i.code === 'ODD_NATIVE_GRID_SCALE'));

  // Test 4: Odd dimensions (33x32) must fail check-grid
  const oddDimRgba = new Uint8Array(33 * 32 * 4).fill(200);
  const oddDimPath = path.join(TMP_DIR, 'odd_dim.png');
  writeTestPng(oddDimPath, 33, 32, oddDimRgba);
  const r4 = spawnSync(process.execPath, [SCRIPT, 'check-grid', oddDimPath, '--json'], { encoding: 'utf8' });
  assert.equal(r4.status, 2);
  const j4 = JSON.parse(r4.stdout);
  assert.equal(j4.evenDimensions, false);
  assert.ok(j4.issues.some((i) => i.code === 'ODD_DIMENSIONS'));

  // Test 5: inspect --even on clean_4x passes
  const r5 = spawnSync(process.execPath, [SCRIPT, 'inspect', clean4Path, '--even', '--json'], { encoding: 'utf8' });
  assert.equal(r5.status, 0, `Expected inspect --even 0, got ${r5.status}: ${r5.stdout}`);
  const j5 = JSON.parse(r5.stdout);
  assert.equal(j5.status, 'PASS');
  assert.equal(j5.exactEvenGridScale, 4);

  console.log('ALL EVEN-GRID & OVERLAY TESTS PASSED');

  // Test 6: High saturation block triggers soft warning while keeping status PASS (exit 0)
  const sat = makeScaledSprite(16, 16, 2);
  for (let gy = 3; gy <= 12; gy++) {
    for (let gx = 3; gx <= 12; gx++) {
      if ((gx === 5 || gx === 10) && gy === 6) continue;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const i = ((gy * 2 + dy) * sat.w + (gx * 2 + dx)) * 4;
          sat.rgba[i] = 255;
          sat.rgba[i + 1] = 20;
          sat.rgba[i + 2] = 20;
          sat.rgba[i + 3] = 255;
        }
      }
    }
  }
  const satPath = path.join(TMP_DIR, 'high_sat_2x.png');
  writeTestPng(satPath, sat.w, sat.h, sat.rgba);
  const r6 = spawnSync(process.execPath, [SCRIPT, 'inspect', satPath, '--even', '--json'], { encoding: 'utf8' });
  assert.equal(r6.status, 0, `Expected exit 0 for soft warning, got ${r6.status}`);
  const j6 = JSON.parse(r6.stdout);
  assert.equal(j6.status, 'PASS');
  assert.ok(j6.warnings.some((w) => w.code === 'HIGH_SATURATION_AREA'), 'Expected HIGH_SATURATION_AREA warning');

  // Test 7: Full checkerboard dithering triggers EXCESSIVE_DITHERING warning
  const ditherW = 16;
  const ditherH = 16;
  const ditherRgba = new Uint8Array(ditherW * ditherH * 4);
  for (let y = 0; y < ditherH; y++) {
    for (let x = 0; x < ditherW; x++) {
      const i = (y * ditherW + x) * 4;
      const even = ((x + y) & 1) === 0;
      ditherRgba[i] = even ? 140 : 100;
      ditherRgba[i + 1] = even ? 120 : 90;
      ditherRgba[i + 2] = even ? 115 : 88;
      ditherRgba[i + 3] = 255;
    }
  }
  const ditherPath = path.join(TMP_DIR, 'over_dither.png');
  writeTestPng(ditherPath, ditherW, ditherH, ditherRgba);
  const r7 = spawnSync(process.execPath, [SCRIPT, 'inspect', ditherPath, '--json'], { encoding: 'utf8' });
  assert.equal(r7.status, 0);
  const j7 = JSON.parse(r7.stdout);
  assert.ok(j7.warnings.some((w) => w.code === 'EXCESSIVE_DITHERING'), 'Expected EXCESSIVE_DITHERING warning');

  // Test 8: Isolated stray pixels trigger ISOLATED_NOISE_PIXELS warning
  const noiseRgba = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < noiseRgba.length; i += 4) {
    noiseRgba[i] = 140;
    noiseRgba[i + 1] = 130;
    noiseRgba[i + 2] = 125;
    noiseRgba[i + 3] = 255;
  }
  for (const [nx, ny] of [[2, 2], [6, 2], [10, 2], [2, 8], [10, 10], [13, 13]]) {
    const i = (ny * 16 + nx) * 4;
    noiseRgba[i] = 200;
    noiseRgba[i + 1] = 180;
    noiseRgba[i + 2] = 170;
  }
  const noisePath = path.join(TMP_DIR, 'isolated_noise.png');
  writeTestPng(noisePath, 16, 16, noiseRgba);
  const r8 = spawnSync(process.execPath, [SCRIPT, 'inspect', noisePath, '--json'], { encoding: 'utf8' });
  assert.equal(r8.status, 0);
  const j8 = JSON.parse(r8.stdout);
  assert.ok(j8.warnings.some((w) => w.code === 'ISOLATED_NOISE_PIXELS'), 'Expected ISOLATED_NOISE_PIXELS warning');

  console.log('ALL SOFT WARNING TESTS PASSED');

  // Test 9: Minor restrained AA (2 pixels on 16x16) -> PASS with MINOR_ANTI_ALIASING warning
  const minorAaRgba = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < minorAaRgba.length; i += 4) {
    minorAaRgba[i] = 140;
    minorAaRgba[i + 1] = 130;
    minorAaRgba[i + 2] = 125;
    minorAaRgba[i + 3] = 255;
  }
  minorAaRgba[(2 * 16 + 2) * 4 + 3] = 128;
  minorAaRgba[(2 * 16 + 3) * 4 + 3] = 128;
  const minorAaPath = path.join(TMP_DIR, 'minor_aa.png');
  writeTestPng(minorAaPath, 16, 16, minorAaRgba);
  const r9 = spawnSync(process.execPath, [SCRIPT, 'inspect', minorAaPath, '--json'], { encoding: 'utf8' });
  assert.equal(r9.status, 0);
  const j9 = JSON.parse(r9.stdout);
  assert.equal(j9.status, 'PASS');
  assert.ok(j9.warnings.some((w) => w.code === 'MINOR_ANTI_ALIASING'), 'Expected MINOR_ANTI_ALIASING warning');

  // Test 10: Excessive AA (24 semi-transparent pixels on 16x16) -> NEEDS_FIX (EXCESSIVE_ANTI_ALIASING)
  const heavyAaRgba = new Uint8Array(minorAaRgba);
  for (let x = 0; x < 24; x++) {
    heavyAaRgba[x * 4 + 3] = 100;
  }
  const heavyAaPath = path.join(TMP_DIR, 'heavy_aa.png');
  writeTestPng(heavyAaPath, 16, 16, heavyAaRgba);
  const r10 = spawnSync(process.execPath, [SCRIPT, 'inspect', heavyAaPath, '--json'], { encoding: 'utf8' });
  assert.equal(r10.status, 2);
  const j10 = JSON.parse(r10.stdout);
  assert.equal(j10.status, 'NEEDS_FIX');
  assert.ok(j10.issues.some((i) => i.code === 'EXCESSIVE_ANTI_ALIASING'), 'Expected EXCESSIVE_ANTI_ALIASING issue');

  // Test 11: Arbitrary 264x264 canvas produces no canvas-size warning (AI chooses size freely)
  const lw = 264;
  const lh = 264;
  const largeRgba = new Uint8Array(lw * lh * 4);
  for (let y = 0; y < lh; y++) {
    for (let x = 0; x < lw; x++) {
      const i = (y * lw + x) * 4;
      const stripe = (x % 3) === 0;
      largeRgba[i] = stripe ? 140 : 120;
      largeRgba[i + 1] = stripe ? 130 : 112;
      largeRgba[i + 2] = stripe ? 128 : 110;
      largeRgba[i + 3] = 255;
    }
  }
  const largePath = path.join(TMP_DIR, 'large_264.png');
  writeTestPng(largePath, lw, lh, largeRgba);
  const r11 = spawnSync(process.execPath, [SCRIPT, 'inspect', largePath, '--json'], { encoding: 'utf8' });
  assert.equal(r11.status, 0, `Expected 0, got ${r11.status}: ${r11.stdout}`);
  const j11 = JSON.parse(r11.stdout);
  assert.equal(j11.warnings.length, 0, 'Expected no canvas-size or other warnings');

  console.log('ALL AA & CANVAS SIZE TESTS PASSED');

  // Test 12: Clean 1px diagonal has 0 line doubles; staircase double triggers POSSIBLE_LINE_DOUBLES
  const diagClean = new Uint8Array(16 * 16 * 4);
  for (let k = 2; k <= 10; k++) {
    const i = (k * 16 + k) * 4;
    diagClean[i] = 60;
    diagClean[i + 1] = 50;
    diagClean[i + 2] = 75;
    diagClean[i + 3] = 255;
  }
  const diagCleanPath = path.join(TMP_DIR, 'diag_clean.png');
  writeTestPng(diagCleanPath, 16, 16, diagClean);
  const r12a = spawnSync(process.execPath, [SCRIPT, 'inspect', diagCleanPath, '--json'], { encoding: 'utf8' });
  assert.equal(r12a.status, 0);
  const j12a = JSON.parse(r12a.stdout);
  assert.equal(j12a.lineDoublesCount, 0);

  const diagDouble = new Uint8Array(diagClean);
  for (const [x, y] of [[3, 2], [4, 3], [5, 4]]) {
    const i = (y * 16 + x) * 4;
    diagDouble[i] = 60;
    diagDouble[i + 1] = 50;
    diagDouble[i + 2] = 75;
    diagDouble[i + 3] = 255;
  }
  const diagDoublePath = path.join(TMP_DIR, 'diag_double.png');
  writeTestPng(diagDoublePath, 16, 16, diagDouble);
  const r12b = spawnSync(process.execPath, [SCRIPT, 'inspect', diagDoublePath, '--json'], { encoding: 'utf8' });
  assert.equal(r12b.status, 0);
  const j12b = JSON.parse(r12b.stdout);
  assert.ok(j12b.lineDoublesCount >= 3, `Expected >= 3 doubles, got ${j12b.lineDoublesCount}`);
  assert.ok(j12b.warnings.some((w) => w.code === 'POSSIBLE_LINE_DOUBLES'));

  console.log('ALL PIXEL-PERFECT LINE TESTS PASSED');

  // Test 13: > 25 palette colors triggers EXCESSIVE_PALETTE_COLORS warning while keeping PASS
  const manyColors = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const idx = y * 16 + x;
      const i = idx * 4;
      const c = (idx % 30) + 80;
      manyColors[i] = c;
      manyColors[i + 1] = c - 5;
      manyColors[i + 2] = c - 10;
      manyColors[i + 3] = 255;
    }
  }
  const manyColorsPath = path.join(TMP_DIR, 'many_colors.png');
  writeTestPng(manyColorsPath, 16, 16, manyColors);
  const r13 = spawnSync(process.execPath, [SCRIPT, 'inspect', manyColorsPath, '--json'], { encoding: 'utf8' });
  assert.equal(r13.status, 0);
  const j13 = JSON.parse(r13.stdout);
  assert.equal(j13.visiblePaletteColors, 30);
  assert.ok(j13.warnings.some((w) => w.code === 'EXCESSIVE_PALETTE_COLORS'), 'Expected EXCESSIVE_PALETTE_COLORS warning');

  console.log('ALL PALETTE LIMIT TESTS PASSED');

  // Test 14: Clean 4-frame 16x16 sprite sheet passes check-sheet
  const sheetW = 64;
  const sheetH = 16;
  const cleanSheet = new Uint8Array(sheetW * sheetH * 4);
  for (let f = 0; f < 4; f++) {
    for (let y = 4; y <= 13; y++) {
      for (let x = 5; x <= 10; x++) {
        const i = (y * sheetW + (f * 16 + x)) * 4;
        cleanSheet[i] = 150;
        cleanSheet[i + 1] = 135;
        cleanSheet[i + 2] = 128;
        cleanSheet[i + 3] = 255;
      }
    }
  }
  const cleanSheetPath = path.join(TMP_DIR, 'sheet_clean.png');
  const cleanBaselinePath = path.join(TMP_DIR, 'sheet_clean_check.png');
  writeTestPng(cleanSheetPath, sheetW, sheetH, cleanSheet);
  const r14 = spawnSync(process.execPath, [
    SCRIPT, 'check-sheet', cleanSheetPath, '--frame-w', '16', '--frame-h', '16', '--baseline-out', cleanBaselinePath, '--json',
  ], { encoding: 'utf8' });
  assert.equal(r14.status, 0, `Expected 0 for clean sheet, got ${r14.status}: ${r14.stdout} ${r14.stderr}`);
  const j14 = JSON.parse(r14.stdout);
  assert.equal(j14.status, 'PASS');
  assert.equal(j14.nonEmptyFrameCount, 4);
  assert.equal(j14.dominantGroundBaselineY, 13);
  assert.equal(j14.warnings.length, 0);
  assert.ok(fs.existsSync(cleanBaselinePath), 'Expected baseline overlay PNG');

  // Test 15: Sprite sheet with frame 2 sinking below baseline + frame 3 floating above baseline
  const badSheet = new Uint8Array(cleanSheet);
  for (let x = 5; x <= 10; x++) {
    const i = (14 * sheetW + (2 * 16 + x)) * 4;
    badSheet[i] = 150;
    badSheet[i + 1] = 135;
    badSheet[i + 2] = 128;
    badSheet[i + 3] = 255;
  }
  for (let x = 5; x <= 10; x++) {
    const i = (13 * sheetW + (3 * 16 + x)) * 4;
    badSheet[i + 3] = 0;
  }
  const badSheetPath = path.join(TMP_DIR, 'sheet_bad.png');
  writeTestPng(badSheetPath, sheetW, sheetH, badSheet);
  const r15 = spawnSync(process.execPath, [
    SCRIPT, 'check-sheet', badSheetPath, '--cols', '4', '--rows', '1', '--json',
  ], { encoding: 'utf8' });
  assert.equal(r15.status, 2, `Expected 2 for sunken foot, got ${r15.status}`);
  const j15 = JSON.parse(r15.stdout);
  assert.equal(j15.status, 'NEEDS_FIX');
  assert.ok(j15.issues.some((i) => i.code === 'FOOT_BELOW_BASELINE'), 'Expected FOOT_BELOW_BASELINE');
  assert.ok(j15.warnings.some((w) => w.code === 'FOOT_ABOVE_BASELINE'), 'Expected FOOT_ABOVE_BASELINE');

  console.log('ALL SPRITE SHEET TESTS PASSED');

  // Test 16: preview generates dual light/dark background PNG with expected output dimensions
  const previewOutPath = path.join(TMP_DIR, 'dual_preview.png');
  const r16 = spawnSync(process.execPath, [
    SCRIPT, 'preview', clean4Path, previewOutPath, '--scale', '2', '--gap', '10', '--padding', '8',
  ], { encoding: 'utf8' });
  assert.equal(r16.status, 0, `Expected 0 for preview, got ${r16.status}: ${r16.stderr}`);
  const j16 = JSON.parse(r16.stdout);
  // panelW = 64 * 2 + 8 * 2 = 144; outW = 144 * 2 + 10 = 298; outH = 144
  assert.equal(j16.outputSize, '298x144');
  assert.ok(fs.existsSync(previewOutPath), 'Expected dual preview PNG to exist');

  // Test 17: Visible #000000 triggers PURE_BLACK_VISIBLE (NEEDS_FIX, exit 2)
  const blackRgba = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < blackRgba.length; i += 4) {
    blackRgba[i] = 140;
    blackRgba[i + 1] = 135;
    blackRgba[i + 2] = 130;
    blackRgba[i + 3] = 255;
  }
  blackRgba[(4 * 16 + 4) * 4] = 0;
  blackRgba[(4 * 16 + 4) * 4 + 1] = 0;
  blackRgba[(4 * 16 + 4) * 4 + 2] = 0;
  const blackPath = path.join(TMP_DIR, 'pure_black.png');
  writeTestPng(blackPath, 16, 16, blackRgba);
  const r17 = spawnSync(process.execPath, [SCRIPT, 'inspect', blackPath, '--json'], { encoding: 'utf8' });
  assert.equal(r17.status, 2);
  const j17 = JSON.parse(r17.stdout);
  assert.equal(j17.status, 'NEEDS_FIX');
  assert.equal(j17.pureBlackVisiblePixels, 1);
  assert.ok(j17.issues.some((i) => i.code === 'PURE_BLACK_VISIBLE'), 'Expected PURE_BLACK_VISIBLE issue');

  console.log('ALL PREVIEW & PURE-BLACK TESTS PASSED');
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
