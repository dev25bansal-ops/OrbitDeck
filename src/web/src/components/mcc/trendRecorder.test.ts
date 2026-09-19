/**
 * W5D (2026-09-19): trendRecorder suite — ring buffer + store-feed wiring.
 *
 * twinStore itself is never imported (the recorder arms lazily behind a
 * dynamic import): these tests drive the exported pure `ingest`/`stats`, the
 * `TrendRing` storage and a bare `TrendRecorder` with fabricated
 * TwinSnapshot-shaped feeds — exactly the path the live store listener
 * takes.
 *
 * MINOR-4 refactor notes: `ingest` now folds IN PLACE into mutable rings
 * (O(1) push, no per-frame array churn); the "never mutates the input"
 * contract became "never mutates the state snapshot". All externally
 * observable behaviors (append/skip/evict/dedupe/restart/stats) stay
 * pinned here.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SatelliteState } from '../../types/satellite';
import type { StripSample } from './stripMath';
import {
  createTrendRings,
  disposeTrendRecorder,
  getTrendRecorder,
  ingest,
  noteMissionReset,
  stats,
  TrendRecorder,
  TrendRing,
  TREND_CHANNEL_IDS,
  TREND_RING_CAP,
  type TrendFeedSnapshot,
} from '../../state/trendRecorder';

// ── fixtures ─────────────────────────────────────────────────────────────────

/** Minimal SatelliteState carrying every field the 9 extractors read. */
function mkState(timestamp: number, over: Partial<SatelliteState> = {}): SatelliteState {
  return {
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
    ...over,
  } as unknown as SatelliteState;
}

const frame = (state: SatelliteState) => ({ state });
const feed = (states: SatelliteState[], isLive = true): TrendFeedSnapshot => ({
  history: states.map(frame),
  isLive,
});

// ── TrendRing (MINOR-4 storage) ──────────────────────────────────────────────

describe('TrendRing', () => {
  it('wraps the write head and evicts the oldest past capacity', () => {
    const ring = new TrendRing(4);
    for (let i = 1; i <= 6; i++) ring.push(i * 1000, i);
    expect(ring.count).toBe(4);
    // logical 0 = oldest retained (i=3), logical 3 = newest (i=6)
    expect(ring.at(0)).toEqual({ tMs: 3000, value: 3 });
    expect(ring.at(3)).toEqual({ tMs: 6000, value: 6 });
    expect(ring.indexAt(0)).toBe(2); // physical slot after 6 pushes into cap 4
  });

  it('toArray materializes chronologically and is mutation-safe', () => {
    const ring = new TrendRing(4);
    ring.push(1000, 1);
    ring.push(2000, 2);
    const a = ring.toArray();
    a.push({ tMs: 9999, value: 9 });
    a[0].value = -1;
    expect(ring.toArray()).toEqual([
      { tMs: 1000, value: 1 },
      { tMs: 2000, value: 2 },
    ]);
  });

  it('clear() drops samples but keeps the buffers for reuse', () => {
    const ring = new TrendRing(4);
    ring.push(1000, 1);
    ring.clear();
    expect(ring.count).toBe(0);
    expect(ring.toArray()).toEqual([]);
    ring.push(2000, 2); // head re-arms at slot 0
    expect(ring.at(0).tMs).toBe(2000);
  });
});

// ── stats (pure) ─────────────────────────────────────────────────────────────

