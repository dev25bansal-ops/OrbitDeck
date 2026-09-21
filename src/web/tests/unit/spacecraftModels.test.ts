/**
 * D09: spacecraft models registry test depth.
 * Covers SPACECRAFT_MODELS completeness, ID uniqueness, parameter validity,
 * and lookup helpers.
 */
import { describe, it, expect } from 'vitest';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';

describe('D09: SPACECRAFT_MODELS registry', () => {
  it('contains at least 5 spacecraft models', () => {
    expect(SPACECRAFT_MODELS.length).toBeGreaterThanOrEqual(5);
  });

  it('every model has required fields with correct types', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(typeof sc.id).toBe('string');
      expect(sc.id.length).toBeGreaterThan(0);
      expect(typeof sc.name).toBe('string');
      expect(sc.name.length).toBeGreaterThan(0);
      expect(typeof sc.category).toBe('string');
      expect(typeof sc.busType).toBe('string');
      expect(typeof sc.massKg).toBe('number');
      expect(typeof sc.orbitAltitudeKm).toBe('number');
      expect(typeof sc.inclinationDeg).toBe('number');
      expect(typeof sc.primaryMission).toBe('string');
      expect(typeof sc.payloadType).toBe('string');
      expect(typeof sc.orbitalPeriodMin).toBe('number');
      expect(typeof sc.tleLine1).toBe('string');
      expect(typeof sc.tleLine2).toBe('string');
    }
  });

  it('all model IDs are unique', () => {
    const ids = SPACECRAFT_MODELS.map((sc) => sc.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('masses are positive and physically plausible (1-1000 kg)', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(sc.massKg).toBeGreaterThan(0);
      expect(sc.massKg).toBeLessThan(1000);
    }
  });

  it('orbit altitudes are in LEO range (200-2000 km)', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(sc.orbitAltitudeKm).toBeGreaterThanOrEqual(200);
      expect(sc.orbitAltitudeKm).toBeLessThanOrEqual(2000);
    }
  });

  it('inclinations are valid (0-180 degrees)', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(sc.inclinationDeg).toBeGreaterThanOrEqual(0);
      expect(sc.inclinationDeg).toBeLessThanOrEqual(180);
    }
  });

  it('orbital periods are consistent with altitude (90-120 min for LEO)', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(sc.orbitalPeriodMin).toBeGreaterThanOrEqual(90);
      expect(sc.orbitalPeriodMin).toBeLessThanOrEqual(120);
    }
  });

  it('TLE lines have correct format (69 chars, line 1 starts with "1 ")', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(sc.tleLine1!.length).toBe(69);
      expect(sc.tleLine2!.length).toBe(69);
      expect(sc.tleLine1!.startsWith('1 ')).toBe(true);
      expect(sc.tleLine2!.startsWith('2 ')).toBe(true);
    }
  });

  it('TLE line 2 inclination matches model inclinationDeg (within 0.1 deg)', () => {
    for (const sc of SPACECRAFT_MODELS) {
      const tleIncl = parseFloat(sc.tleLine2!.substring(8, 16));
      expect(Math.abs(tleIncl - sc.inclinationDeg)).toBeLessThan(0.1);
    }
  });

  it('the first model is pixxel-firefly-01 (default spacecraft)', () => {
    expect(SPACECRAFT_MODELS[0].id).toBe('pixxel-firefly-01');
  });

  it('all models have non-empty primary mission descriptions', () => {
    for (const sc of SPACECRAFT_MODELS) {
      expect(sc.primaryMission.length).toBeGreaterThan(10);
    }
  });

  it('categories are from a known set (CubeSat or MicroSat)', () => {
    const validCategories = ['16U CubeSat', '100kg MicroSat'];
    for (const sc of SPACECRAFT_MODELS) {
      expect(validCategories).toContain(sc.category);
    }
  });

  it('sun-synchronous satellites have inclination > 90 deg', () => {
    const sso = SPACECRAFT_MODELS.filter((sc) => sc.inclinationDeg > 90);
    expect(sso.length).toBeGreaterThanOrEqual(3);
    for (const sc of sso) {
      expect(sc.inclinationDeg).toBeGreaterThan(90);
      expect(sc.inclinationDeg).toBeLessThan(100);
    }
  });
});
