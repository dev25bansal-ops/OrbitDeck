/**
 * Vacuity probe: for every `vi.spyOn(...)` in the audited files, is the mock
 * ever asserted to have been CALLED? A spy that records zero calls proves
 * nothing — the test passes whether or not the production code invoked it.
 *
 * ENFORCEMENT (wired 2026-12-10; was unenforced — printed findings, always
 * exited 0, referenced by no script, test or CI step):
 *   - `npm run test:vacuity` (src/web/package.json) runs this file directly.
 *   - `src/web/tests/unit/vacuityProbe.test.ts` shells this file under
 *     `npm test`, so the standard suite (and therefore CI's test:json /
 *     test:coverage runs, which execute the whole vitest suite) fails when
 *     the probe finds an unasserted named spy or a vacuous it/test body.
 *   - This script exits 1 when either count is non-zero, 2 when an audited
 *     directory is missing. A green exit is the gate, not the printed text.
 *
 * SCOPE (widened 2026-12-10 after classification — see below). BOTH suite
 * trees are scanned dynamically (every *.test.ts(x)):
 *   - src/web/tests/unit — 127 files at widening time.
 *   - src/web/src        — 247 files at widening time (the colocated suites).
 * The original frozen 30-file list let every new suite escape the audit by
 * construction (M-38); dynamic collection removes that escape.
 *
 * CLASSIFICATION OF THE NAIVE COLOCATED FLAGS (measured 2026-12-10). The
 * naive criterion — `expect(spy).toHaveBeenCalled*` only — produced 39
 * candidate flags across the 247 colocated files (104 named spies). Every
 * one was read in context and classified; there were ZERO genuine findings
 * (no unasserted spy-as-subject, no vacuous body — 4,127 matched it/test
 * parts plus all 22 colocated `it.each` bodies carry an expect). The 39:
 *
 *   A. Direct recorded-call read (12) — `<spy>.mock.calls`/`.mock.results`
 *      read and asserted on (FDIRChecklistPanel's `clearSpy`, twinStore.boot's
 *      `bootLogSpy`, liveTelemetryService.outage's `warn` ×4, …). Already
 *      recognised by the previous probe version.
 *   B. Helper-parameter read (5) — the spy is passed to a local helper whose
 *      body reads `<param>.mock.calls` (groundPassPlanner's `plannerWarnings(warn)`
 *      ×5; twinStore.boot's `settle(spy)` has the same shape but its spy also
 *      passes class A).
 *   B'. Counter/capture assertion (2) — the spy's implementation increments a
 *      counter or pushes to an array that the test then expects on:
 *      proceduralTextures' Math.random draw counter (expected 0), and
 *      twinStore.commandVocabulary's `executeCommand` spy, whose impl pushes
 *      forwarded commands into an array the tests assert on.
 *   C. Environment stubs (20) — the spy exists to pin or silence an ambient
 *      facility, not to observe production behaviour, so "was it called?" is
 *      not the assertion: Math.random determinism stubs (11; the 12th is B'),
 *      console.error silencing/capture stubs (5), Date.now clock stubs (2),
 *      Date.prototype.getHours/getMinutes timezone pins (2, frame.test.tsx).
 *
 * RECOGNISED ENVIRONMENT TARGETS (class C). A named spy on one of these is
 * reported as `[env-stub]`, counted in the PASS/FAIL summary, and never
 * counted as a problem:
 *   - `console.*`                    (any method)
 *   - `Math.random`
 *   - `Date.now`, `Date.prototype.get*`
 * Residual risk, stated plainly: a future bare console-silencing spy also
 * passes silently. That is the price of the false-positive-free gate the
 * 39-flag naive scan could not reach; the env-stub count in the output keeps
 * the class visible, and asserting a console spy (the common case) still
 * proves calls through classes A/B.
 *
 * OTHER PRECISION FIXES vs the original probe (corrections, not weakenings —
 * the original flagged asserted code as vacuous):
 *   - An it/test body counts as non-vacuous when it calls a local helper
 *     whose own definition contains `expect(` (telemetrySignaturesContract's
 *     `expectExcluded`), including generic helpers (`function f<T>(...)`).
 *   - `it.each`/`test.each` bodies are scanned too (their first argument is
 *     a table, not a title string, so the title-keyed split skipped them).
 * Inline (unassigned) spies stay CHECK-only, as in the original: without a
 * variable name there is nothing to track textually (46 in the colocated
 * tree, mostly console silencing and fetch/R3F doubles).
 */
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url)); // tools/
const WEB = path.join(__dirname, '..', 'src', 'web');
const DIR = path.join(WEB, 'tests', 'unit'); // enforced tree (original scope)
const DIR2 = path.join(WEB, 'src'); // colocated tree (widened 2026-12-10)

