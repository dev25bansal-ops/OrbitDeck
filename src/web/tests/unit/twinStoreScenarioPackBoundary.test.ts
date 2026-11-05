/**
 * K1-13 (2026-10-20) — twinStore.refreshScenarioPacks boundary normalisation.
 *
 * WHAT THIS PINS:
 * `loadScenarioPacks()` is an ASYNC BOUNDARY. Its resolver can be any
 * implementation, including a partial or error-shaped one. The store used to
 * destructure `({ scenarios, invalid })` and read `invalid.length` directly —
 * so a resolver that omits `invalid` (a degraded provider, a stale mock, a
 * future API change) threw a TypeError out of the boot path. The boot
 * `.catch(...)` swallowed it, so the app kept running and the failure was
 * visible only as a console error.
 *
 * The store now normalises the result AT THE BOUNDARY:
 *   - a missing / non-array `scenarios` -> []
 *   - a missing / non-array `invalid`   -> []
 *
 * so the boot path can never throw there, and the "invalid pack" toast still
 * fires when packs genuinely were bad.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loadScenarioPacks = vi.fn();

vi.mock('../../src/services/scenarioPackService', () => ({
  loadScenarioPacks: (...args: unknown[]) => loadScenarioPacks(...args),
}));

vi.mock('../../src/services/socketService', () => ({
  onMirrorState: () => () => {},
  onHostCommand: () => () => {},
  onRemoteEffect: () => () => {},
  onRoomError: () => () => {},
  onRoomConnectionChange: () => () => {},
  sendHostState: () => {},
  sendHostRelease: () => {},
  getJoinedRoomId: () => null,
}));

// The store's CONSTRUCTOR calls refreshScenarioPacks() (fire-and-forget at
// boot). The mock must therefore already resolve to a usable shape BEFORE the
// module is imported, or the boot call throws while the test module is still
// evaluating. Each test re-points the mock for its own case.
loadScenarioPacks.mockResolvedValue({ scenarios: [], invalid: [] });

const { twinStore: store } = await import('../../src/state/twinStore');

describe('twinStore.refreshScenarioPacks — result-shape boundary (K1-13)', () => {
  beforeEach(() => {
    loadScenarioPacks.mockReset();
    loadScenarioPacks.mockResolvedValue({ scenarios: [], invalid: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not throw when the resolver omits `invalid`', async () => {
    // The exact shape that used to crash: no `invalid` key at all.
    loadScenarioPacks.mockResolvedValue({ ok: false, scenarios: [], error: 'offline' });

    await expect(store.refreshScenarioPacks()).resolves.toBeUndefined();
  });

  it('does not throw when the resolver omits `scenarios`', async () => {
    loadScenarioPacks.mockResolvedValue({ invalid: [] });

    await expect(store.refreshScenarioPacks()).resolves.toBeUndefined();
  });

  it('does not throw when the resolver resolves to null', async () => {
    loadScenarioPacks.mockResolvedValue(null);

    await expect(store.refreshScenarioPacks()).resolves.toBeUndefined();
  });

  it('does not throw when `invalid` is not an array', async () => {
    loadScenarioPacks.mockResolvedValue({ scenarios: [], invalid: 'nope' });

    await expect(store.refreshScenarioPacks()).resolves.toBeUndefined();
  });

  it('keeps the bundled library intact when no packs load', async () => {
    const before = store.getScenarioList().length;
    loadScenarioPacks.mockResolvedValue({ scenarios: [], invalid: [] });

    await store.refreshScenarioPacks();

    expect(store.getScenarioList().length).toBe(before);
  });

  it('does not throw when an invalid pack entry lacks an `errors` array', async () => {
    // The toast detail line reads `p.errors[0]`; a malformed entry must not
    // throw there either.
    loadScenarioPacks.mockResolvedValue({
      scenarios: [],
      invalid: [{ id: 'pack-x' } as unknown as { id: string; errors: string[] }],
    });

    await expect(store.refreshScenarioPacks()).resolves.toBeUndefined();
  });
});
