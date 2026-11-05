/**
 * M09 (2026-09-18): VoiceLoop — the A/G voice loop & intercom panel
 * (mission-control air-to-ground simulation).
 *
 * Three loops (A/G PRIMARY, A/G BACKUP, PAD INTERCOM), a big TRANSMIT
 * button driving the pure PTT state machine in voiceLoopLogic (hold-to-talk
 * via pointer, click-to-latch for a quick press, hard 30 s auto-cutoff with
 * a live timer bar), and a scrolling transcript log stamped in console time
 * (T-/T+ relative to liftoff). The loop is LIVE: scripted ISRO-style callouts
 * (T-60 internal power, "Liftoff! We have liftoff", SECO, separation, TT&C
 * acquisition) fire as the mission clock crosses their launchSequence
 * milestones and roll into the log as IN lines — spoken through the same
 * speechSynthesis pattern voiceIOService uses (a local wrapper here so the
 * panel owns its volume; voiceIOService itself is untouched).
 *
 * Honest degradation: where speechSynthesis is unavailable the transcript
 * and PTT bookkeeping still work and a "VOICE OUTPUT UNAVAILABLE" banner
 * states it. Compact mode drops the transmit deck and mixer for the video
 * wall — monitor-only.
 *
 * A04 audit fixes (2026-09-19):
 *  - MAJOR-M3: transcript / released-callouts / entry ids live in the
 *    `voiceSession` module singleton (read via useSyncExternalStore), so
 *    duplicate windows share one truth and one can't re-fire what the other
 *    already released.
 *  - MAJOR-M1: unmounting this panel cancels the speech IT queued.
 *  - MAJOR-M2: speechSynthesis.cancel() is global — it is only called when
 *    THIS instance has live utterances (speakingRef lifecycle tracking),
 *    so closing one window never mutes another window's callouts.
 *  - MINOR-m1: the first non-null clock silently adopts stale callouts
 *    (voiceSession.boot) — no replay storm on a mid-mission remount.
 *  - MINOR-m7: keyboard activation of TRANSMIT latches TX (pointer keeps
 *    hold-to-talk); aria-keyshortcuts documents it.
 *  - MINOR-m6/n1/n6: progressbar semantics on the TX bar, mixer refs
 *    written from an effect, channel selector as a radiogroup.
 *
 * K3R audit wave (2026-09-30):
 *  - K3R-40: the channel radiogroup is ONE tab stop — roving tabindex
 *    plus Arrow/Home/End — with the PassLutTable focus-visible ring.
 *  - K3R-41: the transcript stamp uses a finite guard, not a null guard.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDownLeft, ArrowUpRight, Radio, Volume2, VolumeX } from 'lucide-react';
import { useMissionClock } from '../../hooks/useMissionClock';
import { voiceIO } from '../../services/voiceIOService';
import { showToast } from '../../utils/toast';
import {
  DEFAULT_CALLSCRIPT,
  DEFAULT_LOOP_CHANNELS,
  PTT_MAX_TX_MS,
  buildCalloutsFor,
  filterTranscript,
  formatMissionStamp,
  initialPttState,
  makeTranscriptEntry,
  pttReleaseTx,
  pttRequestTx,
  pttTick,
  pttTxProgress,
  voiceSession,
  type LoopChannelKind,
  type PttState,
} from './voiceLoopLogic';

/** TX timer refresh cadence while keyed (progress bar + auto-cutoff check).
 *  MCC audit: raised from 100 ms — 10 full-subtree renders/sec was the
 *  dominant VoiceLoop cost. 500 ms is still smooth for a 30 s cutoff bar
 *  (1.7% step) and costs 5× less. The PTT cutoff itself is computed from
 *  performance.now() elapsed, so the coarser tick only delays the visual
 *  bar, never the deadline math. */
const TX_TICK_MS = 500;
/** Pointer press shorter than this latches TX on (click); longer is hold. */
const LATCH_PRESS_MS = 250;

/**
 * A04 n4: monotonic clock for ALL PTT timing. Wall-clock steps (NTP
 * corrections, sleep/resume) must never fake a 30 s cutoff, freeze the
 * timer bar, or flip the hold-vs-latch decision. Every ptt* call site below
 * uses this single source so startedAtMs arithmetic stays self-consistent.
 */
const pttNowMs = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

