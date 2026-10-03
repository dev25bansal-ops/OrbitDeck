/**
 * M02 (2026-09-18): missionClock — the console's INDEPENDENT mission clock
 * (TET / MET / T- countdown with holds), deliberately decoupled from the
 * 10 Hz physics tick that drives twinStore's missionTimeSeconds. The clock
 * core is a PURE function (`advanceClock(state, nowMs)`), so every
 * transition — countdown, hold freeze, resume, liftoff rollover — is
 * testable without timers; the live driver is a lazily-started 1 Hz
 * interval around the module singleton, using the same
 * listener/version/subscribe pattern as twinStore.ts (which this file
 * mirrors but never imports).
 *
 * Semantics:
 *  - TET (time since mission epoch): wall time since `epochMs`; never frozen.
 *  - MET: time since the ACTUAL liftoff reference (planned liftoff shifted
 *    by completed pre-liftoff holds); 0 before liftoff; frozen while a hold
 *    is open.
 *  - T-: countdown remaining to the actual liftoff; null once liftoff is
 *    reached. Pre-liftoff holds DELAY liftoff (actual T-0 = planned + hold
 *    time), so the countdown freezes during a hold and continues from the
 *    frozen value on resume.
 *  - The countdown reaching 0 auto-rolls the phase to ASCENT — equivalent to
 *    `markLiftoff` at the rollover instant (MET reference pinned there).
 *  - Post-liftoff holds (markLiftoff resets the reference and the offset)
 *    FREEZE MET for their duration.
 *  - A05 MAJOR-3: `setPhase` DEFERS while HELD — the requested phase is
 *    parked in `pendingPhase` and applied by the next `resume()` (latest
 *    request wins), so a sequencer handoff can never be clobbered by the
 *    hold bookkeeping restore. `setPhase('HELD')` is rejected (use `hold()`).
 */

export type MissionPhase =
  | 'PRELAUNCH'
  | 'COUNTDOWN'
  | 'HELD'
  | 'ASCENT'
  | 'NOMINAL_OPS'
  | 'LEOP';

/** Raw clock state — everything `advanceClock` needs; fully serialisable. */
export interface MissionClockState {
  phase: MissionPhase;
  /** True between startMission/startCountdown and reset. */
  running: boolean;
  /** Mission epoch (TET reference) in epoch ms; null until startMission. */
  epochMs: number | null;
  /** Planned liftoff (during countdown) or actual liftoff (post-rollover),
   *  in epoch ms; null until a countdown or markLiftoff sets it. */
  liftoffAtMs: number | null;
  /** Countdown duration as originally armed (reference/display). */
  countdownFromS: number;
  /** Accumulated COMPLETED hold seconds (an open hold is tracked via
   *  holdStartedAtMs and folded in on resume). */
  holdOffsetS: number;
  /** Epoch ms the current hold began (null when not held). */
  holdStartedAtMs: number | null;
  /** Phase `resume()` restores when the current hold ends. */
  phaseBeforeHold: MissionPhase | null;
  /** A05 MAJOR-3: phase requested via `setPhase` while HELD; applied by the
   *  next `resume()` (which prefers it over `phaseBeforeHold`) and cleared. */
  pendingPhase: MissionPhase | null;
}

/** Display values derived from state at a given instant. */
export interface MissionClockDerived {
  /** Seconds since the mission epoch; 0 before startMission.
   *  NEW-MC-PRODUCER: finite in every published SNAPSHOT — `startMission`
   *  rejects a non-finite `epochMs`, which `Math.max` would otherwise
   *  propagate through here. */
  tetSeconds: number;
  /** Mission elapsed time (s); 0 before liftoff; frozen during holds.
   *  A05/V1: +Infinity when `liftoffAtMs` is -Infinity (the `metRaw >= 0` test
   *  is TRUE for +Infinity, so it lands here, not on the T- branch).
   *  NEW-MC-PRODUCER: unreachable via the store — the actions reject a
   *  non-finite reference, so MET is finite wherever `deriveClock` runs there. */
  metSeconds: number;
  /** Countdown remaining (s); null once liftoff has been reached.
   *
   * NEW-VLL-3 / NEW-MC-PRODUCER — PUBLISH CONTRACT:
   * null means COLD (no liftoff reference armed) or post-rollover, and nothing
   * else. NaN is no longer a third possibility in a snapshot: the leak was a
   * corrupt `liftoffAtMs` making `metRaw` NaN (`NaN >= 0` is false, so the
   * else-branch published `-metRaw`), and `startMission` / `startCountdown` /
   * `markLiftoff` now reject non-finite arguments, so the corrupt state can
   * never exist and every number the store publishes is finite.
   *
   * THE GUARD SITS AT THE ACTION BOUNDARY, NOT INSIDE `deriveClock`: the two
   * exported pure functions still return `-metRaw` for a hand-built corrupt
   * state (pinned by missionClock.publish.test.ts). Consumers read only the
   * snapshot, so `number | null` is now honest for them — but a
   * `tMinusSeconds !== null` test alone remains the wrong shape against any
   * future producer-side widening, so keep checking `Number.isFinite` too, the
   * way timelineMath.signedNowSeconds (K3-34) and voiceLoopLogic (NEW-VLL-1)
   * already do. See outputs/audit-2026-09-30/reports/U1/report-W67.md. */
  tMinusSeconds: number | null;
  /** True once the MET reference has passed (T+ territory). */
  liftoffReached: boolean;
}

