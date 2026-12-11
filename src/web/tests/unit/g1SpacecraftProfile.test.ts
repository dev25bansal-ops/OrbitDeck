/**
 * G1 SPIKE — the target contract for a runtime-loaded spacecraft profile.
 *
 * THIS SUITE FAILS BY DESIGN TODAY. `../src/data/spacecraftProfile` does not
 * exist (see `docs/g1-spacecraft-profile-spec.md`); the module-not-found error
 * is the deliverable, not a bug. It is the executable half of the spike: the
 * spec argues for a format, this file fixes the API the first implementation
 * wave must satisfy. A spike that ships half a config system is worse than a
 * spec, so nothing under `src/web/src/` was created to make this pass.
 *
 * WHAT IT PINS (each maps to a numbered decision in the spec):
 *
 *   D1/D5  the profile is YAML loaded from a string, parsed with the `yaml`
 *          package the web bundle ALREADY depends on (`yaml` is in
 *          src/web/package.json dependencies — this adds no dependency).
 *   D2     a customer ChannelDef is the SAME five-plus-optional fields as
 *          `types/channels.ts:40` `ChannelDef`. The profile adds exactly one
 *          key the type does not have — `extractor` — a NAME, never a function.
 *   D2b    an unknown extractor name is rejected with a coded, named error
 *          rather than silently degrading to "no data" (see the honesty rule
 *          exception in the spec; a typo is not a policy).
 *   D2c    an ABSENT extractor is legal and means NO DATA — `isTelemetered()`
 *          must return false for it while `getChannel()` still returns the def,
 *          exactly the contract `data/channelCatalog.ts:184` encodes today and
 *          `channelExtractorContract.test.ts:406` pins for the three dark
 *          SCIENCE channels.
 *   D2d    duplicate ids are rejected — `getChannel` is a first-match `find`
 *          (`channelCatalog.ts:77`), so a duplicate silently hides a channel.
 *   D2e    range/limits sanity is enforced at parse time, because the strip
 *          renderer derives bands from these numbers and a churn-free typo
 *          (min > max) would otherwise render an empty plot with no error.
 *
 * DELIBERATELY NOT PINNED YET (the format is not agreed): fault-set selection
 * (D3), feature-flag rollout (D5), and where the file is FETCHED from (D1b).
 * Those are policy decisions the commander signs off, not unit-test surface.
 *
 * House style follows `data/channelCatalog.test.ts` and
 * `data/channelExtractorContract.test.ts`: plain assertions, no mocks, no DOM.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  compileSpacecraftProfile,
  type SpacecraftProfile,
} from '../../src/data/spacecraftProfile';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';

/**
 * A profile as a customer would ship it. Two channels on purpose:
 *
 *  - `dd-roll`     references the SHIPPED extractor `gnc-roll`, so it must be
 *                  telemetered.
 *  - `dd-obc-temp` declares NO extractor at all, so it must render NO DATA.
 *                  There is no shipped `OBC`-by-id thermal extractor (the one
 *                  thermal extractor, `sci-bay-temp` at `channelCatalog.ts:180`,
 *                  resolves `id === 'PAYLOAD'`), which makes "no extractor" the
 *                  honest answer for an OBC channel today rather than a gap
 *                  this test papers over.
 *
 * Every other field exists to exercise one validation path below.
 */
const SAMPLE_YAML = `
schemaVersion: 1
id: acme-cubesat-3u
name: ACME 3U Bus
channels:
  - id: dd-roll
    title: ROLL ANGLE
    unit: deg
    range: { min: -30, max: 30 }
    nominalValue: 0
    limits: { warnLow: -15, warnHigh: 15, redlineLow: -25, redlineHigh: 25 }
    extractor: gnc-roll
  - id: dd-obc-temp
    title: OBC TEMPERATURE
    unit: degC
    range: { min: -20, max: 70 }
    limits: { warnHigh: 55, redlineHigh: 65 }
`;

/** Parse + compile, failing loudly if the parse itself is rejected. */
function compileOk(raw: string): SpacecraftProfile {
  const result = compileSpacecraftProfile(parse(raw));
  expect(result.problems, `expected a clean compile, got: ${JSON.stringify(result.problems)}`).toEqual([]);
  expect(result.profile).not.toBeNull();
  return result.profile as SpacecraftProfile;
}

