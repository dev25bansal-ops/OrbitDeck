/**
 * K1-12 (audit 2026-09-30, shard K1): `TwinStore`'s constructor fires
 * `void this.refreshScenarioPacks()`. Fire-and-forget is the right boot shape (the
 * bundled library must render immediately and an offline server must not block), but
 * `refreshScenarioPacks` is `loadScenarioPacks().then(...)` with no guard of its own —
 * unlike every entry point in scenarioPackService, which try/catches and resolves with
 * an error-shaped result. So a corrupt pack payload rejected into the bare `void`: an
 * unhandled rejection, with the scenario library silently left at `SCENARIO_LIBRARY`
 * and nothing in the log to say why.
 *
 * Pinned here:
 *   1. boot reports the rejection through the house channel (console.error, `[twinStore] `
 *      prefix — the same rule as `notify()`'s per-listener isolation) instead of
 *      attaching nothing at all;
 *   2. the degradation is the documented one: the bundled library is still served;
 *   3. the handler sits at the fire-and-forget SITE, not inside the shared method —
 *      an awaiting caller (ScenarioAuthoringModal) must still see the rejection;
 *   4. the second `void` site of the same class in this file — the host applying a
 *      remote command, whose worker RPC can reject — is handled the same way.
 *
 * Mock discipline: `socketService` is mocked with EXACTLY the eight bindings twinStore
 * imports (same shape as tests/unit/twinStoreRoom.test.ts) — dropping any one would make
 * the boot `bindRoomListeners()` throw and would disarm every assertion below.
 * `twinTransport` and `physicsEngine` are NOT mocked: the store runs on its real
 * main-thread fallback, so `executeCommand` is the real RPC shape (stubbed per-test only
 * where a rejection is being forced).
 *
 * No fake timers: `scenarioPackService` is mocked to a settled promise, so boot resolves
 * on microtasks plus one macrotask barrier — no wall-clock dependency to flake under a
 * loaded gate.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { RemoteEffect } from '@shared/roomEvents';

const bootRejection = vi.hoisted(() => new Error('K1-12: corrupt pack payload from the server'));

type Handler<T> = (payload: T) => void;
const captured = vi.hoisted(() => ({
  mirror: [] as Array<Handler<unknown>>,
  hostCommand: [] as Array<Handler<unknown>>,
  remoteEffect: [] as Array<Handler<unknown>>,
  roomError: [] as Array<Handler<unknown>>,
  connectionChange: [] as Array<Handler<boolean>>,
}));

vi.mock('../services/scenarioPackService', () => ({
  loadScenarioPacks: () => Promise.reject(bootRejection),
}));

vi.mock('../services/socketService', () => ({
  onMirrorState: vi.fn((cb: Handler<unknown>) => {
    captured.mirror.push(cb);
    return () => {};
  }),
  onHostCommand: vi.fn((cb: Handler<unknown>) => {
    captured.hostCommand.push(cb);
    return () => {};
  }),
  onRemoteEffect: vi.fn((cb: Handler<unknown>) => {
    captured.remoteEffect.push(cb);
    return () => {};
  }),
  onRoomError: vi.fn((cb: Handler<unknown>) => {
    captured.roomError.push(cb);
    return () => {};
  }),
  onRoomConnectionChange: vi.fn((cb: Handler<boolean>) => {
    captured.connectionChange.push(cb);
    return () => {};
  }),
  sendHostState: vi.fn(),
  sendHostRelease: vi.fn(),
  getJoinedRoomId: vi.fn(() => 'ROOM-1'),
}));

const BOOT_LOG =
  '[twinStore] Scenario pack refresh failed at boot; using bundled scenario library.';

/** twinStore is a module singleton, so the boot `void` runs exactly once per file —
 *  the dynamic import is memoised and the boot assertions live in one test. */
let storePromise: Promise<typeof import('../state/twinStore').twinStore> | null = null;
async function getStore() {
  if (!storePromise) {
    storePromise = import('../state/twinStore').then((m) => m.twinStore);
  }
  return storePromise;
}

/** Let the microtask queue drain and cross one macrotask, so the boot `void` chain
 *  (reject → `.then` skipped → `.catch` → console.error) has fully run before asserting. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('K1-12: boot pack refresh is fire-and-forget, not failure-and-silence', () => {
  it('logs the boot rejection on the house channel instead of leaving it to the console', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = await getStore();
    await settle();

    // RED pre-fix (twinStore.ts:229, bare `void this.refreshScenarioPacks()`):
    // "Number of calls: 0" — nothing was ever handed the rejection, so nothing logged
    // it. `outputs/audit-2026-09-30/tmp/T3/unhandled-shape-control.mjs` is the companion
    // control proving that the pre-fix promise shape really is reported by Node as an
    // unhandled rejection (`UNHANDLED_SEEN`) while the `.catch()` shape is not —
    // asserting both here would need `process`, which `tsconfig.app.json` (`types:
    // ["vite/client"]`) does not type for a colocated spec, and an
    // `expect(console.error).toHaveBeenCalled()` already pins the same fact: a rejection
    // with a handler attached cannot be unhandled.
    expect(errorSpy).toHaveBeenCalledWith(BOOT_LOG, bootRejection);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    // The degradation is the documented one, not a half-loaded library: the store still
    // serves the deterministic bundled base (and the merge never ran).
    expect(store.getScenarioList().length).toBeGreaterThan(0);
  });

  it('still rejects for an awaiting caller — the handler is at the site, not a swallow', async () => {
    const store = await getStore();
    // ScenarioAuthoringModal.tsx:241 returns this promise into its own chain; if the
    // fix had been `.catch()` INSIDE refreshScenarioPacks, the modal could no longer
    // tell a failed refresh from a successful one.
    await expect(store.refreshScenarioPacks()).rejects.toThrow('K1-12: corrupt pack payload');
  });

  it('handles a rejected remote-command RPC the same way (same-class site in this file)', async () => {
    const store = await getStore();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Typed against the real union, so this cannot drift into a payload the gateway
    // never sends (a `role`-less command effect would disarm the RBAC branch above the
    // line under test and the assertion would pass while lying).
    const effect: RemoteEffect = {
      type: 'command',
      commandName: 'DEPLOY_SOLAR_ARRAY',
      parameters: {},
      by: 'instructor-seat',
      role: 'instructor',
    };
    const rpcFailure = new Error('worker RPC died');
    vi.spyOn(store, 'executeCommand').mockRejectedValue(rpcFailure);
    try {
      store.startHosting();
      // The host applies a peer's command intent; the result is discarded and the RPC
      // can reject (WorkerClient keeps a `reject` per pending call, die() flushes them).
      captured.remoteEffect[0](effect);
      await settle();

      // RED pre-fix (twinStore.ts:326, bare `void this.executeCommand(...)`): the same
      // "Number of calls: 0", i.e. the rejection had nowhere to go.
      expect(errorSpy).toHaveBeenCalledWith(
        "[twinStore] Remote command 'DEPLOY_SOLAR_ARRAY' failed to execute",
        rpcFailure,
      );
    } finally {
      store.stopHosting();
    }
  });
});
