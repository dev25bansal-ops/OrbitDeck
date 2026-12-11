/**
 * DEFECT-2 / hardening: the FALLBACK orbit path — the one that runs when the
 * SGP4 element set is absent or latched unusable.
 *
 * This path is the safety net `orbitPropagator.ts` documents: a corrupt TLE
 * makes `propagate()` return `null`, and `update()` then falls through to the
 * analytic model below. Because every shipped `SPACECRAFT_MODELS` entry carries
 * a valid TLE, the fallback is UNEXERCISED by the default fleet — so a
 * regression in it would be invisible to every other suite in this folder.
 *
 * What these tests pin, each from a measured numeric failure:
 *  1. INCLINATION REACHES THE POSITION, not only the body rotation (the T3D-2
 *     class of defect: a 53° member whose inclination never left the XZ plane).
 *  2. The fallback's analytic latitude agrees, term by term, with the shared
 *     `groundTrackLatitudeDeg` the console's ground-track map also calls —
 *     two implementations of one physical law must not drift.
 *  3. A sub-floor / non-finite `orbitalPeriodMin` is normalized to the documented
 *     95.2-minute fallback period, so neither orbital position nor phase arithmetic
 *     can receive NaN, Infinity, zero, or a negative period.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';
import { SPACECRAFT_MODELS } from './spacecraftModels';
import { groundTrackLatitudeDeg } from '../utils/groundTrack';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
/** No TLE → `initPropagatorForModel` leaves orbitPropagator null → fallback model. */
const noTle = <T extends { tleLine1?: string; tleLine2?: string }>(m: T) => ({
  ...m,
  tleLine1: undefined,
  tleLine2: undefined,
});

let twin: SatelliteDigitalTwin;
const mk = (patch: Partial<typeof SPACECRAFT_MODELS[0]> = {}) => {
  const t = new SatelliteDigitalTwin(
    { ...noTle(SPACECRAFT_MODELS[0]), ...patch } as typeof SPACECRAFT_MODELS[0],
    { missionStartMs: MISSION_START_MS, enableLiveFeeds: false },
  );
  t.silent = true;
  return t;
};

beforeEach(() => { twin = mk(); });
afterEach(() => twin.destroy());

/** Latitude a fallback-driven twin reports after `seconds` of mission time. */
function fallbackLatitudeAt(inclinationDeg: number, seconds: number, periodMin = 95.2): number {
  twin.destroy();
  twin = mk({ inclinationDeg, orbitalPeriodMin: periodMin });
  const ticks = Math.round(seconds / 0.1);
  for (let i = 0; i < ticks; i++) twin.update(0.1);
  return twin.getState().latitudeDeg;
}

describe('fallback orbit model: inclination reaches the POSITION', () => {
  it('a 0° orbit stays on the equator', () => {
    // The discriminating property of i=0: sin(0)=0, so asin(0)=0 at EVERY phase.
    // A model that ignored inclination entirely and oscillated between the
    // poles would also have to produce a constant 0 here, so this is the lower
    // bound of the family…
    //
    // NB t=0 is excluded deliberately: at T+0 the twin still holds its SEEDED
    // nominal latitude (12.9716 deg, the Bengaluru downlink) because the
    // fallback first writes on the first update(). Asserting 0 at t=0 would be
    // asserting against the seed, not against the orbit model.
    for (const t of [0.1, 137.5, 1427.5, 5712.5]) {
      expect(fallbackLatitudeAt(0, t)).toBeCloseTo(0, 9);
    }
  });

  it('a 53° orbit sweeps the ground track and reaches its declared band', () => {
    // A06 MAJOR-2 regression class: the old `sin(t*0.0011) * inc` model
    // EXCEEDED ±90° at high inclination. For a circular orbit the latitude is
    // bounded by ±min(i, 180−i) = ±53°, so sampling the WHOLE orbit must show
    // a max near +53 and a min near −53, and never leave the band.
    const samples: number[] = [];
    twin.destroy();
    twin = mk({ inclinationDeg: 53 });
    // 95.2 min period → 5712 s per revolution. 1 Hz over one full revolution.
    for (let i = 0; i <= 5712; i++) {
      twin.update(1);
      samples.push(twin.getState().latitudeDeg);
    }
    const max = Math.max(...samples);
    const min = Math.min(...samples);
    expect(max).toBeGreaterThan(52.5);
    expect(max).toBeLessThanOrEqual(53);
    expect(min).toBeGreaterThanOrEqual(-53);
    expect(min).toBeLessThan(-52.5);
  });

  it('a 97.4° SSO orbit is bounded by 180−i = 82.6°, not by 97.4°', () => {
    // The retrograde case the A06 comment calls out: asin(sin i · sin u) peaks
    // at 180−i for i>90. A model that forgot the asin bound would report 97.4.
    const samples: number[] = [];
    twin.destroy();
    twin = mk({ inclinationDeg: 97.4 });
    for (let i = 0; i <= 5712; i++) {
      twin.update(1);
      samples.push(twin.getState().latitudeDeg);
    }
    const peak = Math.max(...samples.map(Math.abs));
    expect(peak).toBeLessThanOrEqual(82.6);
    expect(peak).toBeGreaterThan(82);
  });

  it('the fallback latitude equals the shared ground-track law term for term', { timeout: 90_000 }, () => {
    // Two implementations of one physical law (physicsEngine's call site and the
    // console map's `groundTrackLatitudeDeg`) must not drift. Compared against
    // the SHARED function, not against a golden this repo generated.
    // NOTE (ISS-22 class): each `fallbackLatitudeAt` call simulates the whole
    // mission at 10 Hz — 57,125 ticks for t=5712.5 — four inclinations per
    // run, ~290k `twin.update` calls total. The global 20s testTimeout reads
    // worker starvation under full-suite parallelism as a logic failure here,
    // so this simulation-heavy test carries its own explicit budget.
    for (const inc of [0, 30, 53, 97.4]) {
      for (const t of [0.1, 137.5, 1427.5, 5712.5]) {
        expect(
          fallbackLatitudeAt(inc, t),
          `inc=${inc} t=${t}: the twin's fallback latitude must equal the shared law`,
        ).toBeCloseTo(groundTrackLatitudeDeg(t, inc, 95.2), 9);
      }
    }
  });

  it('latitude is a function of INCLINATION, not only of time', { timeout: 60_000 }, () => {
    // The direct T3D-2 pin: two members differing ONLY in inclination must
    // report DIFFERENT positions at the same instant. An equal result means
    // inclination never reached the position.
    const at53 = fallbackLatitudeAt(53, 1427.5);
    const at97 = fallbackLatitudeAt(97.4, 1427.5);
    expect(at53).not.toBeCloseTo(at97, 6);
    // …and each must match its own analytic value, so the difference is real
    // physics rather than noise.
    expect(at53).toBeCloseTo(groundTrackLatitudeDeg(1427.5, 53, 95.2), 9);
    expect(at97).toBeCloseTo(groundTrackLatitudeDeg(1427.5, 97.4, 95.2), 9);
  });
});

