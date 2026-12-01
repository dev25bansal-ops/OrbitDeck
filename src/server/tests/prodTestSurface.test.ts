/**
 * K6R-06 — the `__test__` export surface must be UNREACHABLE in production.
 *
 * ── The bug this pins ────────────────────────────────────────────────────
 * `server.ts` exported one object holding the module's ENTIRE test surface:
 * `app`, `io`, `server`, `activeSessions`, every rate limiter, the socket↔room
 * map, `hashCredential`, `shutdown`. The gate that closed it is
 *
 *     export const __test__: typeof testSurface = isTest ? testSurface : ({} as typeof testSurface);
 *
 * and `isTest` is `NODE_ENV === 'test' || ORBITDECK_TEST === '1'`. The build is
 * plain `tsc` with no dead-code elimination, so `__test__` and every handle it
 * names survive into `dist/server/src/server.js` — the only thing standing
 * between a deployed bundle and a live handle on the listening server is this
 * one conditional expression.
 *
 * Why a CHILD PROCESS rather than an in-runner import: the runner's
 * `tests/setup.ts` sets `NODE_ENV=test` AND `ORBITDECK_TEST=1` globally, so
 * `isTest` is unconditionally true inside the vitest worker. Importing
 * server.ts there can only ever observe the OPEN branch — the assertion would
 * pass vacuously and keep passing if someone deleted the gate. The only way to
 * exercise the closed branch is to evaluate the module in a process where
 * neither variable is set, which is what this file does.
 *
 * BOTH artefacts are probed, and that is deliberate rather than belt-and-
 * braces. The source (`src/server.ts`, via tsx) is what an editor changes and
 * what the vitest suites import; the build output (`dist/server/src/server.js`,
 * via node) is what actually ships. A probe that preferred dist/ — because it
 * "is the real thing" — went blind to a gate deleted in source, because dist/
 * is only refreshed by `npm run build` and CI runs the tests BEFORE the build
 * step. Conversely a source-only probe would not notice a build transform
 * widening the surface. Each half covers the other's staleness.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Every test in this file boots the full server in a CHILD PROCESS, which
 * takes ~11 s cold and longer under parallel suite load. The vitest default
 * (testTimeout 15 s, vitest.config.ts:8) left a 23% margin and timed out the
 * vacuity test on a full parallel run — a load flake, not a product failure.
 * The per-test budget below matches the probes' own execFileSync timeout;
 * the assertions are unchanged.
 */
const PROBE_TIMEOUT_MS = 120_000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.resolve(__dirname, '..');
const SERVER_TS = path.resolve(PKG_DIR, 'src/server.ts');
const SERVER_JS = path.resolve(PKG_DIR, 'dist/server/src/server.js');

/**
 * The handles that make this a real exposure rather than a theoretical one: a
 * caller holding `__test__.server` has the live http.Server, and with it
 * `.close()`; `io` is the whole Socket.IO registry. Asserted individually so a
 * partial regression names the handle it leaked instead of failing on a count.
 */
const LEAK_CRITICAL = ['server', 'io', 'app'] as const;

/**
 * Resolve the tsx entrypoint as a NODE-RUNNABLE script.
 *
 * Deliberately NOT `node_modules/.bin/tsx`: on Windows that shim is a `.cmd`
 * batch file, and `execFileSync` without `shell: true` cannot spawn it
 * (EINVAL) — and `shell: true` would reintroduce the environment the probe is
 * trying to drop. `tsx/dist/cli.mjs` is the same entrypoint the shim execs, run
 * directly through `process.execPath`, which is portable and needs no shell.
 */
