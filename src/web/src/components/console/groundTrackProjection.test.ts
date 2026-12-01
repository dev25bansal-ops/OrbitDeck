/**
 * W59 — the ground-track polyline PROJECTION contract (dateline / ±180 wrap).
 *
 * WHY THIS SUITE EXISTS. The map's frame is fixed by two things that were always
 * correct: the grid lines at x = 16.6 / 33.3 / 50 / 66.6 / 83.3 (i.e. the
 * standard [-180, 180] equirectangular grid) and the continent art — the "India
 * Subcontinent Focus" path sits at x ≈ 68-73, which under that grid is
 * 64°E-83°E, exactly ISRO Bengaluru at 77.5946°E.
 *
 * The GROUND STATIONS agree with that frame: `gx = ((gs.longitude + 180) / 360) * 100`
 * with `gs.longitude` in [-180, 180] (registry `lonDeg`, e.g. Santiago -70.6693).
 *
 * The SATELLITE MARKER and the GROUND-TRACK POLYLINE did NOT. The twin stores
 * longitude normalised to [0, 360) (physicsEngine.ts:212/754/761,
 * OrbitPropagator.propagate:38) and both were projected with a bare
 * `((lng + 180) / 360) * 100` — a [-180, 180] projection fed a [0, 360) angle.
 * That is correct only while lng < 180. For lng in (180, 360) — the western
 * hemisphere, half of every orbit — it adds a phantom 180° and paints the point
 * 180° east of where it belongs.
 *
 * OPERATOR IMPACT (the reason this is a defect and not a style nit): x > 100 falls
 * outside the `viewBox="0 0 100 60"`, and SVG clips to the viewport by default. So
 * for roughly half of every orbit the sub-satellite dot and the entire ±45 min
 * ground track are clipped off the right edge and simply not drawn — while the
 * station table underneath still reads "IN PASS (AOS)" for a station the marker is
 * nowhere near. The operator sees a station acquire the satellite with no marker and
 * no track on screen.
 *
 * The fix is one shared projection, `projectLongitudeX`, which normalises any
 * longitude from any convention into [-180, 180] before projecting. These tests pin
 * it against an INDEPENDENT oracle — the station projection already on screen — not
 * against the implementation, so mirroring the builder cannot make them pass.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SatelliteState } from '../../types/satellite';
import {
  buildGroundTrackPolylinePoints,
  projectLongitudeX,
  splitPolylineAtAntimeridian,
} from './groundTrackPolyline';

// The component module imports twinStore, whose construction spins up the physics
// twin and live-feed pollers. The pure builder never touches it — stub the module so
// the import stays hermetic.
vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));

/** Minimal orbit-bearing state — only the fields the polyline builder reads. */
const orbitState = (over: Partial<SatelliteState> = {}): SatelliteState =>
  ({
    missionTimeSeconds: 1234.5,
    longitudeDeg: 13.5,
    latitudeDeg: 0,
    inclinationDeg: 28.5,
    orbitalPeriodMin: 95.2,
    timestamp: 1_700_000_000_000,
    // W59: a non-TLE model keeps these cases on the pure fallback path, so the
    // projection is what's under test rather than SGP4's own output.
    spacecraftModel: { id: 'no-tle', name: 'No TLE Sat' } as unknown as SatelliteState['spacecraftModel'],
    ...over,
  }) as unknown as SatelliteState;

/**
 * The ground-station projection, copied verbatim from OrbitGroundTrackMap.tsx
 * (`const gx = ((gs.longitude + 180) / 360) * 100`) and fed the registry's own
 * `lonDeg` values. This is the map's independent frame: grid lines, continent art
 * and every station marker already agree with it, so disagreeing with it is by
 * definition the bug — no reference to the code under test is needed.
 */
const stationX = (lonDeg: number): string => (((lonDeg + 180) / 360) * 100).toFixed(1);

/** Bengaluru (ISRO HQ) and Santiago — one per hemisphere, both from data/groundStations.ts. */
const BENGALURU_LON = 77.5946;
const SANTIAGO_LON = -70.6693;
const SANTIAGO_LON_0_360 = SANTIAGO_LON + 360; // how the twin stores the same meridian

/** Parse a polyline `points` attribute into its x coordinates. */
const xs = (points: string): number[] =>
  points
    .split(' ')
    .filter(Boolean)
    .map((p) => Number(p.split(',')[0]));

