#!/usr/bin/env node
/**
 * End-to-end staging workflow: artsource -> Clean -> Inspect & Dual Preview -> Assets (named & categorized).
 *
 * Staging layout (default ./artsource):
 *   artsource/characters/raw_girl.jpg
 *   artsource/props/chest.png
 *   artsource/_qa/            (cleaned candidates, dual light/dark previews, QA JSON)
 *   artsource/_rejected/      (QA-failed candidates blocked from entering Assets)
 *   artsource/_processed/     (optional archive of promoted raw files when --archive-raw is passed)
 *
 * Production layout (default ./Assets):
 *   Assets/characters/chr_raw_girl.png
 *   Assets/props/prop_chest.png
 *   Assets/asset_manifest.json
 *
 * Usage:
 *   node scripts/pixelart_pipeline.mjs init [--source artsource] [--out Assets]
 *   node scripts/pixelart_pipeline.mjs run [--source artsource] [--out Assets] [--category auto] [--json]
 *   node scripts/pixelart_pipeline.mjs promote <file> --category characters --name snow_girl [options]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSheet, createDualPreview } from './pixelart_check.mjs';
import { cleanPixelArt } from './pixelart_clean.mjs';

const SUPPORTED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const RESERVED_STAGING_DIRS = new Set(['_qa', '_rejected', '_processed', '.git', 'node_modules']);

const CATEGORY_CONFIG = {
  characters: { prefix: 'chr_', defaultBg: 'auto' },
  animations: { prefix: 'anim_', defaultBg: 'auto' },
  scenes: { prefix: 'scene_', defaultBg: 'keep' },
  tilesets: { prefix: 'tile_', defaultBg: 'keep' },
  props: { prefix: 'prop_', defaultBg: 'auto' },
  ui: { prefix: 'ui_', defaultBg: 'auto' },
  vfx: { prefix: 'vfx_', defaultBg: 'auto' },
  misc: { prefix: 'asset_', defaultBg: 'auto' },
};

const CATEGORY_ALIASES = {
  char: 'characters',
  character: 'characters',
  characters: 'characters',
  npc: 'characters',
  hero: 'characters',
  player: 'characters',
  enemy: 'characters',
  boss: 'characters',
  portrait: 'characters',
  chibi: 'characters',
  anim: 'animations',
  animation: 'animations',
  animations: 'animations',
  sheet: 'animations',
  spritesheet: 'animations',
  scene: 'scenes',
  scenes: 'scenes',
  bg: 'scenes',
  background: 'scenes',
  backgrounds: 'scenes',
  env: 'scenes',
  environment: 'scenes',
  tile: 'tilesets',
  tiles: 'tilesets',
  tileset: 'tilesets',
  tilesets: 'tilesets',
  terrain: 'tilesets',
  prop: 'props',
  props: 'props',
  item: 'props',
  items: 'props',
  weapon: 'props',
  weapons: 'props',
  object: 'props',
  objects: 'props',
  ui: 'ui',
  icon: 'ui',
  icons: 'ui',
  hud: 'ui',
  button: 'ui',
  buttons: 'ui',
  vfx: 'vfx',
  fx: 'vfx',
  effect: 'vfx',
  effects: 'vfx',
  particle: 'vfx',
  particles: 'vfx',
  misc: 'misc',
};

function canonicalCategory(raw) {
  if (!raw || raw === 'auto') return null;
  const key = String(raw).trim().toLowerCase();
  return CATEGORY_ALIASES[key] || null;
}

function inferCategoryFromPath(filePath, stagingRoot) {
  const rel = path.relative(stagingRoot, path.resolve(filePath));
  const parts = rel.split(path.sep).filter(Boolean);
  if (parts.length >= 2) {
    const dirCat = canonicalCategory(parts[0]);
    if (dirCat) return dirCat;
  }

  const stem = path.basename(filePath, path.extname(filePath)).toLowerCase();
  for (const [cat, cfg] of Object.entries(CATEGORY_CONFIG)) {
    if (stem.startsWith(cfg.prefix)) return cat;
  }
  if (stem.startsWith('bg_')) return 'scenes';
  if (stem.startsWith('fx_')) return 'vfx';
  return 'misc';
}

function toSnakeSlug(rawText, prefixToStrip, fallbackSeed) {
  let s = String(rawText || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  for (const cfg of Object.values(CATEGORY_CONFIG)) {
    if (s.startsWith(cfg.prefix)) {
      s = s.slice(cfg.prefix.length);
      break;
    }
  }
  if (prefixToStrip && s.startsWith(prefixToStrip)) {
    s = s.slice(prefixToStrip.length);
  }
  s = s.replace(/^_+|_+$/g, '');

  if (s.length < 2) {
    const hash = crypto.createHash('sha1').update(String(fallbackSeed)).digest('hex').slice(0, 6);
    return s ? `${s}_${hash}` : `asset_${hash}`;
  }
  return s;
}

function buildTargetFilename({ sourcePath, category, customName, variant, sizeSuffix, nativeCleanedSize }) {
  const cfg = CATEGORY_CONFIG[category] || CATEGORY_CONFIG.misc;
  const baseInput = customName || path.basename(sourcePath, path.extname(sourcePath));
  const slug = toSnakeSlug(baseInput, cfg.prefix, sourcePath);
  const parts = [`${cfg.prefix}${slug}`];

  if (variant) {
    const varSlug = toSnakeSlug(variant, null, variant);
    if (varSlug) parts.push(varSlug);
  }
  if (sizeSuffix && nativeCleanedSize) {
    parts.push(nativeCleanedSize);
  }
  return `${parts.join('_')}.png`;
}

function collectStagingFiles(stagingRoot) {
  if (!fs.existsSync(stagingRoot)) return [];
  const results = [];

  const walk = (dir, isTop) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (isTop && ent.isDirectory() && RESERVED_STAGING_DIRS.has(ent.name)) continue;
      if (ent.name.startsWith('_')) continue;

      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, false);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (SUPPORTED_EXTS.has(ext)) {
          results.push(full);
        }
      }
    }
  };

  walk(stagingRoot, true);
  return results;
}

function choosePreviewScale(nativeSizeStr, requestedScale) {
  if (requestedScale && requestedScale >= 1) return Math.round(requestedScale);
  const [wStr, hStr] = String(nativeSizeStr).split('x');
  const w = parseInt(wStr, 10) || 64;
  const h = parseInt(hStr, 10) || 64;
  const maxDim = Math.max(w, h);
  if (maxDim <= 64) return 4;
  if (maxDim <= 160) return 3;
  if (maxDim <= 360) return 2;
  return 1;
}

function processSingleAsset(filePath, opts) {
  const stagingRoot = path.resolve(opts.sourceDir);
  const assetsRoot = path.resolve(opts.outDir);
  const absInput = path.resolve(filePath);

  const explicitCategory = canonicalCategory(opts.category);
  const category = explicitCategory || inferCategoryFromPath(absInput, stagingRoot);
  const cfg = CATEGORY_CONFIG[category] || CATEGORY_CONFIG.misc;

  const rawStem = path.basename(absInput, path.extname(absInput));
  const workSlug = toSnakeSlug(opts.name || rawStem, cfg.prefix, absInput);
  const qaDir = path.join(stagingRoot, '_qa', category);
  const rejectedDir = path.join(stagingRoot, '_rejected', category);
  fs.mkdirSync(qaDir, { recursive: true });

  const cleanCandidatePath = path.join(qaDir, `${cfg.prefix}${workSlug}_clean.png`);
  const previewPath = path.join(qaDir, `${cfg.prefix}${workSlug}_preview.png`);
  const qaReportPath = path.join(qaDir, `${cfg.prefix}${workSlug}_qa.json`);

  const effectiveBg = opts.bg && opts.bg !== 'category-default' ? opts.bg : cfg.defaultBg;

  const cleanReport = cleanPixelArt(absInput, cleanCandidatePath, {
    bg: effectiveBg,
    bgTol: opts.bgTol,
    bgChecker: opts.bgChecker,
    fillHoles: opts.fillHoles,
    scale: opts.scale,
    outScale: 1,
    maxColors: opts.maxColors,
    binaryAlpha: opts.binaryAlpha,
    alphaThreshold: opts.alphaThreshold,
    denoise: opts.denoise,
  });

  const previewScale = choosePreviewScale(cleanReport.nativeCleanedSize, opts.previewScale);
  createDualPreview(cleanCandidatePath, previewPath, {
    scale: previewScale,
    light: '#F2F3F5',
    dark: '#181A20',
    gap: 16,
    padding: 16,
  });

  let sheetReport = null;
  if ((opts.frameW && opts.frameH) || (opts.cols && opts.rows)) {
    const baselinePath = path.join(qaDir, `${cfg.prefix}${workSlug}_sheet_check.png`);
    sheetReport = checkSheet(cleanCandidatePath, {
      frameW: opts.frameW,
      frameH: opts.frameH,
      cols: opts.cols,
      rows: opts.rows,
      baselineOut: baselinePath,
    });
  }

  const issues = [...cleanReport.inspection.issues];
  const warnings = [...cleanReport.inspection.warnings];

  if (cleanReport.inspection.transparentPixels >= cleanReport.inspection.totalPixels) {
    issues.push({
      code: 'EMPTY_AFTER_CLEAN',
      message: 'All pixels became transparent after background removal. Adjust --bg keep or lower --bg-tol.',
    });
  }
  if (sheetReport) {
    for (const iss of sheetReport.issues) issues.push(iss);
    for (const warn of sheetReport.warnings) warnings.push(warn);
  }

  const strictFailed = Boolean(opts.strict && warnings.length > 0);
  const passed = issues.length === 0 && !strictFailed;

  const targetFilename = buildTargetFilename({
    sourcePath: absInput,
    category,
    customName: opts.name,
    variant: opts.variant,
    sizeSuffix: opts.sizeSuffix,
    nativeCleanedSize: cleanReport.nativeCleanedSize,
  });
  const targetDir = path.join(assetsRoot, category);
  const targetAssetPath = path.join(targetDir, targetFilename);

  const relTo = (baseDir, target) => {
    const r = path.relative(baseDir, target);
    if (r && !r.startsWith('..') && !path.isAbsolute(r)) {
      return r.replace(/\\/g, '/');
    }
    return path.relative(process.cwd(), target).replace(/\\/g, '/');
  };

  const entryResult = {
    sourceFile: relTo(stagingRoot, absInput),
    category,
    targetFilename,
    targetPath: relTo(assetsRoot, targetAssetPath),
    status: passed ? (opts.dryRun ? 'DRY_RUN_PASS' : 'PROMOTED') : 'REJECTED',
    nativeSize: cleanReport.nativeCleanedSize,
    paletteColors: cleanReport.quantization.colorsAfter || cleanReport.inspection.visiblePaletteColors,
    colorsBeforeClean: cleanReport.quantization.colorsBefore || cleanReport.inspection.visiblePaletteColors,
    detectedGrid: cleanReport.detectedGrid,
    background: cleanReport.background,
    denoisedSpeckles: cleanReport.denoisedSpeckles,
    fringeCleanup: cleanReport.fringeCleanup,
    qaArtifacts: {
      cleanedCandidate: relTo(stagingRoot, cleanCandidatePath),
      dualPreview: relTo(stagingRoot, previewPath),
      qaReport: relTo(stagingRoot, qaReportPath),
    },
    issues,
    warnings,
    sheetCheck: sheetReport ? { status: sheetReport.status, baselineY: sheetReport.dominantGroundBaselineY } : null,
    godotImport: {
      texture_filter: 'Nearest',
      mipmaps: false,
      compress_mode: 'Lossless',
    },
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(qaReportPath, JSON.stringify(entryResult, null, 2), 'utf8');

  if (passed && !opts.dryRun) {
    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(cleanCandidatePath, targetAssetPath);

    if (opts.archiveRaw) {
      const archiveDir = path.join(stagingRoot, '_processed', category);
      fs.mkdirSync(archiveDir, { recursive: true });
      const destRaw = path.join(archiveDir, path.basename(absInput));
      fs.renameSync(absInput, destRaw);
      entryResult.archivedSource = path.relative(process.cwd(), destRaw).replace(/\\/g, '/');
    }
  } else if (!passed && !opts.dryRun) {
    fs.mkdirSync(rejectedDir, { recursive: true });
    fs.copyFileSync(previewPath, path.join(rejectedDir, `${cfg.prefix}${workSlug}_preview.png`));
    fs.writeFileSync(path.join(rejectedDir, `${cfg.prefix}${workSlug}_qa.json`), JSON.stringify(entryResult, null, 2), 'utf8');
  }

  return entryResult;
}

function updateAssetManifest(assetsRoot, results) {
  const manifestPath = path.join(assetsRoot, 'asset_manifest.json');
  let existing = [];
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (Array.isArray(parsed.assets)) existing = parsed.assets;
    } catch {
      existing = [];
    }
  }

  const byTarget = new Map(existing.map((e) => [e.targetPath, e]));
  for (const r of results) {
    if (r.status === 'PROMOTED') {
      byTarget.set(r.targetPath, {
        targetPath: r.targetPath,
        targetFilename: r.targetFilename,
        category: r.category,
        sourceFile: r.sourceFile,
        nativeSize: r.nativeSize,
        paletteColors: r.paletteColors,
        detectedGrid: r.detectedGrid,
        warnings: r.warnings,
        godotImport: r.godotImport,
        updatedAt: r.updatedAt,
      });
    }
  }

  const manifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    godotProjectSettingsHint: {
      default_texture_filter: 'Nearest',
      snap_2d_transforms_to_pixel: true,
      snap_2d_vertices_to_pixel: true,
    },
    assets: [...byTarget.values()].sort((a, b) => a.targetPath.localeCompare(b.targetPath)),
  };

  fs.mkdirSync(assetsRoot, { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifestPath;
}

function initWorkspaceDirs(sourceDir, outDir) {
  const stagingRoot = path.resolve(sourceDir);
  const assetsRoot = path.resolve(outDir);
  const cats = Object.keys(CATEGORY_CONFIG).filter((c) => c !== 'misc');

  for (const cat of cats) {
    fs.mkdirSync(path.join(stagingRoot, cat), { recursive: true });
    fs.mkdirSync(path.join(assetsRoot, cat), { recursive: true });
  }
  fs.mkdirSync(path.join(stagingRoot, '_qa'), { recursive: true });

  return {
    stagingRoot,
    assetsRoot,
    categories: cats,
  };
}

function parsePipelineArgs(rawArgs) {
  const cmd = rawArgs[0] && !rawArgs[0].startsWith('-') ? rawArgs[0] : 'run';
  const rest = cmd === rawArgs[0] ? rawArgs.slice(1) : rawArgs;

  const opts = {
    cmd,
    input: null,
    sourceDir: 'artsource',
    outDir: 'Assets',
    category: 'auto',
    name: null,
    variant: null,
    sizeSuffix: false,
    bg: 'category-default',
    bgTol: 22,
    bgChecker: false,
    fillHoles: false,
    scale: null,
    maxColors: 24,
    binaryAlpha: true,
    alphaThreshold: 128,
    denoise: true,
    previewScale: null,
    frameW: null,
    frameH: null,
    cols: null,
    rows: null,
    strict: false,
    dryRun: false,
    archiveRaw: false,
    json: false,
  };

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const next = rest[i + 1];
    if ((a === '--source' || a === '--staging') && next) { opts.sourceDir = next; i++; }
    else if ((a === '--out' || a === '--assets') && next) { opts.outDir = next; i++; }
    else if (a === '--category' && next) { opts.category = next; i++; }
    else if (a === '--name' && next) { opts.name = next; i++; }
    else if (a === '--variant' && next) { opts.variant = next; i++; }
    else if (a === '--size-suffix') { opts.sizeSuffix = true; }
    else if (a === '--bg' && next) { opts.bg = next; i++; }
    else if (a === '--bg-tol' && next) { opts.bgTol = parseInt(next, 10); i++; }
    else if (a === '--bg-checker') { opts.bgChecker = true; }
    else if (a === '--fill-holes') { opts.fillHoles = true; }
    else if (a === '--scale' && next) { opts.scale = parseFloat(next); i++; }
    else if (a === '--max-colors' && next) { opts.maxColors = parseInt(next, 10); i++; }
    else if (a === '--keep-alpha') { opts.binaryAlpha = false; }
    else if (a === '--alpha-threshold' && next) { opts.alphaThreshold = parseInt(next, 10); i++; }
    else if (a === '--no-denoise') { opts.denoise = false; }
    else if (a === '--preview-scale' && next) { opts.previewScale = parseInt(next, 10); i++; }
    else if (a === '--frame-w' && next) { opts.frameW = parseInt(next, 10); i++; }
    else if (a === '--frame-h' && next) { opts.frameH = parseInt(next, 10); i++; }
    else if (a === '--cols' && next) { opts.cols = parseInt(next, 10); i++; }
    else if (a === '--rows' && next) { opts.rows = parseInt(next, 10); i++; }
    else if (a === '--strict') { opts.strict = true; }
    else if (a === '--dry-run') { opts.dryRun = true; }
    else if (a === '--archive-raw') { opts.archiveRaw = true; }
    else if (a === '--json') { opts.json = true; }
    else if (!a.startsWith('-') && !opts.input) { opts.input = a; }
    else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function printUsage() {
  console.log(`Usage:
  node pixelart_pipeline.mjs init [--source artsource] [--out Assets]
  node pixelart_pipeline.mjs run [--source artsource] [--out Assets] [options]
  node pixelart_pipeline.mjs promote <staging_file> [--category characters] [--name hero] [options]

Categories & Name Prefixes:
  characters (chr_)  animations (anim_)  scenes (scene_, keeps bg)  tilesets (tile_, keeps bg)
  props (prop_)      ui (ui_)            vfx (vfx_)                 misc (asset_)

Options:
  --source, --staging DIR  Raw AI staging folder (default: artsource)
  --out, --assets DIR      Verified clean Assets folder (default: Assets)
  --category NAME          characters|animations|scenes|tilesets|props|ui|vfx|misc (default: auto from subfolder/prefix)
  --name SLUG              Normalized target filename stem (default: cleaned input stem)
  --variant TAG            Optional variant suffix (e.g. idle, walk, dark)
  --size-suffix            Append native _WxH suffix to filename
  --max-colors N           Max palette colors during clean (default: 24; 0 to disable)
  --bg auto|flood|keep|#HEX Override category default background mode
  --bg-tol N               Flood-fill tolerance (default: 22)
  --bg-checker             Also match secondary checkerboard corner color
  --fill-holes             Erase tiny enclosed interior background holes
  --scale N                Override grid period detection
  --strict                 Reject assets with soft warnings too
  --archive-raw            Move promoted source file into artsource/_processed/
  --dry-run                Run clean + QA in _qa/ without writing Assets/
  --json                   Output structured JSON summary`);
}

function runPipeline(opts) {
  if (opts.cmd === 'init') {
    const info = initWorkspaceDirs(opts.sourceDir, opts.outDir);
    if (opts.json) {
      console.log(JSON.stringify(info, null, 2));
    } else {
      console.log(`Initialized staging: ${info.stagingRoot}`);
      console.log(`Initialized assets:  ${info.assetsRoot}`);
      console.log(`Categories: ${info.categories.join(', ')}`);
    }
    return { status: 'OK', exitCode: 0, info };
  }

  let files = [];
  if (opts.cmd === 'promote') {
    if (!opts.input) {
      throw new Error('promote requires a <staging_file> argument');
    }
    files = [path.resolve(opts.input)];
  } else if (opts.cmd === 'run') {
    const stagingRoot = path.resolve(opts.sourceDir);
    files = collectStagingFiles(stagingRoot);
  } else {
    throw new Error(`Unknown command: ${opts.cmd}`);
  }

  if (files.length === 0) {
    const emptyReport = {
      sourceDir: path.resolve(opts.sourceDir),
      outDir: path.resolve(opts.outDir),
      processedCount: 0,
      promotedCount: 0,
      rejectedCount: 0,
      results: [],
    };
    if (opts.json) console.log(JSON.stringify(emptyReport, null, 2));
    else console.log(`No supported image files found in ${emptyReport.sourceDir}`);
    return { status: 'EMPTY', exitCode: 0, report: emptyReport };
  }

  const results = files.map((f) => processSingleAsset(f, opts));
  const promotedCount = results.filter((r) => r.status === 'PROMOTED' || r.status === 'DRY_RUN_PASS').length;
  const rejectedCount = results.filter((r) => r.status === 'REJECTED').length;

  let manifestPath = null;
  if (!opts.dryRun && promotedCount > 0) {
    manifestPath = updateAssetManifest(path.resolve(opts.outDir), results);
  }

  const report = {
    sourceDir: path.resolve(opts.sourceDir),
    outDir: path.resolve(opts.outDir),
    manifest: manifestPath || null,
    processedCount: results.length,
    promotedCount,
    rejectedCount,
    results,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Pipeline complete: ${results.length} processed | ${promotedCount} promoted | ${rejectedCount} rejected`);
    for (const r of results) {
      console.log(`- [${r.status}] ${r.sourceFile} -> ${r.targetPath} (${r.nativeSize}, ${r.paletteColors} colors)`);
      console.log(`  Preview: ${r.qaArtifacts.dualPreview}`);
      for (const iss of r.issues) console.log(`  [ISSUE:${iss.code}] ${iss.message}`);
      for (const w of r.warnings) console.log(`  [WARN:${w.code}] ${w.message}`);
    }
    if (report.manifest) {
      console.log(`Manifest updated: ${report.manifest}`);
    }
  }

  return {
    status: rejectedCount > 0 ? 'HAS_REJECTED' : 'PASS',
    exitCode: rejectedCount > 0 ? 2 : 0,
    report,
  };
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
  CATEGORY_CONFIG,
  canonicalCategory,
  inferCategoryFromPath,
  buildTargetFilename,
  collectStagingFiles,
  processSingleAsset,
  updateAssetManifest,
  initWorkspaceDirs,
  runPipeline,
};

if (isMainModule()) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }
  try {
    const opts = parsePipelineArgs(args);
    const outcome = runPipeline(opts);
    process.exit(outcome.exitCode);
  } catch (err) {
    console.error(`[pixelart_pipeline] ${err.message}`);
    process.exit(1);
  }
}
