/**
 * Server boot smoke test.
 *
 * Verifies that the server startup entry point and routes/telemetry module
 * resolve repo root and dataset paths cleanly without throwing
 * `ReferenceError: __dirname is not defined in ES module scope`, even when
 * process.env.ORBITDECK_REPO_ROOT is deleted/unset.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveRepoRoot, REPO_ROOT } from '../src/routes/telemetry.js';

// Gate on datasets/raw, not datasets/: the directory exists on a bare checkout
// (datasets/LICENSE_NOTE.md and provenance.yaml are tracked) while the corpus
// does not, so a datasets/ check never skips and asserts a path that only the
// local 36 GB download provides. Computed at module load with the env still set,
// then re-asserted against env-less resolveRepoRoot() — the real contract is that
// the fallback infers the same root.
const HAS_DATASETS = fs.existsSync(path.join(resolveRepoRoot(), 'datasets', 'raw'));

describe('Server boot smoke test — repo root and __dirname resolution', () => {
  let savedEnvRoot: string | undefined;

  beforeEach(() => {
    savedEnvRoot = process.env.ORBITDECK_REPO_ROOT;
    delete process.env.ORBITDECK_REPO_ROOT;
  });

  afterEach(() => {
    if (savedEnvRoot !== undefined) {
      process.env.ORBITDECK_REPO_ROOT = savedEnvRoot;
    } else {
      delete process.env.ORBITDECK_REPO_ROOT;
    }
    vi.restoreAllMocks();
  });

  it('resolves repo root without ReferenceError when ORBITDECK_REPO_ROOT is deleted/unset', () => {
    delete process.env.ORBITDECK_REPO_ROOT;

    expect(() => resolveRepoRoot()).not.toThrow();
    const resolved = resolveRepoRoot();

    expect(typeof resolved).toBe('string');
    expect(resolved.length).toBeGreaterThan(0);
    expect(path.isAbsolute(resolved)).toBe(true);
    // datasets/ is gitignored — present on dev machines, absent on CI. The
    // smoke contract is that root resolves without ReferenceError to an
    // absolute path at the correct depth; the datasets-existence check is
    // a dataset-dependent bonus that skips on CI.
    if (!HAS_DATASETS) return;
    expect(fs.existsSync(path.join(resolved, 'datasets'))).toBe(true);
    expect(fs.existsSync(path.join(resolved, 'datasets', 'raw'))).toBe(true);
  });

  it.skipIf(!HAS_DATASETS)('exports module-level REPO_ROOT that contains datasets', () => {
    expect(typeof REPO_ROOT).toBe('string');
    expect(REPO_ROOT.length).toBeGreaterThan(0);
    expect(path.isAbsolute(REPO_ROOT)).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, 'datasets'))).toBe(true);
  });

  it('falls back to historical calculation without ReferenceError if datasets is absent', () => {
    delete process.env.ORBITDECK_REPO_ROOT;

    const origExistsSync = fs.existsSync;
    vi.spyOn(fs, 'existsSync').mockImplementation((targetPath: fs.PathLike) => {
      if (String(targetPath).includes('datasets')) return false;
      return origExistsSync(targetPath);
    });

    expect(() => resolveRepoRoot()).not.toThrow();
    const fallback = resolveRepoRoot();
    expect(typeof fallback).toBe('string');
    expect(path.isAbsolute(fallback)).toBe(true);
  });

  it('respects explicit ORBITDECK_REPO_ROOT when configured', () => {
    const customPath = path.resolve('D:/OrbitDeck');
    process.env.ORBITDECK_REPO_ROOT = customPath;

    const resolved = resolveRepoRoot();
    expect(resolved).toBe(customPath);
  });

  it.skipIf(!HAS_DATASETS)('imports server startup entry point without throwing ReferenceError', async () => {
    delete process.env.ORBITDECK_REPO_ROOT;

    const serverMod = await import('../src/server.js');
    expect(serverMod).toBeDefined();
    expect(serverMod.__test__).toBeDefined();
    expect(serverMod.__test__.app).toBeDefined();
    expect(serverMod.__test__.resolveRepoRoot).toBeDefined();

    const serverResolved = serverMod.__test__.resolveRepoRoot();
    expect(typeof serverResolved).toBe('string');
    expect(fs.existsSync(path.join(serverResolved, 'datasets'))).toBe(true);
  });
});
