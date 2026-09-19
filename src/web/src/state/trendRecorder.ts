/**
 * W5D (2026-09-19): trendRecorder — the MCC long-horizon telemetry history.
 *
 * The twin's presentation history is capped at 120 frames (2 min @ 1 Hz),
 * which is too short for eclipse-scale trend watching. This module keeps a
 * per-channel ring of 1800 samples (30 min @ 1 Hz) for a fixed subset of
 * CHANNEL_CATALOG ids, fed by a SINGLE lazy subscription to twinStore.
 *
 * Design contract:
 *  - No timers of its own: it piggybacks store notifications (which fire at
 *    ~10 Hz) and DEDUPES on the newest history-frame timestamp, so exactly
 *    one sample lands per 1 Hz frame regardless of notification rate.
 *  - Deterministic + jsdom-safe: nothing touches twinStore at import time.
 *    `startTrendRecorder()` (called by the hook, not the module) wires the
 *    feed via a DYNAMIC import so pure-logic tests never instantiate the
 *    store; tests can also drive `ingestSnapshot()` directly with fake
 *    snapshots, or inject a subscribe override.
 *  - The pure core (`ingest`, `stats`) is exported for unit testing and is
 *    used verbatim by the live recorder — one code path, no drift.
 */
import type { SatelliteState } from '../types/satellite';
import type { StripSample } from '../components/mcc/stripMath';

// ── configuration ────────────────────────────────────────────────────────────

/** Recorded channel ids (must exist in CHANNEL_CATALOG; see consolePositions). */
export const TREND_CHANNEL_IDS: readonly string[] = [
  'eps-bus-v',
  'eps-soc',
  'eps-batt-t',
  'gnc-rate-x',
  'gnc-rw2-current',
  'ttc-rx',
  'ttc-snr',
  'flt-alt',
  'flt-kp',
];

/** Ring capacity: 1800 samples @ 1 Hz = 30 minutes of trend history. */
export const TREND_RING_CAP = 1800;

/**
 * channel id → value extraction, replicated from ConsoleLayout's
 * CHANNEL_EXTRACTORS subset (ConsoleLayout is not importable here — the
 * recorder must stay store-layout-agnostic).
 */
const EXTRACTORS: Readonly<Record<string, (s: SatelliteState) => number | null>> = {
  'eps-bus-v': (s) => s.battery.busVoltageV,
  'eps-soc': (s) => s.battery.stateOfChargePct,
  'eps-batt-t': (s) => s.battery.cells[0]?.temperatureC ?? null,
  'gnc-rate-x': (s) => s.attitude.ratesDegS[0],
  'gnc-rw2-current': (s) => s.reactionWheels.find((w) => w.id === 2)?.currentDrawAmps ?? null,
  'ttc-rx': (s) => s.rf.rxSignalDbm,
  'ttc-snr': (s) => s.rf.snrDb,
  'flt-alt': (s) => s.altitudeKm,
  'flt-kp': (s) => s.spaceWeather.kpIndex,
};

// ── pure core ────────────────────────────────────────────────────────────────

export type TrendRings = Readonly<Record<string, StripSample[]>>;

const emptyRings = (): Record<string, StripSample[]> => {
  const rings: Record<string, StripSample[]> = {};
  for (const id of TREND_CHANNEL_IDS) rings[id] = [];
  return rings;
};

/**
 * Pure: fold one 1 Hz history frame into the rings. Every recorded channel
 * with a finite extractable value appends `{tMs: state.timestamp, value}` to
 * a COPY of its ring (oldest evicted past TREND_RING_CAP); channels with a
 * null/NaN value keep their previous ring array untouched. Returns a new
 * rings map; the input is never mutated.
 */
export function ingest(rings: TrendRings, state: SatelliteState): TrendRings {
  const tMs = state.timestamp;
  const next: Record<string, StripSample[]> = {};
  for (const id of TREND_CHANNEL_IDS) {
    const prev = rings[id] ?? [];
    const extract = EXTRACTORS[id];
    const value = extract ? extract(state) : null;
    if (value === null || !Number.isFinite(value)) {
      next[id] = prev as StripSample[];
      continue;
    }
    const ring = [...prev, { tMs, value }];
    next[id] = ring.length > TREND_RING_CAP ? ring.slice(ring.length - TREND_RING_CAP) : ring;
  }
  return next;
}

export interface TrendStats {
  min: number;
  max: number;
  avg: number;
  /** Samples in window (0 for an empty ring/window → min/max/avg are 0). */
  n: number;
}

/**
 * Pure: min/max/avg over the trailing `windowS` seconds, anchored at the
 * NEWEST sample (same inclusive-right / exclusive-left edge semantics as
 * stripMath.selectWindowSamples so stats and the sweep agree).
 */
export function stats(samples: readonly StripSample[], windowS: number): TrendStats {
  if (samples.length === 0) return { min: 0, max: 0, avg: 0, n: 0 };
  const rightEdge = samples[samples.length - 1].tMs;
  const start = windowS > 0 ? rightEdge - windowS * 1000 : -Infinity;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let n = 0;
  for (const s of samples) {
    if (s.tMs > start && s.tMs <= rightEdge) {
      if (s.value < min) min = s.value;
      if (s.value > max) max = s.value;
      sum += s.value;
      n += 1;
    }
  }
  if (n === 0) return { min: 0, max: 0, avg: 0, n: 0 };
  return { min, max, avg: sum / n, n };
}

