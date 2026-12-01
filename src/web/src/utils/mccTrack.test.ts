/**
 * M11 NIT-4 (2026-09-19): unit suite for mccTrack — the shared live
 * ground-track derivation behind the MCC map tiles. deriveTrackSamples only
 * reads six orbit fields off SatelliteState (timestamp, missionTimeSeconds,
 * longitudeDeg, latitudeDeg, inclinationDeg, orbitalPeriodMin), so the tests
 * build a minimal cast state instead of a full twin frame.
 *
 * W4D (2026-09-19) extends the suite with the SGP4 path: a real public ISS
 * TLE must yield ≥10 samples anchored on the frame clock with sane
 * lat/lon bounds, a model without TLE keeps producing the legacy 46-sample
 * circular track, and a garbage TLE must fall back to the model without
 * throwing. (The sgp4TrackAvailable/getTrackSource label helpers were
 * removed in GT-08 — no production consumer; the guard at the bottom keeps
 * them gone.)
 *
 * Covered: sample count for the default span/step (±45 min @ 2 min → 46) and
 * custom windows, longitude normalisation to [-180, 180], strictly monotonic
 * tMs, latitude bounded by ±inclination, and the "spacecraft now" sample
 * (m = 0) matching the state's own lat/lon under the same circular-orbit
 * phase the model uses (loose epsilon).
 */
import { describe, expect, it } from 'vitest';
// House idiom (GuidanceVectorsSun / commandEchoPool): read the module as TEXT
// via Vite's `?raw`. readFileSync(new URL(..., import.meta.url)) does NOT work
// under Vitest — import.meta.url is an http(s) URL there and node:fs rejects it.
import mccTrackSrc from './mccTrack.ts?raw';
import type { SatelliteState } from '../types/satellite';
import { deriveTrackSamples } from './mccTrack';
import { groundTrackLatitudeDeg } from './groundTrack';

/** Minimal orbit-bearing state — only the fields deriveTrackSamples reads. */
const orbitState = (over: Partial<SatelliteState> = {}): SatelliteState =>
  ({
    timestamp: 1_700_000_000_000,
    missionTimeSeconds: 1_234.5,
    longitudeDeg: 13.5,
    latitudeDeg: 0,
    inclinationDeg: 28.5,
    orbitalPeriodMin: 95.2,
    ...over,
  }) as unknown as SatelliteState;

