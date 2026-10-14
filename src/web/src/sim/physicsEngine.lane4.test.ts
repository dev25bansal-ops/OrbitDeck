/**
 * LANE-4 (web-spaceweather) — defect 1: the engine's live-feed cache never expired.
 *
 * ── The defect ─────────────────────────────────────────────────────────────
 * `SatelliteDigitalTwin` polls NOAA on a 30 s cadence and repaints the captured
 * values into `state.spaceWeather` on EVERY 10 Hz tick. Before LANE-4 it kept
 * two plain fields, `cachedLiveKp` / `cachedLiveXray`, with no record of WHEN
 * they were captured and no gate on the repaint — so once the upstream died,
 * the last value kept painting forever. An operator watching a frozen Kp had no
 * way to distinguish it from a quiet Sun, and `liveTelemetryService` had already
 * documented that residual hazard against itself (see its header comment,
 * "Residual hazard this file cannot close ... physicsEngine.ts keeps its OWN
 * cachedLiveKp / cachedLiveXray ... and writes them into state.spaceWeather on
 * every tick with no age attached").
 *
 * ── What is pinned here ────────────────────────────────────────────────────
 *   1. A fresh capture paints and is NOT stale.
 *   2. Once the local TTL passes, the value stops painting AND says so — the
 *      reading is deliberately LEFT ON SCREEN, because a blank Kp reads as "no
 *      geomagnetic activity", which is a different wrong answer.
 *   3. A feed that stops returning anything expires on the local TTL alone.
 *   4. A stable-but-fresh feed stays fresh — a quiet Sun is not a stale feed.
 *   5. The gateway's own `stale` verdict is honoured even when the local TTL has
 *      not expired — the 4 s /api/spaceweather response can succeed while the
 *      cache underneath it is hours old.
 *   6. A determinism-locked twin (`enableLiveFeeds: false`) never sets the
 *      freshness fields at all, so replay hashes are unaffected.
 *
 * The two independent gates are the whole design: the LOCAL TTL covers a feed
 * that stopped answering, the SERVER VERDICT covers a feed the gateway is still
 * answering with out of a dead cache. Neither alone is sufficient.
 *
 * Fake timers + a stubbed `fetch`: no network, no wall-clock flake.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SatelliteDigitalTwin, parseLiveSpaceWeather, LIVE_FEED_TTL_MS } from './physicsEngine';

const EPOCH = 1_700_000_000_000;

/** A /api/spaceweather payload shaped exactly like the gateway's. */
const feedBody = (kpIndex: number, extra: Record<string, unknown> = {}) => ({
  kpIndex,
  xray: { fluxClass: 'B', fluxMagnitude: 4e-6 },
  ...extra,
});

/**
 * Stub the gateway proxy. `kpIndex: null` models a gateway that is answering
 * 200 with no usable reading, which is what the route does while upstream is
 * down but the cache is still warm — the exact state that used to repaint.
 *
 * `globalThis` rather than `global`: this file is colocated under src/ and is
 * typechecked by tsconfig.app.json, which does not pull in @types/node's
 * `global`. The hand-written in-memory twin is loaded from the same source, so
 * a `window.fetch` stub would not be seen by it.
 */
const stubProxy = (body: unknown): void => {
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => body,
  })) as unknown as typeof fetch;
};

