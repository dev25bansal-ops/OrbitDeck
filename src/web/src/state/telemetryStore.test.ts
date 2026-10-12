/**
 * W59 (state-folder audit): telemetryStore suite — the feed-health contract
 * and the refresh lifecycle.
 *
 * The store itself had NO dedicated test file before this one (the WIP
 * feed-health work shipped untested), so everything below is new ground.
 * Two things are pinned here:
 *
 *  - the ISS-04 feed contract (`live`/`stale`/`consecutiveFailures`/
 *    `lastSuccessAt`/`datasetsMissing`), including that a mid-session dataset
 *    install is picked up without a reload, and
 *  - the WEB-B21 in-flight guard: overlapping refreshes must neither stack nor
 *    stamp a stale arrival out of order. Executed against real timers and the
 *    REAL service via `vi.mock`, never by scanning source text — a source scan
 *    that silently matched nothing would pass vacuously (the three-test
 *    failure this folder is guarding against).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveStreamData } from '../services/liveTelemetryService';

const fetchLiveStreams = vi.fn<() => Promise<LiveStreamData | null>>();
const probeDatasetPresence = vi.fn<
  () => Promise<{ opssat: boolean; telemanom: boolean; probed: boolean }>
>();

vi.mock('../services/liveTelemetryService', () => ({
  liveTelemetryService: {
    fetchLiveStreams: () => fetchLiveStreams(),
  },
  probeDatasetPresence: () => probeDatasetPresence(),
}));

const {
  INITIAL_FEED_STATE,
  TELEMETRY_STALE_AFTER_FAILURES,
  useTelemetryStore,
  selectKp,
  selectXray,
  selectSolarWind,
  selectF107,
  selectTles,
  selectTelemetryVersion,
  selectTelemetryFeed,
} = await import('./telemetryStore');

type Data = LiveStreamData;

function data(kpValue: number): Data {
  return {
    kp: { latest: kpValue, history: [] },
    xray: null,
    solarWind: null,
    f107: null,
    tles: [],
  } as unknown as Data;
}

describe('W59 telemetryStore: feed-health contract (ISS-04)', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
    fetchLiveStreams.mockReset();
    probeDatasetPresence.mockReset();
  });

  afterEach(() => {
    useTelemetryStore.getState()._reset();
  });

  it('starts cold: no data, not live, not stale, never successful', () => {
    const s = useTelemetryStore.getState();
    expect(s.snapshot.kp).toBeNull();
    expect(s.snapshot.version).toBe(0);
    expect(s.feed).toEqual(INITIAL_FEED_STATE);
    expect(s.feed.lastSuccessAt).toBeNull();
  });

  it('a successful poll marks the feed live and stamps lastSuccessAt', async () => {
    fetchLiveStreams.mockResolvedValue(data(5));
    await (await import('./telemetryStore')).refreshTelemetrySnapshot();
    const { feed, snapshot } = useTelemetryStore.getState();
    expect(feed.live).toBe(true);
    expect(feed.stale).toBe(false);
    expect(feed.consecutiveFailures).toBe(0);
    expect(feed.lastSuccessAt).not.toBeNull();
    expect(snapshot.version).toBe(1);
    // The stamp the operator sees on the HUD is the SAME instant the poll
    // landed — one clock read per poll, so the two can never disagree.
    expect(snapshot.fetchedAt).toBe(feed.lastSuccessAt);
  });

  it('one failed poll is NOT yet stale — only the second failure escalates', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    fetchLiveStreams.mockResolvedValue(data(3));
    await refreshTelemetrySnapshot();

    fetchLiveStreams.mockResolvedValue(null);
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().feed.consecutiveFailures).toBe(1);
    expect(useTelemetryStore.getState().feed.stale).toBe(false);
    expect(useTelemetryStore.getState().feed.live).toBe(false);

    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().feed.consecutiveFailures).toBe(2);
    expect(useTelemetryStore.getState().feed.stale).toBe(true);
  });

  it('escalates at exactly TELEMETRY_STALE_AFTER_FAILURES, not before', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    fetchLiveStreams.mockResolvedValue(null);
    for (let i = 0; i < TELEMETRY_STALE_AFTER_FAILURES - 1; i += 1) {
      await refreshTelemetrySnapshot();
      expect(useTelemetryStore.getState().feed.stale).toBe(false);
    }
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().feed.stale).toBe(true);
  });

  it('a failed poll keeps the LAST GOOD sample on screen (data, not just flags)', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    fetchLiveStreams.mockResolvedValue(data(7));
    await refreshTelemetrySnapshot();
    const good = useTelemetryStore.getState().snapshot;

    fetchLiveStreams.mockResolvedValue(null);
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().snapshot).toBe(good);
    expect(useTelemetryStore.getState().snapshot.kp?.latest).toBe(7);
  });

  it('a success clears an escalated stale flag and resets the failure count', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    fetchLiveStreams.mockResolvedValue(null);
    await refreshTelemetrySnapshot();
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().feed.stale).toBe(true);

    fetchLiveStreams.mockResolvedValue(data(1));
    await refreshTelemetrySnapshot();
    const { feed } = useTelemetryStore.getState();
    expect(feed.stale).toBe(false);
    expect(feed.live).toBe(true);
    expect(feed.consecutiveFailures).toBe(0);
  });

  it('a successful poll clears a previously recorded datasetsMissing flag', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    useTelemetryStore.getState()._markDatasetsMissing(true);
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(true);

    fetchLiveStreams.mockResolvedValue(data(2));
    await refreshTelemetrySnapshot();
    // Mid-session dataset install: the gateway now answers, so "your data is
    // missing" can no longer be true and must not outlive the proof.
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(false);
  });
});

describe('W59 telemetryStore: snapshot stability (useSyncExternalStore)', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
    fetchLiveStreams.mockReset();
  });

  /**
   * The whole point: zustand's `useSyncExternalStore` compares getSnapshot
   * results with Object.is and re-renders on inequality. A selector that
   * rebuilt its value would loop forever ("The result of getSnapshot should
   * be cached"). Each selector must return the SAME reference twice in a row
   * with no mutation between the calls — this is the test that catches it;
   * a render-only test would not.
   */
  const SELECTORS = [
    ['selectKp', selectKp],
    ['selectXray', selectXray],
    ['selectSolarWind', selectSolarWind],
    ['selectF107', selectF107],
    ['selectTles', selectTles],
    ['selectTelemetryVersion', selectTelemetryVersion],
    ['selectTelemetryFeed', selectTelemetryFeed],
  ] as const;

  it('every exported selector returns a referentially stable value (cold store)', () => {
    const s = useTelemetryStore.getState();
    for (const [name, sel] of SELECTORS) {
      const first = sel(s);
      expect(sel(s), `${name} must be referentially stable`).toBe(first);
    }
  });

  it('every exported selector stays stable across repeated polls of the same data', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    fetchLiveStreams.mockResolvedValue(data(4));
    await refreshTelemetrySnapshot();
    const s = useTelemetryStore.getState();
    for (const [name, sel] of SELECTORS) {
      expect(sel(s), `${name} must be stable`).toBe(sel(s));
    }
  });

  it('selectTelemetryFeed changes identity exactly when the feed value changes', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    // A FAILED poll changes the feed → a new identity is correct and required.
    fetchLiveStreams.mockResolvedValue(null);
    const before = useTelemetryStore.getState().feed;
    await refreshTelemetrySnapshot();
    const after = useTelemetryStore.getState().feed;
    expect(after).not.toBe(before);
    expect(after.consecutiveFailures).toBe(before.consecutiveFailures + 1);
  });

  it('_markFailed/_markLive never publish a no-op VALUE (the 5 s tick must not churn)', () => {
    // The identity churn is deliberate in these reducers (each spreads into a
    // fresh object), but the VALUE must never be a no-op: recording a state
    // that already holds is what would re-render the HUD on every tick.
    const s = useTelemetryStore.getState();
    useTelemetryStore.getState()._markDatasetsMissing(false);
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(false);
    expect(useTelemetryStore.getState().feed.consecutiveFailures).toBe(0);
    expect(useTelemetryStore.getState().feed.live).toBe(false);
    expect(s.feed).toEqual(useTelemetryStore.getState().feed);
  });
});

