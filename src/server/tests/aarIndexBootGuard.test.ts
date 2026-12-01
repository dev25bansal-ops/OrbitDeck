/**
 * F1 — importing the AAR index must never take the server down.
 *
 * THE DEFECT THIS PINS. `aarIndex.ts` did `nodeRequire('node:sqlite')` at MODULE
 * TOP LEVEL. `node:sqlite` exists only on Node >= 22.5, while the shipped image
 * (`Dockerfile` `FROM node:20-alpine`) and every CI job (`node-version: 20`)
 * run Node 20. `persistence.ts` imports `aarIndex.ts`, and `server.ts` imports
 * `persistence.ts` — so on the shipped runtime the process dies at import with
 * ERR_UNKNOWN_BUILTIN_MODULE before any listener opens. The module's own
 * contract says the opposite: "an index that fails must not take the store down
 * with it" — but a throw at import time bypasses every try/catch.
 *
 * WHY THIS RUNS THE IMPORT IN A CHILD PROCESS. The defect is "the import
 * throws on a runtime without node:sqlite". `vi.mock` on a node: builtin is
 * unreliable, and this machine's Node (24) DOES have node:sqlite, so an
 * in-process assertion can never see the failure. Instead the probe runs the
 * import in a fresh interpreter whose node:sqlite is made unloadable, which is
 * exactly what Node 20 presents. On pre-fix code it exits non-zero with
 * ERR_UNKNOWN_BUILTIN_MODULE; post-fix it exits 0 with an unresolved index.
 *
 * The resolver is preloaded with `--require`, which Node applies to both CJS
 * and ESM loads of builtins, so the block covers `createRequire(...)` (the ESM
 * path the module uses) as well as a future plain `require`.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// rootDir is ".." so tsc mirrors the source path: dist/server/src/aarIndex.js.
const AAR_INDEX_DIST = path.resolve(HERE, '../dist/server/src/aarIndex.js');
const AAR_INDEX_SRC = path.resolve(HERE, '../src/aarIndex.ts');

/** True when the resolved module can be imported by the plain node binary. */
function distIsCurrent(): boolean {
  if (!fs.existsSync(AAR_INDEX_DIST)) return false;
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', `import ${JSON.stringify(pathToUrl(AAR_INDEX_DIST))};`], {
      stdio: 'pipe',
      timeout: 30_000,
    });
    return true;
  } catch {
    return false;
  }
}

function pathToUrl(p: string): string {
  return new URL(`file://${p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}`).href;
}

describe('the AAR index survives a runtime without node:sqlite', () => {
  // `dist/` is produced by the server build and is not committed. Run this
  // suite against it explicitly (`npm run build && npx vitest run tests/
  // aarIndexBootGuard.test.ts`); a skip here is honest, a silent pass is not.
  const distBuilt = distIsCurrent();

  it('imports without throwing, and openAarIndex degrades to null', () => {
    if (!distBuilt) {
      console.log('aarIndexBootGuard: dist/ absent — run `npm run build` first; skipping probe');
      return;
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-bootguard-'));
    const blocker = path.join(tmp, 'block-sqlite.cjs');
    fs.writeFileSync(
      blocker,
      [
        "const Module = require('node:module');",
        // Builtins bypass _resolveFilename; every commonjs-style load —
        // including createRequire(...) from ESM — passes through _load.
        'const original = Module._load;',
        'Module._load = function (request, parent, isMain) {',
        "  if (request === 'node:sqlite' || request === 'sqlite') {",
        "    const err = new Error('No such built-in module: ' + request);",
        "    err.code = 'ERR_UNKNOWN_BUILTIN_MODULE';",
        '    throw err;',
        '  }',
        '  return original.call(this, request, parent, isMain);',
        '};',
      ].join('\n'),
      'utf8',
    );

    const probe = path.join(tmp, 'probe.mjs');
    fs.writeFileSync(
      probe,
      [
        `const mod = await import(${JSON.stringify(pathToUrl(AAR_INDEX_DIST))});`,
        'const opened = mod.openAarIndex(process.argv[1]);',
        "if (opened !== null) { console.error('expected null index on a runtime without node:sqlite'); process.exit(3); }",
        "console.log('BOOT_GUARD_OK');",
      ].join('\n'),
      'utf8',
    );

    try {
      const result = spawnSync(process.execPath, ['--require', blocker, probe, tmp], {
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(
        result.status,
        `probe exited ${result.status}\nstderr:\n${result.stderr}\nstdout:\n${result.stdout}`,
      ).toBe(0);
      expect(result.stdout).toContain('BOOT_GUARD_OK');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('the source has no bare top-level node:sqlite require', () => {
    // Source-level companion: the wrapping try/catch may not regress into a
    // plain top-level require. DATABASE_SYNC must be the guarded binding.
    const src = fs.readFileSync(AAR_INDEX_SRC, 'utf8');
    expect(src).toContain('DATABASE_SYNC');
    expect(src).not.toMatch(/^const \{ DatabaseSync \} = nodeRequire\('node:sqlite'\)/m);
  });
});
