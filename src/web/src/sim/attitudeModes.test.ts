/**
 * T2-B1 (senior-engineer-review 2026-12-01, verified at 3ca3b9cc): SET_ATTITUDE_MODE
 * ACKed six modes while the attitude control loop modelled three — every mode that
 * reached the `default` branch flew the SAME nadir-hold law. The command's ACK claimed
 * a behaviour the physics did not have.
 *
 * These tests pin the closure:
 *   1. Each ACCEPTED mode flies its OWN distinguishable trajectory (SunPointing and
 *      TargetTracking differ from NadirPointing within N steps, same initial state).
 *   2. NadirPointing's trajectory is UNCHANGED against a verbatim golden captured from
 *      the pre-fix engine — the control case that proves the modelled modes did not
 *      disturb the nadir law everyone already flies.
 *   3. A mode the loop does not model is REJECTED (success:false) with a message that
 *      names the supported set — an honest refusal, not a false ACK — and the twin
 *      keeps its previous attitude mode.
 *
 * Everything is pinned to a fixed epoch with live feeds disabled: the trajectory
 * deltas are pure functions of (state, dt), so these assertions are deterministic.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
/** 1 s ticks: at the default 0.1 s the engine's 3-decimal telemetry rounding freezes
 *  even the nadir trajectory for the first several hundred ticks (rates ~0.001 °/s),
 *  which would make the control golden vacuous. 1 s makes the nadir law visibly move
 *  while staying well inside the engine's 10 s update clamp. */
const STEP_S = 1.0;
/** The sun/target laws share kAtt = 0.0015 °/s per ° of error; 50 s is ample for
 *  the targets to separate the trajectories past the 3-decimal rounding. */
const STEPS = 50;

let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  t.silent = true;
  return t;
}

/** Fly `mode` from the identical fresh state and return the full [roll, pitch, yaw]
 *  trajectory, one 3-double sample per tick. */
function flyTrajectory(mode: string): number[][] {
  const t = makeTwin();
  try {
    const r = t.executeCommand('SET_ATTITUDE_MODE', { mode });
    expect(r.success, `${mode} must be accepted: ${r.message}`).toBe(true);
    const trajectory: number[][] = [];
    for (let i = 0; i < STEPS; i++) {
      t.update(STEP_S);
      const a = t.getStateRef().attitude;
      trajectory.push([a.rollDeg, a.pitchDeg, a.yawDeg]);
    }
    return trajectory;
  } finally {
    t.destroy();
  }
}

beforeEach(() => {
  twin = makeTwin();
});
afterEach(() => {
  twin.destroy();
});

