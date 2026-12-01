/**
 * M06 (2026-09-18): GoNoGoPoll — the flight-director status-poll display.
 *
 * Vertical console roster; each row shows callsign, role, and a big status
 * chip (GO green filled / NOGO red filled / STANDBY amber outline / PENDING
 * dim outline). The row currently being polled is highlighted while the
 * simulated poll runs (a setTimeout chained to each console's absolute seeded
 * deadline — the script lives in state/pollSequencer). Any outstanding
 * NOGO throws up a flashing red banner and holds the round; clicking a row
 * cycles its answer GO→NOGO→STANDBY so a human FLIGHT can override the sim.
 *
 * The roster is injected via the `consoles` prop (defaults to
 * DEFAULT_POLL_CONSOLES, derived from the single consolePositions roster —
 * M11 NIT-3 fix: one source of truth for the six flight consoles).
 */
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { Play, Square } from 'lucide-react';
import { usePollSequencer } from '../../hooks/usePollSequencer';
import {
  pollSequencer,
  consoleDeadlineMs,
  seededConsoleDraws,
  isAllGo,
  isAnswered,
  type PollConsole,
  type PollResponse,
} from '../../state/pollSequencer';
// W59: the default roster moved to `defaultPollConsoles.ts` so this component
// module exports only components (Fast Refresh stays a hot patch). Re-exported
// here because `GoNoGoPoll.test.tsx` and `LaunchSequencer.test.tsx` both import
// DEFAULT_POLL_CONSOLES from './GoNoGoPoll'.
import { DEFAULT_POLL_CONSOLES } from './defaultPollConsoles';
export { DEFAULT_POLL_CONSOLES } from './defaultPollConsoles';

/** Fallback re-check cadence while parked on a NOGO hold. */
const DRIVER_INTERVAL_MS = 200;

/** Manual-override cycle: click a row GO → NOGO → STANDBY → GO. */
const CYCLE: PollResponse[] = ['GO', 'NOGO', 'STANDBY'];
const nextCycleAnswer = (current: PollResponse): PollResponse => {
  const i = CYCLE.indexOf(current);
  return i < 0 ? 'GO' : CYCLE[(i + 1) % CYCLE.length];
};

const chipClass = (r: PollResponse): string => {
  switch (r) {
    case 'GO':
      return 'bg-mcc-nominal border-mcc-nominal text-mcc-void';
    case 'NOGO':
      return 'bg-mcc-critical border-mcc-critical text-mcc-void';
    case 'STANDBY':
      return 'bg-transparent border-mcc-caution text-mcc-caution';
    default:
      return 'bg-transparent border-mcc-line text-mcc-dim';
  }
};

export interface GoNoGoPollProps {
  /** Round label shown in the header ("STATUS POLL — {label}"). */
  label?: string;
  /** Roster override; defaults to DEFAULT_POLL_CONSOLES. */
  consoles?: PollConsole[];
  /** Fired once per round when it rolls to COMPLETE (ok = all GO/STANDBY). */
  onRoundComplete?: (ok: boolean) => void;
  /** Optional wrapper classes (placement is the integrator's call). */
  className?: string;
}

