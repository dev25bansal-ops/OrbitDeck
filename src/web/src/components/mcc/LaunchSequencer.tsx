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
 * milestones — a video-wall tile with no controls.
 *
 * All sequencing rules live in launchSequence.ts (unit-tested); this file is
 * markup, clock actions and the hold effect only. missionClock.ts is owned by
 * M02 and is never edited here.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Circle, Flag, Pause, Play, RotateCcw, Star } from 'lucide-react';
import { missionClock, type MissionPhase } from '../../state/missionClock';
import { useMissionClock } from '../../hooks/useMissionClock';
import {
  DEFAULT_COUNTDOWN_S,
  DEFAULT_PSLV_SEQUENCE,
  computeSequenceView,
  countdownController,
  formatOffsetLabel,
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

const EMPTY_RELEASED: ReadonlySet<string> = new Set<string>();

/** Milestone id → mission phase applied once the signed clock crosses it. */
const PHASE_CROSSINGS: ReadonlyArray<{ id: string; phase: MissionPhase }> = [
  { id: 'power-positive', phase: 'NOMINAL_OPS' },
  { id: 'telem-nominal', phase: 'LEOP' },
];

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

const MilestoneRow: React.FC<{ row: MilestoneViewRow }> = ({ row }) => {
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
      <span className={`shrink-0 w-14 text-right tabular-nums ${ROW_TEXT[status]}`}>
        {status === 'DONE' ? 'PASS' : status === 'PENDING' ? '—' : `T-${Math.max(0, Math.ceil(deltaS))}s`}
      </span>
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

  // Hold bookkeeping (released ids + crew "keep hold" latch) lives here;
  // missionClock itself is owned by M02 and only driven through its actions.
  const [released, setReleased] = useState<ReadonlySet<string>>(EMPTY_RELEASED);
  const [autoHold, setAutoHold] = useState(true);
  const [ackHoldId, setAckHoldId] = useState<string | null>(null);

  const { shouldHold } = useMemo(
    () => countdownController(tSec ?? Number.NEGATIVE_INFINITY, autoHold, seq, released),
    [tSec, autoHold, seq, released],
  );
  const holdTargetId = shouldHold?.id ?? null;

  // Freeze the clock the instant the controller demands a hold (hold() is
  // idempotent while HELD, so the frozen tSec keeps the banner alive).
  useEffect(() => {
    if (holdTargetId !== null && clock.phase !== 'HELD') missionClock.hold();
  }, [holdTargetId, clock.phase]);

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
  // Each crossing fires setPhase exactly once, tracked in a ref that is
  // cleared when the clock goes cold (RESET) so a re-run re-applies them.
  const phaseAppliedRef = useRef<Set<string>>(new Set<string>());
  useEffect(() => {
    if (tSec === null) {
      phaseAppliedRef.current.clear();
      return;
    }
    for (const { id, phase } of PHASE_CROSSINGS) {
      if (phaseAppliedRef.current.has(id)) continue;
      const m = seq.find((x) => x.id === id);
      if (m !== undefined && tSec >= m.tOffsetS) {
        phaseAppliedRef.current.add(id);
        missionClock.setPhase(phase);
      }
    }
  }, [tSec, seq]);

  const releaseGo = useCallback((id: string) => {
    setReleased((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setAckHoldId(null);
    missionClock.resume();
  }, []);

  const keepHold = useCallback(() => {
    if (holdTargetId !== null) setAckHoldId(holdTargetId);
  }, [holdTargetId]);

  const beginCountdown = useCallback(() => {
    setReleased(EMPTY_RELEASED);
    setAckHoldId(null);
    missionClock.startCountdown(DEFAULT_COUNTDOWN_S, Date.now() + DEFAULT_COUNTDOWN_S * 1000);
  }, []);

  const resetClock = useCallback(() => {
    setReleased(EMPTY_RELEASED);
    setAckHoldId(null);
    missionClock.reset();
  }, []);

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
            <MilestoneRow key={r.milestone.id} row={r} />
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
          onClick={() => setAutoHold((v) => !v)}
          aria-label={`Auto hold ${autoHold ? 'on' : 'off'}`}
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
      <div
        ref={listRef}
        data-testid="milestone-list"
        className="max-h-64 overflow-y-auto rounded border border-mcc-line bg-mcc-void p-1"
        aria-label="Launch sequence milestones"
      >
        <ul className="space-y-1">
          {view.rows.map((r) => (
            <MilestoneRow key={r.milestone.id} row={r} />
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
