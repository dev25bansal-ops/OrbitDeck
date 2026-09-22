#!/usr/bin/env node
/**
 * Task #21 (Wave 40, 2026-09-22): GENERATE docs/continuous-build/health.json
 * from real run artifacts instead of letting prose restate numbers that then
 * rot (Doc Accuracy Register §6 step 1 — "generate the numbers, don't restate
 * them"; the same register's §3 table is what un-generated numbers did).
 *
 * What it reads (this script NEVER runs test suites — it composes evidence):
 *  - outputs/health/web-vitest.json / server-vitest.json
 *      written by `npm run test:json` in src/web and src/server
 *      (vitest --reporter=json --outputFile.json=...).
 *  - src/web/dist/assets/*  — chunk byte sizes measured with fs.statSync;
 *      a copy lands in outputs/health/web-dist.json so the CI health-report
 *      job (which has no dist/) can use the uploaded artifact instead.
 *  - src/web/coverage/coverage-summary.json ('json-summary' reporter, added
 *      to vite.config.ts this wave) or the uploaded outputs/health copy;
 *      absent => null + a note (coverage is only written by test:coverage).
 *  - Filesystem/git statics: e2e spec + `test(` declaration counts, tracked
 *      file counts, server.ts line count, largest public/models GLB/ONNX.
 *
 * Modes:
 *  (default)  write the generated health.json (ts=now, gitCommit=HEAD).
 *  --check    recompute and compare against the COMMITTED file, ignoring
 *             ts/gitCommit; exit 1 with a field diff when the committed
 *             copy disagrees with reality (the CI freshness gate).
 *  --stdout   print the payload without writing.
 *
 * Fleet convention (GRAND_FLEET Wave 40): a wave whose gates change any
 * measured quantity regenerates this file before commit; docs may LINK to
 * health.json, never restate it (validated by
 * `python outputs/validate_issue_catalog.py --facts`).
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'outputs', 'health');
const HEALTH = path.join(ROOT, 'docs', 'continuous-build', 'health.json');
const p = (...s) => path.join(ROOT, ...s);

const die = (msg) => { console.error('generate_health: ' + msg); process.exit(1); };

const readJson = (f, hint) => {
  if (!fs.existsSync(f)) die(`missing ${path.relative(ROOT, f)} — ${hint}`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
};
const readJsonOrNull = (f) => {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
};

const git = (args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
const gitLines = (args) => git(args).split(/\r?\n/).filter(Boolean);

/** Fold one vitest json-reporter artifact into counts. */
function vitestCounts(file) {
  const j = readJson(file, 'run `npm run test:json` in the matching package first');
  const results = j.testResults || [];
  const tests = results.reduce((n, r) => n + (r.assertionResults || []).length, 0);
  return {
    testFilesCollected: results.length,
    tests,
    passed: j.numPassedTests ?? 0,
    failed: j.numFailedTests ?? 0,
    pending: j.numPendingTests ?? 0,
    success: j.success === true && (j.numFailedTests ?? 0) === 0,
  };
}

/** Chunk bytes from a real build output (and mirror to outputs/health). */
function distChunks() {
  const assetDir = p('src', 'web', 'dist', 'assets');
  const mirror = path.join(OUT_DIR, 'web-dist.json');
  if (fs.existsSync(assetDir)) {
    const bytes = (name) => {
      const f = path.join(assetDir, name);
      return fs.existsSync(f) ? fs.statSync(f).size : null;
    };
    const files = fs.readdirSync(assetDir).filter((f) => f.endsWith('.js'));
    const indexes = files.filter((f) => /^index-.*\.js$/.test(f));
    const largestIndex = indexes
      .map((f) => ({ f, size: bytes(f) }))
      .sort((a, b) => b.size - a.size)[0];
    const pick = (prefix) => files.find((f) => f.startsWith(prefix));
    const payload = {
      entryChunkFile: largestIndex ? largestIndex.f : null,
      entryChunkBytes: largestIndex ? largestIndex.size : null,
      threeVendorBytes: pick('three-vendor-') ? bytes(pick('three-vendor-')) : null,
      reactVendorBytes: pick('react-vendor-') ? bytes(pick('react-vendor-')) : null,
      ortWasmBytes: (() => {
        const w = fs.readdirSync(assetDir).filter((f) => /ort-.*\.wasm$/.test(f))
          .map((f) => bytes(f)).filter((n) => n != null);
        return w.length ? Math.max(...w) : null;
      })(),
      indexChunkCount: indexes.length,
    };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(mirror, JSON.stringify(payload, null, 2) + '\n');
    if (payload.entryChunkBytes == null) die('dist/assets has no index-*.js entry chunk');
    return payload;
  }
  const m = readJsonOrNull(mirror);
  if (!m) die('no src/web/dist and no outputs/health/web-dist.json — run `npm run build` (web) or upload the CI artifact');
  return m;
}