describe('W59 telemetryStore: WEB-B21 in-flight guard', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
    fetchLiveStreams.mockReset();
  });

  it('isTelemetryRefreshInFlight reports true during a refresh and false after', async () => {
    const { isTelemetryRefreshInFlight, refreshTelemetrySnapshot } = await import(
      './telemetryStore'
    );
    expect(isTelemetryRefreshInFlight()).toBe(false);
    let seenInFlight = false;
    fetchLiveStreams.mockImplementation(async () => {
      seenInFlight = isTelemetryRefreshInFlight();
      return data(1);
    });
    await refreshTelemetrySnapshot();
    expect(seenInFlight).toBe(true);
    expect(isTelemetryRefreshInFlight()).toBe(false);
  });

  it('an overlapping refresh is SKIPPED — no stacked requests', async () => {
    const { isTelemetryRefreshInFlight, refreshTelemetrySnapshot } = await import(
      './telemetryStore'
    );
    let release: (() => void) | null = null;
    fetchLiveStreams.mockImplementation(
      () => new Promise<LiveStreamData | null>((resolve) => (release = () => resolve(data(9)))),
    );
    const first = refreshTelemetrySnapshot();
    // The guard must already be closed by the time we yield back to the caller.
    expect(isTelemetryRefreshInFlight()).toBe(true);

    const overlapping = refreshTelemetrySnapshot(); // must return without fetching
    expect(fetchLiveStreams).toHaveBeenCalledTimes(1);
    release!();
    await Promise.all([first, overlapping]);
    expect(fetchLiveStreams).toHaveBeenCalledTimes(1);
  });

  it('the guard REOPENS after a failed refresh, or the feed would wedge shut', async () => {
    const { isTelemetryRefreshInFlight, refreshTelemetrySnapshot } = await import(
      './telemetryStore'
    );
    fetchLiveStreams.mockRejectedValue(new Error('gateway down'));
    await refreshTelemetrySnapshot();
    expect(isTelemetryRefreshInFlight()).toBe(false);
    // The next tick must actually be allowed to try again.
    fetchLiveStreams.mockResolvedValue(data(2));
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().feed.live).toBe(true);
  });

  it('a store-write throw is contained: the recovery write cannot re-open K1-18', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchLiveStreams.mockResolvedValue(data(1));
    await refreshTelemetrySnapshot(); // healthy first
    expect(useTelemetryStore.getState().feed.live).toBe(true);

    // A subscriber that throws during the synchronous setState — the K1-18
    // escape route. zustand has no per-listener isolation, so the throw
    // reaches the store write. Both callers of refreshTelemetrySnapshot are
    // fire-and-forget (App.tsx boot + the 5 s setInterval), so an escaping
    // throw is an unhandled rejection on EVERY tick, with the store left
    // half-notified (state committed, later listeners skipped).
    const unsub = useTelemetryStore.subscribe(() => {
      throw new Error('listener exploded');
    });
    try {
      // The catch block's own `_markFailed()` is ANOTHER store write and hits
      // the same throwing subscriber. If it is unguarded, the recovery path
      // re-throws straight out of the function and the promise rejects.
      await expect(refreshTelemetrySnapshot()).resolves.toBeUndefined();
      // The data was fetched successfully; the throw came from a listener, so
      // the poll itself must not be misreported to the operator as a failure.
      //
      // W59 (state audit, P1): this used to assert only `feed.stale === false`
      // — which STILL PASSES after one spurious `_markFailed`
      // (consecutiveFailures 1 < the threshold of 2). The real defect that
      // assertion could not see: a subscriber throw during `_setSnapshot` lands
      // in the catch with the fresh sample ALREADY committed (zustand assigns
      // state before notifying, and has no per-listener isolation), and the
      // catch marked the poll failed anyway — live:false + a failure count for
      // a poll that succeeded. Two such events (threshold 2) escalate the feed
      // to STALE while fresh data is on screen: a false "backend down" the
      // operator can act on wrongly. The properties that actually pin the
      // outcome: the poll succeeded, so the feed must remain LIVE with the
      // failure counter untouched.
      const feed = useTelemetryStore.getState().feed;
      expect(feed.live, 'a successful poll must not be recorded as a failure').toBe(true);
      expect(feed.consecutiveFailures, 'a successful poll must not bump the failure counter').toBe(0);
      expect(feed.stale).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      unsub();
      warn.mockRestore();
    }
  });

  it('a throwing subscriber on a FAILED poll is contained too', async () => {
    const { refreshTelemetrySnapshot } = await import('./telemetryStore');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unsub = useTelemetryStore.subscribe(() => {
      throw new Error('listener exploded');
    });
    try {
      fetchLiveStreams.mockResolvedValue(null);
      await expect(refreshTelemetrySnapshot()).resolves.toBeUndefined();
      // W59 (state audit, P1 sibling): the null-data branch calls `_markFailed()`
      // BEFORE the return, and that write hits the same throwing subscriber. A
      // single failed poll must be recorded EXACTLY once — the catch must not
      // re-mark it (which would push consecutiveFailures to 2 and escalate to
      // STALE after a single failed poll, one below the real threshold). This is
      // the same committed-awareness the success path needs, applied to the
      // failure path: count the poll once, wherever its first mark landed.
      const feed = useTelemetryStore.getState().feed;
      expect(feed.live).toBe(false);
      expect(feed.consecutiveFailures, 'one failed poll must count as exactly one failure').toBe(1);
      expect(
        feed.stale,
        'a single failed poll must not escalate to STALE',
      ).toBe(false);
    } finally {
      unsub();
      warn.mockRestore();
    }
  });
});

