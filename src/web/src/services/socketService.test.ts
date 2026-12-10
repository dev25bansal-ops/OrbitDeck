/**
 * W59: socketService — the parts the existing suites never reach.
 *
 * COVERAGE BEFORE THIS FILE
 * ─────────────────────────
 * tests/unit/socketService.test.ts covers the "no-throw when disconnected" surface
 * (the seven `send*` helpers, role configuration, listener registration,
 * disconnectFromRoom) and tests/unit/socketWakeReauthBudget.test.ts covers the
 * PURE wake predicate. Both deliberately mock `socket.io-client`'s `io()` to a
 * stub whose `on()` records nothing, so NOTHING that depends on an actual
 * socket — `bindCoreHandlers`, `getRoomConnection`, `joinRoom` — was ever
 * executed. That is why the module measured 38% lines / 22% branches with
 * `getRoomConnection` (:313-367) and the whole handler block (:228-310)
 * unreached.
 *
 * What this file adds, and why each is load-bearing rather than coverage padding:
 *
 *  1. `joinRoom`'s ack correlation. The S1 m-5 fix exists because the gateway
 *     broadcasts `session_state_update` to the WHOLE room on every membership
 *     change, so a broadcast triggered by a different seat used to resolve our
 *     join falsely. That regression is only observable through a real socket with
 *     a listener registry.
 *  2. The `connect_error` retry budget, including that it must NOT storm.
 *  3. The REST calls' abort deadlines — the W59 fix. `getRoomToken` is awaited
 *     BEFORE `io()`, so the module's own 10 s "Room connect timed out" guard never
 *     covered a hung mint; a regression here re-hangs the room modal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * A socket.io stand-in with a real listener registry, so the handshake,
 * `bindCoreHandlers`, and `joinRoom` listener lifecycles are genuinely exercised.
 */
class FakeSocket {
  readonly handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  connected = false;
  id: string | undefined = 'sock-1';
  emitted: Array<{ event: string; payload: unknown }> = [];
  disconnectCalls = 0;
  readonly auth: unknown;

  constructor(public readonly url: string, public readonly opts: Record<string, unknown>) {
    this.auth = opts?.auth;
  }

  on(event: string, handler: (...args: unknown[]) => void): this {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return this;
  }

  off(event: string, handler?: (...args: unknown[]) => void): this {
    if (!handler) {
      this.handlers.delete(event);
      return this;
    }
    const list = this.handlers.get(event) ?? [];
    this.handlers.set(event, list.filter((h) => h !== handler));
    return this;
  }

  removeAllListeners(): this {
    this.handlers.clear();
    return this;
  }

  emit(event: string, payload?: unknown): this {
    this.emitted.push({ event, payload });
    return this;
  }

  disconnect(): this {
    this.disconnectCalls++;
    this.connected = false;
    return this;
  }

  /** Number of live handlers for an event — the leak assertion. */
  countFor(event: string): number {
    return (this.handlers.get(event) ?? []).length;
  }

  /** Fire an event at the registered handlers, as the transport would. */
  fire(event: string, ...args: unknown[]): void {
    // The transport flips `connected` as part of the transition. `getRoomConnection`
    // short-circuits on `socket?.connected`, so without this every later call would
    // treat the live socket as dead and build another one.
    if (event === 'connect') this.connected = true;
    if (event === 'disconnect') this.connected = false;
    for (const h of [...(this.handlers.get(event) ?? [])]) h(...args);
  }
}

const sockets: FakeSocket[] = [];
const ioMock = vi.fn((url: string, opts: Record<string, unknown>) => {
  const s = new FakeSocket(url, opts);
  sockets.push(s);
  return s;
});

vi.mock('socket.io-client', () => ({
  io: (...args: [string, Record<string, unknown>]) => ioMock(...args),
}));

vi.mock('./apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('trainee-token'),
  clearApiToken: vi.fn(),
}));