for (const dir of [DIR, DIR2]) {
  if (!fs.existsSync(dir)) {
    console.error(`vacuityProbe: audited directory does not exist: ${dir}`);
    process.exit(2);
  }
}

function collectTestFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p);
      } else if (/\.test\.tsx?$/.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

const TREES = [
  { dir: DIR, label: `tests/unit (${path.relative(WEB, DIR)})` },
  { dir: DIR2, label: `src/ colocated (${path.relative(WEB, DIR2)})` },
].map((t) => ({ ...t, files: collectTestFiles(t.dir) }));

/** Class C: ambient-facility targets — a stub, not a spy-as-subject. */
function isEnvironmentTarget(obj, prop) {
  if (!obj || !prop) return false;
  if (obj === 'console') return true;
  if (obj === 'Math' && prop === 'random') return true;
  if (obj === 'Date' && prop === 'now') return true;
  if (obj === 'Date.prototype' && /^get[A-Z]/.test(prop)) return true;
  return false;
}

/**
 * Helpers that read a parameter's recorded calls/results, e.g.
 * `plannerWarnings = (spy) => spy.mock.calls...`. Returns helper names.
 */
function mockReadingHelpers(src) {
  const helpers = new Set();
  const re = /(?:function\s+|const\s+|let\s+|var\s+)(\w+)\s*(?:<[^>]*>)?\s*=?\s*\(([^)]*)\)/g;
  for (const m of src.matchAll(re)) {
    const params = m[2]
      .split(',')
      .map((s) => s.trim().split(/[\s:=?]/)[0].replace(/[^A-Za-z0-9_$]/g, ''))
      .filter(Boolean);
    const body = src.slice(m.index, m.index + 1500);
    for (const p of params) {
      if (new RegExp(`\\b${p}\\s*\\.mock\\s*\\.\\s*(?:calls|results)\\b`).test(body)) {
        helpers.add(m[1]);
      }
    }
  }
  return helpers;
}

/**
 * Class B': the spy's implementation (inline arrow, or a named impl passed to
 * mockImplementation on the spyOn line) increments a counter / pushes to an
 * array, and that variable is read inside an `expect(...)` in the same file.
 */