// ── recorder singleton (store-fed) ──────────────────────────────────────────

/** Minimal structural view of TwinSnapshot the recorder consumes (type-only
 *  compatibility — twinStore's real snapshot satisfies this; no import). */
export interface TrendFeedSnapshot {
  history: readonly { state: SatelliteState }[];
  isLive: boolean;
}

export type TrendFeedSubscribe = (listener: (snap: TrendFeedSnapshot) => void) => () => void;

type TrendListener = () => void;

/**
 * Owns the rings + its OWN listener set. `ingestSnapshot` is the feed entry
 * point (store listener in production, direct call in tests): dedupes on the
 * newest frame timestamp so 10 Hz notifications append at exactly 1 Hz, and
 * tracks the twin's live/paused mode for the REC indicator.
 */
export class TrendRecorder {
  private rings: Record<string, StripSample[]> = emptyRings();
  private lastFrameTs: number | null = null;
  private recording = false;
  private version = 0;
  private listeners = new Set<TrendListener>();
  private unsubscribeFeed: (() => void) | null = null;

  /** Feed entry: dedupe + append + notify. Safe to call at any rate. */
  ingestSnapshot = (snap: TrendFeedSnapshot): void => {
    let changed = false;
    if (snap.isLive !== this.recording) {
      this.recording = snap.isLive;
      changed = true;
    }
    const h = snap.history;
    if (h.length > 0) {
      const frame = h[h.length - 1];
      const ts = frame.state.timestamp;
      if (ts !== this.lastFrameTs) {
        if (this.lastFrameTs !== null && ts < this.lastFrameTs) {
          // Mission restart: timestamps went backwards → fresh history.
          this.rings = emptyRings();
        }
        this.lastFrameTs = ts;
        this.rings = ingest(this.rings, frame.state);
        changed = true;
      }
    }
    if (changed) {
      this.version += 1;
      for (const l of [...this.listeners]) l();
    }
  };

  /** Wire the twin feed exactly once (lazy-start guard for StrictMode). */
  attach = (subscribe: TrendFeedSubscribe): void => {
    if (this.unsubscribeFeed) return;
    this.unsubscribeFeed = subscribe(this.ingestSnapshot);
  };

  isAttached = (): boolean => this.unsubscribeFeed !== null;

  /** Detach the feed (tests / teardown); rings survive until reset(). */
  detach = (): void => {
    this.unsubscribeFeed?.();
    this.unsubscribeFeed = null;
  };

  /** Copy of the channel's ring (mutation-safe: fresh array AND fresh
   *  sample objects, so a chart consumer poking at a point can never
   *  corrupt the recorded history). */
  getSeries = (channelId: string): StripSample[] =>
    (this.rings[channelId] ?? []).map((s) => ({ tMs: s.tMs, value: s.value }));

  /** Trailing-window stats for one channel. */
  stats = (channelId: string, windowS: number): TrendStats =>
    stats(this.rings[channelId] ?? [], windowS);

  /** True while the twin is live (drives the pulsing REC dot). */
  isRecording = (): boolean => this.recording;

  /** Monotonic change counter (1 Hz in steady state) for useSyncExternalStore. */
  getVersion = (): number => this.version;

  subscribe = (listener: TrendListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Clear all rings + dedupe state (mission restart / manual re-arm). */
  reset = (): void => {
    this.rings = emptyRings();
    this.lastFrameTs = null;
    this.version += 1;
    for (const l of [...this.listeners]) l();
  };
}

let singleton: TrendRecorder | null = null;

/** The recorder instance (created on first call; NOT at import time). */
export function getTrendRecorder(): TrendRecorder {
  if (!singleton) singleton = new TrendRecorder();
  return singleton;
}

/**
 * Lazy arm + attach, called by `useTrendRecorder` (never at module import —
 * jsdom safety). twinStore is pulled in with a DYNAMIC import so pure tests
 * of this module never construct the store. Pass `subscribeToTwin` to inject
 * a fake feed (tests); production omits it.
 */
export function startTrendRecorder(subscribeToTwin?: TrendFeedSubscribe): TrendRecorder {
  const recorder = getTrendRecorder();
  if (recorder.isAttached()) return recorder;
  if (subscribeToTwin) {
    recorder.attach(subscribeToTwin);
    return recorder;
  }
  void import('./twinStore').then(({ twinStore }) => {
    // twinStore's listener receives the full TwinSnapshot, which structurally
    // satisfies TrendFeedSnapshot (history frames carry `state`).
    recorder.attach((listener) => twinStore.subscribe(listener));
    // Seed the REC indicator from the current mode immediately (no frames).
    recorder.ingestSnapshot({ history: [], isLive: twinStore.getSnapshot().isLive });
  });
  return recorder;
}

/** Test/dev escape hatch: drop the singleton (next start re-arms fresh). */
export function disposeTrendRecorder(): void {
  singleton?.detach();
  singleton = null;
}
