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
//
// M3 (Wave 41 flake hunt) — what was MEASURED here, not assumed:
//  a) The date-independence claim above holds. A sweep of 2 920 run epochs (every
//     day of 2026 x 8 hours of day, this same 200 x 0.1 s window and wrap-unwrap)
//     put the worst per-tick longitude step at -0.0486° against the -0.2° bound,
//     the worst 20 s drift at -9.63° against the -15° bound, and the worst
//     eastward excursion at -1.2e-3° (still strictly westward): zero violations.
//     So the epoch stays live — pinning `missionStartMs` would trade the "holds
//     for ANY run date" property for determinism that is already measured.
//  b) The environment did NOT belong here. Built with no options the twin takes
//     `shouldPoll = enableLiveFeeds ?? (missionStartMs === undefined)`
//     (physicsEngine.ts:99) = true, so each construction fired real async work
//     inside a pure-physics test: an immediate `pollLiveExternalFeeds()` plus a
//     30 s interval. Census: 5 live HTTPS requests per file (services.swpc.noaa.gov
//     x2, api.wheretheiss.at, /api/spaceweather) and 2 interval handles, whose DNS/
//     TLS/JSON work then overlaps the timed window on an already starved worker.
//     `enableLiveFeeds: false` — the quarantine `flightTestScenario` and
//     `branchSimulator` already use — removes that input without touching a bound.
//  c) The flake is a wall-clock class, not a physics class. The 200-tick case fails
//     as `Test timed out in 5000ms` under oversubscribed workers (observed 5.5 s
//     and 8.3 s blocks against 0.35 s idle) while every invariant below stays
//     true. The block's cost was assertion plumbing (~0.34 s of telemetry walk vs
//     ~0.005 s of physics), so the walk got ~10x cheaper at identical coverage (see
//     its comment): ~140x starvation headroom on the default timeout instead of
//     ~14x. No bound, tick count, threshold or invariant was relaxed for that.
const TICKS = 200;
const DT = 0.1;

/**
 * Recursively assert every reachable finite numeric telemetry field is finite.
 *
 * M3: coverage is unchanged (same keys, same order, every tick), but the walk
 * reports the FIRST offending path instead of raising one `expect()` per numeric
 * leaf, and builds the dotted path lazily — only when something is wrong — rather
 * than concatenating a growing prefix for all ~100k visited nodes. That plumbing,
 * not the physics, was what made this case the most wall-clock-expensive of the
 * timing-heavy trio, i.e. the one a starved worker times out on (header note c).
 * The negative control at the bottom of this file is what proves the cheaper walk
 * still sees a poisoned value instead of just running faster.
 */
function scanNonFinite(node: unknown, keys: string[]): string | null {
  if (typeof node === 'number') {
    return Number.isFinite(node) ? null : `${keys.join('.')} must be finite, got ${node}`;
  }
  if (node === null || node === undefined || typeof node !== 'object') return null;
  if (node instanceof Date) return null;
  for (const key in node) {
    const value = (node as Record<string, unknown>)[key];
    keys.push(key);
    const bad = scanNonFinite(value, keys);
    if (bad) return bad;
    keys.pop();
  }
  return null;
}

function expectAllNumbersFinite(node: unknown, path = 'state'): void {
  expect(scanNonFinite(node, [path]) ?? '').toBe('');
}

function unwrapDelta(deltaDeg: number): number {
  if (deltaDeg > 180) return deltaDeg - 360;
  if (deltaDeg < -180) return deltaDeg + 360;
  return deltaDeg;
}

describe('SatelliteDigitalTwin — golden-file smoke (W31)', () => {
  it('200-tick nominal run: finite telemetry, nominal RW currents, 20 s mission clock, monotonic westward ground track', () => {
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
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
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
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

  // M3 negative control for invariant (1): the finiteness walk must still SEE a
  // poisoned telemetry number and say where it is. Cheapening the walk (see the
  // helper comment) must not turn invariant (1) into a no-op — a walker that
  // quietly stops recursing would otherwise keep the suite green straight through
  // a real NaN/Infinity regression, which is the whole point of the invariant.
  it('invariant (1) control: a non-finite telemetry value is caught and located', () => {
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    try {
      twin.update(DT);

      const deep = twin.getState();
      deep.battery.cells[1].voltageV = Number.NaN;
      // Path-only patterns: vitest truncates the assertion diff, so matching the
      // whole message would make this control depend on message length.
      expect(() => expectAllNumbersFinite(deep)).toThrow(/state\.battery\.cells\.1\.volt/);

      const shallow = twin.getState();
      shallow.velocityKmS = Number.POSITIVE_INFINITY;
      expect(() => expectAllNumbersFinite(shallow)).toThrow(/state\.velocityKmS must be/);

      // The control is not permanently red: the untouched snapshot still passes.
      expect(() => expectAllNumbersFinite(twin.getState())).not.toThrow();
    } finally {
      twin.destroy();
    }
  });

  // Review addition (lead, Wave 41): M3's rewrite moved the walk from
  // Object.entries to `for…in`, which is a SUPERSET for telemetry state — it also
  // visits inherited enumerable properties. This pins that choice in both
  // directions so a future refactor cannot quietly change what invariant (1)
  // looks at: an inherited enumerable NaN is caught, a non-enumerable one is not.
  it('invariant (1) contract: the walk covers own AND inherited enumerable numbers', () => {
    const proto = { inheritedVolts: Number.NaN, fineOwnSibling: 1 };
    Object.defineProperty(proto, 'hiddenOnProto', {
      value: Number.NaN,
      enumerable: false,
    });
    const withInherited = Object.create(proto) as Record<string, unknown>;
    withInherited.own = 3.2;
    expect(() => expectAllNumbersFinite(withInherited)).toThrow(/inheritedVolts must be/);

    const nonEnumerable = { visible: 1 } as Record<string, unknown>;
    Object.defineProperty(nonEnumerable, 'hidden', {
      value: Number.NaN,
      enumerable: false,
    });
    expect(() => expectAllNumbersFinite(nonEnumerable)).not.toThrow();

    // Dates are skipped by design (their epoch is wall-clock, not telemetry).
    expect(() => expectAllNumbersFinite({ at: new Date(Date.UTC(2026, 0, 1)) })).not.toThrow();
  });
});
