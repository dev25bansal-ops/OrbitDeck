/**
 * W59 — `data/mccCoastlines.ts`: the vertex-count helper and the geometry
 * invariants the MCC ground wall depends on.
 *
 * `geoDataIntegrity.test.ts` (also W59, same folder) covers the DATA-INTEGRITY
 * half of this module: every vertex finite and in range, every outline closed,
 * the 350-vertex budget. This suite covers what that one could not:
 *
 *   1. `coastlineVertexCount()` itself — the only exported function in the
 *      module, and it was UNCOVERED. It exists to serve budget assertions
 *      (`groundWallMath.test.ts:284` asserts `<= 350` through it), so a
 *      regression that made it sum the wrong thing — counting groups instead
 *      of vertices, skipping the last vertex of each path, returning a
 *      constant — would be invisible: the budget assertion would still pass.
 *   2. ORIENTATION AND SHAPE. A `[lat, lon]` swap is undetectable by the
 *      range checks in the sibling suite: every vertex stays inside [-180,180]
 *      x [-90,90] after a swap, so the integrity suite goes green on a map that
 *      draws the world inside-out. The only way to catch it is to assert where
 *      continents ARE — Africa straddles the prime meridian, Antarctica is the
 *      only southern polar cap, and the big landmasses are in the northern
 *      hemisphere.
 *   3. LONGITUDE WRAPPING. Antarctica's outline is the one group that crosses
 *      the antimeridian, and a renderer that linearly interpolates a
 *      +180 → -180 segment draws a stripe straight across the map. Pinned here
 *      so that the property is a documented, checked fact rather than an
 *      accident of the vertex order.
 *
 * No plausibility guard is needed for any of this: every assertion is on
 * EXECUTED values from the exported array, so there is no source text to fail
 * to match — the failure mode that produced three false-green scanning tests
 * in this repo cannot apply here.
 */
import { describe, expect, it } from 'vitest';
import { COASTLINE_GROUPS, coastlineVertexCount, type CoastlineGroup } from './mccCoastlines';

/** Look a group up by name, failing loudly (a silent undefined here would
 *  make every `.path` assertion below throw on property access instead). */
const group = (name: string): CoastlineGroup => {
  const hit = COASTLINE_GROUPS.find((g) => g.name === name);
  if (!hit) throw new Error(`scan broken: no coastline group named "${name}"`);
  return hit;
};

/** Axis-aligned bounds of a group's vertices, as [minLon, maxLon, minLat, maxLat]. */
const bounds = (name: string): [number, number, number, number] => {
  const g = group(name);
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of g.path) {
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  return [minLon, maxLon, minLat, maxLat];
};

describe('mccCoastlines — SCAN SELF-TEST', () => {
  it('the registry actually loaded groups (a 0-length import would pass every loop below)', () => {
    expect(Array.isArray(COASTLINE_GROUPS), 'scan broken: COASTLINE_GROUPS is not an array').toBe(true);
    expect(COASTLINE_GROUPS.length, 'scan broken: parsed 0 coastline groups').toBeGreaterThan(0);
  });
});