describe('G1 spacecraft profile — a sample profile loads', () => {
  it('compiles the customer YAML into a channel def list', () => {
    const profile = compileOk(SAMPLE_YAML);
    expect(profile.id).toBe('acme-cubesat-3u');
    expect(profile.name).toBe('ACME 3U Bus');
    expect(profile.channels.map((c) => c.id)).toEqual(['dd-roll', 'dd-obc-temp']);
  });

  it('the def list is the SAME shape as the compiled catalog', () => {
    // The whole point of D2: a profile def must be indistinguishable from a
    // hand-written `CHANNEL_CATALOG` entry at every consumer
    // (ConsoleLayout.tsx:182, panelSampling.ts:115, TrendRecorder.tsx:532 all
    // read id/title/unit/range/limits/nominalValue and nothing else).
    const profile = compileOk(SAMPLE_YAML);
    const roll = profile.channels.find((c) => c.id === 'dd-roll')!;
    expect(roll).toMatchObject({
      id: 'dd-roll',
      title: 'ROLL ANGLE',
      unit: 'deg',
      range: { min: -30, max: 30 },
      nominalValue: 0,
      limits: { warnLow: -15, warnHigh: 15, redlineLow: -25, redlineHigh: 25 },
    });
  });

  it('a def with no extractor is UNTELEMETERED but still has a definition', () => {
    // The honesty rule, both halves. `isTelemetered` false is what makes the
    // strip render the NO DATA stub; `getChannel` defined is what makes the
    // strip exist at all. Dropping the def would silently shrink the console
    // instead of honestly reporting a dark channel — the distinction
    // channelExtractorContract.test.ts:406 draws for the SCIENCE payload.
    const profile = compileOk(SAMPLE_YAML);
    expect(profile.getChannel('dd-obc-temp')).toBeDefined();
    expect(profile.isTelemetered('dd-obc-temp')).toBe(false);
    expect(profile.getExtractor('dd-obc-temp')).toBeUndefined();
  });

  it('a def with a shipped extractor resolves it and IS telemetered', () => {
    const profile = compileOk(SAMPLE_YAML);
    expect(profile.isTelemetered('dd-roll')).toBe(true);
    const extract = profile.getExtractor('dd-roll');
    expect(extract).toBeTypeOf('function');
    expect(extract!({ attitude: { rollDeg: 7.5 } } as never)).toBe(7.5);
  });

  it('getChannel is prototype-safe, like the compiled catalog lookup', () => {
    // channelCatalog.test.ts:371 pins this for `getChannel`; a profile that
    // built a plain-object index would reintroduce the bug in a new module.
    const profile = compileOk(SAMPLE_YAML);
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(profile.getChannel(id), `getChannel("${id}") must be undefined`).toBeUndefined();
      expect(profile.isTelemetered(id), `isTelemetered("${id}") must be false`).toBe(false);
    }
  });
});

describe('G1 spacecraft profile — an unknown extractor name is rejected, not degraded', () => {
  it('rejects a typo in the extractor name with a coded, named error', () => {
    // HONESTY RULE EXCEPTION (spec D4): an ABSENT extractor is a deliberate
    // "no data" declaration and must stay silent; a NAME THAT DOES NOT RESOLVE
    // is a typo, and a typo means the customer believes the channel is live
    // while the console shows NO DATA forever. That must be a hard error at
    // load time, naming the channel and the unknown extractor.
    const typo = SAMPLE_YAML.replace('extractor: gnc-roll', 'extractor: gnc-rlo');
    const result = compileSpacecraftProfile(parse(typo));

    expect(result.profile, 'a profile with an unresolvable extractor must not compile').toBeNull();
    expect(result.problems.length, 'the rejection must be reported').toBeGreaterThan(0);

    const finding = result.problems.find((p) => p.code === 'profile/unknown-extractor');
    expect(finding, `expected a profile/unknown-extractor problem, got: ${JSON.stringify(result.problems)}`).toBeDefined();
    // The message must NAME the offender; "invalid profile" is not actionable.
    expect(finding!.message).toContain('gnc-rlo');
    // SPIKE DEFECT CORRECTION (dispatcher-approved 2026-11-25): the typo above
    // corrupts the extractor on `dd-roll`, so the finding names `dd-roll`.
    // The spike asserted `dd-obc-temp` — the other, deliberately dark channel —
    // which no correct implementation can satisfy. Spec D2b: the error names
    // the offending channel and the unknown name.
    expect(finding!.channelId).toBe('dd-roll');
  });

  it('rejects an EMPTY extractor string as a typo, not as absent', () => {
    const empty = SAMPLE_YAML.replace('extractor: gnc-roll', 'extractor: ""');
    const result = compileSpacecraftProfile(parse(empty));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/unknown-extractor')).toBe(true);
  });
});