describe('fallback orbit model: phase accumulator stays bounded over a long run', () => {
  it('mission time accumulates exactly and never drifts to non-finite', { timeout: 60_000 }, () => {
    // 20 000 ticks × 0.1 s = 2000 s. The accumulator is the input to the phase
    // modulo, so drift here compounds into the position for the whole run.
    twin.destroy();
    twin = mk();
    for (let i = 0; i < 20_000; i++) twin.update(0.1);
    const s = twin.getState();
    expect(s.missionTimeSeconds).toBeCloseTo(2000, 6);
    expect(Number.isFinite(s.missionTimeSeconds)).toBe(true);
    expect(Number.isFinite(s.latitudeDeg)).toBe(true);
    expect(Number.isFinite(s.longitudeDeg)).toBe(true);
  });

  // 60 s explicit budget, same class as the sibling 20k-tick test above: measured 11.3 s saturated vs 2.9 s idle, over the 10 s global.
  it('longitude stays inside [0, 360) however long the run', { timeout: 60_000 }, () => {
    twin.destroy();
    twin = mk();
    for (let i = 0; i < 20_000; i++) {
      twin.update(0.1);
      const lng = twin.getState().longitudeDeg;
      expect(lng).toBeGreaterThanOrEqual(0);
      expect(lng).toBeLessThan(360);
    }
  });

  it('attitude stays wrapped in (-180, 180] through a full manual-rate revolution', () => {
    // The documented bounded-accumulator contract for the ADCS angles. Manual
    // mode has no pointing authority, so the commanded rate integrates directly:
    // 1 °/s for 4000 s is 4000° of accumulated yaw. Unwrapped, `yawDeg` would
    // read 4000 — a number no attitude display can use.
    twin.destroy();
    twin = mk();
    twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'Manual' });
    twin.getStateRef().attitude.ratesDegS[2] = 1.0;
    for (let i = 0; i < 40_000; i++) twin.update(0.1); // 4000 s
    const yaw = twin.getState().attitude.yawDeg;
    expect(yaw).toBeGreaterThan(30);
    expect(yaw).toBeLessThan(180);
    expect(Number.isFinite(yaw)).toBe(true);
  });
});

describe('fallback orbit model: invalid periods normalize to the documented floor', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'normalizes orbitalPeriodMin=%s to a finite 95.2-minute fallback',
    (period) => {
      twin.destroy();
      twin = mk({ orbitalPeriodMin: period });
      const before = twin.getState();
      expect(before.orbitalPeriodMin).toBe(95.2);

      twin.update(0.1);
      const after = twin.getState();
      expect(after.orbitalPeriodMin).toBe(95.2);
      expect(Number.isFinite(after.latitudeDeg)).toBe(true);
      expect(Number.isFinite(after.longitudeDeg)).toBe(true);
      expect(Number.isFinite(after.attitude.rollDeg)).toBe(true);
      expect(after.missionTimeSeconds).toBeCloseTo(before.missionTimeSeconds + 0.1, 12);
    },
  );
});