/**
 * M07 (2026-09-18): launch/LEOP sequencer — PURE timeline module behind the
 * LaunchSequencer panel. No React, no timers, no runtime missionClock import
 * (only a type-only `MissionPhase` import, erased at compile time): the
 * component feeds this module the signed console time (T- as negative, T+ as
 * positive seconds through liftoff at exactly 0) and gets back render-ready
 * milestone statuses plus the auto-hold verdict, so every sequencing rule is
 * unit-testable without a clock (same discipline as alarmLogic.ts).
 *
 * Semantics:
 *  - tOffsetS: milestone time relative to liftoff. Negative = T- (countdown),
 *    positive = T+ (flight/LEOP), 0 = LIFTOFF.
 *  - Status window: a milestone is DONE once the clock has reached/passed it
 *    (tSec >= tOffsetS). Upcoming milestones within ACTIVE_WINDOW_S seconds
 *    ahead are ACTIVE (cyan flash) — except not-yet-reached HOLD_POINTs,
 *    which surface as HOLDABLE (amber) so the crew sees the upcoming hold.
 *    Everything further out is PENDING.
 *  - countdownController: returns the earliest unreleased HOLD_POINT whose
 *    crossing happened within HOLD_GRACE_S seconds of `tSec` (once the panel
 *    freezes the clock the value stays inside the window; if nobody acts and
 *    the clock sails past, the request lapses). Releases are tracked by the
 *    caller via an immutable ReadonlySet<string> of milestone ids, keeping
 *    the function pure.
 */

// ── types ───────────────────────────────────────────────────────────────────

import type { MissionPhase } from '../../state/missionClock';

export type MilestoneKind = 'GO_NODE' | 'EVENT' | 'HOLD_POINT' | 'RECOGNITION';

export interface Milestone {
  id: string;
  /** Seconds relative to liftoff: negative = T-, positive = T+, 0 = LIFTOFF. */
  tOffsetS: number;
  label: string;
  /** Responsible station callsign (FLIGHT, RANGE, STAGE1, TTC, LEOP, …). */
  owner: string;
  kind: MilestoneKind;
}

export type MilestoneStatus = 'DONE' | 'ACTIVE' | 'PENDING' | 'HOLDABLE';

export interface MilestoneViewRow {
  milestone: Milestone;
  status: MilestoneStatus;
  /** tOffsetS − tSec: positive = seconds until the node, negative = since. */
  deltaS: number;
}

export interface SequenceView {
  /** Chronological rows (input order is normalised by sort). */
  rows: MilestoneViewRow[];
  /** First not-yet-DONE milestone, or null when the whole timeline is past. */
  nextMilestone: Milestone | null;
  /** True once the clock has reached the LAST milestone of the sequence. */
  isTerminalReached: boolean;
}

export interface CountdownControlOutput {
  /** HOLD_POINT demanding a clock freeze right now, or null. */
  shouldHold: Milestone | null;
}

// ── tuning constants ────────────────────────────────────────────────────────

/** How far ahead of a milestone it lights up ACTIVE / HOLDABLE (s). */
export const ACTIVE_WINDOW_S = 30;
/** How long past a HOLD_POINT crossing the auto-hold request stays live (s). */
export const HOLD_GRACE_S = 30;
/** Default terminal count armed by BEGIN COUNTDOWN (s). */
export const DEFAULT_COUNTDOWN_S = 600;

// ── default PSLV-style timeline ─────────────────────────────────────────────

/**
 * Realistic PSLV-DL-class launch + LEOP timeline. Strictly monotonic in
 * tOffsetS (asserted by the suite). The T-60 STAGE 1 PRESSURE NORMAL node is
 * the auto-hold point; LIFTOFF sits at exactly 0, which is where the mission
 * clock rolls T- into T+.
 */