describe('G1 spacecraft profile — parse-time validation that protects the renderer', () => {
  it('rejects a duplicate channel id (getChannel is first-match, so it would hide one)', () => {
    const dup = `
schemaVersion: 1
id: dup-bus
name: Dup Bus
channels:
  - { id: dd-roll, title: ROLL, unit: deg, range: { min: -30, max: 30 } }
  - { id: dd-roll, title: ROLL AGAIN, unit: deg, range: { min: -30, max: 30 } }
`;
    const result = compileSpacecraftProfile(parse(dup));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/duplicate-id')).toBe(true);
  });

  it('rejects a non-positive range span (min >= max renders an empty plot)', () => {
    const inverted = `
schemaVersion: 1
id: bad-range-bus
name: Bad Range Bus
channels:
  - { id: dd-roll, title: ROLL, unit: deg, range: { min: 30, max: -30 } }
`;
    const result = compileSpacecraftProfile(parse(inverted));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-range')).toBe(true);
  });

  it('rejects a caution band outside its redline (the strip derives amber from both)', () => {
    const crossed = `
schemaVersion: 1
id: bad-limits-bus
name: Bad Limits Bus
channels:
  - id: dd-roll
    title: ROLL
    unit: deg
    range: { min: -30, max: 30 }
    limits: { warnHigh: 25, redlineHigh: 15 }
`;
    const result = compileSpacecraftProfile(parse(crossed));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-limits')).toBe(true);
  });

  it('rejects a profile with an unknown schemaVersion rather than guessing', () => {
    // Forward-compat guard: a v2 profile with fields this build does not know
    // must not be half-applied. Refusing to load is the honest failure.
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML.replace('schemaVersion: 1', 'schemaVersion: 99')));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/unsupported-version')).toBe(true);
  });
});

// ── spacecraft block (G1 vertical slice): a plain-data vehicle the twin flies ──

/**
 * A profile WITH a `spacecraft:` block. The TLE lines are the bundled Pixxel
 * Firefly-01 representative set (NORAD 59112) taken from the fleet table
 * itself, so the fixture cannot drift from a checksum-valid source; the
 * corruption tests below break a digit on purpose.
 */
const FLEET0 = SPACECRAFT_MODELS[0]!;
const SPACECRAFT_YAML = `
schemaVersion: 1
id: acme-cubesat-3u
name: ACME 3U Bus
channels:
  - id: dd-roll
    title: ROLL ANGLE
    unit: deg
    range: { min: -30, max: 30 }
    extractor: gnc-roll
spacecraft:
  id: acme-3u-01
  name: ACME 3U Flight Model
  category: 16U CubeSat
  busType: Pixxel Firefly Class
  massKg: 8.5
  orbitAltitudeKm: 510
  inclinationDeg: 97.4
  primaryMission: Hyperspectral Earth observation
  payloadType: VNIR+SWIR Imager
  orbitalPeriodMin: 95.0
  tleLine1: "${FLEET0.tleLine1}"
  tleLine2: "${FLEET0.tleLine2}"
`;

