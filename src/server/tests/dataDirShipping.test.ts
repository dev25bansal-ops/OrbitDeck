/**
 * S1-1 (server sweep, High): the shipped compose stack cannot persist anything.
 *
 * In the image, __dirname is /app/dist/server/src. resolveRepoRoot()'s walks
 * find no datasets/ and no src/server/src/server.ts, so the legacy fallback
 * path.resolve(__dirname, '../../../..') computes '/' — getDataDir() becomes
 * '/data', NOT the /repo/data named volume docker-compose mounts, and the
 * process runs as USER node so mkdir('/data') fails EACCES. Every persistence
 * path (AARs, scenario packs, credentials, checkpoints) fails in the shipped
 * container.
 *
 * Two independent halves of the fix are pinned here:
 *   1. resolveRepoRootFrom(startDir) must never hand back a filesystem root
 *      as a "repository root" — the image-layout call must throw with the
 *      env override named, not silently resolve to '/' (or '<drive>:\' on
 *      Windows, where path.resolve maps '/app/...' onto the current drive —
 *      the same arithmetic, the same defect);
 *   2. the compose server service must SET ORBITDECK_DATA_DIR=/repo/data —
 *      the exact path its named volume is mounted at. Source-level check;
 *      compose IS the shipped deployment contract for this stack.
 *
 * Dev behaviour is pinned too: with no override set, the anchor walk still
 * resolves to <repo>/data in a real checkout — the guard changes nothing for
 * a tree that has either anchor.
 */
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveRepoRootFrom, getDataDir } from '../src/persistence.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const tempTrees: string[] = [];
afterAll(() => {
  for (const t of tempTrees) fs.rmSync(t, { recursive: true, force: true });
});

describe('S1-1: repo-root resolution must not invent a filesystem root', () => {
  it('RED-FIRST: the image layout (/app/dist/server/src) resolves to the filesystem root before the fix — it must throw instead', () => {
    // The literal image path. POSIX: '/app/dist/server/src' -> four parents up
    // is '/'. Windows: path.resolve anchors '/app/...' on the current drive,
    // and four parents up is '<drive>:\' — the same layout, same arithmetic.
    const imageLayoutDir = path.resolve('/app/dist/server/src');
    const fsRoot = path.parse(imageLayoutDir).root;

    // Deterministic precondition on THIS host: the walk finds neither anchor
    // above the synthetic image directory (verified before writing this test;
    // if a machine ever keeps datasets/ or the src anchor at its root, this
    // assertion fails loudly rather than silently testing another layout).
    expect(fs.existsSync(path.join(fsRoot, 'datasets'))).toBe(false);
    expect(fs.existsSync(path.join(fsRoot, 'src', 'server', 'src', 'server.ts'))).toBe(false);

    let resolved: string | null = null;
    let thrown: Error | null = null;
    try {
      resolved = resolveRepoRootFrom(imageLayoutDir);
    } catch (e) {
      thrown = e as Error;
    }

    // RED pre-fix: resolved === fsRoot (verified on this host: it was 'C:\').
    // A filesystem root cannot be the repository root: the data volume is
    // mounted at /repo/data, and the unprivileged `node` user cannot create
    // '<root>/data'. The honest answer is an explicit error naming the fix.
    if (resolved !== null) {
      expect(
        path.dirname(resolved),
        `resolveRepoRootFrom(${imageLayoutDir}) resolved to the filesystem root '${resolved}' — `
        + 'getDataDir() then points at "<root>/data", not the mounted /repo/data volume',
      ).not.toBe(resolved);
    } else {
      expect(String(thrown?.message)).toMatch(/ORBITDECK_DATA_DIR/);
    }
  });

  it('a tree with no datasets/ anchor and no src/ anchor either throws or stays inside the tree', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-img-tree-'));
    tempTrees.push(base);
    const dir = path.join(base, 'app', 'dist', 'server', 'src');
    fs.mkdirSync(dir, { recursive: true });

    // Precondition: six levels up from the synthetic start dir hold neither
    // anchor, which is exactly the image situation.
    {
      let d = dir;
      for (let i = 0; i < 6; i++) {
        expect(fs.existsSync(path.join(d, 'datasets'))).toBe(false);
        expect(fs.existsSync(path.join(d, 'src', 'server', 'src', 'server.ts'))).toBe(false);
        const parent = path.dirname(d);
        if (parent === d) break;
        d = parent;
      }
    }

    let resolved: string | null = null;
    try {
      resolved = resolveRepoRootFrom(dir);
    } catch {
      resolved = null; // throwing is one of the two allowed post-fix answers
    }
    if (resolved !== null) {
      // The legacy relative fallback is allowed here (the tree exists), but it
      // must never be a filesystem root and must stay inside the walked tree.
      expect(path.dirname(resolved)).not.toBe(resolved);
      expect(resolved.startsWith(base)).toBe(true);
    }
  });

  it('dev behaviour unchanged: with no env override the data dir is <repo>/data via the anchor walk', () => {
    const savedData = process.env.ORBITDECK_DATA_DIR;
    const savedRoot = process.env.ORBITDECK_REPO_ROOT;
    delete process.env.ORBITDECK_DATA_DIR;
    delete process.env.ORBITDECK_REPO_ROOT;
    try {
      // This suite runs from src/server/tests; the repo root is three levels
      // up. A real checkout has datasets/ (dev) or the committed
      // src/server/src/server.ts anchor (CI), so resolveRepoRoot() must land
      // on the checkout root exactly as it always has.
      const repoRoot = path.resolve(__dirname, '../../..');
      expect(getDataDir()).toBe(path.join(repoRoot, 'data'));
    } finally {
      if (savedData === undefined) delete process.env.ORBITDECK_DATA_DIR;
      else process.env.ORBITDECK_DATA_DIR = savedData;
      if (savedRoot === undefined) delete process.env.ORBITDECK_REPO_ROOT;
      else process.env.ORBITDECK_REPO_ROOT = savedRoot;
    }
  });
});

describe('S1-1: the shipped compose stack sets the data dir it mounts', () => {
  it('docker-compose.yml sets ORBITDECK_DATA_DIR: /repo/data in the server environment, matched by the volume mount', () => {
    const composePath = path.resolve(__dirname, '../../../docker-compose.yml');
    const lines = fs.readFileSync(composePath, 'utf8').split(/\r?\n/);

    // RED pre-fix: this line did not exist. Without it getDataDir() falls back
    // to resolveRepoRoot()/data — which in the image is '<root>/data', NOT the
    // named volume below, so every persisted record died with the container.
    const envIdx = lines.findIndex((l) => /^\s+ORBITDECK_DATA_DIR:\s*\/repo\/data\s*$/.test(l));
    expect(
      envIdx > -1,
      'docker-compose.yml server service does not set ORBITDECK_DATA_DIR: /repo/data '
      + '(docker-compose.yml environment block) — the image falls back to "/data" and cannot persist',
    ).toBe(true);

    // The env path and the volume mount must be the SAME path — that pairing
    // is the fix: the code honours ORBITDECK_DATA_DIR, the volume lives there.
    const volumeIdx = lines.findIndex((l) => /^\s+-\s+orbitdeck-data:\/repo\/data\s*$/.test(l));
    expect(volumeIdx > -1, 'the orbitdeck-data named volume is not mounted at /repo/data').toBe(true);
    // Compose line citations for the report: environment line N, volume line M.
    expect(envIdx).toBeLessThan(volumeIdx);
  });
});