export const DEFAULT_PSLV_SEQUENCE: Milestone[] = [
  { id: 'seq-start', tOffsetS: -600, label: 'SEQUENCER START', owner: 'FLIGHT', kind: 'GO_NODE' },
  { id: 'final-go', tOffsetS: -120, label: 'FINAL GO POLL', owner: 'RANGE', kind: 'GO_NODE' },
  { id: 'hold-s1-pressure', tOffsetS: -60, label: 'STAGE 1 PRESSURE NORMAL', owner: 'STAGE1', kind: 'HOLD_POINT' },
  { id: 'ignition', tOffsetS: -15, label: 'ENGINE IGNITION', owner: 'STAGE1', kind: 'RECOGNITION' },
  { id: 'liftoff', tOffsetS: 0, label: 'LIFTOFF', owner: 'FLIGHT', kind: 'EVENT' },
  { id: 'tower-clear', tOffsetS: 20, label: 'TOWER CLEAR', owner: 'RANGE', kind: 'EVENT' },
  { id: 'pitch-man', tOffsetS: 75, label: 'PITCH MANEUVER', owner: 'GUID', kind: 'EVENT' },
  { id: 's1-burnout', tOffsetS: 152, label: 'STAGE-1 BURNOUT', owner: 'STAGE1', kind: 'EVENT' },
  { id: 's2-ignition', tOffsetS: 157, label: 'STAGE-2 VIKAS IGNITION', owner: 'STAGE2', kind: 'RECOGNITION' },
  { id: 's1-sep', tOffsetS: 165, label: 'STAGE-1 SEPARATION', owner: 'STAGE1', kind: 'EVENT' },
  { id: 's2-burnout', tOffsetS: 512, label: 'STAGE-2 BURNOUT', owner: 'STAGE2', kind: 'EVENT' },
  { id: 's2-sep', tOffsetS: 517, label: 'STAGE-2 SEPARATION', owner: 'STAGE2', kind: 'EVENT' },
  { id: 's3-ignition', tOffsetS: 522, label: 'STAGE-3 SOLID IGNITION', owner: 'STAGE3', kind: 'RECOGNITION' },
  { id: 's3-burnout', tOffsetS: 700, label: 'STAGE-3 BURNOUT', owner: 'STAGE3', kind: 'EVENT' },
  { id: 's3-sep', tOffsetS: 705, label: 'STAGE-3 SEPARATION', owner: 'STAGE3', kind: 'EVENT' },
  { id: 's4-ignition', tOffsetS: 710, label: 'STAGE-4 VIKAS IGNITION', owner: 'STAGE4', kind: 'RECOGNITION' },
  { id: 's4-burnout', tOffsetS: 1200, label: 'STAGE-4 BURNOUT', owner: 'STAGE4', kind: 'EVENT' },
  { id: 'sc-sep', tOffsetS: 1320, label: 'SPACECRAFT SEPARATION', owner: 'FLIGHT', kind: 'EVENT' },
  { id: 'power-positive', tOffsetS: 1800, label: 'POWER POSITIVE', owner: 'POWER', kind: 'EVENT' },
  { id: 'ttc-acq', tOffsetS: 2700, label: 'TT&C ACQUISITION', owner: 'TTC', kind: 'EVENT' },
  { id: 'telem-nominal', tOffsetS: 3600, label: 'TELEMETRY NOMINAL', owner: 'LEOP', kind: 'GO_NODE' },
];

// ── view computation ────────────────────────────────────────────────────────

/**
 * Sort by tOffsetS without mutating the caller's array.
 *
 * Milestones with a non-finite tOffsetS are DROPPED (K3-33). A NaN offset
 * makes the comparator return NaN, which every engine reads as "unordered",
 * so the row lands at an arbitrary index and is then permanently PENDING
 * with a NaN delta — a node that can never be passed and never reported.
 * There is no honest position for such a node, so it is not on the board.
 */
function sortByTime(milestones: Milestone[]): Milestone[] {
  return milestones
    .filter((m) => Number.isFinite(m.tOffsetS))
    .sort((a, b) => a.tOffsetS - b.tOffsetS);
}

