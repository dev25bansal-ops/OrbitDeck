/**
 * 3D-I4 (remainder) — the checkpoint must carry the MISSION EPOCH.
 *
 * THE DEFECT (verified at HEAD 4060c305). The failover path restored the twin's
 * STATE but not the epoch that state was produced under. Scenario: the worker
 * boots at 12:00 and the operator drills for 20 minutes; the worker dies;
 * AutoTwinTransport constructs a fresh MainThreadTwinTransport whose engine
 * epoch is Date.now() (12:20); restoreCheckpoint restores state but leaves
 * `missionStartTime` at 12:20. The snapshot's `missionStartMs` field was
 * overridden to the seed epoch for DISPLAY (twinTransport.ts missionStartMsOverride),
 * while SGP4 and the eclipse geometry kept deriving from the engine's own
 * epoch (physicsEngine.ts update(): `missionStartTime + missionTimeSeconds*1000`).
 *
 * On the next tick the ground track teleports ~76 degrees along-track, the
 * eclipse phase shifts ~21% of an orbit (inEclipse can flip), and the drawn
 * polyline (worker epoch) and the live marker (new epoch) disagree — the
 * marker slides off its own track. Silent: no alarm, state looks healthy.
 *
 * Continuity cannot hold while the epoch is not part of the checkpoint, so the
 * checkpoint payload gains `missionStartMs`, stamped in exportCheckpointShell
 * (both export variants agree), filled by TwinCheckpointSeed on the failover
 * path, and restored by restoreCheckpoint (absent -> keep current, v1 compat).
 *
 * RED pre-fix: the engine/vector assertions below diverge on the first tick
 * after restore, with the ground-track latitude as the visible divergence.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SatelliteDigitalTwin, type TwinCheckpoint } from './physicsEngine';
import { SPACECRAFT_MODELS } from './spacecraftModels';
import { AutoTwinTransport, MainThreadTwinTransport, TwinCheckpointSeed } from './twinTransport';
import type { SatelliteState } from '../types/satellite';

const T0 = Date.UTC(2026, 0, 1);
/** The sweep's failover clock drift: the fresh twin boots 20 minutes late. */
const DRIFT_MS = 20 * 60_000;
const DT = 0.1;
const DRILL_TICKS = 60;

function pinned(missionStartMs: number): SatelliteDigitalTwin {
  // Same determinism recipe as checkpointContract.test.ts: fixed epoch, no
  // live feeds. SPACECRAFT_MODELS[0] carries a TLE, so the ground track is
  // SGP4-derived and an epoch shift is observable in latitude/longitude.
  return new SatelliteDigitalTwin(SPACECRAFT_MODELS[0], { missionStartMs, enableLiveFeeds: false });
}

/** The 21-double comparison vector from checkpointContract.test.ts. */
function vec(t: SatelliteDigitalTwin): number[] {
  const st = t.getState();
  return [
    st.latitudeDeg,
    st.longitudeDeg,
    st.velocityKmS,
    st.battery.busVoltageV,
    st.battery.stateOfChargePct,
    ...st.reactionWheels.map((w) => w.speedRpm),
    ...st.reactionWheels.map((w) => w.currentDrawAmps),
    ...st.reactionWheels.map((w) => w.temperatureC),
    ...st.reactionWheels.map((w) => w.frictionCoeff),
  ];
}

interface Divergence {
  step: number;
  field: number;
  a: number;
  b: number;
}

/** Snapshot shape TwinCheckpointSeed consumes, built off a live twin. */
function snapshotOf(source: SatelliteDigitalTwin) {
  return {
    state: source.getStateForRender(),
    alarms: source.getAlarms(),
    missionStartMs: source.getMissionStartMs(),
    wallMs: Date.now(),
    checkpoint: source.exportCheckpoint(),
  };
}