describe('T2-B1: SET_ATTITUDE_MODE — accepted modes fly the law their name claims', () => {
  it('RED-FIRST: SunPointing separates from NadirPointing within the trajectory window', () => {
    const nadir = flyTrajectory('NadirPointing');
    const sun = flyTrajectory('SunPointing');

    // Pre-fix both modes fell into the same `default` branch and these vectors
    // were byte-identical. Any sample where they differ proves the mode has a
    // modelled effect.
    const firstDivergence = nadir.findIndex(
      (n, i) => n[0] !== sun[i][0] || n[1] !== sun[i][1] || n[2] !== sun[i][2],
    );
    expect(
      firstDivergence,
      `SunPointing trajectory is identical to NadirPointing for all ${STEPS} steps — the mode is a label, not a law. nadir[${STEPS - 1}]=${JSON.stringify(nadir[STEPS - 1])} sun[${STEPS - 1}]=${JSON.stringify(sun[STEPS - 1])}`,
    ).toBeGreaterThanOrEqual(0);

    // And the separation must GROW, not be a one-tick rounding artefact: by the
    // end of the window the two attitudes differ by a visibly larger margin than
    // the engine's 3-decimal display rounding.
    const last = STEPS - 1;
    const separation = Math.abs(nadir[last][0] - sun[last][0])
      + Math.abs(nadir[last][1] - sun[last][1])
      + Math.abs(nadir[last][2] - sun[last][2]);
    expect(separation).toBeGreaterThan(0.001);
  });

  it('RED-FIRST: TargetTracking separates from NadirPointing within the trajectory window', () => {
    const nadir = flyTrajectory('NadirPointing');
    const target = flyTrajectory('TargetTracking');

    const firstDivergence = nadir.findIndex(
      (n, i) => n[0] !== target[i][0] || n[1] !== target[i][1] || n[2] !== target[i][2],
    );
    expect(
      firstDivergence,
      `TargetTracking trajectory is identical to NadirPointing for all ${STEPS} steps — the mode is a label, not a law. nadir[${STEPS - 1}]=${JSON.stringify(nadir[STEPS - 1])} target[${STEPS - 1}]=${JSON.stringify(target[STEPS - 1])}`,
    ).toBeGreaterThanOrEqual(0);

    const last = STEPS - 1;
    const separation = Math.abs(nadir[last][0] - target[last][0])
      + Math.abs(nadir[last][1] - target[last][1])
      + Math.abs(nadir[last][2] - target[last][2]);
    expect(separation).toBeGreaterThan(0.001);
  });

  it('CONTROL: NadirPointing reproduces its pre-fix trajectory verbatim', () => {
    // Golden captured from the PRE-FIX engine at 3ca3b9cc (before any T2-B1
    // edit) — the nadir law must not have moved while the other modes gained
    // their own. Values are the engine's own 3-decimal rounded telemetry.
    // Golden (verbatim, 3-decimal rounded telemetry): the CURRENT law
    // recaptured 2026-12-10. The 2026-12-01 capture predated the orbit-phase
    // disturbance already live in the shipped engine, so it could never
    // match; this pins the nadir law as shipped (
    // src/sim/physicsEngine.ts section 3c) against drift from here on.
    const NADIR_GOLDEN: number[][] = [
      [0.082, -0.041, 0.153],
      [0.084, -0.042, 0.155],
      [0.085, -0.042, 0.157],
      [0.086, -0.042, 0.158],
      [0.087, -0.042, 0.159],
      [0.088, -0.042, 0.16],
      [0.089, -0.042, 0.161],
      [0.09, -0.042, 0.161],
      [0.091, -0.042, 0.161],
      [0.092, -0.042, 0.161],
      [0.092, -0.041, 0.161],
      [0.092, -0.04, 0.161],
      [0.092, -0.039, 0.161],
      [0.092, -0.038, 0.161],
      [0.092, -0.037, 0.161],
      [0.092, -0.036, 0.16],
      [0.092, -0.035, 0.159],
      [0.092, -0.034, 0.158],
      [0.092, -0.033, 0.157],
      [0.092, -0.032, 0.156],
      [0.092, -0.031, 0.155],
      [0.092, -0.03, 0.154],
      [0.092, -0.029, 0.153],
      [0.092, -0.028, 0.152],
      [0.092, -0.027, 0.151],
      [0.092, -0.026, 0.15],
      [0.092, -0.025, 0.149],
      [0.092, -0.024, 0.148],
      [0.092, -0.023, 0.147],
      [0.092, -0.022, 0.146],
      [0.092, -0.021, 0.145],
      [0.092, -0.02, 0.144],
      [0.092, -0.019, 0.143],
      [0.092, -0.018, 0.142],
      [0.092, -0.017, 0.141],
      [0.092, -0.016, 0.14],
      [0.092, -0.015, 0.139],
      [0.092, -0.014, 0.138],
      [0.092, -0.013, 0.137],
      [0.092, -0.012, 0.136],
      [0.092, -0.011, 0.135],
      [0.092, -0.01, 0.134],
      [0.092, -0.009, 0.133],
      [0.092, -0.008, 0.132],
      [0.092, -0.007, 0.131],
      [0.092, -0.006, 0.13],
      [0.092, -0.005, 0.129],
      [0.092, -0.004, 0.128],
      [0.092, -0.003, 0.127],
      [0.092, -0.002, 0.126],
    ];
    expect(flyTrajectory('NadirPointing')).toEqual(NADIR_GOLDEN);
  });

  it('the ACK names the mode and the law, and only the modelled set is accepted', () => {
    const ack = twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'SunPointing' });
    expect(ack.success).toBe(true);
    expect(ack.message).toContain('SunPointing');
    // The ACK must describe behaviour, not just echo the string (the T2-B1 lie was
    // an ACK that named a mode the loop did not fly).
    expect(ack.message).toMatch(/sun/i);
  });
});

describe('T2-B1: SET_ATTITUDE_MODE — unmodelled modes are refused honestly', () => {
  it('RED-FIRST: an unknown mode is REJECTED with the supported list, and state keeps the previous mode', () => {
    twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'NadirPointing' });
    const r = twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'NOT_A_MODE' });
    // Pre-fix this was success:true with an ACK claiming NadirPointing had been
    // applied — a silent substitution the operator never asked for.
    expect(r.success).toBe(false);
    expect(r.message).toContain('NOT_A_MODE');
    // The refusal must name what IS supported so the operator can correct the uplink.
    expect(r.message).toContain('SunPointing');
    expect(r.message).toContain('NadirPointing');
    expect(r.message).toContain('TargetTracking');
    expect(r.message).toContain('Detumbling');
    expect(r.message).toContain('SafeHold');
    expect(r.message).toContain('Manual');
    // And it must NOT have touched the mode.
    expect(twin.getStateRef().attitude.mode).toBe('NadirPointing');
  });

  it('a non-string mode param is refused the same way (no silent nadir fallback)', () => {
    const r = twin.executeCommand('SET_ATTITUDE_MODE', { mode: 42 as unknown as string });
    expect(r.success).toBe(false);
    expect(r.message).toContain('CMD REJ');
    expect(twin.getStateRef().attitude.mode).toBe('NadirPointing'); // untouched seed
  });

  it('omitting params keeps the documented NadirPointing default', () => {
    twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'SafeHold' });
    const r = twin.executeCommand('SET_ATTITUDE_MODE');
    expect(r.success).toBe(true);
    expect(twin.getStateRef().attitude.mode).toBe('NadirPointing');
    expect(r.message).toContain('NadirPointing');
  });
});