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
  /** Seconds since the mission epoch; 0 before startMission. */
  tetSeconds: number;
  /** Mission elapsed time (s); 0 before liftoff; frozen during holds. */
  metSeconds: number;
  /** Countdown remaining (s); null once liftoff has been reached. */
  tMinusSeconds: number | null;
  /** True once the MET reference has passed (T+ territory). */
  liftoffReached: boolean;
}

/** State + derived values at one instant (what the snapshot carries). */
export type MissionClockTick = MissionClockState & MissionClockDerived;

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

/** Field-by-field equality for the driver's "did anything change?" gate. */
function sameTick(a: MissionClockSnapshot, b: MissionClockTick): boolean {
  return (
    a.tetSeconds === b.tetSeconds &&
    a.metSeconds === b.metSeconds &&
    a.tMinusSeconds === b.tMinusSeconds &&
    a.liftoffReached === b.liftoffReached &&
    a.phase === b.phase &&
    a.running === b.running &&
    a.epochMs === b.epochMs &&
    a.liftoffAtMs === b.liftoffAtMs &&
    a.countdownFromS === b.countdownFromS &&
    a.holdOffsetS === b.holdOffsetS &&
    a.holdStartedAtMs === b.holdStartedAtMs &&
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
  /** Pin the mission epoch (TET reference) and go live in PRELAUNCH. */
  startMission = (epochMs: number): void => {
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
   */
  startCountdown = (secondsBeforeLiftoff: number, plannedLiftoffMs: number): void => {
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
    this.state = next;
    this.publish(next);
  };

  private publish(tick: MissionClockTick): void {
    this.snap = { version: this.snap.version + 1, ...tick };
    for (const s of this.listeners) s.fn(this.snap);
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