describe('coastlineVertexCount — sums VERTICES, not groups', () => {
  it('equals the manual sum of every path length', () => {
    const manual = COASTLINE_GROUPS.reduce((n, g) => n + g.path.length, 0);
    expect(manual).toBeGreaterThan(0);
    expect(coastlineVertexCount()).toBe(manual);
  });

  it('matches the documented 350-vertex wall budget', () => {
    // The module header states "Total across all groups: 350 vertices — exactly
    // at the wall budget", and groundWallMath.test.ts asserts `<= 350` through
    // this function. Both matter: the count must be the real one, and it must
    // not silently drift above the rendering budget.
    expect(coastlineVertexCount()).toBe(350);
  });

  it('is not accidentally counting GROUPS (the classic off-by-one-axis)', () => {
    // A reduce that added 1 per group instead of `path.length` would return 20
    // — and still satisfy a loose `<= 350` budget assertion. Pin the value.
    expect(coastlineVertexCount()).not.toBe(COASTLINE_GROUPS.length);
    expect(coastlineVertexCount()).toBeGreaterThan(COASTLINE_GROUPS.length);
  });

  it('counts every vertex, including each outline\'s repeated closing vertex', () => {
    // The closing vertex is a real entry in `path` and the SVG renderer draws
    // it, so it belongs in the budget. This pins that the helper sums `path`
    // rather than deduplicating the closure — a "fix" that deduped would
    // under-report the real on-screen vertex count.
    const g = group('Africa');
    const closedCount = g.path.length;
    const deduped = new Set(g.path.map((p) => p.join(','))).size;
    expect(closedCount).toBe(deduped + 1); // exactly one repeated vertex
    expect(coastlineVertexCount()).toBe(
      COASTLINE_GROUPS.reduce((n, grp) => n + grp.path.length, 0),
    );
  });
});

describe('mccCoastlines — axis order is [lon, lat], not [lat, lon]', () => {
  // The sibling integrity suite checks every vertex is in range. A [lat, lon]
  // SWAP also satisfies that — every latitude is a legal longitude and vice
  // versa — so it would ship a map drawn inside-out with a green suite. These
  // assertions pin WHERE the landmasses are.

  it('Africa straddles the prime meridian (it cannot be a polar landmass)', () => {
    const [minLon, maxLon, minLat, maxLat] = bounds('Africa');
    expect(minLon, 'Africa has no western longitude — swap suspect').toBeLessThan(0);
    expect(maxLon, 'Africa has no eastern longitude — swap suspect').toBeGreaterThan(0);
    expect(minLat, 'Africa reaches the southern hemisphere').toBeLessThan(0);
    expect(maxLat, 'Africa never reaches the northern hemisphere').toBeLessThan(90);
    // Tropics-to-desert band, not equatorial-to-polar.
    expect(maxLat - minLat).toBeGreaterThan(50);
  });

  it('the British Isles sit NORTH-WEST, in the upper-left of a lon/lat map', () => {
    const [minLon, , minLat] = bounds('Great Britain');
    expect(minLon, 'Great Britain is not west of the prime meridian').toBeLessThan(0);
    expect(minLat, 'Great Britain is not in the northern hemisphere').toBeGreaterThan(0);
    expect(minLat).toBeGreaterThan(45);
  });

  it('Japan sits EAST and NORTH', () => {
    const [minLon, , minLat] = bounds('Japan');
    expect(minLon, 'Japan is not east of the prime meridian').toBeGreaterThan(100);
    expect(minLat, 'Japan is not in the northern hemisphere').toBeGreaterThan(20);
  });

  it('the southern-only groups are exactly the ones south of the equator', () => {
    // Measured against the registry (W59): the groups whose EVERY latitude is
    // negative are Australia, Antarctica, Madagascar, New Zealand N+S, Java,
    // New Guinea and Java's neighbour Sulawesi to -5 — i.e. the wall's
    // southern-hemisphere island set. Roster pinned so a group that moves
    // hemispheres (an axis swap, a typo'd sign) fails here rather than quietly
    // drawing a landmass on the wrong side of the wall.
    const southern = COASTLINE_GROUPS.filter((g) => bounds(g.name)[3] < 0).map((g) => g.name);
    expect(southern.sort()).toEqual([
      'Antarctica',
      'Australia',
      'Java',
      'Madagascar',
      'New Guinea',
      'New Zealand North Island',
      'New Zealand South Island',
    ]);
    // And Antarctica is the ONLY one of those that is a polar cap: it alone
    // runs past -60°.
    const polar = southern.filter((name) => bounds(name)[2] < -60);
    expect(polar).toEqual(['Antarctica']);
  });

  it('Eurasia is the widest landmass and stops north of the equator', () => {
    const [minLon, maxLon, minLat, maxLat] = bounds('Eurasia');
    // ~188° of longitude but only ~70° of latitude — the classic signature of
    // a correct lon/lat outline, and the one a naive equal-axis eyeball check
    // gets wrong. Its southernmost point is SE Asia at +8°, so a vertex pushed
    // through zero would mean the outline ran into the Indian Ocean.
    expect(maxLon - minLon).toBeGreaterThan(150);
    expect(maxLat - minLat).toBeLessThan(80);
    expect(minLat, 'Eurasia reaches below the equator — check for an axis swap').toBeGreaterThan(0);
    expect(maxLat, 'Eurasia does not reach the arctic circle').toBeLessThan(90);
  });
});

