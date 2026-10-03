/**
 * M07 (2026-09-18): LaunchSequencer — PSLV-style launch/LEOP timeline panel.
 *
 * Big hero T-/T+ readout over the INDEPENDENT mission clock (useMissionClock;
 * the 10 Hz physics tick is never touched), a phase chip, and a scrolling
 * milestone board driven by the pure launchSequence module: DONE green check,
 * ACTIVE cyan flash, HOLDABLE amber hold icon, PENDING dim. When the clock
 * crosses an unreleased HOLD_POINT the panel freezes it via missionClock.hold()
 * and raises the auto-hold banner: RELEASE GO records the release and calls
 * missionClock.resume(); KEEP HOLD latches the crew's acknowledgement (banner
 * stops pulsing, clock stays frozen). BEGIN COUNTDOWN arms the terminal count
 * (startCountdown(600, now + 600 s)); RESET returns the clock to PRELAUNCH.
 *
 * compact = true renders only the hero clock, phase chip and the next three
 * milestones — a video-wall tile with no controls AND NO ACTUATION: the
 * auto-hold freeze and the phase-handoff setPhase effects are gated on
 * `!compact` (A05 BLOCKER-1a), because the panel can be mounted several
 * times at once (console + video wall) and only the operator-facing full
 * instance may drive the shared clock. Hold bookkeeping (released ids +
 * crew ack) is likewise lifted out of per-component state into the
 * `holdCoordinator` module singleton (A05 BLOCKER-1b), so every mounted
 * instance shares one truth and RELEASE GO in one can never be silently
 * re-held by another.
 *
 * All sequencing rules live in launchSequence.ts (unit-tested); this file is
 * markup, clock actions and the hold effect only.
 *
 * W54-M6 (2026-09-24): GO/NO-GO poll correlation (audit 2.4) — READ-ONLY
 * wiring of the poll sequencer: when a poll is POLLING and a not-yet-DONE
 * step's station is NO-GO, the row gets an amber cue naming the position
 * (see correlateGoNoGoConflicts, unit-pinned).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Check, Circle, Flag, Pause, Play, RotateCcw, Star } from 'lucide-react';
import { missionClock, type MissionPhase } from '../../state/missionClock';
import { useMissionClock } from '../../hooks/useMissionClock';
import { usePollSequencer } from '../../hooks/usePollSequencer';
import type { PollConsole, PollState } from '../../state/pollSequencer';
import {
  DEFAULT_COUNTDOWN_S,
  DEFAULT_PSLV_SEQUENCE,
  PHASE_CROSSINGS,
  computeSequenceView,
  countdownController,
  formatOffsetLabel,
  holdCoordinator,
  type Milestone,
  type MilestoneKind,
  type MilestoneStatus,
  type MilestoneViewRow,
} from './launchSequence';

export interface LaunchSequencerProps {
  /** Timeline override; defaults to DEFAULT_PSLV_SEQUENCE. */
  sequence?: Milestone[];
  /** Optional wrapper classes (sizing/placement is the integrator's call). */
  className?: string;
  /** Video-wall tile: hero clock + next-3 milestones, no controls. */
  compact?: boolean;
}

// ── chrome maps ─────────────────────────────────────────────────────────────

const PHASE_CHIP: Record<MissionPhase, { label: string; cls: string }> = {
  PRELAUNCH: { label: 'PRE-LAUNCH', cls: 'border-mcc-line text-mcc-dim' },
  COUNTDOWN: { label: 'COUNTDOWN', cls: 'border-mcc-info text-mcc-info' },
  HELD: { label: 'HELD', cls: 'border-mcc-caution text-mcc-caution' },
  ASCENT: { label: 'ASCENT', cls: 'border-mcc-info text-mcc-info' },
  NOMINAL_OPS: { label: 'NOMINAL OPS', cls: 'border-mcc-nominal text-mcc-nominal' },
  LEOP: { label: 'LEOP', cls: 'border-mcc-info text-mcc-info' },
};

const KindIcon: React.FC<{ kind: MilestoneKind; className: string }> = ({ kind, className }) => {
  const C =
    kind === 'GO_NODE' ? Flag : kind === 'HOLD_POINT' ? Pause : kind === 'RECOGNITION' ? Star : Circle;
  return <C className={className} aria-hidden />;
};

