/**
 * Task #21 (Wave 40, 2026-09-22): ensure the gitignored artifact directory the
 * vitest JSON reporters and the health generator use exists before any run.
 * Windows-safe (no shell `mkdir -p` needed in npm scripts):
 *   node ../../tools/ensure_health_dir.cjs
 */
const { mkdirSync } = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'outputs', 'health');
mkdirSync(dir, { recursive: true });
console.log('ok', dir);
