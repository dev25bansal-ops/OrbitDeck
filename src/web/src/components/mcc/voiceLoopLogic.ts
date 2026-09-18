/**
 * M09 (2026-09-18): voiceLoopLogic — PURE core behind the A/G voice-loop &
 * intercom panel (mission-control air-to-ground simulation). No React, no
 * window, no timers: every rule (callout scheduling, PTT state machine,
 * loopback gain, transcript bookkeeping) is a plain function so the whole
 * loop is unit-testable without a clock (same discipline as launchSequence.ts
 * and pollSequencer.ts).
 *
 * Semantics:
 *  - Scripted callouts are tied to DEFAULT_PSLV_SEQUENCE milestones BY ID:
 *    the callout's timing (tOffsetS) is resolved through the sequence, so a
 *    re-timed timeline automatically re-times the loop. `buildCalloutsFor`
 *    returns the callouts whose node the console clock has reached
 *    (tOffsetS <= tSec) that are not in `releasedIds` — the caller adds an
 *    id to the release set once it has fired the callout, exactly like
 *    countdownController's release-set pattern, so a callout never repeats.
 *  - Transcript timestamps (tMs) are SIGNED MISSION MILLISECONDS relative to
 *    liftoff (negative = T-, positive = T+), matching the console's T-stamps.
 *  - PTT is a two-phase state machine (IDLE → TX → IDLE) with a hard 30 s
 *    auto-cutoff — like a real push-to-talk timer protecting the loop. All
 *    transitions are pure in `nowMs`; no-op calls return the SAME state
 *    object reference so callers can cheaply detect real transitions.
 */
import { DEFAULT_PSLV_SEQUENCE, type Milestone } from './launchSequence';

// ── channels ────────────────────────────────────────────────────────────────

export type LoopChannelKind = 'AG' | 'INTERCOM' | 'UHF';

export interface LoopChannel {
  id: string;
  name: string;
  kind: LoopChannelKind;
  /** Callsigns that answer on this loop (mirrors launchSequence owners). */
  callsigns: string[];
}

/** The three loops the panel defaults to: primary A/G, backup A/G, pad box. */
export const DEFAULT_LOOP_CHANNELS: LoopChannel[] = [
  {
    id: 'ag-primary',
    name: 'A/G PRIMARY',
    kind: 'AG',
    callsigns: ['FLIGHT', 'RANGE', 'STAGE1', 'STAGE2', 'STAGE3', 'STAGE4', 'GUID', 'TTC', 'LEOP', 'POWER'],
  },
  {
    id: 'ag-backup',
    name: 'A/G BACKUP',
    kind: 'AG',
    callsigns: ['FLIGHT', 'RANGE', 'TTC'],
  },
  {
    id: 'pad-intercom',
    name: 'PAD INTERCOM',
    kind: 'INTERCOM',
    callsigns: ['FLIGHT', 'SAFETY', 'STAGE1', 'RANGE'],
  },
];

// ── transcript ──────────────────────────────────────────────────────────────

export type TranscriptDirection = 'OUT' | 'IN';

export interface TranscriptEntry {
  id: string;
  /** LoopChannel id this line rode. */
  channel: string;
  /** 'FLIGHT' (us, OUT) or a station callsign (IN). */
  from: string;
  text: string;
  /** Signed mission milliseconds relative to liftoff (T- is negative). */
  tMs: number;
  dir: TranscriptDirection;
}

/** Factory with explicit id — keeps the module free of hidden counters. */
export function makeTranscriptEntry(
  id: string,
  channel: string,
  from: string,
  text: string,
  tMs: number,
  dir: TranscriptDirection,
): TranscriptEntry {
  return { id, channel, from, text, tMs, dir };
}

/** Transcript ring cap: a launch loop stays bounded without losing context. */
export const TRANSCRIPT_CAP = 200;

/**
 * Append one entry, keeping chronological order. Over cap, the OLDEST lines
 * fall off the top (the log scrolls, the buffer never grows unbounded).
 */
