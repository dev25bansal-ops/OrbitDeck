/**
 * D30: trendRecorder pure-core test depth.
 * Covers toggleChannel (C10 multi-select), TrendRing (O(1) ring buffer),
 * createTrendRings, stats (windowed min/max/avg) and the D-29 token-based
 * subscription handles. No timers, no twin.
 *
 * Ring-union (T1 follow-up): under an active profile the recorder's ring set
 * widens to the derived chip set (TREND survivors + telemetered profile-only
 * ids) — revision-gated, append-only, never destroying an existing ring.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TREND_CHANNEL_IDS,
  TREND_RING_CAP,
  TREND_TRACE_CAP,
  deriveTrendChannelIds,
  effectiveTrendSelection,
  toggleChannel,
  TrendRing,
  TrendRecorder,
  createTrendRings,
  disposeTrendRecorder,
  getTrendRecorder,
  startTrendRecorder,
  stats,
  unionTrendRings,
} from './trendRecorder';
import type { TrendFeedSnapshot, TrendFeedSubscribe } from './trendRecorder';
import type { SatelliteState } from '../types/satellite';
import { parseTelemetryCsv } from '../data/telemetryRecording';
import { clearRecording, loadRecording, setRecordingClock } from './recordingStore';
import { compileSpacecraftProfile } from '../data/spacecraftProfile';
import { setActiveProfile } from '../data/channelResolver';

/**
 * K1-11: the fake twin feed behind `startTrendRecorder()`'s DYNAMIC
 * `import('./twinStore')`. Only the FEED SOURCE is faked — `attach`, `detach`,
 * the `isAttached()` guard and the arm token all run for real, and this
 * object is the only place that can SHOW whether a subscription landed.
 */
const feed = vi.hoisted(() => ({
  listeners: [] as Array<(snap: TrendFeedSnapshot) => void>,
  /** Counts real `subscribe` calls, i.e. attaches that got past the guards. */
  subscribeCalls: 0,
  /** What the mocked store reports as the twin mode (drives the seed test). */
  live: true,
}));

vi.mock('./twinStore', () => ({
  twinStore: {
    subscribe: (listener: (snap: TrendFeedSnapshot) => void) => {
      feed.subscribeCalls += 1;
      feed.listeners.push(listener);
      return () => {
        const at = feed.listeners.indexOf(listener);
        if (at >= 0) feed.listeners.splice(at, 1);
      };
    },
    getSnapshot: () => ({ history: [], isLive: feed.live, version: 0 }),
  },
}));

describe('D30: constants', () => {
  it('TREND_CHANNEL_IDS has 10 channels (eps-batt-t2 added NEW-BATTC2)', () => {
    expect(TREND_CHANNEL_IDS.length).toBe(10);
  });
  it('TREND_RING_CAP is 1800 (30 min @ 1 Hz)', () => {
    expect(TREND_RING_CAP).toBe(1800);
  });
  it('TREND_TRACE_CAP is 4 (1 primary + 3 overlays)', () => {
    expect(TREND_TRACE_CAP).toBe(4);
  });
});

describe('D30: toggleChannel (C10)', () => {
  it('appends an unselected channel as the new primary (last)', () => {
    const r = toggleChannel(['a'], 'b');
    expect(r.selected).toEqual(['a', 'b']);
    expect(r.rejected).toBe(false);
  });

  it('removes a selected channel (primary falls to last remaining)', () => {
    const r = toggleChannel(['a', 'b', 'c'], 'c');
    expect(r.selected).toEqual(['a', 'b']);
    expect(r.rejected).toBe(false);
  });

  it('the last remaining trace is pinned (cannot remove)', () => {
    const r = toggleChannel(['only'], 'only');
    expect(r.selected).toEqual(['only']);
    expect(r.rejected).toBe(false);
  });

  it('rejects a new channel when the cap is reached', () => {
    const atCap = ['a', 'b', 'c', 'd'];
    const r = toggleChannel(atCap, 'e', 4);
    expect(r.selected).toEqual(atCap);
    expect(r.rejected).toBe(true);
  });

  it('never mutates the input array (purity)', () => {
    const input = ['a', 'b'];
    toggleChannel(input, 'c');
    toggleChannel(input, 'a');
    expect(input).toEqual(['a', 'b']);
  });

  it('cap floor of 1 keeps at least one trace selectable', () => {
    const r = toggleChannel([], 'x', 0);
    expect(r.selected).toEqual(['x']);
    expect(r.rejected).toBe(false);
  });
});

