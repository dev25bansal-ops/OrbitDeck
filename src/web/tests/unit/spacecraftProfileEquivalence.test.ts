/**
 * G1 NO-REGRESSION GATE — `public/profiles/default.yaml` is provably the
 * bundled catalog, as data.
 *
 * Spec `docs/g1-spacecraft-profile-spec.md` §7 item 3: "If the default profile
 * is not provably equivalent to today's catalog, the rest is a rewrite of the
 * console's data layer disguised as a feature." This suite is that proof, and
 * it is deliberately cheap to keep true: the YAML was generated from
 * `CHANNEL_CATALOG`, and any hand edit to either side that changes a def,
 * drops a channel, re-points an extractor or flips telemetered-ness fails here.
 *
 * It reads the REAL shipped file (not an inline copy) through the REAL parser
 * the runtime uses, so the fixture cannot silently diverge from what a browser
 * would fetch.
 *
 * Three assertions, each a distinct failure mode:
 *  1. the telemetered set is EXACTLY `Object.keys(CHANNEL_EXTRACTORS)` — no
 *     channel gains or loses telemetry;
 *  2. every bundled def is byte-equivalent in its display fields (id, title,
 *     unit, range, limits, nominalValue) — in both directions, so neither an
 *     extra nor a missing channel slips through;
 *  3. the profile resolves to the same FUNCTION OBJECTS as the bundled map,
 *     which is what makes the "two maps cannot drift" claim structural.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { CHANNEL_CATALOG, CHANNEL_EXTRACTORS, isTelemetered } from '../../src/data/channelCatalog';
import { compileSpacecraftProfile, type SpacecraftProfile } from '../../src/data/spacecraftProfile';

/**
 * The shipped fixture. `import.meta.url` is an http: URL under the jsdom test
 * environment, so the file is resolved from the package root instead — vitest
 * runs with cwd `src/web` (the same root vite serves `public/` from, so this
 * path IS the runtime path).
 */
const DEFAULT_PROFILE_PATH = resolve(process.cwd(), 'public/profiles/default.yaml');

function compileDefault(): SpacecraftProfile {
  const raw = readFileSync(DEFAULT_PROFILE_PATH, 'utf8');
  const result = compileSpacecraftProfile(parse(raw));
  expect(result.problems, `default.yaml must compile cleanly, got: ${JSON.stringify(result.problems)}`).toEqual([]);
  expect(result.profile).not.toBeNull();
  return result.profile as SpacecraftProfile;
}

describe('G1 default profile — equivalence with the bundled catalog', () => {
  it('the fixture under test is the shipped file with all 35 defs', () => {
    // SCAN SELF-TEST: an empty or truncated file would make every loop below
    // pass vacuously.
    const profile = compileDefault();
    expect(profile.channels.length).toBe(35);
    expect(CHANNEL_CATALOG.length).toBe(35);
  });

  it('the telemetered set is EXACTLY Object.keys(CHANNEL_EXTRACTORS)', () => {
    const profile = compileDefault();
    const profileTelemetered = profile.channels
      .filter((def) => profile.isTelemetered(def.id))
      .map((def) => def.id)
      .sort();
    const bundledTelemetered = Object.keys(CHANNEL_EXTRACTORS).sort();
    expect(profileTelemetered).toEqual(bundledTelemetered);
    // And the same claim from the other accessor, so isTelemetered and
    // getExtractor cannot disagree.
    for (const id of bundledTelemetered) {
      expect(profile.getExtractor(id), `getExtractor("${id}")`).toBeTypeOf('function');
      expect(profile.isTelemetered(id), `isTelemetered("${id}")`).toBe(true);
    }
  });

  it('every bundled def matches field for field, in both directions', () => {
    const profile = compileDefault();
    const profileIds = profile.channels.map((c) => c.id);
    const catalogIds = CHANNEL_CATALOG.map((c) => c.id);
    // Same ids AND same order: the profile is a re-serialisation, not a re-sort.
    expect(profileIds).toEqual(catalogIds);

    for (const bundled of CHANNEL_CATALOG) {
      const compiled = profile.getChannel(bundled.id);
      expect(compiled, `profile is missing "${bundled.id}"`).toBeDefined();
      // toEqual on the whole def is exact: no extra keys (the compiler strips
      // `extractor` out of the def), no missing ones.
      expect(compiled, `def "${bundled.id}" differs from the bundled catalog`).toEqual(bundled);
    }
  });

  it('the three deliberately dark SCIENCE channels stay dark', () => {
    // The honesty rule's live example. If the generator ever stamped an
    // extractor on these, the console would start fabricating a trace.
    const profile = compileDefault();
    for (const id of ['sci-cam-current', 'sci-data-rate', 'sci-nadir-error']) {
      expect(isTelemetered(id), `bundled isTelemetered("${id}")`).toBe(false);
      expect(profile.isTelemetered(id), `profile isTelemetered("${id}")`).toBe(false);
      expect(profile.getChannel(id), `profile getChannel("${id}")`).toBeDefined();
      expect(profile.getExtractor(id), `profile getExtractor("${id}")`).toBeUndefined();
    }
  });

  it('resolves to the shipped extractor FUNCTION OBJECTS, not wrappers', () => {
    // Identity, not just behaviour: a wrapper would re-open the two-source
    // drift hazard the catalog header exists to prevent.
    const profile = compileDefault();
    for (const [id, bundledExtract] of Object.entries(CHANNEL_EXTRACTORS)) {
      expect(profile.getExtractor(id), `extractor identity for "${id}"`).toBe(bundledExtract);
    }
  });
});
