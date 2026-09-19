/**
 * M02 (2026-09-18): missionClock test suite.
 *
 * The clock core is PURE (`advanceClock(state, nowMs)`), so all transition
 * coverage (prelaunch → countdown → hold freeze → resume → liftoff
 * rollover) injects `nowMs` directly — no timers involved. Driver-lifecycle
 * coverage (lazy 1 Hz start on first subscribe, stop on last unsubscribe)
 * uses vitest fake timers, where vi.setSystemTime/advanceTimersByTime drive
 * both Date.now() and the interval deterministically.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  advanceClock,
  deriveClock,
  formatClockHMS,
  formatMet,
  formatTminus,
  INITIAL_MISSION_CLOCK_STATE,
  missionClock,
  type MissionClockSnapshot,
  type MissionClockState,
} from './missionClock';

const E = 1_700_000_000_000; // fixed mission epoch (ms) for the whole suite

const stateAt = (patch: Partial<MissionClockState>): MissionClockState => ({
  ...INITIAL_MISSION_CLOCK_STATE,
  epochMs: E,
  running: true,
  ...patch,
});

const COUNTDOWN: MissionClockState = stateAt({
  phase: 'COUNTDOWN',
  liftoffAtMs: E + 10_000,
  countdownFromS: 10,
});

describe('advanceClock — pure derivations (no timers)', () => {
  it('prelaunch: TET runs, MET is 0, no countdown until liftoff is set', () => {
    const pre = stateAt({ phase: 'PRELAUNCH' });
    const t = advanceClock(pre, E + 5_000);
    expect(t.tetSeconds).toBe(5);
    expect(t.metSeconds).toBe(0);
    expect(t.tMinusSeconds).toBeNull();
    expect(t.liftoffReached).toBe(false);
    expect(t.phase).toBe('PRELAUNCH');
  });

  it('is pure: never mutates its input state', () => {
    const pre = stateAt({ phase: 'COUNTDOWN', liftoffAtMs: E + 10_000 });
    const copy = { ...pre };
    advanceClock(pre, E + 12_000); // would roll over if it mutated
    expect(pre).toEqual(copy);
  });

  it('countdown: T- runs down, MET stays 0 before liftoff', () => {
    const t = advanceClock(COUNTDOWN, E + 4_000);
    expect(t.tMinusSeconds).toBe(6);
    expect(t.metSeconds).toBe(0);
    expect(t.tetSeconds).toBe(4);
    expect(t.liftoffReached).toBe(false);
  });

  it('hold FREEZES the countdown (T- constant while held, TET keeps running)', () => {
    const held: MissionClockState = {
      ...COUNTDOWN,
      phase: 'HELD',
      holdStartedAtMs: E + 5_000,
      phaseBeforeHold: 'COUNTDOWN',
    };
    expect(advanceClock(held, E + 5_000).tMinusSeconds).toBe(5);
    const later = advanceClock(held, E + 9_000);
    expect(later.tMinusSeconds).toBe(5); // frozen at the hold-start instant
    expect(later.tetSeconds).toBe(9); // TET is wall time — never frozen
  });

  it('hold FREEZES MET progression after liftoff', () => {
    const ascent: MissionClockState = { ...COUNTDOWN, phase: 'ASCENT' };
    expect(advanceClock(ascent, E + 13_000).metSeconds).toBe(3);
    const held: MissionClockState = {
      ...ascent,
      phase: 'HELD',
      holdStartedAtMs: E + 13_000,
      phaseBeforeHold: 'ASCENT',
    };
    expect(advanceClock(held, E + 20_000).metSeconds).toBe(3); // frozen at hold start
  });

  it('resume semantics: completed hold offset DELAYS liftoff and continues T- from the frozen value', () => {
    // Held at T-6 (E+4000), resumed at E+9000 → 5 s of hold folded in.
    const resumed: MissionClockState = {
      ...COUNTDOWN,
      holdOffsetS: 5,
      holdStartedAtMs: null,
    };
    expect(advanceClock(resumed, E + 9_000).tMinusSeconds).toBe(6); // continues from frozen T-6
    // Actual T-0 = planned (E+10000) + 5 s → E+15000.
    const mid = advanceClock(resumed, E + 12_000);
    expect(mid.tMinusSeconds).toBe(3);
  });

  it('auto-rollover: countdown reaching 0 flips to ASCENT with T+ MET', () => {
    const t = advanceClock(COUNTDOWN, E + 12_000);
    expect(t.phase).toBe('ASCENT');
    expect(t.metSeconds).toBe(2);
    expect(t.tMinusSeconds).toBeNull();
    expect(t.liftoffReached).toBe(true);
  });

  it('auto-rollover with pre-liftoff holds: MET reference pinned to the ACTUAL T-0', () => {
    // Planned E+10000 with 3 s of completed hold → actual T-0 = E+13000.
    const cd: MissionClockState = { ...COUNTDOWN, holdOffsetS: 3 };
    const t = advanceClock(cd, E + 15_000);
    expect(t.phase).toBe('ASCENT');
    expect(t.liftoffAtMs).toBe(E + 13_000);
    expect(t.holdOffsetS).toBe(0); // offset consumed into the new reference
    expect(t.metSeconds).toBe(2); // 2 s past the ACTUAL liftoff, not the planned one
  });

  it('deriveClock: null liftoff means no MET/T- at all', () => {
    const d = deriveClock(stateAt({ phase: 'PRELAUNCH' }), E + 1_000);
    expect(d.metSeconds).toBe(0);
    expect(d.tMinusSeconds).toBeNull();
    expect(d.tetSeconds).toBe(1);
  });
});

describe('formatters — edge cases', () => {
  it('formatMet: zero, negative clamp, h/m/s, >99 h', () => {
    expect(formatMet(0)).toBe('T+000:00:00');
    expect(formatMet(-30)).toBe('T+000:00:00');
    expect(formatMet(3_661)).toBe('T+001:01:01');
    expect(formatMet(359_999.9)).toBe('T+099:59:59');
    expect(formatMet(360_000)).toBe('T+100:00:00'); // >99 h widens past 3 digits
    expect(formatMet(Number.NaN)).toBe('T+000:00:00');
  });

  it('formatTminus: zero, negative clamp, total minutes past 59', () => {
    expect(formatTminus(0)).toBe('T-00:00');
    expect(formatTminus(-2)).toBe('T-00:00');
    expect(formatTminus(65)).toBe('T-01:05');
    expect(formatTminus(600)).toBe('T-10:00');
    expect(formatTminus(3_600)).toBe('T-60:00'); // total minutes, not h:m:s
  });

  it('formatClockHMS', () => {
    expect(formatClockHMS(0)).toBe('000:00:00');
    expect(formatClockHMS(7_322)).toBe('002:02:02');
    expect(formatClockHMS(-5)).toBe('000:00:00');
  });
});

describe('missionClock store + 1 Hz driver (fake timers)', () => {
  const noop = () => undefined;
  /** Tracked subscribe: afterEach always tears down, so a failed assertion
   *  mid-test can never leak a listener/driver into the next test's clock. */
  const subs: Array<() => void> = [];
  const sub = (l: (s: MissionClockSnapshot) => void): (() => void) => {
    const unsub = missionClock.subscribe(l);
    subs.push(unsub);
    return unsub;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(E);
    missionClock.reset();
  });

  afterEach(() => {
    subs.splice(0).forEach((u) => u());
    missionClock.reset();
    vi.useRealTimers();
  });

  it('ref-counts the driver: lazy start on first subscribe, stop on last unsubscribe', () => {
    const siSpy = vi.spyOn(globalThis, 'setInterval');
    const ciSpy = vi.spyOn(globalThis, 'clearInterval');
    // Distinct listener identities: the Set would collapse duplicate refs and
    // defeat the ref-count assertion.
    const unsub1 = sub(() => undefined);
    expect(siSpy).toHaveBeenCalledTimes(1); // lazy start
    const unsub2 = sub(() => undefined);
    expect(siSpy).toHaveBeenCalledTimes(1); // StrictMode-safe: exactly one ticker
    unsub1();
    expect(ciSpy).not.toHaveBeenCalled(); // still one listener left
    unsub2();
    expect(ciSpy).toHaveBeenCalledTimes(1); // last unsubscribe stops the driver
    siSpy.mockRestore();
    ciSpy.mockRestore();
  });

  it('driver ticks publish to every subscriber at 1 Hz and stop after unsubscribe', () => {
    const l1 = vi.fn();
    const l2 = vi.fn();
    missionClock.startMission(E); // publish BEFORE subscribing: not seen
    const unsub1 = sub(l1);
    const unsub2 = sub(l2);
    const v0 = missionClock.getSnapshot().version;
    vi.advanceTimersByTime(2_000); // two 1 Hz ticks
    expect(l1).toHaveBeenCalledTimes(2);
    expect(l2).toHaveBeenCalledTimes(2);
    unsub1();
    unsub2();
    vi.advanceTimersByTime(3_000); // driver stopped → no further publishes
    expect(l1).toHaveBeenCalledTimes(2);
    expect(missionClock.getSnapshot().version).toBe(v0 + 2);
  });

  it('full flow: prelaunch → countdown → hold freezes T- → resume → rollover to T+', () => {
    missionClock.startMission(E);
    expect(missionClock.getSnapshot().phase).toBe('PRELAUNCH');
    expect(missionClock.getSnapshot().running).toBe(true);

    const unsub = sub(noop);
    missionClock.startCountdown(10, E + 10_000);
    vi.advanceTimersByTime(4_000); // now E+4000
    expect(missionClock.getSnapshot().tMinusSeconds).toBeCloseTo(6, 5);

    missionClock.hold(); // at T-6
    expect(missionClock.getSnapshot().phase).toBe('HELD');
    vi.advanceTimersByTime(5_000); // held for 5 s (now E+9000)
    expect(missionClock.getSnapshot().tMinusSeconds).toBeCloseTo(6, 5); // FROZEN

    missionClock.resume(); // holdOffsetS = 5 → actual T-0 = E+15000
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
    expect(missionClock.getSnapshot().holdOffsetS).toBe(5);
    vi.advanceTimersByTime(3_000); // now E+12000
    expect(missionClock.getSnapshot().tMinusSeconds).toBeCloseTo(3, 5); // continues from frozen T-6
    vi.advanceTimersByTime(3_000); // now E+15000 → AUTO ROLLOVER
    const s = missionClock.getSnapshot();
    expect(s.phase).toBe('ASCENT');
    expect(s.tMinusSeconds).toBeNull();
    expect(s.metSeconds).toBeCloseTo(0, 5);
    vi.advanceTimersByTime(3_000);
    expect(missionClock.getSnapshot().metSeconds).toBeCloseTo(3, 5); // T+ running
    unsub();
  });

  it('post-liftoff hold freezes MET via the driver too', () => {
    missionClock.startMission(E);
    missionClock.markLiftoff(E); // manual liftoff pins the MET reference at E
    const s1 = missionClock.getSnapshot();
    expect(s1.phase).toBe('ASCENT');
    expect(s1.liftoffAtMs).toBe(E);
    expect(s1.metSeconds).toBeCloseTo(0, 5);
    expect(s1.tMinusSeconds).toBeNull();

    const unsub = sub(noop);
    vi.advanceTimersByTime(4_000); // ticks land on E+4000 → MET 4.0
    expect(missionClock.getSnapshot().metSeconds).toBeCloseTo(4, 5);
    missionClock.hold(); // hold at MET 4.0 (clock E+4000)
    expect(missionClock.getSnapshot().metSeconds).toBeCloseTo(4, 5);
    vi.advanceTimersByTime(2_000); // frozen across driver ticks
    expect(missionClock.getSnapshot().metSeconds).toBeCloseTo(4, 5);
    missionClock.resume(); // 2 s folded into holdOffsetS at E+6000
    expect(missionClock.getSnapshot().holdOffsetS).toBeCloseTo(2, 5);
    vi.advanceTimersByTime(2_000); // now E+8000 → MET = 8000-0-2000 = 6.0
    expect(missionClock.getSnapshot().metSeconds).toBeCloseTo(6, 5);
    unsub();
  });

  it('setPhase drives sequencer handoffs; reset returns to a cold clock', () => {
    missionClock.startMission(E);
    missionClock.markLiftoff(E + 100);
    missionClock.setPhase('NOMINAL_OPS');
    expect(missionClock.getSnapshot().phase).toBe('NOMINAL_OPS');
    missionClock.setPhase('LEOP');
    expect(missionClock.getSnapshot().phase).toBe('LEOP');
    missionClock.reset();
    const s = missionClock.getSnapshot();
    expect(s.phase).toBe('PRELAUNCH');
    expect(s.running).toBe(false);
    expect(s.epochMs).toBeNull();
    expect(s.liftoffAtMs).toBeNull();
    expect(s.metSeconds).toBe(0);
    expect(s.tMinusSeconds).toBeNull();
  });

  it('M11 MAJOR-2: startCountdown on a cold clock arms the TET epoch', () => {
    // No startMission call: the clock is cold (epochMs null, not running).
    expect(missionClock.getSnapshot().epochMs).toBeNull();
    missionClock.startCountdown(10, E + 10_000);
    const s = missionClock.getSnapshot();
    expect(s.epochMs).toBe(E); // defaulted to Date.now() == frozen fake time
    expect(s.running).toBe(true);
    expect(s.phase).toBe('COUNTDOWN');
    const unsub = sub(noop); // first subscriber starts the 1 Hz driver
    vi.advanceTimersByTime(4_000); // TET now runs off the armed epoch
    expect(missionClock.getSnapshot().tetSeconds).toBeCloseTo(4, 5);
    unsub();
  });

  it('M11 MAJOR-2: startCountdown never overwrites an epoch set by startMission', () => {
    missionClock.startMission(E - 5_000); // earlier epoch
    missionClock.startCountdown(10, E + 10_000);
    expect(missionClock.getSnapshot().epochMs).toBe(E - 5_000);
    expect(missionClock.getSnapshot().tetSeconds).toBeCloseTo(5, 5);
  });

  it('hold/resume guards: hold is idempotent, resume outside a hold is a no-op', () => {
    missionClock.startMission(E);
    missionClock.hold();
    const v = missionClock.getSnapshot().version;
    missionClock.hold(); // already held → no publish
    expect(missionClock.getSnapshot().version).toBe(v);
    missionClock.resume();
    expect(missionClock.getSnapshot().phase).toBe('PRELAUNCH'); // restored
    const v2 = missionClock.getSnapshot().version;
    missionClock.resume(); // not held → no-op
    expect(missionClock.getSnapshot().version).toBe(v2);
  });

  it('actions publish; the driver notifies subscribers with fresh snapshots', () => {
    const seen: number[] = [];
    const unsub = missionClock.subscribe((s) => seen.push(s.version));
    missionClock.startMission(E);
    missionClock.startCountdown(10, E + 10_000);
    vi.advanceTimersByTime(2_000); // two driver ticks → two more publishes
    expect(seen.length).toBe(4); // 2 actions + 2 ticks
    const versions = seen.slice(1);
    expect(versions).toEqual([...versions].sort((a, b) => a - b)); // monotonic
    unsub();
  });

  // ── A05 (2026-09-19): sequencer-race fixes ───────────────────────────────

  it('A05 MAJOR-3: setPhase during HELD defers; resume applies the pending phase', () => {
    missionClock.startMission(E);
    missionClock.markLiftoff(E); // ASCENT
    missionClock.hold(); // HELD, phaseBeforeHold = ASCENT
    missionClock.setPhase('NOMINAL_OPS'); // must NOT break the hold
    let s = missionClock.getSnapshot();
    expect(s.phase).toBe('HELD'); // still frozen
    expect(s.pendingPhase).toBe('NOMINAL_OPS'); // parked
    missionClock.setPhase('LEOP'); // latest request wins
    expect(missionClock.getSnapshot().pendingPhase).toBe('LEOP');
    missionClock.resume();
    s = missionClock.getSnapshot();
    expect(s.phase).toBe('LEOP'); // handoff applied, not clobbered
    expect(s.pendingPhase).toBeNull();
  });

  it('A05 NIT-13: setPhase("HELD") is a dev-warned no-op (use hold())', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    missionClock.startMission(E);
    const v = missionClock.getSnapshot().version;
    missionClock.setPhase('HELD');
    const s = missionClock.getSnapshot();
    expect(s.phase).toBe('PRELAUNCH'); // untouched — no hold bookkeeping
    expect(s.version).toBe(v); // nothing published
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('A05 NIT-14: markLiftoff after liftoff is a dev-warned no-op (MET reference protected)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    missionClock.startMission(E);
    missionClock.markLiftoff(E + 1_000); // legit: PRELAUNCH → ASCENT
    const unsub = sub(noop); // driver on so the ticks below publish
    vi.advanceTimersByTime(5_000); // now E+5000 → MET 4
    missionClock.markLiftoff(E + 6_000); // misuse: already post-liftoff
    const s = missionClock.getSnapshot();
    expect(s.liftoffAtMs).toBe(E + 1_000); // reference NOT re-pinned
    expect(s.metSeconds).toBeCloseTo(4, 5); // MET did not rewind
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    unsub();
  });

  it('markLiftoff from HELD remains the manual-abort path and discards a pending phase', () => {
    missionClock.startMission(E);
    missionClock.markLiftoff(E);
    missionClock.hold();
    missionClock.setPhase('NOMINAL_OPS'); // parked
    missionClock.markLiftoff(E + 2_000); // allowed from HELD: clears hold + pending
    const s = missionClock.getSnapshot();
    expect(s.phase).toBe('ASCENT');
    expect(s.pendingPhase).toBeNull();
    expect(s.liftoffAtMs).toBe(E + 2_000);
  });

  it('A05 MINOR-5: a hold spanning the planned rollover instant never fires it', () => {
    // Semantics pinned here: while HELD the auto-rollover is SUPPRESSED
    // (T- stays frozen at the hold-start value even after wall time passes
    // the planned T-0); resume() folds the whole hold into holdOffsetS, so
    // the ACTUAL liftoff = planned + completed hold time and MET restarts
    // from 0 at that actual instant.
    missionClock.startMission(E);
    missionClock.startCountdown(10, E + 10_000);
    const unsub = sub(noop); // driver on: rollover is driven by the ticks
    vi.advanceTimersByTime(4_000); // now E+4000 → T-6
    missionClock.hold(); // frozen at T-6
    vi.advanceTimersByTime(20_000); // wall time sails past the PLANNED T-0
    let s = missionClock.getSnapshot();
    expect(s.phase).toBe('HELD'); // rollover suppressed while held
    expect(s.tMinusSeconds).toBeCloseTo(6, 5); // still frozen at T-6
    missionClock.resume(); // 20 s folded → actual T-0 = E+30000
    s = missionClock.getSnapshot();
    expect(s.phase).toBe('COUNTDOWN');
    expect(s.tMinusSeconds).toBeCloseTo(6, 5); // continues from the frozen value
    vi.advanceTimersByTime(6_000); // now E+30000 → auto-roll at the ACTUAL T-0
    s = missionClock.getSnapshot();
    expect(s.phase).toBe('ASCENT');
    expect(s.liftoffAtMs).toBe(E + 30_000);
    expect(s.metSeconds).toBeCloseTo(0, 5);
    unsub();
  });

  it('A05 MINOR-6: the same listener identity can subscribe twice independently', () => {
    const shared = vi.fn();
    const unsubA = sub(shared);
    const unsubB = sub(shared);
    missionClock.startMission(E); // one publish → BOTH subscriptions notified
    expect(shared).toHaveBeenCalledTimes(2);
    unsubA(); // A's teardown must NOT kill B's feed
    missionClock.startCountdown(10, E + 10_000);
    expect(shared).toHaveBeenCalledTimes(3);
    unsubA(); // idempotent repeat changes nothing
    unsubB();
    missionClock.reset(); // nobody left: silent, no error
    expect(shared).toHaveBeenCalledTimes(3);
  });
});
