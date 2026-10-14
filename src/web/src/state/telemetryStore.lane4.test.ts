/**
 * LANE-4 (web-spaceweather) — defect 3 & 4: per-feed freshness had no typed
 * path into the store, so no UI could act on it.
 *
 * ── The defect ─────────────────────────────────────────────────────────────
 * The gateway attaches `ageMs` + `stale` to EVERY feed in `/api/streams/live`
 * (`withFreshness()` in liveStreams.ts), but `LiveStreamData` declared those two
 * fields only on the three OPTIONAL hub feeds (`satnogs` / `iss` / `n2yo`). The
 * five primary feeds an operator actually reads — kp, xray, solarWind, f107,
 * tles — had no typed access to the freshness the server had already computed
 * for them. `selectTelemetryFeed` reports TRANSPORT health (did the last poll
 * return?), which is not the same claim: the gateway answers 200 from a warm
 * cache long after upstream has died.
 *
 * What is pinned here:
 *   1. The freshness the server sends survives into the store snapshot.
 *   2. `selectFeedFreshness` exposes it PER FEED, and reports the age.
 *   3. Per-feed, never one combined boolean — F10.7's window is 2 h while solar
 *      wind is 10 min, so ANDing hides a healthy feed behind a slow one and
 *      ORing paints a live feed red because a slow one lapsed (NEW-LTS-1).
 *   4. Selector identity is stable between renders, so zustand's referential
 *      re-render check keeps working.
 *   5. A feed with no `stale` field (older fixture / older gateway) reports
 *      false — silence is not evidence of staleness.
 *   6. `_reset()` drops the memo, so a reset cannot hand back freshness for
 *      feeds that no longer exist.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useTelemetryStore, selectFeedFreshness, type TelemetrySnapshot } from './telemetryStore';

/** Build a snapshot carrying explicit per-feed freshness. */
function snapshotWith(
  feeds: Partial<{
    kp: { stale: boolean; ageMs: number };
    xray: { stale: boolean; ageMs: number };
    solarWind: { stale: boolean; ageMs: number };
    f107: { stale: boolean; ageMs: number };
  }>,
  version = 1,
): TelemetrySnapshot {
  const feed = (f?: { stale: boolean; ageMs: number }) =>
    f === undefined ? null : ({ latest: {}, history: [], fetchedAt: 'now', ...f });
  return {
    version,
    kp: feed(feeds.kp),
    xray: feed(feeds.xray),
    solarWind: feed(feeds.solarWind),
    f107: feed(feeds.f107),
    tles: null,
    fetchedAt: 'now',
  } as unknown as TelemetrySnapshot;
}

const state = () => ({ snapshot: useTelemetryStore.getState().snapshot } as never);

describe('LANE-4 telemetryStore: per-feed freshness survives into the store', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
  });

  it('keeps the ageMs/stale the gateway computed — it does not strip them', () => {
    // This is the defect itself: the values were always present at runtime, but
    // the type dropped them so nothing downstream could read them.
    useTelemetryStore.getState()._setSnapshot(
      snapshotWith({ kp: { stale: true, ageMs: 720_000 } }),
    );
    const kp = useTelemetryStore.getState().snapshot.kp;
    expect(kp?.stale).toBe(true);
    expect(kp?.ageMs).toBe(720_000);
  });

  it('surfaces staleness per feed with its age', () => {
    useTelemetryStore.getState()._setSnapshot(
      snapshotWith({
        kp: { stale: true, ageMs: 900_000 },
        xray: { stale: false, ageMs: 4_000 },
        solarWind: { stale: false, ageMs: 9_000 },
        f107: { stale: true, ageMs: 7_200_000 },
      }),
    );
    const f = selectFeedFreshness(state());

    expect(f.kp).toEqual({ stale: true, ageMs: 900_000 });
    expect(f.xray).toEqual({ stale: false, ageMs: 4_000 });
    expect(f.solarWind).toEqual({ stale: false, ageMs: 9_000 });
    expect(f.f107).toEqual({ stale: true, ageMs: 7_200_000 });
  });

  it('does not let one stale feed contaminate a healthy one', () => {
    // The combined-boolean trap. A healthy Kp must not be reported stale just
    // because F10.7 — a 2 h window feed — has lapsed.
    useTelemetryStore.getState()._setSnapshot(
      snapshotWith({ kp: { stale: false, ageMs: 1_000 }, f107: { stale: true, ageMs: 7_500_000 } }),
    );
    const f = selectFeedFreshness(state());
    expect(f.kp.stale).toBe(false);
    expect(f.f107.stale).toBe(true);
  });

  it('reports an absent feed as not stale, with an unknown age', () => {
    // Absent is not stale — it is "no reading", which is a different state that
    // the badge words differently. An absent age is `null`, not 0, so no
    // consumer can render it as "0 ms old".
    useTelemetryStore.getState()._setSnapshot(snapshotWith({}));
    const f = selectFeedFreshness(state());
    expect(f.kp).toEqual({ stale: false, ageMs: null });
    expect(f.xray).toEqual({ stale: false, ageMs: null });
  });

  it('treats a feed with no stale field as not stale (older gateway / fixture)', () => {
    useTelemetryStore.getState()._setSnapshot({
      version: 2,
      kp: { latest: { kp: 3, timestamp: 't' }, history: [], fetchedAt: 'now' },
      xray: null,
      solarWind: null,
      f107: null,
      tles: null,
      fetchedAt: 'now',
    } as unknown as TelemetrySnapshot);
    const f = selectFeedFreshness(state());
    expect(f.kp.stale).toBe(false);
    expect(f.kp.ageMs).toBeNull();
  });

  it('returns a stable reference between renders, and a new one on a new poll', () => {
    // zustand re-renders subscribers when a selector's return VALUE changes
    // identity. Returning a fresh object literal every call would re-render the
    // HUD on every store write — i.e. at 5 s cadence — for nothing.
    useTelemetryStore.getState()._setSnapshot(snapshotWith({ kp: { stale: false, ageMs: 1_000 } }));
    const first = selectFeedFreshness(state());
    const second = selectFeedFreshness(state());
    expect(second).toBe(first);

    useTelemetryStore.getState()._setSnapshot(
      snapshotWith({ kp: { stale: false, ageMs: 2_000 } }, 2),
    );
    expect(selectFeedFreshness(state())).not.toBe(first);
  });

  it('_reset drops the memo so a reset cannot resurrect an old feed verdict', () => {
    // EMPTY_SNAPSHOT is version 0; without clearing the memo, a cache built at
    // version 0 before the reset would be handed to the next reader and report
    // feeds that no longer exist.
    useTelemetryStore.getState()._setSnapshot(
      snapshotWith({ kp: { stale: true, ageMs: 900_000 } }),
    );
    expect(selectFeedFreshness(state()).kp.stale).toBe(true);

    useTelemetryStore.getState()._reset();
    expect(selectFeedFreshness(state()).kp).toEqual({ stale: false, ageMs: null });
  });
});
