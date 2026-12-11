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
 *    `startTrendRecorder()` (called by the hook's EFFECT, not the module and
 *    not render — MINOR-8) wires the feed via a DYNAMIC import so pure-logic
 *    tests never instantiate the store; tests can also drive
 *    `ingestSnapshot()` directly with fake snapshots, or inject a subscribe
 *    override.
 *  - MINOR-4 (A03 audit): the rings are REAL ring buffers — per channel two
 *    pre-allocated Float64Arrays (tMs + value) with a write head and a count.
 *    Append is O(1) and allocation-free; the old copy-on-append fold churned
 *    ~7.8 MB/min of fresh 1800-element object arrays through the GC.
 *    Materialization into `{tMs,value}[]` happens only at the read boundary
 *    (`getSeries`), so chart consumers keep the exact same API.
 *  - MINOR-7 / A08-M3: mission-restart detection canNOT rely on timestamps
 *    rewinding (state.timestamp is wall-clock and never goes back). The live
 *    rule is the history-length-drop heuristic below (twinStore commits a
 *    fresh, SHORTER — usually empty — history array on spacecraft/scenario
 *    restart, while normal 120-cap sliding keeps the length constant). The
 *    timestamp-rewind rule is kept only as a cheap safety net for pinned
 *    deterministic clocks. `noteMissionReset()` is exported for explicit
 *    store-side wiring later.
 */
import type { SatelliteState } from '../types/satellite';
import type { StripSample } from '../types/channels';
import {
  getActiveProfile,
  getChannelCatalog,
  getPanelExtractor,
  getProfileRevision,
  isChannelTelemetered,
} from '../data/channelResolver';

// ── configuration ────────────────────────────────────────────────────────────