function resolveTsxEntry(): { bin: string; args: string[] } {
  const cli = path.join(PKG_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (fs.existsSync(cli)) return { bin: process.execPath, args: [cli] };
  throw new Error('tsx not found under src/server/node_modules/tsx/dist/cli.mjs — cannot run the production gate probe');
}

/**
 * Evaluate `target` with NODE_ENV=production and report the keys the `__test__`
 * export actually carries.
 *
 * The env is built from a MINIMAL base rather than inherited from the runner:
 * `ORBITDECK_TEST` must be absent (it alone forces the gate open) and `NODE_ENV`
 * must be 'production'. Everything else the module needs to reach module scope
 * is supplied explicitly —
 *   • JWT_SECRET         — production aborts without a secret or RS256 keys.
 *                          Must clear the ≥32-char HS256 floor: on a fresh
 *                          checkout (no key files → HS256) a shorter probe
 *                          secret now exits during import.
 *   • ALLOW_GUEST        — 'true' throws at import; anything else is fine
 *   • ALLOWED_ORIGINS    — the localhost default contains no '*', so the
 *                          production wildcard exit is not triggered
 *   • DISABLE_STREAMS    — stops the NOAA/CelesTrak pollers from starting
 *   • ORBITDECK_DATA_DIR — keeps the probe off the real data/ store
 *   • PATH/SystemRoot/TEMP — the minimum node and the .cmd shim need on Windows
 *
 * The probe script is written into a fresh mkdtemp directory: a .mjs file next
 * to the package would land inside the vitest `include` glob.
 */
function probeProdTestSurface(target: string): string[] {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-prodgate-'));
  const entry = path.join(tmp, 'probe.mjs');
  const importUrl = 'file:///' + target.replace(/\\/g, '/');
  // A bracketed marker rather than "the whole of stdout": the module logs a
  // startup warning (TRUST_PROXY_HOPS) under the JSON logger, and any future
  // log line would otherwise break the parse for a reason unrelated to the
  // gate.
  fs.writeFileSync(
    entry,
    `const mod = await import(${JSON.stringify(importUrl)});\n` +
      "process.stdout.write('[[ODGATE]]' + JSON.stringify(Object.keys(mod.__test__)) + '[[/ODGATE]]\\n');\n" +
      'process.exit(0);\n',
    'utf8',
  );

  try {
    const runner = target.endsWith('.ts') ? resolveTsxEntry() : { bin: process.execPath, args: [] as string[] };
    const out = execFileSync(runner.bin, [...runner.args, entry], {
      cwd: PKG_DIR,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'production',
        JWT_SECRET: 'prod-gate-probe-secret-not-a-real-secret-0123456789abcdef',
        ALLOW_GUEST: 'false',
        ALLOWED_ORIGINS: 'http://localhost:5173',
        DISABLE_STREAMS: '1',
        ORBITDECK_DATA_DIR: path.join(tmp, 'data'),
        PORT: '0',
        SystemRoot: process.env.SystemRoot ?? '',
        TEMP: process.env.TEMP ?? tmp,
        TMP: process.env.TMP ?? tmp,
      },
      timeout: 120_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const match = /\[\[ODGATE\]\]([\s\S]*?)\[\[\/ODGATE\]\]/.exec(out);
    if (!match) {
      throw new Error(
        `production probe of ${path.basename(target)} emitted no [[ODGATE]] marker — the module ` +
          'probably exited during import (a production-only process.exit, e.g. a missing ' +
          `JWT_SECRET or ALLOWED_ORIGINS=*). stdout: ${out.slice(0, 500)}`,
      );
    }
    const parsed: unknown = JSON.parse(match[1]);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe('K6R-06 — production builds expose no reachable test-surface handles', () => {
  it('src/server.ts evaluates to an EMPTY __test__ under NODE_ENV=production', () => {
    const keys = probeProdTestSurface(SERVER_TS);
    for (const handle of LEAK_CRITICAL) {
      expect(keys, `__test__.${handle} is reachable in production (source)`).not.toContain(handle);
    }
    expect(keys).toEqual([]);
  }, PROBE_TIMEOUT_MS);

  it('the COMPILED dist/server/src/server.js is equally empty (when built)', () => {
    // Guard rather than assume: a fresh clone or a clean checkout has no dist/.
    // When it exists it is probed, because that is the artefact that ships.
    if (!fs.existsSync(SERVER_JS)) {
      // Nothing to assert — but say so, so a green run is never read as
      // "the build output was verified".
      expect(fs.existsSync(SERVER_JS), 'dist/ absent (run `npm run build`) — build output unverified').toBe(false);
      return;
    }
    const keys = probeProdTestSurface(SERVER_JS);
    for (const handle of LEAK_CRITICAL) {
      expect(keys, `__test__.${handle} is reachable in production (dist)`).not.toContain(handle);
    }
    expect(keys).toEqual([]);
  }, PROBE_TIMEOUT_MS);

  it('the gate is still the `isTest` conditional at the export site', () => {
    // Source-contract companion. The probes above prove the gate HOLDS for the
    // bytes they import but not that the gate is what holds it — a different
    // mechanism that happens to produce {} would pass them. This also catches a
    // rename of `isTest`, which no runtime probe can see.
    const gate = fs.readFileSync(SERVER_TS, 'utf8');
    expect(gate).toMatch(/export const __test__[^=]*=\s*isTest\s*\?\s*testSurface\s*:\s*\(\{\}/);
  });

  it('the surface is NOT vacuously empty — the same probe with isTest forced true yields the handles', () => {
    // The failure mode of every negative assertion: it also passes when nothing
    // is exported at all. So assert the OPEN branch is reachable by the same
    // mechanism, which proves the probe really can see the handles.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-prodgate-open-'));
    const entry = path.join(tmp, 'probe.mjs');
    const importUrl = 'file:///' + SERVER_TS.replace(/\\/g, '/');
    fs.writeFileSync(
      entry,
      `const mod = await import(${JSON.stringify(importUrl)});\n` +
        "process.stdout.write('[[ODGATE]]' + JSON.stringify(Object.keys(mod.__test__)) + '[[/ODGATE]]\\n');\n" +
        'process.exit(0);\n',
      'utf8',
    );
    try {
      const runner = resolveTsxEntry();
      const out = execFileSync(runner.bin, [...runner.args, entry], {
        cwd: PKG_DIR,
        env: {
          PATH: process.env.PATH ?? '',
          NODE_ENV: 'test',
          JWT_SECRET: 'prod-gate-probe-secret-not-a-real-secret-0123456789abcdef',
          ALLOW_GUEST: 'false',
          DISABLE_STREAMS: '1',
          ORBITDECK_DATA_DIR: path.join(tmp, 'data'),
          PORT: '0',
          SystemRoot: process.env.SystemRoot ?? '',
          TEMP: process.env.TEMP ?? tmp,
          TMP: process.env.TMP ?? tmp,
        },
        timeout: 120_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const match = /\[\[ODGATE\]\]([\s\S]*?)\[\[\/ODGATE\]\]/.exec(out);
      expect(match, 'open-branch probe emitted no marker').not.toBeNull();
      const keys: unknown = JSON.parse(match![1]);
      expect(Array.isArray(keys)).toBe(true);
      // The whole point: the OPEN branch really does carry the live handles,
      // so the empty production result is the gate's doing and not an
      // artefact of the module exporting nothing.
      expect(keys).toContain('server');
      expect(keys).toContain('io');
      expect(keys).toContain('app');
      expect((keys as string[]).length).toBeGreaterThan(20);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, PROBE_TIMEOUT_MS);
});