/**
 * The explicitly-idle board for a clock that is not reporting (K3-33).
 *
 * Nothing is DONE, the terminal is NOT reached, and every `deltaS` is NaN
 * because the elapsed time is genuinely unknown. This is the one honest
 * rendering of a broken clock: it never claims a node flew.
 */
function idleSequenceView(milestones: Milestone[]): SequenceView {
  const rows = sortByTime(milestones).map((milestone) => ({
    milestone,
    status: 'PENDING' as MilestoneStatus,
    deltaS: Number.NaN,
  }));
  return { rows, nextMilestone: rows[0]?.milestone ?? null, isTerminalReached: false };
}

/**
 * Per-milestone status for console time `tSec` (negative = T-, positive = T+).
 * DONE at/past the node, ACTIVE within ACTIVE_WINDOW_S ahead, HOLDABLE for
 * not-yet-reached HOLD_POINTs in that same window, PENDING beyond it.
 *
 * A non-finite `tSec` is a malformed input, not a time, and is answered with
 * the explicitly-idle board (K3-33). Unguarded, `tSec=+Infinity` made every
 * `deltaS <= 0` comparison true, so the panel rendered the ENTIRE sequence
 * PASS with `isTerminalReached=true` — a plausible-looking GO board built
 * from a clock that was not reporting. This path is live: the panel calls
 * `computeSequenceView(seq, tSec ?? -Infinity)` while the clock is cold.
 */
export function computeSequenceView(milestones: Milestone[], tSec: number): SequenceView {
  if (!Number.isFinite(tSec)) return idleSequenceView(milestones);
  const sorted = sortByTime(milestones);
  const rows: MilestoneViewRow[] = sorted.map((milestone) => {
    const deltaS = milestone.tOffsetS - tSec;
    let status: MilestoneStatus;
    if (deltaS <= 0) status = 'DONE';
    else if (deltaS <= ACTIVE_WINDOW_S)
      status = milestone.kind === 'HOLD_POINT' ? 'HOLDABLE' : 'ACTIVE';
    else status = 'PENDING';
    return { milestone, status, deltaS };
  });
  const nextMilestone = rows.find((r) => r.status !== 'DONE')?.milestone ?? null;
  const last = sorted[sorted.length - 1];
  const isTerminalReached = last !== undefined && tSec >= last.tOffsetS;
  return { rows, nextMilestone, isTerminalReached };
}

// ── auto-hold controller ────────────────────────────────────────────────────

const EMPTY_RELEASED: ReadonlySet<string> = new Set<string>();

/**
 * Pure hold arbiter for the countdown/flight loop: with `autoHoldEnabled`,
 * returns the earliest HOLD_POINT the clock has just crossed (within
 * HOLD_GRACE_S of its tOffsetS) that is not in `released`. The panel calls
 * missionClock.hold() on a non-null verdict and missionClock.resume() plus a
 * released-set insert on RELEASE GO, so a released point never re-triggers.
 */
export function countdownController(
  tSec: number,
  autoHoldEnabled: boolean,
  milestones: Milestone[] = DEFAULT_PSLV_SEQUENCE,
  released: ReadonlySet<string> = EMPTY_RELEASED,
): CountdownControlOutput {
  if (!autoHoldEnabled) return { shouldHold: null };
  // A non-finite clock is a malformed input, not a time (K3-33). Unguarded it
  // produced a NaN/±Infinity `sinceS` and every comparison against that is
  // false, so the auto-hold silently lapsed for a reason no operator could
  // read — a lapsed hold is indistinguishable from a clock that is not
  // reporting at all. State the non-finite verdict explicitly.
  if (!Number.isFinite(tSec)) return { shouldHold: null };
  for (const m of sortByTime(milestones)) {
    if (m.kind !== 'HOLD_POINT' || released.has(m.id)) continue;
    const sinceS = tSec - m.tOffsetS;
    if (sinceS >= 0 && sinceS <= HOLD_GRACE_S) return { shouldHold: m };
  }
  return { shouldHold: null };
}