/** Spacecraft model carrying the given TLE pair (other fields irrelevant). */
const tleModel = (
  tleLine1: string,
  tleLine2: string,
): SatelliteState['spacecraftModel'] =>
  ({ id: 'tle-test', name: 'TLE Test Sat', tleLine1, tleLine2 }) as unknown as SatelliteState['spacecraftModel'];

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

  it('GT-05: a degenerate PERIOD yields NO track, exactly like the console polyline path', () => {
    // GT-05 (senior ground-track review): `state.orbitalPeriodMin || 95.2`
    // re-introduced the invented-measurement fallback the console path
    // (groundTrackPolyline.ts PERIOD-ZERO guard) removed. The `||` substitutes
    // BEFORE the divide, so a period of 0 or NaN produced a clean, finite,
    // plausible 46-sample 95.2-minute track — a ground track drawn from an
    // orbit period no telemetry ever produced, indistinguishable on the wall
    // from a real one. The two surfaces must give the SAME answer for the same
    // frame: with no usable period there is no track to draw, and the honest
    // answer is the empty array the wall renders as "AWAITING TRACK" and the
    // pass LUT renders as its empty face.
    for (const period of [0, Number.NaN, -95.2, Number.POSITIVE_INFINITY]) {
      expect(
        deriveTrackSamples(orbitState({ orbitalPeriodMin: period })),
        `period ${String(period)} must not fabricate a 95.2-minute track`,
      ).toEqual([]);
    }
    // The finite CONTROL: a real period still samples the full window, so a
    // fix that simply returned [] for everything cannot pass vacuously.
    const control = deriveTrackSamples(orbitState({ orbitalPeriodMin: 95.2 }));
    expect(control).toHaveLength(46);
    for (const x of control) {
      expect(Number.isFinite(x.latDeg)).toBe(true);
      expect(Number.isFinite(x.lonDeg)).toBe(true);
    }
  });

  it('a 0 or NaN period no longer falls back to 95.2 — it yields NO track (GT-05)', () => {
    // GT-05 (contract change, documented): this test used to pin the OPPOSITE
    // — that `orbitalPeriodMin || 95.2` kept lat/lon finite for period 0. That
    // `||` substituted 95.2 BEFORE the divide, so period 0 / NaN produced a
    // clean fabricated 95.2-minute track rather than a guard. The honest
    // contract (matching groundTrackPolyline.ts PERIOD-ZERO, and the console
    // path the MCC wall runs beside) is that an unusable period means no
    // ground track at all — the wall renders "AWAITING TRACK", the pass LUT
    // its empty face. The full matrix (0, NaN, negative, Infinity) is pinned
    // in the GT-05 test above; this keeps the original 0 case named.
    expect(deriveTrackSamples(orbitState({ orbitalPeriodMin: 0 }))).toEqual([]);
  });

  // W59 (2026-10-05): the model path used to push every sample
  // unconditionally, so a COLD twin (elements not yet populated —
  // inclinationDeg NaN, or a non-finite longitude/period) fabricated a full
  // 46-sample track of latDeg: NaN. Those samples were then drawn as a NaN
  // polyline by the MCC map tiles and the VideoWall ground-track slot, and
  // passLut's isValidSample filter silently dropped all of them — so a cold
  // twin read as "no passes" instead of "no data".
  it('a cold twin with non-finite elements yields an EMPTY track, not NaN samples', () => {
    // Every one of these poisons the model's arithmetic to NaN somewhere:
    // inclination feeds sin()→asin(), longitude and missionTimeSeconds feed
    // the phase, and timestamp only stamps tMs (so it is the poison that
    // proves the guard checks ALL THREE fields, not just lat/lon).
    const cold = [
      { inclinationDeg: Number.NaN },
      { longitudeDeg: Number.NaN },
      { missionTimeSeconds: Number.NaN },
      { timestamp: Number.NaN },
      { inclinationDeg: Number.POSITIVE_INFINITY }, // sin(Inf) → NaN
      { inclinationDeg: Number.NEGATIVE_INFINITY },
    ];
    for (const over of cold) {
      const s = deriveTrackSamples(orbitState(over));
      expect(s, `cold twin ${Object.keys(over)[0]} must yield no track`).toEqual([]);
    }
  });

  it('a non-finite or infinite PERIOD yields no track at all (GT-05 contract)', () => {
    // GT-05 (contract change, documented): this test used to pin the `||`
    // fallback — NaN and 0 "masked" to a real 95.2 period, and Infinity
    // (truthy, so it survived the `||`) collapsed the phase to a fabricated
    // flat track pinned at lat 0. Both were geometry from a period no
    // telemetry produced. The fix refuses every period that cannot describe
    // an orbit: non-finite OR non-positive. Real SGP4 never reports either,
    // and the model path's answer is now the same empty track the console
    // polyline path returns for the same frame.
    for (const period of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0]) {
      expect(
        deriveTrackSamples(orbitState({ orbitalPeriodMin: period })),
        `period ${String(period)} must not fabricate a track`,
      ).toEqual([]);
    }
  });

  it('no state produces a NaN sample on the model path (sweep of hostile elements)', () => {
    // Belt-and-braces: the finiteness contract holds for EVERY output sample,
    // not just the all-NaN case above. A partially-poisoned state (finite lon,
    // NaN inc) must not smuggle a finite sample through either.
    const hostile = [
      { inclinationDeg: Number.NaN, longitudeDeg: 42 },
      { longitudeDeg: Number.NaN, inclinationDeg: 28.5 },
      { missionTimeSeconds: Number.NaN, inclinationDeg: 28.5 },
    ];
    for (const h of hostile) {
      for (const x of deriveTrackSamples(orbitState(h))) {
        expect(Number.isFinite(x.tMs)).toBe(true);
        expect(Number.isFinite(x.latDeg)).toBe(true);
        expect(Number.isFinite(x.lonDeg)).toBe(true);
      }
    }
  });

  it('the finiteness guard is a NO-OP for finite states (byte-compat preserved)', () => {
    // The load-bearing byte-compat contract: the default window still yields
    // exactly 46 samples on the same tMs grid, all finite. If the W59 guard
    // ever started dropping samples on well-formed input, this fails.
    const s = deriveTrackSamples(orbitState());
    expect(s).toHaveLength(46);
    expect(s[0]!.tMs).toBe(1_700_000_000_000 - 45 * 60_000);
    expect(s[45]!.tMs).toBe(1_700_000_000_000 + 45 * 60_000);
  });

  it('a cold twin never fabricates a polyline even with a garbage TLE present', () => {
    // The garbage TLE forces the model path; the cold elements must still win.
    const s = orbitState({
      inclinationDeg: Number.NaN,
      spacecraftModel: tleModel('1 GARBAGE', '2 GARBAGE'),
    });
    expect(deriveTrackSamples(s)).toEqual([]);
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

describe('deriveTrackSamples — W4D SGP4 path', () => {
  // Real public ISS TLE (the canonical satellite.js README example; epoch
  // 2008-09-20.5178 → frame clock anchored ~12:00 UTC that day so the
  // ±45 min sampling window sits within hours of the TLE epoch).
  const ISS_LINE1 = '25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
  const ISS_LINE2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.4981554441302';
  const ISS_FRAME_MS = 1_221_912_000_000; // 2008-09-20T12:00:00Z

  const issState = () =>
    orbitState({
      timestamp: ISS_FRAME_MS,
      spacecraftModel: tleModel(`1 ${ISS_LINE1}`, ISS_LINE2),
    });

  it('yields ≥10 samples bounded by sane lat/lon with monotonic tMs', () => {
    const s = deriveTrackSamples(issState());
    expect(s.length).toBeGreaterThanOrEqual(10);
    expect(s.length).toBe(46); // full ±45 min @ 2 min grid propagates cleanly
    for (const x of s) {
      expect(x.latDeg).toBeGreaterThanOrEqual(-85); // ISS incl 51.6° ⊂ ±85
      expect(x.latDeg).toBeLessThanOrEqual(85);
      expect(x.lonDeg).toBeGreaterThanOrEqual(-180);
      expect(x.lonDeg).toBeLessThanOrEqual(180);
    }
    for (let i = 1; i < s.length; i++) {
      expect(s[i]!.tMs).toBeGreaterThan(s[i - 1]!.tMs);
    }
  });

  it('anchors samples on the frame clock (tMs = timestamp ± span)', () => {
    const s = deriveTrackSamples(issState(), 10, 5);
    expect(s.map((x) => x.tMs)).toEqual([
      ISS_FRAME_MS - 10 * 60_000,
      ISS_FRAME_MS - 5 * 60_000,
      ISS_FRAME_MS,
      ISS_FRAME_MS + 5 * 60_000,
      ISS_FRAME_MS + 10 * 60_000,
    ]);
  });

  it('a spacecraft model without TLE still yields the 46-sample model track', () => {
    const s = orbitState({
      spacecraftModel: { id: 'no-tle', name: 'No TLE Sat' } as unknown as SatelliteState['spacecraftModel'],
    });
    expect(deriveTrackSamples(s)).toHaveLength(46);
  });

  it('a garbage TLE falls back to the model path without throwing', () => {
    const s = orbitState({ spacecraftModel: tleModel('1 GARBAGE', '2 GARBAGE') });
    expect(() => deriveTrackSamples(s)).not.toThrow();
    const track = deriveTrackSamples(s);
    expect(track).toHaveLength(46);
    for (const x of track) {
      expect(Number.isFinite(x.latDeg)).toBe(true);
      expect(Number.isFinite(x.lonDeg)).toBe(true);
    }
  });
});

// A06 T1: non-positive steps used to hang (stepMin = 0) or run away
// (stepMin < 0) the sampling loop — they must fail fast with a TypeError.
describe('deriveTrackSamples — step guard (A06 T1)', () => {
  it('throws TypeError for stepMin <= 0 (and NaN)', () => {
    expect(() => deriveTrackSamples(orbitState(), 45, 0)).toThrow(TypeError);
    expect(() => deriveTrackSamples(orbitState(), 45, -2)).toThrow(TypeError);
    expect(() => deriveTrackSamples(orbitState(), 45, Number.NaN)).toThrow(TypeError);
    // Positive steps still fine.
    expect(() => deriveTrackSamples(orbitState(), 10, 5)).not.toThrow();
  });
});

// GT-08 (dead-code guard): getTrackSource / sgp4TrackAvailable had no
// non-test consumers — the type comment claimed tiles surface "SGP4 / MODEL"
// but no tile imported the label, and the older standalone `TrackSource`
// alias plus `default` export were equally orphaned. Rather than invent a
// provenance signal the call sites never computed, the helpers were deleted.
// This scan keeps them deleted: if a future tile genuinely needs the label,
// it will add a real caller AND delete this guard in the same diff.
describe('mccTrack — GT-08 dead-symbol guard', () => {
  // Scan the CODE, not the comments: the deletion note above (and the older
  // fix notes in the module header) quote the removed names on purpose, so a
  // raw-substring scan would match the explanation and report the symbol as
  // still present. Strip comments first, then assert the identifiers are gone.
  const stripComments = (s: string): string =>
    s
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\r\n/g, '\n');
  const code = stripComments(mccTrackSrc);

  it('declares neither removed helper, nor the orphaned TrackSource alias/default export', () => {
    // Self-test: the strip did not eat the whole module (a degenerate regex
    // that swallowed everything would make the assertions below vacuous).
    expect(code).toContain('export function deriveTrackSamples');
    for (const name of [
      'sgp4TrackAvailable',
      'getTrackSource',
      "type TrackSource",
      'export default',
    ]) {
      expect(code, `mccTrack.ts still declares ${name}`).not.toContain(name);
    }
  });
});