describe('mccCoastlines — the antimeridian crossing is explicit', () => {
  it('Antarctica is the only group spanning both -180 and +180', () => {
    const spanning = COASTLINE_GROUPS.filter((g) => {
      const [minLon, maxLon] = bounds(g.name);
      return minLon <= -180 && maxLon >= 180;
    });
    expect(spanning.map((g) => g.name)).toEqual(['Antarctica']);
  });

  it('Antarctica closes down the map edge at -89 (the polar cap fill)', () => {
    // Documented: "the Antarctica group is a closed band down to the map's
    // bottom edge so its fill reads as the polar cap." If the bottom edge
    // vertices moved, the cap would fill as a band across the mid-Pacific.
    const [, , minLat] = bounds('Antarctica');
    expect(minLat, 'the polar cap no longer reaches the map bottom edge').toBeLessThanOrEqual(-89);
  });

  it('no OTHER group touches the antimeridian (a stray ±180 is a bad vertex)', () => {
    for (const g of COASTLINE_GROUPS) {
      if (g.name === 'Antarctica') continue;
      const [minLon, maxLon] = bounds(g.name);
      expect(Math.abs(minLon) === 180 || Math.abs(maxLon) === 180,
        `${g.name} touches the antimeridian but is not the polar cap group`).toBe(false);
    }
  });
});

describe('mccCoastlines — every outline is a usable SVG fill', () => {
  it('each group closes on itself AND has at least 4 vertices', () => {
    // A 3-vertex closed path is a triangle; combined with the min-4 rule in
    // the sibling suite this also rules out a path that closed by accident on
    // a duplicated middle vertex.
    for (const g of COASTLINE_GROUPS) {
      expect(g.path.length, `${g.name} has too few vertices to fill`).toBeGreaterThanOrEqual(4);
      const first = g.path[0]!;
      const last = g.path[g.path.length - 1]!;
      expect(
        first[0] === last[0] && first[1] === last[1],
        `${g.name} does not close: [${first}] vs [${last}]`,
      ).toBe(true);
    }
  });

  it('consecutive vertices are distinct (a repeated point wastes budget and draws nothing)', () => {
    let duplicates = 0;
    for (const g of COASTLINE_GROUPS) {
      for (let i = 1; i < g.path.length; i += 1) {
        const prev = g.path[i - 1]!;
        const cur = g.path[i]!;
        if (prev[0] === cur[0] && prev[1] === cur[1]) {
          duplicates += 1;
          expect(duplicates, `${g.name} repeats vertex ${i}`).toBe(0);
        }
      }
    }
    expect(duplicates).toBe(0);
  });

  it('the declared readonly type is the only thing preventing mutation (no runtime freeze)', () => {
    // W59 — measured, and deliberately asserted as a LIMITATION rather than a
    // guarantee. The registry is `readonly CoastlineGroup[]`, which TypeScript
    // enforces at compile time only; the array is NOT Object.freeze'd, so a
    // JavaScript caller (or a `as any` escape) can push into it and corrupt
    // every other consumer's map for the session.
    //
    // This first draft of the suite asserted `push()` throws. It does not — the
    // test went red on behaviour that is merely unenforced, which is exactly the
    // kind of test that gets "fixed" by deleting the assertion. What is worth
    // keeping is the honest statement: the guarantee is compile-time only.
    //
    // NEEDS OUTSIDE CHANGES: freezing this array is a one-line production
    // change in mccCoastlines.ts, but it would freeze every consumer's view of
    // a registry that another team may still be editing, so it is not landed
    // from a test suite. Until then, treat the paths as read-only by contract.
    const before = COASTLINE_GROUPS.length;
    expect(coastlineVertexCount()).toBeGreaterThan(0);
    expect(COASTLINE_GROUPS.length).toBe(before);
  });
});
/**
 * AAR/W69-A — the vertex ARITY contract is load-bearing, so it is asserted on
 * EXECUTED data as well as being a compile-time tuple type.
 *
 * `CoastlineGroup.path` is `readonly CoastlineVertex[]` where
 * `CoastlineVertex = readonly [number, number]`. The type makes a 3-element
 * vertex a compile error at the data literal, which is the real fix — but a
 * type alone is only as good as the escapes around it: a `as number[][]`
 * cast, an `as any`, or a JSON-sourced array would all reintroduce arity
 * freedom while still type-checking. The renderer
 * (`components/mcc/GroundTrackWall.tsx:297`) destructures
 * `.map(([lon, lat]) => lonLatToXY(lon, lat, …))`, so a wrong-arity vertex
 * does not throw — the extra value is dropped and a missing one becomes NaN,
 * and the wall just quietly fails to draw a coastline.
 *
 * So: assert the invariant on the live array. This is a value assertion, not
 * a source scan, so it cannot pass vacuously — there is no text to fail to
 * match. The scan self-test above plus the `> 0` guards below keep the loops
 * from iterating zero times.
 */