/** Recorded channel ids (must exist in CHANNEL_CATALOG; see consolePositions). */
export const TREND_CHANNEL_IDS: readonly string[] = [
  'eps-bus-v',
  'eps-soc',
  'eps-batt-t',
  // NEW-BATTC2: the trend bank records cell #2 beside cell #1 — the faulted cell's
  // runaway is the drill, so it belongs in the recorded set.
  'eps-batt-t2',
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
 * C10 (2026-09-19): maximum number of simultaneously overlaid trend traces
 * (1 primary + up to 3 secondary comparison channels).
 */
export const TREND_TRACE_CAP = 4;

/**
 * C10: pure multi-select toggle for the trend recorder's channel chips.
 *
 * `selected` is an ORDERED list — the LAST element is the primary channel
 * (the one that owns the strip's y-axis and stats readout); earlier elements
 * are secondary overlay traces. Clicking a chip:
 *  - already selected → removes it (primary falls to the last remaining);
 *    the ONLY remaining trace cannot be removed (recorder always shows ≥1),
 *  - not selected → appended as the new primary, unless the trace cap is
 *    already reached, in which case the request is REJECTED (unchanged
 *    selection, `rejected: true` — the UI surfaces a toast).
 *
 * Pure: never mutates the input; returns a fresh array.
 */
export interface ToggleChannelResult {
  /** The (possibly unchanged) ordered selection, primary last. */
  selected: string[];
  /** True when the toggle was rejected because the trace cap was reached. */
  rejected: boolean;
}

export function toggleChannel(
  selected: readonly string[],
  id: string,
  cap: number = TREND_TRACE_CAP,
): ToggleChannelResult {
  if (selected.includes(id)) {
    // The last remaining trace is pinned — the recorder never shows zero.
    if (selected.length === 1) return { selected: [...selected], rejected: false };
    return { selected: selected.filter((c) => c !== id), rejected: false };
  }
  if (selected.length >= Math.max(1, cap)) {
    return { selected: [...selected], rejected: true };
  }
  return { selected: [...selected, id], rejected: false };
}

/**
 * T1 (catalog enumeration): the chip set the trend recorder may offer under
 * the ACTIVE channel catalog (profile or bundled).
 *
 * Rule: `TREND_CHANNEL_IDS ∩ catalog` (in TREND order — the pre-profile
 * default) followed, ONLY under an active profile, by profile-only ids in
 * CATALOG order, and ONLY when telemetered. A dark custom (declared, no
 * extractor) records nothing forever, so offering it in a picker would be a
 * chip that can never draw — excluded by design. The profile-only append is
 * gated on `profileActive` because the BUNDLED catalog carries 18 further
 * telemetered channels (35 ids, 32 telemetered) that were never trend
 * chips: appending under no-profile would grow the default picker from 10
 * to 32 chips, breaking the byte-for-byte default. With no profile the
 * bundled catalog is a superset of TREND_CHANNEL_IDS, so the derived set IS
 * TREND_CHANNEL_IDS (see the D30 pins).
 *
 * Ring lifecycle (ring-union): chips and rings are the same derived set.
 * `TrendRecorder` keeps a ring for every id in this derivation under the
 * active catalog — TREND_CHANNEL_IDS always, plus telemetered profile-only
 * ids while a profile is active — created lazily on profile revision and
 * NEVER destroyed on a later swap (a recording in flight survives a profile
 * change; see `TrendRecorder.unionRingsForCatalog`).
 */
export function deriveTrendChannelIds(
  catalog: readonly { readonly id: string }[],
  isTelemetered: (id: string) => boolean,
  profileActive: boolean,
): string[] {
  const catalogIds = new Set(catalog.map((def) => def.id));
  const survivors = TREND_CHANNEL_IDS.filter((id) => catalogIds.has(id));
  if (!profileActive) return survivors;
  const trendIds = new Set<string>(TREND_CHANNEL_IDS);
  const profileOnly = catalog
    .map((def) => def.id)
    .filter((id) => !trendIds.has(id) && isTelemetered(id));
  return [...survivors, ...profileOnly];
}

/**
 * T1: the selection the panel actually renders under the derived chip set.
 *
 * Ids absent from the derived set (their channel does not exist on the
 * active spacecraft) are pruned. If the PRIMARY (last element) was pruned,
 * the primary falls back to the FIRST derived id — promoted to last (the
 * primary position) if it somehow survives as a secondary — so a profile
 * swap can never strand the panel on the NO HISTORY face for a channel
 * this spacecraft does not have. An empty derived set yields an empty
 * selection (the panel's existing empty state). Pure: never mutates.
 */
export function effectiveTrendSelection(
  selected: readonly string[],
  derived: readonly string[],
): string[] {
  const derivedSet = new Set(derived);
  const survivors = selected.filter((id) => derivedSet.has(id));
  const primary = selected[selected.length - 1];
  if (primary !== undefined && derivedSet.has(primary)) return survivors;
  const fallback = derived[0];
  if (fallback === undefined) return survivors;
  if (survivors.includes(fallback)) {
    return [...survivors.filter((id) => id !== fallback), fallback];
  }
  return [...survivors, fallback];
}

/**
 * channel id → value extraction. This used to be a documented REPLICA of
 * ConsoleLayout's CHANNEL_EXTRACTORS subset (the recorder could not import
 * from a component file). The catalog — definition AND extraction — now
 * lives in data/channelCatalog.ts, resolved through data/channelResolver.ts.
 *
 * MCC F5 (2026-12-02): the recorder samples through `getPanelExtractor` — the
 * SAME seam the strips use (imported recording → active profile → bundled
 * catalog) — instead of reading `CHANNEL_EXTRACTORS` directly. Reading the
 * catalog straight meant a loaded recording rendered on every strip while the
 * trend windows kept folding SIMULATOR values for the same channel id: two
 * surfaces, one id, different data. Resolution MUST go through the resolver
 * so the recorder can never drift from the panels again (the whole reason the
 * resolver module exists — see its header).
 */
const extractFor = getPanelExtractor;

// ── pure core: ring buffer ───────────────────────────────────────────────────

/**
 * Fixed-capacity append-only ring for ONE trend channel (MINOR-4).
 *
 * Storage is two pre-allocated Float64Arrays (timestamps + values) so a 1 Hz
 * append never allocates; `head` is the next write slot and `count` the
 * number of retained samples (0..cap). Once full, `push` overwrites the
 * oldest slot — the classic eviction the previous slice-based fold did by
 * copying. Logical order 0..count-1 is oldest→newest; `indexAt` maps a
 * logical slot to its physical one.
 */
export class TrendRing {
  readonly cap: number;
  /** Timestamps (epoch ms) per physical slot. */
  readonly tArr: Float64Array;
  /** Engineering values per physical slot. */
  readonly vArr: Float64Array;
  /** Next write slot (0..cap-1). */
  head = 0;
  /** Retained sample count (0..cap). */
  count = 0;
  /**
   * Total samples ever ACCEPTED by this ring — monotonic, never decremented by
   * eviction (and never reset by `clear()`).
   *
   * W59 (2026-10-10): `count` saturates at `cap` and then stops moving while the
   * ring keeps taking data, so it cannot answer "did this ring receive a write?".
   * That question is exactly what `ingestSnapshot`'s publish gate asks, and
   * `count` gave it the wrong answer from the moment the ring filled: the gate
   * compared `count` before vs after, saw the same value on every subsequent
   * healthy frame, and stopped publishing — the chart, the REC counter and every
   * `useTrendRecorder` subscriber froze permanently at the 30-minute mark with no
   * error anywhere. `writes` moves on every accepted sample, so the gate sees
   * the write it is actually asking about. See the gate's note at ingestSnapshot.
   */
  writes = 0;

  constructor(cap: number = TREND_RING_CAP) {
    this.cap = cap;
    this.tArr = new Float64Array(cap);
    this.vArr = new Float64Array(cap);
  }

  /** Physical index of logical slot `i` (0 = oldest retained sample). */
  indexAt = (i: number): number => (this.head - this.count + i + this.cap) % this.cap;

  /** O(1) append; silently evicts the oldest sample once the ring is full. */
  push = (tMs: number, value: number): void => {
    this.tArr[this.head] = tMs;
    this.vArr[this.head] = value;
    this.head = (this.head + 1) % this.cap;
    if (this.count < this.cap) this.count += 1;
    this.writes += 1;
  };

  /** Logical sample at index `i` (0 = oldest), fresh object. */
  at = (i: number): StripSample => {
    const idx = this.indexAt(i);
    return { tMs: this.tArr[idx], value: this.vArr[idx] };
  };

  /** Chronological materialized copy — mutation-safe for chart consumers. */
  toArray = (): StripSample[] => {
    const out: StripSample[] = new Array(this.count);
    for (let i = 0; i < this.count; i++) out[i] = this.at(i);
    return out;
  };

  /** Drop all samples (rings themselves are kept for reuse — zero churn). */
  clear = (): void => {
    this.head = 0;
    this.count = 0;
  };
}

/** Per-channel ring set, keyed by recorded channel id. */
export type TrendRings = Readonly<Record<string, TrendRing>>;

/** Fresh empty ring set (one ring per recorded channel). */
export function createTrendRings(): TrendRings {
  const rings: Record<string, TrendRing> = {};
  for (const id of TREND_CHANNEL_IDS) rings[id] = new TrendRing();
  return rings;
}

/**
 * Ring-union on profile revision: ensure a ring exists for every id in
 * `channelIds` and return the (possibly widened) ring set. Pure over the
 * passed map: existing rings keep identity AND data — the function only
 * APPENDS a fresh empty ring for a missing id, never replaces or deletes
 * one — so a recording in flight survives a profile swap untouched.
 *
 * Bound: the widened set grows by at most |channelIds| — under an active
 * profile that is ≤ the profile's declared channel count. Each ring is two
 * pre-allocated Float64Arrays (1800 × 8 B × 2 ≈ 29 KB), so even a profile
 * declaring a few hundred telemetered channels costs a few MB, and rings
 * are created only for ids already offered as chips (the derived set), so
 * dark customs never allocate.
 */
export function unionTrendRings(
  rings: TrendRings,
  channelIds: readonly string[],
): Record<string, TrendRing> {
  const mutable = rings as Record<string, TrendRing>;
  for (const id of channelIds) {
    if (!mutable[id]) mutable[id] = new TrendRing();
  }
  return mutable;
}

/**
 * Fold one 1 Hz history frame into the rings: every recorded channel with a
 * finite extractable value pushes `{tMs: state.timestamp, value}` in O(1);
 * channels with a null/NaN value are left untouched. Eviction past
 * TREND_RING_CAP is automatic (ring overwrite).
 *
 * Purity contract (MINOR-4, documented deliberately): `state` is treated as
 * an IMMUTABLE snapshot and never mutated — the fold is a pure function of
 * (rings, state). The rings themselves are append-only mutable buffers and
 * are folded into IN PLACE; the same map is returned (identity-stable). The
 * old contract ("returns a fresh map of fresh arrays") existed only to dodge
 * mutation and is exactly what caused the 7.8 MB/min GC churn; the live
 * recorder and its tests now rely on append semantics instead.
 *
 * Ring-union: the fold walks `Object.keys(rings)`, NOT the static
 * TREND_CHANNEL_IDS — under an active profile the recorder's ring set also
 * carries rings for telemetered profile-only ids (see `TrendRecorder`'s
 * revision-gated union), and a ring with no extractor resolves to null and
 * is skipped untouched, so the bundled default folds exactly the static
 * ten. The pure-core callers (`createTrendRings` + `ingest`) therefore
 * keep byte-identical default behaviour.
 *
 * W59 (state audit): the RETURN VALUE is UNCHANGED — still the same map, for
 * every existing caller. Whether anything was appended is instead read from
 * the per-ring WRITE counts (`TrendRing.writes`) by the recorder's publish
 * gate: a frame whose channels are ALL null/non-finite lands zero samples and
 * must not bump the change counter (see ingestSnapshot).
 */
export function ingest(rings: TrendRings, state: SatelliteState): TrendRings {
  const tMs = state.timestamp;
  for (const id of Object.keys(rings)) {
    const ring = rings[id];
    if (!ring) continue;
    const extract = extractFor(id);
    const value = extract ? extract(state) : null;
    if (value === null || !Number.isFinite(value)) continue;
    ring.push(tMs, value);
  }
  return rings;
}

/**
 * Total samples ever ACCEPTED across every recorded ring — the monotonic write
 * total, O(channels) and allocation-free.
 *
 * W59 (state audit): exists so `ingestSnapshot`'s publish gate can ask "did
 * this frame actually append anything?" WITHOUT changing `ingest`'s return
 * type. `ingest` returns the ring MAP for every existing caller, so the append
 * is observable there by construction, which is exactly why the gate can trust
 * it.
 *
 * W59 (2026-10-10): this sums `ring.writes`, NOT `ring.count`. The gate's
 * question is about WRITES, and `count` saturates at the ring's capacity — so a
 * count-based total is identical before and after every frame once the rings
 * fill, and the gate answered "nothing arrived" for data that was arriving. See
 * the `writes` field for the full failure mode.
 */
function totalWrites(rings: TrendRings): number {
  let total = 0;
  for (const id of Object.keys(rings)) {
    const ring = rings[id];
    if (ring) total += ring.writes;
  }
  return total;
}

export interface TrendStats {
  min: number;
  max: number;
  avg: number;
  /** Samples in window (0 for an empty ring/window → min/max/avg are 0). */
  n: number;
}

/**
 * Pure: min/max/avg over the trailing `windowS` seconds of a materialized
 * sample array, anchored at the NEWEST sample (same inclusive-right /
 * exclusive-left edge semantics as stripMath.selectWindowSamples so stats
 * and the sweep agree).
 *
 * NIT-9: `windowS <= 0` is clamped to the samples' FULL span — every
 * retained sample counts (equivalent to "the whole ring"), not an empty or
 * negative window.
 */
export function stats(samples: readonly StripSample[], windowS: number): TrendStats {
  if (samples.length === 0) return { min: 0, max: 0, avg: 0, n: 0 };
  const rightEdge = samples[samples.length - 1].tMs;
  const start = windowS > 0 ? rightEdge - windowS * 1000 : samples[0].tMs - 1;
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
 * D-29: subscriptions are wrapped in unique token objects instead of being
 * stored raw in a Set (the missionClock.ts pattern). Two components that
 * subscribe the SAME function identity (a module-level callback) used to
 * collapse into one Set entry, so the first unsubscribe silently killed the
 * other subscriber's live feed. Each subscribe() owns its own token → every
 * unsubscription is independent and idempotent.
 */
interface TrendSubscription {
  readonly fn: TrendListener;
}

/**
 * Owns the rings + its OWN listener set. `ingestSnapshot` is the feed entry
 * point (store listener in production, direct call in tests): dedupes on the
 * newest frame timestamp so 10 Hz notifications append at exactly 1 Hz, and
 * tracks the twin's live/paused mode for the REC indicator.
 */
export class TrendRecorder {
  private rings: TrendRings = createTrendRings();
  /**
   * Last profile revision this recorder has unioned rings for (`null` =
   * never synced). The union runs lazily at the top of `ingestSnapshot` —
   * the ONE feed entry point — rather than inside a change listener, so a
   * profile activated while the feed is detached still grows its rings on
   * the next frame, and the constructor never reads the resolver singleton
   * (module purity holds: nothing touches twinStore at import, and the
   * revision counter is a plain number read).
   */
  private lastUnionRevision: number | null = null;
  private lastFrameTs: number | null = null;
  /** Last-seen history array reference (MINOR-7 new-run detection). */
  private lastHistory: readonly { state: SatelliteState }[] | null = null;
  private recording = false;
  private version = 0;
  private listeners = new Set<TrendSubscription>();
  private unsubscribeFeed: (() => void) | null = null;

  /**
   * K1-11: cancellation token for the ONE arm that cannot be torn down
   * synchronously — `startTrendRecorder()`'s dynamic `import('./twinStore')`.
   * `beginAsyncArm()` claims it, `detach()` invalidates it, and the import
   * continuation runs only while its claim is still current. A consumer that
   * unmounts mid-import therefore cancels BOTH the attach and the seed
   * snapshot: recording cannot silently resume for a closed window.
   */
  private asyncArmToken = 0;

  /** Feed entry: dedupe + append + notify. Safe to call at any rate. */
  ingestSnapshot = (snap: TrendFeedSnapshot): void => {
    this.unionRingsForCatalog();
    let changed = false;
    if (snap.isLive !== this.recording) {
      this.recording = snap.isLive;
      changed = true;
    }
    const h = snap.history;
    const prevH = this.lastHistory;
    this.lastHistory = h;
    // MINOR-7 / A08-M3: new-run heuristic. state.timestamp is wall-clock and
    // never rewinds, so the RELIABLE restart signal is the store replacing
    // the history array with a SHORTER one (twinStore commits `history: []`
    // on spacecraft/scenario restart; normal 1 Hz sliding at the 120-cap
    // keeps the length constant, so this cannot false-positive on slides).
    if (prevH !== null && h !== prevH && h.length < prevH.length) {
      if (this.clearRings()) changed = true;
    }
    if (h.length > 0) {
      const frame = h[h.length - 1];
      const ts = frame.state.timestamp;
      if (ts !== this.lastFrameTs) {
        if (this.lastFrameTs !== null && ts < this.lastFrameTs) {
          // Safety net for pinned/deterministic clocks: timestamps went
          // backwards → fresh history (wall-clock runs use the rule above).
          this.clearRings();
        }
        this.lastFrameTs = ts;
        // W59 (state audit): `ingest` deliberately SKIPS any channel whose
        // extracted value is null or non-finite (the guard that keeps NaN out
        // of the rings), so a frame can legitimately land ZERO samples — every
        // sensor group still unpopulated at boot, or mid solver-reset. The
        // unconditional `changed = true` published anyway, so the counter
        // ticked and every trend subscriber re-rendered (re-materialising the
        // series for the chart) to draw a frame with no new data in it.
        // Publishing only when a sample actually landed keeps the documented
        // "1 Hz in steady state, and only when there is something new" contract
        // honest. `lastFrameTs` is still advanced either way: the dedupe anchor
        // is about the FRAME, not the sample.
        //
        // Writes, NOT retained counts: `TrendRing.count` pins at TREND_RING_CAP
        // and then stops moving while the ring keeps accepting data, so a
        // count-based comparison reads "nothing arrived" for every frame after
        // the 30-minute mark and the recorder goes permanently silent. See the
        // `writes` field.
        const before = totalWrites(this.rings);
        ingest(this.rings, frame.state);
        if (totalWrites(this.rings) !== before) changed = true;
      }
    }
    if (changed) {
      this.version += 1;
      for (const sub of [...this.listeners]) {
        try {
          sub.fn();
        } catch (err) {
          console.error('[trendRecorder] subscriber failed', err);
        }
      }
    }
  };

  /**
   * Ring-union on profile revision — the ring half of T1's chip derivation.
   *
   * Chips are derived in the panel (`deriveTrendChannelIds` over the active
   * catalog: TREND survivors in TREND order, then telemetered profile-only
   * ids appended ONLY under an active profile). Rings must cover that same
   * derived set or an appended id's chip would sit on NO HISTORY forever —
   * which is exactly the state T1 shipped and named as its follow-up. This
   * method runs the SAME derivation against the resolver singleton and
   * appends a fresh ring for any derived id that lacks one.
   *
   * Append-only, by contract:
   *  - existing rings keep identity and data — a profile swap mid-record
   *    never drops or clears a ring (recordings in flight survive);
   *  - under NO profile the derivation returns the TREND survivors, every
   *    one of which already has a ring from `createTrendRings`, so the
   *    union is a no-op and bundled-default behaviour is byte-identical;
   *  - gated on the resolver's profile revision so the steady-state 10 Hz
   *    feed pays one integer compare per notification, and the derivation
   *    itself runs only when a profile actually changed.
   *
   * Import-cycle note: this reaches the cache key `ingest`/`getPanelExtractor`
   * already walks (`getProfileRevision` is a counter read on the same
   * singleton the fold samples through) — no new edge into twinStore, and
   * the lazy-sync shape keeps the recorder usable detached or not attached.
   */
  private unionRingsForCatalog = (): void => {
    const revision = getProfileRevision();
    if (revision === this.lastUnionRevision) return;
    this.lastUnionRevision = revision;
    const derived = deriveTrendChannelIds(
      getChannelCatalog(),
      isChannelTelemetered,
      getActiveProfile() !== null,
    );
    unionTrendRings(this.rings, derived);
  };

  /** Clear every ring (+ re-arm the dedupe anchor). True if data was lost. */
  private clearRings = (): boolean => {
    let had = false;
    for (const id of Object.keys(this.rings)) {
      const ring = this.rings[id];
      if (ring && ring.count > 0) {
        ring.clear();
        had = true;
      }
    }
    if (had) this.lastFrameTs = null;
    return had;
  };

  /** Wire the twin feed exactly once (lazy-start guard for StrictMode). */
  attach = (subscribe: TrendFeedSubscribe): void => {
    if (this.unsubscribeFeed) return;
    this.unsubscribeFeed = subscribe(this.ingestSnapshot);
  };

  isAttached = (): boolean => this.unsubscribeFeed !== null;

  /**
   * Detach the feed (tests / teardown); rings survive until reset().
   *
   * K1-11: this is ALSO the cancellation point for an arm whose dynamic
   * import is still in flight. The hook's cleanup calls `detach()`, NOT
   * `disposeTrendRecorder()`, so the token bump lives here — and
   * `disposeTrendRecorder()` inherits it, because it calls `singleton?.detach()`.
   */
  detach = (): void => {
    this.asyncArmToken += 1;
    this.unsubscribeFeed?.();
    this.unsubscribeFeed = null;
  };

  /**
   * K1-11: claim the newest async arm and return its cancellation token.
   * Claimed once per lazy arm, so the newest mount always wins over an
   * earlier arm that is still in flight (StrictMode remount, double start).
   */
  beginAsyncArm = (): number => (this.asyncArmToken += 1);

  /** K1-11: true while `token` is still the newest claim (nothing detached). */
  isAsyncArmCurrent = (token: number): boolean => this.asyncArmToken === token;

  /**
   * Materialized chronological copy of the channel's ring (mutation-safe:
   * fresh array AND fresh sample objects, so a chart consumer poking at a
   * point can never corrupt the recorded history). O(n) by design — the
   * sweep needs a plain array; internal storage stays a ring.
   */
  getSeries = (channelId: string): StripSample[] =>
    this.rings[channelId]?.toArray() ?? [];

  /**
   * Trailing-window stats computed DIRECTLY over the ring (MINOR-4: no
   * materialized copy). Walks newest→oldest and stops at the first sample
   * outside the window — the ring is chronological.
   *
   * NIT-9: `windowS <= 0` clamps to the ring's full retained span (every
   * sample counts).
   */
  stats = (channelId: string, windowS: number): TrendStats => {
    const ring = this.rings[channelId];
    if (!ring || ring.count === 0) return { min: 0, max: 0, avg: 0, n: 0 };
    const rightEdge = ring.tArr[ring.indexAt(ring.count - 1)];
    const start = windowS > 0 ? rightEdge - windowS * 1000 : Number.NEGATIVE_INFINITY;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let n = 0;
    for (let i = ring.count - 1; i >= 0; i--) {
      const idx = ring.indexAt(i);
      const t = ring.tArr[idx];
      if (t <= start) break; // older samples are all outside the window too
      const v = ring.vArr[idx];
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      n += 1;
    }
    if (n === 0) return { min: 0, max: 0, avg: 0, n: 0 };
    return { min, max, avg: sum / n, n };
  };

  /** True while the twin is live (drives the pulsing REC dot). */
  isRecording = (): boolean => this.recording;

  /** Monotonic change counter (1 Hz in steady state) for useSyncExternalStore. */
  getVersion = (): number => this.version;

  /**
   * D-29: every call owns a fresh token, so the same listener function may be
   * subscribed by several components and each returned unsubscribe removes
   * exactly its own entry (idempotent). The `() => void` handle shape is
   * unchanged for `useSyncExternalStore`.
   */
  subscribe = (listener: TrendListener): (() => void) => {
    const sub: TrendSubscription = { fn: listener };
    this.listeners.add(sub);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.listeners.delete(sub);
    };
  };

  /** Clear all rings + dedupe/run-detect state (mission restart / manual re-arm). */
  reset = (): void => {
    for (const id of Object.keys(this.rings)) this.rings[id]?.clear();
    this.lastFrameTs = null;
    this.lastHistory = null;
    this.version += 1;
    for (const sub of [...this.listeners]) {
      try {
        sub.fn();
      } catch (err) {
        console.error('[trendRecorder] subscriber failed', err);
      }
    }
  };
}

/**
 * Type-only view of the dynamic `import('./twinStore')` result. Using
 * `typeof import(...)` keeps the import DYNAMIC — nothing touches twinStore
 * at module-evaluation time (header contract), and no cast is needed.
 */
type TwinFeedModule = typeof import('./twinStore');

/**
 * K1-11: the lazily imported twin-store module, imported ONCE and shared by
 * every arm. Two arms claimed in the same tick (StrictMode remount, double
 * `startTrendRecorder()`) then chain their continuations on the SAME promise
 * instead of two independently loading ones, so both callbacks run at the
 * same microtask depth and the arm holding the newest claim is the one that
 * lands. Cleared on rejection so a failed chunk load cannot poison later
 * mounts, and never at import time.
 */
let twinFeedModule: Promise<TwinFeedModule> | null = null;

let singleton: TrendRecorder | null = null;

/** The recorder instance (created on first call; NOT at import time). */
export function getTrendRecorder(): TrendRecorder {
  if (!singleton) singleton = new TrendRecorder();
  return singleton;
}

/**
 * A08-M3 wiring point: explicit mission-reset signal for the store (spacecraft
 * / scenario restart). Safe to call at any time, including before the
 * recorder exists (a never-created recorder has no data to lose). Today the
 * length-drop heuristic inside `ingestSnapshot` already catches twinStore
 * restarts; this exists so the store can be wired directly without relying
 * on snapshot shape details.
 */
export function noteMissionReset(): void {
  singleton?.reset();
}

/**
 * Lazy arm + attach, called by `useTrendRecorder`'s effect (never at module
 * import — jsdom safety; never during render — MINOR-8). twinStore is pulled
 * in with a DYNAMIC import so pure tests of this module never construct the
 * store. Pass `subscribeToTwin` to inject a fake feed (tests); production
 * omits it.
 *
 * K1-11: that import cannot be awaited away, so every arm claims a token
 * that `detach()` invalidates (see `TrendRecorder.beginAsyncArm`). A detach
 * landing mid-import turns the whole continuation — attach AND the seed
 * snapshot — into a no-op, and the next mount re-arms normally.
 */
export function startTrendRecorder(subscribeToTwin?: TrendFeedSubscribe): TrendRecorder {
  const recorder = getTrendRecorder();
  if (recorder.isAttached()) return recorder;
  if (subscribeToTwin) {
    // K1-11: an injected feed attaches synchronously, so it owns the newest
    // claim — a lazy arm still in flight from an earlier call must not
    // attach (or seed) over it when it lands.
    recorder.beginAsyncArm();
    recorder.attach(subscribeToTwin);
    return recorder;
  }
  // K1-11: the consumer may detach (unmount) while this import is in
  // flight. Claim this arm's token first; `detach()` invalidates it, so the
  // late continuation below is a no-op for BOTH the attach and the seed.
  const armToken = recorder.beginAsyncArm();
  const feedModule = (twinFeedModule ??= import('./twinStore'));
  void feedModule
    .then(({ twinStore }) => {
      if (!recorder.isAsyncArmCurrent(armToken)) return;
      // twinStore's listener receives the full TwinSnapshot, which structurally
      // satisfies TrendFeedSnapshot (history frames carry `state`).
      recorder.attach((listener) => twinStore.subscribe(listener));
      // Seed the REC indicator from the current mode immediately (no frames).
      recorder.ingestSnapshot({ history: [], isLive: twinStore.getSnapshot().isLive });
    })
    .catch((err: unknown) => {
      // A rejected chunk load must not stay cached (it would silently doom
      // every later arm) and must not surface as an unhandled rejection.
      if (twinFeedModule === feedModule) twinFeedModule = null;
      console.warn('[trendRecorder] twin feed unavailable; trends stay empty.', err);
    });
  return recorder;
}

/** Test/dev escape hatch: drop the singleton (next start re-arms fresh). */
export function disposeTrendRecorder(): void {
  singleton?.detach();
  singleton = null;
}