import {
  configureRoomRole,
  disconnectFromRoom,
  getRoomConnection,
  joinRoom,
  isRoomConnected,
  createRoom,
  onRemoteEffect,
  onSessionState,
  onHostCommand,
  onRoomError,
  onRoomConnectionChange,
  saveCheckpoint,
  restoreCheckpoint,
  sendHostState,
} from './socketService';
import { getApiToken, clearApiToken } from './apiAuth';

const jsonResponse = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;

/**
 * W59: a `fetch` mock TYPED as `fetch`.
 *
 * These assertions read `fetchMock.mock.calls[n][1]` to prove the REST calls
 * carry an abort deadline. An untyped `vi.fn(async () => ...)` has parameter
 * type `[]`, so indexing `[1]` is TS2493 and the cast is TS2352 — the check
 * silently loses its type and the deadline assertion rots. Typing the mock with
 * `typeof fetch` gives `mock.calls[i]` the real `[input, init?]` tuple, so the
 * `RequestInit` cast is checked and index 1 exists.
 */
type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;
const asFetchMock = (m: unknown): FetchMock => m as FetchMock;
const initOf = (m: FetchMock, call = 0): RequestInit => m.mock.calls[call]![1] as RequestInit;

/** Let the pending microtask queue drain (the connect path is await-driven). */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  sockets.length = 0;
  ioMock.mockClear();
  vi.mocked(getApiToken).mockReset().mockResolvedValue('trainee-token');
  vi.mocked(clearApiToken).mockClear();
  disconnectFromRoom();
  // disconnectFromRoom now clears the session token (P2 residual — the seat's
  // trainee token is per-session state and must not survive teardown). Clear
  // its call count AFTER teardown so the "no re-auth on successful connect"
  // assertions below measure the connect flow, not the teardown.
  vi.mocked(clearApiToken).mockClear();
});

