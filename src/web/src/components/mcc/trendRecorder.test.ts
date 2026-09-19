/**
 * W5D (2026-09-19): trendRecorder suite — pure math + store-feed wiring.
 *
 * twinStore itself is never imported (the recorder arms lazily behind a
 * dynamic import): these tests drive the exported pure `ingest`/`stats` and
 * a bare `TrendRecorder` with fabricated TwinSnapshot-shaped feeds, which is
 * exactly the path the live store listener takes.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SatelliteState } from '../../types/satellite';
import type { StripSample } from './stripMath';
import {
  ingest,
  stats,
  TrendRecorder,
  TREND_CHANNEL_IDS,
  TREND_RING_CAP,
  type TrendFeedSnapshot,
  type TrendRings,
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

const emptyRings = (): TrendRings => {
  const r: Record<string, StripSample[]> = {};
  for (const id of TREND_CHANNEL_IDS) r[id] = [];
  return r;
};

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
});

// ── ingest (pure ring fold) ──────────────────────────────────────────────────

describe('trend ingest', () => {
  it('appends one {tMs,value} per recorded channel from a full frame', () => {
    const next = ingest(emptyRings(), mkState(1000));
    for (const id of TREND_CHANNEL_IDS) {
      expect(next[id], id).toHaveLength(1);
      expect(next[id][0].tMs, id).toBe(1000);
    }
    expect(next['eps-bus-v'][0].value).toBe(28.1);
    expect(next['flt-kp'][0].value).toBe(2.33);
  });

  it('skips a channel whose value is missing/non-finite (others still append)', () => {
    const noRw2 = mkState(1000, { reactionWheels: [{ id: 1, currentDrawAmps: 0.4 }] } as Partial<SatelliteState>);
    const next = ingest(emptyRings(), noRw2);
    expect(next['gnc-rw2-current']).toHaveLength(0);
    expect(next['eps-bus-v']).toHaveLength(1);
    // NaN values are dropped too
    const nan = mkState(2000);
    nan.battery.busVoltageV = Number.NaN;
    const after = ingest(next, nan);
    expect(after['eps-bus-v']).toHaveLength(1); // no append of the NaN frame
  });

  it('evicts the oldest sample past the 1800-sample ring cap', () => {
    const long: StripSample[] = Array.from({ length: TREND_RING_CAP }, (_, i) => ({
      tMs: i + 1,
      value: 1,
    }));
    const rings: TrendRings = { ...emptyRings(), 'eps-bus-v': long };
    const next = ingest(rings, mkState(TREND_RING_CAP + 1));
    expect(next['eps-bus-v']).toHaveLength(TREND_RING_CAP);
    expect(next['eps-bus-v'][0].tMs).toBe(2); // oldest (tMs 1) evicted
    expect(next['eps-bus-v'][TREND_RING_CAP - 1]).toEqual({ tMs: TREND_RING_CAP + 1, value: 28.1 });
  });

  it('is pure: input rings and their arrays are never mutated', () => {
    const before = emptyRings();
    const beforeBus = before['eps-bus-v'];
    const after = ingest(before, mkState(1000));
    expect(beforeBus).toHaveLength(0); // original array untouched
    expect(after['eps-bus-v']).not.toBe(beforeBus); // new array identity
    // untouched channel keeps identity (cheap structural sharing)
    const after2 = ingest(after, mkState(2000, { altitudeKm: 551 }));
    expect(after2['eps-bus-v']).not.toBe(after['eps-bus-v']); // appended → new
    expect(after['eps-bus-v']).toHaveLength(1); // previous map still intact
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

  it('rewound timestamps (mission restart) clear the rings and re-record', () => {
    const rec = new TrendRecorder();
    rec.ingestSnapshot(feed([mkState(5000)]));
    rec.ingestSnapshot(feed([mkState(6000)]));
    expect(rec.getSeries('flt-alt')).toHaveLength(2);
    rec.ingestSnapshot(feed([mkState(1000)])); // store reset → clock went back
    const s = rec.getSeries('flt-alt');
    expect(s).toHaveLength(1);
    expect(s[0].tMs).toBe(1000);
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
