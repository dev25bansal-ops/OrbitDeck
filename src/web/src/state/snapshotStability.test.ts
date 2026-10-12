/**
 * W59 (state-folder audit): SELECTOR / SNAPSHOT STABILITY across every store in
 * src/state/ that feeds a `useSyncExternalStore` call site.
 *
 * Why this file exists as its own suite. React's useSyncExternalStore compares
 * two getSnapshot results with `Object.is` and re-renders whenever they differ,
 * in a loop that re-invokes getSnapshot after every commit. A getSnapshot (or a
 * zustand selector) that BUILDS its return value instead of returning a stored
 * reference therefore fails that comparison forever and React throws
 * "The result of getSnapshot should be cached to avoid an infinite loop".
 *
 * The load-bearing property is that TWO CALLS WITH NO MUTATION IN BETWEEN RETURN
 * THE SAME REFERENCE. A test that merely renders a component cannot catch it —
 * React's loop is driven by the comparison itself, and a render-only assertion
 * passes happily while the store is the thing that is wrong. So every case here
 * calls the snapshot accessor directly and asserts `Object.is`.
 *
 * The three real call sites (read-only inspection, NOT edited by this audit):
 *   - src/hooks/useMissionClock.ts   → missionClock.getSnapshot
 *   - src/hooks/usePollSequencer.ts  → pollSequencer.getSnapshot
 *   - src/hooks/useTrendRecorder.ts  → recorder.getVersion  (a PRIMITIVE)
 *   - src/components/mcc/WindowManagerShell.tsx → windowManager.getSnapshot
 * and the zustand selector call sites:
 *   - ConsoleLayout / SpaceWeatherHUDModal → the telemetryStore selectors
 *   - ModalChrome / ModalLayer             → the modalStore selectors
 *
 * `windowManager` is the largest store in the folder and is read by a
 * `useSyncExternalStore` in the console shell, yet the 1805-line store suite
 * pinned NO identity contract for it — every other store here had one. That gap
 * is closed below.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SatelliteState } from '../types/satellite';
import { missionClock } from './missionClock';
import { pollSequencer, type PollConsole } from './pollSequencer';
import { TrendRecorder, TREND_CHANNEL_IDS, TREND_RING_CAP } from './trendRecorder';
import { CHANNEL_EXTRACTORS } from '../data/channelCatalog';
import { twinStore } from './twinStore';
import { windowManager } from './windowManager';
import { useModalStore } from './modalStore';

const E = 1_700_000_000_000; // fixed epoch; no wall-clock reads in this suite

/**
 * A real SatelliteState with only `timestamp` moved. Deriving it from the live
 * twin (rather than hand-rolling an object literal) is deliberate: the
 * channel extractors read NESTED fields (`s.battery.busVoltageV`), so a
 * partial fixture throws before the assertion under test is ever reached.
 */
function frame(ts: number): { state: SatelliteState } {
  return { state: { ...twinStore.getSnapshot().state, timestamp: ts } };
}

const ROSTER: PollConsole[] = [
  { id: 'flight', callsign: 'FLIGHT', role: 'Flight Director' },
  { id: 'gnc', callsign: 'GNC', role: 'Guidance & Control' },
];

/**
 * The assertion this whole file exists to make, in one place so no case can
 * quietly weaken it to a `toEqual` (which would compare VALUES and pass for a
 * freshly built object — the exact bug being hunted).
 */
function expectStableIdentity<T>(getSnapshot: () => T, label: string): T {
  const first = getSnapshot();
  const second = getSnapshot();
  expect(
    Object.is(first, second),
    `${label}: getSnapshot() rebuilt its return value with no mutation in between — ` +
      'useSyncExternalStore would re-render forever ("The result of getSnapshot should be cached")',
  ).toBe(true);
  return first;
}