const ROW_SHELL: Record<MilestoneStatus, string> = {
  DONE: 'border-mcc-nominal/30 bg-mcc-nominal/5',
  ACTIVE: 'border-mcc-info/60 bg-mcc-info/10 animate-pulse',
  HOLDABLE: 'border-mcc-caution/60 bg-mcc-caution/10 animate-pulse',
  PENDING: 'border-mcc-line bg-mcc-panel2',
};

const ROW_TEXT: Record<MilestoneStatus, string> = {
  DONE: 'text-mcc-nominal',
  ACTIVE: 'text-mcc-info',
  HOLDABLE: 'text-mcc-caution',
  PENDING: 'text-mcc-dim',
};

// ── milestone row ───────────────────────────────────────────────────────────

/** A05 MINOR-8: screen-reader sentence for the row's visual state. */
const ROW_SR_STATUS: Record<MilestoneStatus, string> = {
  DONE: 'complete',
  ACTIVE: 'active, approaching',
  HOLDABLE: 'hold point approaching',
  PENDING: 'pending',
};

// ── W54-M6: GO/NO-GO poll correlation (audit 2.4 enhancement) ───────────────

/**
 * One correlation cue: a not-yet-DONE sequencer step whose owning station is
 * NO-GO in the active GO/NO-GO poll. The panel renders an amber pulse dot
 * with a tooltip naming the conflicting position.
 */
export interface GoNoGoConflict {
  /** Milestone id (rows are keyed by it). */
  milestoneId: string;
  /** Human position label — "CALLSIGN (Role)" — for the tooltip. */
  position: string;
}

/**
 * Pure derivation (W54-M6): which of the board's rows conflict with a NO-GO
 * answer in the live poll. Read-only wiring — the sequencer never actuates
 * the poll. Rules:
 * - Only while the poll is POLLING. IDLE / COMPLETE / ABORTED → [] (COMPLETE
 *   means every NO-GO was cleared; the panel's own banner covers the hold).
 * - A row conflicts when its milestone.owner matches (case-insensitively)
 *   the NO-GO console's id OR callsign. K3-31 measured this against the two
 *   shipped rosters (`DEFAULT_PSLV_SEQUENCE` × `DEFAULT_POLL_CONSOLES`, the
 *   six `CONSOLE_POSITIONS` seats lower-cased): exactly 2 of the 10 owner
 *   strings have a seat — FLIGHT (id `flight`, 3 rows) and TTC (id `ttc`,
 *   1 row) — so 4 of the 21 rows are cueable. The other 8 owners (RANGE,
 *   STAGE1-4, GUID, POWER, LEOP) are disjoint BY DESIGN, not a missed match:
 *   the poll never canvasses those stations, so they have no NO-GO answer to
 *   conflict with. Do NOT "repair" this with an owner→console lookup table —
 *   it would assert a correlation the round never asked about. The overlap is
 *   pinned against the real roster (not a 2-entry test fixture) by
 *   `correlateGoNoGoConflicts` on production consoles below, so a rename on
 *   either side fails a test instead of silently shrinking the cueable set.
 * - DONE rows are excluded: the cue is about steps still ahead.
 */
export function correlateGoNoGoConflicts(
  rows: readonly MilestoneViewRow[],
  poll: Pick<PollState, 'phase' | 'consoles' | 'responses'>,
): GoNoGoConflict[] {
  if (poll.phase !== 'POLLING') return [];
  const nogo = poll.consoles.filter((c) => poll.responses[c.id] === 'NOGO');
  if (nogo.length === 0) return [];
  const byOwner = new Map<string, PollConsole>();
  for (const c of nogo) {
    byOwner.set(c.id.toUpperCase(), c);
    byOwner.set(c.callsign.toUpperCase(), c);
  }
  const conflicts: GoNoGoConflict[] = [];
  for (const row of rows) {
    if (row.status === 'DONE') continue;
    const c = byOwner.get(row.milestone.owner.toUpperCase());
    if (c === undefined) continue;
    conflicts.push({ milestoneId: row.milestone.id, position: `${c.callsign} (${c.role})` });
  }
  return conflicts;
}

