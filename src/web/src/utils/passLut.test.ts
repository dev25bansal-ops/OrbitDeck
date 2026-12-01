/**
 * M05a — passLut unit tests.
 *
 * Uses a synthetic 97.4° SSO circular ground track (latitude from the shared
 * groundTrack.ts model, longitude drifting at the nodal-minus-Earth-rotation
 * rate) sampled at 10 s over 24 h, plus a deterministic equatorial track for
 * the unreachable-threshold case. Pure math only — no SGP4, no DOM, no timers.
 */

import { describe, expect, it } from 'vitest';
import {
  computeElevationDeg,
  computePasses,
  DEFAULT_LEO_ALTITUDE_KM,
  type GroundTrackSample,
} from './passLut';
import { groundTrackLatitudeDeg } from './groundTrack';
import {
  GROUND_STATIONS,
  getStation,
  listByAgency,
  networkFor,
  type GroundStation,
} from '../data/groundStations';

const SSO_INC_DEG = 97.4;
const SSO_PERIOD_MIN = 95.2;
const SAMPLE_STEP_S = 10;
const TRACK_HOURS = 24;

/** Wrap longitude into [-180, 180). */
function wrapLon(lonDeg: number): number {
  return ((lonDeg + 180) % 360 + 360) % 360 - 180;
}

/** Synthetic sun-synchronous ground track: lat from groundTrack.ts,
 *  lon drifting west by (orbital rate − Earth rotation rate). */
function makeSsoTrack(): GroundTrackSample[] {
  const t0 = Date.UTC(2026, 8, 18, 0, 0, 0);
  const driftDegPerSec =
    360 / (SSO_PERIOD_MIN * 60) - 360 / 86400;
  const pts: GroundTrackSample[] = [];
  const n = (TRACK_HOURS * 3600) / SAMPLE_STEP_S;
  for (let k = 0; k <= n; k++) {
    const tSec = k * SAMPLE_STEP_S;
    pts.push({
      tMs: t0 + tSec * 1000,
      latDeg: groundTrackLatitudeDeg(tSec, SSO_INC_DEG, SSO_PERIOD_MIN),
      lonDeg: wrapLon(80.5 + driftDegPerSec * tSec),
    });
  }
  return pts;
}

/** Deterministic equatorial track: latitude pinned to 0°, lon sweeping. */
function makeEquatorialTrack(): GroundTrackSample[] {
  const t0 = Date.UTC(2026, 8, 18, 0, 0, 0);
  const driftDegPerSec = 360 / (SSO_PERIOD_MIN * 60) - 360 / 86400;
  const pts: GroundTrackSample[] = [];
  const n = (6 * 3600) / SAMPLE_STEP_S; // 6 h is plenty
  for (let k = 0; k <= n; k++) {
    const tSec = k * SAMPLE_STEP_S;
    pts.push({ tMs: t0 + tSec * 1000, latDeg: 0, lonDeg: wrapLon(driftDegPerSec * tSec) });
  }
  return pts;
}

function stationAt(id: string, latDeg: number, lonDeg: number, minElevationDeg = 5): GroundStation {
  return {
    id,
    name: id,
    shortCode: id.slice(0, 5).toUpperCase(),
    agency: 'ISRO',
    latDeg,
    lonDeg,
    altM: 0,
    minElevationDeg,
    antennas: ['S-Band 5m'],
    role: 'backup',
  };
}

const ssoTrack = makeSsoTrack();