describe('trend stats', () => {
  it('empty samples → n:0 (and zeroed fields, no NaN)', () => {
    expect(stats([], 300)).toEqual({ min: 0, max: 0, avg: 0, n: 0 });
  });

  it('full-window min/max/avg math', () => {
    const s: StripSample[] = [
      { tMs: 1000, value: 10 },
      { tMs: 2000, value: -4 },
      { tMs: 3000, value: 7 },
    ];
    const r = stats(s, 60);
    expect(r).toEqual({ min: -4, max: 10, avg: (10 - 4 + 7) / 3, n: 3 });
  });

  it('window slice keeps only the trailing windowS seconds', () => {
    const s: StripSample[] = [
      { tMs: 0, value: 100 }, // 5 s before the newest → outside a 2 s window
      { tMs: 1000, value: 1 },
      { tMs: 2000, value: 3 },
      { tMs: 3000, value: 5 },
    ];
    const r = stats(s, 2); // rightEdge 3000, start 1000 → (1000, 3000]
    expect(r.n).toBe(2);
    expect(r.min).toBe(3);
    expect(r.max).toBe(5);
    expect(r.avg).toBe(4);
  });

  it('window edges: left edge exclusive, right edge (newest) inclusive', () => {
    const s: StripSample[] = [
      { tMs: 1000, value: 99 }, // exactly rightEdge - windowMs → excluded
      { tMs: 2000, value: 1 }, // == rightEdge → included
    ];
    const r = stats(s, 1);
    expect(r.n).toBe(1);
    expect(r.min).toBe(1);
  });

  it('single sample → min=max=avg', () => {
    expect(stats([{ tMs: 5000, value: 42 }], 60)).toEqual({ min: 42, max: 42, avg: 42, n: 1 });
  });

  it('windowS <= 0 clamps to the full span (NIT-9, pure array form)', () => {
    const s: StripSample[] = [
      { tMs: 1000, value: 5 },
      { tMs: 2000, value: 7 },
    ];
    expect(stats(s, 0)).toEqual({ min: 5, max: 7, avg: 6, n: 2 });
    expect(stats(s, -30)).toEqual(stats(s, 0));
  });
});

// ── ingest (in-place ring fold) ──────────────────────────────────────────────

describe('trend ingest', () => {
  it('appends one {tMs,value} per recorded channel from a full frame', () => {
    const rings = createTrendRings();
    const next = ingest(rings, mkState(1000));
    for (const id of TREND_CHANNEL_IDS) {
      expect(next[id].count, id).toBe(1);
      expect(next[id].at(0).tMs, id).toBe(1000);
    }
    expect(next['eps-bus-v'].at(0).value).toBe(28.1);
    expect(next['flt-kp'].at(0).value).toBe(2.33);
  });

  it('skips a channel whose value is missing/non-finite (others still append)', () => {
    const rings = createTrendRings();
    const noRw2 = mkState(1000, { reactionWheels: [{ id: 1, currentDrawAmps: 0.4 }] } as Partial<SatelliteState>);
    const next = ingest(rings, noRw2);
    expect(next['gnc-rw2-current'].count).toBe(0);
    expect(next['eps-bus-v'].count).toBe(1);
    // NaN values are dropped too
    const nan = mkState(2000);
    nan.battery.busVoltageV = Number.NaN;
    const after = ingest(next, nan);
    expect(after['eps-bus-v'].count).toBe(1); // no append of the NaN frame
  });

  it('evicts the oldest sample past the 1800-sample ring cap', () => {
    const rings = createTrendRings();
    for (let i = 1; i <= TREND_RING_CAP; i++) rings['eps-bus-v'].push(i, 1);
    ingest(rings, mkState(TREND_RING_CAP + 1));
    expect(rings['eps-bus-v'].count).toBe(TREND_RING_CAP);
    expect(rings['eps-bus-v'].at(0).tMs).toBe(2); // oldest (tMs 1) evicted
    expect(rings['eps-bus-v'].at(TREND_RING_CAP - 1)).toEqual({
      tMs: TREND_RING_CAP + 1,
      value: 28.1,
    });
  });

  it('folds in place: same map + ring identities, state snapshot untouched (MINOR-4)', () => {
    const rings = createTrendRings();
    const state = mkState(1000);
    const snapshotOfState = JSON.stringify(state);
    const ret = ingest(rings, state);
    expect(ret).toBe(rings); // no structural copy per frame
    expect(ret['eps-bus-v']).toBe(rings['eps-bus-v']); // same ring, appended
    expect(JSON.stringify(state)).toBe(snapshotOfState); // pure over the snapshot
    // second frame appends to the SAME ring objects (O(1), no churn)
    const ret2 = ingest(rings, mkState(2000, { altitudeKm: 551 }));
    expect(ret2['eps-bus-v']).toBe(rings['eps-bus-v']);
    expect(rings['eps-bus-v'].count).toBe(2);
  });
});

