/**
 * G6 step 1 — dictionary-only XTCE telemetry export (`data/xtceTelemetryExport.ts`).
 *
 * Claims pinned here, one describe per claim so a failure names it:
 *   1. GOLDENS — the bundled 35-channel catalog and the compiled
 *      example-cubesat profile (incl. its three dark channels) reproduce
 *      byte-identical XML files under `src/data/__fixtures__/xtce/`. A golden
 *      diff is a deliberate export-format change, never something to bless
 *      casually.
 *   2. ESCAPING — adversarial titles (every XML metacharacter, comment
 *      break-out, entity smuggling) round-trip: the output parses under a
 *      strict XML parser (jsdom's DOMParser — `vite.config.ts` test
 *      environment is jsdom) and the parsed attribute equals the original
 *      title exactly; ill-formed output is a hard failure, not a regex shrug.
 *   3. DARK CHANNELS — channels with no extractor are present in
 *      ParameterSet as unreferenced parameters.
 *   4. SIDECAR — extractor/provenance live ONLY in the JSON sidecar; the XML
 *      carries neither the extractor names nor the provenance words.
 *   5. OMISSIONS — no ContainerSet/DataEncoding/calibrator/DefaultValue
 *      markup anywhere; empty unit omits UnitType; the unsupported note is
 *      the XML comment and the returned list, verbatim.
 *
 * House style mirrors `channelCatalog.test.ts`: plain assertions, no
 * jest-dom matchers, no timers. The example profile is read from the REAL
 * shipped file through the REAL parser (the `exampleCubesatProfile.test.ts`
 * pattern), so its golden cannot drift from what
 * `?profile=example-cubesat` would fetch.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { CHANNEL_CATALOG, CHANNEL_EXTRACTORS } from './channelCatalog';
import { compileSpacecraftProfile } from './spacecraftProfile';
import {
  exportXtceTelemetryDictionary,
  XTCE_UNSUPPORTED_NOTE,
  type XtceTelemetryExportOptions,
} from './xtceTelemetryExport';
import type { ChannelDef } from '../types/channels';
import type { SpacecraftProfile } from './spacecraftProfile';

/** Bundled-catalog extractor resolution: the shipped map itself names them. */
const bundledExtractorNameFor = (id: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(CHANNEL_EXTRACTORS, id) ? id : undefined;

const BUNDLED_OPTS: XtceTelemetryExportOptions = {
  spaceSystemName: 'OrbitDeckBundled',
  extractorNameFor: bundledExtractorNameFor,
};

const FIXTURES_DIR = resolve(process.cwd(), 'src/data/__fixtures__/xtce');
const BUNDLED_GOLDEN = resolve(FIXTURES_DIR, 'bundled-35.xml');
const EXAMPLE_GOLDEN = resolve(FIXTURES_DIR, 'example-cubesat.xml');

const EXAMPLE_PROFILE_PATH = resolve(process.cwd(), 'public/profiles/example-cubesat.yaml');

/** Compile the REAL shipped example profile (same pattern as its own suite). */
function compileExample(): SpacecraftProfile {
  const raw = readFileSync(EXAMPLE_PROFILE_PATH, 'utf8');
  const result = compileSpacecraftProfile(parse(raw));
  expect(result.problems, `example-cubesat.yaml must compile cleanly: ${JSON.stringify(result.problems)}`).toEqual([]);
  expect(result.profile).not.toBeNull();
  return result.profile as SpacecraftProfile;
}

/**
 * Extractor names for the example profile. The compiled profile resolves
 * extractor FUNCTION objects keyed by channel id; the name an export sidecar
 * carries is the shipped registry name the profile declared, which for this
 * profile equals the channel id for its three re-labelled channels. Dark
 * channels resolve to undefined. (A profile may declare an extractor whose
 * registry name differs from the channel id in general; the compiler strips
 * the declared name, so this fixture's name-for is id-keyed — see the
 * sidecar test for the profile case, which pins exactly that.)
 */
function exampleExtractorNameFor(profile: SpacecraftProfile): (id: string) => string | undefined {
  return (id: string) => (profile.isTelemetered(id) ? id : undefined);
}

/** Strict-parse helper: jsdom DOMParser reports parse errors, never throws. */
function parseXml(xml: string): Document {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const err = doc.querySelector('parsererror');
  expect(err, `XML must be well-formed, got: ${err?.textContent ?? ''}`).toBeNull();
  return doc;
}

describe('xtceTelemetryExport — goldens pin the wire format', () => {
  it('bundled 35-channel catalog matches its golden byte-for-byte', () => {
    // SCAN SELF-TEST: the golden is named for 35; if the catalog grows, this
    // fails first and renames the fixture deliberately.
    expect(CHANNEL_CATALOG.length).toBe(35);
    const { xml } = exportXtceTelemetryDictionary(CHANNEL_CATALOG, BUNDLED_OPTS);
    const golden = readFileSync(BUNDLED_GOLDEN, 'utf8');
    expect(xml).toBe(golden);
  });

  it('compiled example-cubesat profile (incl. dark channels) matches its golden', () => {
    const profile = compileExample();
    expect(profile.channels.length).toBe(6);
    const { xml } = exportXtceTelemetryDictionary(profile.channels, {
      spaceSystemName: profile.id,
      extractorNameFor: exampleExtractorNameFor(profile),
    });
    expect(xml).toBe(readFileSync(EXAMPLE_GOLDEN, 'utf8'));
  });
});

describe('xtceTelemetryExport — adversarial escaping round-trips', () => {
  it('titles with <>&"\' parse back character-for-character', () => {
    const evil = `<script>&"'--></Parameter><FloatType name="x">`;
    const channels: ChannelDef[] = [
      { id: 'evil-1', title: evil, unit: 'V', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Evil<&>"\'System',
      extractorNameFor: () => undefined,
    });
    const doc = parseXml(xml);
    expect(doc.documentElement.getAttribute('name')).toBe('Evil<&>"\'System');
    const param = doc.querySelector('Parameter[name="evil-1"]');
    expect(param?.getAttribute('description')).toBe(evil);
    // No smuggled element survived: exactly one ParameterTypeSet, one FloatType.
    expect(doc.querySelectorAll('FloatType').length).toBe(1);
    expect(doc.querySelectorAll('Parameter').length).toBe(1);
    expect(doc.querySelectorAll('script').length).toBe(0);
  });

  it('entity-smuggling titles are escaped, not double-decoded', () => {
    const channels: ChannelDef[] = [
      { id: 'ent-1', title: '&amp;&lt;already&gt;', unit: '%', range: { min: 0, max: 100 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Ent',
      extractorNameFor: () => undefined,
    });
    // Raw output must contain the doubly-escaped form...
    expect(xml).toContain('&amp;amp;&amp;lt;already&amp;gt;');
    // ...and one XML decode returns the operator's literal text.
    expect(parseXml(xml).querySelector('Parameter')?.getAttribute('description')).toBe('&amp;&lt;already&gt;');
  });

  it('comment break-out in a title cannot terminate the header comment early', () => {
    const channels: ChannelDef[] = [
      { id: 'cb-1', title: 'a --> <b> breakout', unit: '', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'CB',
      extractorNameFor: () => undefined,
    });
    // The only "-->" in the document must be the header comment's own close.
    expect(xml.split('-->').length - 1).toBe(1);
    parseXml(xml);
  });

  it('tab/LF/CR in a title round-trip character-for-character (&#9;&#10;&#13;)', () => {
    const title = 'a\tb\nc\rd';
    const channels: ChannelDef[] = [
      { id: 'ws-1', title, unit: 'V', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'WS\tName',
      extractorNameFor: () => undefined,
    });
    // Character references, not literals: literals would normalise to spaces.
    expect(xml).toContain('&#9;');
    expect(xml).toContain('&#10;');
    expect(xml).toContain('&#13;');
    const doc = parseXml(xml);
    expect(doc.querySelector('Parameter')?.getAttribute('description')).toBe(title);
    expect(doc.documentElement.getAttribute('name')).toBe('WS\tName');
  });

  it('a title with an XML-illegal control character is refused loudly, not emitted raw', () => {
    const channels: ChannelDef[] = [
      { id: 'ctl-1', title: 'bad\u0000title', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(channels, { spaceSystemName: 'Ctl', extractorNameFor: () => undefined }),
    ).toThrow(/not representable in XML 1\.0/);
  });

  it('a lone-surrogate title is refused loudly too', () => {
    const channels: ChannelDef[] = [
      { id: 'surr-1', title: 'bad\ud800title', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(channels, { spaceSystemName: 'Surr', extractorNameFor: () => undefined }),
    ).toThrow(/not representable in XML 1\.0/);
  });
});

describe('xtceTelemetryExport — dark channels are dictionary entries', () => {
  it('bundled sci-cam-current/sci-data-rate/sci-nadir-error are present unreferenced', () => {
    const { xml } = exportXtceTelemetryDictionary(CHANNEL_CATALOG, BUNDLED_OPTS);
    const doc = parseXml(xml);
    for (const id of ['sci-cam-current', 'sci-data-rate', 'sci-nadir-error']) {
      expect(doc.querySelector(`Parameter[name="${id}"]`), `${id} must be in ParameterSet`).not.toBeNull();
      expect(doc.querySelector(`FloatType[name="${id}Type"]`), `${id}Type must be in ParameterTypeSet`).not.toBeNull();
    }
    // No container references anything: there is no ContainerSet at all.
    expect(doc.querySelector('ContainerSet')).toBeNull();
  });

  it('example profile dark channels adcs-mag-x/adcs-gyro-bias/sci-det-counts are present', () => {
    const profile = compileExample();
    const { xml } = exportXtceTelemetryDictionary(profile.channels, {
      spaceSystemName: profile.id,
      extractorNameFor: exampleExtractorNameFor(profile),
    });
    const doc = parseXml(xml);
    for (const id of ['adcs-mag-x', 'adcs-gyro-bias', 'sci-det-counts']) {
      expect(doc.querySelector(`Parameter[name="${id}"]`)).not.toBeNull();
    }
    expect(doc.querySelectorAll('Parameter').length).toBe(6);
  });
});

describe('xtceTelemetryExport — sidecar carries what XTCE cannot say', () => {
  it('bundled sidecar names extractors and omits dark provenance-less channels honestly', () => {
    const { sidecar } = exportXtceTelemetryDictionary(CHANNEL_CATALOG, BUNDLED_OPTS);
    expect(sidecar['gnc-roll']).toEqual({ extractor: 'gnc-roll' });
    // Dark + undeclared provenance: present as {}, recording "considered,
    // neither" rather than silently absent.
    expect(sidecar['sci-cam-current']).toEqual({});
    expect(Object.keys(sidecar).length).toBe(35);
  });

  it('provenance lands in the sidecar and NOWHERE in the XML', () => {
    const channels: ChannelDef[] = [
      ...CHANNEL_CATALOG.slice(0, 2).map((c, i) => ({
        ...c,
        provenance: (i === 0 ? 'estimated' : 'predicted') as ChannelDef['provenance'],
      })),
    ];
    const { xml, sidecar } = exportXtceTelemetryDictionary(channels, BUNDLED_OPTS);
    expect(sidecar['gnc-roll']).toEqual({ extractor: 'gnc-roll', provenance: 'estimated' });
    expect(sidecar['gnc-pitch']).toEqual({ extractor: 'gnc-pitch', provenance: 'predicted' });
    // Provenance words are sidecar-only. (Extractor names equal ids here, and
    // ids legitimately appear as Parameter/FloatType names — the leak test
    // below uses a distinct sentinel for that claim.)
    expect(xml).not.toContain('estimated');
    expect(xml).not.toContain('predicted');
  });

  it('extractor names never leak into the XML', () => {
    const channels: ChannelDef[] = [
      { id: 'x-1', title: 'X ONE', unit: 'V', range: { min: 0, max: 5 } },
    ];
    const { xml, sidecar } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'LeakCheck',
      extractorNameFor: () => 'SECRET-EXTRACTOR-NAME',
    });
    expect(sidecar['x-1']).toEqual({ extractor: 'SECRET-EXTRACTOR-NAME' });
    expect(xml).not.toContain('SECRET-EXTRACTOR-NAME');
  });

  it('a "__proto__" channel id lands as a real sidecar key, not a vanished setter call', () => {
    const channels: ChannelDef[] = [
      { id: '__proto__', title: 'PROTO', unit: 'V', range: { min: 0, max: 1 } },
    ];
    const { sidecar } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Proto',
      extractorNameFor: () => 'proto-extractor',
    });
    expect(Object.prototype.hasOwnProperty.call(sidecar, '__proto__')).toBe(true);
    expect(Object.keys(sidecar)).toEqual(['__proto__']);
    expect(sidecar['__proto__']).toEqual({ extractor: 'proto-extractor' });
  });
});