function counterAsserted(src, name) {
  const written = new Set();
  const bodies = [];
  const directRe = new RegExp(`\\b${name}\\s*\\.\\s*mockImplementation\\s*\\(`, 'g');
  for (const m of src.matchAll(directRe)) bodies.push(src.slice(m.index, m.index + 900));
  const namedRe = /mockImplementation\s*\(\s*([A-Za-z_$][\w$]*)/g;
  for (const m of src.matchAll(namedRe)) {
    const before = src.slice(Math.max(0, m.index - 260), m.index);
    if (new RegExp(`\\b${name}\\b`).test(before) && /spyOn/.test(before)) {
      const ident = m[1];
      const defRe = new RegExp(`\\b${ident}\\b\\s*[:=][^\\n]*=>`, 'g');
      for (const d of src.matchAll(defRe)) bodies.push(src.slice(d.index, d.index + 900));
    }
  }
  for (const b of bodies) {
    for (const w of b.matchAll(/([A-Za-z_$][\w$]*)\s*(?:\+\+|\.push\s*\()/g)) written.add(w[1]);
  }
  for (const v of written) {
    if (new RegExp(`expect\\([^)]*\\b${v}\\b`).test(src)) return true;
    if (new RegExp(`expect\\(\\s*\\n?\\s*${v}\\b`).test(src)) return true;
  }
  return false;
}

/**
 * Is a named spy call-asserted in this file? Returns the recognising class
 * ('expect' | 'direct-mock' | 'helper-mock' | 'counter') or null. Class C
 * (environment targets) is decided by the caller via isEnvironmentTarget.
 */
function spyAssertion(src, name, helpers) {
  if (
    new RegExp(`expect\\([^)]*\\b${name}\\b[^)]*\\)\\.(?:not\\.)?toHaveBeenCalled\\w*`).test(src)
  ) {
    return 'expect';
  }
  // Reading the recorded calls/results IS asserting on the calls.
  if (new RegExp(`\\b${name}\\s*\\.mock\\s*\\.\\s*(?:calls|results)\\b`).test(src)) {
    return 'direct-mock';
  }
  for (const h of helpers) {
    if (new RegExp(`\\b${h}\\s*\\(\\s*${name}\\b`).test(src)) return 'helper-mock';
  }
  if (counterAsserted(src, name)) return 'counter';
  return null;
}

function expectHelpers(src) {
  const helpers = new Set();
  for (const m of src.matchAll(/(?:function\s+|const\s+|let\s+|var\s+)(\w+)\s*(?:<[^>]*>)?\s*[=(]/g)) {
    if (/\bexpect\s*\(/.test(src.slice(m.index, m.index + 900))) helpers.add(m[1]);
  }
  return helpers;
}

let problems = 0;
let vacuous = 0;
let envStubs = 0;
let totalFiles = 0;

for (const tree of TREES) {
  const { dir, label, files } = tree;
  totalFiles += files.length;

  // 1) every spyOn call, with the assigned variable name (if any)
  console.log(`\n=== vi.spyOn targets and whether they are ever call-asserted — ${label} ===`);
  console.log(`auditing ${files.length} test files under ${dir}`);
  for (const fp of files) {
    const f = path.relative(dir, fp);
    const src = fs.readFileSync(fp, 'utf8');
    const lines = src.split(/\r?\n/);
    const helpers = mockReadingHelpers(src);
    const spyNames = [];
    lines.forEach((l, i) => {
      const m = l.match(/(\w+)\s*=\s*vi\.spyOn\(\s*([^,]+?)\s*,\s*['"]([^'"]+)['"]/);
      const named = l.match(/(\w+)\s*=\s*vi\.spyOn\(/);
      if (m) spyNames.push({ name: m[1], obj: m[2].trim(), prop: m[3], line: i + 1, target: l.trim() });
      else if (named) spyNames.push({ name: named[1], obj: '', prop: '', line: i + 1, target: l.trim() });
      else if (/vi\.spyOn\(/.test(l)) spyNames.push({ name: '(inline)', obj: '', prop: '', line: i + 1, target: l.trim() });
    });
    if (!spyNames.length) continue;

    console.log(`\n--- ${f} ---`);
    for (const s of spyNames) {
      let flag;
      if (s.name === '(inline)') {
        flag = 'CHECK';
      } else if (spyAssertion(src, s.name, helpers)) {
        flag = 'ok';
      } else if (isEnvironmentTarget(s.obj, s.prop)) {
        flag = 'env-stub';
        envStubs++;
      } else {
        flag = 'NO-ASSERT';
        problems++;
      }
      console.log(`  [${flag.padEnd(9)}] ${s.name}  (line ${s.line})  :: ${s.target.slice(0, 90)}`);
    }
  }

  // 2) are there `it()` blocks with NO expect() at all (directly or via helper)?
  console.log(`\n=== it/test blocks containing no expect() (vacuous bodies) — ${label} ===`);
  for (const fp of files) {
    const f = path.relative(dir, fp);
    const src = fs.readFileSync(fp, 'utf8');
    const helpers2 = expectHelpers(src);
    // split on top-level `it(` / `test(` at 2-space indent
    const parts = src.split(/\n(?=\s*(?:it|test)(?:\.\w+)?\()/);
    for (const p of parts) {
      const m = p.match(/^\s*((?:it|test)(?:\.\w+)?)\(\s*['"`]([^'"`]*)/);
      const each = p.match(/^\s*((?:it|test)\.each)\s*\(/);
      if (!m && !each) continue;
      const hasExpect =
        /\bexpect\s*\(/.test(p) || [...helpers2].some((h) => new RegExp(`\\b${h}\\s*\\(`).test(p));
      if (!hasExpect) {
        vacuous++;
        const title = m ? m[2] : (p.match(/['"`]([^'"`]{1,90})['"`]/)?.[1] ?? '(it.each)');
        console.log(`  ${f}${tree.dir === DIR2 ? ` [${path.relative(WEB, dir)}]` : ''}: ${title}`);
      }
    }
  }
}

console.log('\nspies with NO call assertion anywhere in file:', problems);
console.log('it/test blocks with no expect() anywhere (vacuous bodies):', vacuous);
console.log(
  `scope: SCANNED ${totalFiles} files (${TREES[0].files.length} under tests/unit + ${TREES[1].files.length} colocated under src/); ` +
    `${envStubs} named spies recognised as environment stubs (console/Math.random/Date clock pins — see header class C)`,
);

if (problems > 0 || vacuous > 0) {
  console.error(
    `\nvacuityProbe: FAIL — ${problems} unasserted named spies, ${vacuous} vacuous bodies. ` +
      'Assert the spy was called (or read its .mock.calls/.mock.results), or add an expect() to the body.',
  );
  process.exit(1);
}
console.log(
  '\nvacuityProbe: PASS — every named spy is call-asserted and every it/test body asserts. ' +
    `Scanned ${totalFiles} files (tests/unit + src/ colocated).`,
);
