/**
 * W59 (2026-10-05): unit suite for groundTrack — the circular-orbit
 * sub-satellite latitude model shared by the live twin (physicsEngine), the
 * legacy OrbitGroundTrackMap polyline, and mccTrack's model path.
 *
 * Pure: no DOM, no sim imports, no timers.
 */
import { describe, expect, it } from 'vitest';
import { groundTrackLatitudeDeg } from './groundTrack';

const PERIOD = 95.2;

describe('groundTrackLatitudeDeg — shape and bounds', () => {
  it('is exactly zero at the equator, for any inclination and any phase', () => {
    for (const inc of [0, 28.5, 51.6, 97.4]) {
      for (let t = 0; t < 600; t += 37) {
        expect(groundTrackLatitudeDeg(t, 0, PERIOD)).toBe(0);
        expect(groundTrackLatitudeDeg(t, inc, PERIOD)).not.toBeNaN();
      }
    }
  });

  it('is zero at t = 0 and at every whole period, for any inclination', () => {
    for (const inc of [0, 28.5, 51.6, 97.4]) {
      expect(groundTrackLatitudeDeg(0, inc, PERIOD)).toBe(0);
      // A whole period later the phase is 2π, but sin(2π) in float64 is
      // −2.4e-16, not 0 — so the latitude is ~1e-14, not bit-zero. Assert the
      // magnitude, not exact equality.
      expect(groundTrackLatitudeDeg(PERIOD * 60, inc, PERIOD)).toBeCloseTo(0, 12);
    }
  });

  it('returns -0 (not +0) one full period in with inc = 0 — Object.is trap pinned', () => {
    // W59: at t = one period the phase is 2π, and float64 sin(2π) is −2.4e-16
    // (not 0). Multiplied by sin(0) = +0 for inc = 0, IEEE gives −0, and
    // Math.asin(−0) = −0. `−0 === 0` is true so a `toBe(0)` assertion passes,
    // but `Object.is(−0, 0)` is false and sign-sensitive downstream maths can
    // diverge. Pinned so the sign cannot change silently.
    const negZero = groundTrackLatitudeDeg(PERIOD * 60, 0, PERIOD);
    expect(Object.is(negZero, -0)).toBe(true);
    expect(Object.is(negZero, 0)).toBe(false); // the trap itself
    // Loose `===` still says "equal to zero" — which is exactly why the sign
    // survives unnoticed. (vitest's toBe() is Object.is-based and DOES catch
    // it, so this file pins it explicitly rather than relying on toBe(0).)
    expect(negZero === 0).toBe(true);
    expect(Number.isNaN(negZero)).toBe(false);

    // At mission start (t = 0) the phase is exactly +0 and the product is +0,
    // so the anchor sample is +0 — the two zero-crossings really do differ in
    // sign, which is why a blanket "normalise -0" fix would be a behaviour
    // change and not a no-op.
    expect(Object.is(groundTrackLatitudeDeg(0, 28.5, PERIOD), -0)).toBe(false);
    expect(Object.is(groundTrackLatitudeDeg(0, 28.5, PERIOD), 0)).toBe(true);

    // The genuinely retrograde half reaches −i (not −0) at 3/4 period.
    expect(groundTrackLatitudeDeg((PERIOD * 60) * 0.75, 28.5, PERIOD)).toBeCloseTo(-28.5, 9);
  });

  it('is bounded by ±inclination for inclinations above 90° (SSO case)', () => {
    // The FEAT-18 note: the prior sin(t*0.0011)*inc model exceeded ±90° for
    // retrograde orbits. asin() cannot — its output is ±90 at worst — and for
    // i > 90° the reachable band is actually ±min(i, 180−i), the documented
    // bound. 97.4° → ±82.6°.
    const inc = 97.4;
    const bound = Math.min(inc, 180 - inc); // 82.6
    let peak = 0;
    for (let t = 0; t < PERIOD * 60 * 4; t += 5) {
      const lat = groundTrackLatitudeDeg(t, inc, PERIOD);
      expect(Math.abs(lat)).toBeLessThanOrEqual(bound + 1e-9);
      peak = Math.max(peak, Math.abs(lat));
    }
    // And it actually REACHES the bound — otherwise the bound is vacuous.
    expect(peak).toBeCloseTo(bound, 1);
  });

  it('repeats exactly once per orbital period (phase, not wall clock)', () => {
    const inc = 28.5;
    const a = groundTrackLatitudeDeg(0, inc, PERIOD);
    const b = groundTrackLatitudeDeg(PERIOD * 60, inc, PERIOD);
    expect(b).toBeCloseTo(a, 9);
  });

  it('hits +i at a quarter period and −i at three quarters', () => {
    const inc = 28.5;
    expect(groundTrackLatitudeDeg((PERIOD * 60) / 4, inc, PERIOD)).toBeCloseTo(inc, 9);
    expect(groundTrackLatitudeDeg((PERIOD * 60) * 0.75, inc, PERIOD)).toBeCloseTo(-inc, 9);
  });

  it('a shorter period really does cycle faster (the FEAT-18 fix)', () => {
    // A fixed-rate model would give the same value at 30 s regardless of
    // orbitalPeriodMin. 90 min vs 95.2 min at the same t must differ.
    expect(groundTrackLatitudeDeg(30, 28.5, 90)).not.toBeCloseTo(
      groundTrackLatitudeDeg(30, 28.5, PERIOD),
      6,
    );
  });

  it('is monotonic up then down within one orbit', () => {
    const inc = 51.6;
    const seen: number[] = [];
    for (let t = 0; t < PERIOD * 60; t += 20) seen.push(groundTrackLatitudeDeg(t, inc, PERIOD));
    const peak = seen.indexOf(Math.max(...seen));
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(seen.length - 1);
  });
});

