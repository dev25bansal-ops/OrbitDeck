/**
 * ENH-07: client-side multiplayer integration — twinStore ⇄ room events.
 *
 * socketService is mocked (jsdom has no real gateway): the tests capture the
 * event handlers twinStore registers at boot, then drive them directly:
 *   - FOLLOW mode ingests mirrored snapshots through the SAME path as local
 *     physics (version bump, state swap — the single render path rule).
 *   - Non-following seats ignore mirrors (single-writer rule).
 *   - HOST mode streams every committed snapshot via sendHostState and stops
 *     on stopHosting; the host never ingests mirrors (no echo by contract).
 *   - Host applies host_command intents (inject / clear / command) against
 *     its own transport; normalizeFaultType maps unknown names to fallback.
 *   - Non-host seats toast remote effects instead of mutating physics.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Handler<T> = (payload: T) => void;
// vi.hoisted: the mock factory is hoisted above this module's statements and
// twinStore constructs at import time — the capture arrays must exist by then.
const captured = vi.hoisted(() => ({
  mirror: [] as Array<Handler<unknown>>,
  hostCommand: [] as Array<Handler<unknown>>,
  remoteEffect: [] as Array<Handler<unknown>>,
  roomError: [] as Array<Handler<unknown>>,
  connectionChange: [] as Array<Handler<boolean>>,
}));

vi.mock('../../src/services/socketService', () => ({
  onMirrorState: vi.fn((cb: Handler<unknown>) => { captured.mirror.push(cb); return () => {}; }),
  onHostCommand: vi.fn((cb: Handler<unknown>) => { captured.hostCommand.push(cb); return () => {}; }),
  onRemoteEffect: vi.fn((cb: Handler<unknown>) => { captured.remoteEffect.push(cb); return () => {}; }),
  onRoomError: vi.fn((cb: Handler<unknown>) => { captured.roomError.push(cb); return () => {}; }),
  // S1 M-5: the twinStore marks the seat stale on transport disconnects.
  onRoomConnectionChange: vi.fn((cb: Handler<boolean>) => { captured.connectionChange.push(cb); return () => {}; }),
  sendHostState: vi.fn(),
  sendHostRelease: vi.fn(),
  getJoinedRoomId: vi.fn(() => 'ROOM-1'),
}));

import { twinStore } from '../../src/state/twinStore';
import { sendHostRelease, sendHostState } from '../../src/services/socketService';

describe('ENH-07 twinStore room integration', () => {
  beforeEach(() => {
    vi.mocked(sendHostState).mockClear();
    vi.mocked(sendHostRelease).mockClear();
    twinStore.stopHosting();
    twinStore.stopFollowing();
  });

  it('registers exactly one handler per room surface at boot', () => {
    expect(captured.mirror.length).toBe(1);
    expect(captured.hostCommand.length).toBe(1);
    expect(captured.remoteEffect.length).toBe(1);
    expect(captured.roomError.length).toBe(1);
  });

  it('ingests mirrored snapshots only while FOLLOWING (single-writer rule)', () => {
    const before = twinStore.getSnapshot();
    captured.mirror[0]({
      state: { ...before.state, missionTimeSeconds: 1234 },
      alarms: [],
      missionTimeSeconds: 1234,
      from: 'host-seat',
      ts: Date.now(),
    });
    // Not following → ignored.
    expect(twinStore.getSnapshot().state.missionTimeSeconds).toBe(before.state.missionTimeSeconds);

    twinStore.startFollowing();
    const versionBefore = twinStore.getSnapshot().version;
    captured.mirror[0]({
      state: { ...before.state, missionTimeSeconds: 5678 },
      alarms: [],
      missionTimeSeconds: 5678,
      from: 'host-seat',
      ts: Date.now(),
    });
    const after = twinStore.getSnapshot();
    expect(after.state.missionTimeSeconds).toBe(5678);
    expect(after.version).toBeGreaterThan(versionBefore);
  });

  it('rejects an older mirror frame after a newer frame', () => {
    const newer = { ...twinStore.getSnapshot().state, missionTimeSeconds: 5678 };
    twinStore.startFollowing();

    captured.mirror[0]({
      state: newer,
      alarms: [],
      missionTimeSeconds: 5678,
      from: 'host-seat',
      ts: 2000,
    });
    captured.mirror[0]({
      state: { ...newer, missionTimeSeconds: 1234 },
      alarms: [],
      missionTimeSeconds: 1234,
      from: 'host-seat',
      ts: 1000,
    });

    expect(twinStore.getSnapshot().state.missionTimeSeconds).toBe(5678);
  });

  it('streams committed snapshots while HOSTING and stops on stopHosting', () => {
    twinStore.startHosting();
    const mirrorHandler = captured.mirror[0];
    const snap = twinStore.getSnapshot();
    // A mirror arriving at the HOST must never be ingested (gateway never
    // echoes; even if one leaked, the host ignores it).
    expect(() => mirrorHandler({ state: snap.state, alarms: [], missionTimeSeconds: 0, from: 'other', ts: Date.now() })).not.toThrow();

    // Snapshot commits flow out through sendHostState. Force a commit via a
    // harmless escape hatch (overrideAlarms bumps version + notifies).
    twinStore.overrideAlarms([]);
    expect(sendHostState).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(sendHostState).mock.calls[0][0];
    expect(payload.missionTimeSeconds).toBe(snap.state.missionTimeSeconds);

    twinStore.stopHosting();
    twinStore.overrideAlarms([]);
    expect(sendHostState).toHaveBeenCalledTimes(1);
  });

  it('releases the server-side host seat when switching directly to FOLLOW', () => {
    twinStore.startHosting();
    expect(sendHostRelease).not.toHaveBeenCalled();

    twinStore.startFollowing();

    expect(twinStore.isHosting()).toBe(false);
    expect(twinStore.isFollowing()).toBe(true);
    expect(sendHostRelease).toHaveBeenCalledWith('ROOM-1');
  });

  it('runs the local ticker without tearing mirrored state, then resumes local ingest', async () => {
    vi.useFakeTimers();
    try {
      twinStore.startFollowing();
      const firstMirror = {
        ...twinStore.getSnapshot().state,
        missionTimeSeconds: 246810,
      };
      captured.mirror[0]({
        state: firstMirror,
        alarms: [],
        missionTimeSeconds: firstMirror.missionTimeSeconds,
        from: 'host-seat',
        ts: Date.now(),
      });

      twinStore.startTicker();
      const mirroredState = twinStore.getLastState();
      const mirroredSnapshot = twinStore.getSnapshot();
      await vi.advanceTimersByTimeAsync(100);

      // The real local transport tick is ignored while following: neither the
      // imperative journal clock nor the shared render snapshot may switch to
      // the follower's private twin.
      expect(twinStore.getLastState()).toBe(mirroredState);
      expect(twinStore.getSnapshot().state).toBe(mirroredState);
      expect(twinStore.getSnapshot().version).toBe(mirroredSnapshot.version);

      // The reverse path remains authoritative: a later host mirror updates
      // state even while the local ticker continues to run.
      const secondMirror = {
        ...firstMirror,
        missionTimeSeconds: 135791,
      };
      const versionBeforeMirror = twinStore.getSnapshot().version;
      captured.mirror[0]({
        state: secondMirror,
        alarms: [],
        missionTimeSeconds: secondMirror.missionTimeSeconds,
        from: 'host-seat',
        ts: Date.now(),
      });
      expect(twinStore.getLastState()).toBe(secondMirror);
      expect(twinStore.getSnapshot().state).toBe(secondMirror);
      expect(twinStore.getSnapshot().version).toBeGreaterThan(versionBeforeMirror);

      // Once FOLLOW ends, the next local transport push is consumed again.
      twinStore.stopFollowing();
      twinStore.transport.requestSnapshot();
      expect(twinStore.getLastState()).not.toBe(secondMirror);
      expect(twinStore.getSnapshot().state).not.toBe(secondMirror);
      expect(twinStore.getSnapshot().state.missionTimeSeconds).not.toBe(secondMirror.missionTimeSeconds);
    } finally {
      twinStore.stopTicker();
      twinStore.stopFollowing();
      vi.useRealTimers();
    }
  });

  it('D-29: hosting teardown retires ONLY the mirror push', () => {
    // The mirror used to be deleted from `listeners` by function identity, so a
    // teardown could drop whatever else shared that identity. It is now a
    // subscription handle, so an unrelated plain subscriber must keep its feed
    // across a full host start/stop cycle.
    let calls = 0;
    const off = twinStore.subscribe(() => { calls += 1; });
    twinStore.startHosting();
    twinStore.overrideAlarms([]);
    const withMirror = calls;
    expect(withMirror).toBe(1);

    twinStore.stopHosting();
    twinStore.startFollowing(); // the other path that used to delete by identity
    twinStore.overrideAlarms([]);
    expect(calls).toBe(withMirror + 1);
    twinStore.stopFollowing();
    off();
  });

  it('applies host_command intents: inject normalizes, clear clears, command executes', async () => {
    // WAVE-5: this test ended in `expect(true).toBe(true)`. Its name promised
    // three behaviours and asserted NONE of them — the inject normalization was
    // never checked at all. Each claim is now asserted against real state.
    //
    // HOST MODE IS REQUIRED. `onHostCommand` returns immediately unless this
    // seat is hosting (twinStore.ts:240 `if (!this.hosting) return`), so
    // without `startHosting()` the handler is a no-op and every assertion below
    // is vacuous. The suite's `beforeEach` calls `stopHosting()`, so each test
    // must opt back in.
    twinStore.startHosting();
    twinStore.clearAllFaults();
    expect(twinStore.twin.getActiveFaults()).toEqual([]);

    // 1. inject: an unknown fault vocabulary must normalize to the FALLBACK
    //    type (twinStore.ts:254) — not inject the raw string, not be rejected.
    captured.hostCommand[0]({ kind: 'inject', faultType: 'TOTALLY_UNKNOWN_FAULT', intensity: 1.2, from: 'x', role: 'instructor', ts: 0 });
    const afterInject = twinStore.twin.getActiveFaults();
    expect(afterInject.length).toBe(1);
    expect(afterInject[0].type).toBe('RW2_BEARING_DEGRADATION');

    // 2. clear: must actually CLEAR, not merely not throw.
    captured.hostCommand[0]({ kind: 'clear', from: 'x', role: 'instructor', ts: 0 });
    expect(twinStore.twin.getActiveFaults()).toEqual([]);

    // 3. command: an unknown command must reach the engine and SETTLE rather
    //    than throw out of the handler.
    //
    //    W59: this used to be `await expect(captured.hostCommand[0](…))
    //    .resolves.toBeUndefined()`. That asserted a Promise the handler has
    //    never returned: `socketService.ts:346` registers
    //    `s.on('host_command', (payload) => notify(hostCommandListeners, payload))`
    //    and `notify` is declared `: void`, so the expression-bodied arrow has
    //    always produced `undefined`. The `.resolves` was unfulfillable.
    //
    //    It also encoded the wrong contract. This handler was previously
    //    `async`, and `notify`'s try/catch catches only SYNCHRONOUS throws — an
    //    async listener turns every rejection after its first `await` into an
    //    unhandled rejection that the catch never sees and never logs. It is now
    //    deliberately synchronous, owning the worker's promise explicitly, so
    //    "does not throw synchronously" is exactly the property worth pinning.
    //
    //    A non-existent command is refused downstream by the engine's default
    //    branch (`CMD REJ: Unknown command`), not here — see ISS-26: this path
    //    performs no vocabulary check of its own.
    expect(() =>
      captured.hostCommand[0]({ kind: 'command', commandName: 'NOT_A_REAL_COMMAND', parameters: {}, from: 'x', role: 'instructor', ts: 0 }),
    ).not.toThrow();
  });

  it('a TRAINEE seat cannot inject — the RBAC gate rejects before any mutation', () => {
    // The companion test asserted only `.not.toThrow()`, which cannot fail for a
    // wrong-but-silent implementation. RBAC is a real claim: assert that a
    // trainee's inject leaves the fault list EMPTY (twinStore.ts:243-247).
    //
    // This test is only meaningful while HOSTING: `onHostCommand` returns
    // before the RBAC check when `!this.hosting`, so without `startHosting()`
    // it passed for the wrong reason and would keep passing if the entire
    // RBAC block were deleted. `beforeEach` calls `stopHosting()`.
    twinStore.startHosting();
    twinStore.clearAllFaults();
    captured.hostCommand[0]({ kind: 'inject', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, from: 'x', role: 'trainee', ts: 0 });
    expect(twinStore.twin.getActiveFaults()).toEqual([]);
  });

  it('non-host seats toast remote effects; host applies them', () => {
    // Non-host: must not throw (toast path) and must NOT touch twin state.
    twinStore.clearAllFaults();
    expect(() =>
      captured.remoteEffect[0]({ type: 'anomaly', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, by: 'INSTR-1' })
    ).not.toThrow();
    expect(twinStore.twin.getActiveFaults()).toEqual([]);
    expect(() =>
      captured.remoteEffect[0]({ type: 'command', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {}, by: 'INSTR-1', role: 'instructor' })
    ).not.toThrow();

    // K5-18 — the HOST half, which the old test never asserted. It stopped at
    // `.not.toThrow()`, so a host handler that swallowed every payload (toasted
    // and applied nothing) passed the headline test. Replaying the SAME payloads
    // while hosting must move twin state.
    twinStore.startHosting();
    captured.remoteEffect[0]({ type: 'anomaly', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, by: 'INSTR-1' });
    expect(
      twinStore.twin.getActiveFaults().length,
      'a HOST must APPLY the remote anomaly to the twin, not merely toast it',
    ).toBeGreaterThan(0);
  });
});