// ── phase-handoff map (M11 MINOR-1; A05 MINOR-9: exported for assertions) ──

/**
 * Milestone id → mission phase applied once the signed clock crosses it
 * (the LaunchSequencer actuates these via missionClock.setPhase). Exported
 * so the suite can pin that every id exists in DEFAULT_PSLV_SEQUENCE.
 */
export const PHASE_CROSSINGS: ReadonlyArray<{ id: string; phase: MissionPhase }> = [
  { id: 'power-positive', phase: 'NOMINAL_OPS' },
  { id: 'telem-nominal', phase: 'LEOP' },
];

// ── hold coordinator (A05 BLOCKER-1b) ──────────────────────────────────────

/** Immutable snapshot of the released/acked hold bookkeeping. */
export interface HoldStateSnapshot {
  /** HOLD_POINT ids the crew has RELEASE GO'd (never re-hold these). */
  released: ReadonlySet<string>;
  /** HOLD_POINT id whose KEEP HOLD acknowledgement is latched (null = none). */
  ackId: string | null;
}

export interface HoldCoordinator {
  isReleased(id: string): boolean;
  /** Record a RELEASE GO (also clears any latched ack). Idempotent. */
  release(id: string): void;
  isAcked(id: string): boolean;
  /** Latch a KEEP HOLD acknowledgement for `id`. Idempotent. */
  ack(id: string): void;
  /** Current immutable snapshot (stable identity between mutations). */
  getSnapshot(): HoldStateSnapshot;
  /** Notified on every mutation; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Cold bookkeeping (BEGIN COUNTDOWN / RESET). Idempotent. */
  reset(): void;
}

/**
 * Module-singleton hold bookkeeping (A05 BLOCKER-1b). The released set and
 * the crew's KEEP HOLD latch used to live in per-component state, so with
 * the sequencer mounted twice (console panel + video-wall compact tile)
 * RELEASE GO in one instance left the other's unreleased copy silently
 * re-holding the clock. Lifting the truth here means EVERY mounted instance
 * shares one released/ack set; React components bind via useSyncExternalStore
 * on `subscribe`/`getSnapshot`.
 */
export const holdCoordinator: HoldCoordinator = (() => {
  let snap: HoldStateSnapshot = { released: new Set<string>(), ackId: null };
  const listeners = new Set<() => void>();
  const publish = (next: HoldStateSnapshot): void => {
    snap = next;
    for (const l of listeners) l();
  };
  return {
    isReleased: (id) => snap.released.has(id),
    release: (id) => {
      if (snap.released.has(id)) return; // idempotent: no re-notify churn
      const released = new Set(snap.released);
      released.add(id);
      publish({ released, ackId: null });
    },
    isAcked: (id) => snap.ackId === id,
    ack: (id) => {
      if (snap.ackId === id) return;
      publish({ ...snap, ackId: id });
    },
    getSnapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset: () => {
      if (snap.released.size === 0 && snap.ackId === null) return;
      publish({ released: new Set<string>(), ackId: null });
    },
  };
})();

// ── display helper ──────────────────────────────────────────────────────────

/** Milestone stamp in console style: "T-MM:SS" / "T+MM:SS" (total minutes).
 *  M11 NIT-2 fix: the liftoff node (exactly 0) is neither T- nor T+ — it
 *  renders the classic "TLO" stamp instead of the ambiguous "T-00:00". */
export function formatOffsetLabel(tOffsetS: number): string {
  if (Math.floor(Math.abs(tOffsetS)) === 0) return 'TLO';
  const t = Math.floor(Math.abs(tOffsetS));
  const mm = String(Math.floor(t / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  return `${tOffsetS < 0 ? 'T-' : 'T+'}${mm}:${ss}`;
}
