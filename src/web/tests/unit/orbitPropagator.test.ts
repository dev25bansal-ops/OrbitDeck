/**
 * D28: OrbitPropagator test depth.
 * Covers constructor, setTle, propagate (valid/null/bounds),
 * longitude normalization, and altitude plausibility.
 */
import { describe, it, expect } from 'vitest';
import { OrbitPropagator } from '../../src/sim/orbitPropagator';

// ISS ZARYA TLE (epoch 2025-08-26) — well-known reference
const TLE1 = '1 25544U 98067A   25238.50000000  .00016717  00000-0  30465-3 0  9996';
const TLE2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49180549 9991';

describe('D28: OrbitPropagator construction', () => {
  it('propagate returns null when no TLE is set', () => {
    const op = new OrbitPropagator();
    expect(op.propagate(new Date('2025-08-26T12:00:00Z'))).toBeNull();
  });

  it('constructor with valid TLE enables propagation', () => {
    const op = new OrbitPropagator(TLE1, TLE2);
    const result = op.propagate(new Date('2025-08-26T12:00:00Z'));
    expect(result).not.toBeNull();
  });
});

describe('D28: propagate output bounds', () => {
  const op = new OrbitPropagator(TLE1, TLE2);
  const result = op.propagate(new Date('2025-08-26T12:00:00Z'))!;

  it('latitude is within [-90, 90]', () => {
    expect(result.latitudeDeg).toBeGreaterThanOrEqual(-90);
    expect(result.latitudeDeg).toBeLessThanOrEqual(90);
  });

  it('longitude is within [0, 360)', () => {
    expect(result.longitudeDeg).toBeGreaterThanOrEqual(0);
    expect(result.longitudeDeg).toBeLessThan(360);
  });

  it('altitude is positive and LEO-range (200-500 km for ISS)', () => {
    expect(result.altitudeKm).toBeGreaterThan(200);
    expect(result.altitudeKm).toBeLessThan(500);
  });

  it('velocity is plausible LEO speed (7-8 km/s)', () => {
    expect(result.velocityKmS).toBeGreaterThan(7);
    expect(result.velocityKmS).toBeLessThan(8);
  });
});

describe('D28: setTle', () => {
  it('updates the propagator to a new orbit', () => {
    const op = new OrbitPropagator();
    expect(op.propagate(new Date())).toBeNull();
    op.setTle(TLE1, TLE2);
    const r = op.propagate(new Date('2025-08-26T12:00:00Z'));
    expect(r).not.toBeNull();
    expect(r!.altitudeKm).toBeGreaterThan(200);
  });
});

describe('D28: temporal continuity', () => {
  const op = new OrbitPropagator(TLE1, TLE2);

  it('consecutive seconds produce nearby positions', () => {
    const r1 = op.propagate(new Date('2025-08-26T12:00:00Z'))!;
    const r2 = op.propagate(new Date('2025-08-26T12:00:01Z'))!;
    // ISS moves ~7.6 km/s, so ~0.001° lat change per second
    expect(Math.abs(r1.latitudeDeg - r2.latitudeDeg)).toBeLessThan(0.1);
  });

  it('one full orbit returns to similar altitude band', () => {
    const periodMs = 92.9 * 60 * 1000; // ISS ~92.9 min in ms
    const base = new Date('2025-08-26T12:00:00Z').getTime();
    const r1 = op.propagate(new Date(base))!;
    const r2 = op.propagate(new Date(base + periodMs))!;
    // Rough check: same orbit means similar altitude band
    expect(Math.abs(r1.altitudeKm - r2.altitudeKm)).toBeLessThan(50);
  });
});

describe('D28: multiple time points', () => {
  const op = new OrbitPropagator(TLE1, TLE2);

  it('propagates correctly across a 24h span', () => {
    for (let h = 0; h < 24; h += 4) {
      const r = op.propagate(new Date(`2025-08-26T${String(h).padStart(2, '0')}:00:00Z`));
      expect(r).not.toBeNull();
      expect(Math.abs(r!.latitudeDeg)).toBeLessThanOrEqual(52); // ISS max lat ~51.6°
    }
  });
});
