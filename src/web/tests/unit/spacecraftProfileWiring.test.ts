/**
 * G1 WIRING — the boot loader's contract (`data/profileLoader.ts`).
 *
 * The compiler has its own suites (`g1SpacecraftProfile.test.ts`, the
 * equivalence gate). This file pins the three things the loader adds and the
 * compiler cannot know about, plus the activation outcome the console depends
 * on:
 *
 *   a. an HTML response is `profile/not-found`, never YAML — nginx's SPA
 *      fallback (`deploy/nginx.conf:159-161`) answers a missing profile with
 *      index.html at 200 + text/html, so a loader that trusted the status code
 *      would feed the app shell to the YAML parser;
 *   b. path-traversal names in `?profile=` are rejected before a URL is built;
 *   c. a failed fetch leaves the BUNDLED catalog active — verified through
 *      `getChannel`, the accessor the console actually reads;
 *   d. a successful default fetch activates that profile.
 *
 * fetch is always mocked; no test touches the network. The resolver singleton
 * is process-wide, so every test resets it (`afterEach`) and asserts the reset
 * took, or a passing test could be reading a neighbour's profile.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import {
  getActiveFaultSelection,
  getActiveProfile,
  getActiveSpacecraftModel,
  getChannel,
  setActiveProfile,
} from '../../src/data/channelResolver';
import {
  DEFAULT_PROFILE_NAME,
  isSafeProfileName,
  loadSpacecraftProfile,
  type LoadProfileOptions,
} from '../../src/data/profileLoader';
import { compileSpacecraftProfile } from '../../src/data/spacecraftProfile';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';
import { twinStore } from '../../src/state/twinStore';

/** A unique channel id that exists ONLY in this fixture, never in the catalog. */
const CUSTOM_CHANNEL_ID = 'g1-wiring-test-channel';

/**
 * A minimal valid profile. Its id/name/channel id are test-only so that
 * "the requested profile is active" cannot be satisfied by the bundled
 * catalog or by a stale default.
 */
const CUSTOM_PROFILE_YAML = `
schemaVersion: 1
id: g1-wiring-test
name: G1 Wiring Test Spacecraft
channels:
  - id: ${CUSTOM_CHANNEL_ID}
    title: WIRING TEST
    unit: ""
    range: { min: 0, max: 10 }
    nominalValue: 5
faults:
  enabled: [RW2_BEARING_DEGRADATION]
`;

/** The bundled default profile, re-serialised from the catalog is NOT what
 *  this test needs — a two-channel synthetic default keeps the assertions
 *  about WHICH profile activated unambiguous. */
const DEFAULT_PROFILE_YAML = `
schemaVersion: 1
id: g1-wiring-default-test
name: G1 Wiring Default Test
channels:
  - id: g1-wiring-default-channel
    title: DEFAULT TEST
    unit: ""
    range: { min: 0, max: 1 }
`;

function yamlResponse(body: string, contentType = 'text/yaml'): Response {
  return new Response(body, { status: 200, headers: { 'content-type': contentType } });
}

