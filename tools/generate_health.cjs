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
 *             copy disagrees with reality (the CI freshness gate). READ-ONLY:
 *             it never writes outputs/health/ or docs/ (K7-15), and it fails
 *             when the run produced no coverage evidence at all (K7-14).
 *  --stdout   print the payload without writing. Also READ-ONLY (K7-15).
 *  --dist-only  publish dist-size evidence only; the one mode besides --write
 *             that is allowed to write outputs/health/web-dist.json.
 *
 * Fleet convention (GRAND_FLEET Wave 40): a wave whose gates change any
 * measured quantity regenerates this file before commit; docs may LINK to
 * health.json, never restate it (validated by
 * `python tools/validate_issue_catalog.py --facts`).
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

/**
 * Chunk bytes from a real build output.
 *
 * K7-15: the mirror copy in outputs/health/web-dist.json is PUBLISHED evidence,
 * so `writeMirror` decides whether this call may touch the filesystem at all.
 * The publishing modes (--write, --dist-only) pass true; the read-only modes
 * (--check, --stdout) pass false — a freshness gate must not mutate the tree
 * it is measuring (it used to rewrite the mirror on every --check run).
 */
function distChunks(writeMirror) {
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
    if (writeMirror) {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      fs.writeFileSync(mirror, JSON.stringify(payload, null, 2) + '\n');
    }
    if (payload.entryChunkBytes == null) die('dist/assets has no index-*.js entry chunk');
    return payload;
  }
  const m = readJsonOrNull(mirror);
  if (!m) die('no src/web/dist and no outputs/health/web-dist.json — run `npm run build` (web) or upload the CI artifact');
  return m;
}

/**
 * Web coverage pcts read from a real json-summary artifact.
 *
 * K7-14 — WHERE THE FLOOR ACTUALLY IS (this generator deliberately enforces no
 * number of its own, so the two cannot drift apart):
 *   - `src/web/vite.config.ts:118` — `thresholds: { lines: 68, branches: 58 }`
 *   - `.github/workflows/ci.yml:136-137` — the web job runs
 *     `npm run test:coverage`, so vitest itself fails below those thresholds.
 * Therefore a run of this tool can never publish a health.json whose coverage
 * is BELOW the floor in CI: the artifact it reads would not exist. What this
 * tool owns is only the honest reporting of the numbers plus, in --check, the
 * claim that coverage evidence EXISTS (see main()); a null here means "no floor
 * was evaluated in this run", not "coverage passed".
 */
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

/**
 * e2e spec + declaration counts.
 *
 * K7-28: `testDeclarations` is a STATIC PROXY, not "tests that ran". A reporter
 * based count is not available to this script: Playwright is configured with
 * `reporter: [['list'], ['html', ...]]` (src/web/playwright.config.ts:18) so no
 * JSON artifact exists to read, and this generator never runs a suite (see the
 * header). The scan is tightened so the proxy stops counting declarations that
 * are not runnable cases: comment-line prose (e.g. "... unmount test (K5-12 ...)")
 * and `test.skip` / `test.todo` markers, on top of the existing `test.describe`
 * exclusion. Treat the number as an upper bound on declared cases, never as a
 * pass/fail signal — e2e.lastLocalRun and the web-e2e job are the real evidence.
 */
