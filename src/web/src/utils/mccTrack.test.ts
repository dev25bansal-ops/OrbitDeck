/**
 * M11 NIT-4 (2026-09-19): unit suite for mccTrack — the shared live
 * ground-track derivation behind the MCC map tiles. deriveTrackSamples only
 * reads six orbit fields off SatelliteState (timestamp, missionTimeSeconds,
 * longitudeDeg, latitudeDeg, inclinationDeg, orbitalPeriodMin), so the tests
 * build a minimal cast state instead of a full twin frame.
 *
 * Covered: sample count for the default span/step (±45 min @ 2 min → 46) and
 * custom windows, longitude normalisation to [-180, 180], strictly monotonic
 * tMs, latitude bounded by ±inclination, and the "spacecraft now" sample
 * (m = 0) matching the state's own lat/lon under the same circular-orbit
 * phase the model uses (loose epsilon).
 */
import { describe, expect, it } from 'vitest';
import type { SatelliteState } from '../types/satellite';
import { deriveTrackSamples } from './mccTrack';
import { groundTrackLatitudeDeg } from './groundTrack';

/** Minimal orbit-bearing state — only the fields deriveTrackSamples reads. */
const orbitState = (
  over: Partial<
    Pick<
      SatelliteState,
      | 'timestamp'
      | 'missionTimeSeconds'
      | 'longitudeDeg'
      | 'latitudeDeg'
      | 'inclinationDeg'
      | 'orbitalPeriodMin'
    >
  > = {},
): SatelliteState =>
  ({
    timestamp: 1_700_000_000_000,
    missionTimeSeconds: 1_234.5,
    longitudeDeg: 13.5,
    latitudeDeg: 0,
    inclinationDeg: 28.5,
    orbitalPeriodMin: 95.2,
    ...over,
  }) as unknown as SatelliteState;

describe('deriveTrackSamples — sampling window', () => {
  it('default span/step (±45 min @ 2 min) yields 46 samples', () => {
    const s = deriveTrackSamples(orbitState());
    expect(s).toHaveLength(46); // (-45..45 step 2) → 90/2 + 1
  });

  it('honours custom span/step windows', () => {
    expect(deriveTrackSamples(orbitState(), 10, 5)).toHaveLength(5); // -10,-5,0,5,10
    expect(deriveTrackSamples(orbitState(), 0, 1)).toHaveLength(1); // now only
  });

  it('tMs stamps each sample at timestamp + m minutes around "now"', () => {
    const s = deriveTrackSamples(orbitState({ timestamp: 500_000 }), 4, 2);
    expect(s.map((x) => x.tMs)).toEqual([
      500_000 - 4 * 60_000,
      500_000 - 2 * 60_000,
      500_000,
      500_000 + 2 * 60_000,
      500_000 + 4 * 60_000,
    ]);
  });
});

describe('deriveTrackSamples — invariants', () => {
  it('longitudes stay normalised to [-180, 180] across a full ±45 min sweep', () => {
    for (const lon of [13.5, 170, -175.2, 179.999, -0.001]) {
      for (const s of deriveTrackSamples(orbitState({ longitudeDeg: lon }))) {
        expect(s.lonDeg).toBeGreaterThanOrEqual(-180);
        expect(s.lonDeg).toBeLessThanOrEqual(180);
      }
    }
  });

  it('tMs is strictly monotonic increasing', () => {
    const s = deriveTrackSamples(orbitState());
    for (let i = 1; i < s.length; i++) {
      expect(s[i]!.tMs).toBeGreaterThan(s[i - 1]!.tMs);
    }
  });

  it('latitudes never exceed the ±inclination bound', () => {
    const inc = 28.5;
    for (const s of deriveTrackSamples(orbitState({ inclinationDeg: inc }))) {
      expect(s.latDeg).toBeGreaterThanOrEqual(-(inc + 1e-9));
      expect(s.latDeg).toBeLessThanOrEqual(inc + 1e-9);
    }
  });

  it('falls back to a 95.2 min period when orbitalPeriodMin is 0', () => {
    // Model guard: period 0 would divide by zero — the fallback keeps lat/lon finite.
    const s = deriveTrackSamples(orbitState({ orbitalPeriodMin: 0 }));
    for (const x of s) {
      expect(Number.isFinite(x.latDeg)).toBe(true);
      expect(Number.isFinite(x.lonDeg)).toBe(true);
    }
  });
});

describe('deriveTrackSamples — spacecraft "now" sample (m = 0)', () => {
  it('matches the state lat/lon under the model phase (loose epsilon)', () => {
    const missionTimeSeconds = 1_234.5;
    const inclinationDeg = 28.5;
    const orbitalPeriodMin = 95.2;
    const longitudeDeg = -63.7;
    // Seed the state with the latitude the same circular-orbit model yields
    // at "now", so the m = 0 sample must reproduce it exactly.
    const latitudeDeg = groundTrackLatitudeDeg(
      missionTimeSeconds,
      inclinationDeg,
      orbitalPeriodMin,
    );
    const state = orbitState({
      missionTimeSeconds,
      inclinationDeg,
      orbitalPeriodMin,
      longitudeDeg,
      latitudeDeg,
    });
    // Window chosen so m = 0 is on the sample grid (±40 @ 4 min).
    const samples = deriveTrackSamples(state, 40, 4);
    const now = samples.find((x) => x.tMs === state.timestamp)!;
    expect(now).toBeDefined();
    expect(now.latDeg).toBeCloseTo(latitudeDeg, 6);
    expect(now.lonDeg).toBeCloseTo(longitudeDeg, 6);
  });

  it('longitude drifts eastward sample-to-sample (net prograde motion minus Earth rotation)', () => {
    // Over a ±10 min window the model's net drift (sat rate − Earth rate)
    // is well under 180°, so successive samples climb monotonically in the
    // unwrapped sense. (Across the full ±45 min sweep the raw numbers can
    // wrap at ±180 — that is normalisation, not westward motion.)
    const s = deriveTrackSamples(orbitState({ longitudeDeg: 0 }), 10, 2);
    expect(s.length).toBeGreaterThan(2);
    for (let i = 1; i < s.length; i++) {
      let delta = s[i]!.lonDeg - s[i - 1]!.lonDeg;
      if (delta < -180) delta += 360;
      expect(delta).toBeGreaterThan(0);
    }
  });
});