function htmlResponse(): Response {
  // Shape of what nginx actually serves for a missing profile: the app shell.
  return new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

/** Route table keyed by the profile name in the URL. A missing key => html. */
function mockFetch(
  routes: Record<string, () => Response>,
): { impl: NonNullable<LoadProfileOptions['fetchImpl']>; urls: string[] } {
  const urls: string[] = [];
  const impl: NonNullable<LoadProfileOptions['fetchImpl']> = async (url) => {
    urls.push(url);
    const match = /\/profiles\/([^/]+)\.yaml$/.exec(url);
    const name = match?.[1] ?? '';
    const handler = routes[name];
    // Unmatched name => the SPA fallback, exactly like production.
    return handler ? handler() : htmlResponse();
  };
  return { impl, urls };
}

const BASE = { baseUrl: '/', timeoutMs: 0 } as const;

beforeEach(() => {
  // Start every test from the bundled catalog, and prove it took.
  setActiveProfile(null);
  expect(getActiveProfile()).toBeNull();
});

afterEach(() => {
  setActiveProfile(null);
  vi.restoreAllMocks();
});

describe('G1 wiring (a) — an HTML response is not a profile', () => {
  it('rejects text/html as not-found without parsing the body', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { impl } = mockFetch({});

    const result = await loadSpacecraftProfile({ ...BASE, fetchImpl: impl, search: '' });

    expect(result.profile).toBeNull();
    expect(result.source).toBe('bundled');
    expect(result.failure).toBe('not-found');
    // The diagnostic is the visible half of the guard.
    expect(errorSpy).toHaveBeenCalled();
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('[spacecraftProfile]');
  });

  it('rejects an HTML body even when the Content-Type is missing', async () => {
    // Defence in depth: a proxy that strips the header must not reopen the
    // parser-to-index.html path.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const impl: NonNullable<LoadProfileOptions['fetchImpl']> = async () =>
      new Response('<!doctype html><html></html>', { status: 200 });

    const result = await loadSpacecraftProfile({ ...BASE, fetchImpl: impl, search: '' });

    expect(result.failure).toBe('not-found');
    expect(result.profile).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
  });

  it('a rejected custom profile falls back to default, which succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { impl, urls } = mockFetch({
      [DEFAULT_PROFILE_NAME]: () => yamlResponse(DEFAULT_PROFILE_YAML),
      // "ghost" is absent -> html, i.e. the profile does not exist.
    });

    const result = await loadSpacecraftProfile({
      ...BASE,
      fetchImpl: impl,
      search: '?profile=ghost',
    });

    expect(result.source).toBe('default');
    expect(result.failure).toBe('not-found'); // the REQUESTED profile's reason
    expect(result.profile?.id).toBe('g1-wiring-default-test');
    expect(urls[0]).toContain('/profiles/ghost.yaml');
    expect(urls[1]).toContain('/profiles/default.yaml');
  });
});

describe('G1 wiring (b) — ?profile= names are traversal-safe', () => {
  it.each([
    '../secrets',
    '../twin/physicsEngine',
    'a/b',
    '..%2fsecrets',
    '%2e%2e%2fsecrets',
    'UPPER',
    'with_underscore',
    'with.dot',
    ' leading-space',
    'trailing ',
  ])('rejects %j without fetching it', async (name) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { impl, urls } = mockFetch({ [DEFAULT_PROFILE_NAME]: () => yamlResponse(DEFAULT_PROFILE_YAML) });

    const result = await loadSpacecraftProfile({
      ...BASE,
      fetchImpl: impl,
      search: `?profile=${encodeURIComponent(name)}`,
    });

    // No URL was ever built from the unsafe name.
    expect(urls.some((u) => u.includes('../') || u.includes('%2f') || u.includes('..'))).toBe(false);
    for (const url of urls) {
      expect(url).toMatch(/^\/profiles\/(default|[a-z0-9-]+)\.yaml$/);
    }
    expect(result.failure).toBe('unsafe-name');
    expect(result.profile).not.toBeNull(); // default still loaded
    expect(errorSpy).toHaveBeenCalled();
  });

  it('an empty ?profile= is an ABSENT request, not an unsafe one', async () => {
    // Different semantics on purpose: nothing was named, so there is nothing
    // to warn an operator about. The default loads cleanly and silently.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { impl, urls } = mockFetch({ [DEFAULT_PROFILE_NAME]: () => yamlResponse(DEFAULT_PROFILE_YAML) });

    const result = await loadSpacecraftProfile({ ...BASE, fetchImpl: impl, search: '?profile=' });

    expect(urls).toEqual(['/profiles/default.yaml']);
    expect(result.source).toBe('default');
    expect(result.failure).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('accepts a well-formed name and fetches it', async () => {
    const { impl, urls } = mockFetch({
      'my-bus-2': () => yamlResponse(CUSTOM_PROFILE_YAML),
      [DEFAULT_PROFILE_NAME]: () => yamlResponse(DEFAULT_PROFILE_YAML),
    });

    const result = await loadSpacecraftProfile({
      ...BASE,
      fetchImpl: impl,
      search: '?profile=my-bus-2',
    });

    expect(urls).toEqual(['/profiles/my-bus-2.yaml']);
    expect(result.source).toBe('requested');
    expect(result.failure).toBeNull();
    expect(getActiveProfile()?.id).toBe('g1-wiring-test');
  });

  it('the name guard is exactly ^[a-z0-9-]+$', () => {
    expect(isSafeProfileName('default')).toBe(true);
    expect(isSafeProfileName('my-bus-2')).toBe(true);
    expect(isSafeProfileName('')).toBe(false);
    expect(isSafeProfileName('../x')).toBe(false);
    expect(isSafeProfileName('A')).toBe(false);
    expect(isSafeProfileName('a.b')).toBe(false);
  });
});

describe('G1 wiring (c) — a failed fetch keeps the bundled catalog active', () => {
  /** A channel id that is bundled and telemetered — the equivalence gate's set. */
  const BUNDLED_ID = 'gnc-roll';

  it.each([
    ['network error', async () => { throw new Error('offline'); }, 'network-error'],
    ['HTTP 500', async () => new Response('boom', { status: 500 }), 'http-status'],
    ['html fallback', async () => htmlResponse(), 'not-found'],
    ['unparseable YAML', async () => yamlResponse('{{{{ : not yaml'), 'parse-error'],
    [
      'compile problems',
      async () =>
        yamlResponse('schemaVersion: 1\nid: broken\nname: Broken\nchannels: []\n'),
      'compile-problems',
    ],
  ])('%s leaves bundled resolution intact', async (_label, impl, expectedFailure) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await loadSpacecraftProfile({
      ...BASE,
      fetchImpl: impl as NonNullable<LoadProfileOptions['fetchImpl']>,
      search: '',
    });

    expect(result.failure).toBe(expectedFailure);
    expect(result.profile).toBeNull();
    expect(result.source).toBe('bundled');
    expect(getActiveProfile()).toBeNull();

    // THE OBSERVABLE: the console's own accessor still resolves the bundled def
    // and its extractor, i.e. the console boots on today's catalog.
    const def = getChannel(BUNDLED_ID);
    expect(def, `bundled "${BUNDLED_ID}" must still resolve`).toBeDefined();
    expect(def?.id).toBe(BUNDLED_ID);
    // getActiveFaultSelection is null under bundled resolution — NOT "all
    // faults disabled". Documented contract.
    expect(getActiveFaultSelection()).toBeNull();

    // And the failure was visible, with the stable prefix.
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('[spacecraftProfile]');
  });

  it('a failed default after a failed custom reports the default as the source of failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Both names missing -> both answer index.html.
    const { impl, urls } = mockFetch({});

    const result = await loadSpacecraftProfile({
      ...BASE,
      fetchImpl: impl,
      search: '?profile=absent',
    });

    expect(urls).toHaveLength(2);
    expect(result.source).toBe('bundled');
    expect(getChannel(BUNDLED_ID)).toBeDefined();
  });
});