describe('3D-I4 epoch: a restored checkpoint continues on the PRODUCER epoch', () => {
  it('twin B (booted 20 min late) tracks twin A exactly after restoreCheckpoint', () => {
    const a = pinned(T0);
    for (let s = 0; s < DRILL_TICKS; s++) a.update(DT);
    const cp = a.exportCheckpoint();

    // The failover twin: deliberately constructed at the drifted wall clock.
    const b = pinned(T0 + DRIFT_MS);
    b.restoreCheckpoint(cp);

    // Behavior first (the divergence is the defect); the mechanism below.
    let firstDivergence: Divergence | null = null;
    for (let s = DRILL_TICKS; s < DRILL_TICKS * 2; s++) {
      a.update(DT);
      b.update(DT);
      const va = vec(a);
      const vb = vec(b);
      if (!firstDivergence) {
        for (let f = 0; f < va.length; f++) {
          if (!Object.is(va[f], vb[f])) {
            firstDivergence = { step: s, field: f, a: va[f], b: vb[f] };
            break;
          }
        }
      }
    }
    a.destroy();
    b.destroy();

    // RED pre-fix: step 60, field #0 (latitudeDeg) — the SGP4 ground track
    // teleports on the first tick because B propagates from T0 + 20 min
    // (captured: producer=-18.891 restored=56.443, a ~75-degree along-track
    // jump). The visible symptom is the ground track (latitude/longitude) and
    // downstream the polyline/marker disagreement the finding names. The
    // engine's inEclipse boolean is NOT compared here: it derives from mission
    // PHASE (missionTimeSeconds modulo the period) plus a calendar-day beta,
    // and this window (T+6..12 s of a ~95-min orbit) sits near noon phase —
    // far from the phase-0.5 eclipse centre — so an assertion on it would be
    // vacuous, not evidence.
    expect(
      firstDivergence,
      firstDivergence
        ? `restored twin diverged at step ${firstDivergence.step} field #${firstDivergence.field}: producer=${firstDivergence.a} restored=${firstDivergence.b}`
        : undefined,
    ).toBeNull();
    // The mechanism: the epoch is part of the restored state, not a
    // display-only field. RED pre-fix: T0 + 20 min.
    expect(b.getMissionStartMs()).toBe(T0);
  });

  it('exportCheckpoint and exportCheckpointForPostMessage stamp the SAME epoch (one shell)', () => {
    const t = pinned(T0);
    try {
      for (let s = 0; s < 10; s++) t.update(DT);
      const deep = t.exportCheckpoint();
      const wire = t.exportCheckpointForPostMessage();
      // RED pre-fix: undefined on both.
      expect(deep.missionStartMs).toBe(T0);
      expect(wire.missionStartMs).toBe(T0);
    } finally {
      t.destroy();
    }
  });

  it('v1 compat: a checkpoint WITHOUT missionStartMs keeps the restoring twin epoch', () => {
    // Absent -> keep current. Old checkpoints (persisted before the field
    // existed) cannot name their epoch, so the documented v1 behaviour stands.
    const a = pinned(T0);
    for (let s = 0; s < 10; s++) a.update(DT);
    const legacy = a.exportCheckpoint() as TwinCheckpoint & { missionStartMs?: number };
    delete legacy.missionStartMs;
    const b = pinned(T0 + DRIFT_MS);
    try {
      b.restoreCheckpoint(legacy);
      expect(b.getMissionStartMs()).toBe(T0 + DRIFT_MS);
    } finally {
      a.destroy();
      b.destroy();
    }
  });
});