const MilestoneRow: React.FC<{ row: MilestoneViewRow; conflict?: GoNoGoConflict }> = ({
  row,
  conflict,
}) => {
  const { milestone: m, status, deltaS } = row;
  const isActive = status === 'ACTIVE' || status === 'HOLDABLE';
  return (
    <li
      data-testid={`milestone-row-${m.id}`}
      data-active={isActive ? 'true' : undefined}
      className={`flex items-center gap-2 px-2 py-1 rounded border text-[10px] font-mono ${ROW_SHELL[status]}`}
    >
      {status === 'DONE' ? (
        <Check className="w-3 h-3 shrink-0 text-mcc-nominal" aria-hidden />
      ) : (
        <KindIcon kind={m.kind} className={`w-3 h-3 shrink-0 ${ROW_TEXT[status]}`} />
      )}
      <span className={`w-16 shrink-0 tabular-nums ${ROW_TEXT[status]}`}>
        {formatOffsetLabel(m.tOffsetS)}
      </span>
      <span
        className={`flex-1 truncate ${status === 'DONE' ? 'text-mcc-dim line-through' : 'text-mcc-text'}`}
        title={m.label}
      >
        {m.label}
      </span>
      <span className="shrink-0 uppercase text-mcc-dim">{m.owner}</span>
      {/* W54-M6: amber correlation cue when this step's station is NO-GO. */}
      {conflict && (
        <span
          data-testid={`milestone-conflict-${m.id}`}
          title={`GO/NO-GO conflict — ${conflict.position} is NO-GO`}
          className="w-1.5 h-1.5 rounded-full shrink-0 bg-mcc-caution animate-pulse"
          aria-hidden="true"
        />
      )}
      <span className={`shrink-0 w-14 text-right tabular-nums ${ROW_TEXT[status]}`}>
        {status === 'DONE' ? 'PASS' : status === 'PENDING' ? '—' : `T-${Math.max(0, Math.ceil(deltaS))}s`}
      </span>
      {/* A05 MINOR-8: the row's state is carried by colour + icon only —
          spell it out for assistive tech. */}
      <span data-testid={`milestone-status-${m.id}`} className="sr-only">
        {`Status: ${ROW_SR_STATUS[status]}.`}
      </span>
      {conflict && (
        <span data-testid={`milestone-conflict-sr-${m.id}`} className="sr-only">
          {`GO/NO-GO conflict: ${conflict.position} is NO-GO.`}
        </span>
      )}
    </li>
  );
};

// ── panel ───────────────────────────────────────────────────────────────────