const KIND_TAG: Record<LoopChannelKind, string> = {
  AG: 'text-mcc-info border-mcc-info/40',
  INTERCOM: 'text-mcc-caution border-mcc-caution/40',
  UHF: 'text-mcc-accent border-mcc-accent/40',
};

/**
 * K3R-40: ARIA radiogroup authoring practice — the group is one Tab stop
 * and the arrow keys move the selection. Both axes resolve (the selector is
 * a row, so Left/Right are primary, but Up/Down must not be dead keys on a
 * rotated layout); Home/End go to the ends. Space/Enter are deliberately
 * NOT intercepted — they stay native <button type="button"> activation.
 */
const CHANNEL_ROVING_STEP: Readonly<Record<string, number>> = Object.freeze({
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowDown: 1,
});

export interface VoiceLoopProps {
  /** Optional wrapper classes (placement is the integrator's call). */
  className?: string;
  /** Video-wall mode: transcript + TX status only, no transmit deck. */
  compact?: boolean;
}

export const VoiceLoop: React.FC<VoiceLoopProps> = ({ className = '', compact = false }) => {
  const clock = useMissionClock();
  const [channelId, setChannelId] = useState(DEFAULT_LOOP_CHANNELS[0]!.id);
  const [draft, setDraft] = useState('');
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [ptt, setPtt] = useState<PttState>(initialPttState);
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  // A04 M3: the loop's shared truth — module singleton, not local state.
  const session = useSyncExternalStore(
    voiceSession.subscribe,
    voiceSession.getSnapshot,
    voiceSession.getSnapshot,
  );
  const transcript = session.transcript;
  const filteredTranscript = useMemo(
    () => (compact ? transcript : filterTranscript(transcript, transcriptQuery)),
    [compact, transcript, transcriptQuery],
  );
  const hasTranscriptQuery = transcriptQuery.trim().length > 0;

  const pttRef = useRef<PttState>(ptt);
  const latchedRef = useRef(false);
  const logRef = useRef<HTMLDivElement | null>(null);
  // A04 M2: utterances THIS instance queued and has not finished. cancel()
  // is global, so it may only fire when this counter is non-zero — one
  // window's teardown must not silence another window's callouts.
  const speakingRef = useRef(0);
  // Mixer values for the callout driver (kept in refs so the 1 Hz effect
  // reads the live setting without re-subscribing on every slider move).
  // A04 n1: written from an effect, never during render.
  const mixerRef = useRef({ muted, volume });
  useEffect(() => {
    mixerRef.current = { muted, volume };
  }, [muted, volume]);

  const ttsAvailable = voiceIO.isTtsAvailable();
  const txActive = ptt.phase === 'TX';
  const channel = DEFAULT_LOOP_CHANNELS.find((c) => c.id === channelId) ?? DEFAULT_LOOP_CHANNELS[0]!;

  /** Signed console seconds relative to liftoff (T- negative, T+ positive).
   *  M11 MAJOR-1 fix: mirrors LaunchSequencer's signed-tSec logic — null when
   *  the clock is COLD (no countdown armed, no liftoff reference), so the
   *  callout driver never fabricates an early-burst at T-0 on mount. */
  const tSec = useMemo<number | null>(() => {
    if (clock.liftoffReached) return clock.metSeconds;
    if (clock.tMinusSeconds !== null) return -clock.tMinusSeconds;
    return null;
  }, [clock.liftoffReached, clock.metSeconds, clock.tMinusSeconds]);

  // M11 MINOR-2 fix: a cold snapshot (RESET) means the loop must forget the
  // previous run — released callouts and transcript start from zero.
  const clockCold =
    clock.epochMs === null && !clock.running && clock.liftoffAtMs === null;

  // ── local TTS wrapper (mirrors voiceIO.speak's pattern; own volume) ─────
  const speakLoop = useCallback(
    (text: string) => {
      if (mixerRef.current.muted || !ttsAvailable) return;
      try {
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.02;
        utter.volume = mixerRef.current.volume;
        utter.lang = 'en-US';
        // A04 M2: track the utterance lifecycle so cancel() knows this
        // instance still has skin in the global speech queue.
        const done = () => {
          speakingRef.current = Math.max(0, speakingRef.current - 1);
        };
        utter.onend = done;
        utter.onerror = done;
        speakingRef.current += 1;
        window.speechSynthesis.speak(utter);
      } catch {
        // Speech must never break the console.
      }
    },
    [ttsAvailable],
  );

  const cancelLoopSpeech = useCallback(() => {
    // A04 M2: speechSynthesis.cancel() flushes EVERY window's queue — only
    // pull that trigger when THIS instance actually has live utterances.
    if (speakingRef.current === 0) return;
    speakingRef.current = 0;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
  }, []);

  // A04 M1: unmounting must not leave our queued speech talking into the
  // void (the shared transcript survives in the store for other windows).
  useEffect(() => () => cancelLoopSpeech(), [cancelLoopSpeech]);

  // ── scripted callout driver: due callouts roll IN as the clock crosses ──
  // Cold clock (tSec === null): nothing is due — the driver stays silent
  // until a countdown is armed or a liftoff reference exists (M11 MAJOR-1).
  useEffect(() => {
    if (tSec === null) return;
    // A04 m1: first non-null tick of the run silently adopts stale callouts
    // (older than the grace window) — no replay storm on a mid-mission
    // remount; the boot flag lives in the singleton so it is once-per-run.
    voiceSession.boot(tSec);
    const due = buildCalloutsFor(tSec, voiceSession.getSnapshot().releasedIds, undefined, DEFAULT_CALLSCRIPT);
    if (due.length === 0) return;
    voiceSession.markReleased(due.map((d) => d.callout.id));
    voiceSession.appendMany(
      due.map((d) =>
        makeTranscriptEntry(
          voiceSession.nextEntryId(),
          d.callout.channel,
          d.callout.from,
          d.callout.text,
          Math.round(d.tOffsetS * 1000),
          'IN',
        ),
      ),
    );
    for (const d of due) speakLoop(d.callout.text);
  }, [tSec, speakLoop]);

  // ── RESET / cold-clock wipe (M11 MINOR-2) ─────────────────────────────────
  // When the mission clock goes cold (epoch unset, not running, no liftoff
  // reference), the previous run's released-callout bookkeeping and transcript
  // are stale: clear them once so the next count replays the script cleanly.
  useEffect(() => {
    if (!clockCold) return;
    voiceSession.reset();
  }, [clockCold]);

  // ── TX timer: progress repaint + 30 s auto-cutoff ────────────────────────
  useEffect(() => {
    if (!txActive) return;
    const id = window.setInterval(() => {
      const next = pttTick(pttRef.current, pttNowMs());
      if (next.phase === 'IDLE' && pttRef.current.phase === 'TX') {
        pttRef.current = next;
        setPtt(next);
        latchedRef.current = false;
        cancelLoopSpeech();
        showToast('PTT AUTO-CUTOFF — 30 s transmit limit reached.', 'warning');
        return;
      }
      // Same phase: repaint with a fresh object so the timer bar advances.
      setPtt({ ...next });
    }, TX_TICK_MS);
    return () => window.clearInterval(id);
  }, [txActive, cancelLoopSpeech]);

  // Transcript follows the newest line.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript]);

  // ── transmit deck ────────────────────────────────────────────────────────
  /** Key the mic. Returns true when a real IDLE→TX transition happened. */
  const startTx = useCallback((): boolean => {
    const msg = draft.trim();
    if (!msg) return false;
    const now = pttNowMs();
    const next = pttRequestTx(pttRef.current, now);
    if (next === pttRef.current) return false; // already keyed
    pttRef.current = next;
    latchedRef.current = false;
    setPtt(next);
    // K3R-41: null is not the only absent state here. A corrupt clock
    // reference makes tSec NaN or +/-Infinity, and `?? 0` passes both
    // straight through Math.round() into the SHARED transcript, where every
    // other VoiceLoop window reads the non-finite tMs. House predicate for
    // this exact job is CommandConsole.tsx (`Number.isFinite(clock.metSeconds)
    // ? Math.round(x * 1000) : 0`); 0 reads honestly as "early mission",
    // while a real 0 or a negative tSec is a legitimate time and is never
    // treated as absent.
    const stampTMs = tSec !== null && Number.isFinite(tSec) ? Math.round(tSec * 1000) : 0;
    voiceSession.append(
      makeTranscriptEntry(voiceSession.nextEntryId(), channelId, 'FLIGHT', msg, stampTMs, 'OUT'),
    );
    speakLoop(msg);
    return true;
  }, [draft, channelId, tSec, speakLoop]);

  const releaseTx = useCallback(() => {
    const next = pttReleaseTx(pttRef.current);
    if (next === pttRef.current) return;
    pttRef.current = next;
    latchedRef.current = false;
    setPtt(next);
    cancelLoopSpeech();
  }, [cancelLoopSpeech]);

  // Hold-to-talk: press keys, release unkeys — unless the press was a quick
  // click, which LATCHES TX on (second press releases), like a latched mic.
  const handlePointerDown = () => {
    if (txActive && latchedRef.current) {
      releaseTx();
      return;
    }
    startTx();
  };
  const handlePointerUp = () => {
    if (pttRef.current.phase !== 'TX') return;
    if (pttNowMs() - pttRef.current.startedAtMs < LATCH_PRESS_MS) latchedRef.current = true;
    else releaseTx();
  };
  // A04 m7: keyboard activation (Enter/Space) fires `click` with detail 0
  // — pointer-driven clicks (detail ≥ 1) are already handled by the
  // pointerdown/up hold-vs-latch path, so only keyboard presses land here,
  // and they always LATCH (no key-hold semantics on a button).
  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return;
    if (pttRef.current.phase === 'TX') {
      releaseTx();
      return;
    }
    // startTx reports the real transition — no post-call ref re-read to
    // fight TS narrowing (or miss a no-op draft).
    if (startTx()) latchedRef.current = true;
  };

  const toggleMute = () => {
    setMuted((m) => {
      const next = !m;
      if (next) cancelLoopSpeech();
      return next;
    });
  };

  /**
   * K3R-40: roving tabindex for the channel radiogroup. An arrow key moves
   * BOTH the selection and the focus, so the group works like a native radio
   * set: one Tab stop in, arrows inside, Tab out. The focus move happens in
   * this EVENT handler via a live DOM query — never through a ref written
   * during render, which would break the rules of hooks.
   */
  const handleChannelGroupKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Keyed TX locks the whole deck (the buttons are disabled); arrows must
    // not switch loops underneath an open mic.
    if (txActive) return;
    const count = DEFAULT_LOOP_CHANNELS.length;
    if (count === 0) return;
    const step = CHANNEL_ROVING_STEP[e.key];
    const current = Math.max(0, DEFAULT_LOOP_CHANNELS.findIndex((c) => c.id === channelId));
    let next = -1;
    if (step !== undefined) next = (current + step + count) % count;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    if (next < 0 || next >= count) return;
    const target = DEFAULT_LOOP_CHANNELS[next];
    if (!target) return;
    e.preventDefault();
    setChannelId(target.id);
    e.currentTarget
      .querySelector<HTMLElement>(`[data-testid="vo-channel-${target.id}"]`)
      ?.focus();
  };

  const txProgress = pttTxProgress(ptt, pttNowMs());
  const remainingS = Math.max(0, Math.ceil((PTT_MAX_TX_MS - (pttNowMs() - ptt.startedAtMs)) / 1000));
  const txPct = Math.round(txProgress * 100);

  return (
    <section
      data-testid="voice-loop"
      aria-label="Air-to-ground voice loop and intercom"
      className={`flex flex-col gap-2 p-2 rounded-lg border border-mcc-line bg-mcc-panel font-mono ${className}`}
    >
      <h1 className="sr-only">Voice Loop</h1>
      {/* Header: title + TX LED */}
      <header className="flex items-center justify-between gap-2">
        <h3 className={`${compact ? 'text-[12px] leading-tight' : 'text-[12px] leading-tight'} font-bold tracking-widest text-mcc-text uppercase flex items-center gap-1.5`}>
          <Radio className="w-3 h-3 text-mcc-info" aria-hidden="true" />
          Voice Loop
        </h3>
        <span
          data-testid="vo-ptt-phase"
          className={`px-1.5 py-0.5 rounded border text-[12px] leading-tight font-bold tracking-widest ${
            txActive
              ? 'border-mcc-critical bg-mcc-critical/20 text-mcc-critical animate-pulse motion-reduce:animate-none'
              : 'border-mcc-line bg-mcc-panel2 text-mcc-dim'
          }`}
        >
          {txActive ? `TX ${remainingS}s` : 'MONITOR'}
        </span>
      </header>

      {/* Honest degradation banner */}
      {!ttsAvailable && (
        <div
          data-testid="vo-tts-banner"
          role="status"
          className="px-2 py-1 rounded border border-mcc-caution bg-mcc-caution/10 text-mcc-caution text-[12px] leading-tight font-bold tracking-widest"
        >
          VOICE OUTPUT UNAVAILABLE — TRANSCRIPT MODE
        </div>
      )}

      {/* Channel selector (A04 n6: radiogroup — one selected loop at a time;
          K3R-40: one tab stop via roving tabindex + Arrow/Home/End) */}
      {!compact && (
        <div
          className="flex items-stretch gap-1"
          role="radiogroup"
          aria-label="Loop channels"
          aria-orientation="horizontal"
          onKeyDown={handleChannelGroupKeyDown}
        >
          {DEFAULT_LOOP_CHANNELS.map((c) => {
            const active = c.id === channelId;
            return (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={active}
                // K3R-40: roving tabindex — the checked radio carries the
                // group's single Tab stop, the rest leave the tab order.
                tabIndex={active ? 0 : -1}
                data-testid={`vo-channel-${c.id}`}
                disabled={txActive}
                onClick={() => setChannelId(c.id)}
                className={`flex-1 px-1.5 py-1 rounded border text-[12px] leading-tight font-bold tracking-widest transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mcc-info focus-visible:ring-inset ${
                  active
                    ? `border-mcc-info/60 bg-mcc-info/10 text-mcc-text ${KIND_TAG[c.kind]}`
                    : 'border-mcc-line bg-mcc-panel2 text-mcc-dim hover:text-mcc-text'
                } ${txActive ? 'cursor-default opacity-60' : 'cursor-pointer'}`}
              >
                {c.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Transcript search: full-size operator surface only. */}
      {!compact && (
        <div className="flex items-stretch gap-1.5">
          <input
            type="search"
            data-testid="vo-transcript-search"
            value={transcriptQuery}
            onChange={(e) => setTranscriptQuery(e.target.value)}
            placeholder="Search transcript…"
            aria-label="Search loop transcript"
            className="flex-1 min-w-0 px-2 py-1 rounded border border-mcc-line bg-mcc-void text-mcc-text text-[12px] leading-tight placeholder:text-mcc-dim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-info"
          />
          <button
            type="button"
            data-testid="vo-transcript-filter-reset"
            onClick={() => setTranscriptQuery('')}
            disabled={!hasTranscriptQuery}
            aria-label="Reset transcript filter"
            className="px-2 py-1 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent rounded border border-mcc-line bg-mcc-panel2 text-mcc-dim hover:text-mcc-text disabled:opacity-50"
          >
            RESET
          </button>
        </div>
      )}

      {/* Transcript log */}
      <div
        ref={logRef}
        data-testid="vo-transcript"
        role="log"
        aria-label="Loop transcript"
        className={`mcc-inset rounded overflow-y-auto flex-1 min-h-0 ${compact ? 'max-h-full' : 'max-h-56'} px-1.5 py-1 flex flex-col gap-0.5`}
      >
        {transcript.length === 0 && !hasTranscriptQuery && (
          <p className="text-[12px] leading-tight text-mcc-dim italic px-0.5">
            Loop quiet — callouts roll in as the clock crosses each node.
          </p>
        )}
        {filteredTranscript.length === 0 && hasTranscriptQuery && (
          <p data-testid="vo-transcript-empty" className="text-[12px] leading-tight text-mcc-caution italic px-0.5">
            No transcript lines match “{transcriptQuery}”.
          </p>
        )}
        {filteredTranscript.map((e) => (
          <div
            key={e.id}
            data-testid="vo-line"
            className={`flex items-start gap-1.5 text-[12px] leading-tight leading-snug px-0.5 py-0.5 rounded ${
              e.dir === 'OUT' ? 'bg-mcc-info/5' : ''
            }`}
          >
            <span className="text-mcc-dim tabular-nums shrink-0">{formatMissionStamp(e.tMs)}</span>
            {e.dir === 'OUT' ? (
              <ArrowUpRight className="w-3 h-3 shrink-0 text-mcc-info mt-0.5" aria-label="transmit" />
            ) : (
              <ArrowDownLeft className="w-3 h-3 shrink-0 text-mcc-nominal mt-0.5" aria-label="receive" />
            )}
            <span
              className={`shrink-0 px-1 rounded border text-[12px] leading-tight font-bold tracking-wider ${
                e.from === 'FLIGHT' ? 'border-mcc-info/50 text-mcc-info' : 'border-mcc-line text-mcc-text'
              }`}
            >
              {e.from}
            </span>
            {!compact && (
              <span className="shrink-0 text-[12px] leading-tight text-mcc-dim uppercase tracking-wider mt-px">
                {DEFAULT_LOOP_CHANNELS.find((c) => c.id === e.channel)?.name.split(' ').pop()}
              </span>
            )}
            <span className="min-w-0 break-words text-mcc-text">{e.text}</span>
          </div>
        ))}
      </div>

      {/* TX timer bar (30 s PTT cutoff) — A04 m6: real progressbar semantics */}
      <div
        data-testid="vo-tx-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={txPct}
        aria-valuetext={txActive ? `${remainingS} seconds to auto-cutoff` : 'Transmit idle'}
        aria-label={txActive ? `Transmitting, ${remainingS} seconds to auto-cutoff` : 'Transmit idle'}
        className="h-1 rounded-full bg-mcc-void border border-mcc-line overflow-hidden"
      >
        <div
          className={`h-full transition-[width] duration-100 ${txActive ? 'bg-mcc-critical' : 'bg-transparent'}`}
          style={{ width: `${txProgress * 100}%` }}
        />
      </div>

      {/* Transmit deck + mixer (dropped in video-wall compact mode) */}
      {!compact && (
        <>
          <div className="flex items-stretch gap-1.5">
            <input
              type="text"
              data-testid="vo-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (txActive) releaseTx();
                  else startTx();
                }
              }}
              disabled={txActive}
              placeholder={txActive ? 'Transmitting…' : 'Message for the loop…'}
              aria-label="Message to transmit"
              className="flex-1 min-w-0 px-2 py-1.5 rounded border border-mcc-line bg-mcc-void text-mcc-text text-[12px] leading-tight placeholder:text-mcc-dim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-info disabled:opacity-60"
            />
            <button
              type="button"
              data-testid="vo-transmit"
              aria-pressed={txActive}
              aria-keyshortcuts="Enter Space"
              aria-label={txActive ? 'Release transmit' : 'Hold or click to transmit on the loop'}
              onPointerDown={(e) => {
                e.preventDefault();
                handlePointerDown();
              }}
              onPointerUp={handlePointerUp}
              onPointerLeave={() => {
                if (txActive && !latchedRef.current) releaseTx();
              }}
              onPointerCancel={releaseTx}
              onClick={handleClick}
              disabled={!txActive && draft.trim().length === 0}
              className={`px-3 py-1.5 rounded border text-[12px] leading-tight font-bold tracking-widest transition-colors select-none ${
                txActive
                  ? 'border-mcc-critical bg-mcc-critical/25 text-mcc-critical animate-pulse motion-reduce:animate-none'
                  : draft.trim()
                    ? 'border-mcc-critical/60 bg-mcc-critical/10 text-mcc-critical hover:bg-mcc-critical/20'
                    : 'border-mcc-line bg-mcc-panel2 text-mcc-dim cursor-default'
              }`}
            >
              {txActive ? 'KEY UP' : 'TRANSMIT'}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="vo-mute"
              onClick={toggleMute}
              aria-pressed={muted}
              aria-label={muted ? 'Unmute loop speaker' : 'Mute loop speaker'}
              className={`p-1 rounded border transition-colors ${
                muted
                  ? 'border-mcc-critical/60 bg-mcc-critical/10 text-mcc-critical'
                  : 'border-mcc-line bg-mcc-panel2 text-mcc-nominal hover:text-mcc-text'
              }`}
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
            <input
              type="range"
              data-testid="vo-volume"
              min={0}
              max={100}
              value={Math.round(volume * 100)}
              onChange={(e) => setVolume(Number(e.target.value) / 100)}
              disabled={muted}
              aria-label="Loop speaker volume"
              className="flex-1 h-1 accent-mcc-info"
            />
            <span className="mcc-readout text-[12px] leading-tight text-mcc-dim tabular-nums w-8 text-right">
              {muted ? 'MUTE' : `${Math.round(volume * 100)}%`}
            </span>
            <span className="mcc-label text-[12px] leading-tight">{channel.callsigns.length} STN</span>
          </div>
        </>
      )}
    </section>
  );
};

export default VoiceLoop;