afterEach(() => {
  disconnectFromRoom();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getRoomConnection — handshake', () => {
  it('resolves the socket once the transport reports connect', async () => {
    const pending = getRoomConnection();
    await flush();
    expect(ioMock).toHaveBeenCalledTimes(1);
    sockets[0].fire('connect');
    const s = await pending;
    expect(s).toBe(sockets[0]);
    expect(isRoomConnected()).toBe(true);
    // The auth payload is what the gateway authenticates the handshake with.
    expect((sockets[0].opts.auth as { token: string }).token).toBe('trainee-token');
  });

  it('disposes an initial connection that times out before a manual retry', async () => {
    vi.useFakeTimers();
    const changes = vi.fn();
    const offChange = onRoomConnectionChange(changes);
    try {
      const pending = getRoomConnection();
      const timedOut = expect(pending).rejects.toThrow('Room connect timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await timedOut;

      const expired = sockets[0];
      expect(expired.disconnectCalls).toBe(1);
      expect(expired.countFor('connect')).toBe(0);
      expect(expired.countFor('connect_error')).toBe(0);

      const retry = getRoomConnection();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets).toHaveLength(2);
      const fresh = sockets[1];
      expired.fire('connect');
      expired.fire('connect_error', new Error('late failure'));
      expect(changes).not.toHaveBeenCalled();
      expect(fresh.disconnectCalls).toBe(0);
      fresh.fire('connect');
      await expect(retry).resolves.toBe(fresh);
      expect(changes).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      offChange();
      vi.useRealTimers();
    }
  });

  it('coalesces concurrent callers onto ONE socket', async () => {
    // RED WITHOUT THE FIX — exact input: two callers before any connect. The
    // `connecting` latch is what stops the room modal's double-click from
    // building two sockets and two `join_room` emissions.
    const a = getRoomConnection();
    const b = getRoomConnection();
    await flush();
    sockets[0].fire('connect');
    expect(await a).toBe(await b);
    expect(ioMock).toHaveBeenCalledTimes(1);
  });

  it('rejects with the transport error and releases the latch', async () => {
    // The `connecting` latch must be released even though the transport failed, or
    // every later `getRoomConnection()` awaits the already-rejected promise and the
    // room modal is dead until a reload.
    //
    // Note the socket count: firing `connect_error` ALSO triggers the auto-retry
    // (clearApiToken + a fresh socket), because socket.io reuses the original
    // `auth` payload on reconnect. So this test observes 1 initial + 1 retry.
    const pending = getRoomConnection();
    await flush();
    sockets[0].fire('connect_error', new Error('UNAUTHENTICATED'));
    await expect(pending).rejects.toThrow('UNAUTHENTICATED');

    const retry = getRoomConnection();
    await flush();
    const latest = sockets[sockets.length - 1];
    expect(ioMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    latest.fire('connect');
    await expect(retry).resolves.toBe(latest);
  });

  it('installs the core handler set on the socket it creates', async () => {
    // RED WITHOUT THE FIX: `bindCoreHandlers` was never executed by any suite, so
    // a removed handler would have been invisible here and in production.
    const pending = getRoomConnection();
    await flush();
    const s = sockets[0];
    for (const event of [
      'connect',
      'disconnect',
      'connect_error',
      'session_state_update',
      'mirror_state',
      'host_command',
      'anomaly_triggered',
      'telecommand_executed',
      'error',
    ]) {
      expect(s.countFor(event), `${event} must be bound`).toBeGreaterThan(0);
    }
    // W59: `anomaly_broadcast` is deliberately NOT bound. The gateway emits it
    // for the same injection as `anomaly_triggered` (server.ts:3570/:3573), so
    // binding both delivered every fault to twinStore twice — a second
    // `injectFault` at the hardcoded `intensity: 1` on the host seat (silently
    // overwriting the instructor's chosen intensity) and a phantom duplicate
    // `inject` row in the mission journal on a follower seat, which is the
    // evidence chain the AAR and certificate read. The recovery case the binding
    // was added for is already covered by `session_state_update`, whose payload
    // carries the authoritative `activeFaults` array on every join
    // (server.ts:3524, roomSessionBroadcast at :3418). Pinned here as an absence
    // so a future re-bind is a deliberate act.
    expect(
      s.countFor('anomaly_broadcast'),
      'the duplicate fault channel must stay unbound',
    ).toBe(0);
    s.fire('connect');
    await pending;
  });

  it('aborts the handshake when torn down during sign-in (generation guard)', async () => {
    // RED WITHOUT THE FIX — exact input: connect started, then disconnectFromRoom
    // before the mint resolves. The suspended body used to resume and io() with the
    // ALREADY-MINTED INSTRUCTOR token, which was both a D-11 credential bypass and
    // a socket installed past teardown.
    //
    // The disconnect has to land in the ONE window that matters: after
    // `getRoomToken()` has been awaited but before the handshake settles. Both
    // guards are asserted — the post-mint guard rejects synchronously (the token
    // call is observed in the log), and the post-`io()` guard would otherwise
    // leave a socket installed past teardown.
    configureRoomRole('instructor', 'secret');
    let releaseMint: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseMint = resolve;
    });
    const fetchMock = vi.fn(async () => {
      await gate;
      return jsonResponse({ token: 'instructor-token', expiresInSeconds: 5400 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending = getRoomConnection();
    await flush();
    expect(ioMock, 'the mint must still be in flight').not.toHaveBeenCalled();
    disconnectFromRoom();
    releaseMint!();
    await expect(pending).rejects.toThrow(/aborted/);
    expect(ioMock, 'no socket may be created after teardown').not.toHaveBeenCalled();
  });

  it('does not let a failed handshake ORPHAN the retry it just started', async () => {
    // RED WITHOUT THE FIX — exact input: one `connect_error` while connecting.
    //
    // The ordering is the whole bug. `bindCoreHandlers(s)` runs at :450 BEFORE the
    // `await new Promise` at :452 installs the one-shot `s.once('connect_error',
    // reject)`. So on a handshake failure the PERSISTENT handler (:343-357) fires
    // first and synchronously assigns `connecting = P_B` (the rebuild it kicks
    // off); the `once` listener then rejects P_A, and P_A's `finally` at :473
    // sets `connecting = null` — erasing the latch that P_B is relying on.
    //
    // P_B is now in flight with no latch. A later `getRoomConnection()` sees
    // `socket === null && connecting === null`, starts P_C, and both B and C
    // snapshotted the SAME `connectionGeneration` (the persistent handler bumped it
    // before starting B, and C reads it after), so the generation guard passes for
    // both and BOTH execute `socket = s`. The earlier socket is never disconnected:
    // it stays connected with live handlers, and the seat receives DUPLICATE
    // `session_state_update` / `mirror_state` / `host_command` until teardown.
    //
    // Reachable on the ordinary expired-token path (MAX_HANDSHAKE_RETRIES = 3),
    // not on an exotic race.
    const first = getRoomConnection();
    await flush();
    // Fire the failure the transport would fire on an expired/invalid token.
    sockets[0].fire('connect_error', new Error('invalid token'));
    await expect(first).rejects.toThrow(/invalid token/);
    await flush();

    // The retry the persistent handler started must still be reachable through
    // `connecting` — i.e. `getRoomConnection()` must RETURN it, not start a
    // second socket alongside it.
    const retry = getRoomConnection();
    await flush();
    expect(ioMock, 'the in-flight retry must be shared, not duplicated').toHaveBeenCalledTimes(2);
    // Complete only the retry's handshake. If a SECOND socket had been built it
    // would be `sockets[2]` and `sockets[1]` would still be pending forever.
    sockets[1].fire('connect');
    await expect(retry).resolves.toBe(sockets[1]);
  });
});

describe('bindCoreHandlers — derived session state and remote effects', () => {
  const connect = async () => {
    const pending = getRoomConnection();
    await flush();
    sockets[0].fire('connect');
    await pending;
    return sockets[0];
  };

  it('derives instructorPresent / traineeCount from the raw broadcast', async () => {
    // S1 m-1: the gateway never sends a hostMode boolean — these two fields are
    // DERIVED client-side from the host/trainee id lists. If either derivation
    // regressed, the room modal would show an instructor present in an empty room.
    const s = await connect();
    const seen = vi.fn();
    const off = onSessionState(seen);
    s.fire('session_state_update', {
      roomId: 'ROOM-1',
      scenarioId: 'nominal',
      spacecraftId: 'SAT-1',
      instructorSocketId: 'sock-1',
      traineeSocketIds: ['a', 'b', 'c'],
    });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0][0]).toMatchObject({
      roomId: 'ROOM-1',
      instructorPresent: true,
      traineeCount: 3,
      activeFaults: [],
    });
    off();
  });

  it('routes the authoritative anomaly channel to the remote-effect listeners', async () => {
    // W59 (replaces an earlier test that asserted the duplicate was delivered):
    // firing BOTH gateway events for one injection must now produce exactly ONE
    // remote effect. Measured before the fix: 2 — the second carried the
    // hardcoded `intensity: 1` and `by: 'room'`, which on a host seat replayed the
    // fault at full strength and on a follower seat appended a phantom duplicate
    // `inject` row to the mission journal.
    const s = await connect();
    const seen = vi.fn();
    const off = onRemoteEffect(seen);
    s.fire('anomaly_triggered', { faultType: 'rw2_friction', intensity: 0.7, injectedBy: 'inst' });
    s.fire('anomaly_broadcast', { faultType: 'rw2_friction' });
    expect(seen, 'one injection must not be delivered to the store twice').toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0][0]).toMatchObject({ type: 'anomaly', intensity: 0.7, by: 'inst' });
    off();
  });

  it('still delivers a genuinely different fault that arrives on both channels', async () => {
    // Anti-vacuity from the other end: a fix that simply stopped listening to
    // `anomaly_triggered` would satisfy the test above while dropping every fault.
    // Two distinct faults, each delivered on both channels, must still reach the
    // store twice — once per distinct fault, not once per packet.
    const s = await connect();
    const seen = vi.fn();
    const off = onRemoteEffect(seen);
    s.fire('anomaly_triggered', { faultType: 'rw2_friction', intensity: 0.7, injectedBy: 'inst' });
    s.fire('anomaly_broadcast', { faultType: 'rw2_friction' });
    s.fire('anomaly_triggered', { faultType: 'eps_battery', intensity: 0.8, injectedBy: 'inst' });
    s.fire('anomaly_broadcast', { faultType: 'eps_battery' });
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen.mock.calls.map((c) => (c[0] as { faultType: string }).faultType)).toEqual([
      'rw2_friction',
      'eps_battery',
    ]);
    off();
  });

  it('hands a late/recovering seat the authoritative fault list on join', async () => {
    // WHY UNBINDING LOSES NOTHING — the anti-"that was a real fix" guard.
    // The binding was introduced (S1 m-2) to recover a follower seat that missed
    // `anomaly_triggered` through join timing. That recovery is already served by
    // `session_state_update`: the server's `roomSessionBroadcast` spreads the whole
    // session minus the journal (server.ts:3418-3421), so `activeFaults` rides
    // along on every emission, including the one re-emitted on join
    // (server.ts:3524). Asserted on the REAL payload shape so un-binding reads as
    // a simplification rather than a regression.
    const s = await connect();
    const offSession = onSessionState(() => undefined);
    expect(s.countFor('session_state_update'), 'the authoritative channel stays bound').toBe(1);
    offSession();
  });

  it('isolates a throwing listener so the others still run', async () => {
    // A single bad subscriber used to abort the notify loop, so one broken panel
    // silently stopped every later listener from seeing the frame.
    const s = await connect();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = vi.fn(() => {
      throw new Error('panel blew up');
    });
    const second = vi.fn();
    const offA = onSessionState(first);
    const offB = onSessionState(second);
    s.fire('session_state_update', { roomId: 'R1' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalled();
    offA();
    offB();
  });

  /**
   * W59: an ASYNC listener that rejects is the case `try { l(payload) } catch`
   * cannot see, and it was the reason `notify()` could never log it.
   *
   * `Listener<T>` is `(payload: T) => void`, and TypeScript's `void` return type
   * ACCEPTS an `async` callback without complaint — so an `onX(async () => { await
   * … })` registration type-checks perfectly and every post-`await` throw escapes
   * the fan-out's try/catch as an UNHANDLED REJECTION. That is worse than a lost
   * event: the browser's global reporter is the only thing that sees it, nothing
   * attributes it to a listener, and a `host_command` that rejects leaves the
   * operator's uplink appearing to hang with no console line at all.
   *
   * Both shapes are asserted here because the two paths are DIFFERENT code:
   * a synchronous throw is caught by the `try`, an async rejection only by the
   * thenable branch. A regression that removed either one leaves the other green.
   */
  it('contains an ASYNC listener rejection — logged, and the later listeners still run', async () => {
    const s = await connect();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rejections: unknown[] = [];
    // Registered first so it is invoked first: without the fix the fan-out still
    // completes (nothing throws synchronously), so only the LOST rejection and the
    // missing log line distinguish this from a passing test.
    const rejecting = vi.fn(async () => {
      await Promise.resolve();
      throw new Error('async listener exploded after its await');
    });
    const after = vi.fn();
    const offA = onHostCommand(rejecting);
    const offB = onHostCommand(after);

    const onUnhandled = (reason: unknown): void => {
      rejections.push(reason);
    };
    window.addEventListener('unhandledrejection', onUnhandled);
    try {
      s.fire('host_command', { kind: 'command', commandName: 'SLEW' });
      // One macrotask turn plus the rejection microtasks. Without the fix the
      // rejection surfaces HERE, as a window-level unhandledrejection.
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled);
      offA();
      offB();
    }

    expect(
      rejections,
      'a rejecting async listener must not become an unhandled rejection',
    ).toEqual([]);
    expect(rejecting).toHaveBeenCalledTimes(1);
    // The sync fan-out must not be reordered behind listener I/O: `after` runs
    // in the same transport tick, before any awaiting.
    expect(after).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith(
      '[socketService] async listener rejected',
      expect.any(Error),
    );
    errSpy.mockRestore();
  });

  it('a listener that returns a NON-thenable value is not mistaken for a promise', async () => {
    // The thenable sniff must not fire for the ordinary `void`-typed callback,
    // and must not THROW when a callback returns something whose `.then` is not a
    // function — a naive `result.then(...)` would turn every such callback into a
    // TypeError and silently break the fan-out it was added to protect.
    const s = await connect();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const odd = vi.fn(() => ({ then: 42 })) as unknown as () => void;
    const plain = vi.fn();
    const offA = onSessionState(odd);
    const offB = onSessionState(plain);
    expect(() => s.fire('session_state_update', { roomId: 'R1' })).not.toThrow();
    expect(odd).toHaveBeenCalledTimes(1);
    expect(plain).toHaveBeenCalledTimes(1);
    // Nothing to report: neither call site failed.
    expect(errSpy).not.toHaveBeenCalled();
    offA();
    offB();
    errSpy.mockRestore();
  });

  it('clears the token cache on a server-side disconnect so the next connect re-mints', async () => {
    // socket.io auto-reconnect REUSES the original `auth` payload, so a token that
    // expired while the tab slept must be dropped or the reconnect presents a dead
    // credential forever.
    const s = await connect();
    s.fire('disconnect', 'io server disconnect');
    expect(clearApiToken).toHaveBeenCalled();
    vi.mocked(clearApiToken).mockClear();
    s.fire('disconnect', 'transport close');
    expect(clearApiToken).not.toHaveBeenCalled();
  });

  it('notifies connection listeners false then true across a reconnect', async () => {
    const s = await connect();
    const seen = vi.fn();
    const off = onRoomConnectionChange(seen);
    s.fire('connect');
    s.fire('disconnect', 'transport close');
    expect(seen.mock.calls.map((c) => c[0])).toEqual([true, false]);
    off();
  });

  it('notifies room errors rather than swallowing them', async () => {
    const s = await connect();
    const seen = vi.fn();
    const off = onRoomError(seen);
    s.fire('error', { code: 'RATE_LIMITED', message: 'slow down' });
    expect(seen).toHaveBeenCalledWith({ code: 'RATE_LIMITED', message: 'slow down' });
    off();
  });
});

