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
import { describe, it, expect, vi, afterAll, beforeAll } from 'vitest';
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

/**
 * twinStore is a module singleton, so the boot `void` runs exactly once per file —
 * the dynamic import is memoised and the boot assertions live in one test.
 */
let storePromise: Promise<typeof import('../state/twinStore').twinStore> | null = null;

/**
 * K1-12, W59-follow-up (ORDER INDEPENDENCE). `getStore()` used to do the whole
 * boot in its body:
 *
 *     if (!storePromise) storePromise = import(...);
 *     return storePromise;
 *
 * so the very FIRST `getStore()` in whichever test ran first owned the console
 * spy. That is only correct if the boot rejection is still PENDING when that
 * test installs its spy — and it is not: the module is imported by
 * `twinStore.staleRefs.test.ts`'s module scope too, and more to the point the
 * fire-and-forget chain races the spy's installation. Under
 * `--sequence.shuffle` (seeds 11/23/99 all fail) a test that only calls
 * `getStore()` and then reads `captured.hostCommand[0]` gets `undefined`,
 * because the store had already been imported and bound by an earlier test in
 * the SAME file:
 *
 *     × logs the boot rejection on the house channel ... expected 0 to be >= 1
 *     × the host-command handler is synchronous ... expected undefined to be type of 'function'
 *
 * Two independent defects, one fix:
 *
 *  - BOOT must be AWAITED before any spy is installed, so the console.error the
 *    assertion is about has provably not happened yet. `beforeAll` runs once,
 *    before every test in the file, in file order regardless of shuffle.
 *  - The store's room listeners bind in its CONSTRUCTOR, so `captured.*` is
 *    populated by that same await — which is why the structural assertions need
 *    no per-test setup of their own.
 */
let bootOnce: Promise<typeof import('../state/twinStore').twinStore> | null = null;

/**
 * The spy the boot assertion reads. Installed in `beforeAll` BEFORE the store is
 * imported, so the boot `console.error` is captured regardless of which test
 * would otherwise have run first.
 */
let bootLogSpy: ReturnType<typeof vi.spyOn> | null = null;
/**
 * The spy call count captured at the MOMENT boot drained — before any sibling
 * test can log into the same spy. Two sibling cases
 * (`handles a rejected HOST-COMMAND RPC`, `handles a rejected remote-command
 * RPC`) intentionally drive their own console.error, so reading the count
 * lazily inside the assertion counts THEIR calls too whenever they happen to
 * run first. Snapshotting the count in `beforeAll` is what makes the "exactly
 * once" claim order-independent.
 */
let bootLogCallCount = 0;

beforeAll(async () => {
  // Order matters: spy FIRST, import SECOND. The store's constructor fires the
  // fire-and-forget boot `void` during the import, so a spy installed after the
  // import would miss the very log line under test.
  bootLogSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = await import('../state/twinStore').then((m) => m.twinStore);
  // Drain the boot chain (reject → `.then` skipped → `.catch` → console.error).
  await new Promise((resolve) => setTimeout(resolve, 0));
  bootLogCallCount = bootLogSpy.mock.calls.length;
  bootOnce = Promise.resolve(store);
});

async function getStore() {
  // Every test goes through the SAME boot, completed in `beforeAll`. No test can
  // be the one that happened to trigger the import, so the file no longer
  // depends on which test runs first.
  if (bootOnce) return bootOnce;
  // Defensive only: if a test ever escapes `beforeAll` (e.g. the suite is run
  // with it filtered out), fall back to the memoised import rather than
  // constructing a second store.
  if (!storePromise) storePromise = import('../state/twinStore').then((m) => m.twinStore);
  return storePromise;
}

/** Let the boot `void` chain (reject → `.then` skipped → `.catch` → console.error)
 *  fully run before asserting.
 *
 *  W59: this was a SINGLE `setTimeout(resolve, 0)` — one macrotask turn — with a
 *  comment claiming the test had "no wall-clock dependency to flake under a
 *  loaded gate". That claim was wrong and the flake was real: under parallel load
 *  (the web suite running alongside the server suite) the run stretched from ~1.5 s
 *  to ~85 s and this test timed out at vitest's 5 s default, reproducibly.
 *
 *  One turn is only enough when nothing else competes for the event loop. The boot
 *  chain is a dynamic `import()` of the store module plus several promise hops, and
 *  under contention a single macrotask boundary can land before the chain has run.
 *
 *  `vi.waitFor` is the right shape: it waits until the CONDITION the caller
 *  asserts on has actually happened, so the test waits exactly as long as the chain
 *  needs and fails with a useful message if it never arrives. A fixed turn-count
 *  would only relocate the flake. The 2 s deadline is generous because under load
 *  the chain is slow but still finite.
 */
const BOOT_SETTLE_TIMEOUT_MS = 2_000;

/**
 * @param spy   the console.error spy the caller installed; omit for tests that
 *              assert nothing about logging
 * @param calls minimum error calls to wait for (defaults to 1)
 */
