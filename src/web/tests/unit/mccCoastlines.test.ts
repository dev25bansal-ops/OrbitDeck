/**
 * D18: MCC coastlines data test depth.
 * Covers registry completeness, coordinate validity, closed-outline invariant,
 * vertex budget, and group name uniqueness.
 */
import { describe, it, expect } from 'vitest';
import { COASTLINE_GROUPS, type CoastlineGroup } from '../../src/data/mccCoastlines';

describe('D18: COASTLINE_GROUPS registry', () => {
  it('contains at least 6 continent/island groups', () => {
    expect(COASTLINE_GROUPS.length).toBeGreaterThanOrEqual(6);
  });

  it('every group has a non-empty name', () => {
    for (const g of COASTLINE_GROUPS) {
      expect(typeof g.name).toBe('string');
      expect(g.name.length).toBeGreaterThan(0);
    }
  });

  it('every group has a path with at least 4 vertices', () => {
    for (const g of COASTLINE_GROUPS) {
      expect(Array.isArray(g.path)).toBe(true);
      expect(g.path.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('all group names are unique', () => {
    const names = COASTLINE_GROUPS.map((g) => g.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('D18: coordinate validity', () => {
  it('all vertices are [lon, lat] pairs (length 2)', () => {
    for (const g of COASTLINE_GROUPS) {
      for (const v of g.path) {
        expect(v).toHaveLength(2);
      }
    }
  });

  it('all coordinates are finite numbers', () => {
    for (const g of COASTLINE_GROUPS) {
      for (const [lon, lat] of g.path) {
        expect(Number.isFinite(lon)).toBe(true);
        expect(Number.isFinite(lat)).toBe(true);
      }
    }
  });

  it('longitudes are within [-180, 180]', () => {
    for (const g of COASTLINE_GROUPS) {
      for (const [lon] of g.path) {
        expect(lon).toBeGreaterThanOrEqual(-180);
        expect(lon).toBeLessThanOrEqual(180);
      }
    }
  });

  it('latitudes are within [-90, 90]', () => {
    for (const g of COASTLINE_GROUPS) {
      for (const [, lat] of g.path) {
        expect(lat).toBeGreaterThanOrEqual(-90);
        expect(lat).toBeLessThanOrEqual(90);
      }
    }
  });
});

describe('D18: closed-outline invariant', () => {
  it('closed landmass groups repeat first vertex as last', () => {
    // Groups that are closed outlines (continents, islands) should have
    // first === last. Antarctica is a special band case.
    const closedGroups = COASTLINE_GROUPS.filter((g) => g.name !== 'Antarctica');
    for (const g of closedGroups) {
      const first = g.path[0];
      const last = g.path[g.path.length - 1];
      expect(first, `${g.name} should be closed`).toEqual(last);
    }
  });
});

describe('D18: vertex budget', () => {
  it('total vertices across all groups <= 350 (wall budget)', () => {
    const total = COASTLINE_GROUPS.reduce((sum, g) => sum + g.path.length, 0);
    expect(total).toBeLessThanOrEqual(350);
  });

  it('total vertices is at least 200 (meaningful coverage)', () => {
    const total = COASTLINE_GROUPS.reduce((sum, g) => sum + g.path.length, 0);
    expect(total).toBeGreaterThanOrEqual(200);
  });
});

describe('D18: geographic sanity', () => {
  it('includes Africa, Eurasia, and Americas groups', () => {
    const names = COASTLINE_GROUPS.map((g) => g.name);
    expect(names).toContain('Africa');
    expect(names).toContain('Eurasia');
    // Americas may be split into North/South
    const hasAmericas = names.some((n) => /ameri/i.test(n));
    expect(hasAmericas).toBe(true);
  });

  it('Africa centroid is in the eastern hemisphere (lon > -20)', () => {
    const africa = COASTLINE_GROUPS.find((g) => g.name === 'Africa')!;
    const avgLon = africa.path.reduce((s, [lon]) => s + lon, 0) / africa.path.length;
    expect(avgLon).toBeGreaterThan(-20);
  });

  it('no group has a vertex count exceeding 85 (per-shape budget)', () => {
    for (const g of COASTLINE_GROUPS) {
      expect(g.path.length, `${g.name} too many vertices`).toBeLessThanOrEqual(85);
    }
  });
});