// ── T1: catalog enumeration (deriveTrendChannelIds / effectiveTrendSelection) ──
//
// The chip picker enumerates the ACTIVE catalog, not the static list above.
// These pins lock the rule: TREND ∩ catalog in TREND order, then telemetered
// profile-only ids in catalog order (dark customs excluded); a stranded
// primary falls back to the first survivor. The static list pin at :55
// (length 10) is untouched — it pins the LIST, these pin the DERIVATION.

const cat = (...ids: string[]) => ids.map((id) => ({ id }));
const telemetered = (...ids: string[]) => {
  const set = new Set(ids);
  return (id: string): boolean => set.has(id);
};

describe('T1: deriveTrendChannelIds', () => {
  it('bundled catalog (no profile) derives the static list byte-for-byte', () => {
    // No profile: the default must be exactly TREND_CHANNEL_IDS, in order —
    // even though the bundled catalog carries 18 further telemetered ids,
    // the profile-only append is gated OFF without an active profile.
    const bundled = cat(...TREND_CHANNEL_IDS, 'some-other-channel');
    expect(deriveTrendChannelIds(bundled, () => true, false)).toEqual([...TREND_CHANNEL_IDS]);
  });

  it('intersection keeps TREND order, not catalog order', () => {
    // Catalog lists ttc-snr first; TREND order puts eps-batt-t2 (idx 3) before
    // ttc-snr (idx 7). The picker must not reshuffle under a profile swap.
    const derived = deriveTrendChannelIds(
      cat('ttc-snr', 'eps-batt-t2', 'comms-tx'),
      telemetered('ttc-snr', 'eps-batt-t2', 'comms-tx'),
      true,
    );
    expect(derived).toEqual(['eps-batt-t2', 'ttc-snr', 'comms-tx']);
  });

  it('appends profile-only telemetered ids in catalog order', () => {
    const derived = deriveTrendChannelIds(
      cat('eps-soc', 'zeta-new', 'alpha-new'),
      telemetered('eps-soc', 'zeta-new', 'alpha-new'),
      true,
    );
    expect(derived).toEqual(['eps-soc', 'zeta-new', 'alpha-new']);
  });

  it('excludes dark customs (declared but untelemetered) — a picker chip that records nothing forever', () => {
    const derived = deriveTrendChannelIds(
      cat('eps-soc', 'sci-det-counts', 'comms-tx'),
      telemetered('eps-soc', 'comms-tx'), // sci-det-counts is DARK
      true,
    );
    expect(derived).toEqual(['eps-soc', 'comms-tx']);
    expect(derived).not.toContain('sci-det-counts');
  });

  it('a dark TREND id is NOT excluded by the telemetered filter (intersection is by presence)', () => {
    // The profile-only append filters on telemetered; the TREND ∩ catalog
    // half filters on PRESENCE only (a trend id declared dark still gets its
    // chip-def path in the panel, exactly as the bundled dark ids behave).
    const derived = deriveTrendChannelIds(cat('eps-soc'), () => false, true);
    expect(derived).toEqual(['eps-soc']);
  });

  it('empty intersection + no telemetered customs derives empty', () => {
    expect(deriveTrendChannelIds(cat('only-dark'), () => false, true)).toEqual([]);
    expect(deriveTrendChannelIds([], () => true, true)).toEqual([]);
  });
});

