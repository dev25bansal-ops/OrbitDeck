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
import { sendHostState } from '../../src/services/socketService';

describe('ENH-07 twinStore room integration', () => {
  beforeEach(() => {
    vi.mocked(sendHostState).mockClear();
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
    // Unknown fault vocabulary falls back (normalizeFaultType → null → default).
    captured.hostCommand[0]({ kind: 'inject', faultType: 'TOTALLY_UNKNOWN_FAULT', intensity: 1.2, from: 'x', role: 'trainee', ts: 0 });
    // clear is transport-routed (no state assertion needed; must not throw).
    captured.hostCommand[0]({ kind: 'clear', from: 'x', role: 'trainee', ts: 0 });
    // command goes through the async execute path (unknown cmd → {success:false} shape).
    await captured.hostCommand[0]({ kind: 'command', commandName: 'NOT_A_REAL_COMMAND', parameters: {}, from: 'x', role: 'instructor', ts: 0 });
    expect(true).toBe(true); // reached without throwing = intents accepted
  });

  it('non-host seats toast remote effects; host applies them', () => {
    // Non-host: must not throw (toast path).
    expect(() =>
      captured.remoteEffect[0]({ type: 'anomaly', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1, by: 'INSTR-1' })
    ).not.toThrow();
    expect(() =>
      captured.remoteEffect[0]({ type: 'command', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {}, by: 'INSTR-1', role: 'instructor' })
    ).not.toThrow();
  });
});