describe('W59 snapshot stability: missionClock (useMissionClock.ts)', () => {
  afterEach(() => {
    missionClock.reset();
  });

  it('getSnapshot is identity-stable while IDLE (no driver publish in between)', () => {
    expectStableIdentity(missionClock.getSnapshot, 'missionClock idle');
  });

  it('getSnapshot is identity-stable across a burst of reads while COUNTING', () => {
    missionClock.startMission(E);
    missionClock.startCountdown(600, Date.now() + 600_000);
    // A liftoff far in the FUTURE so the countdown is genuinely still running:
    // `E` is a fixed epoch in the past, and a countdown whose deadline has
    // already passed rolls straight over to ASCENT inside commitState.
    const snap = expectStableIdentity(missionClock.getSnapshot, 'missionClock countdown');
    expect(snap.phase).toBe('COUNTDOWN');
    expect(snap.tMinusSeconds).not.toBeNull();
  });

  it('getSnapshot is identity-stable while HELD (a genuinely frozen clock)', () => {
    missionClock.startMission(Date.now());
    missionClock.startCountdown(600, Date.now() + 600_000);
    missionClock.hold();
    const held = expectStableIdentity(missionClock.getSnapshot, 'missionClock held');
    expect(held.phase).toBe('HELD');
    expect(held.tMinusSeconds).not.toBeNull();
  });

  it('a real transition swaps the identity exactly once and then holds it', () => {
    missionClock.startMission(E);
    const a = missionClock.getSnapshot();
    missionClock.setPhase('ASCENT');
    const b = missionClock.getSnapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expectStableIdentity(missionClock.getSnapshot, 'missionClock after transition');
  });

  it('a no-op action does not churn the snapshot identity', () => {
    missionClock.startMission(Date.now());
    const before = expectStableIdentity(missionClock.getSnapshot, 'missionClock cold');
    missionClock.resume(); // not HELD → documented no-op
    expect(missionClock.getSnapshot()).toBe(before);
    missionClock.hold();
    missionClock.hold(); // already HELD → idempotent
    const held = missionClock.getSnapshot();
    expect(held.phase).toBe('HELD');
    missionClock.setPhase('NOMINAL_OPS'); // parked as pendingPhase — a real transition
    const parked = missionClock.getSnapshot();
    expect(parked).not.toBe(held);
    expect(parked.pendingPhase).toBe('NOMINAL_OPS');
    // Already parked → documented no-op, identity must NOT move.
    missionClock.setPhase('NOMINAL_OPS');
    expect(missionClock.getSnapshot()).toBe(parked);
  });
});

describe('W59 snapshot stability: pollSequencer (usePollSequencer.ts)', () => {
  afterEach(() => {
    pollSequencer.resetPoll();
  });

  it('getSnapshot is identity-stable while IDLE', () => {
    expectStableIdentity(pollSequencer.getSnapshot, 'pollSequencer idle');
  });

  it('getSnapshot is identity-stable mid-round with the cursor parked', () => {
    pollSequencer.startPoll(ROSTER, 'LIFTOFF', E);
    expectStableIdentity(pollSequencer.getSnapshot, 'pollSequencer polling');
  });

  it('a no-op action does not churn the snapshot identity', () => {
    const before = expectStableIdentity(pollSequencer.getSnapshot, 'pollSequencer cold');
    pollSequencer.abortPoll(); // IDLE → no-op
    pollSequencer.respond('flight', 'GO'); // no round → no-op
    pollSequencer.autoRespondNext(E + 9_999); // nothing due yet → no-op
    expect(pollSequencer.getSnapshot()).toBe(before);
  });

  it('a real transition swaps identity once, then holds it', () => {
    pollSequencer.startPoll(ROSTER, 'LIFTOFF', E);
    const a = pollSequencer.getSnapshot();
    pollSequencer.respond('flight', 'GO');
    const b = pollSequencer.getSnapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expectStableIdentity(pollSequencer.getSnapshot, 'pollSequencer after answer');
  });
});

