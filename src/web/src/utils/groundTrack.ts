/**
 * FEAT-18 — Ground-track latitude for a circular orbit, shared by the
 * OrbitGroundTrackMap fallback path and unit tests. For a circular orbit
 * inclined at i, the sub-satellite latitude is lat = asin(sin(i) * sin(orbitPhase)),
 * bounded within ±90° (±min(i, 180°−i)) and phased by the actual orbital period. The prior
 * sin(t * 0.0011) * inc model exceeded ±90° for inclinations above 90° (e.g.
 * 97.4° SSO) and implied a fixed ~95-minute period regardless of orbitalPeriodMin.
 *
 * AUDIT P2: a NON-FINITE `timeSec`/`inclinationDeg`/`orbitalPeriodMin` is
 * still returned as a propagated value (NaN lat or a collapsed 0 phase) —
 * the W59 test pins that NaN propagation for downstream filtering, so this
 * function stays TOTAL and does not throw on a non-finite input. The one
 * case with NO downstream-filtering contract is an EXACT-ZERO
 * `orbitalPeriodMin`: it is finite, so it sailed past orbitPropagator's
 * "finite fields" checks and produced `2π·t / 0 = ±Infinity` phase and NaN
 * latitude, and unlike a NaN period (which physicsEngine's
 * `normalizeOrbitalPeriodMin` already replaces) a zero is seen as a real
 * measurement by every consumer — so fail fast here with a TypeError naming
 * the offending field and its value. A zero orbital period can never describe
 * an Earth-orbiting spacecraft (the engine's floor is 1 minute); the
 * caller's 95.2-minute substitute must happen there, where it is already
 * implemented, not disguised as a number here.
 */
export function groundTrackLatitudeDeg(
  timeSec: number,
  inclinationDeg: number,
  orbitalPeriodMin: number
): number {
  if (typeof orbitalPeriodMin !== 'number' || orbitalPeriodMin === 0) {
    throw new TypeError(
      `groundTrackLatitudeDeg: orbitalPeriodMin must be a non-zero period in minutes, got ${String(orbitalPeriodMin)}`,
    );
  }
  const incRad = (inclinationDeg * Math.PI) / 180;
  const orbitPhase = (2 * Math.PI * timeSec) / (orbitalPeriodMin * 60);
  return (Math.asin(Math.sin(incRad) * Math.sin(orbitPhase)) * 180) / Math.PI;
}