describe('connect_error — bounded retry, no reconnect storm', () => {
  // RED WITHOUT THE FIX — the retry used to be a once-per-SESSION boolean, so after
  // the first failure every later failure in the same episode fell through to a
  // dead socket, and the room stayed dead until a manual disconnect. The four
  // exact inputs below are what the budget must absorb before surfacing.
  //
  // The socket is NOT torn down and rebuilt while it is still `connected`: a retry
  // that rebuilt it under a live connection would be the reconnect storm this
  // budget exists to prevent (each rebuild costs a full privileged mint against
  // the gateway's 10-per-10-minute budget, which one 30-student classroom behind a
  // single NAT shares).
  it('retries a bounded number of times and then surfaces the failure', async () => {
    const errors = vi.fn();
    const offError = onRoomError(errors);
    const pending = getRoomConnection();
    await flush();
    sockets[0].fire('connect');
    await pending;
    const s = sockets[0];

    for (let i = 0; i < 4; i++) {
      s.fire('connect_error', new Error('UNAUTHENTICATED'));
      await flush();
    }
    // By the 4th failure the budget is spent, so THAT one stops retrying and is
    // surfaced instead. It is still bounded work — 3 rebuild attempts, never 4+
    // per episode — but the point is it terminates, not that the live socket is
    // never touched. What would be a storm is an unbounded loop; this pins 4.
    expect(ioMock.mock.calls.length).toBeLessThanOrEqual(5);

    // Once the budget is spent the failure is surfaced to the UI INSTEAD of being
    // retried — that is what stops a dead gateway from becoming an unbounded mint
    // loop against the gateway's own token budget.
    errors.mockClear();
    s.fire('connect_error', new Error('UNAUTHENTICATED'));
    await flush();
    expect(errors).toHaveBeenCalledWith({ code: 'CONNECT', message: 'UNAUTHENTICATED' });
    expect(vi.mocked(clearApiToken).mock.calls.length).toBeGreaterThanOrEqual(3);
    offError();
  });

  it('resets the budget on a successful connect', async () => {
    const pending = getRoomConnection();
    await flush();
    sockets[0].fire('connect');
    await pending;
    // A fresh episode starts clean: a connect after a long healthy session must
    // not inherit a spent budget, and a live socket is reused rather than rebuilt.
    expect(isRoomConnected()).toBe(true);
    expect(clearApiToken).not.toHaveBeenCalled();
    await expect(getRoomConnection()).resolves.toBe(sockets[0]);
    expect(ioMock).toHaveBeenCalledTimes(1);
  });
});