describe('W59 snapshot stability: trendRecorder (useTrendRecorder.ts)', () => {
  let rec: TrendRecorder;

  beforeEach(() => {
    rec = new TrendRecorder();
  });

  afterEach(() => {
    rec.detach();
  });

  /**
   * The recorded mechanism (trendRecorder.ts:424) is a monotonic change
   * COUNTER, not a snapshot object, and that is the right choice: a primitive
   * is stable under `Object.is` by construction. This suite pins the part that
   * is actually easy to get wrong — the counter must NOT move when the feed
   * delivers a notification carrying no new frame. twinStore notifies at ~10 Hz
   * while the recorder appends at exactly 1 Hz, so a counter that moved per
   * notification would re-render every trend subscriber 10× per sample.
   */
  it('getVersion is a primitive and therefore identity-stable by construction', () => {
    const v = rec.getVersion();
    expect(typeof v).toBe('number');
    expectStableIdentity(rec.getVersion, 'trendRecorder getVersion');
    expect(rec.getVersion()).toBe(v);
  });

  it('the counter does NOT move for a notification carrying no new frame', () => {
    const f = frame(1000);
    rec.ingestSnapshot({ history: [f], isLive: true });
    const afterFirst = rec.getVersion();
    expect(afterFirst).toBeGreaterThan(0);

    // 10 Hz notification, SAME frame timestamp → deduped, nothing to draw.
    for (let i = 0; i < 9; i += 1) {
      rec.ingestSnapshot({ history: [f], isLive: true });
    }
    expect(rec.getVersion()).toBe(afterFirst);
  });

  it('the counter advances exactly once per NEW 1 Hz frame', () => {
    rec.ingestSnapshot({ history: [frame(1000)], isLive: true });
    const a = rec.getVersion();
    rec.ingestSnapshot({ history: [frame(1000), frame(2000)], isLive: true });
    const b = rec.getVersion();
    expect(b).toBe(a + 1);
    rec.ingestSnapshot({ history: [frame(1000), frame(2000), frame(3000)], isLive: true });
    expect(rec.getVersion()).toBe(b + 1);
  });

  it('getSeries hands out a fresh COPY — mutable by design, never the ring itself', () => {
    rec.ingestSnapshot({ history: [frame(1000)], isLive: true });
    const a = rec.getSeries('eps-bus-v');
    const b = rec.getSeries('eps-bus-v');
    expect(a.length).toBeGreaterThan(0);
    // Fresh arrays here are CORRECT (the chart consumer pokes at points and
    // must never be able to corrupt recorded history) — this pins the
    // deliberate opposite of the getSnapshot contract, so nobody "fixes" it
    // into a shared array later.
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
    const original = a[0]!.value;
    a[0]!.value = 999;
    expect(rec.getSeries('eps-bus-v')[0]!.value).toBe(original);
  });
});