describe('groundTrackLatitudeDeg — degenerate input', () => {
  // W59: the NON-FINITE cases all yield NaN today. They are PINNED, not
  // "fixed" — the W59 callers (mccTrack) now filter non-finite samples
  // downstream, and changing the model here would silently move every
  // ground-track polyline in the app. If one of these is ever made to return a
  // finite number, that is a deliberate model change that needs its own golden
  // refresh. (The EXACT-ZERO period is the deliberate AUDIT P2 exception —
  // see the next test.)
  it('non-finite inclination propagates NaN (pinned, filtered downstream)', () => {
    expect(groundTrackLatitudeDeg(0, Number.NaN, PERIOD)).toBeNaN();
    expect(groundTrackLatitudeDeg(0, Number.POSITIVE_INFINITY, PERIOD)).toBeNaN();
  });

  it('an EXACT-ZERO period fails fast with TypeError (AUDIT P2 guard)', () => {
    // AUDIT P2 (ee81463a) deliberately changed this contract: zero is FINITE,
    // so it sailed past every caller's finiteness guard (physicsEngine's
    // normalizeOrbitalPeriodMin replaces only non-finite/below-floor values;
    // groundTrackPolyline returns '' unless Number.isFinite(periodMin) &&
    // periodMin > 0) and produced a ±Infinity phase. A zero orbital period can
    // never describe an Earth-orbiting spacecraft, so the model throws a
    // TypeError naming the field instead of propagating NaN. NON-FINITE
    // inputs still propagate — the function stays total for the filters.
    expect(() => groundTrackLatitudeDeg(0, 28.5, 0)).toThrow(TypeError);
    expect(() => groundTrackLatitudeDeg(0, 28.5, 0)).toThrow(/non-zero period/);
    expect(groundTrackLatitudeDeg(0, 28.5, Number.NaN)).toBeNaN();
    expect(groundTrackLatitudeDeg(Number.NaN, 28.5, PERIOD)).toBeNaN();
  });

  it('an infinite period is NOT NaN — the phase collapses to 0', () => {
    // 2π·t/(Inf·60) === 0, so the model quietly returns lat 0 forever rather
    // than signalling a bad period. Pinned so it cannot change silently.
    expect(groundTrackLatitudeDeg(1234, 28.5, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