describe('projectLongitudeX — ±180 wrap into the map frame', () => {
  it('places both hemisphere samples where their ground station already sits', () => {
    // Independent oracle: the station marker for the same meridian.
    expect(projectLongitudeX(BENGALURU_LON).toFixed(1)).toBe(stationX(BENGALURU_LON));
    expect(projectLongitudeX(SANTIAGO_LON).toFixed(1)).toBe(stationX(SANTIAGO_LON));
  });

  it('projects the SAME meridian identically from either longitude convention', () => {
    // The twin stores [0, 360); the registry stores [-180, 180). Santiago is
    // -70.6693 in one and 289.3307 in the other. Both must land on one meridian.
    expect(projectLongitudeX(SANTIAGO_LON)).toBe(projectLongitudeX(SANTIAGO_LON_0_360));
    expect(projectLongitudeX(BENGALURU_LON)).toBe(projectLongitudeX(BENGALURU_LON + 360));
  });

  it('wraps across the antimeridian instead of running off the map', () => {
    // 170°E and 170°W are 20° apart across the date line: adjacent on the map edge,
    // NOT two points 340° apart (one of which would be off-canvas).
    expect(projectLongitudeX(170)).toBeCloseTo(97.22, 1);
    expect(projectLongitudeX(-170)).toBeCloseTo(2.78, 1);
    // Out-of-range input (degrees beyond ±360) must still wrap rather than escape.
    for (const lng of [540, -540, 720, 3500]) {
      expect(projectLongitudeX(lng)).toBeGreaterThanOrEqual(0);
      expect(projectLongitudeX(lng)).toBeLessThan(100);
    }
  });

  it('keeps every projected longitude inside the 100-unit viewBox', () => {
    for (let lng = -720; lng <= 720; lng += 7) {
      const x = projectLongitudeX(lng);
      // The viewBox is [0, 100], so its EDGES are in-bounds: the antimeridian
      // legitimately projects to exactly 0 or 100. Pre-fix this same sweep saw 105.9.
      expect(x, `longitude ${lng} projected to ${x}`).toBeGreaterThanOrEqual(0);
      expect(x, `longitude ${lng} projected to ${x}`).toBeLessThanOrEqual(100);
    }
  });
});