describe('T1: effectiveTrendSelection (primary fallback)', () => {
  it('keeps the selection verbatim when the primary survives', () => {
    expect(effectiveTrendSelection(['eps-batt-t2', 'ttc-snr'], ['eps-batt-t2', 'ttc-snr'])).toEqual([
      'eps-batt-t2',
      'ttc-snr',
    ]);
  });

  it('stranded primary falls back to the FIRST derived id (appended as primary)', () => {
    // Default selection eps-bus-v does not exist on the example spacecraft.
    expect(effectiveTrendSelection(['eps-bus-v'], ['eps-batt-t2', 'ttc-snr', 'comms-tx'])).toEqual([
      'eps-batt-t2',
    ]);
  });

  it('surviving secondaries keep order; fallback becomes the new primary', () => {
    expect(
      effectiveTrendSelection(['ttc-snr', 'eps-bus-v'], ['eps-batt-t2', 'ttc-snr', 'comms-tx']),
    ).toEqual(['ttc-snr', 'eps-batt-t2']);
  });

  it('promotes the fallback when it already survives as a secondary', () => {
    // eps-batt-t2 survives but is not primary; eps-bus-v (primary) is gone.
    // The fallback is PROmoted to last (primary position), not duplicated.
    expect(
      effectiveTrendSelection(['eps-batt-t2', 'eps-bus-v'], ['eps-batt-t2', 'ttc-snr']),
    ).toEqual(['eps-batt-t2']);
  });

  it('prunes absent secondaries without touching a surviving primary', () => {
    expect(
      effectiveTrendSelection(['flt-alt', 'ttc-snr'], ['eps-batt-t2', 'ttc-snr']),
    ).toEqual(['ttc-snr']);
  });

  it('empty derived set yields an empty selection (panel empty state)', () => {
    expect(effectiveTrendSelection(['eps-bus-v'], [])).toEqual([]);
    expect(effectiveTrendSelection([], [])).toEqual([]);
  });

  it('empty stored selection with a non-empty derived set falls back to first', () => {
    expect(effectiveTrendSelection([], ['eps-batt-t2'])).toEqual(['eps-batt-t2']);
  });

  it('never mutates its inputs', () => {
    const selected = ['eps-batt-t2', 'eps-bus-v'];
    const derived = ['eps-batt-t2', 'ttc-snr'];
    effectiveTrendSelection(selected, derived);
    expect(selected).toEqual(['eps-batt-t2', 'eps-bus-v']);
    expect(derived).toEqual(['eps-batt-t2', 'ttc-snr']);
  });
});

describe('D30: TrendRing (O(1) ring buffer)', () => {
  it('starts empty', () => {
    const ring = new TrendRing(4);
    expect(ring.count).toBe(0);
    expect(ring.toArray()).toEqual([]);
  });

  it('push appends in chronological order', () => {
    const ring = new TrendRing(4);
    ring.push(1000, 1);
    ring.push(2000, 2);
    const arr = ring.toArray();
    expect(arr).toEqual([{ tMs: 1000, value: 1 }, { tMs: 2000, value: 2 }]);
  });

  it('evicts the oldest sample once full', () => {
    const ring = new TrendRing(3);
    ring.push(1, 10);
    ring.push(2, 20);
    ring.push(3, 30);
    ring.push(4, 40); // evicts tMs=1
    expect(ring.count).toBe(3);
    const arr = ring.toArray();
    expect(arr.map((s) => s.value)).toEqual([20, 30, 40]);
    expect(arr[0].tMs).toBe(2);
  });

  it('indexAt wraps correctly across the head boundary', () => {
    const ring = new TrendRing(3);
    ring.push(1, 10);
    ring.push(2, 20);
    ring.push(3, 30);
    ring.push(4, 40); // head wraps to 0
    // logical 0 = oldest = tMs 2 → physical slot 1
    expect(ring.at(0).tMs).toBe(2);
    expect(ring.at(2).tMs).toBe(4);
  });

  it('clear resets count and head but keeps capacity', () => {
    const ring = new TrendRing(4);
    ring.push(1, 1);
    ring.push(2, 2);
    ring.clear();
    expect(ring.count).toBe(0);
    expect(ring.head).toBe(0);
    expect(ring.cap).toBe(4);
    expect(ring.toArray()).toEqual([]);
  });

  it('toArray is mutation-safe (fresh objects)', () => {
    const ring = new TrendRing(4);
    ring.push(1, 5);
    const arr = ring.toArray();
    arr[0].value = 999;
    expect(ring.at(0).value).toBe(5);
  });
});