describe('G1 spacecraft profile — the optional spacecraft block', () => {
  it('compiles the block into a plain-data SpacecraftModel', () => {
    const profile = compileOk(SPACECRAFT_YAML);
    expect(profile.spacecraft).toEqual({
      id: 'acme-3u-01',
      name: 'ACME 3U Flight Model',
      category: '16U CubeSat',
      busType: 'Pixxel Firefly Class',
      massKg: 8.5,
      orbitAltitudeKm: 510,
      inclinationDeg: 97.4,
      primaryMission: 'Hyperspectral Earth observation',
      payloadType: 'VNIR+SWIR Imager',
      orbitalPeriodMin: 95.0,
      tleLine1: FLEET0.tleLine1,
      tleLine2: FLEET0.tleLine2,
    });
    // Plain data only: it must survive structuredClone to the worker unchanged
    // (the profile itself holds closures and must never cross that boundary).
    expect(structuredClone(profile.spacecraft)).toEqual(profile.spacecraft);
  });

  it('an absent spacecraft block compiles to null (shipped profiles unchanged)', () => {
    const profile = compileOk(SAMPLE_YAML);
    expect(profile.spacecraft).toBeNull();
  });

  it('rejects the WHOLE document when a TLE checksum is bad', () => {
    const badLine1 = `${FLEET0.tleLine1!.slice(0, -1)}${(Number(FLEET0.tleLine1!.at(-1)) + 1) % 10}`;
    const result = compileSpacecraftProfile(parse(SPACECRAFT_YAML.replace(FLEET0.tleLine1!, badLine1)));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-tle')).toBe(true);
  });

  it('rejects a lone TLE line (the pair is all-or-nothing)', () => {
    const lone = SPACECRAFT_YAML.replace(`  tleLine2: "${FLEET0.tleLine2}"\n`, '');
    const result = compileSpacecraftProfile(parse(lone));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-tle')).toBe(true);
  });

  it('rejects an implausible altitude (a typo must not fly the twin)', () => {
    for (const altitude of ['-510', '0', '999999999']) {
      const result = compileSpacecraftProfile(
        parse(SPACECRAFT_YAML.replace('orbitAltitudeKm: 510', `orbitAltitudeKm: ${altitude}`)),
      );
      expect(result.profile, `altitude ${altitude} must reject`).toBeNull();
      expect(result.problems.some((p) => p.code === 'profile/bad-spacecraft')).toBe(true);
    }
  });

  it('rejects a category outside the closed union rather than coercing it', () => {
    const result = compileSpacecraftProfile(parse(SPACECRAFT_YAML.replace('category: 16U CubeSat', 'category: 3U CubeSat')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-spacecraft');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('3U CubeSat');
  });

  it('rejects a busType outside the closed union rather than coercing it', () => {
    const result = compileSpacecraftProfile(parse(SPACECRAFT_YAML.replace('busType: Pixxel Firefly Class', 'busType: ACME Bus')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-spacecraft');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('ACME Bus');
  });

  it('rejects a non-finite inclination', () => {
    const result = compileSpacecraftProfile(parse(SPACECRAFT_YAML.replace('inclinationDeg: 97.4', 'inclinationDeg: "north"')));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-spacecraft')).toBe(true);
  });
});

// ── channel provenance (declared value-origin metadata) ──────────────────────
// The contract: `provenance` is OPTIONAL declared metadata on a channel def
// (`types/channels.ts`, `ChannelProvenance`). Absent = undeclared, which is
// every shipped bundled def, so `spacecraftProfileEquivalence.test.ts`'s
// byte-equality holds untouched. A declared value passes through unchanged;
// an unknown value rejects the WHOLE document (profile/bad-provenance) — a
// typo must not silently degrade to "measured", which is the conflation the
// field exists to remove. Metadata only: extractor resolution is unchanged.
describe('channel provenance', () => {
  it('passes a declared provenance through on the compiled def', () => {
    const result = compileSpacecraftProfile(
      parse(SAMPLE_YAML.replace('extractor: gnc-roll', 'extractor: gnc-roll\n    provenance: estimated')),
    );
    expect(result.problems).toEqual([]);
    expect(result.profile).not.toBeNull();
    expect(result.profile!.getChannel('dd-roll')!.provenance).toBe('estimated');
    // Still telemetered — provenance never routes extraction.
    expect(result.profile!.isTelemetered('dd-roll')).toBe(true);
  });

  it('leaves provenance absent (undefined, no key) when undeclared', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML));
    expect(result.problems).toEqual([]);
    const def = result.profile!.getChannel('dd-roll')!;
    expect(def.provenance).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(def, 'provenance')).toBe(false);
  });

  it('accepts every provenance union member', () => {
    for (const value of ['measured', 'estimated', 'predicted'] as const) {
      const result = compileSpacecraftProfile(
        parse(SAMPLE_YAML.replace('extractor: gnc-roll', `extractor: gnc-roll\n    provenance: ${value}`)),
      );
      expect(result.profile, `provenance ${value} must compile`).not.toBeNull();
      expect(result.profile!.getChannel('dd-roll')!.provenance).toBe(value);
    }
  });

  it('rejects an unknown provenance whole-doc, naming the offending value', () => {
    // 'flagged' is pinned here deliberately: ML flags are MLInferenceResult,
    // never channel values, so the research label must stay OUT of the union.
    for (const value of ['flagged', 'recorded', 'guessed']) {
      const result = compileSpacecraftProfile(
        parse(SAMPLE_YAML.replace('extractor: gnc-roll', `extractor: gnc-roll\n    provenance: ${value}`)),
      );
      expect(result.profile, `provenance ${value} must reject`).toBeNull();
      const finding = result.problems.find((p) => p.code === 'profile/bad-provenance');
      expect(finding, `provenance ${value} must raise bad-provenance`).toBeDefined();
      expect(finding!.channelId).toBe('dd-roll');
      expect(finding!.message).toContain(value);
    }
  });

  it('rejects a non-string provenance whole-doc', () => {
    const result = compileSpacecraftProfile(
      parse(SAMPLE_YAML.replace('extractor: gnc-roll', 'extractor: gnc-roll\n    provenance: 42')),
    );
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-provenance')).toBe(true);
  });
});