export function appendTranscript(
  list: readonly TranscriptEntry[],
  entry: TranscriptEntry,
  cap: number = TRANSCRIPT_CAP,
): TranscriptEntry[] {
  const next = [...list, entry];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** Console stamp for signed mission ms: "T-MM:SS" / "T+MM:SS". */
export function formatMissionStamp(tMs: number): string {
  const t = Math.floor(Math.abs(tMs) / 1000);
  const mm = String(Math.floor(t / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  return `${tMs < 0 ? 'T-' : 'T+'}${mm}:${ss}`;
}

// ── scripted callouts (PSLV-style loop) ─────────────────────────────────────

export interface ScriptedCallout {
  id: string;
  /** DEFAULT_PSLV_SEQUENCE milestone id whose tOffsetS times this callout. */
  milestoneId: string;
  /** LoopChannel id the callout rides. */
  channel: string;
  /** Station making the callout (IN direction on the loop). */
  from: string;
  text: string;
}

/**
 * The loop script: classic ISRO MCC air-to-ground callouts, each pinned to a
 * timeline node (T-60 internal power, liftoff, SECO, separation, TT&C
 * acquisition — the milestones that own the moment).
 */
export const DEFAULT_CALLSCRIPT: ScriptedCallout[] = [
  {
    id: 'vo-seq-start',
    milestoneId: 'seq-start',
    channel: 'ag-primary',
    from: 'FLIGHT',
    text: 'All stations, Flight. Sequencer is running, vehicle on pad power.',
  },
  {
    id: 'vo-final-go',
    milestoneId: 'final-go',
    channel: 'ag-primary',
    from: 'RANGE',
    text: 'Range is Go. All stations report Go for launch.',
  },
  {
    id: 'vo-internal-power',
    milestoneId: 'hold-s1-pressure',
    channel: 'ag-primary',
    from: 'FLIGHT',
    text: 'ISRO, Flight, the vehicle is on internal power.',
  },
  {
    id: 'vo-ignition',
    milestoneId: 'ignition',
    channel: 'ag-primary',
    from: 'STAGE1',
    text: 'Ignition! First stage is running.',
  },
  {
    id: 'vo-liftoff',
    milestoneId: 'liftoff',
    channel: 'ag-primary',
    from: 'FLIGHT',
    text: 'Liftoff! We have liftoff.',
  },
  {
    id: 'vo-tower-clear',
    milestoneId: 'tower-clear',
    channel: 'ag-primary',
    from: 'RANGE',
    text: 'Tower clear. Vehicle climbing on the nominal trajectory.',
  },
  {
    id: 'vo-s1-sep',
    milestoneId: 's1-sep',
    channel: 'ag-primary',
    from: 'STAGE1',
    text: 'Stage-one separation confirmed.',
  },
  {
    id: 'vo-seco',
    milestoneId: 's4-burnout',
    channel: 'ag-primary',
    from: 'STAGE4',
    text: 'SECO. Stage-four cutoff, spacecraft nominal.',
  },
  {
    id: 'vo-sc-sep',
    milestoneId: 'sc-sep',
    channel: 'ag-primary',
    from: 'FLIGHT',
    text: 'Spacecraft separation. Orbit insertion confirmed.',
  },
  {
    id: 'vo-ttc-acq',
    milestoneId: 'ttc-acq',
    channel: 'ag-primary',
    from: 'TTC',
    text: 'TT and C acquisition. Lock confirmed, telemetry nominal.',
  },
];

/** A callout that is due, with its resolved timeline offset. */
export interface DueCallout {
  callout: ScriptedCallout;
  /** Seconds relative to liftoff, resolved from the sequence. */
  tOffsetS: number;
}

/** Resolve a callout's timing through the milestone table; null if unknown. */
export function resolveCalloutTimeS(
  callout: ScriptedCallout,
  sequence: Milestone[] = DEFAULT_PSLV_SEQUENCE,
): number | null {
  const m = sequence.find((x) => x.id === callout.milestoneId);
  return m ? m.tOffsetS : null;
}

/**
 * Pure scheduler: every callout whose node the clock has reached
 * (tOffsetS <= tSec) and whose id is not in `releasedIds`, in chronological
 * order. Callouts with unknown milestone ids are silently skipped (a
 * re-timed timeline must never crash the loop). Nothing is due before the
 * first node (T-600 → empty at T-601).
 */
export function buildCalloutsFor(
  tSec: number,
  releasedIds: ReadonlySet<string>,
  sequence: Milestone[] = DEFAULT_PSLV_SEQUENCE,
  script: readonly ScriptedCallout[] = DEFAULT_CALLSCRIPT,
): DueCallout[] {
  const due: DueCallout[] = [];
  for (const callout of script) {
    if (releasedIds.has(callout.id)) continue;
    const tOffsetS = resolveCalloutTimeS(callout, sequence);
    if (tOffsetS === null || tOffsetS > tSec) continue;
    due.push({ callout, tOffsetS });
  }
  return due.sort((a, b) => a.tOffsetS - b.tOffsetS);
}

// ── PTT state machine (IDLE → TX → IDLE, 30 s auto-cutoff) ─────────────────

export type PttPhase = 'IDLE' | 'TX';

export interface PttState {
  phase: PttPhase;
  /** Wall-clock ms the current TX burst began (0 while IDLE). */
  startedAtMs: number;
}

/** Real PTT timers cut the transmit at ~30 s to protect the loop. */
export const PTT_MAX_TX_MS = 30_000;

export function initialPttState(): PttState {
  return { phase: 'IDLE', startedAtMs: 0 };
}

/** Key-down: IDLE → TX. While already TX this is a no-op (same reference). */
export function pttRequestTx(state: PttState, nowMs: number): PttState {
  if (state.phase === 'TX') return state;
  return { phase: 'TX', startedAtMs: nowMs };
}

/** Key-up: TX → IDLE. While IDLE this is a no-op (same reference). */
export function pttReleaseTx(state: PttState): PttState {
  if (state.phase === 'IDLE') return state;
  return initialPttState();
}

/**
 * Timer tick: enforce the 30 s auto-cutoff. IDLE is inert (the tick never
 * fabricates a TX or an IDLE→IDLE transition); TX past the cap rolls to
 * IDLE at exactly PTT_MAX_TX_MS elapsed.
 */
export function pttTick(state: PttState, nowMs: number): PttState {
  if (state.phase !== 'TX') return state;
  if (nowMs - state.startedAtMs >= PTT_MAX_TX_MS) return initialPttState();
  return state;
}

/** Elapsed TX burst time (0 while IDLE). */
export function pttTxElapsedMs(state: PttState, nowMs: number): number {
  if (state.phase !== 'TX') return 0;
  return Math.max(0, nowMs - state.startedAtMs);
}

/** 0..1 burst progress for the TX timer bar (0 while IDLE). */
export function pttTxProgress(state: PttState, nowMs: number): number {
  return Math.min(1, pttTxElapsedMs(state, nowMs) / PTT_MAX_TX_MS);
}

// ── loopback gain ───────────────────────────────────────────────────────────

/**
 * Headset loopback level: tx level (0..1) scaled by a dB gain, hard-clamped
 * to [0, 1] — sidetone that can never blow an ear.
 */
export function loopbackLevel(txLevel: number, gainDb: number): number {
  const clamped = Math.min(1, Math.max(0, txLevel));
  return Math.min(1, clamped * Math.pow(10, gainDb / 20));
}
