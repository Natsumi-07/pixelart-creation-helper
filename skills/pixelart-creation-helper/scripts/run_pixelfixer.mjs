#!/usr/bin/env node
/**
 * On-demand bootstrap & runner for Retro-Diffusion/pixel-art-fixer (MIT License).
 * Clones the upstream repository into a local cache on first use, auto-fixes the
 * known `from detector import detect` import bug in python/pixelfixer/cli.py,
 * resolves caller-relative paths, and runs via `uv` or an isolated Python venv.
 *
 * Usage:
 *   node scripts/run_pixelfixer.mjs <input.png> [--overlay grid.png] [pixelfixer flags...]
 *   node scripts/run_pixelfixer.mjs --setup-only
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const UPSTREAM_REPO = 'https://github.com/Retro-Diffusion/pixel-art-fixer.git';

function getCacheDir() {
  if (process.env.PIXELFIXER_CACHE_DIR) {
    return path.resolve(process.env.PIXELFIXER_CACHE_DIR);
  }
  return path.join(os.homedir(), '.cache', 'pixel-art-fixer');
}

function runCmd(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    stdio: opts.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    cwd: opts.cwd || process.cwd(),
    shell: false,
  });
}

function ensureRepoCloned(cacheDir) {
  const pyDir = path.join(cacheDir, 'python');
  const cliPath = path.join(pyDir, 'pixelfixer', 'cli.py');
  if (fs.existsSync(cliPath)) {
    return { pyDir, cliPath, freshlyCloned: false };
  }

  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
  const repoUrl = process.env.PIXELFIXER_REPO_URL || UPSTREAM_REPO;
  console.log(`[run_pixelfixer] Cloning ${repoUrl} into ${cacheDir}...`);
  const res = runCmd('git', ['clone', '--depth', '1', repoUrl, cacheDir]);
  if (res.status !== 0 || !fs.existsSync(cliPath)) {
    console.error(`[run_pixelfixer] Failed to clone ${repoUrl}. Ensure git and network access are available.`);
    process.exit(res.status || 1);
  }
  return { pyDir, cliPath, freshlyCloned: true };
}

function patchCliImport(cliPath) {
  const original = fs.readFileSync(cliPath, 'utf8');
  const brokenPattern = /\bfrom\s+detector\s+import\s+detect\b/g;
  if (!brokenPattern.test(original)) {
    return false;
  }
  const patched = original.replace(brokenPattern, 'from pixelfixer import detect');
  fs.writeFileSync(cliPath, patched, 'utf8');
  console.log(`[run_pixelfixer] Patched import in ${cliPath} (detector -> pixelfixer).`);
  return true;
}

function resolveCliPaths(rawArgs, callerCwd) {
  const pathFlags = new Set(['--overlay', '--output', '-o', '--input', '-i']);
  const out = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (pathFlags.has(arg) && i + 1 < rawArgs.length) {
      out.push(arg, path.resolve(callerCwd, rawArgs[i + 1]));
      i++;
    } else if (!arg.startsWith('-') && (i === 0 || !rawArgs[i - 1].startsWith('-'))) {
      // Positional file/dir arguments
      out.push(path.resolve(callerCwd, arg));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function commandWorks(cmd, baseArgs = []) {
  const res = runCmd(cmd, [...baseArgs, '--version'], { capture: true });
  return res.status === 0;
}

function findPython() {
  const candidates = [
    ['python', []],
    ['python3', []],
    ['py', ['-3']],
  ];
  for (const [cmd, baseArgs] of candidates) {
    if (commandWorks(cmd, baseArgs)) {
      return { cmd, baseArgs };
    }
  }
  return null;
}

function runWithUv(pyDir, reqPath, forwardedArgs) {
  const uvArgs = ['run'];
  if (fs.existsSync(reqPath)) {
    uvArgs.push('--with-requirements', reqPath);
  }
  uvArgs.push('python', '-m', 'pixelfixer.cli', ...forwardedArgs);
  return runCmd('uv', uvArgs, { cwd: pyDir });
}

function runWithVenv(cacheDir, pyDir, reqPath, pyInfo, forwardedArgs) {
  const venvDir = path.join(cacheDir, '.venv');
  const venvPy = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
  const stampFile = path.join(venvDir, '.deps_installed');

  if (!fs.existsSync(venvPy)) {
    console.log(`[run_pixelfixer] Creating isolated Python venv at ${venvDir}...`);
    const mk = runCmd(pyInfo.cmd, [...pyInfo.baseArgs, '-m', 'venv', venvDir]);
    if (mk.status !== 0) {
      console.error('[run_pixelfixer] Failed to create Python virtual environment.');
      process.exit(mk.status || 1);
    }
  }

  if (fs.existsSync(reqPath) && !fs.existsSync(stampFile)) {
    console.log('[run_pixelfixer] Installing pixelfixer Python dependencies into cache venv...');
    const pip = runCmd(venvPy, ['-m', 'pip', 'install', '-r', reqPath]);
    if (pip.status !== 0) {
      console.error('[run_pixelfixer] Failed to install Python dependencies.');
      process.exit(pip.status || 1);
    }
    fs.writeFileSync(stampFile, new Date().toISOString(), 'utf8');
  }

  return runCmd(venvPy, ['-m', 'pixelfixer.cli', ...forwardedArgs], { cwd: pyDir });
}

function printUsage() {
  console.log(`Usage:
  node scripts/run_pixelfixer.mjs <input.png> [--overlay grid.png] [pixelfixer flags...]
  node scripts/run_pixelfixer.mjs --setup-only

Environment variables:
  PIXELFIXER_CACHE_DIR   Override local cache directory (default: ~/.cache/pixel-art-fixer)
  PIXELFIXER_REPO_URL    Override git repository URL`);
}

function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes('--help') || rawArgs.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  const setupOnly = rawArgs.includes('--setup-only');
  const cacheDir = getCacheDir();
  const { pyDir, cliPath } = ensureRepoCloned(cacheDir);
  patchCliImport(cliPath);

  if (setupOnly) {
    console.log(`[run_pixelfixer] Ready at ${pyDir}`);
    process.exit(0);
  }

  const reqPath = path.join(pyDir, 'requirements.txt');
  const forwardedArgs = resolveCliPaths(rawArgs, process.cwd());

  if (commandWorks('uv')) {
    const res = runWithUv(pyDir, reqPath, forwardedArgs);
    process.exit(res.status ?? 1);
  }

  const pyInfo = findPython();
  if (!pyInfo) {
    console.error('[run_pixelfixer] Neither `uv` nor Python 3.9+ was found on PATH.');
    console.error('Install uv (https://docs.astral.sh/uv/) or Python 3.9+, then re-run this command.');
    process.exit(1);
  }

  const res = runWithVenv(cacheDir, pyDir, reqPath, pyInfo, forwardedArgs);
  process.exit(res.status ?? 1);
}

main();