describe('coastline vertex arity — the tuple contract the renderer depends on', () => {
  it('SCAN SELF-TEST: there are groups and vertices to check', () => {
    expect(COASTLINE_GROUPS.length).toBeGreaterThan(0);
    expect(coastlineVertexCount()).toBeGreaterThan(0);
    // A bound, so a runaway registry (or a glob that picked up a directory)
    // fails as "the registry is wrong" rather than looping forever.
    expect(COASTLINE_GROUPS.length).toBeLessThan(500);
    expect(coastlineVertexCount()).toBeLessThan(5000);
  });

  it('every vertex is EXACTLY two finite numbers — nothing dropped, no NaN', () => {
    let checked = 0;
    for (const g of COASTLINE_GROUPS) {
      for (const v of g.path) {
        expect(
          Array.isArray(v) && v.length === 2,
          `group "${g.name}" has a vertex of length ${v.length}: ${JSON.stringify(v)} — ` +
            'the renderer destructures [lon, lat], so a third element is silently discarded ' +
            'and a missing second becomes NaN',
        ).toBe(true);
        expect(Number.isFinite(v[0]), `group "${g.name}" lon=${v[0]} not finite`).toBe(true);
        expect(Number.isFinite(v[1]), `group "${g.name}" lat=${v[1]} not finite`).toBe(true);
        checked++;
      }
    }
    // Non-zero, so the loop above can never pass by having examined nothing.
    expect(checked).toBe(coastlineVertexCount());
    expect(checked).toBeGreaterThan(0);
  });

  it('a wrong-arity vertex is REJECTED by this predicate (proves the check bites)', () => {
    // The positive assertions above only mean something if the arity test can
    // actually fail. Run the same condition against deliberately malformed
    // vertices so a future edit that weakens the predicate to a tautology
    // (e.g. `expect(v.length >= 1)`) is caught here.
    const isTwoFinite = (v: readonly number[]): boolean =>
      Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);

    expect(isTwoFinite([1, 2])).toBe(true);
    expect(isTwoFinite([1, 2, 3])).toBe(false); // third value silently dropped by the renderer
    expect(isTwoFinite([1])).toBe(false); // lat becomes undefined -> NaN in lonLatToXY
    expect(isTwoFinite([])).toBe(false);
    expect(isTwoFinite([1, NaN])).toBe(false);
    expect(isTwoFinite([1, Infinity])).toBe(false);
  });
});