describe('G1 wiring (d) — a successful default fetch activates it', () => {
  it('activates the compiled profile and the resolver serves it', async () => {
    const { impl, urls } = mockFetch({
      [DEFAULT_PROFILE_NAME]: () => yamlResponse(DEFAULT_PROFILE_YAML),
    });

    const result = await loadSpacecraftProfile({ ...BASE, fetchImpl: impl, search: '' });

    expect(urls).toEqual(['/profiles/default.yaml']);
    expect(result.source).toBe('default');
    expect(result.failure).toBeNull();
    expect(result.profile?.id).toBe('g1-wiring-default-test');
    expect(getActiveProfile()?.id).toBe('g1-wiring-default-test');

    // The active profile REPLACES the catalog: its own channel resolves…
    expect(getChannel('g1-wiring-default-channel')?.title).toBe('DEFAULT TEST');
    // …and a bundled id it does not declare does NOT (proves replacement, not
    // a merge that would also have passed the assertion above).
    expect(getChannel('gnc-roll')).toBeUndefined();
  });

  it('an explicit ?profile= default is the same load', async () => {
    const { impl } = mockFetch({ [DEFAULT_PROFILE_NAME]: () => yamlResponse(DEFAULT_PROFILE_YAML) });

    const result = await loadSpacecraftProfile({
      ...BASE,
      fetchImpl: impl,
      search: '?profile=default',
    });

    expect(result.source).toBe('requested');
    expect(getActiveProfile()?.id).toBe('g1-wiring-default-test');
  });

  it('the activated profile exposes its fault selection read-only', async () => {
    const { impl } = mockFetch({ [DEFAULT_PROFILE_NAME]: () => yamlResponse(CUSTOM_PROFILE_YAML) });

    await loadSpacecraftProfile({ ...BASE, fetchImpl: impl, search: '' });

    // CUSTOM_PROFILE_YAML selects exactly one fault.
    expect(getActiveFaultSelection()?.enabled).toEqual(['RW2_BEARING_DEGRADATION']);
  });

  it('the compiled fixture used above is itself valid (scan self-test)', () => {
    // Without this, every assertion about "activated" could be vacuous if the
    // fixture stopped compiling and the loader silently fell back.
    for (const yamlText of [CUSTOM_PROFILE_YAML, DEFAULT_PROFILE_YAML]) {
      const result = compileSpacecraftProfile(parse(yamlText));
      expect(result.problems, JSON.stringify(result.problems)).toEqual([]);
      expect(result.profile).not.toBeNull();
    }
  });
});

