import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testFiles = fs.readdirSync(__dirname)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();

if (testFiles.length === 0) {
  console.error('No *.test.mjs files found');
  process.exit(1);
}

for (const file of testFiles) {
  console.log(`\n=== Running ${file} ===`);
  const res = spawnSync(process.execPath, [path.join(__dirname, file)], {
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    console.error(`\nFAILED: ${file} (exit code ${res.status})`);
    process.exit(res.status || 1);
  }
}

console.log(`\nALL ${testFiles.length} TEST SUITES PASSED`);