describe('W59 snapshot stability: windowManager (WindowManagerShell.tsx)', () => {
  beforeEach(() => {
    windowManager.setViewport({ w: 1920, h: 1080 });
  });

  afterEach(() => {
    windowManager.reset();
  });

  it('getSnapshot is identity-stable on a cold console', () => {
    expectStableIdentity(windowManager.getSnapshot, 'windowManager cold');
  });

  it('getSnapshot is identity-stable with windows open', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.openWindow({ panel: 'b', title: 'B' });
    expectStableIdentity(windowManager.getSnapshot, 'windowManager populated');
  });

  it('a no-op action does not churn the snapshot identity', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    const before = expectStableIdentity(windowManager.getSnapshot, 'windowManager one window');
    windowManager.closeWindow('no-such-window'); // unknown id → same ref, no notify
    windowManager.focusWindow('w1'); // already frontmost → no-op
    windowManager.moveWindow('no-such-window', 10, 10); // unknown id → no-op
    windowManager.noteFocusedWindow('w1'); // already focused → no-op
    windowManager.setViewport({ w: 1920, h: 1080 }); // same viewport → no-op
    windowManager.switchDesk('MAIN'); // already MAIN → no-op
    expect(windowManager.getSnapshot()).toBe(before);
  });

  it('a real transition swaps identity exactly once, then holds it', () => {
    const a = expectStableIdentity(windowManager.getSnapshot, 'windowManager cold');
    windowManager.openWindow({ panel: 'a', title: 'A' });
    const b = windowManager.getSnapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expectStableIdentity(windowManager.getSnapshot, 'windowManager after open');
  });

  /**
   * The one path where this store's identity is NOT obviously safe:
   * `loadFromStorage` assigns `this.desk` and `this.byDesk` and only then
   * calls apply(). If the loaded layout happened to be reference-identical to
   * the live one, apply() would early-return on `next === this.state` and the
   * stored desk/byDesk would be committed to the FIELDS while the published
   * snapshot kept the old desk — a half-swapped store, which is exactly the
   * stale-reference class this folder just fixed elsewhere. Pinned here so the
   * early-return can never swallow a desk change.
   */
  it('loadFromStorage never leaves the published snapshot out of sync with the live desk', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.saveToStorage('posA');
    windowManager.switchDesk('BACKUP');
    // Snapshot now describes the EMPTY BACKUP desk; load swaps back to MAIN.
    expect(windowManager.getSnapshot().desk).toBe('BACKUP');
    expect(windowManager.loadFromStorage('posA')).toBe(true);
    const snap = windowManager.getSnapshot();
    expect(snap.desk).toBe('MAIN');
    expect(snap.windows).toHaveLength(1);
    // The published byDesk map must MIRROR the live layout for the active
    // desk — a mismatch here is the half-swapped-store signature.
    expect(snap.byDesk.MAIN?.windows).toHaveLength(1);
    expect(snap.byDesk.MAIN?.windows[0]?.id).toBe(snap.windows[0]?.id);
    // Identity stability must survive the swap, not just the values.
    expectStableIdentity(windowManager.getSnapshot, 'windowManager after load');
  });

  it('switchDesk keeps getSnapshot identity-stable on each desk', () => {
    windowManager.openWindow({ panel: 'a', title: 'A' });
    windowManager.switchDesk('REDUNDANT');
    expectStableIdentity(windowManager.getSnapshot, 'windowManager on REDUNDANT');
    windowManager.switchDesk('MAIN');
    expectStableIdentity(windowManager.getSnapshot, 'windowManager back on MAIN');
  });
});