/** State + derived values at one instant (what the snapshot carries). */
export type MissionClockTick = MissionClockState & MissionClockDerived;

/**
 * M6: strip the derived display fields so persisted state never carries them.
 *
 * `advanceClock` returns `{ ...state, ...derived }`, and `driverTick` used to
 * assign that WHOLE tick back to `this.state` — so after the very first driver
 * step the persisted state silently acquired `tetSeconds`/`metSeconds`/
 * `tMinusSeconds`/`liftoffReached`, which are pure functions of the other
 * fields and must be re-derived at read time, not frozen into history. They
 * then leaked into any serialised form of the store forever.
 */
function stateOnly(tick: MissionClockTick): MissionClockState {
  const { tetSeconds: _tet, metSeconds: _met, tMinusSeconds: _tMinus, liftoffReached: _reached, ...state } = tick;
  return state;
}

export const INITIAL_MISSION_CLOCK_STATE: MissionClockState = {
  phase: 'PRELAUNCH',
  running: false,
  epochMs: null,
  liftoffAtMs: null,
  countdownFromS: 0,
  holdOffsetS: 0,
  holdStartedAtMs: null,
  phaseBeforeHold: null,
  pendingPhase: null,
};

const MS_PER_S = 1000;

/** A05 NIT-13/14: dev-only console.warn for guarded action misuse. */
function devWarn(message: string): void {
  if (import.meta.env.DEV) console.warn(`[missionClock] ${message}`);
}

/** Pure derivation of the display values for `state` at instant `nowMs`. */
export function deriveClock(state: MissionClockState, nowMs: number): MissionClockDerived {
  const tetSeconds =
    state.epochMs === null ? 0 : Math.max(0, (nowMs - state.epochMs) / MS_PER_S);
  let metSeconds = 0;
  let tMinusSeconds: number | null = null;
  let liftoffReached = false;
  if (state.liftoffAtMs !== null) {
    // An open hold freezes the MET/T- reference at the instant the hold
    // began (TET keeps running — it is plain wall time since the epoch).
    const clockMs =
      state.holdStartedAtMs === null ? nowMs : Math.min(nowMs, state.holdStartedAtMs);
    // Pre-liftoff: completed holds DELAY liftoff (actual T-0 = planned + offset).
    const metRaw = (clockMs - state.liftoffAtMs - state.holdOffsetS * MS_PER_S) / MS_PER_S;
    if (metRaw >= 0) {
      metSeconds = metRaw;
      liftoffReached = true;
    } else {
      // NEW-VLL-3 / NEW-MC-PRODUCER: for a corrupt reference `metRaw` is NaN,
      // `NaN >= 0` is false, and this line publishes `-metRaw` = NaN. That is
      // now reachable ONLY by calling this pure function directly with a
      // hand-built state — the store's actions reject a non-finite reference,
      // so no snapshot it publishes can carry NaN here (see the contract on
      // MissionClockDerived.tMinusSeconds). Left as derived deliberately:
      // null-ing it in `deriveClock` would rewrite settled consumer fixtures
      // for a value the store can no longer produce.
      tMinusSeconds = -metRaw;
    }
  }
  return { tetSeconds, metSeconds, tMinusSeconds, liftoffReached };
}

/**
 * The pure clock core: fold `nowMs` into `state`, applying the automatic
 * countdown→liftoff rollover, and return state + display values. Never
 * mutates its input; needs no timers, which is what makes the suites
 * deterministic.
 */