describe('groundStations registry (M05a)', () => {
  it('keeps the five physicsEngine ids and coordinates EXACTLY', () => {
    const legacy: Record<string, [number, number]> = {
      'istrac-blr': [12.9716, 77.5946],
      'svalbard-norway': [78.2232, 15.6267],
      'kiruna-sweden': [67.8558, 20.2253],
      'port-blair': [11.6234, 92.7265],
      'santiago-chile': [-33.4489, -70.6693],
    };
    for (const [id, [lat, lon]] of Object.entries(legacy)) {
      const s = getStation(id);
      expect(s, `station ${id} must exist`).toBeDefined();
      expect(s!.latDeg).toBe(lat);
      expect(s!.lonDeg).toBe(lon);
    }
  });

  it('exposes helpers getStation / listByAgency / networkFor', () => {
    expect(getStation('nope')).toBeUndefined();
    expect(listByAgency('NASA').map((s) => s.id)).toEqual(
      expect.arrayContaining(['goldstone', 'madrid', 'canberra']),
    );
    const deep = networkFor('DEEP_SPACE');
    expect(deep).toHaveLength(3);
    expect(deep.every((s) => s.role === 'dsn')).toBe(true);
    expect(networkFor('LEOP').some((s) => s.id === 'sdsc-shar')).toBe(true);
    expect(networkFor('NOMINAL').some((s) => s.id === 'istrac-blr')).toBe(true);
    // ids unique across the registry
    expect(new Set(GROUND_STATIONS.map((s) => s.id)).size).toBe(GROUND_STATIONS.length);
  });
});

describe('computeElevationDeg', () => {
  it('is 90° at the sub-satellite point and falls off with distance', () => {
    const st = stationAt('eq-station', 0, 0);
    expect(computeElevationDeg(0, 0, st)).toBeCloseTo(90, 6);
    const near = computeElevationDeg(0, 1, st); // 1° central angle
    const far = computeElevationDeg(0, 5, st);
    expect(near).toBeLessThan(90);
    expect(far).toBeLessThan(near);
    // Geometric horizon for a 550 km orbit is acos(R/(R+h)) ≈ 23° central
    // angle; the 5° mask corresponds to ≈ 18.6°. 20° → still slightly above
    // the horizon, 25° → below it.
    expect(computeElevationDeg(0, 20, st)).toBeGreaterThan(0);
    expect(computeElevationDeg(0, 25, st)).toBeLessThan(0);
  });
});