describe('buildGroundTrackPolylinePoints — the track stays on the map', () => {
  it('never paints a point outside the viewBox for any starting longitude', () => {
    // Sweep the satellite's starting meridian across two full turns: every value in
    // (180, 360) used to project past x = 100 and was clipped off the right edge.
    for (let lon = 0; lon < 360; lon += 5) {
      const points = xs(buildGroundTrackPolylinePoints(orbitState({ longitudeDeg: lon }), null));
      expect(points.length).toBeGreaterThan(2); // the scan produced samples — not vacuous
      for (const x of points) {
        expect(x, `start lon ${lon}: point x=${x}`).toBeGreaterThanOrEqual(0);
        expect(x, `start lon ${lon}: point x=${x}`).toBeLessThanOrEqual(100);
      }
    }
  });

  it('draws a western-hemisphere track where its ground stations are, not 180° away', () => {
    // Start the twin at Santiago's meridian in the twin's own [0, 360) convention.
    // Every sample must project into the same screen neighbourhood as the Santiago
    // station marker; before the fix these came out past x = 100 (off the map).
    const points = xs(
      buildGroundTrackPolylinePoints(orbitState({ longitudeDeg: SANTIAGO_LON_0_360 }), null),
    );
    const santiagoX = Number(stationX(SANTIAGO_LON));
    // ±45 min of a 95.2-min orbit sweeps ~159° of longitude, so the whole track
    // legitimately spans the map. The pin is that it is INSIDE it and that it
    // brackets the station's meridian rather than excluding it.
    expect(Math.min(...points)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...points)).toBeLessThanOrEqual(100);
    expect(Math.min(...points)).toBeLessThan(santiagoX);
    expect(Math.max(...points)).toBeGreaterThan(santiagoX);
  });

  it('a usable period always samples, and a degenerate one emits no geometry at all', () => {
    // PERIOD-ZERO (audit), amended. This case originally swept [95.2, 0, NaN] and
    // asserted `points.length > 0` for each — which is the FABRICATED track: with the
    // old `orbitalPeriodMin || 95.2`, a 0 or NaN period produced 46 finite points
    // identical to the nominal 95.2-minute orbit. Asserting "non-empty" here therefore
    // pinned the invention rather than the guard.
    //
    // The corrected contract has two halves, and both matter:
    //   - a REAL period must sample (a fix that just returned '' for everything passes
    //     the finiteness loop below vacuously, having drawn no track at all);
    //   - a DEGENERATE period must emit NOTHING — `''` renders zero <polyline> elements,
    //     which is the honest "no track" state, not a plausible-looking invented one.
    // Every emitted coordinate is finite in both cases (an SVG `points="NaN,NaN"`
    // attribute blanks the whole track rather than erroring).
    const cases: Array<[string, number, boolean]> = [
      ['nominal 95.2', 95.2, true],
      ['short 92.4', 92.4, true],
      ['zero', 0, false],
      ['NaN', Number.NaN, false],
      ['negative', -95.2, false],
    ];
    for (const [label, period, shouldSample] of cases) {
      const points = buildGroundTrackPolylinePoints(
        orbitState({ orbitalPeriodMin: period, longitudeDeg: SANTIAGO_LON_0_360 }),
        null,
      );
      if (shouldSample) {
        expect(points.length, `${label} must still sample a real track`).toBeGreaterThan(0);
      } else {
        // The non-empty assertion that used to live here, inverted: a period that cannot
        // describe an orbit must not yield geometry at all.
        expect(points, `${label} must not fabricate a ground track`).toBe('');
      }
      for (const token of points.split(' ').filter(Boolean)) {
        for (const coord of token.split(',')) {
          expect(Number.isFinite(Number(coord)), `${label} emitted "${token}"`).toBe(true);
        }
      }
    }
  });
  it('a state frame with NO spacecraftModel falls back instead of throwing', () => {
    // The `m.tleLine1` read sat OUTSIDE the try/catch, so a frame missing its model
    // metadata threw out of a render-phase useMemo and blanked the whole panel
    // instead of using the sine fallback this function already carries.
    const state = { ...orbitState() } as Record<string, unknown>;
    delete state.spacecraftModel;
    let points = '';
    expect(() => {
      points = buildGroundTrackPolylinePoints(state as unknown as SatelliteState, null);
    }).not.toThrow();
    expect(points.length).toBeGreaterThan(0);
    expect(points.split(' ').length).toBe(46);
  });

  it('a non-finite longitude degrades to finite geometry rather than NaN', () => {
    // NaN in an SVG attribute blanks the entire track, so the wrapper pins a finite
    // substitute instead of propagating it.
    expect(Number.isFinite(projectLongitudeX(Number.NaN))).toBe(true);
    expect(Number.isFinite(projectLongitudeX(Number.POSITIVE_INFINITY))).toBe(true);
  });

  it('rejects a zero/NON-POSITIVE period instead of silently adopting a nominal orbit', () => {
    // PERIOD-ZERO (audit) — the `orbitalPeriodMin` fallback at `groundTrackPolyline.ts:81`
    // was `state.orbitalPeriodMin || 95.2`. That `||` treats a legit-looking 0 the same as
    // a corrupt NaN, and the degenerate-period tests above CANNOT see it: `||` substitutes
    // 95.2 BEFORE the divide, so `period = 0` emits a clean, finite, plausible 95.2-minute
    // track — byte-identical to the real 95.2 case. It is the same falsy-vs-absent class as
    // the `windowS || 60` and `altitudeKm || 550` defects already fixed in this repo, and
    // it is INVISIBLE to a "no NaN" assertion by construction.
    //
    // RED INPUT: period = 0. The fallback divides by `orbitalPeriodMin * 60`, so with the
    // falsy zero replaced by a numeric guard, `0 / 0` = NaN reaches `Math.asin` and every
    // emitted y-coordinate is NaN — which is then caught by the SAME finiteness contract the
    // neighbouring test already asserts. Post-fix the loop skips the un-sampleable instant
    // and returns only finite points.
    //
    // What is pinned: a non-positive period must not yield geometry that is
    // indistinguishable from a real 95.2-minute orbit. Either it degrades to finite
    // points, or it produces nothing — what it must never do is fabricate a track.
    const zeroPeriod = buildGroundTrackPolylinePoints(orbitState({ orbitalPeriodMin: 0 }), null);
    const nanPeriod = buildGroundTrackPolylinePoints(orbitState({ orbitalPeriodMin: Number.NaN }), null);
    const nominal = buildGroundTrackPolylinePoints(orbitState({ orbitalPeriodMin: 95.2 }), null);
    for (const [label, points] of [
      ['period=0', zeroPeriod],
      ['period=NaN', nanPeriod],
    ] as const) {
      for (const token of points.split(' ').filter(Boolean)) {
        for (const coord of token.split(',')) {
          expect(Number.isFinite(Number(coord)), `${label} emitted "${token}"`).toBe(true);
        }
      }
    }
    // THE LOAD-BEARING ASSERTION: `|| 95.2` makes these byte-identical to the nominal
    // orbit — a fabricated measurement that no orbit produced. Zero and NaN must not
    // both masquerade as the 95.2-minute track.
    expect(zeroPeriod).not.toBe(nominal);
    expect(nanPeriod).not.toBe(nominal);
  });

  it('GT-02: a state with a finite period but NaN longitude draws NO track', () => {
    // GT-02 (senior ground-track review): `projectLongitudeX(NaN)` substitutes
    // x = 50 (the prime meridian), so a state that kept a finite period and
    // inclination but LOST its longitude fix drew a fabricated vertical track
    // at 0° longitude across the full latitude span — while the coordinate
    // badge beside it printed "LNG: NO DATA". That is the same invented-
    // measurement class as the PERIOD-ZERO `|| 95.2` fallback above: geometry
    // no telemetry ever produced, indistinguishable on screen from a real
    // 0°-meridian pass. A state with no longitude has no ground track; the
    // honest answer is the empty polyline the component already renders as
    // "no track".
    const nanLon = buildGroundTrackPolylinePoints(
      orbitState({ longitudeDeg: Number.NaN }),
      null,
    );
    expect(nanLon, 'a NaN longitude must not fabricate a 0°-meridian track').toBe('');
    // The finite CONTROL: a real fix still renders a track, so a fix that
    // simply returned '' for everything cannot pass this test vacuously.
    const control = buildGroundTrackPolylinePoints(
      orbitState({ longitudeDeg: 13.5 }),
      null,
    );
    expect(control.length).toBeGreaterThan(0);
    expect(control.split(' ').length).toBe(46);
  });

  it('honours a real, small positive period rather than overwriting it with a default', () => {
    // The other half of the falsy-vs-absent fix, and the guard against over-correcting:
    // a genuine 92.4-minute orbit must still drive the geometry. A fix that rejected
    // "small" periods, or that kept `||` for anything non-NaN, would pin this.
    const fast = buildGroundTrackPolylinePoints(orbitState({ orbitalPeriodMin: 92.4 }), null);
    const slower = buildGroundTrackPolylinePoints(orbitState({ orbitalPeriodMin: 98.0 }), null);
    expect(fast).not.toBe(slower);
    expect(fast).not.toBe(buildGroundTrackPolylinePoints(orbitState({ orbitalPeriodMin: 95.2 }), null));
  });
});