export function advanceClock(state: MissionClockState, nowMs: number): MissionClockTick {
  let next = state;
  let derived = deriveClock(next, nowMs);
  if (next.phase === 'COUNTDOWN' && derived.liftoffReached && next.liftoffAtMs !== null) {
    // Roll to ASCENT with the MET reference pinned to the ACTUAL liftoff
    // instant (planned + completed hold time), so MET continues from 0 and
    // the consumed offset no longer double-counts.
    next = {
      ...next,
      phase: 'ASCENT',
      liftoffAtMs: next.liftoffAtMs + next.holdOffsetS * MS_PER_S,
      holdOffsetS: 0,
      holdStartedAtMs: null,
      phaseBeforeHold: null,
      pendingPhase: null,
    };
    derived = deriveClock(next, nowMs);
  }
  return { ...next, ...derived };
}

// ── formatters ──────────────────────────────────────────────────────────────

const pad = (v: number, len = 2): string => String(v).padStart(len, '0');
const clampSec = (s: number): number => (Number.isFinite(s) ? Math.max(0, Math.floor(s)) : 0);

/** MET → "T+HHH:MM:SS" (3-digit hours, >99 h simply widens; negatives clamp to 0). */
export function formatMet(s: number): string {
  const t = clampSec(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return `T+${pad(h, 3)}:${pad(m)}:${pad(t % 60)}`;
}

/** T- → "T-MM:SS" with TOTAL minutes (may exceed 59 on long holds; negatives clamp). */
export function formatTminus(s: number): string {
  const t = clampSec(s);
  return `T-${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

/** Plain "HHH:MM:SS" wall-of-clock form (TET readout, voice-loop timecodes). */
export function formatClockHMS(s: number): string {
  const t = clampSec(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return `${pad(h, 3)}:${pad(m)}:${pad(t % 60)}`;
}

// ── store (module singleton; twinStore's listener/version pattern) ─────────

export interface MissionClockSnapshot extends MissionClockTick {
  /** Monotonic counter bumped on every published change. */
  version: number;
}

type Listener = (snap: MissionClockSnapshot) => void;

/**
 * A05 MINOR-6: subscriptions are wrapped in unique token objects instead of
 * being stored raw in a Set. Two components subscribing with the *same*
 * function identity (a module-level callback, or the same arrow passed
 * twice) previously collapsed into one Set entry — the first unsubscribe
 * killed the other subscriber's feed. Each `subscribe()` now owns its own
 * token, so identities can repeat and every unsubscription is independent
 * (and idempotent).
 */
interface Subscription {
  readonly fn: Listener;
}

const DRIVER_INTERVAL_MS = 1000;

/**
 * NEW-VLL-3 (the half that IS shippable from the producer alone): `===` is FALSE
 * for two NaNs, so once a non-finite value is published the driver's "did
 * anything change?" gate can never answer yes-and-stop — a corrupt-but-frozen
 * clock republished on all 1 Hz ticks forever: a spurious publish, a fresh
 * snapshot identity, and a re-render of every mission-clock subscriber for a
 * clock that has not moved at all. NaN-aware without the +/-0 pitfall `Object.is`
 * would introduce.
 *
 * NEW-MC-PRODUCER: the actions now reject non-finite input, so a snapshot can no
 * longer carry NaN and this branch is defence-in-depth rather than a live path —
 * it is what keeps a `holdOffsetS`/`liftoffAtMs` widening (or a future
 * state-hydration action) from silently re-opening the republish storm.
 */
function sameNumber(a: number | null, b: number | null): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

/** Field-by-field equality for the driver's "did anything change?" gate. */
function sameTick(a: MissionClockSnapshot, b: MissionClockTick): boolean {
  return (
    sameNumber(a.tetSeconds, b.tetSeconds) &&
    sameNumber(a.metSeconds, b.metSeconds) &&
    sameNumber(a.tMinusSeconds, b.tMinusSeconds) &&
    a.liftoffReached === b.liftoffReached &&
    a.phase === b.phase &&
    a.running === b.running &&
    sameNumber(a.epochMs, b.epochMs) &&
    sameNumber(a.liftoffAtMs, b.liftoffAtMs) &&
    sameNumber(a.countdownFromS, b.countdownFromS) &&
    sameNumber(a.holdOffsetS, b.holdOffsetS) &&
    sameNumber(a.holdStartedAtMs, b.holdStartedAtMs) &&
    a.phaseBeforeHold === b.phaseBeforeHold &&
    a.pendingPhase === b.pendingPhase
  );
}

class MissionClockStore {
  private state: MissionClockState = { ...INITIAL_MISSION_CLOCK_STATE };
  private snap: MissionClockSnapshot;
  private listeners = new Set<Subscription>();
  /** Ref-counted with the listener set (StrictMode double-mount safe). */
  private driver: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.snap = { version: 1, ...advanceClock(this.state, Date.now()) };
  }

  // ── subscription core ─────────────────────────────────────────────────────
  subscribe = (listener: Listener): (() => void) => {
    const sub: Subscription = { fn: listener };
    this.listeners.add(sub);
    this.startDriver();
    let active = true;
    return () => {
      if (!active) return; // idempotent unsubscribe
      active = false;
      this.listeners.delete(sub);
      if (this.listeners.size === 0) this.stopDriver();
    };
  };

  getSnapshot = (): MissionClockSnapshot => this.snap;

  // ── mission actions (each publishes immediately; the driver only keeps
  //    the display values fresh between actions) ─────────────────────────────
  /**
   * Pin the mission epoch (TET reference) and go live in PRELAUNCH.
   * NEW-MC-PRODUCER: a non-finite `epochMs` propagates through the `Math.max`
   * at `deriveClock` and publishes NaN in `tetSeconds` (a `number` field), so
   * it is rejected here — the corrupt value never enters state.
   */
  startMission = (epochMs: number): void => {
    if (!Number.isFinite(epochMs)) {
      devWarn(`startMission ignored: epochMs must be a finite epoch-ms value (got ${epochMs})`);
      return;
    }
    this.commitState({
      ...INITIAL_MISSION_CLOCK_STATE,
      epochMs,
      running: true,
      phase: 'PRELAUNCH',
    });
  };

  /**
   * Arm the terminal count: T- runs down to `plannedLiftoffMs`.
   *
   * M11 MAJOR-2 fix: if the mission epoch is still unset (cold clock —
   * `startMission` was never called), arm it here to `Date.now()`. TET is
   * "time since the mission epoch", and arming a terminal count IS a mission
   * start event; without this the TET readout would sit at 000:00:00 for the
   * whole run. The epoch is only defaulted when null — an epoch set by
   * `startMission` earlier is never overwritten.
   *
   * NEW-MC-PRODUCER: both numeric arguments are validated at this boundary. A
   * non-finite `plannedLiftoffMs` was the whole leak — it made `metRaw` NaN (or
   * +Infinity MET) and `deriveClock` published that through the nullable
   * `tMinusSeconds`, where every consumer had to re-derive finiteness. Zero and
   * negative seconds stay legitimate (the display clamps them), only non-finite
   * input is refused.
   */
  startCountdown = (secondsBeforeLiftoff: number, plannedLiftoffMs: number): void => {
    if (!Number.isFinite(plannedLiftoffMs) || !Number.isFinite(secondsBeforeLiftoff)) {
      devWarn(
        'startCountdown ignored: secondsBeforeLiftoff and plannedLiftoffMs must be finite ' +
          `(got seconds=${secondsBeforeLiftoff}, liftoffAtMs=${plannedLiftoffMs})`,
      );
      return;
    }
    this.commitState({
      ...this.state,
      phase: 'COUNTDOWN',
      running: true,
      epochMs: this.state.epochMs ?? Date.now(),
      countdownFromS: Math.max(0, secondsBeforeLiftoff),
      liftoffAtMs: plannedLiftoffMs,
      holdOffsetS: 0,
      holdStartedAtMs: null,
      phaseBeforeHold: null,
      pendingPhase: null,
    });
  };

  /** Freeze the MET/T- reference (countdown or flight) until resume(). */
  hold = (): void => {
    if (this.state.phase === 'HELD') return; // idempotent
    this.commitState({
      ...this.state,
      phase: 'HELD',
      holdStartedAtMs: Date.now(),
      phaseBeforeHold: this.state.phase,
    });
  };

  /**
   * Fold the open hold into holdOffsetS and restore the pre-hold phase.
   * A05 MAJOR-3: a `pendingPhase` parked by `setPhase` during the hold wins
   * over `phaseBeforeHold` (the sequencer handoff is applied, not clobbered).
   */
  resume = (): void => {
    if (this.state.phase !== 'HELD') return; // no-op outside a hold
    const now = Date.now();
    const heldS =
      this.state.holdStartedAtMs === null
        ? 0
        : Math.max(0, (now - this.state.holdStartedAtMs) / MS_PER_S);
    this.commitState({
      ...this.state,
      phase: this.state.pendingPhase ?? this.state.phaseBeforeHold ?? 'COUNTDOWN',
      holdOffsetS: this.state.holdOffsetS + heldS,
      holdStartedAtMs: null,
      phaseBeforeHold: null,
      pendingPhase: null,
    });
  };

  /**
   * Manual liftoff: pin the MET reference to `nowMs`, clear hold bookkeeping.
   * A05 NIT-13: calling it once the clock is ALREADY post-liftoff (ASCENT /
   * NOMINAL_OPS / LEOP) would silently re-pin the MET reference and rewind
   * flight time — that is a misuse, so the call is a dev-warned no-op.
   * From PRELAUNCH / COUNTDOWN / HELD it remains the manual-abort path
   * (a pending phase handoff parked during a hold is discarded with it).
   * NEW-MC-PRODUCER: `nowMs` is also finiteness-validated — it becomes
   * `liftoffAtMs`, the same corruptible reference as `startCountdown`'s.
   */
  markLiftoff = (nowMs: number = Date.now()): void => {
    const postLiftoff =
      this.state.phase === 'ASCENT' ||
      this.state.phase === 'NOMINAL_OPS' ||
      this.state.phase === 'LEOP';
    if (postLiftoff) {
      devWarn(`markLiftoff ignored: clock already post-liftoff (phase=${this.state.phase})`);
      return;
    }
    if (!Number.isFinite(nowMs)) {
      devWarn(`markLiftoff ignored: nowMs must be a finite epoch-ms value (got ${nowMs})`);
      return;
    }
    this.commitState({
      ...this.state,
      phase: 'ASCENT',
      liftoffAtMs: nowMs,
      holdOffsetS: 0,
      holdStartedAtMs: null,
      phaseBeforeHold: null,
      pendingPhase: null,
      running: true,
    });
  };

  /**
   * Direct phase override (sequencer handoffs: ASCENT→NOMINAL_OPS→LEOP).
   * A05 MAJOR-3: while HELD the override is DEFERRED — parked in
   * `pendingPhase` (latest request wins) and applied by the next `resume()`,
   * so a handoff can never be swallowed by the hold restore.
   * A05 NIT-14: `setPhase('HELD')` bypasses the hold bookkeeping
   * (`holdStartedAtMs`/`phaseBeforeHold`) and would corrupt `resume()` —
   * use `hold()`; the call is a dev-warned no-op.
   */
  setPhase = (phase: MissionPhase): void => {
    if (phase === 'HELD') {
      devWarn("setPhase('HELD') ignored: use hold() so the freeze bookkeeping stays consistent");
      return;
    }
    if (this.state.phase === 'HELD') {
      if (this.state.pendingPhase === phase) return; // already parked
      this.commitState({ ...this.state, pendingPhase: phase });
      return;
    }
    this.commitState({ ...this.state, phase, pendingPhase: null });
  };

  /** Back to the cold PRELAUNCH state (version still monotonically bumps). */
  reset = (): void => {
    this.commitState({ ...INITIAL_MISSION_CLOCK_STATE });
  };

  // ── internals ─────────────────────────────────────────────────────────────
  private commitState(next: MissionClockState): void {
    this.state = next;
    this.publish(advanceClock(next, Date.now()));
  }

  private driverTick = (): void => {
    const next = advanceClock(this.state, Date.now());
    if (sameTick(this.snap, next)) return; // frozen/idle: no re-render churn
    // M6: persist STATE only. Assigning `next` (a full tick with derived
    // fields) leaked the display-derived values into `this.state` forever.
    this.state = stateOnly(next);
    this.publish(next);
  };

  private publish(tick: MissionClockTick): void {
    this.snap = { version: this.snap.version + 1, ...tick };
    // D-50: per-subscriber error isolation (see windowManager.notify).
    for (const s of [...this.listeners]) {
      try {
        s.fn(this.snap);
      } catch (err) {
        console.error('[missionClock] subscriber failed', err);
      }
    }
  }

  private startDriver(): void {
    if (this.driver !== null) return;
    this.driver = setInterval(this.driverTick, DRIVER_INTERVAL_MS);
  }

  private stopDriver(): void {
    if (this.driver !== null) {
      clearInterval(this.driver);
      this.driver = null;
    }
  }
}

export const missionClock = new MissionClockStore();
export type { MissionClockStore };