describe('3D-I4 epoch: the transport restores the epoch into the ENGINE', () => {
  it('applyCheckpointSeed restores engine getMissionStartMs() and the next tick stays on the T0 track', () => {
    const source = pinned(T0);
    for (let s = 0; s < DRILL_TICKS; s++) source.update(DT);
    const cp = source.exportCheckpoint();
    const seed = TwinCheckpointSeed(snapshotOf(source));

    // Fresh transport whose engine booted 20 min late — the failover clock drift.
    const fallback = new MainThreadTwinTransport(pinned(T0 + DRIFT_MS));
    try {
      fallback.applyCheckpointSeed(seed);
      const emitted: Array<{ missionStartMs: number; state: SatelliteState }> = [];
      fallback.onSnapshot((s) => emitted.push(s as never));
      fallback.requestSnapshot();
      expect(emitted).toHaveLength(1);
      // The snapshot's epoch field passed even pre-fix (display override)...
      expect(emitted[0]!.missionStartMs).toBe(T0);
      // ...but the engine the physics derives from must carry it too.
      // RED pre-fix: T0 + 20 min (the fallback's construction clock).
      const engine = (fallback as unknown as { twin: SatelliteDigitalTwin }).twin;
      expect(engine.getMissionStartMs()).toBe(T0);

      // Freshly-derived state: one tick must stay on the producer twin's track.
      const reference = pinned(T0);
      reference.restoreCheckpoint(cp);
      engine.update(DT);
      reference.update(DT);
      fallback.requestSnapshot();
      const state = emitted.at(-1)!.state;
      // RED pre-fix: the marker teleports ~76 deg along-track on the first tick.
      expect(state.latitudeDeg).toBe(reference.getState().latitudeDeg);
      expect(state.longitudeDeg).toBe(reference.getState().longitudeDeg);
      expect(state.velocityKmS).toBe(reference.getState().velocityKmS);
      reference.destroy();
    } finally {
      fallback.dispose();
      source.destroy();
    }
  });

  it('legacy seed (checkpoint lacks the epoch) still restores the seed-level epoch', () => {
    // Seeds persisted before the checkpoint field existed carry the producer
    // epoch only at seed level. applyCheckpointSeed bridges it into the
    // checkpoint so the engine (not just the display) restores it.
    const source = pinned(T0);
    for (let s = 0; s < DRILL_TICKS; s++) source.update(DT);
    const seed = TwinCheckpointSeed(snapshotOf(source));
    delete (seed.checkpoint as TwinCheckpoint & { missionStartMs?: number }).missionStartMs;
    const fallback = new MainThreadTwinTransport(pinned(T0 + DRIFT_MS));
    try {
      fallback.applyCheckpointSeed(seed);
      const engine = (fallback as unknown as { twin: SatelliteDigitalTwin }).twin;
      expect(engine.getMissionStartMs()).toBe(T0);
    } finally {
      fallback.dispose();
      source.destroy();
    }
  });
});

// ── The literal sweep scenario, end-to-end through AutoTwinTransport ────────

describe('3D-I4 epoch: AutoTwinTransport failover keeps the worker clock', () => {
  let fakeWorker: {
    onmessage: ((ev: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    onmessageerror: (() => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a worker death mid-drill fails over onto the producer epoch, not the boot clock', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Keep the fallback twin's live-feed poll inert; this test is about the epoch.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    fakeWorker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return fakeWorker; } as unknown as typeof Worker);

    // The worker ran from T0 for the 6 s drill and pushes its last frame.
    const source = pinned(T0);
    for (let s = 0; s < DRILL_TICKS; s++) source.update(DT);
    const cp = source.exportCheckpoint();
    const reference = pinned(T0);
    reference.restoreCheckpoint(cp);

    const emitted: Array<{ missionStartMs: number; state: SatelliteState }> = [];
    const auto = new AutoTwinTransport(true);
    try {
      auto.onSnapshot((s) => emitted.push(s as never));
      fakeWorker.onmessage?.({
        data: {
          type: 'snapshot',
          state: source.getStateForRender(),
          alarms: source.getAlarms(),
          missionStartMs: source.getMissionStartMs(),
          wallMs: Date.now(),
          checkpoint: cp,
        },
      });
      fakeWorker.onerror?.();
      await vi.waitFor(() => expect(auto.mode).toBe('main'));

      const fallback = auto.activeImpl as MainThreadTwinTransport;
      // The failover pushes one immediate snapshot; its epoch must be the worker's.
      // RED pre-fix: `missionStartMs` was display-overridden so this passed, but
      // the engine epoch below is what SGP4 actually derives from.
      const engine = (fallback as unknown as { twin: SatelliteDigitalTwin }).twin;
      expect(engine.getMissionStartMs()).toBe(T0); // RED pre-fix: fallback boot clock

      engine.update(DT);
      reference.update(DT);
      fallback.requestSnapshot();
      const state = emitted.at(-1)!.state;
      expect(emitted.at(-1)!.missionStartMs).toBe(T0);
      // RED pre-fix: the marker slides off its own track on the first tick.
      expect(state.latitudeDeg).toBe(reference.getState().latitudeDeg);
      expect(state.longitudeDeg).toBe(reference.getState().longitudeDeg);
    } finally {
      auto.dispose();
      source.destroy();
      reference.destroy();
    }
  });
});
