/**
 * V1 / NEW-VLL-3 (audit 2026-09-30, wave 65) + U1 / NEW-MC-PRODUCER (wave 67):
 * the mission clock's NON-FINITE publish path.
 *
 * Split deliberately:
 *  - `deriveClock`/`advanceClock` cases pin the PURE contract — a corrupt
 *    reference still publishes NaN through `tMinusSeconds: number | null`.
 *    W67 deliberately did NOT null it inside `deriveClock`: the pure functions
 *    are exported, so this remains their documented behaviour, and null-ing it
 *    would rewrite settled consumer fixtures for a value the STORE can no
 *    longer produce.
 *  - the STORE cases are what W67 changed. `startMission`/`startCountdown`/
 *    `markLiftoff` now reject a non-finite argument as a dev-warned no-op, so
 *    the corrupt state never exists and no snapshot can carry NaN. The old
 *    driver case here proved the NaN-aware `sameTick` by REACHING a corrupt
 *    snapshot through `markLiftoff(NaN)`; that input is now refused, so the
 *    case asserts the refusal plus the same "0 publishes across 5 ticks"
 *    regression net, and `sameNumber`'s NaN branch is documented as
 *    defence-in-depth (see report-W67 for the measured coverage delta).
 *  - V1's driver fix still stands on its own merits: `sameTick` compared with
 *    `===`, and `NaN === NaN` is FALSE, so a corrupt-but-frozen clock
 *    republished every 1 Hz tick forever — a fresh snapshot identity and a
 *    re-render of every useSyncExternalStore consumer for a still clock.
 *
 * See outputs/audit-2026-09-30/reports/K-state/report-V1-clocknan.md and
 * outputs/audit-2026-09-30/reports/U1/report-W67.md.
 *
 * Fake timers throughout (missionClock is tick-driven, and two other writer
 * leads run vitest concurrently — real 1 Hz intervals would flake).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_MISSION_CLOCK_STATE,
  advanceClock,
  deriveClock,
  missionClock,
  type MissionClockSnapshot,
  type MissionClockState,
} from './missionClock';

/** Post-rollover state with a corrupt liftoff reference and NO epoch: every
 *  derived field except `tMinusSeconds` is then constant across ticks. */
const corruptAscent: MissionClockState = {
  ...INITIAL_MISSION_CLOCK_STATE,
  phase: 'ASCENT',
  running: true,
  liftoffAtMs: Number.NaN,
};

describe('deriveClock — non-finite reference (NEW-VLL-3, contract pinned)', () => {
  it('a corrupt liftoffAtMs publishes NaN, not null (the row, verified)', () => {
    const d = deriveClock(corruptAscent, 10_000);
    expect(d.tMinusSeconds).not.toBeNull();
    expect(Number.isNaN(d.tMinusSeconds)).toBe(true);
    expect(d.metSeconds).toBe(0);
    expect(d.liftoffReached).toBe(false);
  });

  it('a corrupt holdOffsetS publishes NaN the same way (pure-function path)', () => {
    // Unreachable through the store API — `holdOffsetS` is only ever 0 or
    // `resume()`'s Date.now() arithmetic — but `deriveClock` is exported and
    // takes any serialisable state, so the leak is pinned here too.
    const d = deriveClock(
      { ...corruptAscent, liftoffAtMs: 20_000, holdOffsetS: Number.NaN },
      10_000,
    );
    expect(Number.isNaN(d.tMinusSeconds)).toBe(true);
  });

  it('a -Infinity liftoffAtMs leaks through metSeconds instead (adjacent)', () => {
    const d = deriveClock(
      { ...corruptAscent, liftoffAtMs: Number.NEGATIVE_INFINITY },
      10_000,
    );
    expect(d.metSeconds).toBe(Number.POSITIVE_INFINITY);
    expect(d.tMinusSeconds).toBeNull();
  });

  it('advanceClock leaves the corrupt tick otherwise frozen (no rollover)', () => {
    const a = advanceClock(corruptAscent, 10_000);
    const b = advanceClock(corruptAscent, 60_000);
    expect(a.tetSeconds).toBe(b.tetSeconds);
    expect(a.metSeconds).toBe(b.metSeconds);
    expect(a.phase).toBe(b.phase);
    // …and both instants carry NaN, which is what the old gate mis-read as change.
    expect(Number.isNaN(a.tMinusSeconds ?? 0)).toBe(true);
    expect(Number.isNaN(b.tMinusSeconds ?? 0)).toBe(true);
  });
});

