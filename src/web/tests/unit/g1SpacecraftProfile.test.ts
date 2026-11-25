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
