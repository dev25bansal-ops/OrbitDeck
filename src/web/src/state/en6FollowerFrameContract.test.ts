/**
 * EN-6: follower 3D frame-contract test.
 *
 * The follower 3D scene (Satellite3DViewerR3F / SatelliteModelGLTF) renders
 * from the store frame committed by the REAL mirror path:
 * `onMirrorState` → `ingestSnapshot` (twinStore.ts). This suite drives that
 * exact path — the handler the store binds at boot — rather than asserting
 * fixture shapes, so a change to what the store dereferences or enforces is
 * caught here:
 *
 *  1. FIELD FIDELITY — the mirrored state the host streams is the state the
 *     store renders (getSnapshot().state), frame for frame.
 *  2. STALENESS GUARD — `ts < lastMirrorTimestampMs` drops a reordered frame
 *     through the real handler: the scene never rewinds.
 *  3. MISSION-TIME FLOW — successive in-order mirrors advance
 *     missionTimeSeconds in the rendered snapshot (what the gauges and
 *     ground-track cones integrate).
 *
 * The socket is mocked with EXACTLY the eight bindings twinStore imports
 * (same harness as twinStore.staleRefs.test.ts / twinStore.boot.test.ts) and
 * the mirror handler is captured BEFORE the store module is imported.
 */
import { describe, it, expect, vi } from 'vitest';
import type { SatelliteState, AlarmItem } from '../types/satellite';

const mirror = vi.hoisted(() => ({ handlers: [] as Array<(p: unknown) => void> }));
vi.mock('../services/socketService', () => ({
  onMirrorState: (cb: (p: unknown) => void) => {
    mirror.handlers.push(cb);
    return () => {};
  },
  onHostCommand: () => () => {},
  onRemoteEffect: () => () => {},
  onRoomError: () => () => {},
  onRoomConnectionChange: () => () => {},
  sendHostState: () => {},
  sendHostRelease: () => {},
  getJoinedRoomId: () => null,
}));

const { twinStore } = await import('./twinStore');

/** Strictly-increasing mirror timestamps (the real server's wire contract). */
let mirrorTs = 1_700_000_000_000;

/** Feed one mirror frame through the handler the store bound at boot. */
function feedMirror(state: SatelliteState, alarms: AlarmItem[] = []): void {
  expect(mirror.handlers.length, 'mirror handler bound at boot').toBe(1);
  mirror.handlers[0]({ state, alarms, missionTimeSeconds: state.missionTimeSeconds, from: 'EN6-HOST', ts: ++mirrorTs });
}

/** The store's own base state, retargeted to a synthetic frame. */
function frameState(missionTimeSeconds: number, altitudeKm: number): SatelliteState {
  return { ...twinStore.getSnapshot().state, missionTimeSeconds, altitudeKm };
}

describe('EN-6 follower 3D frame contract', () => {
  it('renders the exact mirrored frame through the real onMirrorState → ingestSnapshot path', () => {
    twinStore.startFollowing();
    try {
      const state = frameState(42, 551.25);
      feedMirror(state);
      const rendered = twinStore.getSnapshot().state;
      expect(rendered.missionTimeSeconds).toBe(42);
      expect(rendered.altitudeKm).toBe(551.25);
      // The fields ingestSnapshot reads for the ring buffer survive verbatim.
      expect(rendered.attitude.ratesDegS).toHaveLength(3);
      expect(rendered.reactionWheels.map((w) => w.id)).toContain(2);
      expect(rendered.battery.busVoltageV).toBe(state.battery.busVoltageV);
      expect(rendered.propulsion.tankPressureBar).toBe(state.propulsion.tankPressureBar);
    } finally {
      twinStore.stopFollowing();
    }
  });

  it('drops a reordered frame through the real staleness guard — the scene never rewinds', () => {
    twinStore.startFollowing();
    try {
      feedMirror(frameState(100, 550));
      expect(twinStore.getSnapshot().state.missionTimeSeconds).toBe(100);

      // Same handler, LOWER ts: `ts < lastMirrorTimestampMs` must drop it.
      mirror.handlers[0]({
        state: frameState(1, 999), alarms: [], missionTimeSeconds: 1, from: 'EN6-HOST', ts: mirrorTs - 5,
      });
      const after = twinStore.getSnapshot().state;
      expect(after.missionTimeSeconds).toBe(100);
      expect(after.altitudeKm).toBe(550);

      // Non-finite ts is dropped by the same guard.
      mirror.handlers[0]({
        state: frameState(5, 999), alarms: [], missionTimeSeconds: 5, from: 'EN6-HOST', ts: Number.NaN,
      });
      expect(twinStore.getSnapshot().state.missionTimeSeconds).toBe(100);
    } finally {
      twinStore.stopFollowing();
    }
  });

  it('advances mission time in the rendered snapshot across successive in-order mirrors', () => {
    twinStore.startFollowing();
    try {
      const times = [0, 0.1, 0.2, 0.35, 1.0];
      let previous = -Infinity;
      for (const t of times) {
        feedMirror(frameState(t, 550));
        const rendered = twinStore.getSnapshot().state.missionTimeSeconds;
        expect(rendered).toBe(t);
        expect(rendered).toBeGreaterThanOrEqual(previous);
        previous = rendered;
      }
    } finally {
      twinStore.stopFollowing();
    }
  });
});