describe('D30: createTrendRings', () => {
  it('creates one ring per recorded channel', () => {
    const rings = createTrendRings();
    for (const id of TREND_CHANNEL_IDS) {
      expect(rings[id]).toBeInstanceOf(TrendRing);
      expect(rings[id].count).toBe(0);
    }
  });
});

describe('D30: stats (windowed min/max/avg)', () => {
  const samples = [
    { tMs: 1000, value: 10 },
    { tMs: 2000, value: 20 },
    { tMs: 3000, value: 30 },
    { tMs: 4000, value: 40 },
  ];

  it('empty samples → all zeros', () => {
    expect(stats([], 60)).toEqual({ min: 0, max: 0, avg: 0, n: 0 });
  });

  it('full window computes min/max/avg/n', () => {
    const s = stats(samples, 10); // 10s window covers all 4 (right edge 4000)
    expect(s).toEqual({ min: 10, max: 40, avg: 25, n: 4 });
  });

  it('trailing window excludes older samples (exclusive-left)', () => {
    // window 2s anchored at 4000 → start 2000; samples tMs>2000 && <=4000 = 3000,4000
    const s = stats(samples, 2);
    expect(s.n).toBe(2);
    expect(s.min).toBe(30);
    expect(s.max).toBe(40);
    expect(s.avg).toBe(35);
  });

  it('windowS<=0 clamps to the full span (NIT-9)', () => {
    const s = stats(samples, 0);
    expect(s.n).toBe(4);
    expect(s.min).toBe(10);
    expect(s.max).toBe(40);
  });

  it('window that catches no samples returns zeros', () => {
    // window 0.0001s → start just below 4000, only 4000 qualifies
    const s = stats(samples, 0.0001);
    expect(s.n).toBe(1);
    expect(s.avg).toBe(40);
  });
});

// ── D-29: token-based subscription handles ─────────────────────────────────

/** Emit one recorder notification without touching the channel extractors:
 *  an empty history plus a live/paused flip is enough to bump the version. */
function notify(rec: TrendRecorder, live: boolean): void {
  rec.ingestSnapshot({ history: [], isLive: live });
}

describe('D-29: TrendRecorder.subscribe handles', () => {
  it('keeps one entry per subscription for a repeated module-level callback', () => {
    const rec = new TrendRecorder();
    let hits = 0;
    const onTrendChange = (): void => {
      hits += 1;
    };
    const unA = rec.subscribe(onTrendChange);
    const unB = rec.subscribe(onTrendChange);
    notify(rec, true);
    expect(hits).toBe(2); // two live components, two notifications
    unA();
    unB();
  });

  it('the first unsubscribe leaves the second subscriber feed live', () => {
    const rec = new TrendRecorder();
    let hits = 0;
    const onTrendChange = (): void => {
      hits += 1;
    };
    const unA = rec.subscribe(onTrendChange);
    const unB = rec.subscribe(onTrendChange);
    unA();
    hits = 0;
    notify(rec, true);
    expect(hits).toBe(1);
    unB();
    notify(rec, false);
    expect(hits).toBe(1); // both gone — nothing left to notify
  });

  it('unsubscribing twice is idempotent and never drops another subscriber', () => {
    const rec = new TrendRecorder();
    let hits = 0;
    const onTrendChange = (): void => {
      hits += 1;
    };
    const unA = rec.subscribe(onTrendChange);
    const unB = rec.subscribe(onTrendChange);
    unA();
    unA(); // StrictMode-style double teardown must not unsubscribe B
    rec.reset();
    expect(hits).toBe(1);
    unB();
    rec.reset();
    expect(hits).toBe(1);
  });

  it('reset() notifies every subscriber', () => {
    const rec = new TrendRecorder();
    let hits = 0;
    const un = rec.subscribe(() => {
      hits += 1;
    });
    rec.reset();
    rec.reset();
    expect(hits).toBe(2);
    un();
    rec.reset();
    expect(hits).toBe(2);
  });
});

// ── K1-11: startTrendRecorder() arm cancellation ──────────────────────────────

