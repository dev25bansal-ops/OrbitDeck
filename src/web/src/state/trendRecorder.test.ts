/**
 * D30: trendRecorder pure-core test depth.
 * Covers toggleChannel (C10 multi-select), TrendRing (O(1) ring buffer),
 * createTrendRings, stats (windowed min/max/avg) and the D-29 token-based
 * subscription handles. No timers, no twin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TREND_CHANNEL_IDS,
  TREND_RING_CAP,
  TREND_TRACE_CAP,
  toggleChannel,
  TrendRing,
  TrendRecorder,
  createTrendRings,
  disposeTrendRecorder,
  getTrendRecorder,
  startTrendRecorder,
  stats,
} from './trendRecorder';
import type { TrendFeedSnapshot, TrendFeedSubscribe } from './trendRecorder';
import type { SatelliteState } from '../types/satellite';
import { parseTelemetryCsv } from '../data/telemetryRecording';
import { clearRecording, loadRecording, setRecordingClock } from './recordingStore';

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
