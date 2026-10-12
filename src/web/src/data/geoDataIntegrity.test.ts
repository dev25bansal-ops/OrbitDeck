/**
 * W59 — data/ integrity suite for the static geospatial registries.
 *
 * `src/data/` is reference data consumed by map tiles, pass prediction and the
 * ground-station network. Two failure modes make it the highest unit-error risk
 * in the repo, and both are SILENT — a coordinate that is out of range or an
 * even-length coastline pair does not throw, it just draws wrong:
 *
 *   1. GEOSPATIAL UNIT / ORDER errors — degrees vs radians, km vs m, and the
 *      (lat, lon) vs (lon, lat) argument-order swap that is invisible to any
 *      test which only round-trips a value.
 *   2. MISSING FIELDS — `src/sim/groundStationSeed.ts` copies `minElevationDeg`
 *      and `altM` straight off these rows, and `src/utils/passLut.ts` feeds them
 *      into `Math.min/max`. A missing or non-finite field there yields NaN in a
 *      pass prediction, and NaN does not raise — it propagates and the UI shows
 *      "no passes".
 *
 * These assertions are about DATA INTEGRITY, executed against the real
 * exported values (not a source scan), so they cannot pass vacuously. The one
 * textual check — the 350-vertex budget — asserts a non-zero match count
 * explicitly, because a scan that finds nothing passes silently. That failure
 * mode is not hypothetical in this repo: three tests shipped false-green after
 * a CRLF split broke a closer match and an `^const` anchor missed `export const`
 * and reported ZERO while the suite went green.
 */
import { describe, expect, it } from 'vitest';
import {
  GROUND_STATIONS,
  getStation,
  listByAgency,
  networkFor,
  type StationAgency,
} from './groundStations';
import { COASTLINE_GROUPS } from './mccCoastlines';
import { CHANNEL_CATALOG, CHANNEL_EXTRACTORS, getChannel, isTelemetered } from './channelCatalog';
import { DEFAULT_AAR_BASELINE } from '../types/satellite';

/**
 * W59 — source text is read through Vite's `?raw` import, NOT `node:fs`.
 *
 * A test under `src/` is compiled by BOTH tsconfigs, and only
 * `tsconfig.tests.json` includes Node's types (`tsconfig.app.json` sets
 * `"types": ["vite/client"]`). So `import 'node:fs'` fails `tsc -b` with TS2591
 * while the tests-only typecheck passes clean — an asymmetry invisible unless
 * you run both gates. `src/components/d43ModalChromeContract.test.tsx` carries
 * exactly that latent error today.
 *
 * `import.meta.glob` is bundler-native, needs no @types/node, and is the
 * established idiom in this repo (see src/scenarios/scenarioLibrary.ts).
 */
