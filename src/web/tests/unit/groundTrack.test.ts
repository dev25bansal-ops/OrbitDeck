import { describe, it, expect } from 'vitest';
import { groundTrackLatitudeDeg } from '../../src/utils/groundTrack';

// FEAT-18: fallback ground-track latitude model. The prior formula
// sin(t * 0.0011) * inclinationDeg exceeded ±90° for inclinations above 90°
// (e.g. 97.4° SSO) and hardcoded a ~95-minute period regardless of orbitalPeriodMin.
// The corrected model is lat = asin(sin(inc) * sin(2π·t / periodSec)).
describe('groundTrackLatitudeDeg (FEAT-18 fix)', () => {
  const SSO_INC = 97.4;
  const PERIOD_MIN = 95.2;
  const PERIOD_SEC = PERIOD_MIN * 60;

  function sampleMaxAbsLat(incDeg: number, periodMin: number): number {
    const periodSec = periodMin * 60;
    let maxAbs = 0;
    for (let step = 0; step <= 2000; step++) {
      const lat = groundTrackLatitudeDeg((step / 2000) * periodSec, incDeg, periodMin);
      maxAbs = Math.max(maxAbs, Math.abs(lat));
    }
    return maxAbs;
  }

  it('stays within ±90° over a full period for a 97.4° SSO inclination', () => {
    expect(sampleMaxAbsLat(SSO_INC, PERIOD_MIN)).toBeLessThanOrEqual(90);
  });

  it('is 0 at t = 0 (equator crossing)', () => {
    expect(groundTrackLatitudeDeg(0, SSO_INC, PERIOD_MIN)).toBe(0);
  });

  it('peaks at the orbit maximum latitude: inclination for 51.6°, 180°−i for retrograde 97.4°', () => {
    // asin(sin(inc)) gives the amplitude: i for i ≤ 90°, 180°−i for retrograde i > 90°
    // (a 97.4° SSO orbit never exceeds ±82.6° latitude — and never ±90°).
    expect(sampleMaxAbsLat(51.6, PERIOD_MIN)).toBeCloseTo(51.6, 5);
    expect(sampleMaxAbsLat(SSO_INC, PERIOD_MIN)).toBeCloseTo(180 - SSO_INC, 5);
  });

  it('phases by orbitalPeriodMin — quarter period reaches the inclination (110-min orbit)', () => {
    // With the old hardcoded 0.0011 rad/s rate (~95.2-min period) this fails for any
    // period other than 95.2 min: at a 110-min quarter period the old model lagged.
    const lat = groundTrackLatitudeDeg((110 * 60) / 4, 51.6, 110);
    expect(lat).toBeCloseTo(51.6, 5);
  });
});