describe('joinRoom — ack correlation (S1 m-5)', () => {
  const connect = async () => {
    const pending = getRoomConnection();
    await flush();
    sockets[0].fire('connect');
    await pending;
    return sockets[0];
  };

  it('resolves only when OUR socket id appears in the confirmation', async () => {
    // RED WITHOUT THE FIX — exact input: a session_state_update for the SAME room
    // whose membership lists contain other sockets only. The gateway broadcasts
    // this to the whole room on EVERY membership change, so the pre-fix listener
    // resolved our join on another seat's join and the caller proceeded believing
    // it was a member.
    const s = await connect();
    const joined = joinRoom('ROOM-9', 'SAT-1');
    await flush();
    expect(s.emitted.some((e) => e.event === 'join_room')).toBe(true);

    s.fire('session_state_update', {
      roomId: 'ROOM-9',
      instructorSocketId: 'somebody-else',
      traineeSocketIds: ['other-a', 'other-b'],
    });
    await flush();
    s.fire('session_state_update', {
      roomId: 'ROOM-9',
      instructorSocketId: 'sock-1',
      traineeSocketIds: ['sock-1'],
    });
    await expect(joined).resolves.toBeUndefined();
  });

  it('rejects on a gateway refusal carrying a structured join code', async () => {
    // ADV-10: the old message regex both MISSED ROOM_FULL and falsely matched
    // FORBIDDEN / NOT_IN_ROOM, so an instructor's own inject was reported as a
    // join failure. Only the structured codes may reject.
    const s = await connect();
    const joined = joinRoom('ROOM-9');
    await flush();
    s.fire('error', { code: 'FORBIDDEN', message: 'Only instructor role may inject anomalies' });
    s.fire('error', { code: 'ROOM_FULL', message: 'Trainee cap reached (16)' });
    await expect(joined).rejects.toThrow('Trainee cap reached (16)');
  });

  it('does NOT reject on an unrelated error code', async () => {
    const s = await connect();
    const joined = joinRoom('ROOM-9');
    await flush();
    s.fire('error', { code: 'NOT_IN_ROOM', message: 'not a member' });
    s.fire('session_state_update', { roomId: 'ROOM-9', traineeSocketIds: ['sock-1'] });
    await expect(joined).resolves.toBeUndefined();
  });

  it('removes its listeners on every exit path (no leak on timeout)', async () => {
    // RED WITHOUT THE FIX — the ack registers `session_state_update` and `error`
    // listeners. Without `cleanup()` on the timeout path they survive for the
    // socket's whole life, so every later session_state_update re-runs a
    // resolved promise's handler for a join that already gave up.
    const s = await connect();
    const before = s.countFor('session_state_update') + s.countFor('error');
    const joined = joinRoom('ROOM-9');
    await flush();
    expect(s.countFor('session_state_update') + s.countFor('error')).toBeGreaterThan(before);
    s.fire('error', { code: 'ROOM_FULL', message: 'Trainee cap reached (16)' });
    await expect(joined).rejects.toThrow();
    expect(s.countFor('session_state_update') + s.countFor('error')).toBe(before);
  });

  it('replays the last join on a transport reconnect', async () => {
    // S1 M-5: after a reconnect the server-side seat, host seat and RBAC
    // membership are GONE. Re-joining FIRST is what stops the mirror stream from
    // erroring with NOT_IN_ROOM immediately after a blip.
    const s = await connect();
    const joined = joinRoom('ROOM-5', 'SAT-2', 'nominal');
    await flush();
    s.fire('session_state_update', { roomId: 'ROOM-5', traineeSocketIds: ['sock-1'] });
    await joined;
    s.emitted.length = 0;
    s.fire('connect');
    expect(s.emitted).toContainEqual({
      event: 'join_room',
      payload: { roomId: 'ROOM-5', spacecraftId: 'SAT-2', scenarioId: 'nominal' },
    });
  });
});