describe('xtceTelemetryExport — omissions are stated, not silent', () => {
  it('unsupported list is exactly the note, and the note is the XML comment', () => {
    const { xml, unsupported } = exportXtceTelemetryDictionary(CHANNEL_CATALOG.slice(0, 1), BUNDLED_OPTS);
    expect(unsupported).toEqual([XTCE_UNSUPPORTED_NOTE]);
    expect(xml).toContain(`<!-- ${XTCE_UNSUPPORTED_NOTE} -->`);
    expect(XTCE_UNSUPPORTED_NOTE).toContain('ContainerSet');
    expect(XTCE_UNSUPPORTED_NOTE).toContain('DataEncoding');
    expect(XTCE_UNSUPPORTED_NOTE).toContain('calibrators');
    expect(XTCE_UNSUPPORTED_NOTE).toContain('DefaultValue');
    // Finding 7: the generated header itself must state the basis — a reader
    // of the bare XML (no sidecar, no caller) still sees what this is based on.
    expect(XTCE_UNSUPPORTED_NOTE).toContain(
      'Telemetry dictionary based on XTCE 1.2 (ParameterTypeSet/ParameterSet subset; no containers, encodings, or calibrators)',
    );
    expect(XTCE_UNSUPPORTED_NOTE).not.toContain('XTCE compliant');
  });

  it('no DataEncoding/Calibrator/DefaultValue/ContainerSet markup is emitted', () => {
    const { xml } = exportXtceTelemetryDictionary(CHANNEL_CATALOG, BUNDLED_OPTS);
    const doc = parseXml(xml);
    expect(doc.querySelector('ContainerSet')).toBeNull();
    expect(doc.querySelector('DataEncoding')).toBeNull();
    expect(doc.querySelector('PolynomialCalibrator')).toBeNull();
    // DefaultValue is named in the header COMMENT (the honesty note) — as
    // markup it must appear nowhere. Strip the comment line first.
    const markup = xml.split('\n').filter((l) => !l.startsWith('<!--')).join('\n');
    expect(markup).not.toContain('DefaultValue');
    expect(markup).not.toContain('nominalValue');
  });

  it('empty unit omits UnitType; °C and % are sanitised per the published table', () => {
    const { xml } = exportXtceTelemetryDictionary(CHANNEL_CATALOG, BUNDLED_OPTS);
    const doc = parseXml(xml);
    const unitOf = (typeName: string) =>
      doc.querySelector(`FloatType[name="${typeName}"] > UnitType`)?.textContent;
    expect(unitOf('gnc-st1-lockType')).toBeUndefined();
    expect(unitOf('ttc-lockType')).toBeUndefined();
    expect(unitOf('comms-berType')).toBeUndefined();
    expect(unitOf('eps-batt-tType')).toBe('Cel');
    expect(unitOf('eps-socType')).toBe('Percent');
    expect(unitOf('gnc-rate-xType')).toBe('deg/s');
    expect(xml).not.toContain('°C');
  });

  it('static thresholds become warning/critical alarms; ValidRange is the plot domain', () => {
    const { xml } = exportXtceTelemetryDictionary(CHANNEL_CATALOG, BUNDLED_OPTS);
    const doc = parseXml(xml);
    const bus = doc.querySelector('FloatType[name="eps-bus-vType"]')!;
    expect(bus.querySelector('ValidRangeSet')?.getAttribute('minInclusive')).toBe('20');
    expect(bus.querySelector('ValidRangeSet')?.getAttribute('maxInclusive')).toBe('34');
    expect(bus.querySelector('HighAlarm[level="warning"]')?.querySelector('Value')?.textContent).toBe('30');
    expect(bus.querySelector('LowAlarm[level="critical"]')?.querySelector('Value')?.textContent).toBe('24');
    // A channel with no limits carries no alarms.
    const yaw = doc.querySelector('FloatType[name="gnc-yawType"]')!;
    expect(yaw.querySelectorAll('[class], HighAlarm, LowAlarm').length).toBe(0);
  });

  it('empty input yields a well-formed document with empty sets', () => {
    const { xml, sidecar } = exportXtceTelemetryDictionary([], {
      spaceSystemName: 'Empty',
      extractorNameFor: () => undefined,
    });
    const doc = parseXml(xml);
    expect(doc.querySelectorAll('ParameterTypeSet > *').length).toBe(0);
    expect(doc.querySelectorAll('ParameterSet > *').length).toBe(0);
    expect(Object.keys(sidecar).length).toBe(0);
  });

  it('non-finite range values are refused loudly instead of emitted as invalid XML numerics', () => {
    const channels: ChannelDef[] = [
      { id: 'bad-1', title: 'BAD', unit: 'V', range: { min: 0, max: Number.POSITIVE_INFINITY } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(channels, { spaceSystemName: 'Bad', extractorNameFor: () => undefined }),
    ).toThrow(/non-finite/);
  });

  it('prototype-chain unit names ("toString"/"constructor"/"__proto__") emit verbatim, no crash', () => {
    const channels: ChannelDef[] = [
      { id: 'u-1', title: 'U ONE', unit: 'toString', range: { min: 0, max: 1 } },
      { id: 'u-2', title: 'U TWO', unit: 'constructor', range: { min: 0, max: 1 } },
      { id: 'u-3', title: 'U THREE', unit: '__proto__', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Units',
      extractorNameFor: () => undefined,
    });
    const doc = parseXml(xml);
    const unitOf = (typeName: string) =>
      doc.querySelector(`FloatType[name="${typeName}"] > UnitType`)?.textContent;
    expect(unitOf('u-1Type')).toBe('toString');
    expect(unitOf('u-2Type')).toBe('constructor');
    expect(unitOf('u-3Type')).toBe('__proto__');
  });

  it('whitespace-only unit omits UnitType; padded " °C" trims and sanitises to Cel', () => {
    const channels: ChannelDef[] = [
      { id: 'blank-1', title: 'BLANK', unit: ' ', range: { min: 0, max: 1 } },
      { id: 'padded-1', title: 'PADDED', unit: ' °C', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Trim',
      extractorNameFor: () => undefined,
    });
    const doc = parseXml(xml);
    expect(doc.querySelector('FloatType[name="blank-1Type"] > UnitType')).toBeNull();
    expect(doc.querySelector('FloatType[name="padded-1Type"] > UnitType')?.textContent).toBe('Cel');
    expect(xml).not.toContain('°C');
  });

  it('duplicate channel ids are refused loudly', () => {
    const channels: ChannelDef[] = [
      { id: 'dup-1', title: 'ONE', unit: 'V', range: { min: 0, max: 1 } },
      { id: 'dup-1', title: 'TWO', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(channels, { spaceSystemName: 'Dup', extractorNameFor: () => undefined }),
    ).toThrow(/duplicate channel id/);
  });

  it('inverted or empty ranges are refused loudly', () => {
    const inverted: ChannelDef[] = [
      { id: 'inv-1', title: 'INV', unit: 'V', range: { min: 10, max: 0 } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(inverted, { spaceSystemName: 'Inv', extractorNameFor: () => undefined }),
    ).toThrow(/inverted or empty range/);
    const empty: ChannelDef[] = [
      { id: 'empty-1', title: 'EMPTY', unit: 'V', range: { min: 5, max: 5 } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(empty, { spaceSystemName: 'Empty', extractorNameFor: () => undefined }),
    ).toThrow(/inverted or empty range/);
  });

  it('crossing warning/redline bands and limits outside the range are refused loudly', () => {
    const crossing: ChannelDef[] = [
      {
        id: 'cross-1', title: 'CROSS', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnLow: 80, warnHigh: 20 },
      },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(crossing, { spaceSystemName: 'Cross', extractorNameFor: () => undefined }),
    ).toThrow(/crossing/);
    const outside: ChannelDef[] = [
      {
        id: 'outside-1', title: 'OUTSIDE', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnHigh: 120 },
      },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(outside, { spaceSystemName: 'Outside', extractorNameFor: () => undefined }),
    ).toThrow(/crossing/);
    const swappedSeverity: ChannelDef[] = [
      {
        id: 'sev-1', title: 'SEV', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnHigh: 90, redlineHigh: 80 },
      },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(swappedSeverity, { spaceSystemName: 'Sev', extractorNameFor: () => undefined }),
    ).toThrow(/crossing/);
  });

  it('cross-side bands that overlap are refused loudly (warnHigh vs redlineLow, warnLow vs redlineHigh)', () => {
    // Reviewer example: value 50 is >= warnHigh(20) AND <= redlineLow(80) —
    // simultaneously warning and critical — yet no same-side check fires.
    const highWarnLowCrit: ChannelDef[] = [
      {
        id: 'xband-1', title: 'XBAND', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnHigh: 20, redlineLow: 80 },
      },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(highWarnLowCrit, { spaceSystemName: 'XBand', extractorNameFor: () => undefined }),
    ).toThrow(/crossing high warning\/low redline/);
    const lowWarnHighCrit: ChannelDef[] = [
      {
        id: 'xband-2', title: 'XBAND2', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnLow: 80, redlineHigh: 20 },
      },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(lowWarnHighCrit, { spaceSystemName: 'XBand2', extractorNameFor: () => undefined }),
    ).toThrow(/crossing low warning\/high redline/);
    // Touching counts as crossing (bands must strictly nest, same as the
    // same-side checks): warnHigh == redlineLow leaves one value in both.
    const touching: ChannelDef[] = [
      {
        id: 'xband-3', title: 'XBAND3', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnHigh: 50, redlineLow: 50 },
      },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(touching, { spaceSystemName: 'XBand3', extractorNameFor: () => undefined }),
    ).toThrow(/crossing/);
    // Non-overlapping cross-side bands export fine: redlineLow(10) sits
    // strictly below warnHigh(20), so no value is in both bands.
    const okChannels: ChannelDef[] = [
      {
        id: 'xband-ok', title: 'XBAND OK', unit: 'V', range: { min: 0, max: 100 },
        limits: { warnHigh: 20, redlineLow: 10 },
      },
    ];
    const { xml } = exportXtceTelemetryDictionary(okChannels, {
      spaceSystemName: 'XBandOk',
      extractorNameFor: () => undefined,
    });
    parseXml(xml);
    expect(xml).toContain('<HighAlarm name="xband-ok-warning-high" level="warning">');
    expect(xml).toContain('<LowAlarm name="xband-ok-critical-low" level="critical">');
  });
});