function coveragePcts() {
  const candidates = [
    p('src', 'web', 'coverage', 'coverage-summary.json'),
    path.join(OUT_DIR, 'web-coverage-summary.json'),
  ];
  for (const f of candidates) {
    const j = readJsonOrNull(f);
    const total = j && j.total;
    if (total) {
      return {
        linesPct: total.lines && total.lines.pct != null ? total.lines.pct : null,
        branchesPct: total.branches && total.branches.pct != null ? total.branches.pct : null,
        source: path.relative(ROOT, f).replace(/\\/g, '/'),
      };
    }
  }
  return { linesPct: null, branchesPct: null, source: null /* run test:coverage to fill */ };
}

function e2eCounts() {
  const specs = gitLines(['ls-files', 'src/web/tests/e2e']);
  let decls = 0;
  for (const s of specs) {
    const body = fs.readFileSync(p(s), 'utf8');
    decls += (body.match(/\btest(\.\w+)*\s*\(/g) || []).filter(
      (m) => !/^test\.describe/.test(m),
    ).length;
  }
  return { specFiles: specs.length, testDeclarations: decls };
}

/** Playwright's own record of the most recent local run; null when none exists. */
function e2eLastRun() {
  const lr = p('src', 'web', 'test-results', '.last-run.json');
  try {
    const data = JSON.parse(fs.readFileSync(lr, 'utf8'));
    const failed = Array.isArray(data.failedTests) ? data.failedTests.length : 0;
    const st = fs.statSync(lr);
    return {
      status: failed > 0 ? 'FAIL' : 'PASS',
      failedTests: failed,
      at: st.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

function largestUnder(dirRel, ext) {
  const root = p(...dirRel.split('/'));
  if (!fs.existsSync(root)) return null;
  // Recursive: CI measures with `find public/models -type f -name "*.glb"` and
  // the assets live one level down (models/satellite/, models/onnx/).
  let max = null;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, f.name);
      if (f.isDirectory()) { stack.push(full); continue; }
      if (!f.name.endsWith(ext)) continue;
      const size = fs.statSync(full).size;
      if (max == null || size > max.bytes) {
        max = { file: path.relative(root, full).split(path.sep).join('/'), bytes: size };
      }
    }
  }
  return max;
}

function generate() {
  const web = vitestCounts(path.join(OUT_DIR, 'web-vitest.json'));
  const server = vitestCounts(path.join(OUT_DIR, 'server-vitest.json'));
  const dist = distChunks();
  const cov = coveragePcts();
  const e2e = e2eCounts();
  const e2eRun = e2eLastRun();
  const tracked = gitLines(['ls-files']);
  const webTestFilesTracked = tracked.filter(
    (f) => f.startsWith('src/web/') && /\.test\.tsx?$/.test(f)).length;
  const serverTestFilesTracked = tracked.filter(
    (f) => f.startsWith('src/server/tests/') && f.endsWith('.test.ts')).length;
  let commit = 'unknown';
  try { commit = git(['rev-parse', 'HEAD']).trim(); } catch { /* no git (shouldn't happen) */ }
  return {
    schema: 3,
    generatedBy: 'tools/generate_health.cjs — NEVER edit by hand; regenerate with `node tools/generate_health.cjs` after the gate runs that refresh outputs/health/',
    policy: 'Docs may LINK to this file, not quote it. outputs/validate_issue_catalog.py --facts enforces that on live docs (Doc Accuracy Register §6). e2e.lastLocalRun mirrors playwright\'s own test-results/.last-run.json and is advisory: it records whatever the most recent local e2e run measured, probe runs included.',
    ts: new Date().toISOString(),
    gitCommit: commit,
    web: {
      ...web,
      testFilesTracked: webTestFilesTracked,
      coverage: cov,
      artifacts: {
        entryChunkFile: dist.entryChunkFile,
        entryChunkBytes: dist.entryChunkBytes,
        entryChunkKB: dist.entryChunkBytes != null ? Math.round((dist.entryChunkBytes / 1024) * 10) / 10 : null,
        indexChunkCount: dist.indexChunkCount,
        threeVendorBytes: dist.threeVendorBytes,
        reactVendorBytes: dist.reactVendorBytes,
        ortWasmBytes: dist.ortWasmBytes,
      },
    },
    server: {
      ...server,
      testFilesTracked: serverTestFilesTracked,
    },
    e2e: { ...e2e, lastLocalRun: e2eRun },
    repo: {
      trackedFiles: tracked.length,
      serverTsLines: fs.readFileSync(p('src', 'server', 'src', 'server.ts'), 'utf8').split('\n').length,
    },
    assets: {
      largestGlb: largestUnder('src/web/public/models', '.glb'),
      largestOnnx: largestUnder('src/web/public/models', '.onnx'),
    },
    status: web.success && server.success ? 'PASS' : 'FAIL',
  };
}

/** Field-wise diff over the generated schema, ignoring provenance keys. */
function flatten(obj, prefix = '', into = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, into);
    else into[key] = JSON.stringify(v);
  }
  return into;
}