export const LaunchSequencer: React.FC<LaunchSequencerProps> = ({
  sequence,
  className = '',
  compact = false,
}) => {
  const clock = useMissionClock();
  const seq = useMemo(() => sequence ?? DEFAULT_PSLV_SEQUENCE, [sequence]);

  // Signed console time: negative through the count, MET once liftoff is in.
  // Null = cold (no countdown armed, no liftoff reference) → sequencer idle.
  const tSec = clock.liftoffReached
    ? clock.metSeconds
    : clock.tMinusSeconds !== null
      ? -clock.tMinusSeconds
      : null;

  const view = useMemo(
    () => computeSequenceView(seq, tSec ?? Number.NEGATIVE_INFINITY),
    [seq, tSec],
  );

  // W54-M6: GO/NO-GO correlation — read-only wiring of the poll sequencer
  // (audit 2.4). Conflicts are pure-derivation (correlateGoNoGoConflicts)
  // over the rendered rows; the sequencer never actuates the poll.
  const poll = usePollSequencer();
  const conflicts = useMemo(
    () => correlateGoNoGoConflicts(view.rows, poll),
    [view.rows, poll],
  );
  const conflictById = useMemo(
    () => new Map(conflicts.map((c) => [c.milestoneId, c] as const)),
    [conflicts],
  );

  // A05 BLOCKER-1b: released ids + the crew "keep hold" latch live in the
  // holdCoordinator module singleton (shared by every mounted instance),
  // bound here through useSyncExternalStore; only `autoHold` stays local
  // because it is a control of the full (operator-facing) panel.
  const holdState = useSyncExternalStore(
    holdCoordinator.subscribe,
    holdCoordinator.getSnapshot,
    holdCoordinator.getSnapshot,
  );
  const released = holdState.released;
  const ackHoldId = holdState.ackId;
  const [autoHold, setAutoHold] = useState(true);

  const { shouldHold } = useMemo(
    () => countdownController(tSec ?? Number.NEGATIVE_INFINITY, autoHold, seq, released),
    [tSec, autoHold, seq, released],
  );
  const holdTargetId = shouldHold?.id ?? null;

  // Freeze the clock the instant the controller demands a hold (hold() is
  // idempotent while HELD, so the frozen tSec keeps the banner alive).
  // A05 BLOCKER-1a: compact tiles are DISPLAY-ONLY — without this gate the
  // video-wall instance re-held the clock right after RELEASE GO resumed it.
  useEffect(() => {
    if (compact) return;
    if (holdTargetId !== null && clock.phase !== 'HELD') missionClock.hold();
  }, [compact, holdTargetId, clock.phase]);

  // ── M11 MINOR-1: post-liftoff phase handoffs on milestone crossings ──────
  // The clock auto-rolls COUNTDOWN→ASCENT at liftoff; the later phases are
  // driven from here. Chronological mapping over DEFAULT_PSLV_SEQUENCE:
  //   power-positive (T+1800) → NOMINAL_OPS — vehicle is past the critical
  //     ascent/stage events and flying on its own power;
  //   telem-nominal (T+3600) → LEOP — the final GO_NODE, early-orbit ops
  //     confirmed nominal.
  // (SPACECRAFT SEPARATION at T+1320 was the alternative LEOP trigger, but
  // it precedes power-positive, so using it would walk LEOP→NOMINAL_OPS
  // backwards; telem-nominal is the chronologically sensible anchor.)
  // Each crossing fires setPhase at most once PER MOUNT — the ref is
  // per-instance, so a remount mid-mission re-applies the crossings already
  // behind us (K3-32, 2026-10-02, measured not assumed). That remount is
  // reachable without a code change: MccWorkspace's wmMode ternary unmounts the
  // whole docked rail, full panel included, on DOCKED → WINDOW MANAGER.
  // Re-applying is END-STATE IDEMPOTENT here for two reasons, and both are load
  // bearing if either side changes:
  //   1. the loop walks PHASE_CROSSINGS in declared order, which for
  //      DEFAULT_PSLV_SEQUENCE is also chronological (power-positive T+1800 →
  //      NOMINAL_OPS, then telem-nominal T+3600 → LEOP), so a mid-mission
  //      remount lands on exactly the phase a continuous run had reached;
  //   2. setPhase has ONE production caller — this effect (grep: no other
  //      `missionClock.setPhase(` outside this file and the suites), so a
  //      re-assert can never clobber a phase some other module owned.
  // Pinned by the remount tests. CAVEAT: `sequence` is an override prop that no
  // production caller passes today. If someone orders the two crossing ids the
  // other way round, reason 1 dies (declared ≠ chronological) and a remount can
  // settle on the earlier-declared phase; sort the crossings by tOffsetS before
  // applying in that case.
  // The ref is cleared when the clock goes cold (RESET / BEGIN COUNTDOWN from
  // cold), so a re-run of the same mount re-applies them from scratch.
  // A05 BLOCKER-1a: compact never actuates. A05 MAJOR-3a: while the clock
  // is HELD the crossing is SKIPPED WITHOUT consuming the ref — applying
  // (or deferring) it now would let `resume()` restore the pre-hold phase
  // after the handoff, losing it for good. The next post-resume render
  // re-attempts it (clock.phase is in the deps).
  const phaseAppliedRef = useRef<Set<string>>(new Set<string>());
  useEffect(() => {
    if (compact) return;
    if (tSec === null) {
      phaseAppliedRef.current.clear();
      return;
    }
    if (clock.phase === 'HELD') return; // deferred; retried after resume
    for (const { id, phase } of PHASE_CROSSINGS) {
      if (phaseAppliedRef.current.has(id)) continue;
      const m = seq.find((x) => x.id === id);
      if (m !== undefined && tSec >= m.tOffsetS) {
        phaseAppliedRef.current.add(id);
        missionClock.setPhase(phase);
      }
    }
  }, [compact, tSec, seq, clock.phase]);

  const releaseGo = useCallback((id: string) => {
    holdCoordinator.release(id);
    missionClock.resume();
  }, []);

  const keepHold = useCallback(() => {
    if (holdTargetId !== null) holdCoordinator.ack(holdTargetId);
  }, [holdTargetId]);

  const beginCountdown = useCallback(() => {
    holdCoordinator.reset();
    missionClock.startCountdown(DEFAULT_COUNTDOWN_S, Date.now() + DEFAULT_COUNTDOWN_S * 1000);
  }, []);

  const resetClock = useCallback(() => {
    holdCoordinator.reset();
    missionClock.reset();
  }, []);

  // A05 MAJOR-2: switching AUTO HOLD OFF while the sequencer's hold is open
  // would strand the clock in HELD with no banner/controls to escape. On
  // that transition the hold is discharged: the current target is released
  // in the coordinator (so re-arming AUTO HOLD inside the grace window does
  // not instantly re-hold it) and the clock resumes.
  const toggleAutoHold = useCallback(() => {
    if (autoHold && clock.phase === 'HELD') {
      if (holdTargetId !== null) holdCoordinator.release(holdTargetId);
      missionClock.resume();
    }
    setAutoHold((v) => !v);
  }, [autoHold, clock.phase, holdTargetId]);

  // Keep the live node in view on the scrolling board.
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (compact || holdTargetId !== null) return;
    const el = listRef.current?.querySelector('[data-active="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [compact, holdTargetId, view.rows]);

  const chip = PHASE_CHIP[clock.phase];
  const heroText = tSec === null ? 'T- --:--' : clock.tMinusDisplay ?? clock.metDisplay;
  const heroCls =
    clock.phase === 'HELD'
      ? 'text-mcc-caution'
      : clock.liftoffReached
        ? 'text-mcc-info'
        : 'text-mcc-text';
  const upcoming = view.rows.filter((r) => r.status !== 'DONE');

  const hero = (
    <div className="flex items-center justify-between gap-2">
      <div className="flex flex-col gap-0.5 min-w-0">
        <span className="mcc-label">
          {compact ? 'LAUNCH SEQ' : 'PSLV LAUNCH / LEOP SEQUENCE'}
        </span>
        <span
          data-testid="hero-clock"
          aria-label="Mission clock"
          // A05 NIT-12: a 1 Hz ticking readout must NOT be an aria-live
          // region (screen readers would narrate every second). Hold
          // transitions are announced by the AUTO HOLD banner (role=alert)
          // and the phase chip's change on the next focus, not by the clock.
          aria-live="off"
          className={`mcc-readout text-3xl md:text-4xl font-bold tracking-tight leading-none ${heroCls}`}
        >
          {heroText}
        </span>
      </div>
      <span
        data-testid="phase-chip"
        className={`shrink-0 px-2 py-1 rounded border text-[10px] font-mono font-bold tracking-widest ${chip.cls} ${clock.phase === 'HELD' ? 'animate-pulse' : ''}`}
      >
        {chip.label}
      </span>
    </div>
  );

  if (compact) {
    // Video-wall tile: hero + next three nodes only.
    return (
      <section
        data-testid="launch-sequencer-compact"
        aria-label="Launch sequencer (compact)"
        className={`flex flex-col gap-2 p-2 rounded-lg mcc-panel font-mono ${className}`}
      >
        {hero}
        <ul data-testid="compact-milestones" className="space-y-1 overflow-hidden">
          {upcoming.slice(0, 3).map((r) => (
            <MilestoneRow
              key={r.milestone.id}
              row={r}
              conflict={conflictById.get(r.milestone.id)}
            />
          ))}
          {upcoming.length === 0 && (
            <li className="px-2 py-1 text-[10px] text-mcc-nominal tracking-widest">
              SEQUENCE COMPLETE
            </li>
          )}
        </ul>
      </section>
    );
  }

  return (
    <section
      data-testid="launch-sequencer"
      aria-label="Launch and LEOP sequencer"
      className={`flex flex-col gap-2 p-2 rounded-lg mcc-panel font-mono ${className}`}
    >
      {hero}

      {/* Control row */}
      <div className="flex items-stretch gap-1.5">
        <button
          type="button"
          data-testid="begin-countdown-btn"
          onClick={beginCountdown}
          disabled={tSec !== null}
          aria-label="Begin 600-second terminal count"
          className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded border text-[10px] font-bold tracking-widest transition-colors ${
            tSec === null
              ? 'border-mcc-info bg-mcc-info/10 text-mcc-info hover:bg-mcc-info/20'
              : 'border-mcc-line bg-mcc-panel2 text-mcc-dim cursor-default'
          }`}
        >
          <Play className="w-3 h-3" aria-hidden />
          BEGIN COUNTDOWN
        </button>
        <button
          type="button"
          data-testid="auto-hold-toggle"
          onClick={toggleAutoHold}
          aria-label={`Auto hold ${autoHold ? 'on' : 'off'}`}
          // A05 NIT-11: expose the toggle's pressed state to AT.
          aria-pressed={autoHold}
          title="Auto-hold at HOLD_POINT nodes"
          className={`px-2 py-1.5 rounded border text-[10px] font-bold tracking-widest transition-colors ${
            autoHold
              ? 'border-mcc-caution/60 bg-mcc-caution/10 text-mcc-caution'
              : 'border-mcc-line bg-mcc-panel2 text-mcc-dim'
          }`}
        >
          AUTO HOLD {autoHold ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          data-testid="reset-btn"
          onClick={resetClock}
          aria-label="Reset mission clock"
          className="px-2.5 py-1.5 rounded border border-mcc-line bg-mcc-panel2 text-mcc-dim hover:text-mcc-text hover:bg-mcc-panel transition-colors"
        >
          <RotateCcw className="w-3 h-3" aria-hidden />
        </button>
      </div>

      {/* Auto-hold banner */}
      {shouldHold !== null && (
        <div
          data-testid="auto-hold-banner"
          role="alert"
          className={`flex flex-col gap-1.5 p-2 rounded border border-mcc-caution bg-mcc-caution/10 ${
            ackHoldId === shouldHold.id ? '' : 'animate-pulse'
          }`}
        >
          <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-mcc-caution">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              AUTO HOLD — {shouldHold.label} @ {formatOffsetLabel(shouldHold.tOffsetS)} [
              {shouldHold.owner}]
            </span>
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              data-testid="release-go-btn"
              onClick={() => releaseGo(shouldHold.id)}
              aria-label={`Release GO for ${shouldHold.label}`}
              className="flex-1 px-2 py-1 rounded border border-mcc-nominal bg-mcc-nominal/10 text-mcc-nominal text-[10px] font-bold tracking-widest hover:bg-mcc-nominal/20 transition-colors"
            >
              RELEASE GO
            </button>
            <button
              type="button"
              data-testid="keep-hold-btn"
              onClick={keepHold}
              aria-label={`Keep hold at ${shouldHold.label}`}
              className="flex-1 px-2 py-1 rounded border border-mcc-caution bg-mcc-caution/10 text-mcc-caution text-[10px] font-bold tracking-widest hover:bg-mcc-caution/20 transition-colors"
            >
              {ackHoldId === shouldHold.id ? 'HOLD LATCHED' : 'KEEP HOLD'}
            </button>
          </div>
        </div>
      )}

      {/* Milestone board */}
      {/* A05 MINOR-7: the board scrolls — make the container keyboard
          reachable (tabIndex) and expose it as a landmark region. */}
      <div
        ref={listRef}
        data-testid="milestone-list"
        tabIndex={0}
        role="region"
        className="max-h-64 overflow-y-auto rounded border border-mcc-line bg-mcc-void p-1"
        aria-label="Launch sequence milestones"
      >
        <ul className="space-y-1">
          {view.rows.map((r) => (
            <MilestoneRow
              key={r.milestone.id}
              row={r}
              conflict={conflictById.get(r.milestone.id)}
            />
          ))}
        </ul>
      </div>

      {/* Footer: next node / terminal state */}
      <div className="flex items-center justify-between text-[10px] font-mono">
        <span className="mcc-label truncate">
          {view.nextMilestone
            ? `NEXT: ${view.nextMilestone.label} @ ${formatOffsetLabel(view.nextMilestone.tOffsetS)} [${view.nextMilestone.owner}]`
            : 'ALL NODES COMPLETE'}
        </span>
        {view.isTerminalReached && tSec !== null && (
          <span data-testid="terminal-flag" className="shrink-0 text-mcc-nominal font-bold tracking-widest">
            SEQUENCE COMPLETE
          </span>
        )}
      </div>
    </section>
  );
};

export default LaunchSequencer;