describe('W59 snapshot stability: modalStore (zustand selectors)', () => {
  afterEach(() => {
    useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
  });

  it('the whole-open-map selector is identity-stable with no mutation', () => {
    // ModalLayer.tsx subscribes to `s.open` wholesale. A selector that
    // rebuilt the map would re-render the whole modal layer every tick.
    const sel = (s: ReturnType<typeof useModalStore.getState>) => s.open;
    const s = useModalStore.getState();
    expect(sel(s)).toBe(sel(s));
  });

  it('the per-modal boolean selector is identity-stable with no mutation', () => {
    // ModalChrome.tsx subscribes to `s.open[id] === true` — a PRIMITIVE, so
    // stable under Object.is by construction.
    const sel = (s: ReturnType<typeof useModalStore.getState>, id: string) =>
      s.open[id as never] === true;
    const s = useModalStore.getState();
    expect(sel(s, 'ml')).toBe(sel(s, 'ml'));
  });

  it('openModal on an ALREADY-open modal does not churn the open-map identity', () => {
    useModalStore.getState().openModal('ml');
    const opened = useModalStore.getState().open;
    useModalStore.getState().openModal('ml'); // already open → same state object
    expect(useModalStore.getState().open).toBe(opened);
  });

  it('openModal / closeModal keep the store identity-stable between changes', () => {
    useModalStore.getState().openModal('ml');
    expectStableIdentity(
      () => useModalStore.getState().open,
      'modalStore open map after open',
    );
    useModalStore.getState().closeModal('ml');
    expectStableIdentity(
      () => useModalStore.getState().open,
      'modalStore open map after close',
    );
  });
});
describe('W59 snapshot stability: trendRecorder — zero-sample frames', () => {
  /**
   * `ingest` skips any channel whose extracted value is null or non-finite —
   * the guard that keeps NaN out of the rings. That means a frame can
   * legitimately record nothing: every sensor group unpopulated at boot, or
   * mid solver-reset.
   *
   * `ingestSnapshot` used to set `changed = true` unconditionally on a new
   * frame timestamp, so those empty frames still bumped the change counter and
   * notified every trend subscriber. At 1 Hz that is a steady re-render (and a
   * full series re-materialisation for the chart) drawing data that never
   * arrived — the recorder's own "1 Hz in steady state" contract only held
   * while the sensors happened to be healthy.
   *
   * The fixture is a shallow copy of the LIVE twin state rather than an object
   * literal: the extractors read nested paths (`s.battery.busVoltageV`,
   * `byIdentity(crews)`), so a partial fixture throws before the assertion
   * under test is reached. `structuredClone` is unusable — the twin state
   * carries non-cloneable values and comes back undefined.
   */
  const realState = (): SatelliteState =>
    ({ ...twinStore.getSnapshot().state }) as SatelliteState;

  /**
   * A state whose EVERY recorded channel extracts to a non-finite value.
   *
   * All TEN recorded ids must be covered — TREND_CHANNEL_IDS spans eps-bus-v,
   * eps-soc, eps-batt-t, eps-batt-t2, gnc-rate-x, gnc-rw2-current, ttc-rx,
   * ttc-snr, flt-alt and flt-kp, and one surviving healthy channel is enough
   * to append a sample and re-open the very churn being pinned.
   *
   * The copy must be TWO levels deep. `battery` is a nested object, and a
   * shallow spread shares that reference with the real twinStore state — the
   * first NaN written below would poison the live store for every later test
   * in the file (the "healthy frame" case then recorded nothing, which looks
   * exactly like the bug under test).
   */
  const poisonedState = (ts: number): SatelliteState => {
    const live = twinStore.getSnapshot().state as unknown as Record<string, unknown>;
    const s: Record<string, unknown> = { ...live };
    s.timestamp = ts;

    const battery = { ...(live.battery as Record<string, unknown>) };
    battery.busVoltageV = NaN; // eps-bus-v
    battery.stateOfChargePct = NaN; // eps-soc
    battery.totalCurrentAmps = NaN;
    battery.cells = [
      { ...(battery.cells as Array<Record<string, unknown>>)[0], temperatureC: NaN },
      { ...(battery.cells as Array<Record<string, unknown>>)[1], temperatureC: NaN },
    ];
    s.battery = battery; // eps-batt-t (cell 1), eps-batt-t2 (cell 2)

    s.attitude = { ...(live.attitude as Record<string, unknown>) };
    (s.attitude as Record<string, unknown>).ratesDegS = [
      NaN,
      ...((live.attitude as Record<string, unknown>).ratesDegS as number[]).slice(1),
    ]; // gnc-rate-x
    // reactionWheels is TOP-LEVEL on SatelliteState (channelCatalog's `rw`
    // helper reads s.reactionWheels, not s.gnc.reactionWheels).
    s.reactionWheels = (live.reactionWheels as Array<Record<string, unknown>>).map((w) => ({
      ...w,
      currentDrawAmps: NaN,
    })); // gnc-rw2-current

    s.rf = { ...(live.rf as Record<string, unknown>) };
    (s.rf as Record<string, unknown>).rxSignalDbm = NaN; // ttc-rx
    (s.rf as Record<string, unknown>).snrDb = NaN; // ttc-snr

    s.altitudeKm = NaN; // flt-alt
    s.spaceWeather = { ...(live.spaceWeather as Record<string, unknown>) };
    (s.spaceWeather as Record<string, unknown>).kpIndex = NaN; // flt-kp
    return s as unknown as SatelliteState;
  };

  /**
   * Self-check on the fixture above. Without it, a poison helper that silently
   * misses one channel would make every assertion here pass for the wrong
   * reason — the "vacuous test" failure this folder already paid for once.
   */
  it('the poison fixture really does extract a non-finite value for all 10 channels', () => {
    const s = poisonedState(1000);
    const extractors = CHANNEL_EXTRACTORS as Record<string, (x: unknown) => number | null>;
    const bad = TREND_CHANNEL_IDS.filter((id) => {
      const v = extractors[id]?.(s);
      return v !== null && v !== undefined && Number.isFinite(v);
    });
    expect(bad, `these channels still extract a finite value: ${bad.join(', ')}`).toEqual([]);
  });

  let rec: TrendRecorder;
  beforeEach(() => {
    rec = new TrendRecorder();
  });
  afterEach(() => {
    rec.detach();
  });

  it('a frame whose channels are all non-finite does NOT bump the version', () => {
    rec.ingestSnapshot({ history: [{ state: poisonedState(1000) }], isLive: true });
    const v0 = rec.getVersion();
    rec.ingestSnapshot({ history: [{ state: poisonedState(2000) }], isLive: true });
    expect(rec.getVersion()).toBe(v0);
    // Nothing was smuggled into a ring on the way.
    expect(rec.getSeries('eps-bus-v')).toHaveLength(0);
  });

  it('no subscriber is notified for a zero-sample frame', () => {
    rec.ingestSnapshot({ history: [{ state: poisonedState(1000) }], isLive: true });
    let hits = 0;
    const un = rec.subscribe(() => {
      hits += 1;
    });
    rec.ingestSnapshot({ history: [{ state: poisonedState(2000) }], isLive: true });
    rec.ingestSnapshot({ history: [{ state: poisonedState(3000) }], isLive: true });
    un();
    expect(hits).toBe(0);
  });

  it('the dedupe anchor still advances, so the same bad frame is not re-examined', () => {
    rec.ingestSnapshot({ history: [{ state: poisonedState(1000) }], isLive: true });
    const v0 = rec.getVersion();
    // Same frame delivered many times over at the feed's ~10 Hz rate.
    for (let i = 0; i < 20; i += 1) {
      rec.ingestSnapshot({ history: [{ state: poisonedState(1000) }], isLive: true });
    }
    expect(rec.getVersion()).toBe(v0);
  });

  it('a HEALTHY frame after a poisoned one still publishes (gate not stuck shut)', () => {
    rec.ingestSnapshot({ history: [{ state: poisonedState(1000) }], isLive: true });
    const v0 = rec.getVersion();
    const good = realState();
    good.timestamp = 2000;
    rec.ingestSnapshot({ history: [{ state: good }], isLive: true });
    expect(rec.getVersion()).toBe(v0 + 1);
    expect(rec.getSeries('eps-bus-v')).toHaveLength(1);
  });

  it('a live-mode flip still publishes even with no new samples (REC indicator)', () => {
    rec.ingestSnapshot({ history: [{ state: poisonedState(1000) }], isLive: false });
    const v0 = rec.getVersion();
    rec.ingestSnapshot({ history: [{ state: poisonedState(2000) }], isLive: true });
    expect(rec.getVersion()).toBe(v0 + 1); // the recording flag moved
    expect(rec.isRecording()).toBe(true);
  });

  /**
   * RED (2026-10-10): the publish gate above compares a TOTAL SAMPLE COUNT, and
   * `TrendRing.push` stops incrementing `count` the moment the ring saturates —
   * it evicts the oldest sample instead. Every recorded ring reaches
   * TREND_RING_CAP (1800 samples ≈ 30 min at 1 Hz) at the SAME frame, because
   * `ingest` appends to all ten in lockstep. From that frame on the total is
   * pinned at 10 * TREND_RING_CAP for every subsequent healthy frame, so
   * `totalSamples(this.rings) !== before` is FALSE forever and the recorder
   * never publishes again: the chart freezes on the data it had at the 30-minute
   * mark, the REC version counter stops, and `useTrendRecorder` stops
   * re-rendering — for the rest of the session, with no error anywhere.
   *
   * The gate's stated intent is "did this frame append anything?" — that is a
   * question about WRITES, not about retained COUNT, and the two diverge exactly
   * at saturation. This is the failure mode the file's own "1 Hz in steady
   * state" contract has to survive, so it is pinned on a ring that is genuinely
   * full rather than on the first few frames.
   */
  it('keeps publishing once the rings saturate (count stops moving, writes do not)', () => {
    const good = realState();

    // Fill every ring to capacity, one 1 Hz frame per sample.
    for (let i = 0; i < TREND_RING_CAP; i += 1) {
      good.timestamp = 1000 + i;
      rec.ingestSnapshot({ history: [{ state: good }], isLive: true });
    }
    const vFull = rec.getVersion();
    const depthAtFull = rec.getSeries('eps-bus-v').length;
    expect(depthAtFull).toBe(TREND_RING_CAP); // genuinely saturated

    // One more healthy 1 Hz frame: new data IS arriving (the ring overwrites
    // its oldest slot) and the chart must be told.
    good.timestamp = 1000 + TREND_RING_CAP;
    rec.ingestSnapshot({ history: [{ state: good }], isLive: true });

    expect(
      rec.getVersion(),
      'a saturated ring still received this frame, so the recorder must publish it',
    ).toBe(vFull + 1);
    expect(rec.getSeries('eps-bus-v').length).toBe(TREND_RING_CAP);
  });
});