describe('xtceTelemetryExport — emitted names must be NCNames', () => {
  const opts = { spaceSystemName: 'Names', extractorNameFor: () => undefined };

  it('a channel id with a space is refused loudly instead of emitting an invalid name', () => {
    const channels: ChannelDef[] = [
      { id: '123 bad', title: 'BAD', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() => exportXtceTelemetryDictionary(channels, opts)).toThrow(/not a valid NCName/);
  });

  it('a leading-digit id ("123-x", admitted upstream) is refused loudly', () => {
    const channels: ChannelDef[] = [
      { id: '123-x', title: 'BAD', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() => exportXtceTelemetryDictionary(channels, opts)).toThrow(/not a valid NCName/);
  });

  it('a control character in the id is refused loudly', () => {
    const channels: ChannelDef[] = [
      { id: 'a\tb', title: 'BAD', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() => exportXtceTelemetryDictionary(channels, opts)).toThrow(/not a valid NCName/);
  });

  it('valid NCName ids still export (letter/underscore start, hyphen/dot/digits inside)', () => {
    const channels: ChannelDef[] = [
      { id: 'a-1.x_y', title: 'OK', unit: 'V', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, opts);
    expect(xml).toContain('<FloatType name="a-1.x_yType">');
    expect(xml).toContain('<Parameter name="a-1.x_y"');
  });

  it('spaceSystemName is a display label, NOT an NCName: a leading-digit/space label still exports', () => {
    // Pinned choice: SpaceSystem/@name is XTCE NameType (free-form string),
    // not an NCName — gating it would break legitimate display labels.
    const channels: ChannelDef[] = [
      { id: 'ok-1', title: 'OK', unit: 'V', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: '123 My Bus & Co',
      extractorNameFor: () => undefined,
    });
    expect(parseXml(xml).documentElement.getAttribute('name')).toBe('123 My Bus & Co');
  });
});

describe('xtceTelemetryExport — unit lookup hardening', () => {
  it('lowercase spellings of known units map like the canonical ones', () => {
    const channels: ChannelDef[] = [
      { id: 'hz-1', title: 'FREQ', unit: 'hz', range: { min: 0, max: 1 } },
      { id: 'degc-1', title: 'TEMP', unit: '°c', range: { min: 0, max: 1 } },
      { id: 'mhz-1', title: 'FREQ2', unit: 'mhz', range: { min: 0, max: 1 } },
      { id: 'amps-1', title: 'CUR', unit: 'a', range: { min: 0, max: 1 } },
      { id: 'pwr-1', title: 'PWR', unit: 'w', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'UnitsFold',
      extractorNameFor: () => undefined,
    });
    const doc = parseXml(xml);
    const unitOf = (typeName: string) =>
      doc.querySelector(`FloatType[name="${typeName}"] > UnitType`)?.textContent;
    expect(unitOf('hz-1Type')).toBe('Hz');
    expect(unitOf('degc-1Type')).toBe('Cel');
    expect(unitOf('mhz-1Type')).toBe('MHz');
    expect(unitOf('amps-1Type')).toBe('A');
    expect(unitOf('pwr-1Type')).toBe('W');
    // The raw display spellings (degree sign included) leaked nowhere.
    expect(xml).not.toContain('°c');
    expect(xml).not.toContain('<UnitType>hz</UnitType>');
  });

  it('an unmapped unit containing a degree sign is refused loudly, not passed through raw', () => {
    const channels: ChannelDef[] = [
      { id: 'kelvin-1', title: 'TEMP', unit: '°K', range: { min: 0, max: 1 } },
    ];
    expect(() =>
      exportXtceTelemetryDictionary(channels, { spaceSystemName: 'Kelvin', extractorNameFor: () => undefined }),
    ).toThrow(/degree sign/);
  });

  it('an unmapped unit WITHOUT a degree sign still passes through verbatim (documented behaviour)', () => {
    const channels: ChannelDef[] = [
      { id: 'mystery-1', title: 'MYSTERY', unit: 'furlongs', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Mystery',
      extractorNameFor: () => undefined,
    });
    expect(parseXml(xml).querySelector('FloatType[name="mystery-1Type"] > UnitType')?.textContent).toBe('furlongs');
  });

  it('look-alike degree glyphs U+2218 (∘) and U+02DA (˚) in an unmapped unit are refused like U+00B0', () => {
    // Review residual 6: U+2218 RING OPERATOR and U+02DA RING ABOVE are
    // visually degree signs but the refusal checked only U+00B0, so
    // "∘C" / "˚C" leaked verbatim into <UnitType> — exactly the
    // non-portable spelling the degree-sign refusal exists to prevent.
    for (const [id, unit] of [
      ['ring-1', '∘C'],
      ['ring-2', '˚C'],
    ] as const) {
      const channels: ChannelDef[] = [
        { id, title: 'RING', unit, range: { min: 0, max: 1 } },
      ];
      expect(
        () => exportXtceTelemetryDictionary(channels, { spaceSystemName: 'Ring', extractorNameFor: () => undefined }),
        `unit ${JSON.stringify(unit)}`,
      ).toThrow(/degree sign/);
    }
  });

  it('the exact mapped unit "°C" still exports as Cel (bundled channels unaffected)', () => {
    const channels: ChannelDef[] = [
      { id: 'deg-1', title: 'DEG', unit: '°C', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, {
      spaceSystemName: 'Deg',
      extractorNameFor: () => undefined,
    });
    expect(parseXml(xml).querySelector('FloatType[name="deg-1Type"] > UnitType')?.textContent).toBe('Cel');
  });
});

describe('xtceTelemetryExport — NCName rest position matches XML 1.0 (review residual 5)', () => {
  const opts = { spaceSystemName: 'Names2', extractorNameFor: () => undefined };

  it('combining marks U+0300–U+036F and U+00B7/U+203F/U+2040 in the REST position export', () => {
    // XML 1.0 NCName rest class admits combining diacriticals
    // (U+0300–U+036F), U+00B7 MIDDLE DOT and U+203F–U+2040 connector
    // punctuation; the narrower pattern rejected all of them (safe
    // direction, but a parity gap: a decomposed-é id is a legal
    // NCName and was refused). The fix widens ONLY the rest class.
    const channels: ChannelDef[] = [
      { id: 'éx', title: 'DECOMPOSED', unit: 'V', range: { min: 0, max: 1 } },
      { id: 'a·b', title: 'MIDDOT', unit: 'V', range: { min: 0, max: 1 } },
      { id: 'a‿b', title: 'UNDERTIE', unit: 'V', range: { min: 0, max: 1 } },
      { id: 'a⁀b', title: 'CARET', unit: 'V', range: { min: 0, max: 1 } },
    ];
    const { xml } = exportXtceTelemetryDictionary(channels, opts);
    for (const id of ['éx', 'a·b', 'a‿b', 'a⁀b']) {
      expect(xml).toContain(`<FloatType name="${id}Type">`);
      expect(xml).toContain(`<Parameter name="${id}"`);
    }
    parseXml(xml);
  });

  it('forbidden code points stay refused: U+FFFE and C0 controls in the id, U+FFFE in the title', () => {
    // Widening the rest class must not weaken the other gates: NCName
    // still refuses non-name characters, and escapeXml's XML 1.0 Char
    // gate still refuses U+FFFE / C0 controls wherever they appear.
    const badId: ChannelDef[] = [
      { id: 'a￾b', title: 'BAD', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() => exportXtceTelemetryDictionary(badId, opts)).toThrow(/not a valid NCName/);
    const badTitle: ChannelDef[] = [
      { id: 'ok-1', title: 'bad￾title', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() => exportXtceTelemetryDictionary(badTitle, opts)).toThrow(/not representable in XML 1\.0/);
    const ctlTitle: ChannelDef[] = [
      { id: 'ok-2', title: 'bad\u0001title', unit: 'V', range: { min: 0, max: 1 } },
    ];
    expect(() => exportXtceTelemetryDictionary(ctlTitle, opts)).toThrow(/not representable in XML 1\.0/);
  });
});
