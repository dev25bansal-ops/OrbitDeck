/**
 * W59 regression suite: `OrbitPropagator` must never return a null/NaN where
 * its declared return type promises four `number`s.
 *
 * The bug: satellite.js does NOT throw on a malformed element set. It returns
 * a record carrying an `error` string, and `propagate` on it yields
 * `{position:{x:null,…}, velocity:{x:null,…}}`. The old guards
 * (`typeof positionEci === 'boolean'`, `!positionEci`) all passed, so
 * `propagate()` handed back `{latitudeDeg: null, longitudeDeg: NaN,
 * altitudeKm: null, velocityKmS: null}`.
 *
 * Why that mattered: physicsEngine.update() branches on `if (sgp4)`, and a
 * non-null object is truthy, so the engine wrote those values straight into
 * `state.latitudeDeg/longitudeDeg/altitudeKm/velocityKmS`. From there they
 * poisoned `groundTrackLatitudeDeg`, the SAA band test and `lookAngles`
 * (`Math.cos(NaN)` → NaN slant range), taking the whole ground track, every
 * ground-station look angle and the RF link budget to NaN.
 *
 * The contract these tests pin: a corrupt/unusable element set is REPORTED as
 * `null` (which every caller already handles by falling back), never as a
 * NaN-poisoned object.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { OrbitPropagator } from './orbitPropagator';

const VALID_TLE1 = '1 25544U 98067A   25238.50000000  .00016717  00000-0  30465-3 0  9996';
const VALID_TLE2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49180549 9991';
/** Structurally wrong: satellite.js parses it, sets `error`, and nulls the fields. */
const BAD_TLE1 = '1 25544U 98067A   24001.00000000  .00000000  00000-0  00000-0 0  999X';
const BAD_TLE2 = 'garbage';

describe('W59: OrbitPropagator rejects an unusable element set', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a malformed TLE yields null, not an object full of nulls', () => {
    const op = new OrbitPropagator(BAD_TLE1, BAD_TLE2);
    // The pre-fix return was
    //   {latitudeDeg: null, longitudeDeg: NaN, altitudeKm: null, velocityKmS: null}
    expect(op.propagate(new Date('2025-08-26T12:00:00Z'))).toBeNull();
  });

  it('every field of a SUCCESSFUL propagation is a finite number', () => {
    // The type promises `number`; null is not a number. This asserts the whole
    // object shape, so a future null can only enter by failing here.
    const op = new OrbitPropagator(VALID_TLE1, VALID_TLE2);
    const r = op.propagate(new Date('2025-08-26T12:00:00Z'));
    expect(r).not.toBeNull();
    for (const key of ['latitudeDeg', 'longitudeDeg', 'altitudeKm', 'velocityKmS'] as const) {
      expect(Number.isFinite(r![key])).toBe(true);
    }
  });

  it('the failure is reported with context, never swallowed silently', () => {
    // ISS-22 house rule: a degraded path must name the criterion it degraded on.
    new OrbitPropagator(BAD_TLE1, BAD_TLE2);
    expect(warn).toHaveBeenCalled();
    const text = warn.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
    expect(text).toMatch(/orbitPropagator/i);
    expect(text).toMatch(/unusable element set/i);
  });

  it('hasUsableTle reports the latched state for diagnostics', () => {
    expect(new OrbitPropagator(VALID_TLE1, VALID_TLE2).hasUsableTle).toBe(true);
    expect(new OrbitPropagator(BAD_TLE1, BAD_TLE2).hasUsableTle).toBe(false);
    expect(new OrbitPropagator().hasUsableTle).toBe(false);
  });

  it('setTle onto a corrupt pair poisons the propagator', () => {
    const op = new OrbitPropagator(VALID_TLE1, VALID_TLE2);
    expect(op.propagate(new Date('2025-08-26T12:00:00Z'))).not.toBeNull();
    op.setTle(BAD_TLE1, BAD_TLE2);
    expect(op.hasUsableTle).toBe(false);
    expect(op.propagate(new Date('2025-08-26T12:00:00Z'))).toBeNull();
  });

  it('a GOOD setTle after a corrupt one CLEARS the poison latch', () => {
    // Regression on my own fix: routing both entry points through setTle could
    // have left the latch stale, permanently disabling a repaired propagator.
    const op = new OrbitPropagator(BAD_TLE1, BAD_TLE2);
    expect(op.hasUsableTle).toBe(false);
    op.setTle(VALID_TLE1, VALID_TLE2);
    expect(op.hasUsableTle).toBe(true);
    expect(op.propagate(new Date('2025-08-26T12:00:00Z'))).not.toBeNull();
  });
});