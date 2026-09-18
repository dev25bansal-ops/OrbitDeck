/**
 * FEAT-18 — Ground-track latitude for a circular orbit, shared by the
 * OrbitGroundTrackMap fallback path and unit tests. For a circular orbit
 * inclined at i, the sub-satellite latitude is lat = asin(sin(i) * sin(orbitPhase)),
 * bounded within ±90° (±min(i, 180°−i)) and phased by the actual orbital period. The prior
 * sin(t * 0.0011) * inc model exceeded ±90° for inclinations above 90° (e.g.
 * 97.4° SSO) and implied a fixed ~95-minute period regardless of orbitalPeriodMin.
 */
export function groundTrackLatitudeDeg(
  timeSec: number,
  inclinationDeg: number,
  orbitalPeriodMin: number
): number {
  const incRad = (inclinationDeg * Math.PI) / 180;
  const orbitPhase = (2 * Math.PI * timeSec) / (orbitalPeriodMin * 60);
  return (Math.asin(Math.sin(incRad) * Math.sin(orbitPhase)) * 180) / Math.PI;
}
