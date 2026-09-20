/**
 * sunGeometry unit tests — the scene-lighting math that keeps the 3D twin's
 * Earth coherent with the physics engine's eclipse model.
 */
import { describe, it, expect } from 'vitest';
import {
  texUnitVector,
  solarBetaRad,
  solarDeclinationDeg,
  solarDeclinationDegFromDoy,
  subsolarLongitudeDeg,
  sceneLongitude,
  dayOfYear,
  GROUND_TRACK_DRIFT_DEG_PER_ORBIT,
  SOLAR_DRIFT_DEG_PER_HOUR,
} from './sunGeometry';

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);
const unitLen = (v: [number, number, number]) => Math.hypot(v[0], v[1], v[2]);

describe('texUnitVector — the empirically verified equirectangular convention', () => {
  it('maps (0°, 0°) — Gulf of Guinea — to +X (uv center → +X, verified against three.js)', () => {
    const [x, y, z] = texUnitVector(0, 0);
    close(x, 1); close(y, 0); close(z, 0);
  });
  it('maps the north pole to +Y', () => {
    const [x, y, z] = texUnitVector(90, 0);
    close(x, 0); close(y, 1); close(z, 0);
  });
  it('maps 90°E (Bay of Bengal) to −Z', () => {
    const [x, y, z] = texUnitVector(0, 90);
    close(x, 0); close(y, 0); close(z, -1);
  });
  it('maps 90°W to +Z', () => {
    const [x, y, z] = texUnitVector(0, -90);
    close(x, 0); close(y, 0); close(z, 1);
  });
  it('is a unit vector everywhere', () => {
    for (const lat of [-89, -45, 0, 13, 60, 89]) {
      for (const lon of [-180, -67, 0, 77.6, 120, 179]) {
        close(unitLen(texUnitVector(lat, lon)), 1, 1e-12);
      }
    }
  });
  it('puts Bengaluru (12.97N, 77.59E) in the +X/−Z quadrant, y>0', () => {
    const [x, y, z] = texUnitVector(12.9716, 77.5946);
    expect(x).toBeGreaterThan(0);
    expect(y).toBeGreaterThan(0);
    expect(z).toBeLessThan(0);
  });
});

describe('solar declination & beta', () => {
  it('is ~0 at the equinoxes (doy 81 and ~264)', () => {
    expect(Math.abs(solarDeclinationDegFromDoy(81))).toBeLessThan(0.01);
    expect(Math.abs(solarDeclinationDegFromDoy(264))).toBeLessThan(0.6);
  });
  it('reaches ±23.44° near the solstices', () => {
    close(solarDeclinationDegFromDoy(172), 23.44, 0.01);
    close(solarDeclinationDegFromDoy(355), -23.44, 0.05);
  });
  it('solarDeclinationDeg agrees with the doy form', () => {
    const now = Date.now();
    close(solarDeclinationDeg(now), solarDeclinationDegFromDoy(dayOfYear(now)));
  });
  it('beta: equatorial orbit at equinox is zero', () => {
    close(solarBetaRad(0, 81), 0);
  });
  it('beta: matches the engine formula for a 97.4° SSO at solstice', () => {
    const doy = 172;
    const delta = (solarDeclinationDegFromDoy(doy) * Math.PI) / 180;
    const inc = (97.4 * Math.PI) / 180;
    const ltan = (-22.5 * Math.PI) / 180;
    const expected = Math.asin(
      Math.cos(delta) * Math.sin(inc) * Math.sin(ltan) + Math.sin(delta) * Math.cos(inc),
    );
    close(solarBetaRad(97.4, doy), expected);
  });
  it('beta stays within ±90° for any input', () => {
    for (const inc of [0, 45, 97.4, 120, 180]) {
      for (const doy of [1, 81, 172, 265, 365]) {
        expect(Math.abs(solarBetaRad(inc, doy))).toBeLessThanOrEqual(Math.PI / 2 + 1e-12);
      }
    }
  });
});

describe('sub-solar longitude', () => {
  it('starts at the anchor (noon at mission start)', () => {
    close(subsolarLongitudeDeg(77.59, 0), 77.59);
  });
  it('drifts west 15° per hour of scene time', () => {
    close(subsolarLongitudeDeg(77.59, 3600), 77.59 + SOLAR_DRIFT_DEG_PER_HOUR);
  });
  it('completes ~360° of drift in one day', () => {
    const d = subsolarLongitudeDeg(0, 24 * 3600);
    close(d, -360);
  });
});

describe('scene clocks', () => {
  it('sceneLongitude advances east at the instantaneous sub-satellite rate', () => {
    const periodMin = 95.2;
    const afterOneOrbit = sceneLongitude(77.59, periodMin * 60, periodMin, 1);
    close(afterOneOrbit, 77.59 + 360 + GROUND_TRACK_DRIFT_DEG_PER_ORBIT);
  });
  it('sceneLongitude respects the compression factor', () => {
    const periodMin = 95.2;
    const at60x = sceneLongitude(77.59, periodMin, periodMin, 60); // 1 min × 60 = one orbit
    close(at60x, 77.59 + 360 + GROUND_TRACK_DRIFT_DEG_PER_ORBIT);
  });
});

describe('dayOfYear', () => {
  it('returns 1 on Jan 1 and 32 on Feb 1 (non-leap)', () => {
    expect(dayOfYear(new Date(2026, 0, 1).getTime())).toBe(1);
    expect(dayOfYear(new Date(2026, 1, 1).getTime())).toBe(32);
  });
});
