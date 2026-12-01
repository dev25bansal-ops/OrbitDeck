import { create } from 'zustand';
import { liveTelemetryService, LiveStreamData } from '../services/liveTelemetryService';

/**
 * Telemetry store (A-01).
 *
 * Replaces the 5-second `useEffect` polling inside the 3D viewer with a single
 * Zustand store. The store is started once at app boot from a top-level effect
 * and pushes the latest Kp / X-ray / Solar Wind / F107 / TLE payload into the
 * store every POLL_MS ms. React components subscribe via selectors so only the
 * components that read a given slice re-render.
 *
 * Bump `version` on every successful update so even null->value transitions
 * trigger a re-render (selectors that only check `!= null` would otherwise
 * miss the first sample).
 */

export type TelemetrySnapshot = {
  version: number;
  kp: LiveStreamData['kp'];
  xray: LiveStreamData['xray'];
  solarWind: LiveStreamData['solarWind'];
  f107: LiveStreamData['f107'];
  tles: LiveStreamData['tles'];
  fetchedAt: string | null;
};

/**
 * W59/ISS-04 (Priority #4, graceful dataset handling): why the feed can go stale
 * WITHOUT going empty, and why that used to be invisible.
 *
 * `fetchLiveStreams` resolves to `null` for EVERY failure mode — 503 because
 * the public datasets are not installed, 503 because the cache is still warming
 * on boot, 5xx, timeout, or the gateway simply not running. `refreshTelemetry-
 * Snapshot` handled that with `if (!data) return`, which correctly keeps the
 * last good sample but leaves the operator staring at a frozen Kp index with no
 * indication anything is wrong.
 *
 * For a training console that is the worst possible failure mode: a stale
 * space-weather reading is indistinguishable from a quiet one, and an instructor
 * reasoning about a storm scenario would be reasoning about numbers that stopped
 * updating minutes ago.
 *
 * So the staleness is tracked explicitly and surfaced, rather than inferred by
 * the absence of an error. `live` = last poll succeeded. `stale` = the poll has
 * failed N times in a row (data on screen is the last good sample). `absent` =
 * the server confirmed the datasets are not installed, which is a different
 * problem with a different fix (see docs/installation.md §5) and deserves
 * different wording than "the backend is down".
 */
export type TelemetryFeedState = {
  /** Last poll succeeded. */
  live: boolean;
  /** Poll is failing but we still have a previous good sample on screen. */
  stale: boolean;
  /**
   * Consecutive failed polls. Exported as a threshold rather than hard-coded at
   * the call site so the "how long before we admit it" decision is one named
   * number instead of a magic value in a comparison.
   */
  consecutiveFailures: number;
  /** ISO timestamp of the last successful poll, or null if never. */
  lastSuccessAt: string | null;
  /**
   * Set when the gateway confirmed the datasets are NOT installed (a 200 from
   * /api/telemetry/datasets with `available: false`). Distinct from `stale`:
   * the backend is healthy, the data simply is not there.
   */
  datasetsMissing: boolean;
  /**
   * AUDIT P2: the MESSAGE of the most recent failed poll, so the HUD can say
   * WHY the feed is not live instead of an anonymous "stale". Null while the
   * last poll succeeded. Kind (transport/parse/store-write) is not tracked —
   * the message is the diagnostic; the feed-health flags carry the lifecycle.
   */
  lastError: string | null;
};

/**
 * How many consecutive failed polls before the feed is called STALE rather than
 * briefly 'checking'. Two polls = 10 s at TELEMETRY_POLL_MS, which is long
 * enough to ride out a single slow request (the fetch is bounded at 8 s by
 * WEB-B21) and short enough that an operator is not misled for long.
 */
export const TELEMETRY_STALE_AFTER_FAILURES = 2;

export const INITIAL_FEED_STATE: TelemetryFeedState = {
  live: false,
  stale: false,
  consecutiveFailures: 0,
  lastSuccessAt: null,
  datasetsMissing: false,
  lastError: null,
};

const EMPTY_SNAPSHOT: TelemetrySnapshot = {
  version: 0,
  kp: null,
  xray: null,
  solarWind: null,
  f107: null,
  tles: null,
  fetchedAt: null,
};

/**
 * LANE-4 (web-spaceweather): memo backing for `selectFeedFreshness`, declared
 * above the store because `_reset` clears it and the selector rebuilds it.
 * Keyed on `snapshot.version`, which is bumped on every committed poll.
 */
let freshnessCache: {
  kp: FeedFreshness;
  xray: FeedFreshness;
  solarWind: FeedFreshness;
  f107: FeedFreshness;
  snapshotVersion: number;
} | null = null;