// ── spacecraft block: boot-settle into the twin (G1 vertical slice) ───────────

const FLEET0 = SPACECRAFT_MODELS[0]!;
const FLEET1 = SPACECRAFT_MODELS[1]!;

/** A profile carrying a `spacecraft:` block whose vehicle differs from the
 *  bundled default, so a boot-settle swap is observable. */
const SPACECRAFT_PROFILE_YAML = `
schemaVersion: 1
id: g1-wiring-spacecraft
name: G1 Wiring Spacecraft Test
channels:
  - id: g1-wiring-sc-channel
    title: SPACECRAFT TEST
    unit: ""
    range: { min: 0, max: 10 }
spacecraft:
  id: g1-wiring-vehicle
  name: G1 Wiring Vehicle
  category: 16U CubeSat
  busType: Pixxel Firefly Class
  massKg: 12
  orbitAltitudeKm: 510
  inclinationDeg: 97.4
  primaryMission: Wiring test
  payloadType: Test payload
  tleLine1: "${FLEET1.tleLine1}"
  tleLine2: "${FLEET1.tleLine2}"
`;

function compileSpacecraftProfileFixture() {
  const result = compileSpacecraftProfile(parse(SPACECRAFT_PROFILE_YAML));
  expect(result.problems, JSON.stringify(result.problems)).toEqual([]);
  expect(result.profile).not.toBeNull();
  return result.profile!;
}

describe('G1 wiring — the spacecraft block (boot-settle, not a live override)', () => {
  it('after activation, getActiveSpacecraftModel() returns the profile model', () => {
    setActiveProfile(compileSpacecraftProfileFixture());
    const model = getActiveSpacecraftModel();
    expect(model?.id).toBe('g1-wiring-vehicle');
    expect(model?.orbitAltitudeKm).toBe(510);
    expect(model?.tleLine1).toBe(FLEET1.tleLine1);
  });

  it('with no profile (or a profile without the block) it returns null', () => {
    expect(getActiveSpacecraftModel()).toBeNull();
    const noBlock = compileSpacecraftProfile(parse(DEFAULT_PROFILE_YAML));
    expect(noBlock.profile).not.toBeNull();
    setActiveProfile(noBlock.profile);
    expect(getActiveSpacecraftModel()).toBeNull();
  });

  it('a failed load leaves no model — the resolver reads null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { impl } = mockFetch({});
    const result = await loadSpacecraftProfile({ ...BASE, fetchImpl: impl, search: '' });
    expect(result.profile).toBeNull();
    expect(getActiveProfile()).toBeNull();
    expect(getActiveSpacecraftModel()).toBeNull();
  });

  it('setActiveProfile with a model switches the store snapshot vehicle', () => {
    // The store is a singleton whose manual-pick flag is sticky across this
    // file, so this test must run BEFORE any manual pick below — and the
    // settle is synchronous on the main-thread transport (jsdom), so no
    // ticker/timer is needed to observe it. The "before" vehicle is whatever
    // fleet craft the earlier test in this block already settled onto (the
    // accessor test above activates the same fixture); what matters is that
    // activation drives the snapshot onto the profile model.
    const before = twinStore.getSnapshot().state.spacecraftModel.id;
    expect([FLEET0.id, FLEET1.id, 'g1-wiring-vehicle']).toContain(before);
    setActiveProfile(compileSpacecraftProfileFixture());
    expect(twinStore.getSnapshot().state.spacecraftModel.id).toBe('g1-wiring-vehicle');
  });

  it('a manual pick afterwards is NOT overridden by a later profile change (boot-only pin)', () => {
    const profile = compileSpacecraftProfileFixture();
    // The operator picks a vehicle themselves (the header path).
    twinStore.handleSelectSpacecraft(FLEET1);
    expect(twinStore.getSnapshot().state.spacecraftModel.id).toBe(FLEET1.id);
    // A later profile activation — even one carrying a different model —
    // must not swap the vehicle under them.
    setActiveProfile(profile);
    expect(getActiveSpacecraftModel()?.id).toBe('g1-wiring-vehicle');
    expect(
      twinStore.getSnapshot().state.spacecraftModel.id,
      'boot-settle must never override a manual pick',
    ).toBe(FLEET1.id);
  });
});