describe('computePasses on synthetic 97.4° SSO track', () => {
  const blr = getStation('istrac-blr')!;
  const blrPasses = computePasses(ssoTrack, [blr]);

  it('detects passes over a known station', () => {
    expect(blrPasses.length).toBeGreaterThanOrEqual(1);
    for (const p of blrPasses) {
      expect(p.stationId).toBe('istrac-blr');
      expect(p.peakElevationDeg).toBeGreaterThan(blr.minElevationDeg);
    }
  });

  it('returns AOS/LOS monotonic, non-overlapping, duration-consistent rows', () => {
    const rows = computePasses(ssoTrack, [blr, getStation('port-blair')!, getStation('biak')!]);
    expect(rows.length).toBeGreaterThanOrEqual(blrPasses.length);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      expect(r.losMs).toBeGreaterThan(r.aosMs);
      expect(r.durationS).toBeCloseTo((r.losMs - r.aosMs) / 1000, 6);
      if (i > 0) expect(r.aosMs).toBeGreaterThanOrEqual(rows[i - 1].aosMs); // global sort
    }
    // per-station windows must not overlap
    const byStation = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = byStation.get(r.stationId) ?? [];
      list.push(r);
      byStation.set(r.stationId, list);
    }
    for (const list of byStation.values()) {
      for (let i = 1; i < list.length; i++) {
        expect(list[i].aosMs).toBeGreaterThanOrEqual(list[i - 1].losMs);
      }
    }
  });

  it('keeps LEO pass durations plausible (< 15 min at 550 km)', () => {
    const rows = computePasses(ssoTrack, [...GROUND_STATIONS], {
      altitudeKm: DEFAULT_LEO_ALTITUDE_KM,
    });
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const station = getStation(r.stationId)!;
      expect(r.durationS).toBeGreaterThan(0);
      if (Math.abs(station.latDeg) < 60) {
        // Classic mid-lat LEO pass: 5° mask at 550 km caps out near 12–13 min.
        expect(r.durationS).toBeLessThan(15 * 60);
      } else {
        // High-latitude stations (Kiruna 67.9°N, Svalbard 78.2°N) legitimately
        // dwell longer: the sub-satellite point's ground speed collapses near
        // the 82.6° turnaround of a 97.4° SSO track.
        expect(r.durationS).toBeLessThan(25 * 60);
      }
      expect(r.peakElevationDeg).toBeLessThanOrEqual(90);
      if (r.maxAzimuthDeg !== undefined) {
        expect(r.maxAzimuthDeg).toBeGreaterThanOrEqual(0);
        expect(r.maxAzimuthDeg).toBeLessThan(360);
      }
    }
  });

  it('produces no passes when the elevation threshold is unreachable', () => {
    // Equatorial track never comes within ~45° of a station at 45°N,
    // while the 5° mask needs the sub-satellite point within ~18.6°.
    const eqTrack = makeEquatorialTrack();
    const distant = stationAt('distant-45n', 45, 0, 5);
    expect(computePasses(eqTrack, [distant])).toEqual([]);
    // Sanity: the SAME track does produce passes for an on-track station.
    expect(computePasses(eqTrack, [stationAt('on-0n', 0, 30, 5)]).length).toBeGreaterThan(0);
  });

  it('handles empty and single-sample tracks', () => {
    expect(computePasses([], [blr])).toEqual([]);
    expect(computePasses([{ tMs: 0, latDeg: 12.9716, lonDeg: 77.5946 }], [blr])).toHaveLength(1);
  });

  it('A06 T2: keeps the degenerate single-sample pass with the losMs >= aosMs invariant', () => {
    // One visible sample: the pass opens at that sample and the track ends,
    // so LOS collapses onto AOS. Kept on purpose (documented invariant),
    // with durationS exactly 0 — never negative.
    const rows = computePasses([{ tMs: 123_456, latDeg: 12.9716, lonDeg: 77.5946 }], [blr]);
    expect(rows).toHaveLength(1);
    expect(rows[0].aosMs).toBe(123_456);
    expect(rows[0].losMs).toBeGreaterThanOrEqual(rows[0].aosMs);
    expect(rows[0].losMs).toBe(rows[0].aosMs);
    expect(rows[0].durationS).toBe(0);
    // And across the full SSO sweep the invariant holds for every row.
    for (const r of computePasses(ssoTrack, [...GROUND_STATIONS])) {
      expect(r.losMs).toBeGreaterThanOrEqual(r.aosMs);
      expect(r.durationS).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('computePasses — GT-01: edge-interpolated AOS/LOS at the elevation threshold', () => {
  // The defect (GT-01): AOS was the first VISIBLE sample and LOS the first
  // INVISIBLE sample, so both edges snapped outward to the sample grid and
  // every duration was an exact multiple of the step (120·k s at the shipped
  // 45-min span / 2-min step). The fix linearly interpolates the elevation
  // threshold crossing between the bracketing samples.
  //
  // Geometry: equatorial sub-satellite track (latitude pinned to 0°) drifting
  // west at the SSO rate, ±10 min around T0 in the shipped 2-min step. With a
  // station at 0°N/0°E and a 5° mask, the elevation is 90° at T0 and crosses
  // the mask between k=±3 (el ≈ 1.87°) and k=±2 (el ≈ 11.39°) on both sides,
  // so the true pass is ≈ 641 s — NOT a multiple of the 120 s step.
  const STEP_MS = 120_000; // the shipped default sample step (span 45 / step 2 min)
  const T0 = Date.UTC(2026, 8, 18, 0, 0, 0);
  const eqStation = stationAt('eq-origin', 0, 0, 5);
  const driftDegPerSec = 360 / (SSO_PERIOD_MIN * 60) - 360 / 86400;
  const track: GroundTrackSample[] = [];
  for (let k = -5; k <= 5; k++) {
    track.push({ tMs: T0 + k * STEP_MS, latDeg: 0, lonDeg: driftDegPerSec * k * 120 });
  }

  const els = track.map((s) => computeElevationDeg(s.latDeg, s.lonDeg, eqStation));
  const mask = eqStation.minElevationDeg;
  const firstVisible = els.findIndex((e) => e > mask);
  const lastVisible = els.reduce((acc, e, i) => (e > mask ? i : acc), -1);

  /** Linear chord elevation at `tMs` over the bracketing sample pair. */
  const chordElAt = (tMs: number): number => {
    let i = 0;
    while (i < track.length - 2 && track[i + 1]!.tMs <= tMs) i += 1;
    const a = track[i]!;
    const b = track[i + 1]!;
    const f = (tMs - a.tMs) / (b.tMs - a.tMs);
    const elA = els[i]!;
    const elB = els[i + 1]!;
    return elA + f * (elB - elA);
  };

  it('places AOS and LOS strictly inside their brackets, at the threshold', () => {
    // Geometry self-check: the track must bracket the mask on BOTH sides, or
    // the assertions below would be vacuous.
    expect(firstVisible, 'scan broken: the track must start below the mask').toBeGreaterThan(0);
    expect(lastVisible, 'scan broken: the track must end below the mask').toBeLessThan(
      track.length - 1,
    );

    const rows = computePasses(track, [eqStation]);
    expect(rows, 'the synthetic track must produce exactly one pass').toHaveLength(1);
    const pass = rows[0]!;

    // RED on the pre-fix code: AOS = first visible sample (k=-2) and LOS =
    // first invisible sample (k=+3) → duration exactly 5·120 000 ms = 600 s,
    // i.e. durationS % 120 === 0.
    expect(
      pass.durationS % (STEP_MS / 1000),
      'duration is an exact multiple of the sample step — AOS/LOS never left the sample grid (GT-01)',
    ).not.toBe(0);
    expect(pass.durationS).toBeCloseTo((pass.losMs - pass.aosMs) / 1000, 6);

    // Each edge sits strictly between its bracketing samples — not on either.
    const aosLo = track[firstVisible - 1]!.tMs; // last invisible before entry
    const aosHi = track[firstVisible]!.tMs; // first visible
    const losLo = track[lastVisible]!.tMs; // last visible
    const losHi = track[lastVisible + 1]!.tMs; // first invisible after exit
    expect(pass.aosMs).toBeGreaterThan(aosLo);
    expect(pass.aosMs).toBeLessThan(aosHi);
    expect(pass.losMs).toBeGreaterThan(losLo);
    expect(pass.losMs).toBeLessThan(losHi);

    // The reported edges sit ON the threshold: the chord elevation at each
    // reported time is the station mask, within a small epsilon.
    expect(chordElAt(pass.aosMs)).toBeCloseTo(mask, 1);
    expect(chordElAt(pass.losMs)).toBeCloseTo(mask, 1);

    // Symmetric geometry: the inbound and outbound crossing fractions are
    // mirror images, so they sum to 1 (this would fail if an edge were snapped
    // to either bracket endpoint).
    const aosF = (pass.aosMs - aosLo) / STEP_MS;
    const losF = (pass.losMs - losLo) / STEP_MS;
    expect(aosF).toBeGreaterThan(0);
    expect(aosF).toBeLessThan(1);
    expect(losF).toBeGreaterThan(0);
    expect(losF).toBeLessThan(1);
    expect(aosF + losF).toBeCloseTo(1, 3);
  });

  it('control: a pass already open at the track start keeps the first sample time as AOS', () => {
    // No invisible sample precedes the first visible one, so there is nothing
    // to interpolate against: AOS must keep the sample time EXACTLY (this
    // holds both before and after the fix — the true control).
    const openStart = track.slice(firstVisible);
    const rows = computePasses(openStart, [eqStation]);
    expect(rows).toHaveLength(1);
    expect(
      rows[0]!.aosMs,
      'AOS without a leading invisible sample must stay at the first sample',
    ).toBe(track[firstVisible]!.tMs);
    expect(rows[0]!.losMs).toBeGreaterThan(rows[0]!.aosMs);
  });
});

describe('groundStations DSN antenna inventory (A06 N4)', () => {
  it('names the real Deep Space Network dishes', () => {
    expect(getStation('goldstone')!.antennas).toEqual(['70m DSS-14', '34m HEF DSS-25']);
    expect(getStation('madrid')!.antennas).toEqual(['70m DSS-63', '34m BWG DSS-65']);
    expect(getStation('canberra')!.antennas).toEqual(['70m DSS-43', '34m BWG DSS-35/36']);
  });
});