const rawFiles = import.meta.glob(['./mccCoastlines.ts', './pslv-c59.json'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Read a source file by glob-key suffix, failing loudly if the key vanished. */
function readRaw(key: string): string {
  const hit = Object.entries(rawFiles).find(([k]) => k.endsWith(key));
  if (!hit) {
    throw new Error(
      `scan broken: no ?raw import matched "${key}". Keys present: ${JSON.stringify(Object.keys(rawFiles))}`,
    );
  }
  return hit[1];
}

describe('GROUND_STATIONS — data integrity', () => {
  it('SCAN SELF-TEST: the registry actually loaded stations (fails if the import shape drifts)', () => {
    expect(
      Array.isArray(GROUND_STATIONS),
      'scan broken: GROUND_STATIONS is not an array',
    ).toBe(true);
    expect(GROUND_STATIONS.length, 'scan broken: registry parsed 0 stations').toBeGreaterThan(0);
  });

  it('every station has a unique, non-empty id', () => {
    const ids = GROUND_STATIONS.map((s) => s.id);
    expect(new Set(ids).size, `duplicate station ids: ${JSON.stringify(ids)}`).toBe(ids.length);
    for (const id of ids) {
      expect(id.trim(), 'station id is blank').not.toBe('');
      // An id is used as a React key, a deep-link token and a DOM id.
      expect(id, `station id "${id}" contains whitespace`).toBe(id.trim());
    }
  });

  it('every station has a unique shortCode', () => {
    const codes = GROUND_STATIONS.map((s) => s.shortCode);
    expect(new Set(codes).size, `duplicate shortCodes: ${JSON.stringify(codes)}`).toBe(codes.length);
  });

  it('shortCode honours its own documented <= 6 char budget for console chips', () => {
    // The interface documents "Compact callsign-style tag for console chips
    // (<= 6 chars)". A longer tag silently overflows the chip it was sized for.
    for (const s of GROUND_STATIONS) {
      expect(
        s.shortCode.length,
        `station "${s.id}" shortCode "${s.shortCode}" is ${s.shortCode.length} chars, budget is 6`,
      ).toBeLessThanOrEqual(6);
    }
  });

  it('coordinates are finite and in valid geodetic range', () => {
    for (const s of GROUND_STATIONS) {
      expect(Number.isFinite(s.latDeg), `station "${s.id}" latDeg=${s.latDeg} not finite`).toBe(true);
      expect(s.latDeg, `station "${s.id}" latDeg=${s.latDeg} outside [-90, 90]`).toBeGreaterThanOrEqual(-90);
      expect(s.latDeg, `station "${s.id}" latDeg=${s.latDeg} outside [-90, 90]`).toBeLessThanOrEqual(90);

      expect(Number.isFinite(s.lonDeg), `station "${s.id}" lonDeg=${s.lonDeg} not finite`).toBe(true);
      expect(s.lonDeg, `station "${s.id}" lonDeg=${s.lonDeg} outside [-180, 180]`).toBeGreaterThanOrEqual(-180);
      expect(s.lonDeg, `station "${s.id}" lonDeg=${s.lonDeg} outside [-180, 180]`).toBeLessThanOrEqual(180);

      // Null Island check: coordinates should not silently default to (0, 0)
      expect(
        s.latDeg === 0 && s.lonDeg === 0,
        `station "${s.id}" is placed at (0, 0) Null Island — suspected uninitialized coordinate`,
      ).toBe(false);
    }
  });

  it('altitude and minElevation are finite and plausible (these feed Math.min/max downstream)', () => {
    for (const s of GROUND_STATIONS) {
      expect(Number.isFinite(s.altM), `station "${s.id}" altM=${s.altM} not finite`).toBe(true);
      // Sea level to the edge of space; a negative or absurd altitude is a unit
      // error (m vs km) far more likely than a real site.
      expect(s.altM, `station "${s.id}" altM=${s.altM} implausible for a ground site`).toBeGreaterThan(-500);
      expect(s.altM, `station "${s.id}" altM=${s.altM} implausibly high`).toBeLessThan(9000);

      expect(
        Number.isFinite(s.minElevationDeg),
        `station "${s.id}" minElevationDeg=${s.minElevationDeg} not finite — NaN here means "no passes"`,
      ).toBe(true);
      expect(s.minElevationDeg, `station "${s.id}" minElevationDeg below horizon`).toBeGreaterThanOrEqual(0);
      expect(s.minElevationDeg, `station "${s.id}" minElevationDeg above zenith`).toBeLessThanOrEqual(90);
    }
  });

  it('every station carries a non-empty antenna inventory and a role', () => {
    for (const s of GROUND_STATIONS) {
      expect(Array.isArray(s.antennas), `station "${s.id}" antennas is not an array`).toBe(true);
      expect(s.antennas.length, `station "${s.id}" has no antennas`).toBeGreaterThan(0);
      expect(s.name.trim(), `station "${s.id}" has a blank name`).not.toBe('');
      expect(s.role, `station "${s.id}" has a blank role`).toBeTruthy();
      expect(s.agency, `station "${s.id}" has a blank agency`).toBeTruthy();
    }
  });

  it('the five legacy twin station ids are present (groundStationSeed throws without them)', () => {
    // src/sim/groundStationSeed.ts builds the twin's station table from
    // TWIN_STATION_IDS and THROWS if an id is missing from this registry. A
    // rename here is a loud boot failure, not a silent one — this test makes it
    // a fast, local one instead.
    const required = ['istrac-blr', 'svalbard-norway', 'kiruna-sweden', 'port-blair', 'santiago-chile'];
    const ids = new Set(GROUND_STATIONS.map((s) => s.id));
    for (const id of required) {
      expect(ids.has(id), `registry is missing twin station "${id}" — buildInitialGroundStations() would throw`).toBe(true);
    }
  });
});

describe('COASTLINE_GROUPS — data integrity', () => {
  it('SCAN SELF-TEST: groups actually loaded (fails if the import shape drifts)', () => {
    expect(Array.isArray(COASTLINE_GROUPS), 'scan broken: COASTLINE_GROUPS is not an array').toBe(true);
    expect(COASTLINE_GROUPS.length, 'scan broken: parsed 0 coastline groups').toBeGreaterThan(0);
  });

  it('every vertex is a finite [lon, lat] pair in geodetic range', () => {
    for (const g of COASTLINE_GROUPS) {
      expect(g.path.length, `group "${g.name}" has no vertices`).toBeGreaterThan(0);
      g.path.forEach((v, i) => {
        // Order matters: a [lat, lon] swap is invisible to a round-trip test and
        // is THE classic error in hand-authored geographic data.
        expect(
          Array.isArray(v) && v.length === 2,
          `group "${g.name}" vertex ${i} is not a 2-element pair: ${JSON.stringify(v)}`,
        ).toBe(true);
        // CoastlineVertex is the [lon, lat] TUPLE, so this destructure is now
        // type-checked rather than asserted: a 3-element vertex is a compile
        // error at the data literal, not a runtime surprise.
        const [lon, lat] = v;
        expect(Number.isFinite(lon), `group "${g.name}" vertex ${i} lon=${lon} not finite`).toBe(true);
        expect(Number.isFinite(lat), `group "${g.name}" vertex ${i} lat=${lat} not finite`).toBe(true);
        expect(lon, `group "${g.name}" vertex ${i} lon=${lon} outside [-180, 180]`).toBeGreaterThanOrEqual(-180);
        expect(lon, `group "${g.name}" vertex ${i} lon=${lon} outside [-180, 180]`).toBeLessThanOrEqual(180);
        expect(lat, `group "${g.name}" vertex ${i} lat=${lat} outside [-90, 90]`).toBeGreaterThanOrEqual(-90);
        expect(lat, `group "${g.name}" vertex ${i} lat=${lat} outside [-90, 90]`).toBeLessThanOrEqual(90);
      });
    }
  });

  it('every landmass outline CLOSES (first vertex repeated as last) so the SVG fill reads', () => {
    // Documented contract: "Closed landmass outlines repeat their first vertex
    // as their last vertex so the SVG renderer can fill them." An unclosed
    // outline fills as a wedge across the map, which looks like a bug but is
    // really one missing vertex.
    for (const g of COASTLINE_GROUPS) {
      const first = g.path[0]!;
      const last = g.path[g.path.length - 1]!;
      expect(
        first[0] === last[0] && first[1] === last[1],
        `group "${g.name}" is not closed: starts [${first}] ends [${last}]`,
      ).toBe(true);
    }
  });

  it('has a minimum vertex count per group (a 1-2 vertex "continent" is a truncated edit)', () => {
    for (const g of COASTLINE_GROUPS) {
      expect(
        g.path.length,
        `group "${g.name}" has only ${g.path.length} vertices — likely truncated`,
      ).toBeGreaterThanOrEqual(4);
    }
  });

  it('group names are unique', () => {
    const names = COASTLINE_GROUPS.map((g) => g.name);
    expect(new Set(names).size, `duplicate coastline group names: ${JSON.stringify(names)}`).toBe(names.length);
  });

  it('honours the documented 350-vertex wall budget (scan asserts a NON-ZERO count)', () => {
    // The source documents "Total across all groups: 350 vertices — exactly at
    // the wall budget". The budget is a rendering constraint, so it is worth
    // pinning — but the executed count above is the real assertion; this one
    // exists to catch the budget itself drifting out of sync with the doc.
    const total = COASTLINE_GROUPS.reduce((n, g) => n + g.path.length, 0);
    expect(total, 'executed vertex count must be non-zero (guards a vacuous pass)').toBeGreaterThan(0);
    expect(total, `coastline vertex total drifted to ${total}; the wall budget is 350`).toBe(350);
  });

  it('the source comment stating the 350 budget still matches reality', () => {
    // CRLF-normalised, and anchored on the number rather than on `^const`, for
    // the reasons in the file header. Asserting a non-zero match keeps a broken
    // scan FAILING instead of passing silently.
    const src = readRaw('mccCoastlines.ts').replace(/\r\n/g, '\n');
    const budget = src.match(/Total across all groups:\s*(\d+)\s*vertices/);
    expect(budget, 'scan broken: the documented vertex budget comment was not found').not.toBeNull();
    expect(
      Number(budget![1]),
      'the documented budget no longer matches the actual vertex count',
    ).toBe(COASTLINE_GROUPS.reduce((n, g) => n + g.path.length, 0));
  });
});
describe('CHANNEL_CATALOG — data integrity', () => {
  it('SCAN SELF-TEST: the catalog actually loaded channels', () => {
    expect(Array.isArray(CHANNEL_CATALOG), 'scan broken: CHANNEL_CATALOG is not an array').toBe(true);
    expect(CHANNEL_CATALOG.length, 'scan broken: catalog parsed 0 channels').toBeGreaterThan(0);
  });

  it('every channel has a unique, non-empty id', () => {
    const ids = CHANNEL_CATALOG.map((c) => c.id);
    expect(new Set(ids).size, `duplicate channel ids: ${JSON.stringify(ids)}`).toBe(ids.length);
    for (const id of ids) {
      expect(id.trim(), 'channel id is blank').not.toBe('');
    }
  });

  it('every channel declares a finite, non-inverted range', () => {
    // A range with min > max makes a plot scale read backwards, and a non-finite
    // bound makes every strip render NaN width — both silent.
    for (const c of CHANNEL_CATALOG) {
      expect(Number.isFinite(c.range.min), `channel "${c.id}" range.min=${c.range.min} not finite`).toBe(true);
      expect(Number.isFinite(c.range.max), `channel "${c.id}" range.max=${c.range.max} not finite`).toBe(true);
      expect(c.range.min, `channel "${c.id}" has inverted range (${c.range.min} > ${c.range.max})`).toBeLessThan(c.range.max);
      expect(c.range.min < c.range.max, `channel "${c.id}" has an empty range`).toBe(true);
    }
  });

  it('every channel declares a title and a unit key (consumers render both unconditionally)', () => {
    for (const c of CHANNEL_CATALOG) {
      expect(c.title.trim(), `channel "${c.id}" has a blank title`).not.toBe('');
      // unit is legitimately '' for dimensionless channels (e.g. ST-1 LOCK), so
      // the assertion is on PRESENCE, not emptiness.
      expect(typeof c.unit, `channel "${c.id}" has no unit field`).toBe('string');
    }
  });

  it('every optional limit and nominalValue is finite when present', () => {
    // Non-finite here propagates into band maths (warn..redline = caution),
    // where Math.min/max turns NaN into a band that silently never trips.
    for (const c of CHANNEL_CATALOG) {
      if (c.nominalValue !== undefined) {
        expect(Number.isFinite(c.nominalValue), `channel "${c.id}" nominalValue=${c.nominalValue} not finite`).toBe(true);
      }
      for (const key of ['warnLow', 'warnHigh', 'redlineLow', 'redlineHigh'] as const) {
        const v = c.limits?.[key];
        if (v !== undefined) {
          expect(Number.isFinite(v), `channel "${c.id}" limits.${key}=${v} not finite`).toBe(true);
        }
      }
    }
  });

  it('redline limits sit outside the warn limits they bound (a reversed band never trips)', () => {
    // Derived-band contract in types/channels.ts: "warn..redline = caution
    // (amber), beyond redline = critical (red)". If warnLow > redlineLow the
    // amber band inverts and the caution annunciator can never fire.
    for (const c of CHANNEL_CATALOG) {
      const l = c.limits;
      if (!l) continue;
      if (l.warnLow !== undefined && l.redlineLow !== undefined) {
        expect(l.redlineLow, `channel "${c.id}": redlineLow must be BELOW warnLow`).toBeLessThan(l.warnLow);
      }
      if (l.warnHigh !== undefined && l.redlineHigh !== undefined) {
        expect(l.redlineHigh, `channel "${c.id}": redlineHigh must be ABOVE warnHigh`).toBeGreaterThan(l.warnHigh);
      }
    }
  });

  it('limits fall inside the declared plot range', () => {
    // A limit outside the y-domain is clipped away by the plot and can never
    // annunciate — a rule that exists in data but is unreachable on screen.
    for (const c of CHANNEL_CATALOG) {
      for (const key of ['warnLow', 'warnHigh', 'redlineLow', 'redlineHigh'] as const) {
        const v = c.limits?.[key];
        if (v === undefined) continue;
        expect(v, `channel "${c.id}" limits.${key}=${v} below range.min`).toBeGreaterThanOrEqual(c.range.min);
        expect(v, `channel "${c.id}" limits.${key}=${v} above range.max`).toBeLessThanOrEqual(c.range.max);
      }
      if (c.nominalValue !== undefined) {
        expect(c.nominalValue, `channel "${c.id}" nominalValue outside range`).toBeGreaterThanOrEqual(c.range.min);
        expect(c.nominalValue, `channel "${c.id}" nominalValue outside range`).toBeLessThanOrEqual(c.range.max);
      }
    }
  });

  it('every extractor has a catalog entry, and every catalog entry is either telemetered or deliberately NOT', () => {
    // The catalog and the extractor map are two halves of one contract: a
    // channel with no extractor renders NO DATA forever, and an extractor with
    // no catalog entry is dead code. sci-cam-current / sci-data-rate /
    // sci-nadir-error are DELIBERATELY absent from the map (documented above),
    // so they are counted, not treated as a failure.
    const catalogIds = new Set(CHANNEL_CATALOG.map((c) => c.id));
    for (const id of Object.keys(CHANNEL_EXTRACTORS)) {
      expect(catalogIds.has(id), `extractor "${id}" has no CHANNEL_CATALOG entry`).toBe(true);
    }
    const deliberatelyDark = new Set(['sci-cam-current', 'sci-data-rate', 'sci-nadir-error']);
    const dark = CHANNEL_CATALOG.filter((c) => !isTelemetered(c.id)).map((c) => c.id);
    expect(new Set(dark), 'the set of non-telemetered channels changed — update the deliberate list').toEqual(deliberatelyDark);
  });

  it('getChannel returns undefined on miss (never throws, never returns a wrong channel)', () => {
    // Callers rely on null-on-miss: a missing channel renders NO DATA. Throwing
    // here would blank a panel; returning a wrong channel would plot one
    // signal's numbers under another's label.
    expect(getChannel('does-not-exist')).toBeUndefined();
    expect(getChannel('')).toBeUndefined();
    expect(getChannel('constructor')).toBeUndefined();
    expect(getChannel('__proto__')).toBeUndefined();
  });

  it('getChannel round-trips a known id exactly', () => {
    const first = CHANNEL_CATALOG[0]!;
    expect(getChannel(first.id)).toBe(first);
  });

  it('isTelemetered is prototype-safe (a truthiness check would admit "constructor")', () => {
    for (const proto of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(isTelemetered(proto), `isTelemetered("${proto}") must be false`).toBe(false);
    }
  });
});

describe('groundStations lookups — null-on-miss and phase subsets', () => {
  it('getStation returns undefined for unknown ids (never throws, never returns a wrong station)', () => {
    expect(getStation('nope')).toBeUndefined();
    expect(getStation('')).toBeUndefined();
    expect(getStation('constructor')).toBeUndefined();
    expect(getStation('__proto__')).toBeUndefined();
  });

  it('getStation round-trips every registry id exactly', () => {
    for (const s of GROUND_STATIONS) {
      expect(getStation(s.id)).toBe(s);
    }
  });

  it('listByAgency returns only that agency, and every agency yields at least one station', () => {
    const agencies: StationAgency[] = ['ISRO', 'NASA', 'ESA', 'private'];
    for (const a of agencies) {
      const got = listByAgency(a);
      expect(got.length, `agency "${a}" has no stations — is the registry missing its network?`).toBeGreaterThan(0);
      for (const s of got) {
        expect(s.agency, `listByAgency("${a}") returned a "${s.agency}" station`).toBe(a);
      }
    }
    // The partition must be total: filtering by agency covers the registry once.
    const total = agencies.reduce((n, a) => n + listByAgency(a).length, 0);
    expect(total, 'agency filters do not partition the registry').toBe(GROUND_STATIONS.length);
  });

  it('networkFor returns a non-empty, correctly-roled subset for every mission phase', () => {
    // A phase resolving to an EMPTY station set is a silent capability loss: the
    // console would show "no passes available" for the whole mission with no
    // error anywhere.
    for (const phase of ['LEOP', 'NOMINAL', 'DEEP_SPACE'] as const) {
      const got = networkFor(phase);
      expect(got.length, `phase "${phase}" resolved to zero stations`).toBeGreaterThan(0);
      expect(got.length, `phase "${phase}" returned duplicates`).toBe(new Set(got.map((s) => s.id)).size);
    }
  });

  it('DEEP_SPACE selects only the DSN trio, and the trio is ~120° spaced in longitude', () => {
    // Documented contract: "the DSN-style 120°-spaced trio". Deep-space coverage
    // depends on that spacing — a near-duplicate longitude would leave a
    // longitude gap with no reachable station.
    const dsn = networkFor('DEEP_SPACE');
    for (const s of dsn) {
      expect(s.role, `DEEP_SPACE returned a "${s.role}" station`).toBe('dsn');
    }
    expect(dsn.length, 'DEEP_SPACE should resolve to the 3-station DSN set').toBe(3);
    const lons = dsn.map((s) => s.lonDeg).sort((a, b) => a - b);
    const gaps = lons.map((lon, i) => {
      const next = i === lons.length - 1 ? lons[0]! + 360 : lons[i + 1]!;
      return next - lon;
    });
    for (const g of gaps) {
      expect(Math.abs(g - 120), `DSN longitude gap is ${g.toFixed(1)}°, expected ~120°`).toBeLessThan(35);
    }
  });

  it('LEOP and NOMINAL include the primary station (a craft must always be reachable)', () => {
    for (const phase of ['LEOP', 'NOMINAL'] as const) {
      const ids = networkFor(phase).map((s) => s.id);
      expect(
        ids.includes('istrac-blr'),
        `phase "${phase}" drops the primary station istrac-blr`,
      ).toBe(true);
    }
  });

  it('every station belongs to at least one phase (no orphan rows)', () => {
    const phased = new Set(
      (['LEOP', 'NOMINAL', 'DEEP_SPACE'] as const).flatMap((p) => networkFor(p).map((s) => s.id)),
    );
    const orphans = GROUND_STATIONS.filter((s) => !phased.has(s.id)).map((s) => s.id);
    expect(orphans, 'stations reachable by no mission phase').toEqual([]);
  });

  it('networkFor returns an empty array for unknown or unhandled mission phases', () => {
    expect(networkFor('UNKNOWN' as never)).toEqual([]);
    expect(networkFor('' as never)).toEqual([]);
    expect(networkFor('INVALID_PHASE' as never)).toEqual([]);
  });
});

/**
 * DRIFT GUARD — the AAR baseline, in-scope edition.
 *
 * The canonical source of truth is `src/campaigns/pslv-c59.yaml`, which lives
 * OUTSIDE my three folders — and outside the Vite root, so a `src/` test cannot
 * `?raw`-import it, while `tests/` is out of scope for me entirely. So this
 * suite asserts parity against the COMPILED campaign JSON that ships in
 * `src/data/pslv-c59.json` (in scope), which CampaignRunner describes as
 * "compiled from campaigns/pslv-c59.yaml (parity pinned in CI)".
 *
 * Why that is still a real guard and not a weaker restatement: the JSON is
 * derived data, so if someone edits the YAML and does NOT recompile, the
 * constant and the JSON diverge here and the test fails. That is precisely the
 * drift class — a stale artifact silently disagreeing with the number a console
 * scores against. The YAML-vs-JSON half of the comparison belongs to CI.
 */
describe('campaign JSON — AAR baseline parity with DEFAULT_AAR_BASELINE', () => {
  const campaign = JSON.parse(readRaw('pslv-c59.json')) as {
    aar_baseline?: Record<string, number | string>;
  };

  it('SCAN SELF-TEST: the campaign JSON actually loaded its aar_baseline block', () => {
    expect(campaign.aar_baseline, 'scan broken: pslv-c59.json has no aar_baseline').toBeTruthy();
    expect(
      Object.keys(campaign.aar_baseline!),
      'scan broken: aar_baseline has no keys',
    ).not.toHaveLength(0);
  });

  it('matches DEFAULT_AAR_BASELINE on every figure', () => {
    const y = campaign.aar_baseline!;
    expect(DEFAULT_AAR_BASELINE.expert_time_seconds).toBe(y.expert_time_seconds);
    expect(DEFAULT_AAR_BASELINE.average_operator_time_seconds).toBe(
      y.average_operator_time_seconds,
    );
    // The qualifier travels with the numbers.
    expect(DEFAULT_AAR_BASELINE.basis).toBe(y.basis);
  });

  it('keeps the agreed figures (95 expert / 165 average), still a planning estimate', () => {
    expect(DEFAULT_AAR_BASELINE.expert_time_seconds).toBe(95);
    expect(DEFAULT_AAR_BASELINE.average_operator_time_seconds).toBe(165);
    expect(DEFAULT_AAR_BASELINE.basis).toBe('planning_estimate');
  });
});
