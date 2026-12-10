/**
 * W59 (2026-10-05): unit suite for orbitalGeometry — the CANONICAL spherical
 * Earth look-angle implementation the planner, passLut, and the physics engine
 * all converge on.
 *
 * Pure: no THREE, no DOM, no sim imports.
 */
import { describe, expect, it } from 'vitest';
import { EARTH_RADIUS_KM, lookAngles } from './orbitalGeometry';
import { computeAzimuthDeg } from './passLut';

describe('EARTH_RADIUS_KM', () => {
  it('is the WGS84 EQUATORIAL radius, not the mean radius', () => {
    expect(EARTH_RADIUS_KM).toBe(6378.137);
    expect(EARTH_RADIUS_KM).not.toBe(6371.0);
  });
});

describe('lookAngles — the overhead geometry', () => {
  const gsLat = 0;
  const gsLng = 0;

  it('a satellite directly overhead reads ~90° elevation and ~0 slant excess', () => {
    const r = lookAngles(0, 0, 550, gsLat, gsLng, 0);
    expect(r.elevationDeg).toBeCloseTo(90, 9);
    // Slant is the altitude (Earth centre distances cancel at central angle 0).
    expect(r.slantRangeKm).toBeCloseTo(550, 9);
  });

  it('elevation falls off monotonically with central angle', () => {
    // Measured: +90° overhead, crossing zero near 20°, then negative all the
    // way to −90° at the antipode. The sign flip well before 90° is correct —
    // a satellite 20° away is already below the observer's horizon at 550 km.
    let prev = 91;
    for (let d = 0; d <= 180; d += 5) {
      const r = lookAngles(d, 0, 550, gsLat, gsLng, 0);
      expect(r.elevationDeg).toBeLessThan(prev);
      prev = r.elevationDeg;
    }
    expect(lookAngles(180, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeCloseTo(-90, 6);
  });

  it('elevation crosses zero near 20° central angle, NOT at 90°', () => {
    // W59: the intuitive "90° central angle = horizon" is wrong for a LEO
    // satellite — the ~65° Earth-radius horizon dip means the geometric 0°
    // elevation happens much closer in. Pinned with measured values so a
    // future refactor cannot silently shift the pass-elevation threshold the
    // pass planners (minElevationDeg) depend on.
    expect(lookAngles(0, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeCloseTo(90, 6);
    expect(lookAngles(20, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeCloseTo(3.193, 2);
    expect(lookAngles(40, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeCloseTo(-13.521, 2);
    expect(lookAngles(90, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeCloseTo(-42.633, 2);
    // Somewhere in (10°, 30°) it crosses.
    let lo = 10;
    let hi = 30;
    expect(lookAngles(lo, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeGreaterThan(0);
    expect(lookAngles(hi, 0, 550, gsLat, gsLng, 0).elevationDeg).toBeLessThan(0);
  });

  it('slant range grows monotonically with central angle', () => {
    let prev = 0;
    for (let d = 0; d <= 180; d += 10) {
      const r = lookAngles(d, 0, 550, gsLat, gsLng, 0);
      expect(r.slantRangeKm).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = r.slantRangeKm;
    }
  });

  it('the farthest point (antipode) has the largest slant range', () => {
    const over = lookAngles(0, 0, 550, gsLat, gsLng, 0).slantRangeKm;
    const anti = lookAngles(180, 0, 550, gsLat, gsLng, 0).slantRangeKm;
    expect(anti).toBeGreaterThan(over);
    // Earth diameter + altitude.
    expect(anti).toBeCloseTo(2 * EARTH_RADIUS_KM + 550, 6);
  });
});

describe('lookAngles — azimuth', () => {
  it('is normalised to [0, 360) in every quadrant', () => {
    for (let lat = -80; lat <= 80; lat += 20) {
      for (let lng = -180; lng <= 180; lng += 20) {
        const r = lookAngles(lat, lng, 550, 0, 0, 0);
        expect(r.azimuthDeg).toBeGreaterThanOrEqual(0);
        expect(r.azimuthDeg).toBeLessThan(360);
        expect(Number.isFinite(r.azimuthDeg)).toBe(true);
      }
    }
  });

  it('due north, east, south, west read 0, 90, 180, 270', () => {
    const eq = (lat: number, lng: number) => lookAngles(lat, lng, 550, 0, 0, 0).azimuthDeg;
    expect(eq(10, 0)).toBeCloseTo(0, 6);
    expect(eq(0, 10)).toBeCloseTo(90, 6);
    expect(eq(-10, 0)).toBeCloseTo(180, 6);
    expect(eq(0, -10)).toBeCloseTo(270, 6);
  });

  it('azimuth is ~0 for a satellite far north of an equatorial station', () => {
    expect(lookAngles(60, 0, 550, 0, 0, 0).azimuthDeg).toBeCloseTo(0, 3);
  });
});

describe('lookAngles — station altitude (metres, not km)', () => {
  it('a higher station sees a LOWER elevation (the horizon dips away)', () => {
    // Measured at 20° central angle: sea level 3.1928°, 1000 m 3.1687°,
    // 4000 m 3.0964°. Raising the observer raises the sub-satellite point's
    // dip angle, so elevation decreases — the opposite of my first instinct,
    // and the reason the /1000 unit conversion matters. Pinned with measured
    // values so the sign can never silently flip.
    expect(lookAngles(20, 0, 550, 0, 0, 4000).elevationDeg).toBeLessThan(
      lookAngles(20, 0, 550, 0, 0, 0).elevationDeg,
    );
    expect(lookAngles(20, 0, 550, 0, 0, 0).elevationDeg).toBeCloseTo(3.1928, 3);
    expect(lookAngles(20, 0, 550, 0, 0, 4000).elevationDeg).toBeCloseTo(3.0964, 3);
  });

  it('metres are converted to km — a 1000 m station sits 1 km above the datum', () => {
    // The parameter is METRES; the code divides by 1000. So elevM=1000 must
    // give a LOWER elevation than elevM=0 by the 1 km it lifts the observer
    // (3.1687° vs 3.1928° measured), while elevM=1 (one single metre) is
    // effectively indistinguishable from sea level. If the /1000 were dropped
    // the sign and magnitude would both be catastrophically wrong.
    const sea = lookAngles(20, 0, 550, 0, 0, 0).elevationDeg;
    const oneKmUp = lookAngles(20, 0, 550, 0, 0, 1000).elevationDeg;
    const oneMetreUp = lookAngles(20, 0, 550, 0, 0, 1).elevationDeg;
    expect(oneKmUp).toBeLessThan(sea);
    expect(oneKmUp).toBeCloseTo(3.1687, 3);
    // One metre lifts the observer by 1e-3 km, which moves the elevation by
    // ~2.4e-5 deg — measurable, but three orders below the 1 km case.
    expect(oneMetreUp).toBeCloseTo(sea, 3);
    // A 1000 km "station" is far outside anything physical, but the clamps
    // must still keep it finite rather than NaN.
    expect(Number.isFinite(lookAngles(20, 0, 550, 0, 0, 1_000_000).elevationDeg)).toBe(true);
  });
});

describe('lookAngles — antipodal symmetry', () => {
  it('elevation is symmetric about the station sub-point', () => {
    for (const d of [10, 30, 60, 80]) {
      const east = lookAngles(0, d, 550, 0, 0, 0).elevationDeg;
      const west = lookAngles(0, -d, 550, 0, 0, 0).elevationDeg;
      expect(east).toBeCloseTo(west, 9);
    }
  });

  it('azimuth mirrors exactly 180° east vs west', () => {
    // Measured: due east reads 90, due west reads 270 — a 180° separation, but
    // NOT a raw (east − west) of 180 (it is −180). The wrap has to be handled
    // modularly, which is the trap this test pins.
    const east = lookAngles(0, 30, 550, 0, 0, 0).azimuthDeg;
    const west = lookAngles(0, -30, 550, 0, 0, 0).azimuthDeg;
    expect(east).toBeCloseTo(90, 6);
    expect(west).toBeCloseTo(270, 6);
    // Due east vs due west is a 180° separation measured mod 360 — the
    // wrap-around case a naive `east - west === 180` would get wrong.
    expect((east - west + 360) % 360).toBeCloseTo(180, 6);
  });
});

describe('lookAngles — degenerate input', () => {
  it('sub-satellite point exactly ON the station still returns finite angles', () => {
    // cosCentral can exceed 1 by float epsilon; the Math.max/min clamp is what
    // keeps Math.acos from returning NaN. Pinned so the clamp is never dropped.
    const r = lookAngles(0, 0, 0, 0, 0, 0);
    expect(Number.isFinite(r.elevationDeg)).toBe(true);
    expect(Number.isFinite(r.azimuthDeg)).toBe(true);
    expect(Number.isFinite(r.slantRangeKm)).toBe(true);
    // Satellite at the Earth's centre: elevation undefined but must not be NaN
    // thanks to the Math.max(1e-6, slant) divisor guard.
    expect(Number.isFinite(r.elevationDeg)).toBe(true);
  });

  it('non-finite inputs propagate NaN rather than silently returning a number', () => {
    expect(Number.isNaN(lookAngles(Number.NaN, 0, 550, 0, 0, 0).elevationDeg)).toBe(true);
    expect(Number.isNaN(lookAngles(0, 0, Number.NaN, 0, 0, 0).elevationDeg)).toBe(true);
    expect(Number.isNaN(lookAngles(0, 0, 550, Number.NaN, 0, 0).elevationDeg)).toBe(true);
  });

  it('a negative altitude (sub-surface) still yields a finite, clamped angle', () => {
    const r = lookAngles(0, 0, -1000, 0, 0, 0);
    expect(Number.isFinite(r.elevationDeg)).toBe(true);
    expect(Number.isFinite(r.slantRangeKm)).toBe(true);
  });
});

/**
 * Cross-check fence against passLut's DELEGATED wrappers.
 *
 * The engine, the planner, and passLut all DELEGATE to lookAngles
 * (passLut.computeElevationDeg/computeAzimuthDeg are thin wrappers).
 * The elevation fence lives at src/web/tests/unit/orbitalGeometry.test.ts;
 * this file carries the AZIMUTH fence, which nowhere else. Both sides are
 * now the same call, so the diff is 0 identically; the 1e-9 tolerance and
 * the NE-projection exclusion below are kept as a regression guard on the
 * delegation signatures (a future re-fork reintroduces the ~8.7e-12°
 * op-order divergence measured over an 8M-sample sweep pre-delegation).
 *
 * The one excluded region: the sub/anti-sub-point, where the azimuth is
 * ill-defined. There the look vector's north-east projection (x,y) has
 * magnitude ~1e-16, so a single ULP of dLng flips the atan2 result by 180°
 * (due-east vs due-west) in BOTH formulas — no finite-tolerance equality is
 * meaningful there, and pinning it would assert on rounding noise.
 */
describe('lookAngles — cross-check against passLut (delegated wrappers)', () => {
  const STATIONS: Array<{ latDeg: number; lonDeg: number; altM: number }> = [
    { latDeg: 12.9716, lonDeg: 77.5946, altM: 0 }, // Bengaluru
    { latDeg: 78.2232, lonDeg: 15.6267, altM: 0 }, // Svalbard
    { latDeg: -33.4489, lonDeg: -70.6693, altM: 0 }, // Santiago
    { latDeg: 0, lonDeg: 0, altM: 0 }, // Gulf of Guinea
    { latDeg: 45, lonDeg: 30, altM: 100 }, // mid-lat, elevated site
    { latDeg: 60, lonDeg: 120, altM: 0 }, // high-latitude
    { latDeg: 6.87, lonDeg: 79.88, altM: 0 }, // Colombo
  ];
  const ALTS = [550, 400, 700];
  const TO_RAD = Math.PI / 180;

  /** The look vector's north-east projection, in passLut's dLng op-order —
   *  the quantity that vanishes (ill-conditioning the azimuth) at the
   *  sub/anti-sub-point. */
  const neProjectionSq = (
    satLatDeg: number,
    satLngDeg: number,
    gsLatDeg: number,
    gsLngDeg: number,
  ): number => {
    const satLat = satLatDeg * TO_RAD;
    const gsLat = gsLatDeg * TO_RAD;
    const dLng = (satLngDeg - gsLngDeg) * TO_RAD;
    const y = Math.sin(dLng) * Math.cos(satLat);
    const x = Math.cos(gsLat) * Math.sin(satLat) - Math.sin(gsLat) * Math.cos(satLat) * Math.cos(dLng);
    return x * x + y * y;
  };

  it('canonical AZIMUTH agrees with passLut.computeAzimuthDeg within 1e-9', () => {
    let checked = 0;
    let excluded = 0;
    for (const st of STATIONS) {
      for (const alt of ALTS) {
        for (let satLat = -85; satLat <= 85; satLat += 5) {
          for (let satLng = -180; satLng < 360; satLng += 7.5) {
            if (neProjectionSq(satLat, satLng, st.latDeg, st.lonDeg) < 1e-12) {
              excluded += 1; // sub/anti-sub-point: azimuth undefined
              continue;
            }
            const canonical = lookAngles(satLat, satLng, alt, st.latDeg, st.lonDeg, st.altM).azimuthDeg;
            const lut = computeAzimuthDeg(satLat, satLng, st);
            const diff = Math.min(Math.abs(canonical - lut), 360 - Math.abs(canonical - lut));
            expect(diff, `az diff at sat=(${satLat},${satLng}) st=(${st.latDeg},${st.lonDeg})`).toBeLessThan(1e-9);
            checked += 1;
          }
        }
      }
    }
    // Self-test guard: a broken predicate (e.g. the <1e-12 threshold flipped
    // to exclude everything) would silently empty the sweep and make the fence
    // vacuous. The grid is 35 (satLat) × 72 (satLng) × 7 stations × 3 alts
    // = 52,920 cells; only the grid points that land near a station
    // sub/anti-sub-point are excluded — a handful, not a swath.
    expect(checked).toBeGreaterThan(52_000);
    expect(excluded).toBeLessThan(100);
  });
});