const IGNORE = new Set(['ts', 'gitCommit']);

function main() {
  const mode = process.argv[2] || '--write';
  if (mode === '--dist-only') {
    // CI web job after `npm run build`: publish the dist-size evidence as
    // outputs/health/web-dist.json WITHOUT needing the vitest artifacts.
    distChunks();
    console.log('wrote outputs/health/web-dist.json from src/web/dist');
    return 0;
  }
  const generated = generate();
  if (mode === '--stdout') {
    process.stdout.write(JSON.stringify(generated, null, 2) + '\n');
    return 0;
  }
  if (mode === '--check') {
    const committed = readJson(HEALTH, 'the committed health.json is missing');
    const a = flatten(committed), b = flatten(generated);
    const diffs = [];
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (IGNORE.has(key) || key.endsWith('.source') || key === 'generatedBy' || key === 'policy') continue;
      if (a[key] !== b[key]) diffs.push(`  ${key}: committed=${a[key]}  measured=${b[key]}`);
    }
    if (diffs.length) {
      console.error('health.json is STALE — measured values differ from the committed copy:');
      diffs.forEach((d) => console.error(d));
      console.error('Fix: run the gate recipe (test:json x2, build, optional coverage) then `node tools/generate_health.cjs` and commit the result.');
      return 1;
    }
    console.log('health.json --check OK: committed copy matches the measured artifacts.');
    return 0;
  }
  if (mode !== '--write') die(`unknown mode ${mode} (expected --write | --check | --stdout)`);
  fs.mkdirSync(path.dirname(HEALTH), { recursive: true });
  fs.writeFileSync(HEALTH, JSON.stringify(generated, null, 2) + '\n');
  console.log('wrote docs/continuous-build/health.json  status=' + generated.status +
    `  web=${generated.web.tests}/${generated.web.testFilesCollected}f` +
    `  server=${generated.server.tests}/${generated.server.testFilesCollected}f`);
  return 0;
}

process.exit(main());