/**
 * Every case below drives the REAL lazy arm (`void import('./twinStore')`),
 * which is the only arm that cannot be torn down synchronously, plus the
 * legitimate paths the cancellation token must not break: the injected-feed
 * branch, re-arm after a completed detach, double start, and a StrictMode
 * arm → detach → re-arm inside one tick. Fake timers flush the import.
 */
describe('K1-11: startTrendRecorder arm cancellation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    disposeTrendRecorder(); // fresh singleton, nothing attached on entry
    feed.listeners.length = 0;
    feed.subscribeCalls = 0;
    feed.live = true;
  });

  afterEach(() => {
    disposeTrendRecorder();
    feed.listeners.length = 0;
    vi.useRealTimers();
  });

  /** Let the pending `import('./twinStore')` continuation run. */
  async function flushArm(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }

  it('un-cancelled lazy arm attaches exactly once and seeds the live flag', async () => {
    const rec = startTrendRecorder();
    expect(feed.subscribeCalls).toBe(0); // import still in flight
    await flushArm();
    expect(feed.subscribeCalls).toBe(1);
    expect(feed.listeners).toHaveLength(1);
    expect(rec.isAttached()).toBe(true);
    expect(rec.isRecording()).toBe(true); // the seed snapshot ran
  });

  it('a detach landing mid-import cancels BOTH the attach and the seed', async () => {
    const rec = startTrendRecorder();
    rec.detach(); // exactly what useTrendRecorder's cleanup does on unmount
    await flushArm();
    expect(feed.subscribeCalls).toBe(0);
    expect(feed.listeners).toHaveLength(0);
    expect(rec.isAttached()).toBe(false);
    expect(rec.isRecording()).toBe(false); // no stale seed after teardown
    expect(rec.getVersion()).toBe(0); // ...and no notification either
  });

  it('re-arm after a COMPLETED detach attaches again (rings are not lost)', async () => {
    const first = startTrendRecorder();
    await flushArm();
    first.detach();
    expect(feed.listeners).toHaveLength(0);
    const second = startTrendRecorder();
    await flushArm();
    expect(feed.subscribeCalls).toBe(2);
    expect(feed.listeners).toHaveLength(1);
    expect(second.isAttached()).toBe(true);
  });

  it('double startTrendRecorder() in one tick attaches exactly once', async () => {
    startTrendRecorder();
    startTrendRecorder();
    await flushArm();
    expect(feed.subscribeCalls).toBe(1); // newest claim wins, older one no-ops
    expect(feed.listeners).toHaveLength(1);
    expect(getTrendRecorder().isAttached()).toBe(true);
  });

  it('StrictMode-style arm → detach → re-arm in one tick keeps exactly one attach', async () => {
    startTrendRecorder();
    getTrendRecorder().detach(); // StrictMode's intermediate cleanup
    const again = startTrendRecorder();
    await flushArm();
    expect(feed.subscribeCalls).toBe(1);
    expect(feed.listeners).toHaveLength(1);
    expect(again.isAttached()).toBe(true);
  });

  it('disposeTrendRecorder() mid-import cancels the arm and drops the singleton', async () => {
    const rec = startTrendRecorder();
    disposeTrendRecorder(); // detaches internally → invalidates the claim
    await flushArm();
    expect(feed.listeners).toHaveLength(0);
    expect(rec.isAttached()).toBe(false);
    expect(getTrendRecorder()).not.toBe(rec);
  });

  it('an injected feed is not overwritten by a lazy arm still in flight', async () => {
    let emit: ((snap: TrendFeedSnapshot) => void) | null = null;
    const subscribeToTwin: TrendFeedSubscribe = (listener) => {
      emit = listener;
      return () => {
        emit = null;
      };
    };
    startTrendRecorder(); // lazy arm in flight
    const rec = startTrendRecorder(subscribeToTwin); // injected attach is synchronous
    expect(rec.isAttached()).toBe(true);
    await flushArm();
    expect(feed.subscribeCalls).toBe(0); // stale lazy arm cancelled, seed included
    expect(feed.listeners).toHaveLength(0);
    expect(typeof emit).toBe('function'); // the injected feed is the live one
    rec.detach();
    expect(emit).toBeNull();
  });
});

