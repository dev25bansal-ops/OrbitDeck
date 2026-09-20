/**
 * D25: groundTrack test depth.
 * Covers groundTrackLatitudeDeg: bounds, period, equatorial/polar/SSO cases,
 * symmetry, and edge inputs.
 */
import { describe, it, expect } from 'vitest';
import { groundTrackLatitudeDeg } from '../../src/utils/groundTrack';

describe('D25: groundTrackLatitudeDeg bounds', () => {
  it('returns 0 at time=0 (orbit phase = 0)', () => {
    expect(groundTrackLatitudeDeg(0, 97.4, 95.2)).toBeCloseTo(0, 5);
  });

  it('stays within ±90° for all inclinations', () => {
    for (const inc of [0, 28.5, 51.6, 81, 90, 97.4, 120, 180]) {
      for (let t = 0; t < 20000; t += 137) {
        const lat = groundTrackLatitudeDeg(t, inc, 95.2);
        expect(lat).toBeGreaterThanOrEqual(-90);
        expect(lat).toBeLessThanOrEqual(90);
      }
    }
  });

  it('SSO (97.4°) stays bounded (the old sin model exceeded ±90)', () => {
    for (let t = 0; t < 100000; t += 997) {
      const lat = groundTrackLatitudeDeg(t, 97.4, 95.2);
      expect(Math.abs(lat)).toBeLessThanOrEqual(90);
    }
  });
});

describe('D25: equatorial orbit', () => {
  it('inclination=0 always returns 0 latitude', () => {
    for (let t = 0; t < 10000; t += 500) {
      expect(groundTrackLatitudeDeg(t, 0, 95.2)).toBeCloseTo(0, 5);
    }
  });
});

describe('D25: polar orbit', () => {
  it('inclination=90 reaches ±90° at quarter-period', () => {
    const period = 95.2 * 60; // seconds
    const lat = groundTrackLatitudeDeg(period / 4, 90, 95.2);
    expect(lat).toBeCloseTo(90, 1);
  });

  it('completes a full oscillation per orbital period', () => {
    const period = 95.2 * 60;
    const start = groundTrackLatitudeDeg(0, 90, 95.2);
    const end = groundTrackLatitudeDeg(period, 90, 95.2);
    expect(end).toBeCloseTo(start, 5);
  });
});

describe('D25: period correctness', () => {
  it('returns to ~0 after one full orbital period', () => {
    const period = 92 * 60;
    expect(groundTrackLatitudeDeg(period, 51.6, 92)).toBeCloseTo(0, 3);
  });

  it('different periods produce different latitudes at same time', () => {
    const lat90 = groundTrackLatitudeDeg(3000, 51.6, 90);
    const lat120 = groundTrackLatitudeDeg(3000, 51.6, 120);
    expect(lat90).not.toBeCloseTo(lat120, 2);
  });
});

describe('D25: symmetry', () => {
  it('half-period point mirrors the quarter-period amplitude', () => {
    const period = 95.2 * 60;
    const q1 = groundTrackLatitudeDeg(period / 4, 28.5, 95.2);
    const q3 = groundTrackLatitudeDeg((3 * period) / 4, 28.5, 95.2);
    expect(q1).toBeCloseTo(-q3, 3);
  });

  it('max latitude equals the inclination (for i <= 90)', () => {
    const period = 95.2 * 60;
    const maxLat = groundTrackLatitudeDeg(period / 4, 51.6, 95.2);
    expect(maxLat).toBeCloseTo(51.6, 1);
  });
});

describe('D25: edge inputs', () => {
  it('handles very small time values', () => {
    const lat = groundTrackLatitudeDeg(0.001, 97.4, 95.2);
    expect(Math.abs(lat)).toBeLessThan(1);
  });

  it('handles large time values (many orbits)', () => {
    const lat = groundTrackLatitudeDeg(1e9, 97.4, 95.2);
    expect(lat).toBeGreaterThanOrEqual(-90);
    expect(lat).toBeLessThanOrEqual(90);
  });

  it('retrograde inclination (120°) stays bounded', () => {
    const lat = groundTrackLatitudeDeg(5000, 120, 100);
    expect(Math.abs(lat)).toBeLessThanOrEqual(90);
  });
});
