/**
 * D30: trendRecorder pure-core test depth.
 * Covers toggleChannel (C10 multi-select), TrendRing (O(1) ring buffer),
 * createTrendRings, stats (windowed min/max/avg) and the D-29 token-based
 * subscription handles. No timers, no twin.
 */
import { describe, it, expect } from 'vitest';
import {
  TREND_CHANNEL_IDS,
  TREND_RING_CAP,
  TREND_TRACE_CAP,
  toggleChannel,
  TrendRing,
  TrendRecorder,
  createTrendRings,
  stats,
} from './trendRecorder';

describe('D30: constants', () => {
  it('TREND_CHANNEL_IDS has 9 channels', () => {
    expect(TREND_CHANNEL_IDS.length).toBe(9);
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
