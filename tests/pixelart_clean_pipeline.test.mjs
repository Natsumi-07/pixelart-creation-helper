import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLEAN_SCRIPT = path.join(REPO_ROOT, 'skills', 'pixelart-creation-helper', 'scripts', 'pixelart_clean.mjs');
const PIPELINE_SCRIPT = path.join(REPO_ROOT, 'skills', 'pixelart-creation-helper', 'scripts', 'pixelart_pipeline.mjs');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelart-pipeline-test-'));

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
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, png);
}

try {
  // 1. Create a 4x upscaled sprite (16x16 logical -> 64x64) with flat #EAEDF2 background,
  // outline #96A0B8 around white interior hair #F8FAFC (must not be punctured!),
  // #000000 pixel bug + 28 noisy palette shades + subtle edge noise inside block borders.
  const gridW = 16;
  const gridH = 16;
  const scale = 4;
  const w = gridW * scale;
  const h = gridH * scale;
  const rgba = new Uint8Array(w * h * 4);

  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      let base = [234, 237, 242, 255]; // #EAEDF2 backdrop
      const inBox = gx >= 3 && gx <= 12 && gy >= 3 && gy <= 12;
      const onOutline = inBox && (gx === 3 || gx === 12 || gy === 3 || gy === 12);
      const isEye = (gx === 6 || gx === 9) && gy === 7;
      if (onOutline) {
        base = gy <= 6 ? [150, 160, 184, 255] : [44, 40, 60, 255]; // hue-shifted outline
      } else if (isEye) {
        base = [0, 0, 0, 255]; // intentional #000000 bug to verify lift
      } else if (inBox) {
        // White hair top + skin lower + slight gradient noise (>25 colors)
        if (gy <= 6) base = [244 + (gx % 3), 246 + (gy % 3), 252, 255];
        else base = [220 + ((gx + gy) % 6), 170 + (gx % 5), 155 + (gy % 5), 255];
      }

      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((gy * scale + dy) * w + (gx * scale + dx)) * 4;
          // Inject minor JPEG/AA fringe noise on block borders
          const borderJitter = (dx === 0 || dy === 0) ? ((gx + gy) % 5) - 2 : 0;
          rgba[i] = Math.max(0, Math.min(255, base[0] + borderJitter));
          rgba[i + 1] = Math.max(0, Math.min(255, base[1] + borderJitter));
          rgba[i + 2] = Math.max(0, Math.min(255, base[2] + borderJitter));
          rgba[i + 3] = base[3];
        }
      }
    }
  }

  const rawSpritePath = path.join(TMP_DIR, 'raw_girl.png');
  const cleanedSpritePath = path.join(TMP_DIR, 'cleaned_girl.png');
  writeTestPng(rawSpritePath, w, h, rgba);

  const r1 = spawnSync(process.execPath, [CLEAN_SCRIPT, rawSpritePath, cleanedSpritePath, '--max-colors', '12', '--json'], { encoding: 'utf8' });
  assert.equal(r1.status, 0, `pixelart_clean failed: ${r1.stdout} ${r1.stderr}`);
  const j1 = JSON.parse(r1.stdout);
  assert.equal(j1.nativeCleanedSize, '16x16', `Expected native 16x16, got ${j1.nativeCleanedSize}`);
  assert.equal(j1.background.bgApplied, true);
  assert.equal(j1.inspection.status, 'PASS');
  assert.equal(j1.inspection.pureBlackVisiblePixels, 0, 'Pure black must be lifted cleanly');
  assert.equal(j1.inspection.semiTransparentPixels, 0);
  assert.ok(j1.inspection.visiblePaletteColors <= 12, `Expected <= 12 colors, got ${j1.inspection.visiblePaletteColors}`);
  // Interior 10x10 opaque area (100 pixels) must stay opaque without punching white hair
  const opaqueCount = j1.inspection.totalPixels - j1.inspection.transparentPixels;
  assert.equal(opaqueCount, 100, `Expected exact 100 opaque sprite pixels, got ${opaqueCount}`);

  // 2. End-to-end pixelart_pipeline.mjs: init -> populate artsource/ -> run -> verify Assets + archive + manifest
  const stagingDir = path.join(TMP_DIR, 'artsource');
  const assetsDir = path.join(TMP_DIR, 'Assets');
  const initRes = spawnSync(process.execPath, [PIPELINE_SCRIPT, 'init', '--source', stagingDir, '--out', assetsDir], { encoding: 'utf8' });
  assert.equal(initRes.status, 0);

  // Put sprite under artsource/characters/ and full-bleed scene under artsource/scenes/
  const stagedChar = path.join(stagingDir, 'characters', 'Hero Girl V1.png');
  fs.copyFileSync(rawSpritePath, stagedChar);

  const sceneRgba = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const i = (y * 32 + x) * 4;
      const top = y < 16;
      sceneRgba[i] = top ? 80 : 60;
      sceneRgba[i + 1] = top ? 95 : 85;
      sceneRgba[i + 2] = top ? 130 : 75;
      sceneRgba[i + 3] = 255;
    }
  }
  const stagedScene = path.join(stagingDir, 'scenes', 'Dusk Town.png');
  writeTestPng(stagedScene, 32, 32, sceneRgba);

  const runRes = spawnSync(process.execPath, [
    PIPELINE_SCRIPT, 'run', '--source', stagingDir, '--out', assetsDir, '--archive-raw', '--json',
  ], { encoding: 'utf8' });
  assert.equal(runRes.status, 0, `Pipeline failed: ${runRes.stdout} ${runRes.stderr}`);
  const pr = JSON.parse(runRes.stdout);
  assert.equal(pr.processedCount, 2);
  assert.equal(pr.promotedCount, 2);
  assert.equal(pr.rejectedCount, 0);

  const promotedChar = path.join(assetsDir, 'characters', 'chr_hero_girl_v1.png');
  const promotedScene = path.join(assetsDir, 'scenes', 'scene_dusk_town.png');
  assert.ok(fs.existsSync(promotedChar), 'Promoted character PNG should exist with chr_ prefix');
  assert.ok(fs.existsSync(promotedScene), 'Promoted scene PNG should exist with scene_ prefix');
  assert.ok(fs.existsSync(path.join(assetsDir, 'asset_manifest.json')), 'asset_manifest.json should be written');
  assert.ok(fs.existsSync(path.join(stagingDir, '_processed', 'characters', 'Hero Girl V1.png')), 'Raw character should be archived');
  assert.ok(!fs.existsSync(stagedChar), 'Archived raw character should no longer remain in active staging');
  assert.ok(fs.existsSync(path.join(stagingDir, '_qa', 'characters', 'chr_hero_girl_v1_preview.png')), 'QA dual preview should exist');

  // Scene must keep full opaque background (not corner flood-filled!)
  const sceneItem = pr.results.find((r) => r.category === 'scenes');
  assert.equal(sceneItem.background.bgApplied, false, 'scenes category should keep full-bleed background');
  assert.equal(sceneItem.targetPath, 'scenes/scene_dusk_town.png');

  // 3. Rejection gate test A: semi-transparent blurry sprite with --keep-alpha must be REJECTED (EXCESSIVE_ANTI_ALIASING)
  const badRgba = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4;
      const inObj = x >= 2 && x <= 13 && y >= 2 && y <= 13;
      if (!inObj) {
        badRgba[i] = 234;
        badRgba[i + 1] = 237;
        badRgba[i + 2] = 242;
        badRgba[i + 3] = 255;
      } else {
        badRgba[i] = 120;
        badRgba[i + 1] = 110;
        badRgba[i + 2] = 140;
        badRgba[i + 3] = (x >= 5 && x <= 10 && y >= 5 && y <= 10) ? 140 : 255; // 36 semi-transparent center pixels
      }
    }
  }
  const stagedBad = path.join(stagingDir, 'props', 'Dirty Cup.png');
  writeTestPng(stagedBad, 16, 16, badRgba);

  const rejRes = spawnSync(process.execPath, [
    PIPELINE_SCRIPT, 'promote', stagedBad, '--source', stagingDir, '--out', assetsDir, '--keep-alpha', '--json',
  ], { encoding: 'utf8' });
  assert.equal(rejRes.status, 2, `Expected exit 2 for rejected asset, got ${rejRes.status}: ${rejRes.stdout}`);
  const rejJson = JSON.parse(rejRes.stdout);
  assert.equal(rejJson.rejectedCount, 1);
  assert.equal(rejJson.results[0].status, 'REJECTED');
  assert.ok(rejJson.results[0].issues.some((i) => i.code === 'EXCESSIVE_ANTI_ALIASING'));
  assert.ok(!fs.existsSync(path.join(assetsDir, 'props', 'prop_dirty_cup.png')), 'Rejected asset must NEVER be copied to Assets');
  assert.ok(fs.existsSync(path.join(stagingDir, '_rejected', 'props', 'prop_dirty_cup_qa.json')), 'Rejection report must exist in _rejected/');

  // 4. Rejection gate test B: fully uniform image flood-filled to blank must be REJECTED (EMPTY_AFTER_CLEAN)
  const blankBgRgba = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < blankBgRgba.length; i += 4) {
    blankBgRgba[i] = 234;
    blankBgRgba[i + 1] = 237;
    blankBgRgba[i + 2] = 242;
    blankBgRgba[i + 3] = 255;
  }
  const stagedBlank = path.join(stagingDir, 'props', 'Empty BG.png');
  writeTestPng(stagedBlank, 16, 16, blankBgRgba);
  const emptyRes = spawnSync(process.execPath, [
    PIPELINE_SCRIPT, 'promote', stagedBlank, '--source', stagingDir, '--out', assetsDir, '--json',
  ], { encoding: 'utf8' });
  assert.equal(emptyRes.status, 2);
  const emptyJson = JSON.parse(emptyRes.stdout);
  assert.equal(emptyJson.results[0].status, 'REJECTED');
  assert.ok(emptyJson.results[0].issues.some((i) => i.code === 'EMPTY_AFTER_CLEAN'));
  assert.ok(!fs.existsSync(path.join(assetsDir, 'props', 'prop_empty_bg.png')));

  console.log('ALL PIXELART CLEAN & PIPELINE TESTS PASSED');
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