describe('W59 missionClock driver: teardown and re-arm edges', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    missionClock.reset();
  });

  afterEach(() => {
    missionClock.reset();
    vi.useRealTimers();
  });

  /**
   * The 1 Hz driver is armed by the FIRST subscribe and cleared only when the
   * listener set empties (missionClock.ts:298/304). The reset() action does NOT
   * stop it — which is correct, since it is driven by the SUBSCRIBER count, not
   * by clock state. These pin that the ref-count survives the two edges that
   * could silently leave a 1 Hz interval running after the last consumer
   * unmounted: a reset that wipes state, and a repeated subscribe.
   */
  it('reset() does not strand the driver while a subscriber is still attached', () => {
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const un = missionClock.subscribe(() => {});
    missionClock.reset(); // state wiped, subscriber still attached
    const v0 = missionClock.getSnapshot().version;
    vi.advanceTimersByTime(3_000);
    // Still ticking (a subscriber is listening), still cold — an idle clock
    // publishes nothing, so no version drift and no spurious re-render.
    expect(missionClock.getSnapshot().version).toBe(v0);
    un();
    expect(clearSpy).toHaveBeenCalled(); // last unsubscribe stops it
    clearSpy.mockRestore();
  });

  it('a REPEATED subscribe after full teardown re-arms the driver exactly once', () => {
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const un1 = missionClock.subscribe(() => {});
    un1(); // driver stopped
    setSpy.mockClear();
    const un2 = missionClock.subscribe(() => {});
    expect(setSpy).toHaveBeenCalledTimes(1); // exactly one new interval
    un2();
    setSpy.mockRestore();
  });

  it('two overlapping subscribers: the driver stops only when the LAST leaves', () => {
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const unA = missionClock.subscribe(() => {});
    const unB = missionClock.subscribe(() => {});
    unA();
    expect(clearSpy).not.toHaveBeenCalled(); // B still listening
    unB();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    clearSpy.mockRestore();
  });

  it('an idempotent double-unsubscribe cannot stop a driver a later subscriber needs', () => {
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const unA = missionClock.subscribe(() => {});
    unA(); // real teardown → clears A's driver
    expect(clearSpy).toHaveBeenCalledTimes(1);
    unA(); // idempotent → must NOT clear anything a later subscriber owns
    expect(clearSpy).toHaveBeenCalledTimes(1);
    const unB = missionClock.subscribe(() => {});
    vi.advanceTimersByTime(2_000);
    unB(); // B's own driver torn down
    expect(clearSpy).toHaveBeenCalledTimes(2);
    clearSpy.mockRestore();
  });
});