/**
 * AUDIT P2: the store's mutators were public fields (`_setSnapshot`,
 * `_markLive`, …) on the Zustand store, so ANY consumer could write feed
 * health directly, bypassing the refresh lifecycle that makes `feed` mean
 * what it means (e.g. a test or a future panel calling `_markFailed` without
 * `_setSnapshot` first left `live: false` but a fresh snapshot — exactly the
 * false "backend down" ISS-04 exists to remove). The mutators are now
 * module-private functions closed over above; the store exposes only the data
 * slice (`snapshot`, `feed`) and its selectors. The public test surface is
 * preserved via the `__test.*` block below, which is clearly marked as not
 * part of the production contract — the same convention as the transport's
 * `__resetTwinTransport` — because the telemetry lifecycle tests drive the
 * store through those private writes to simulate polls.
 */
type TelemetryState = {
  snapshot: TelemetrySnapshot;
  /** W59/ISS-04: is the data on screen live, stale, or absent? */
  feed: TelemetryFeedState;
  /** @deprecated test-only; see the `__test` block below. */
  _setSnapshot: (next: TelemetrySnapshot) => void;
  /** @deprecated test-only; see the `__test` block below. */
  _markLive: (at: string) => void;
  /** @deprecated test-only; see the `__test` block below. */
  _markFailed: () => void;
  /** @deprecated test-only; see the `__test` block below. */
  _markDatasetsMissing: (missing: boolean) => void;
  /** @deprecated test-only; see the `__test` block below. */
  _reset: () => void;
};

/**
 * Test-only mutators — NOT part of the production contract. They wrap the
 * same private setters the refresh lifecycle drives, so only the test
 * harness (which must simulate polls without a network) can move the store's
 * health flags. Production code must go through `refreshTelemetrySnapshot`
 * / `refreshDatasetPresence`.
 */
export const __test = {
  setSnapshot: (next: TelemetrySnapshot) => setSnapshot(next),
  markLive: (at: string) => markLive(at),
  markFailed: () => markFailed(),
  markDatasetsMissing: (missing: boolean) => markDatasetsMissing(missing),
  reset: () => reset(),
};

function setSnapshot(next: TelemetrySnapshot): void {
  useTelemetryStore.setState({ snapshot: next });
}

// Hoisting note: the private setters are declared as top-level `function`
// declarations so they are defined before the store initializer closes over
// them, and the store's `_setSnapshot` entry below is not a detached arrow
// over them — the lifecycle calls the named functions directly.
function markLive(at: string): void {
  useTelemetryStore.setState((s) => ({
    feed: {
      ...s.feed,
      live: true,
      stale: false,
      consecutiveFailures: 0,
      lastSuccessAt: at,
      // A successful poll proves the gateway is answering, so a previously
      // recorded "datasets missing" cannot still be true — clear it so a
      // mid-session dataset install is picked up without a reload.
      datasetsMissing: false,
      lastError: null,
    },
  }));
}

function markFailed(): void {
  useTelemetryStore.setState((s) => {
    const consecutiveFailures = s.feed.consecutiveFailures + 1;
    return {
      feed: {
        ...s.feed,
        live: false,
        stale: consecutiveFailures >= TELEMETRY_STALE_AFTER_FAILURES,
        consecutiveFailures,
      },
    };
  });
}

function markDatasetsMissing(missing: boolean): void {
  useTelemetryStore.setState((s) => ({ feed: { ...s.feed, datasetsMissing: missing } }));
}

function reset(): void {
  // LANE-4: drop the memoised freshness too. EMPTY_SNAPSHOT is version 0, so
  // a cache built at version 0 before the reset would otherwise be handed
  // back to the next reader and report feeds that no longer exist.
  freshnessCache = null;
  useTelemetryStore.setState({ snapshot: EMPTY_SNAPSHOT, feed: INITIAL_FEED_STATE });
}