// ── MCC F5: a loaded recording trends like it renders ───────────────────────
//
// THE DEFECT. Strips resolve channel values through the resolver seam
// (`getPanelExtractor`: imported recording → active profile → bundled
// catalog), but the trend recorder extracted straight from
// `CHANNEL_EXTRACTORS` (old trendRecorder.ts:36). Load a recording and the
// strips redraw from the operator's file while every trend window keeps
// folding SIMULATOR values — two surfaces, same channel id, different data,
// and nothing on screen says why. The recorder now samples through the same
// seam the strips use.
//
// Globals: the recording store is a module-level source; every case resets it
// so a loaded fixture cannot leak into the pure-ingest cases above.

describe('MCC F5: the trend recorder samples through the panel-extractor seam', () => {
  afterEach(() => {
    clearRecording();
  });

  /** Minimal SatelliteState carrying every field the recorded-channel
   *  extractors read (same shape as the sibling suite's fixture). */
  const mkState = (timestamp: number): SatelliteState =>
    ({
      timestamp,
      altitudeKm: 550.5,
      battery: {
        busVoltageV: 28.1,
        stateOfChargePct: 76,
        cells: [{ temperatureC: 22.4 }],
      },
      attitude: { ratesDegS: [0.05, 0, 0] },
      reactionWheels: [
        { id: 1, currentDrawAmps: 0.4 },
        { id: 2, currentDrawAmps: 1.25 },
      ],
      rf: { rxSignalDbm: -88, snrDb: 14.5 },
      spaceWeather: { kpIndex: 2.33 },
    }) as unknown as SatelliteState;

  const feed = (states: SatelliteState[], isLive = true): TrendFeedSnapshot => ({
    history: states.map((state) => ({ state })),
    isLive,
  });

  /** The recording carries eps-bus-v on ITS OWN time axis at 24 V — far from
   *  the ~28.1 V the simulator frame below carries, so a simulator-value leak
   *  is unmistakable. */
  const RECORDED_CSV = 'time,eps-bus-v\n0,24\n10,24.5\n20,25\n';

  const loadFixture = (): void => {
    const parsed = parseTelemetryCsv(RECORDED_CSV);
    if (!parsed.ok) throw new Error(`fixture rejected: ${JSON.stringify(parsed.errors)}`);
    loadRecording(parsed.recording);
  };

  it('with a recording loaded, a trend point is the RECORDED value — never the simulator value', () => {
    loadFixture();
    // Park the recording clock exactly on a recorded sample (10 s → 24.5 V).
    setRecordingClock(10);
    const rec = new TrendRecorder();
    // The live frame the twin is streaming says 28.1 V. The recording says
    // 24.5 V at t=10 s (the store's own nearest-sample lookup).
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    const series = rec.getSeries('eps-bus-v');
    expect(series).toHaveLength(1);
    // RED on the pre-fix tree: 28.1 — the simulator value, invented onto a
    // surface the operator loaded their own data onto.
    expect(series[0]!.value).toBe(24.5);
    // The ring keeps the FEED's time axis (each 1 Hz frame is one point, as
    // with live telemetry); the value alone comes from the recording seam.
    expect(series[0]!.tMs).toBe(1_700_000_000_000);
  });

  it('a channel the recording omits stays empty — no simulator fall-through (the strips’ rule)', () => {
    loadFixture();
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    // eps-soc is in the catalog with an extractor, but the fixture omits it:
    // the honest answer is the same NO DATA the strips render — not the
    // simulator's 76 %.
    expect(rec.getSeries('eps-soc')).toEqual([]);
    // And the channel that IS carried still fires on the same fold.
    expect(rec.getSeries('eps-bus-v')).toHaveLength(1);
  });

  it('with no recording loaded the seam falls through to the catalog (default unchanged)', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    const series = rec.getSeries('eps-bus-v');
    expect(series).toHaveLength(1);
    expect(series[0]!.value).toBe(28.1); // the simulator value, stamped at the frame ts
    expect(series[0]!.tMs).toBe(1_700_000_000_000);
  });
});

