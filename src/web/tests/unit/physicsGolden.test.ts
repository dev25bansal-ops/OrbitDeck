import { describe, it, expect } from 'vitest';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';

// W31: golden-file smoke — a scripted 200-tick (20 s @ 10 Hz) nominal mission run
// through the twin's public API, asserting INVARIANTS instead of exact values so
// the test survives threshold/model retunes without going soft:
//   1. no exception is thrown and every numeric telemetry field stays finite,
//   2. RW currents stay inside the nominal [0, 1.2] A band (nominal draw 0.38-0.42 A),
//   3. mission time advances by exactly the integrated dt (200 x 0.1 s = 20 s),
//   4. the ground-track longitude moves monotonically in ONE direction — for the
//      default pixxel-firefly-01 model (97.4° retrograde SSO, cos i < 0) the
//      sub-satellite point always drifts WESTWARD (ground longitude strictly
//      non-increasing for ANY run date), so we pin non-increasing with wrap-unwrap.
// Plus one injected-fault run: RW2_BEARING_DEGRADATION must push the RW-2 current
// above the THRESHOLDS.rw2Current warn level (0.55 A) within the same window.
//
// Determinism: the twin's per-tick physics is a pure function of (state, dt) —
// mission time and fault ramps are dt-driven. Only SGP4's absolute epoch and the
// `timestamp` field derive from Date.now(); the invariants below are chosen to be
// date-independent, and `timestamp` is never asserted on.

const TICKS = 200;
const DT = 0.1;

/** Recursively assert every reachable finite numeric telemetry field is finite. */
function expectAllNumbersFinite(node: unknown, path = 'state'): void {
  if (typeof node === 'number') {
    expect(Number.isFinite(node), `${path} must be finite, got ${node}`).toBe(true);
    return;
  }
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (node instanceof Date) return;
  for (const [key, value] of Object.entries(node)) {
    expectAllNumbersFinite(value, `${path}.${key}`);
  }
}

function unwrapDelta(deltaDeg: number): number {
  if (deltaDeg > 180) return deltaDeg - 360;
  if (deltaDeg < -180) return deltaDeg + 360;
  return deltaDeg;
}

describe('SatelliteDigitalTwin — golden-file smoke (W31)', () => {
  it('200-tick nominal run: finite telemetry, nominal RW currents, 20 s mission clock, monotonic westward ground track', () => {
    const twin = new SatelliteDigitalTwin();
    try {
      let prevLng: number | null = null;
      let unwrappedLng = 0;
      let totalDrift = 0;
      let maxDownhill = 0; // largest westward (negative) per-tick step
      let maxUphill = 0;   // largest eastward (positive) per-tick step — must stay ~0
      let minRwCurrent = Infinity;
      let maxRwCurrent = -Infinity;

      for (let i = 0; i < TICKS; i++) {
        twin.update(DT);
        const s = twin.getStateRef();

        // (1) every numeric telemetry field finite on every tick
        expectAllNumbersFinite(s);

        // (2) RW currents inside the nominal band (no wheel may leave [0, 1.2] A)
        for (const w of s.reactionWheels) {
          expect(w.currentDrawAmps, `rw${w.id} current @tick ${i}`).toBeGreaterThanOrEqual(0);
          expect(w.currentDrawAmps, `rw${w.id} current @tick ${i}`).toBeLessThanOrEqual(1.2);
          minRwCurrent = Math.min(minRwCurrent, w.currentDrawAmps);
          maxRwCurrent = Math.max(maxRwCurrent, w.currentDrawAmps);
        }

        // (4) monotonic one-directional ground track, wrap-safe
        const lng = s.longitudeDeg;
        expect(lng).toBeGreaterThanOrEqual(0);
        expect(lng).toBeLessThan(360);
        if (prevLng !== null) {
          const d = unwrapDelta(lng - prevLng);
          unwrappedLng += d;
          totalDrift = unwrappedLng;
          maxDownhill = Math.min(maxDownhill, d);
          maxUphill = Math.max(maxUphill, d);
          // Per-tick westward step bounded (max SSO ground rate ~0.5°/s near the
          // high-latitude turn; 0.2° per 0.1 s tick is a safe ceiling).
          expect(d, `longitude step @tick ${i}`).toBeGreaterThanOrEqual(-0.2);
          // No eastward backtracking beyond float noise: cos(97.4°) < 0 makes the
          // ground track strictly westward at every latitude, for every run date.
          expect(d, `longitude backtrack @tick ${i}`).toBeLessThanOrEqual(1e-9);
        }
        prevLng = lng;
      }

      // (3) mission clock integrated exactly 200 x 0.1 s
      const s = twin.getState();
      expect(s.missionTimeSeconds).toBeCloseTo(TICKS * DT, 6);

      // Nominal band actually exercised: idle wheel ~0.02 A, active wheels 0.38-0.42 A.
      expect(minRwCurrent).toBeGreaterThanOrEqual(0);
      expect(maxRwCurrent).toBeLessThanOrEqual(1.2);

      // Ground track genuinely moved westward over the window (equator rate ~0.012°/s
      // -> ~0.25° over 20 s; high-latitude epochs drift much faster). Bounded below
      // by "nonzero-ish" and above by 15° to catch teleportation.
      expect(totalDrift).toBeLessThan(0);           // westward net
      expect(totalDrift).toBeGreaterThan(-15);      // and not a runaway
      expect(maxUphill).toBeLessThanOrEqual(1e-9);  // never drifted east, not even once

      // LEO orbit sanity across the window.
      expect(s.altitudeKm).toBeGreaterThan(300);
      expect(s.altitudeKm).toBeLessThan(1000);
      expect(s.velocityKmS).toBeGreaterThan(6.5);
      expect(s.velocityKmS).toBeLessThan(8.5);
    } finally {
      twin.destroy();
    }
  });

  it('injected RW2_BEARING_DEGRADATION: rw2 current crosses the 0.55 A warn threshold within 200 ticks', () => {
    const twin = new SatelliteDigitalTwin();
    try {
      twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
      let warnCrossTick = -1;
      let maxCurrent = 0;

      for (let i = 0; i < TICKS; i++) {
        twin.update(DT);
        const rw2 = twin.getStateRef().reactionWheels.find((w) => w.id === 2)!;
        maxCurrent = Math.max(maxCurrent, rw2.currentDrawAmps);
        if (warnCrossTick < 0 && rw2.currentDrawAmps > 0.55) warnCrossTick = i;
      }

      // The alarm pipeline must see a warn-band excursion (>0.55 A, the THRESHOLDS
      // rw2Current.warnAmps level) — not just friction drift — inside the window.
      expect(warnCrossTick).toBeGreaterThanOrEqual(0);
      expect(warnCrossTick).toBeLessThan(TICKS);
      // Escalation is monotone-ish for a constant-intensity ramp: peak well into the band.
      expect(maxCurrent).toBeGreaterThan(0.85); // past the crit threshold too
      // ...and the run still holds invariant (1): everything stayed finite.
      expectAllNumbersFinite(twin.getState());
    } finally {
      twin.destroy();
    }
  });
});
