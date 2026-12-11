/**
 * FRESH-CLONE-1 — the RS256 half-pair guard must not fire under the test runner.
 *
 * THE DEFECT. `src/server/src/auth.ts` checks at module load whether `keys/`
 * holds exactly one half of the RS256 pair and calls `process.exit(1)` if so.
 * Neither half is committed — `jwt_public.pem` is gitignored exactly like
 * `jwt_private.pem` (root .gitignore `*.pem` + `keys/`; `src/server/keys/`
 * tracks only .gitignore / README.md / rotate-keys.sh) — so a fresh clone,
 * CI checkout and git worktree are balanced-absent by construction, and
 * deployments / CI mint per-run pairs locally. A half pair arises only if
 * one half is provisioned or restored locally. Importing `auth.ts` therefore
 * must not be killed by the guard in that case:
 *
 *   $ npx vitest run tests/jwt.test.ts
 *   FAIL  tests/jwt.test.ts
 *   Error: process.exit unexpectedly called with "1"
 *   Tests  23 skipped (23)
 *
 * THE FIX. Exempt `isTest` (NODE_ENV=test or ORBITDECK_TEST=1 — the same
 * discriminator the listener and signal handlers already use) and, when the
 * pair is incomplete under test, drop the orphan public key so the documented
 * HS256 fallback is coherent rather than half-RS256. Production keeps failing
 * closed: with NODE_ENV unset a half pair still exits 1.
 *
 * A6 #8 (2026-12-10): the loader was single-sourced into `auth.ts`; the
 * duplicate block in `server.ts` was deleted and this contract now scrapes
 * `auth.ts`.
 *
 * WHAT THIS PINS, and why it is a source-contract test rather than a live-boot
 * test: the real failure mode is `process.exit` during module evaluation, which
 * a test that merely imports the module cannot survive to assert on. So this
 * scrapes the guard itself and asserts the exemption is present and still
 * ordered before the exit — the condition that keeps the suites importable.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_SRC = readFileSync(path.resolve(__dirname, '../src/auth.ts'), 'utf8');

describe('FRESH-CLONE-1 — RS256 half-pair guard is test-mode exempt', () => {
  it('the fatal half-pair branch exists (so this test cannot pass vacuously)', () => {
    // If the guard is ever removed entirely this fails, which is correct: the
    // production protection is deliberate (D-05, fail closed on a half pair).
    expect(AUTH_SRC).toContain('[FATAL] keys/ contains only one half of the RS256 pair');
  });

  it('the half-pair exit is gated on !isTest', () => {
    // The exact condition that made every server suite unimportable in a fresh
    // clone. Asserted as a shape, not a line number, so refactors are free.
    const guard = /if\s*\(\s*hasPrivateFile\s*!==\s*hasPublicFile\s*&&\s*!isTest\s*\)/.exec(AUTH_SRC);
    expect(
      guard,
      'the half-pair guard must be `hasPrivateFile !== hasPublicFile && !isTest` — without `!isTest` a locally provisioned half pair (neither half is committed; deployments/CI mint per-run pairs) exits 1 during import and no server test can run',
    ).not.toBeNull();
  });

  it('the exit is still inside that guarded block, not reached unconditionally', () => {
    // Ordering matters: the exemption is worthless if process.exit(1) is also
    // called on a path that skips the guard.
    const guardIndex = AUTH_SRC.indexOf('hasPrivateFile !== hasPublicFile && !isTest');
    expect(guardIndex).toBeGreaterThan(-1);
    const bodyAfterGuard = AUTH_SRC.slice(guardIndex, guardIndex + 700);
    expect(bodyAfterGuard).toContain('process.exit(1)');
  });

  it('an incomplete pair under test clears BOTH key env vars (no half-RS256)', () => {
    // A public key with no private key is a verifier that cannot verify what it
    // signs. Under test the orphan half must be dropped.
    expect(AUTH_SRC).toMatch(
      /if\s*\(\s*isTest\s*&&\s*!keysLoadable\s*\)\s*\{[\s\S]{0,200}delete process\.env\.JWT_PRIVATE_KEY[\s\S]{0,200}delete process\.env\.JWT_PUBLIC_KEY/,
    );
  });

  it("the guard's own discriminator is the shared isTest, not a local copy", () => {
    // A locally re-derived test check would drift from the one the listener
    // gating uses; the module must import the shared export.
    expect(AUTH_SRC).toMatch(/import\s*\{[^}]*\bisTest\b[^}]*\}\s*from\s*'\.\/logger\.js'/);
  });

  it('the env half-key guard exists and is test-mode exempt (auth-only, A6 #8)', () => {
    // Exactly one of JWT_PRIVATE_KEY / JWT_PUBLIC_KEY in the environment is a
    // half-configured RS256 pair; without this the process would silently
    // downgrade to HS256. Present only in auth.ts — the surviving copy after
    // the server.ts duplicate was deleted.
    const guardIndex = AUTH_SRC.indexOf('!!process.env.JWT_PRIVATE_KEY !== !!process.env.JWT_PUBLIC_KEY && !isTest');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(AUTH_SRC.slice(guardIndex, guardIndex + 700)).toContain('process.exit(1)');
  });
});