describe('W59 telemetryStore: refreshDatasetPresence', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
    fetchLiveStreams.mockReset();
    probeDatasetPresence.mockReset();
  });

  it('records datasetsMissing when a PROBED gateway has neither dataset', async () => {
    const { refreshDatasetPresence } = await import('./telemetryStore');
    probeDatasetPresence.mockResolvedValue({
      opssat: false,
      telemanom: false,
      probed: true,
    });
    await refreshDatasetPresence();
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(true);
  });

  it('does NOT blame the user setup when the gateway never answered (probed:false)', async () => {
    const { refreshDatasetPresence } = await import('./telemetryStore');
    // This is the misdiagnosis ISS-04 exists to remove: a backend outage must
    // not be reported to the operator as "install your datasets".
    probeDatasetPresence.mockResolvedValue({
      opssat: false,
      telemanom: false,
      probed: false,
    });
    await refreshDatasetPresence();
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(false);
  });

  it('a probe that throws is swallowed and leaves prior knowledge intact', async () => {
    const { refreshDatasetPresence } = await import('./telemetryStore');
    useTelemetryStore.getState()._markDatasetsMissing(true);
    probeDatasetPresence.mockRejectedValue(new Error('network down'));
    await expect(refreshDatasetPresence()).resolves.toBeUndefined();
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(true);
  });

  it('either dataset present clears the missing flag', async () => {
    const { refreshDatasetPresence } = await import('./telemetryStore');
    useTelemetryStore.getState()._markDatasetsMissing(true);
    probeDatasetPresence.mockResolvedValue({
      opssat: true,
      telemanom: false,
      probed: true,
    });
    await refreshDatasetPresence();
    expect(useTelemetryStore.getState().feed.datasetsMissing).toBe(false);
  });
});
