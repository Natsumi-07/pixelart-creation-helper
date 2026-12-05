import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SKILL_DIR = path.join(REPO_ROOT, 'skills', 'pixelart-creation-helper');
const SKILL_MD_PATH = path.join(SKILL_DIR, 'SKILL.md');

assert.ok(fs.existsSync(path.join(REPO_ROOT, 'LICENSE')), 'Root LICENSE file must exist');
assert.ok(fs.existsSync(SKILL_MD_PATH), 'SKILL.md must exist');

const raw = fs.readFileSync(SKILL_MD_PATH, 'utf8');
const lines = raw.split(/\r?\n/);
assert.ok(lines.length < 500, `SKILL.md should stay under 500 lines (got ${lines.length})`);

// Parse YAML frontmatter boundaries
assert.equal(lines[0].trim(), '---', 'SKILL.md must start with YAML frontmatter ---');
const endIdx = lines.indexOf('---', 1);
assert.ok(endIdx > 1, 'SKILL.md must close YAML frontmatter ---');
const frontmatter = lines.slice(1, endIdx).join('\n');

assert.match(frontmatter, /^name:\s*pixelart-creation-helper\s*$/m, 'Frontmatter name must match skill directory');
assert.match(frontmatter, /^description:\s*/m, 'Frontmatter must include description');

// Verify all referenced files inside the skill bundle exist (1-level deep)
const expectedFiles = [
  'references/examples.md',
  'references/palettes.md',
  'scripts/pixelart_check.mjs',
  'scripts/pixelart_clean.mjs',
  'scripts/pixelart_pipeline.mjs',
  'scripts/run_pixelfixer.mjs',
];
for (const rel of expectedFiles) {
  assert.ok(fs.existsSync(path.join(SKILL_DIR, rel)), `Expected skill resource missing: ${rel}`);
  assert.ok(raw.includes(rel), `SKILL.md should reference ${rel}`);
}

// Verify showcase assets referenced by README.md exist
const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
for (const asset of ['assets/example-before.jpg', 'assets/example-after.jpg', 'assets/chibi-before.jpg', 'assets/chibi-after.jpg']) {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, asset)), `Missing asset: ${asset}`);
  assert.ok(readme.includes(asset), `README.md should reference ${asset}`);
}

console.log('SKILL MANIFEST TEST PASSED');