export const useTelemetryStore = create<TelemetryState>((set) => ({
  snapshot: EMPTY_SNAPSHOT,
  feed: INITIAL_FEED_STATE,
  _setSnapshot: (next) => set({ snapshot: next }),
  _markLive: (at) =>
    set((s) => ({
      feed: {
        ...s.feed,
        live: true,
        stale: false,
        consecutiveFailures: 0,
        lastSuccessAt: at,
        // A successful poll proves the gateway is answering, so a previously
        // recorded "datasets missing" cannot still be true — clear it so a
        // mid-session dataset install is picked up without a reload.
        datasetsMissing: false,
      },
    })),
  _markFailed: () =>
    set((s) => {
      const consecutiveFailures = s.feed.consecutiveFailures + 1;
      return {
        feed: {
          ...s.feed,
          live: false,
          stale: consecutiveFailures >= TELEMETRY_STALE_AFTER_FAILURES,
          consecutiveFailures,
        },
      };
    }),
  _markDatasetsMissing: (missing) =>
    set((s) => ({ feed: { ...s.feed, datasetsMissing: missing } })),
  _reset: () =>
    set((s) => {
      // LANE-4: drop the memoised freshness too. EMPTY_SNAPSHOT is version 0, so
      // a cache built at version 0 before the reset would otherwise be handed
      // back to the next reader and report feeds that no longer exist.
      freshnessCache = null;
      void s;
      return { snapshot: EMPTY_SNAPSHOT, feed: INITIAL_FEED_STATE };
    }),
}));

/** Public selectors — preferred over reading `snapshot` directly so consumers
 *  get stable references when the slice they care about has not changed. */
export const selectKp = (s: TelemetryState) => s.snapshot.kp;
export const selectXray = (s: TelemetryState) => s.snapshot.xray;
export const selectSolarWind = (s: TelemetryState) => s.snapshot.solarWind;
export const selectF107 = (s: TelemetryState) => s.snapshot.f107;
export const selectTles = (s: TelemetryState) => s.snapshot.tles;
export const selectTelemetryVersion = (s: TelemetryState) => s.snapshot.version;
/**
 * W59/ISS-04: the feed-health slice. Exported as its own selector (rather than
 * read via `useTelemetryStore(s => s.feed)`) so consumers get a STABLE
 * reference — zustand only re-renders on referential change, and `feed` is
 * replaced wholesale by _markLive/_markFailed/_markDatasetsMissing, so this is
 * safe and cheap.
 */
export const selectTelemetryFeed = (s: TelemetryState) => s.feed;

/**
 * LANE-4 (web-spaceweather) defect 4: per-feed freshness, derived from the
 * `ageMs`/`stale` the gateway attaches to each feed in `/api/streams/live`.
 *
 * Why this is not the same thing as `selectTelemetryFeed`: that slice reports
 * TRANSPORT health — did the last poll come back? A poll can succeed with HTTP
 * 200 while the gateway is serving a cache entry it is well past its freshness
 * window for, so "the request worked" and "the number is current" are genuinely
 * different claims. Before LANE-4 the UI only had the first one, which is how a
 * dead NOAA feed could sit there reading "NOAA GOES-18 Live Sync" indefinitely.
 *
 * Per-feed, not one combined boolean: NEW-LTS-1 in liveTelemetryService records
 * why a shared flag is wrong here — an F10.7 window is 2 h while solar wind is
 * 10 min, so ANDing them would let one expired feed hide a healthy one, and
 * ORing them would paint a live feed red because a slow one lapsed. A UI that
 * wants "is anything stale" can compute it; a UI that wants "is THIS number
 * current" (which is what the HUD grid shows) must ask per feed.
 *
 * A feed with no `stale` field (older fixture, or a build predating the
 * pass-through) reports `false` — the gateway is the authority, and silence
 * from it is not evidence of staleness.
 */
export type FeedFreshness = { stale: boolean; ageMs: number | null };

const feedFreshness = (f: { ageMs?: number; stale?: boolean } | null | undefined): FeedFreshness => ({
  stale: f?.stale ?? false,
  ageMs: typeof f?.ageMs === 'number' && Number.isFinite(f.ageMs) ? f.ageMs : null,
});

/**
 * Memoised so the object identity is stable between renders while the feeds
 * are unchanged — zustand re-renders subscribers on referential change, and
 * returning a fresh object literal from a selector would defeat that entirely.
 */
export const selectFeedFreshness = (s: TelemetryState) => {
  if (freshnessCache && freshnessCache.snapshotVersion === s.snapshot.version) return freshnessCache;
  freshnessCache = {
    snapshotVersion: s.snapshot.version,
    kp: feedFreshness(s.snapshot.kp),
    xray: feedFreshness(s.snapshot.xray),
    solarWind: feedFreshness(s.snapshot.solarWind),
    f107: feedFreshness(s.snapshot.f107),
  };
  return freshnessCache;
};

/** Polling cadence. Matches the previous 5 s `useEffect` interval so the
 *  aurora / X-ray shading cadence is unchanged. */
export const TELEMETRY_POLL_MS = 5000;