/** A twin with live polling ON, whose initial poll has settled. */
const twinWithFeed = async (body: unknown): Promise<SatelliteDigitalTwin> => {
  stubProxy(body);
  const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: true });
  // The constructor fires the first poll directly (not via a timer), so flush
  // microtasks and any 0 ms timers the fetch chain left behind.
  await vi.advanceTimersByTimeAsync(0);
  return twin;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('LANE-4 — a captured live feed stops painting once it is stale', () => {
  it('a fresh capture paints and reports itself fresh', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const twin = await twinWithFeed(feedBody(5, { kpStale: false, kpAgeMs: 0 }));

    twin.update(0.1);
    const sw = twin.getState().spaceWeather;
    expect(sw.kpIndex).toBe(5);
    expect(sw.solarXrayFlux).toBe('B');
    expect(sw.kpFeedStale).toBe(false);
    expect(sw.xrayFeedStale).toBe(false);
    expect(sw.kpFeedAgeMs).toBeLessThan(LIVE_FEED_TTL_MS);
    twin.destroy();
  });

  it('stops repainting and flags stale after the TTL, leaving the value readable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const twin = await twinWithFeed(feedBody(5));

    twin.update(0.1);
    expect(twin.getState().spaceWeather.kpIndex).toBe(5);
    expect(twin.getState().spaceWeather.kpFeedStale).toBe(false);

    // Upstream now answers 200 with nothing usable — the poll still "succeeds",
    // so nothing upstream marks the feed as failing.
    stubProxy({ kpIndex: null, xray: null });
    vi.setSystemTime(EPOCH + LIVE_FEED_TTL_MS + 1_000);
    await vi.advanceTimersByTimeAsync(30_000);
    twin.update(0.1);

    const sw = twin.getState().spaceWeather;
    // The last real reading is STILL on screen — blanking it would read as a
    // quiet Sun, which is its own lie.
    expect(sw.kpIndex).toBe(5);
    // ...but it is now declared stale, with an age past the window.
    expect(sw.kpFeedStale).toBe(true);
    expect(sw.kpFeedAgeMs).toBeGreaterThanOrEqual(LIVE_FEED_TTL_MS);
    twin.destroy();
  });

  it('keeps a STABLE but freshly-polled feed alive', async () => {
    // The counterweight to the TTL test, and the reason the TTL is not
    // "stamp only on change": a real Kp sits at one value for hours. The live
    // logs show `Kp updated: latest 3.33` repeating for well over an hour while
    // the feed is perfectly healthy. Expiring a stable reading would mark the
    // quietest, calmest Sun as the stalest feed on the console.
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const twin = await twinWithFeed(feedBody(3, { kpStale: false, kpAgeMs: 0 }));

    stubProxy(feedBody(3, { kpStale: false, kpAgeMs: 0 }));
    vi.setSystemTime(EPOCH + 60 * 60_000);
    await vi.advanceTimersByTimeAsync(30_000);
    twin.update(0.1);

    expect(twin.getState().spaceWeather.kpIndex).toBe(3);
    expect(twin.getState().spaceWeather.kpFeedStale).toBe(false);
    twin.destroy();
  });

  it('expires a feed whose polls stop returning anything at all', async () => {
    // The case the LOCAL TTL exists for, and it is the one the gateway's `stale`
    // flag cannot cover: the gateway itself goes away, so there is no verdict to
    // read and no re-stamp either — the TTL has to run on its own clock.
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const twin = await twinWithFeed(feedBody(5));

    twin.update(0.1);
    expect(twin.getState().spaceWeather.kpFeedStale).toBe(false);

    // Gateway unreachable: the proxy leg throws and the direct fallback yields
    // nothing, so `proxyKp.kp` is null and the capture clock is left alone.
    globalThis.fetch = (async () => {
      throw new Error('gateway down');
    }) as unknown as typeof fetch;

    vi.setSystemTime(EPOCH + LIVE_FEED_TTL_MS + 1_000);
    await vi.advanceTimersByTimeAsync(30_000);
    twin.update(0.1);

    const sw = twin.getState().spaceWeather;
    expect(sw.kpFeedStale).toBe(true);
    expect(sw.kpFeedAgeMs).toBeGreaterThanOrEqual(LIVE_FEED_TTL_MS);
    expect(sw.kpIndex).toBe(5); // last real reading, still readable, now labelled
    twin.destroy();
  });

  it('honours the gateway stale verdict before the local TTL expires', async () => {
    // The 4 s /api/spaceweather request can succeed while the cache underneath is
    // well past the gateway's own freshness window. Local TTL alone would miss
    // this; the server verdict is the second, independent gate.
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    const twin = await twinWithFeed(
      feedBody(5, { kpStale: true, kpAgeMs: 45 * 60_000, xrayStale: false, xrayAgeMs: 0 }),
    );

    twin.update(0.1);
    const sw = twin.getState().spaceWeather;
    expect(sw.kpFeedStale).toBe(true);
    // Staleness is PER FEED, not one shared flag: X-ray was reported fresh and
    // must not be dragged down by Kp being stale (liveTelemetryService's
    // NEW-LTS-1 records why a combined boolean is wrong here).
    expect(sw.kpIndex).toBe(1.0); // nominal seed retained — the stale value never painted
    expect(sw.xrayFeedStale).toBe(false);
    twin.destroy();
  });

  it('leaves the freshness fields absent on a determinism-locked twin', async () => {
    // Absent means "nominal/synthetic", which is the truth for every replay and
    // scripted run. Setting them from a wall clock here would make two runs of
    // the same replay differ — the contract the determinism suites depend on.
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    stubProxy(feedBody(5));
    const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: EPOCH, enableLiveFeeds: false });
    twin.update(0.1);

    const sw = twin.getState().spaceWeather;
    expect(sw.kpFeedAgeMs).toBeUndefined();
    expect(sw.kpFeedStale).toBeUndefined();
    expect(sw.xrayFeedAgeMs).toBeUndefined();
    expect(sw.xrayFeedStale).toBeUndefined();
    twin.destroy();
  });
});

describe('LANE-4 — parseLiveSpaceWeather carries the gateway freshness through', () => {
  it('reads ageMs/stale when the gateway sends them', () => {
    const parsed = parseLiveSpaceWeather(feedBody(4, { kpStale: true, kpAgeMs: 900_000, xrayStale: false, xrayAgeMs: 0 }));
    expect(parsed.kp).toBe(4);
    expect(parsed.kpStale).toBe(true);
    expect(parsed.kpAgeMs).toBe(900_000);
    expect(parsed.xrayStale).toBe(false);
  });

  it('leaves freshness UNDEFINED — not false, not 0 — when the payload omits it', () => {
    // An older gateway sends neither field. Defaulting to `false`/`0` would
    // render an unknown-age feed as brand new, which is the exact lie LANE-4
    // removes. `undefined` is also what keeps the pre-LANE-4 `toEqual` contract
    // intact for payloads that carry no freshness.
    const parsed = parseLiveSpaceWeather({ kpIndex: 3, xray: null });
    expect(parsed.kp).toBe(3);
    expect(parsed.kpStale).toBeUndefined();
    expect(parsed.kpAgeMs).toBeUndefined();
    expect(parsed.xrayStale).toBeUndefined();
    expect(parsed.xrayAgeMs).toBeUndefined();
  });

  it('rejects a non-boolean stale rather than trusting it', () => {
    // An upstream body is untrusted input (see the D-09 header). A truthy string
    // must not become a stale verdict, and NaN must not become an age.
    const parsed = parseLiveSpaceWeather({ kpIndex: 3, kpStale: 'yes', kpAgeMs: Number.NaN });
    expect(parsed.kpStale).toBeUndefined();
    expect(parsed.kpAgeMs).toBeUndefined();
  });
});