async function settle(
  spy?: { mock: { calls: unknown[][] } },
  calls = 1,
): Promise<void> {
  if (!spy) {
    // No logging assertion to wait on: a single turn resolves the store module's
    // promise chain, and this path has no `void` fire-and-forget chain to outrun.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return;
  }
  await vi.waitFor(
    () => {
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(calls);
    },
    { timeout: BOOT_SETTLE_TIMEOUT_MS, interval: 10 },
  );
}

// NO `afterEach(vi.restoreAllMocks)` here — deliberately. The boot spy is
// installed in `beforeAll` (see the order-independence note above) and must
// survive every per-test spy, or the boot log line is detached from the spy the
// assertion reads and the test passes or fails purely on test order. The boot
// spy is restored once, in `afterAll`.

afterAll(() => {
  bootLogSpy?.mockRestore();
});

describe('K1-12: boot pack refresh is fire-and-forget, not failure-and-silence', () => {
  it('logs the boot rejection on the house channel instead of leaving it to the console', async () => {
    const store = await getStore();
    // The spy was installed in `beforeAll`, BEFORE the import that fired the
    // boot `void`. Reading it here is therefore order-independent: it does not
    // matter whether this test runs first or fifth.
    const errorSpy = bootLogSpy;
    expect(errorSpy, 'the beforeAll boot spy must exist').not.toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(BOOT_LOG, bootRejection);
    // "Exactly once", read from the snapshot taken in `beforeAll`. Reading it
    // here instead would count whichever sibling rejection tests ran first, and
    // the assertion would fail or pass purely on test order.
    // ANTI-VACUITY: the snapshot must be non-zero, or "called with" above could
    // be the only evidence and the exactly-once claim would be untested.
    expect(bootLogCallCount, 'the boot rejection was logged').toBeGreaterThan(0);
    expect(bootLogCallCount, 'boot logged exactly one error, not a retry loop').toBe(1);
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
      await settle(errorSpy);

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

  /**
   * W59 — the THIRD `void`-site of the K1-12 class, and the one a live
   * multi-seat session actually takes.
   *
   * `onHostCommand`'s callback was `async (cmd) => { … await
   * this.executeCommand(cmd.commandName, cmd.parameters) }`. `socketService`
   * fans room events out through `notify()`, whose `try/catch` catches only
   * SYNCHRONOUS throws — an async callback converts every rejection AFTER the
   * first `await` into an unhandled rejection, and the `console.error` that the
   * two sibling sites rely on never runs.
   *
   * WHY IT MATTERS IN THE CONSOLE: a host seat applying a peer telecommand
   * during a worker failover (WorkerClient keeps a `reject` per pending call and
   * flushes them all from `die()` on worker death, RPC timeout or dispose)
   * produced a bare unhandled rejection with NO log line. The commander sees
   * their command silently not apply, and the instructor's console has nothing
   * to diagnose it from.
   *
   * RED pre-fix: `errorSpy` reports "Number of calls: 0" — same signature as
   * the boot-site and remote-effect-site failures this ticket already pinned.
   */
  it('handles a rejected HOST-COMMAND RPC — the async-listener site that notify() cannot catch', async () => {
    const store = await getStore();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rpcFailure = new Error('Twin transport RPC timeout (executeCommand after 8000ms)');
    vi.spyOn(store, 'executeCommand').mockRejectedValue(rpcFailure);
    try {
      store.startHosting();
      captured.hostCommand[0]({
        role: 'instructor',
        kind: 'command',
        commandName: 'DEPLOY_SOLAR_ARRAY',
        parameters: {},
      });
      await settle(errorSpy);

      expect(errorSpy).toHaveBeenCalledWith(
        "[twinStore] Host command 'DEPLOY_SOLAR_ARRAY' failed to execute",
        rpcFailure,
      );
    } finally {
      store.stopHosting();
    }
  });

  /**
   * W59 — the same handler must still be SYNCHRONOUS, because `notify()`'s
   * `try/catch` is the only thing standing between a throwing RBAC branch and
   * the whole room listener set. Made `async`, that protection is gone; this
   * pins the shape that keeps it.
   *
   * RED against an `async (cmd) =>` rewrite: the assertion below cannot fail
   * loudly (an async listener returns a promise, not a throw), so the property
   * is pinned structurally instead — `handler.constructor.name` is
   * 'AsyncFunction' for an async callback and 'Function' for a sync one, and it
   * is read from the handler this store actually bound.
   */
  it('the host-command handler is synchronous so socketService.notify() can still isolate a throw', () => {
    // The store's `bindRoomListeners` is module-private, so the handler is
    // reached the same way the room reaches it: through the socket binding the
    // mocked `onHostCommand` captured at boot.
    const handler = captured.hostCommand[0];
    expect(handler).toBeTypeOf('function');
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect((handler as { constructor: { name: string } }).constructor.name).toBe('Function');
  });
});