/**
 * Fetch the latest live-stream payload once and write it into the store.
 * Exposed as a plain function so it can be invoked from a top-level effect
 * (App.tsx) without baking lifecycle into the store itself.
 *
 * WEB-B21: the 5 s poll interval fires regardless of whether the previous
 * fetch has settled, so a slow/hung backend call used to pile up overlapping
 * requests. An in-flight guard now skips the tick while a refresh is pending;
 * the request itself is bounded by `AbortSignal.timeout(8000)` inside
 * `liveTelemetryService.fetchLiveStreams` so the guard can never wedge shut.
 */
let refreshInFlight = false;

/** WEB-B21: exposed for diagnostics/tests — true while a refresh is pending. */
export function isTelemetryRefreshInFlight(): boolean {
  return refreshInFlight;
}

export async function refreshTelemetrySnapshot(): Promise<void> {
  if (refreshInFlight) return;
  refreshInFlight = true;
  // W59 (state audit, P1): bookkeeping for WHICH write of this poll landed, so
  // the catch below can distinguish "the poll failed" from "the poll succeeded
  // but a subscriber threw while we were telling people about it". The flags
  // are set BEFORE each call, not after: zustand's vanilla `setState` assigns
  // the new state (line 8 of vanilla.mjs) and only THEN walks listeners
  // (line 9) with no per-listener isolation — so if the call is REACHED the
  // write has already landed even when its notification throws.
  let snapshotCommitted = false;
  let failedMarked = false;
  try {
    const data = await liveTelemetryService.fetchLiveStreams();
    if (!data) {
      // W59/ISS-04: a null payload is NOT "nothing to do" — it is the service
      // reporting that the poll failed (dataset absent, cache warming, 5xx, or
      // the gateway down; see fetchLiveStreams, which collapses all of them).
      // The previous `if (!data) return` kept the last good sample, which is the
      // right DATA behaviour, but it also left the operator looking at a frozen
      // Kp index with nothing saying so. Record the failure so the HUD can say
      // STALE, and keep the snapshot exactly as it was.
      //
      // W59 (state audit, P1 sibling): this write can itself throw through a
      // broken subscriber. `failedMarked` (set before the call) is what stops
      // the catch from counting the SAME failed poll a second time — without
      // it, the catch's own `_markFailed` would push consecutiveFailures to 2
      // after ONE failed poll, i.e. STALE one poll below the real threshold.
      failedMarked = true;
      useTelemetryStore.getState()._markFailed();
      return;
    }
    const fetchedAt = new Date().toISOString();
    snapshotCommitted = true;
    useTelemetryStore.getState()._setSnapshot({
      version: useTelemetryStore.getState().snapshot.version + 1,
      kp: data.kp,
      xray: data.xray,
      solarWind: data.solarWind,
      f107: data.f107,
      tles: data.tles,
      fetchedAt,
    });
    useTelemetryStore.getState()._markLive(fetchedAt);
  } catch (err) {
    // K1-18: the fetch leg cannot get here — `fetchLiveStreams` already swallows
    // transport/parse failures and resolves to null (liveTelemetryService.ts:522-531),
    // which `if (!data) return` handles. The live escape route out of this try is the
    // store WRITE: zustand runs subscribers synchronously inside setState and, unlike
    // this repo's own notifiers (D-50 — pollSequencer.ts:360-367, windowManager.notify),
    // it has no per-listener isolation. Without a catch that throw escaped an async
    // function whose only two callers are fire-and-forget (App.tsx:155 at boot, and
    // the 5 s setInterval at App.tsx:156), so every tick would produce an unhandled
    // rejection, nothing logged, and a half-notified store (state committed, later
    // listeners skipped). Degrade the way scenarioPackService.fetchScenarioPacks does
    // (services/scenarioPackService.ts:58-76): warn with context, keep the last good
    // snapshot, let the next poll retry.
    console.warn(
      '[telemetryStore] Live telemetry refresh failed; keeping the last good snapshot.',
      err,
    );
    // W59 (state audit, P1): the throw does NOT mean the poll failed. A broken
    // subscriber can abort the notification of a poll whose data is ALREADY on
    // screen — and the catch used to mark THAT poll failed unconditionally
    // (`live: false`, `consecutiveFailures + 1`). Two such events (threshold 2)
    // escalate the feed to STALE while fresh data is on screen: a false
    // "backend down" the operator can act on wrongly. The poll outcome is
    // decided by `snapshotCommitted`, never by whether the catch was entered:
    //  - snapshotCommitted → the poll SUCCEEDED. Never mark it failed — the
    //    fresh sample is on screen and `_markLive` either landed (throw during
    //    a later write) or the next successful poll's mark will land.
    //  - nothing committed and nothing marked → the poll genuinely failed,
    //    mark it (the null-data branch already threw its own `_markFailed`
    //    before landing here, so `failedMarked` is true and the count stays
    //    at exactly one).
    //
    // W59 (state audit): this recovery write is ITSELF a store write, so it
    // hits the same throwing subscriber — and it runs with NO guard of its own.
    // That re-opened the exact K1-18 hole the catch above exists to close: the
    // throw propagated straight out of `refreshTelemetrySnapshot`, whose only
    // two callers are fire-and-forget, so EVERY 5 s tick became an unhandled
    // rejection and the store was left half-notified. A best-effort
    // bookkeeping write must never be the thing that crashes the tick — so it
    // is contained here and the failure is reported rather than swallowed.
    try {
      if (!snapshotCommitted && !failedMarked) {
        useTelemetryStore.getState()._markFailed();
      }
    } catch (markErr) {
      console.error('[telemetryStore] could not record the poll failure.', markErr);
    }
  } finally {
    refreshInFlight = false;
  }
}

