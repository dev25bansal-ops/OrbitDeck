import { describe, it, expect } from 'vitest';
import {
  GROUND_STATIONS,
  getStation,
  listByAgency,
  networkFor,
  type GroundStation,
  type StationAgency,
  type StationRole,
  type NetworkPhase,
} from '../../src/data/groundStations';

/**
 * D06 — unit tests for the ground-station network registry (data module).
 *
 * `src/data/groundStations.ts` is a static, data-driven source of truth: the
 * `GROUND_STATIONS` array plus three pure selectors (`getStation`,
 * `listByAgency`, `networkFor`). It carries no per-tick / runtime state and no
 * footprint math (that lives in the 3D `GroundStationCones` helpers), so these
 * tests pin:
 *   (a) the registry's structural + geodetic invariants (completeness),
 *   (b) the agency / role classification the selectors resolve on,
 *   (c) the geometry implied by the published coordinates — horizon elevation
 *       gate, polar + global (antipodal) reach, and the DSN longitudinal spread.
 */

const DEG = Math.PI / 180;

// Closed-world enumerations (mirror the exported union types).
const ALL_ROLES: readonly StationRole[] = ['primary', 'istrac', 'dsn', 'leop', 'backup'];
const ALL_AGENCIES: readonly StationAgency[] = ['ISRO', 'NASA', 'ESA', 'private'];
const ALL_PHASES: readonly NetworkPhase[] = ['LEOP', 'NOMINAL', 'DEEP_SPACE'];

// The five ids physicsEngine.ts hard-codes; the registry header promises these
// stay identical and appear first.
const LEGACY_IDS = [
  'istrac-blr',
  'svalbard-norway',
  'kiruna-sweden',
  'port-blair',
  'santiago-chile',
] as const;

/** Great-circle central angle (degrees) between two lat/lon points. */
function centralAngleDeg(
  a: { latDeg: number; lonDeg: number },
  b: { latDeg: number; lonDeg: number },
): number {
  const dLat = (b.latDeg - a.latDeg) * DEG;
  const dLon = (b.lonDeg - a.lonDeg) * DEG;
  const lat1 = a.latDeg * DEG;
  const lat2 = b.latDeg * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(h)))) / DEG;
}

describe('GROUND_STATIONS — registry completeness', () => {
  it('is non-empty and every station carries all required, correctly-typed fields', () => {
    expect(GROUND_STATIONS.length).toBeGreaterThan(0);
    for (const s of GROUND_STATIONS) {
      expect(typeof s.id).toBe('string');
      expect(s.id.length).toBeGreaterThan(0);
      expect(typeof s.name).toBe('string');
      expect(s.name.length).toBeGreaterThan(0);
      expect(typeof s.shortCode).toBe('string');
      expect(s.shortCode.length).toBeGreaterThan(0);
      expect(ALL_AGENCIES).toContain(s.agency);
      expect(ALL_ROLES).toContain(s.role);
      expect(Number.isFinite(s.latDeg)).toBe(true);
      expect(Number.isFinite(s.lonDeg)).toBe(true);
      expect(Number.isFinite(s.altM)).toBe(true);
      expect(Number.isFinite(s.minElevationDeg)).toBe(true);
      expect(Array.isArray(s.antennas)).toBe(true);
      expect(s.antennas.length).toBeGreaterThan(0);
      for (const ant of s.antennas) expect(ant.trim().length).toBeGreaterThan(0);
    }
  });

  it('has unique ids and unique shortCodes, each shortCode <= 6 chars', () => {
    const ids = GROUND_STATIONS.map((s) => s.id);
    const codes = GROUND_STATIONS.map((s) => s.shortCode);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code.length).toBeLessThanOrEqual(6);
  });

  it('keeps every coordinate and site altitude inside physical bounds', () => {
    for (const s of GROUND_STATIONS) {
      expect(Math.abs(s.latDeg)).toBeLessThanOrEqual(90);
      expect(Math.abs(s.lonDeg)).toBeLessThanOrEqual(180);
      expect(s.altM).toBeGreaterThanOrEqual(0);
    }
  });

  it('preserves the five physicsEngine legacy ids, unchanged and first', () => {
    for (const id of LEGACY_IDS) expect(getStation(id)).toBeDefined();
    expect(GROUND_STATIONS.slice(0, LEGACY_IDS.length).map((s) => s.id)).toEqual([
      ...LEGACY_IDS,
    ]);
  });
});