export const GoNoGoPoll: React.FC<GoNoGoPollProps> = ({
  label = 'SEQUENCE',
  consoles,
  onRoundComplete,
  className = '',
}) => {
  const snap = usePollSequencer();
  const roster = consoles ?? DEFAULT_POLL_CONSOLES;

  // Show the live round's roster once a round exists; the prop roster while
  // idle (so the panel previews what the next BEGIN POLL will canvass).
  const activeConsoles =
    snap.phase !== 'IDLE' && snap.consoles.length > 0 ? snap.consoles : roster;

  const polling = snap.phase === 'POLLING';
  const doneCount = activeConsoles.filter((c) => isAnswered(snap.responses[c.id])).length;
  const currentId = polling ? snap.consoles[snap.currentIndex]?.id ?? null : null;
  const nogoCallsigns = polling
    ? activeConsoles.filter((c) => snap.responses[c.id] === 'NOGO').map((c) => c.callsign)
    : [];

  // Simulated-poll driver: only alive while POLLING. Each scheduling is a
  // single setTimeout chained to the CURRENT console's ABSOLUTE seeded
  // deadline (startedAtMs + cumulative draws — A04 m4), so the driver fires
  // once per answer instead of polling 5×/s. The chain is SELF-PERPETUATING:
  // when a timer fires it drives one autoRespondNext, re-reads the store, and
  // — while the round is still POLLING — computes the next target from that
  // fresh snapshot and arms the next timeout itself. It therefore keeps pace
  // with the seeded timeline even when React effect flushes are deferred
  // (e.g. one bulk fake-timer advance in tests). The effect below only arms
  // the FIRST timer of a POLLING round and clears the outstanding one on
  // cleanup; it deliberately does not re-arm on every snapshot change — the
  // chain owns that, sharing the timer id with the effect through a ref.
  // While parked on a NOGO hold the current console is no longer PENDING, so
  // each step schedules a short re-check at DRIVER_INTERVAL_MS and the chain
  // keeps re-checking until a human clears the hold. Deadlines are absolute,
  // so a wake only quantises *observation*, never the round's timeline, and
  // a no-op autoRespondNext publishes nothing (no spurious re-renders).
  const driverTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!polling) return;

    const arm = (): void => {
      const s = pollSequencer.getSnapshot();
      if (s.phase !== 'POLLING') {
        driverTimer.current = null;
        return;
      }
      const i = s.currentIndex;
      const target = s.consoles[i];
      let delay: number;
      if (target && s.responses[target.id] === 'PENDING') {
        const draws = seededConsoleDraws(s.roundId, s.consoles.length);
        delay = Math.max(1, consoleDeadlineMs(s.startedAtMs, draws, i) - Date.now());
      } else {
        delay = DRIVER_INTERVAL_MS;
      }
      driverTimer.current = window.setTimeout(() => {
        pollSequencer.autoRespondNext();
        arm(); // self-chain from the post-answer snapshot
      }, delay);
    };

    arm();
    return () => {
      if (driverTimer.current !== null) {
        window.clearTimeout(driverTimer.current);
        driverTimer.current = null;
      }
    };
  }, [polling]);

  // Round-complete edge (A04 m5; NEW-GNG-1): fire the callback AT MOST ONCE
  // per round, keyed by the round's IDENTITY — roundId alone is not one. It is
  // the mulberry32 SEED, and resetPoll() deliberately restarts it (see
  // pollSequencer K1-17) so a reset re-run replays the identical scripted
  // timeline: the next round is roundId 1 again, its key is already spent, and
  // the poll would complete on screen while onRoundComplete stayed silent.
  // startedAtMs is stamped afresh by every startPoll (the A04 m4 deadline
  // anchor), so the pair cannot repeat across a reset. Still a ref-guard, not a
  // phase-edge: re-renders inside COMPLETE (or a callback identity change) can
  // never double-fire, and a window mounted after the roll still reports once.
  const firedForRoundKey = useRef<string | null>(null);
  useEffect(() => {
    if (snap.phase !== 'COMPLETE') return;
    const roundKey = `${snap.roundId}:${snap.startedAtMs}`;
    if (firedForRoundKey.current === roundKey) return;
    firedForRoundKey.current = roundKey;
    onRoundComplete?.(isAllGo(snap));
  }, [snap, onRoundComplete]);

  const begin = useCallback(() => {
    pollSequencer.startPoll(roster, label);
  }, [roster, label]);

  const stop = useCallback(() => {
    pollSequencer.abortPoll();
  }, []);

  const cycleRow = useCallback(
    (consoleId: string, current: PollResponse | undefined) => {
      pollSequencer.respond(consoleId, nextCycleAnswer(current ?? 'PENDING'));
    },
    [],
  );

  const phaseTag = useMemo(() => {
    switch (snap.phase) {
      case 'POLLING':
        return { text: 'POLLING', cls: 'text-mcc-info border-mcc-info/50' };
      case 'COMPLETE': {
        // The green ALL GO chip is a claim about the WHOLE board, so it is
        // reserved for a board where every console really answered GO. `isAllGo`
        // deliberately counts STANDBY as answered — that is the round-progression
        // rule and it is unchanged — but a board with an outstanding STANDBY is
        // COMPLETE, not all-GO, and an empty roster (vacuously "all answered") is
        // not an all-GO board either. Saying ALL GO in those states put the green
        // nominal label beside an amber STANDBY chip, or beside zero consoles.
        const everyGo =
          snap.consoles.length > 0 &&
          snap.consoles.every((c) => snap.responses[c.id] === 'GO');
        // HONESTY: the answers are produced by the seeded simulator, so the
        // aggregate is qualified as SIMULATED. A screenshot or AAR capture of a
        // green ALL GO must never read as a real flight poll.
        return everyGo
          ? { text: 'ALL GO · SIMULATED', cls: 'text-mcc-nominal border-mcc-nominal/50' }
          : { text: 'COMPLETE · SIMULATED', cls: 'text-mcc-info border-mcc-info/50' };
      }
      case 'ABORTED':
        return { text: 'ABORTED', cls: 'text-mcc-critical border-mcc-critical/50' };
      default:
        return { text: 'STANDBY', cls: 'text-mcc-dim border-mcc-line' };
    }
  }, [snap]);

  return (
    <section
      data-testid="gonogo-poll"
      aria-label="Go/No-Go status poll"
      className={`flex flex-col gap-2 p-2 border border-mcc-line bg-mcc-panel font-mono ${className}`}
    >
      {/* Header: title + rehearsal disclosure + round progress + phase tag */}
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <h3 className="text-[11px] font-bold tracking-widest text-mcc-text uppercase truncate">
            Status Poll — {snap.phase !== 'IDLE' ? snap.roundLabel : label}
          </h3>
          {/* HONESTY: the answers come from the seeded simulator, not crew.
              Without this marker a screenshot of per-console GO chips read as a
              real flight poll. Kept compact (short token, no prose) for the
              375 px surface; present in every phase. */}
          <span
            data-testid="poll-rehearsal"
            title="Simulated poll — answers are rehearsed, not crew responses"
            aria-label="Rehearsal: poll is simulated, not crew responses"
            className="shrink-0 px-1 py-0.5 rounded border border-mcc-caution/60 bg-mcc-caution/10 text-mcc-caution text-[9px] font-bold tracking-widest"
          >
            REHEARSAL
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* A04 m6: progress is a live status; the phase chip announces. */}
          <span
            data-testid="poll-progress"
            role="status"
            className="text-[10px] text-mcc-dim tabular-nums"
            aria-label={`${doneCount} of ${activeConsoles.length} consoles responded`}
          >
            {doneCount}/{activeConsoles.length}
          </span>
          <span
            data-testid="poll-phase"
            aria-live="polite"
            className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-widest ${phaseTag.cls}`}
          >
            {phaseTag.text}
          </span>
        </div>
      </header>

      {/* NOGO hold banner */}
      {nogoCallsigns.length > 0 && (
        <div
          data-testid="poll-nogo-banner"
          role="alert"
          className="px-2 py-1 rounded border border-mcc-critical bg-mcc-critical/20 text-mcc-critical text-[10px] font-bold tracking-widest animate-pulse motion-reduce:animate-none"
        >
          NOGO — {nogoCallsigns.join(' / ')} — POLL HELD
        </div>
      )}

      {/* Console roster */}
      <ul className="flex flex-col gap-1" aria-label="Console roster">
        {activeConsoles.map((c) => {
          const r = snap.responses[c.id] ?? 'PENDING';
          const isCurrent = c.id === currentId;
          return (
            <li key={c.id}>
              <button
                type="button"
                data-testid={`poll-row-${c.id}`}
                disabled={!polling}
                onClick={() => cycleRow(c.id, r)}
                aria-current={isCurrent ? 'step' : undefined}
                title={polling ? 'Click to cycle GO → NOGO → STANDBY (manual override)' : undefined}
                className={`w-full flex items-center gap-2 px-2 py-1.5 rounded border text-left transition-colors ${
                  isCurrent
                    ? 'border-mcc-info bg-mcc-info/10 ring-1 ring-mcc-info/40'
                    : 'border-mcc-line bg-mcc-panel2'
                } ${polling ? 'hover:bg-mcc-void cursor-pointer' : 'cursor-default opacity-90'}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    isCurrent ? 'bg-mcc-info animate-pulse motion-reduce:animate-none' : 'bg-mcc-line'
                  }`}
                  aria-hidden="true"
                />
                <span className="w-16 shrink-0 text-[11px] font-bold tracking-widest text-mcc-text">
                  {c.callsign}
                </span>
                <span className="flex-1 min-w-0 truncate text-[9px] text-mcc-dim uppercase">
                  {c.role}
                </span>
                <span
                  data-testid={`poll-chip-${c.id}`}
                  className={`shrink-0 px-2 py-1 rounded border text-[10px] font-bold tracking-widest min-w-[64px] text-center transition-colors ${chipClass(r)}`}
                >
                  {r}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {/* Controls */}
      <div className="flex items-stretch gap-1.5">
        <button
          type="button"
          data-testid="poll-begin-btn"
          onClick={begin}
          disabled={polling}
          className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded border text-[10px] font-bold tracking-widest transition-colors ${
            polling
              ? 'border-mcc-line bg-mcc-panel2 text-mcc-dim cursor-default'
              : 'border-mcc-nominal/60 bg-mcc-nominal/10 text-mcc-nominal hover:bg-mcc-nominal/20'
          }`}
        >
          <Play className="w-3 h-3" aria-hidden="true" />
          BEGIN POLL
        </button>
        <button
          type="button"
          data-testid="poll-stop-btn"
          onClick={stop}
          disabled={!polling}
          className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded border text-[10px] font-bold tracking-widest transition-colors ${
            polling
              ? 'border-mcc-critical/60 bg-mcc-critical/10 text-mcc-critical hover:bg-mcc-critical/20'
              : 'border-mcc-line bg-mcc-panel2 text-mcc-dim cursor-default'
          }`}
        >
          <Square className="w-3 h-3" aria-hidden="true" />
          STOP
        </button>
      </div>
    </section>
  );
};

export default GoNoGoPoll;