// ── packets block (G2): the CCSDS APID map ─────────────────────────────────────
// Schema rules REIMPLEMENTED here (no code/values copied from any external
// APID table — licence null): the block is an APID map only. Contract:
// absent block → `packets === null` (inspector default, byte-identical);
// present block → strict whole-doc reject on any problem: hex-STRING APID
// `^0x[0-9A-F]{3}$` only (lowercase/integer rejected), 0x7FF Idle reserved,
// 0x800–0xFFF out of range, dup value/name rejected, unknown enums rejected
// naming the supported set, `ancillaryOctets` required iff ancillary|both
// and forbidden otherwise. The numeric value is parsed ONCE at compile.
describe('G2 profile packets block — the CCSDS APID map', () => {
  const PACKETS_YAML = `
packets:
  apids:
    - name: CUSTOM_HK
      apid: "0x101"
      type: telemetry
      secondaryHeader: timecode
    - name: CUSTOM_CMD
      apid: "0x7FE"
      type: telecommand
      secondaryHeader: both
      ancillaryOctets: 3
`;

  it('compiles a valid packets block, parsing each APID once', () => {
    const profile = compileOk(SAMPLE_YAML + PACKETS_YAML);
    expect(profile.packets).toEqual({
      apids: [
        { name: 'CUSTOM_HK', apid: '0x101', apidValue: 0x101, type: 'telemetry', secondaryHeader: 'timecode' },
        { name: 'CUSTOM_CMD', apid: '0x7FE', apidValue: 0x7fe, type: 'telecommand', secondaryHeader: 'both', ancillaryOctets: 3 },
      ],
    });
    // Plain data only — round-trips structuredClone like the spacecraft model.
    expect(structuredClone(profile.packets)).toEqual(profile.packets);
  });

  it('an absent packets block compiles to null, leaving the inspector default untouched', () => {
    const profile = compileOk(SAMPLE_YAML);
    expect(profile.packets).toBeNull();
  });

  it('rejects a lowercase hex APID (one canonical spelling only)', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('"0x101"', '"0x101"'.replace('1', 'a'))));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-apid');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('0xa01');
  });

  it('rejects an INTEGER apid (hex strings only)', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('apid: "0x101"', 'apid: 257')));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-apid')).toBe(true);
  });

  it('rejects the Idle APID 0x7FF, naming Idle/reserved', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('"0x101"', '"0x7FF"')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-apid');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('Idle');
    expect(finding!.message).toContain('reserved');
  });

  it('range-rejects 0x800–0xFFF (beyond the 11-bit APID field)', () => {
    for (const apid of ['0x800', '0xFFF']) {
      const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('"0x101"', `"${apid}"`)));
      expect(result.profile, `apid ${apid} must reject`).toBeNull();
      const finding = result.problems.find((p) => p.code === 'profile/bad-apid');
      expect(finding, `apid ${apid} must raise bad-apid`).toBeDefined();
      expect(finding!.message).toContain('11-bit');
    }
  });

  it('rejects a duplicate APID value whole-doc', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('"0x7FE"', '"0x101"')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-apid');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('duplicate');
  });

  it('rejects a duplicate packet name whole-doc', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('name: CUSTOM_CMD', 'name: CUSTOM_HK')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-apid');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('CUSTOM_HK');
  });

  it('rejects an unknown type enum, naming the supported set', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('type: telecommand', 'type: uplink')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-packets');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('uplink');
    expect(finding!.message).toContain('telemetry');
    expect(finding!.message).toContain('telecommand');
  });

  it('rejects an unknown secondaryHeader enum, naming the supported set', () => {
    const result = compileSpacecraftProfile(parse(SAMPLE_YAML + PACKETS_YAML.replace('secondaryHeader: timecode', 'secondaryHeader: full')));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-packets');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('full');
    expect(finding!.message).toContain('none');
    expect(finding!.message).toContain('timecode');
    expect(finding!.message).toContain('ancillary');
    expect(finding!.message).toContain('both');
  });

  it('requires ancillaryOctets when secondaryHeader is ancillary|both', () => {
    const missing = SAMPLE_YAML + PACKETS_YAML.replace('      ancillaryOctets: 3\n', '');
    const result = compileSpacecraftProfile(parse(missing));
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-packets');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('ancillaryOctets is required');
    expect(finding!.message).toContain("'both'");
  });

  it('forbids ancillaryOctets when secondaryHeader is none|timecode', () => {
    const result = compileSpacecraftProfile(
      parse(SAMPLE_YAML + PACKETS_YAML.replace('secondaryHeader: timecode', 'secondaryHeader: timecode\n      ancillaryOctets: 2')),
    );
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-packets');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('ancillaryOctets is forbidden');
    expect(finding!.message).toContain("'timecode'");
  });

  it('rejects a non-array apids block', () => {
    const result = compileSpacecraftProfile(parse(`${SAMPLE_YAML}\npackets:\n  apids: not-an-array\n`));
    expect(result.profile).toBeNull();
    expect(result.problems.some((p) => p.code === 'profile/bad-packets')).toBe(true);
  });

  it('rejects ancillaryOctets: 0 in the required branch (flag 1 with a 0-octet header)', () => {
    const result = compileSpacecraftProfile(
      parse(SAMPLE_YAML + PACKETS_YAML.replace('ancillaryOctets: 3', 'ancillaryOctets: 0')),
    );
    expect(result.profile).toBeNull();
    const finding = result.problems.find((p) => p.code === 'profile/bad-packets');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('ancillaryOctets must be a positive integer');
    expect(finding!.message).toContain("'both'");
  });

  it('bounds ancillaryOctets so the 16-bit packet data length field cannot overflow', () => {
    // both: timecode 6 + ancillary + user data 14 - 1 <= 65535  =>  ancillary <= 65516.
    const overBoth = compileSpacecraftProfile(
      parse(SAMPLE_YAML + PACKETS_YAML.replace('ancillaryOctets: 3', 'ancillaryOctets: 65517')),
    );
    expect(overBoth.profile).toBeNull();
    const bothFinding = overBoth.problems.find((p) => p.code === 'profile/bad-packets');
    expect(bothFinding).toBeDefined();
    expect(bothFinding!.message).toContain('maximum ancillaryOctets');
    expect(bothFinding!.message).toContain('65516');

    const atBothMax = compileSpacecraftProfile(
      parse(SAMPLE_YAML + PACKETS_YAML.replace('ancillaryOctets: 3', 'ancillaryOctets: 65516')),
    );
    expect(atBothMax.problems).toEqual([]);
    expect(atBothMax.profile).not.toBeNull();

    // ancillary-only: ancillary + 14 - 1 <= 65535  =>  ancillary <= 65522.
    const ancillaryOnly = (n: number): string => `
packets:
  apids:
    - name: ANC_ONLY
      apid: "0x301"
      type: telemetry
      secondaryHeader: ancillary
      ancillaryOctets: ${n}
`;
    const overAncillary = compileSpacecraftProfile(parse(SAMPLE_YAML + ancillaryOnly(65523)));
    expect(overAncillary.profile).toBeNull();
    const ancFinding = overAncillary.problems.find((p) => p.code === 'profile/bad-packets');
    expect(ancFinding).toBeDefined();
    expect(ancFinding!.message).toContain('65522');

    const atAncillaryMax = compileSpacecraftProfile(parse(SAMPLE_YAML + ancillaryOnly(65522)));
    expect(atAncillaryMax.problems).toEqual([]);
    expect(atAncillaryMax.profile).not.toBeNull();
  });
});
