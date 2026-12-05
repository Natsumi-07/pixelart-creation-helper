import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'skills', 'pixelart-creation-helper', 'scripts', 'run_pixelfixer.mjs');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelfixer-bootstrap-test-'));

try {
  // 1. Check syntax & --help
  const h = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /--setup-only/);

  // 2. Populate cache directory with the known `from detector import detect` bug
  const cacheDir = path.join(TMP_DIR, 'cache');
  const cachedCliPath = path.join(cacheDir, 'python', 'pixelfixer', 'cli.py');
  fs.mkdirSync(path.dirname(cachedCliPath), { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'python', 'pixelfixer', '__init__.py'), '', 'utf8');
  fs.writeFileSync(cachedCliPath, 'from detector import detect\nprint("ok")\n', 'utf8');

  // 3. Run run_pixelfixer.mjs --setup-only against isolated cache dir
  const r = spawnSync(process.execPath, [SCRIPT, '--setup-only'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PIXELFIXER_CACHE_DIR: cacheDir,
    },
  });
  assert.equal(r.status, 0, `Expected 0, got ${r.status}: ${r.stdout} ${r.stderr}`);

  const cachedCli = fs.readFileSync(cachedCliPath, 'utf8');
  assert.ok(!cachedCli.includes('from detector import detect'), 'Buggy import should be patched');
  assert.ok(cachedCli.includes('from pixelfixer import detect'), 'Patched import should be present');

  // 4. Verify idempotent second run
  const r2 = spawnSync(process.execPath, [SCRIPT, '--setup-only'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PIXELFIXER_CACHE_DIR: cacheDir,
    },
  });
  assert.equal(r2.status, 0);

  console.log('RUN_PIXELFIXER BOOTSTRAP TEST PASSED');
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