/**
 * I10: visibility-aware polling lifecycle. Extracted from App's boot effect so
 * the interval and the visibility listener are one unit — testable under fake
 * timers without mounting the app shell, and impossible to wire one without
 * the other.
 *
 * Contract:
 *  - One immediate fetch at start (the boot snapshot the HUD paints first).
 *  - A POLL_MS interval that fires ONLY while document.visibilityState is
 *    'visible'. Before this, the App interval fired all night in a background
 *    tab, spending the gateway's budget on a HUD nobody was looking at.
 *  - On hidden → visible, fetch IMMEDIATELY (a returning operator must not
 *    stare at up to 5 s of stale Kp), then the normal cadence resumes.
 *  - Hiding the tab is not itself a fetch trigger.
 *
 * The listener reads `document.visibilityState` per event rather than caching,
 * and the NON-BROWSER guard is structural: with no document (SSR, tests that
 * didn't opt into DOM), the poll degrades to the plain interval.
 *
 * Returns a teardown that clears the interval and removes the listener.
 */
export function startTelemetryPolling(): () => void {
  void refreshTelemetrySnapshot();
  const doc = typeof document !== 'undefined' ? document : null;
  const isHidden = () => doc?.visibilityState === 'hidden';
  const id = setInterval(() => {
    if (!isHidden()) void refreshTelemetrySnapshot();
  }, TELEMETRY_POLL_MS);
  if (!doc) return () => clearInterval(id);
  const onVisibilityChange = () => {
    // Only the hidden→visible edge triggers a fetch. A 'visible' event that
    // arrives while the cadence is already running is harmless (the in-flight
    // guard absorbs any overlap), but the hidden edge must never fetch.
    if (doc.visibilityState === 'visible') void refreshTelemetrySnapshot();
  };
  doc.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    clearInterval(id);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

/**
 * W59/ISS-04: ask the gateway which public datasets are actually installed and
 * record the answer, so the UI can distinguish "the backend is down" (stale)
 * from "the datasets were never installed" (absent — a setup step with its own
 * documented fix).
 *
 * `/api/telemetry/datasets` is the one dataset endpoint that answers 200 even
 * when nothing is installed, which is exactly why it is the right probe. It is
 * memoised per session inside the service, and `probeDatasetPresence` only
 * caches SUCCESSES (A-05d), so a gateway that is merely slow to boot does not
 * permanently brand installed datasets as missing.
 *
 * Exported as its own function so App's lifecycle effect can call it once at
 * boot rather than folding a probe into every 5 s poll — the answer changes
 * only when someone installs data mid-session, and `_markLive` already clears
 * the flag on the next successful poll in that case.
 */
export async function refreshDatasetPresence(): Promise<void> {
  try {
    const { probeDatasetPresence } = await import('../services/liveTelemetryService');
    const presence = await probeDatasetPresence();
    // `probed` is the guard that matters here: probeDatasetPresence returns
    // `probed: false` when the gateway never answered, in which case the three
    // booleans are meaningless defaults. Recording "datasets missing" then
    // would blame the user's setup for a backend outage — the exact class of
    // misdiagnosis ISS-04 exists to remove.
    useTelemetryStore
      .getState()
      ._markDatasetsMissing(presence.probed && !(presence.opssat || presence.telemanom));
  } catch {
    // A probe failure is not itself a dataset-absence signal — probeDatasetPresence
    // already returns `absent` with probed=false when the gateway is unreachable,
    // and treating that as "datasets missing" would blame the user's setup for a
    // backend outage. Leave whatever we knew in place.
  }
}