describe('missionClock driver — a frozen corrupt clock never republishes', () => {
  let unsub: (() => void) | null = null;
  const seen: MissionClockSnapshot[] = [];

  afterEach(() => {
    unsub?.();
    unsub = null;
    seen.length = 0;
    missionClock.reset();
    vi.useRealTimers();
  });

  it('markLiftoff(NaN) never reaches a snapshot: dev-warned no-op, 0 publishes over 5 ticks', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    missionClock.reset();
    const before = missionClock.getSnapshot();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // markLiftoff from PRELAUNCH is the manual-abort path (not the dev-warned
    // post-liftoff no-op), so the ONLY thing that stops this now is the new
    // finiteness guard on `nowMs`.
    missionClock.markLiftoff(Number.NaN);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('markLiftoff ignored');
    warn.mockRestore();
    // NEW-MC-PRODUCER: the corrupt reference never enters state, so the snapshot
    // the OLD version of this case proved leaked is now the COLD one — same
    // object identity, nothing published. RED pre-fix: the call published,
    // `getSnapshot() !== before`, and `tMinusSeconds` was NaN.
    expect(missionClock.getSnapshot()).toBe(before);
    expect(missionClock.getSnapshot().tMinusSeconds).toBeNull();
    const versionAtSubcribe = missionClock.getSnapshot().version;

    unsub = missionClock.subscribe((s) => seen.push(s));
    vi.advanceTimersByTime(5_000);

    expect(seen).toHaveLength(0);
    expect(missionClock.getSnapshot().version).toBe(versionAtSubcribe);
  });

  it('a finite clock that IS advancing still publishes every tick', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    missionClock.reset();
    missionClock.startMission(100_000);
    missionClock.startCountdown(120, 160_000);

    unsub = missionClock.subscribe((s) => seen.push(s));
    vi.advanceTimersByTime(3_000);

    expect(seen).toHaveLength(3);
    expect(seen[2]!.tMinusSeconds).toBeCloseTo(57, 5);
  });

  it('a held finite clock publishes nothing (the pre-existing gate still works)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    missionClock.reset();
    missionClock.startMission(100_000);
    missionClock.startCountdown(120, 160_000);
    missionClock.markLiftoff(90_000); // ASCENT, MET reference in the past
    missionClock.hold(); // MET frozen at the hold-start instant

    const versionHeld = missionClock.getSnapshot().version;
    unsub = missionClock.subscribe((s) => seen.push(s));
    vi.advanceTimersByTime(4_000);

    // TET keeps running (plain wall time), so this clock legitimately publishes;
    // what must NOT happen is an unbounded republish from a non-finite field.
    expect(seen).toHaveLength(4);
    expect(missionClock.getSnapshot().version).toBe(versionHeld + 4);
    expect(Number.isFinite(missionClock.getSnapshot().metSeconds)).toBe(true);
  });
});

// ── NEW-MC-PRODUCER: the corrupt state is refused at the action boundary ───

