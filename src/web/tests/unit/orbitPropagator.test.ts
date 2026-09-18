import { describe, it, expect } from 'vitest';
import { OrbitPropagator } from '../../src/sim/orbitPropagator';

// Sample ISS TLE (valid 2025-08-26 epoch from CelesTrak)
const TLE1 = '1 25544U 98067A   25238.50000000  .00016717  00000-0  10270-3 0  9991';
const TLE2 = '2 25544  51.6400  45.0000 0004000  90.0000 270.0000 15.50000000 12345';

describe('OrbitPropagator SGP4 (I2 fix)', () => {
  it('propagates to plausible lat/lng/alt', () => {
    const p = new OrbitPropagator(TLE1, TLE2);
    const res = p.propagate(new Date('2025-08-26T12:00:00Z'));
    expect(res).not.toBeNull();
    if (res) {
      expect(res.latitudeDeg).toBeGreaterThan(-90);
      expect(res.latitudeDeg).toBeLessThan(90);
      expect(res.longitudeDeg).toBeGreaterThanOrEqual(0);
      expect(res.longitudeDeg).toBeLessThan(360);
      expect(res.altitudeKm).toBeGreaterThan(380);
      expect(res.altitudeKm).toBeLessThan(500);
      expect(res.velocityKmS).toBeGreaterThan(7.0);
      expect(res.velocityKmS).toBeLessThan(8.0);
    }
  });

  it('returns null without TLE', () => {
    const p = new OrbitPropagator();
    expect(p.propagate(new Date())).toBeNull();
  });

  it('setTle updates propagation', () => {
    const p = new OrbitPropagator();
    p.setTle(TLE1, TLE2);
    expect(p.propagate(new Date('2025-08-26T00:00:00Z'))).not.toBeNull();
  });
});
