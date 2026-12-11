/**
 * LANE-4 (web-spaceweather) — defect 4: the HUD badge claimed "Live Sync" from
 * transport health alone.
 *
 * ── The defect ─────────────────────────────────────────────────────────────
 * The header badge derived from `selectTelemetryFeed`, which reports whether the
 * last POLL returned. That is not the same claim as "this number is current":
 * `/api/spaceweather` and `/api/streams/live` both answer 200 from a warm cache
 * long after NOAA has stopped answering, and the client polls every 5 s. So a
 * dead feed produced a continuous run of successful polls and the badge sat on
 * "NOAA GOES-18 Live Sync" indefinitely, over a frozen Kp. For a console whose
 * job is teaching an operator to reason about storms, that is the worst possible
 * failure mode — and Lane 4 of the former COLLABORATION.md records the
 * reviewers confirming it end to end (deleted in b25fed7a; recover via
 * `git show b25fed7a^:COLLABORATION.md`).
 *
 * What is pinned here:
 *   1. A stale feed does NOT render the Live Sync claim — whatever the transport
 *      slice says.
 *   2. The stale badge names WHICH feed is stale, and says how old it is. A badge
 *      that just says "STALE" sends the operator to the wrong place.
 *   3. A stale feed outranks a "poll failed" badge: it is the more specific and
 *      more actionable statement, and the poll may well have succeeded.
 *   4. "datasets not installed" still outranks everything — it is a SETUP
 *      problem with a documented fix, not a runtime one (W59/ISS-04).
 *   5. With fresh feeds the Live Sync claim still renders, and its tooltip now
 *      carries the age so the claim is one the badge can back up.
 *
 * Method note: the telemetry store is mocked at the module boundary so no
 * polling, fetch or network occurs. The component itself is NOT mocked, and no
 * source scanning is used anywhere.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import type { FeedFreshness } from '../../state/telemetryStore';
import { SpaceWeatherHUDModal } from './SpaceWeatherHUDModal';

const FRESH: FeedFreshness = { stale: false, ageMs: 5_000 };
const UNKNOWN: FeedFreshness = { stale: false, ageMs: null };

const store = vi.hoisted(() => ({
  f107: null as { latest: { flux: number; timestamp?: string } } | null,
  solarWind: null as { latest: { speed: number; timestamp?: string } } | null,
  feed: {
    live: false,
    stale: false,
    consecutiveFailures: 0,
    lastSuccessAt: null as string | null,
    datasetsMissing: false,
  },
  // Annotated rather than inferred: without it the literal narrows `ageMs` to
  // `null` and the per-feed overrides below fail to typecheck.
  freshness: {
    kp: { stale: false, ageMs: null } as FeedFreshness,
    xray: { stale: false, ageMs: null } as FeedFreshness,
    solarWind: { stale: false, ageMs: null } as FeedFreshness,
    f107: { stale: false, ageMs: null } as FeedFreshness,
  },
}));

vi.mock('../../state/telemetryStore', () => ({
  useTelemetryStore: (selector: (s: unknown) => unknown) =>
    selector({
      snapshot: { f107: store.f107, solarWind: store.solarWind },
      feed: store.feed,
    }),
  selectF107: (s: { snapshot: { f107: unknown } }) => s.snapshot.f107,
  selectSolarWind: (s: { snapshot: { solarWind: unknown } }) => s.snapshot.solarWind,
  selectTelemetryFeed: (s: { feed: unknown }) => s.feed,
  // The real selector derives this from the snapshot's ageMs/stale; here the
  // freshness is injected directly so each case can state it outright.
  selectFeedFreshness: () => store.freshness,
}));

function spaceWeather(overrides: Record<string, unknown> = {}) {
  return {
    spaceWeather: {
      solarXrayFlux: 'C',
      solarXrayMagnitude: 4.2e-6,
      kpIndex: 6.3,
      solarWindSpeedKmS: 512,
      protonFluxPfu: 3.4,
      seuRiskLevel: 'ELEVATED',
      isInSaaRegion: false,
      atmosphericDensityKgM3: 3.2e-12,
      ...overrides,
    },
  } as unknown as SatelliteState;
}

function renderHud(state: SatelliteState = spaceWeather()) {
  return render(<SpaceWeatherHUDModal state={state} onClose={() => undefined} />);
}

function text(): string {
  return document.body.textContent ?? '';
}

const setFreshness = (over: Partial<Record<'kp' | 'xray' | 'solarWind' | 'f107', FeedFreshness>>) => {
  store.freshness = { kp: FRESH, xray: FRESH, solarWind: FRESH, f107: FRESH, ...over };
};

afterEach(() => {
  cleanup();
  store.f107 = null;
  store.solarWind = null;
  store.feed = {
    live: false, stale: false, consecutiveFailures: 0, lastSuccessAt: null, datasetsMissing: false,
  };
  store.freshness = { kp: UNKNOWN, xray: UNKNOWN, solarWind: UNKNOWN, f107: UNKNOWN };
});

describe('LANE-4 — the badge reports DATA freshness, not just transport health', () => {
  it('does not claim Live Sync when the transport slice says live but a feed is stale', () => {
    // The exact false claim this lane removes: the poll succeeded, so the old
    // badge rendered "NOAA GOES-18 Live Sync" — over a reading that had stopped
    // updating hours ago.
    store.feed = { live: true, stale: false, consecutiveFailures: 0, lastSuccessAt: '2026-10-14T00:00:00Z', datasetsMissing: false };
    setFreshness({ kp: { stale: true, ageMs: 7_200_000 } });

    renderHud();

    expect(text()).not.toContain('NOAA GOES-18 Live Sync');
    expect(text()).toContain('STALE FEED');
  });

  it('names WHICH feed is stale and how old it is', () => {
    // A badge that merely says "STALE" tells an operator nothing about where to
    // look; F10.7 lapsing (2 h window) is a very different event from Kp (10 min).
    store.feed = { live: true, stale: false, consecutiveFailures: 0, lastSuccessAt: 'x', datasetsMissing: false };
    setFreshness({ kp: { stale: true, ageMs: 1_800_000 }, f107: { stale: true, ageMs: 7_200_000 } });

    const { container } = renderHud();
    const badge = container.querySelector('span[title]');
    const title = badge?.getAttribute('title') ?? '';

    expect(text()).toContain('KP');
    expect(text()).toContain('F10.7');
    // 1_800_000 ms = 30 min, 7_200_000 ms = 120 min.
    expect(title).toContain('30 min old');
    expect(title).toContain('120 min old');
    // It must be explicit that the reading is real but no longer current.
    expect(title).toContain('no longer current');
  });

  it('reports a stale feed even when the transport slice also says stale', () => {
    // Ordering matters: per-feed staleness is the more specific statement, and
    // the old "FEED STALE" wording ("live telemetry is not updating") is
    // misleading when the poller is in fact updating fine — over an old cache.
    store.feed = { live: false, stale: true, consecutiveFailures: 4, lastSuccessAt: 'x', datasetsMissing: false };
    setFreshness({ xray: { stale: true, ageMs: 900_000 } });

    renderHud();

    expect(text()).toContain('STALE FEED');
    expect(text()).toContain('X-RAY');
  });

  it('keeps "datasets not installed" as the top-priority state', () => {
    // W59/ISS-04: a SETUP problem with a documented fix must not be reported as
    // a runtime staleness problem — it sends the operator to debug the wrong thing.
    store.feed = { live: false, stale: false, consecutiveFailures: 0, lastSuccessAt: null, datasetsMissing: true };
    setFreshness({ kp: { stale: true, ageMs: 7_200_000 } });

    renderHud();

    expect(text()).toContain('DATASETS NOT INSTALLED');
    expect(text()).not.toContain('STALE FEED');
  });

  it('still claims Live Sync when every feed is fresh, and backs the claim with an age', () => {
    // The positive case: LANE-4 must not turn a healthy console permanently amber.
    store.feed = { live: true, stale: false, consecutiveFailures: 0, lastSuccessAt: '2026-10-14T00:00:00Z', datasetsMissing: false };
    setFreshness({});

    const { container } = renderHud();

    expect(text()).toContain('NOAA GOES-18 Live Sync');
    const badge = container.querySelector('span[title]');
    const title = badge?.getAttribute('title') ?? '';
    // Oldest feed is 5 s -> "0 min old". The point is that the claim now carries
    // evidence rather than asserting freshness on its own.
    expect(title).toContain('Oldest feed');
  });

  it('says "age unknown" rather than inventing an age when the gateway omitted it', () => {
    store.feed = { live: true, stale: false, consecutiveFailures: 0, lastSuccessAt: 'x', datasetsMissing: false };
    setFreshness({ kp: { stale: true, ageMs: null } });

    const { container } = renderHud();
    const badge = container.querySelector('span[title]');
    expect(badge?.getAttribute('title') ?? '').toContain('age unknown');
  });
});
