#!/usr/bin/env node
/**
 * Extract the `run:` bodies of the `verify-compiled-twin` job out of
 * .github/workflows/ci.yml, verbatim, into <out-dir>/NN.sh plus manifest.tsv.
 *
 * WHY THIS EXISTS
 * step_battery.sh grades the SHIPPED text. A hand-copied approximation of a
 * step body tests the copy, and the copy is exactly where a disarm branch
 * survives unnoticed while the real job keeps it.
 *
 * USAGE (repo root; needs `npm ci` in src/web for the `yaml` dependency):
 *   node src/models/twin/ci/extract_steps.cjs /tmp/orbitdeck-ci-steps
 *
 * Two properties worth knowing before reading the output:
 *   - YAML normalises line breaks inside a block scalar, so the extracted
 *     bodies are LF even though ci.yml is CRLF. That is what bash wants. The
 *     DATA files the steps read (parity_golden.txt) stay CRLF, which is why the
 *     step's awk strips \r and why a `^hash$` sed cannot edit the golden.
 *   - `working-directory` is recorded in the manifest, not applied here. The
 *     battery cd's into a staged build directory, which is what the job's
 *     defaults.run.working-directory does to the real steps.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const repoRoot = path.resolve(__dirname, '../../../..');
const outDir = process.argv[2];
if (!outDir) {
  console.error('usage: node extract_steps.cjs <out-dir>');
  process.exit(2);
}

// Resolved against src/web/package.json rather than this script's directory:
// `yaml` is a declared dependency there, and a bare require('yaml') from a
// folder with no node_modules of its own would fail for every maintainer.
const YAML = createRequire(path.join(repoRoot, 'src/web/package.json'))('yaml');

const doc = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8'));
const job = doc.jobs['verify-compiled-twin'];
if (!job) {
  console.error('verify-compiled-twin job not found in .github/workflows/ci.yml');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const defaultWd = (job.defaults && job.defaults.run && job.defaults.run['working-directory']) || '.';
const manifest = [];
job.steps.forEach((step, i) => {
  const id = String(i).padStart(2, '0');
  if (!step.run) {
    manifest.push(`${id}\t${step.name || step.uses}\t(uses)`);
    return;
  }
  const file = `${id}.sh`;
  fs.writeFileSync(path.join(outDir, file), step.run.endsWith('\n') ? step.run : step.run + '\n');
  manifest.push(`${id}\t${step.name}\t${file}\twd=${step['working-directory'] || defaultWd}`);
});
fs.writeFileSync(path.join(outDir, 'manifest.tsv'), manifest.join('\n') + '\n');
console.log(manifest.join('\n'));