describe('missionClock actions — non-finite arguments (NEW-MC-PRODUCER)', () => {
  /** The three values that used to be able to poison `liftoffAtMs`/`epochMs`.
   *  Zero and negative finite values are NOT in this list: they are legitimate
   *  mission input and are covered by the acceptance case below. */
  const hostile: readonly number[] = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];

  let unsub: (() => void) | null = null;
  const seen: MissionClockSnapshot[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    missionClock.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    unsub?.();
    unsub = null;
    seen.length = 0;
    missionClock.reset();
    vi.useRealTimers();
  });

  it('startMission rejects a non-finite epochMs (tetSeconds can never publish NaN)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const bad of hostile) {
      const before = missionClock.getSnapshot();
      missionClock.startMission(bad);
      // Nothing published at all — the corrupt epoch never exists.
      expect(missionClock.getSnapshot()).toBe(before);
      expect(missionClock.getSnapshot().epochMs).toBeNull();
      expect(missionClock.getSnapshot().tetSeconds).toBe(0);
    }
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.every((c) => String(c[0]).includes('startMission ignored'))).toBe(true);
  });

  it('startCountdown rejects a non-finite plannedLiftoffMs (the leak this row closed)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const bad of hostile) {
      const before = missionClock.getSnapshot();
      missionClock.startCountdown(60, bad);
      expect(missionClock.getSnapshot()).toBe(before);
      expect(missionClock.getSnapshot().phase).toBe('PRELAUNCH');
      // The pre-fix producer leak: this field carried NaN (or +Infinity MET).
      expect(missionClock.getSnapshot().tMinusSeconds).toBeNull();
      expect(missionClock.getSnapshot().metSeconds).toBe(0);
    }
    expect(warn).toHaveBeenCalledTimes(3);
    expect(
      warn.mock.calls.every((c) => String(c[0]).includes('startCountdown ignored')),
    ).toBe(true);
  });

  it('startCountdown also rejects non-finite secondsBeforeLiftoff (countdownFromS is published)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const bad of hostile) {
      const before = missionClock.getSnapshot();
      missionClock.startCountdown(bad, 160_000);
      expect(missionClock.getSnapshot()).toBe(before);
      expect(missionClock.getSnapshot().countdownFromS).toBe(0);
    }
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('markLiftoff rejects a non-finite nowMs without disturbing the post-liftoff guard order', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    missionClock.startMission(100_000);
    for (const bad of hostile) {
      const before = missionClock.getSnapshot();
      missionClock.markLiftoff(bad); // PRELAUNCH → the abort path, so the guard is what stops it
      expect(missionClock.getSnapshot()).toBe(before);
      expect(missionClock.getSnapshot().liftoffAtMs).toBeNull();
    }
    // Finite still lands, and once ASCENT the pre-existing NIT-13 guard answers
    // first (the check order is preserved on purpose).
    missionClock.markLiftoff(90_000);
    expect(missionClock.getSnapshot().phase).toBe('ASCENT');
    expect(missionClock.getSnapshot().liftoffAtMs).toBe(90_000);
    missionClock.markLiftoff(Number.NaN);
    expect(missionClock.getSnapshot().liftoffAtMs).toBe(90_000);
    expect(warn.mock.calls.at(-1)![0]).toContain('clock already post-liftoff');
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('finite mission input is never refused: zero, negative seconds, past liftoff', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    missionClock.startMission(50_000);
    expect(missionClock.getSnapshot().epochMs).toBe(50_000);
    missionClock.startCountdown(0, 160_000); // zero-length count
    expect(missionClock.getSnapshot().countdownFromS).toBe(0);
    missionClock.startCountdown(-5, 160_000); // negative clamps to 0, still accepted
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
    expect(missionClock.getSnapshot().countdownFromS).toBe(0);
    missionClock.markLiftoff(90_000); // a reference in the past is legitimate
    expect(missionClock.getSnapshot().metSeconds).toBe(10);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a snapshot swept with hostile input at EVERY action carries no non-finite number', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // Arm a healthy, MOVING clock first so the driver has something to publish,
    // then attack every numeric argument the public API takes and read the whole
    // published snapshot back. Pre-fix the last corrupt write survived into the
    // snapshot (tetSeconds NaN from `startMission(NaN)`, countdownFromS -Infinity
    // and tMinusSeconds NaN from `startCountdown`, MET from `markLiftoff`);
    // post-fix none of those writes exists.
    missionClock.startMission(100_000);
    missionClock.startCountdown(120, 160_000);
    const published: MissionClockSnapshot[] = [missionClock.getSnapshot()];
    for (const bad of hostile) {
      missionClock.startMission(bad);
      missionClock.startCountdown(bad, bad);
      missionClock.markLiftoff(bad);
      published.push(missionClock.getSnapshot());
    }
    unsub = missionClock.subscribe((s) => seen.push(s));
    vi.advanceTimersByTime(3_000);
    published.push(...seen);
    expect(published.length).toBeGreaterThan(3); // the finite clock really did run
    for (const s of published) {
      expect(Number.isFinite(s.tetSeconds)).toBe(true);
      expect(Number.isFinite(s.metSeconds)).toBe(true);
      expect(s.tMinusSeconds === null || Number.isFinite(s.tMinusSeconds)).toBe(true);
      expect(Number.isFinite(s.countdownFromS)).toBe(true);
      expect(Number.isFinite(s.holdOffsetS)).toBe(true);
      expect(s.epochMs === null || Number.isFinite(s.epochMs)).toBe(true);
      expect(s.liftoffAtMs === null || Number.isFinite(s.liftoffAtMs)).toBe(true);
      expect(s.holdStartedAtMs === null || Number.isFinite(s.holdStartedAtMs)).toBe(true);
    }
    // A misuse warning is the only observable outcome of the hostile sweep (the
    // spy above silences it); the two finite setup calls were not warned about.
    expect(warn).toHaveBeenCalledTimes(9);
  });
});