function e2eCounts() {
  const specs = gitLines(['ls-files', 'src/web/tests/e2e']);
  let decls = 0;
  for (const s of specs) {
    const body = fs.readFileSync(p(s), 'utf8')
      .split(/\r?\n/)
      // Blank comment lines before matching so prose that reads like a call
      // ("the unmount test and the ... test (K5-12 split)") cannot match.
      .map((line) => {
        const t = line.trim();
        return (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) ? '' : line;
      })
      .join('\n');
    decls += (body.match(/\btest(\.\w+)*\s*\(/g) || []).filter(
      (m) => !/\.(describe|skip|todo)\b/.test(m),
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

function generate(writeMirror) {
  const web = vitestCounts(path.join(OUT_DIR, 'web-vitest.json'));
  const server = vitestCounts(path.join(OUT_DIR, 'server-vitest.json'));
  const dist = distChunks(writeMirror);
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
    policy: 'Docs may LINK to this file, not quote it. tools/validate_issue_catalog.py --facts enforces that on live docs (Doc Accuracy Register §6). e2e.lastLocalRun mirrors playwright\'s own test-results/.last-run.json and is advisory: it records whatever the most recent local e2e run measured, probe runs included.',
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

/**
 * WAVE-4: `e2e.lastLocalRun` is read from `src/web/test-results/.last-run.json`,
 * which is GITIGNORED (.gitignore:19). On a clean CI runner the file is absent,
 * `e2eLastRun()` returns null, and the freshness gate then reported a field
 * diff and returned 1 — so the gate was UNSATISFIABLE on every clean checkout,
 * exactly like the gitignored validator. The E2E job runs in a SEPARATE job
 * (`web-e2e`) and its artifact is not downloaded here, so this field can never
 * match. Provenance-only fields are excluded from the diff.
 *
 * W68: the exclusion must match FLATTEN's leaf granularity — `flatten` emits
 * `e2e.lastLocalRun.status` / `.failedTests` / `.at` (dotted leaves) when the
 * committed value is an object, and the bare `e2e.lastLocalRun` = 'null' leaf
 * when the measured value is null (a null isn't recursed, so it stringifies).
 * A parent-key `IGNORE` entry never matches either (`IGNORE.has('e2e.lastLocalRun.status')`
 * is false). On a clean runner the measured side has no populated leaves while a
 * committed file can carry them, so the gate compared committed values against
 * <absent>/'null' and was red on EVERY clean checkout — which, via
 * `needs: [server, web]`, also made CI skip the whole health-report job (and
 * with it the catalog --self-test/--facts steps). Prefix-ignore the whole
 * subtree (no trailing dot, so the bare leaf is covered too).
 */
const IGNORE = new Set(['ts', 'gitCommit']);
const IGNORE_PREFIXES = ['e2e.lastLocalRun'];
const isIgnored = (key) => IGNORE.has(key) || IGNORE_PREFIXES.some((p) => key.startsWith(p));

function main() {
  const mode = process.argv[2] || '--write';
  if (mode === '--dist-only') {
    // CI web job after `npm run build`: publish the dist-size evidence as
    // outputs/health/web-dist.json WITHOUT needing the vitest artifacts.
    distChunks(true);
    console.log('wrote outputs/health/web-dist.json from src/web/dist');
    return 0;
  }
  // K7-15: only --write publishes evidence, so only --write may mirror
  // outputs/health/web-dist.json. --stdout and --check measure, never mutate.
  const generated = generate(mode === '--write');
  if (mode === '--stdout') {
    process.stdout.write(JSON.stringify(generated, null, 2) + '\n');
    return 0;
  }
  if (mode === '--check') {
    // K7-14: coverage absent on BOTH sides produced no field diff, so the gate
    // reported green while no coverage floor had ever been evaluated in the run.
    // Fail fast on the missing evidence; the numeric floor itself lives in
    // src/web/vite.config.ts:118 and is gated by .github/workflows/ci.yml:136-137.
    if (generated.web.coverage.linesPct == null) {
      console.error('health.json --check FAILED: no web coverage evidence in this run');
      console.error('  measured web.coverage.linesPct=null and source=null — neither ' +
        'src/web/coverage/coverage-summary.json nor outputs/health/web-coverage-summary.json exists.');
      console.error('  Absent coverage means the thresholds in src/web/vite.config.ts:118 were never');
      console.error('  evaluated, so this file cannot be called green. Fix: run `npm run test:coverage`');
      console.error('  in src/web (the CI web job does, ci.yml:136-137) then regenerate health.json.');
      return 1;
    }
    const committed = readJson(HEALTH, 'the committed health.json is missing');
    const a = flatten(committed), b = flatten(generated);
    const diffs = [];
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (isIgnored(key) || key.endsWith('.source') || key === 'generatedBy' || key === 'policy') continue;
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