describe('classification resolution (agency + role)', () => {
  it('every station resolves to a valid role and agency', () => {
    for (const s of GROUND_STATIONS) {
      expect(ALL_ROLES).toContain(s.role);
      expect(ALL_AGENCIES).toContain(s.agency);
    }
  });

  it('listByAgency partitions the registry exactly (no gaps, no overlap)', () => {
    const byAgency = ALL_AGENCIES.flatMap((a) => listByAgency(a));
    expect(byAgency.length).toBe(GROUND_STATIONS.length);
    expect(new Set(byAgency.map((s) => s.id)).size).toBe(GROUND_STATIONS.length);
  });

  it('listByAgency returns the documented members for a given agency', () => {
    expect(listByAgency('NASA').map((s) => s.id).sort()).toEqual([
      'canberra',
      'goldstone',
      'madrid',
    ]);
    expect(listByAgency('private').map((s) => s.id)).toEqual(['svalbard-norway']);
    // Every returned station really belongs to the requested agency.
    for (const s of listByAgency('ESA')) expect(s.agency).toBe('ESA');
  });
});

describe('footprint geometry + coverage implied by the coordinates', () => {
  it('gates every pass above the horizon (a 0° grazing target is never visible)', () => {
    // A usable tracking pass needs a strictly-positive, sub-zenith elevation
    // gate: 0° (exactly on the horizon) and 90° (straight up) are both excluded.
    for (const s of GROUND_STATIONS) {
      expect(s.minElevationDeg).toBeGreaterThan(0);
      expect(s.minElevationDeg).toBeLessThan(90);
    }
  });

  it('has genuine high-latitude (polar-pass) coverage', () => {
    const polar = GROUND_STATIONS.filter((s) => Math.abs(s.latDeg) >= 65);
    expect(polar.length).toBeGreaterThan(0);
    expect(polar.map((s) => s.id)).toContain('svalbard-norway');
  });

  it('spans both hemispheres and both longitude signs (global / antipodal reach)', () => {
    const lats = GROUND_STATIONS.map((s) => s.latDeg);
    const lons = GROUND_STATIONS.map((s) => s.lonDeg);
    expect(lats.some((v) => v > 0)).toBe(true);
    expect(lats.some((v) => v < 0)).toBe(true);
    expect(lons.some((v) => v > 0)).toBe(true);
    expect(lons.some((v) => v < 0)).toBe(true);
  });

  it('spaces the DSN trio far apart on the globe for continuous coverage', () => {
    const dsn = networkFor('DEEP_SPACE');
    expect(dsn.length).toBe(3);
    const pairs: Array<[GroundStation, GroundStation]> = [
      [dsn[0], dsn[1]],
      [dsn[1], dsn[2]],
      [dsn[0], dsn[2]],
    ];
    for (const [a, b] of pairs) {
      // Each pair is well separated (>= 60° central angle) — the point of the
      // ~120°-spaced DSN layout is that at least one complex always sees a
      // distant target.
      expect(centralAngleDeg(a, b)).toBeGreaterThan(60);
    }
  });
});

describe('getStation — lookup edge cases', () => {
  it('returns the exact registry object for a known id', () => {
    const blr = getStation('istrac-blr');
    expect(blr).toBeDefined();
    expect(blr).toBe(GROUND_STATIONS.find((s) => s.id === 'istrac-blr'));
    expect(blr!.agency).toBe('ISRO');
  });

  it('returns undefined for unknown, empty and wrong-case ids', () => {
    expect(getStation('does-not-exist')).toBeUndefined();
    expect(getStation('')).toBeUndefined();
    // Lookup is case-sensitive: the registry stores lowercase ids.
    expect(getStation('ISTRAC-BLR')).toBeUndefined();
  });
});

describe('networkFor — phase → station-set resolution', () => {
  it('DEEP_SPACE returns exactly the DSN trio', () => {
    expect(networkFor('DEEP_SPACE').map((s) => s.id).sort()).toEqual([
      'canberra',
      'goldstone',
      'madrid',
    ]);
  });

  it('LEOP returns the launch/acquisition chain (leop + primary + istrac)', () => {
    const net = networkFor('LEOP');
    expect(net.length).toBeGreaterThan(0);
    expect(net.every((s) => ['leop', 'primary', 'istrac'].includes(s.role))).toBe(true);
    // Explicitly excludes the DSN and pure-backup sites.
    expect(net.some((s) => s.role === 'dsn')).toBe(false);
    expect(net.some((s) => s.role === 'backup')).toBe(false);
    // And includes at least one of each expected role.
    expect(net.some((s) => s.role === 'leop')).toBe(true);
    expect(net.some((s) => s.role === 'primary')).toBe(true);
  });

  it('NOMINAL returns routine ops (primary + istrac + backup), never DSN/LEOP', () => {
    const net = networkFor('NOMINAL');
    expect(net.every((s) => ['primary', 'istrac', 'backup'].includes(s.role))).toBe(true);
    expect(net.some((s) => s.role === 'dsn')).toBe(false);
    expect(net.some((s) => s.role === 'leop')).toBe(false);
  });

  it('every phase yields a non-empty subset of the registry of live references', () => {
    for (const phase of ALL_PHASES) {
      const net = networkFor(phase);
      expect(net.length).toBeGreaterThan(0);
      for (const s of net) expect(getStation(s.id)).toBe(s);
    }
  });
});