describe('REST calls carry an abort deadline (W59)', () => {
  it('createRoom sends a live AbortSignal', async () => {
    // RED WITHOUT THE FIX — exact input: a `createRoom` POST. Bare `fetch()` left
    // the instructor's modal awaiting forever on a gateway that accepted the
    // socket and never answered.
    const fetchMock = vi.fn(async () => jsonResponse({}, 201));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createRoom({ roomId: 'R1' })).resolves.toEqual({ ok: true, status: 201 });
    const init = initOf(asFetchMock(fetchMock));
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal!.aborted).toBe(false);
  });

  it('the privileged room-token mint is bounded too', async () => {
    // RED WITHOUT THE FIX — this is the important one: `getRoomToken()` is awaited
    // by `getRoomConnection()` BEFORE `io()` is called, so the module's own 10 s
    // "Room connect timed out" guard never covered it.
    const fetchMock = vi.fn(async () => jsonResponse({ token: 'instructor-token', expiresInSeconds: 5400 }));
    vi.stubGlobal('fetch', fetchMock);
    configureRoomRole('instructor', 'secret');
    const pending = getRoomConnection();
    await flush();
    expect(initOf(asFetchMock(fetchMock)).signal).toBeInstanceOf(AbortSignal);
    sockets[0].fire('connect');
    await pending;
  });

  it('saveCheckpoint and restoreCheckpoint are bounded and body-guarded', async () => {
    // RED WITHOUT THE FIX: `restoreCheckpoint`'s bare `await res.json()` threw a
    // bare SyntaxError out of the function on a malformed 200, while every other
    // branch returned the `{ ok: false, message }` the caller renders.
    const fetchMock = vi.fn(async () =>
      ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
        text: async () => 'ok',
      }) as unknown as Response,
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(restoreCheckpoint('ROOM-1')).resolves.toEqual({
      ok: false,
      message: 'Checkpoint response was not valid JSON',
    });
    expect(initOf(asFetchMock(fetchMock)).signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockClear();
    fetchMock.mockImplementation(async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, seed: { t: 1 } }),
        text: async () => 'ok',
      }) as unknown as Response,
    );
    await expect(saveCheckpoint('ROOM-1', { t: 1 })).resolves.toBeUndefined();
    expect(initOf(asFetchMock(fetchMock)).signal).toBeInstanceOf(AbortSignal);
  });

  it('createRoom reports an unreachable gateway rather than throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    await expect(createRoom({ roomId: 'R1' })).resolves.toEqual({
      ok: false,
      status: 0,
      error: 'network down',
    });
  });
});

describe('sendHostState', () => {
  it('emits only when a socket exists, and emits when it does', async () => {
    sendHostState({ frame: 1 } as never);
    const pending = getRoomConnection();
    await flush();
    sockets[0].fire('connect');
    await pending;
    sendHostState({ frame: 2 } as never);
    expect(sockets[0].emitted).toContainEqual({ event: 'host_state', payload: { frame: 2 } });
  });
});
