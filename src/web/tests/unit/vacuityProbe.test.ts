// @vitest-environment node
/**
 * Enforcement wrapper for tools/vacuityProbe.mjs.
 *
 * THE DEFECT THIS CLOSES. The vacuity probe existed (twice — a hardcoded
 * `D:/OrbitDeck` copy in this very directory, and a repo-relative copy under
 * tools/) but nothing ran it: no npm script, no test, no CI step, and it
 * exited 0 whatever it found (M-38, docs/ISSUES_AND_REQUIRED_FIXES_2026-12-04).
 * A gate that prints and passes is how vacuous tests ship.
 *
 * WHAT THIS DOES. Shells the canonical probe (tools/vacuityProbe.mjs, now
 * repo-relative, dynamically scanning tests/unit AND the src/-colocated
 * suites — widened 2026-12-10 after classification; see the probe header
 * for the class table and the environment-stub rule — exiting 1 on
 * findings) under the standard suite, following the limitsRegisterFreshness
 * pattern: existence is asserted first so a moved script fails loudly
 * instead of silently never running. Because CI's web job runs the whole
 * vitest suite (`npm run test:json` + `npm run test:coverage`), this test
 * is the CI gate; no ci.yml edit is needed. `npm run test:vacuity` runs
 * the probe directly for a fast standalone check.
 *
 * WHAT IT DOES NOT PROVE. That an asserted spy was asserted in the SAME test
 * that created it, or that inline (unassigned) spies are ever called — the
 * probe is a file-level regex scan and says CHECK for those. That is the
 * probe's documented limit, unchanged; this wrapper only gives its verdict
 * teeth. Environment-target stubs (console/Math.random/Date pins) are
 * recognised as stubs, not spies-as-subject — see the probe header.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** src/web/tests/unit → repo root (tools/) */
const REPO_ROOT = resolve(__dirname, '../../../..');
const SCRIPT = resolve(REPO_ROOT, 'tools/vacuityProbe.mjs');

describe('vacuity probe enforcement', () => {
  it('the probe exists where this test expects it', () => {
    // If the script moves, this test must fail loudly rather than silently
    // pass by never running the check — the failure mode of a guard that
    // guards nothing.
    expect(existsSync(SCRIPT), `probe not found at ${SCRIPT}`).toBe(true);
  });

  it('npm run test:vacuity chains the canonical probe (standalone path is wired, not orphaned)', () => {
    const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'src/web/package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['test:vacuity'] ?? '', 'no test:vacuity script').toContain(
      'tools/vacuityProbe.mjs',
    );
  });

  it('the probe passes on the current tree (exit 0, no unasserted spies, no vacuous bodies)', () => {
    let output = '';
    let failed = false;
    try {
      output = execFileSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
    } catch (err) {
      failed = true;
      output = String(
        (err as { stderr?: string; stdout?: string }).stderr ??
          (err as { stdout?: string }).stdout ??
          err,
      );
    }
    expect(
      failed,
      `vacuity probe found unasserted spies or vacuous test bodies:\n${output}\n` +
        'Fix the flagged file, or run `node tools/vacuityProbe.mjs` for the list.',
    ).toBe(false);
    expect(output).toContain('vacuityProbe: PASS');
    expect(output).toContain('spies with NO call assertion anywhere in file: 0');
    expect(output).toContain('it/test blocks with no expect() anywhere (vacuous bodies): 0');
    // Scope is loud in the verdict: both trees are scanned (widened
    // 2026-12-10), and environment stubs are counted rather than hidden.
    // If the probe silently narrows back to tests/unit, this fails.
    expect(output).toContain('colocated under src/');
    expect(output).toContain('environment stubs (console/Math.random/Date clock pins');
  });
});