describe('splitPolylineAtAntimeridian — no spurious full-width streak', () => {
  /** Two points either side of the date line, plus one continuing the first side. */
  const crossing = '99.0,30 2.5,31 6.0,32';

  it('breaks the run at the wrap so the map does not streak across the planet', () => {
    // Pre-fix this was ONE polyline: SVG joins (99,30) → (2.5,31) with a straight
    // segment, drawing the satellite crossing the whole map in 2 minutes.
    // (The leading `99.0,30` is a lone sample on its own side of the wrap and is
    // dropped — see the degenerate-run test below; a 1-point run draws nothing.)
    expect(splitPolylineAtAntimeridian(crossing)).toEqual(['2.5,31 6.0,32']);
  });

  it('leaves an ordinary non-wrapping track as a single run', () => {
    const straight = '20.0,30 22.5,31 25.0,32';
    expect(splitPolylineAtAntimeridian(straight)).toEqual([straight]);
  });

  it('drops degenerate runs a dashed stroke could not draw anyway', () => {
    expect(splitPolylineAtAntimeridian('')).toEqual([]);
    expect(splitPolylineAtAntimeridian('50.0,30')).toEqual([]);
    expect(splitPolylineAtAntimeridian('99,1 1,2 50,3')).toEqual(['1,2 50,3']); // leading singleton
  });

  it('never merges runs a sweep can actually produce', () => {
    // Execute the real builder across two turns and assert every emitted run stays
    // inside the map — the rendered output, not just the pure splitter.
    for (let lon = 0; lon < 360; lon += 11) {
      const runs = splitPolylineAtAntimeridian(
        buildGroundTrackPolylinePoints(orbitState({ longitudeDeg: lon }), null),
      );
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) {
        for (const x of xs(run)) {
          expect(x, `start lon ${lon}: run point x=${x}`).toBeGreaterThanOrEqual(0);
          expect(x, `start lon ${lon}: run point x=${x}`).toBeLessThanOrEqual(100);
        }
      }
    }
  });
});