// ── TrendRecorder (dedupe feed wiring, tested with fake snapshots) ──────────

describe('TrendRecorder', () => {
  it('dedupes: repeat notifications with the same newest timestamp append once', () => {
    const rec = new TrendRecorder();
    const snap = feed([mkState(1000)]);
    rec.ingestSnapshot(snap);
    rec.ingestSnapshot(snap); // 10 Hz re-notification of the same frame
    rec.ingestSnapshot(snap);
    expect(rec.getSeries('eps-bus-v')).toHaveLength(1);
    const v = rec.getVersion();
    rec.ingestSnapshot(snap);
    expect(rec.getVersion()).toBe(v); // no version churn while deduped
  });

  it('advances: a newer frame timestamp appends again', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000)]));
    rec.ingestSnapshot(feed([mkState(1000), mkState(2000)]));
    const s = rec.getSeries('ttc-snr');
    expect(s).toHaveLength(2);
    expect(s.map((x) => x.tMs)).toEqual([1000, 2000]);
  });

  it('reset() clears every ring, bumps version and re-arms dedupe', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000)]));
    const v = rec.getVersion();
    rec.reset();
    for (const id of TREND_CHANNEL_IDS) expect(rec.getSeries(id), id).toHaveLength(0);
    expect(rec.getVersion()).toBe(v + 1);
    // same timestamp again after reset is treated as fresh (dedupe cleared)
    rec.ingestSnapshot(feed([mkState(1000)]));
    expect(rec.getSeries('eps-bus-v')).toHaveLength(1);
  });

  it('getSeries returns a mutation-safe copy', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000)]));
    const a = rec.getSeries('eps-soc');
    a.push({ tMs: 9999, value: 666 });
    a[0].value = -1;
    const b = rec.getSeries('eps-soc');
    expect(b).toHaveLength(1);
    expect(b[0].value).toBe(76);
  });

  it('unknown channel ids read as empty (series [] / stats n:0)', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000)]));
    expect(rec.getSeries('sci-nadir-error')).toEqual([]);
    expect(rec.stats('no-such-channel', 60)).toEqual({ min: 0, max: 0, avg: 0, n: 0 });
  });

  it('stats() matches the pure array stats and windows over the ring directly', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000, { altitudeKm: 100 })]));
    rec.ingestSnapshot(feed([mkState(2000, { altitudeKm: 200 })]));
    rec.ingestSnapshot(feed([mkState(3000, { altitudeKm: 300 })]));
    // (2000, 3000] → only the newest frame
    expect(rec.stats('flt-alt', 1)).toEqual({ min: 300, max: 300, avg: 300, n: 1 });
    // (1000, 3000] → the two newest
    expect(rec.stats('flt-alt', 2)).toEqual({ min: 200, max: 300, avg: 250, n: 2 });
    // full window covers everything, same as the pure helper on the copy
    expect(rec.stats('flt-alt', 3600)).toEqual(stats(rec.getSeries('flt-alt'), 3600));
  });

  it('stats() with windowS <= 0 clamps to the full ring span (NIT-9)', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000)]));
    rec.ingestSnapshot(feed([mkState(1000), mkState(2000)]));
    expect(rec.stats('eps-bus-v', 0)).toEqual({ min: 28.1, max: 28.1, avg: 28.1, n: 2 });
    expect(rec.stats('eps-bus-v', -5)).toEqual(rec.stats('eps-bus-v', 0));
  });

  it('rewound timestamps (deterministic-clock restart) clear the rings and re-record', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(5000)]));
    rec.ingestSnapshot(feed([mkState(6000)]));
    expect(rec.getSeries('flt-alt')).toHaveLength(2);
    rec.ingestSnapshot(feed([mkState(1000)])); // clock went back → safety net
    const s = rec.getSeries('flt-alt');
    expect(s).toHaveLength(1);
    expect(s[0].tMs).toBe(1000);
  });

  // ── MINOR-7 / A08-M3: wall-clock restart detection (the live rule) ────────

  it('new run: history identity change WITH length drop clears rings even when ts moves forward', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000), mkState(2000), mkState(3000)]));
    expect(rec.getSeries('eps-bus-v')).toHaveLength(1); // only newest frame lands
    // twinStore restarts with a FRESH SHORTER history; wall-clock ts moves
    // FORWARD (the old rewind rule could never see this — A08 M3).
    rec.ingestSnapshot(feed([mkState(4000)]));
    const s = rec.getSeries('eps-bus-v');
    expect(s).toHaveLength(1);
    expect(s[0].tMs).toBe(4000);
  });

  it('commit({history: []}) (scenario/spacecraft restart) clears the rings', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000)]));
    rec.ingestSnapshot({ history: [], isLive: true });
    expect(rec.getSeries('eps-bus-v')).toHaveLength(0);
    // the next frame of the new run records fresh, even forward in time
    rec.ingestSnapshot(feed([mkState(2000)]));
    expect(rec.getSeries('eps-bus-v')).toHaveLength(1);
  });

  it('sliding history at the cap (same length, new identity) does NOT clear', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(1000), mkState(2000)]));
    // 120-cap slide analogue: array replaced, length unchanged → keep rings.
    rec.ingestSnapshot(feed([mkState(2000), mkState(3000)]));
    rec.ingestSnapshot(feed([mkState(3000), mkState(4000)]));
    expect(rec.getSeries('eps-bus-v').map((x) => x.tMs)).toEqual([2000, 3000, 4000]);
  });

  it('noteMissionReset() resets the singleton (A08 explicit wiring point)', () => {
    disposeTrendRecorder();
    try {
      const rec = getTrendRecorder();
      rec.ingestSnapshot(feed([mkState(1000)]));
      expect(rec.getSeries('eps-bus-v')).toHaveLength(1);
      const v = rec.getVersion();
      noteMissionReset();
      expect(rec.getSeries('eps-bus-v')).toHaveLength(0);
      expect(rec.getVersion()).toBe(v + 1); // subscribers notified
    } finally {
      disposeTrendRecorder();
    }
  });

  it('tracks live/paused mode and notifies subscribers only on change', () => {
    const rec = new TrendRecorder();
    const listener = vi.fn();
    const off = rec.subscribe(listener);
    expect(rec.isRecording()).toBe(false);
    rec.ingestSnapshot(feed([mkState(1000)], true));
    expect(rec.isRecording()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    rec.ingestSnapshot(feed([mkState(1000)], true)); // deduped, no mode flip
    expect(listener).toHaveBeenCalledTimes(1);
    rec.ingestSnapshot(feed([mkState(1000)], false)); // pause → notify even w/o frame
    expect(rec.isRecording()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    rec.ingestSnapshot(feed([mkState(2000)], true));
    expect(listener).toHaveBeenCalledTimes(2); // unsubscribed
  });

  it('attach() wires an injected subscribe exactly once', () => {
    const rec = new TrendRecorder();
    let emit: ((snap: TrendFeedSnapshot) => void) | null = null;
    const unsub = vi.fn(() => {
      emit = null;
    });
    const subscribe = (l: (snap: TrendFeedSnapshot) => void) => {
      emit = l;
      return unsub;
    };
    rec.attach(subscribe);
    rec.attach(subscribe); // lazy-start guard: second attach is a no-op
    expect(emit).not.toBeNull();
    emit!(feed([mkState(1000)]));
    expect(rec.getSeries('gnc-rate-x')).toHaveLength(1);
    rec.detach();
    expect(unsub).toHaveBeenCalledTimes(1);
    expect(rec.isAttached()).toBe(false);
  });
});
