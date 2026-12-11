/**
 * The customer-facing starting point — `public/profiles/example-cubesat.yaml`.
 *
 * WHY THIS SUITE EXISTS. The example profile is the builder-sale artefact: a
 * customer copies it and edits it. If it does not compile, the first thing a
 * prospective customer does fails. If a "dark" declaration silently gained an
 * extractor, the console would start fabricating a trace — the exact lie the
 * honesty rule exists to prevent (`channelCatalog.ts:15-18`). And if a
 * re-labelled channel lost its shipped extractor, the strip would read NO DATA
 * where the profile promised telemetry.
 *
 * It reads the REAL shipped file through the REAL parser (the same reading
 * pattern as `spacecraftProfileEquivalence.test.ts`), so the fixture cannot
 * diverge from what a browser would fetch at `?profile=example-cubesat`.
 *
 * The assertions are deliberately split by claim, so a failure names the claim:
 *   1. the file exists and compiles with ZERO problems;
 *   2. its identity fields are legal (`id` grammar, `schemaVersion` 1);
 *   3. the dark declarations are dark — `isTelemetered` false, def kept;
 *   4. the re-labelled channels carry the CUSTOMER's titles/ranges and resolve
 *      to the SHIPPED extractor function objects (select, never fabricate);
 *   5. `faults.enabled` is a proper subset — the point of the example is that a
 *      customer chooses, so it must not admit all five.
 */
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { CHANNEL_EXTRACTORS } from '../../src/data/channelCatalog';
import { compileSpacecraftProfile, type SpacecraftProfile } from '../../src/data/spacecraftProfile';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';

/**
 * Resolved from the package root, not `import.meta.url`: under the jsdom test
 * environment `import.meta.url` is an http: URL, and vitest runs with cwd
 * `src/web` — the same root vite serves `public/` from, so this IS the runtime
 * path (`?profile=example-cubesat` -> `/profiles/example-cubesat.yaml`).
 */
const EXAMPLE_PROFILE_PATH = resolve(process.cwd(), 'public/profiles/example-cubesat.yaml');

/** The channels this profile declares dark ON PURPOSE — no extractor key. */
const DARK_CHANNEL_IDS = ['adcs-mag-x', 'adcs-gyro-bias', 'sci-det-counts'] as const;

/** Re-labelled shipped channels: shipped id + extractor, customer-facing text. */
const RELABELLED = [
  { id: 'ttc-snr', title: 'DOWNLINK Eb/N0' },
  { id: 'eps-batt-t2', title: 'BATT-2 CELL TEMP' },
  { id: 'comms-tx', title: 'S-BAND TX POWER' },
] as const;

function compileExample(): SpacecraftProfile {
  const raw = readFileSync(EXAMPLE_PROFILE_PATH, 'utf8');
  const result = compileSpacecraftProfile(parse(raw));
  expect(
    result.problems,
    `example-cubesat.yaml must compile cleanly, got: ${JSON.stringify(result.problems)}`,
  ).toEqual([]);
  expect(result.profile).not.toBeNull();
  return result.profile as SpacecraftProfile;
}