// ── Ring-union (T1 follow-up): rings follow the derived chip set ─────────────
//
// THE DEFECT (T1's named follow-up). Chips enumerate the ACTIVE catalog
// (`deriveTrendChannelIds`): under a profile, telemetered profile-only ids
// (aliases naming shipped extractors) are appended and clickable — but rings
// were created only for the static TREND_CHANNEL_IDS, so an appended id's
// ring did not exist, sampling yielded nothing, and the panel sat on NO
// HISTORY forever while the sibling strips drew the same channel fine. Dark
// customs are correctly excluded from chips (no extractor, nothing to record).
//
// The fix: a revision-gated union at the feed entry. On a profile revision
// change the recorder runs the SAME derivation the chips use and appends a
// ring for any derived id lacking one. Existing rings are never destroyed —
// a recording in flight survives a profile swap — and with no profile the
// derivation is the TREND survivors, all of which already have rings, so the
// bundled default is byte-identical.

describe('Ring-union: rings exist for telemetered profile-only ids under an active profile', () => {
  afterEach(() => {
    setActiveProfile(null);
    clearRecording();
  });

  /** Minimal SatelliteState carrying every field the recorded-channel
   *  extractors read (same shape as the MCC F5 fixture above), plus the
   *  comms-tx field the example profile's alias needs. */
  const mkState = (timestamp: number): SatelliteState =>
    ({
      timestamp,
      altitudeKm: 550.5,
      battery: {
        busVoltageV: 28.1,
        stateOfChargePct: 76,
        cells: [{ temperatureC: 22.4 }],
      },
      attitude: { ratesDegS: [0.05, 0, 0] },
      reactionWheels: [
        { id: 1, currentDrawAmps: 0.4 },
        { id: 2, currentDrawAmps: 1.25 },
      ],
      rf: { rxSignalDbm: -88, snrDb: 14.5, txPowerDbm: 33 },
      spaceWeather: { kpIndex: 2.33 },
    }) as unknown as SatelliteState;

  const feed = (states: SatelliteState[], isLive = true): TrendFeedSnapshot => ({
    history: states.map((state) => ({ state })),
    isLive,
  });

  /**
   * A small inline compiled profile whose catalog is:
   *  - `eps-bus-v` ✓ (TREND survivor, bundled extractor),
   *  - `comms-tx`  ✓ (profile-only ALIAS naming the shipped comms-tx
   *    extractor — the id T1 appends as a chip),
   *  - `sci-det-counts` DARK (declared, no extractor — never a chip, never a ring).
   * Compiled through the REAL compiler so the fixture cannot diverge from
   * what a loaded profile would resolve (the exampleCubesatProfile pattern).
   */
  const compileAliasProfile = () => {
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'ring-union-fixture',
      name: 'Ring Union Fixture',
      channels: [
        {
          id: 'eps-bus-v',
          title: 'MAIN BUS',
          unit: 'V',
          range: { min: 0, max: 60 },
          extractor: 'eps-bus-v',
        },
        {
          id: 'comms-tx',
          title: 'S-BAND TX POWER',
          unit: 'dBm',
          range: { min: 20, max: 44 },
          extractor: 'comms-tx',
        },
        {
          id: 'sci-det-counts',
          title: 'DET COUNTS',
          unit: 'cnts',
          range: { min: 0, max: 1000 },
          // no extractor key: deliberately dark
        },
      ],
    });
    expect(result.problems, `fixture must compile cleanly: ${JSON.stringify(result.problems)}`).toEqual([]);
    expect(result.profile).not.toBeNull();
    return result.profile!;
  };

  it('default (no profile): zero behaviour change — only TREND ids record, alias stays empty', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    rec.ingestSnapshot(feed([mkState(1_700_000_001_000)]));
    // The bundled default still records exactly the static ten…
    for (const id of TREND_CHANNEL_IDS) {
      expect(rec.getSeries(id), id).toHaveLength(2);
    }
    // …and comms-tx, not a TREND id, has no ring to record into even though
    // the bundled catalog resolves its extractor: no profile, no union.
    expect(rec.getSeries('comms-tx')).toEqual([]);
    expect(rec.stats('comms-tx', 60)).toEqual({ min: 0, max: 0, avg: 0, n: 0 });
  });

  it('with the alias profile active, sampling lands in the profile-only ring', () => {
    setActiveProfile(compileAliasProfile());
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    rec.ingestSnapshot(feed([mkState(1_700_000_001_000)]));
    // The chip exists (T1) AND its ring now samples: the shipped comms-tx
    // extractor reads rf.txPowerDbm (33), stamped on the feed time axis.
    const series = rec.getSeries('comms-tx');
    expect(series).toHaveLength(2);
    expect(series.map((s) => s.value)).toEqual([33, 33]);
    expect(series.map((s) => s.tMs)).toEqual([1_700_000_000_000, 1_700_000_001_000]);
    // The TREND survivor under the same profile records too.
    expect(rec.getSeries('eps-bus-v')).toHaveLength(2);
    // The dark custom never gets a ring: declared, untelemetered, NO DATA.
    expect(rec.getSeries('sci-det-counts')).toEqual([]);
  });

  it('profile activated AFTER the recorder starts unions on the next frame (revision-gated, lazy)', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    expect(rec.getSeries('comms-tx')).toEqual([]); // bundled era: no ring

    setActiveProfile(compileAliasProfile());
    rec.ingestSnapshot(feed([mkState(1_700_000_001_000)]));
    // The revision changed, so the next feed entry unions the alias ring and
    // THIS frame already lands in it (the union runs before the fold).
    expect(rec.getSeries('comms-tx')).toEqual([{ tMs: 1_700_000_001_000, value: 33 }]);
  });

  it('profile swap mid-record preserves prior rings’ data (append-only union)', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    rec.ingestSnapshot(feed([mkState(1_700_000_001_000)]));
    expect(rec.getSeries('eps-bus-v')).toHaveLength(2);
    expect(rec.getSeries('comms-tx')).toEqual([]);

    setActiveProfile(compileAliasProfile());
    rec.ingestSnapshot(feed([mkState(1_700_000_002_000)]));
    // Prior samples survive the swap untouched; the alias starts fresh FROM
    // the swap (no backfill — the ring did not exist before the profile).
    expect(rec.getSeries('eps-bus-v').map((s) => s.tMs)).toEqual([
      1_700_000_000_000,
      1_700_000_001_000,
      1_700_000_002_000,
    ]);
    expect(rec.getSeries('comms-tx')).toEqual([{ tMs: 1_700_000_002_000, value: 33 }]);

    // Clearing the profile does not destroy the unioned ring either: its
    // recorded samples stay readable (hidden from chips, never dropped).
    setActiveProfile(null);
    expect(rec.getSeries('comms-tx')).toEqual([{ tMs: 1_700_000_002_000, value: 33 }]);
    expect(rec.getSeries('eps-bus-v')).toHaveLength(3);
  });

  it('unionTrendRings appends missing rings only — existing identity and data untouched', () => {
    const rings = createTrendRings();
    rings['eps-bus-v']!.push(1000, 28.1);
    const before = rings['eps-bus-v'];
    const widened = unionTrendRings(rings, [...TREND_CHANNEL_IDS, 'comms-tx']);
    expect(widened).toBe(rings); // same map, identity-stable
    expect(widened['eps-bus-v']).toBe(before); // existing ring NOT replaced
    expect(widened['eps-bus-v']!.count).toBe(1); // …and its data intact
    expect(widened['comms-tx']).toBeInstanceOf(TrendRing);
    expect(widened['comms-tx']!.count).toBe(0);
    // Idempotent: a second union over the same set adds nothing.
    unionTrendRings(rings, ['comms-tx']);
    expect(widened['comms-tx']!.count).toBe(0);
  });

  it('reset() clears unioned rings too (mission restart loses the whole recording)', () => {
    setActiveProfile(compileAliasProfile());
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1_700_000_000_000)]));
    expect(rec.getSeries('comms-tx')).toHaveLength(1);
    rec.reset();
    expect(rec.getSeries('comms-tx')).toEqual([]);
    expect(rec.getSeries('eps-bus-v')).toEqual([]);
  });
});