describe('example-cubesat.yaml — the copy-paste starting point compiles clean', () => {
  it('compiles with zero problems and a non-empty channel set', () => {
    // SCAN SELF-TEST: an empty or structurally broken file would make the loops
    // below pass vacuously. Six channels is what the file declares.
    const profile = compileExample();
    expect(profile.channels.length).toBe(6);
  });

  it('has a legal identity: schemaVersion 1 and an id matching the profile grammar', () => {
    const profile = compileExample();
    expect(profile.schemaVersion).toBe(1);
    expect(profile.id).toBe('example-cubesat');
    expect(profile.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(profile.name.trim()).not.toBe('');
    // The file name is the ?profile= selector; the wiring suite pins the name
    // grammar for the URL, and this suite pins that the two agree. basename, not
    // a path-suffix comparison: resolve() yields backslashes on Windows.
    expect(basename(EXAMPLE_PROFILE_PATH)).toBe(`${profile.id}.yaml`);
  });
});

describe('example-cubesat.yaml — dark declarations stay honest', () => {
  it.each(DARK_CHANNEL_IDS)('"%s" is declared, untelemetered, and renders NO DATA', (id) => {
    const profile = compileExample();
    // The def survives compilation — the strip still exists, it just has no
    // source. Dropping the def would be a different (and worse) answer.
    expect(profile.getChannel(id), `channel "${id}" must be declared`).toBeDefined();
    expect(profile.isTelemetered(id), `"${id}" must NOT be telemetered`).toBe(false);
    expect(profile.getExtractor(id), `"${id}" must have no extractor`).toBeUndefined();
  });

  it('the dark set is exactly the three declared dark ids — no accidental fourth', () => {
    const profile = compileExample();
    const dark = profile.channels.filter((def) => !profile.isTelemetered(def.id)).map((def) => def.id);
    expect(dark.sort()).toEqual([...DARK_CHANNEL_IDS].sort());
  });
});

describe('example-cubesat.yaml — re-labelled channels keep shipped semantics', () => {
  it.each(RELABELLED)('"$id" carries the customer title "$title"', ({ id, title }) => {
    const profile = compileExample();
    const def = profile.getChannel(id);
    expect(def, `channel "${id}" must be declared`).toBeDefined();
    expect(def?.title).toBe(title);
  });

  it.each(RELABELLED)('"$id" resolves to the SHIPPED extractor function object', ({ id }) => {
    // Identity, not just presence: a wrapper would be a second source of truth
    // the catalog header exists to prevent. Selecting a signal is the contract.
    const profile = compileExample();
    expect(profile.isTelemetered(id)).toBe(true);
    expect(profile.getExtractor(id)).toBe(CHANNEL_EXTRACTORS[id]);
  });

  it('re-limited bands nest, and the comms channel alarms LOW (a PA failure is a drop)', () => {
    const profile = compileExample();
    const tx = profile.getChannel('comms-tx');
    expect(tx?.limits?.warnLow).toBe(25);
    expect(tx?.limits?.redlineLow).toBe(20);
    // The bundled catalog only alarmed on over-power, which cannot catch a dead
    // PA. The example must carry the low bands or the COMMS_LINK_LOSS drill has
    // no observable on the strip the fault moves.
    expect(tx?.limits?.warnLow).toBeDefined();
  });
});

describe('example-cubesat.yaml — fault selection is a customer choice, not all five', () => {
  it('enables a proper subset of the supported faults', () => {
    const profile = compileExample();
    const enabled = profile.faults.enabled;
    expect(enabled.length).toBeGreaterThanOrEqual(2);
    expect(enabled.length).toBeLessThan(SUPPORTED_FAULT_TYPES.length);
    for (const fault of enabled) {
      expect(SUPPORTED_FAULT_TYPES, `"${fault}" must be a supported fault`).toContain(fault);
    }
  });

  it('includes the G2 comms fault it declares telemetry for', () => {
    // The example re-limits comms-tx specifically so the COMMS_LINK_LOSS drill
    // is observable; a profile that excluded the fault would tell a customer to
    // watch a strip nothing can move.
    const profile = compileExample();
    expect(profile.faults.enabled).toContain('COMMS_LINK_LOSS');
  });
});

describe('example-cubesat.yaml — the spacecraft block is the worked vertical-slice proof', () => {
  it('carries a plain-data model the twin can adopt at boot', () => {
    const profile = compileExample();
    const model = profile.spacecraft;
    expect(model, 'the example must declare a spacecraft block').not.toBeNull();
    expect(model!.id).toBe('example-cubesat-01');
    expect(model!.orbitAltitudeKm).toBe(520);
    expect(model!.inclinationDeg).toBe(97.4);
    expect(model!.category).toBe('16U CubeSat');
    expect(model!.busType).toBe('Pixxel Firefly Class');
    // The TLE is the bundled Firefly-01 set, checksums valid (compile would
    // have rejected the document otherwise).
    expect(model!.tleLine1).toBe(SPACECRAFT_MODELS[0]!.tleLine1);
    expect(model!.tleLine2).toBe(SPACECRAFT_MODELS[0]!.tleLine2);
    // Plain data: the model (never the closure-holding profile) is what may
    // cross to the worker via setSpacecraftModel.
    expect(structuredClone(model)).toEqual(model);
  });
});