/**
 * W6D (2026-09-19): TeletypeWindow — NASA-style MCC hardcopy teletype (TTY)
 * window. A rolling paper of all-caps housekeeping frames + alarm RAISE/CLEAR
 * lines, formatted by the pure `teletypeLog` module.
 *
 * Render discipline: the ONLY subscription is a 1 Hz signature on the newest
 * history frame's mission time (`ttySignature`), so the 10 Hz store stream
 * prints exactly one HK line per frame. A frame-time guard in the feed effect
 * makes the pump idempotent (StrictMode double-invoke safe). PAUSE PRINTOUT
 * freezes the paper (the machine goes offline; alarm deltas are NOT lost —
 * the prev-id baseline doesn't advance, so a resume prints what happened);
 * CLEAR rolls in fresh paper.
 */
import { useEffect, useRef, useState } from 'react';
import { useTwinSlice } from '../../state/twinStoreHooks';
import {
  activeAlarmIds,
  buildFeed,
  TeletypeRing,
  ttySignature,
} from './teletypeLog';

export interface TeletypeWindowProps {
  className?: string;
}

const btnBase =
  'px-1.5 py-0.5 text-[9px] font-mono font-bold tracking-widest rounded-sm border transition-colors';
const btnIdle = 'border-mcc-line text-mcc-dim bg-mcc-void hover:text-mcc-text';
const btnOn = 'border-mcc-caution text-mcc-caution bg-mcc-caution/10';

export function TeletypeWindow({ className = '' }: TeletypeWindowProps) {
  // 1 Hz frame signature — the dedupe that keeps the printout off the 10 Hz path.
  const feed = useTwinSlice(
    (s) => ({ history: s.history, alarms: s.alarms }),
    (slice) => ttySignature(slice),
  );

  const ringRef = useRef<TeletypeRing | null>(null);
  if (!ringRef.current) ringRef.current = new TeletypeRing();
  const prevIdsRef = useRef<ReadonlySet<string>>(new Set());
  const lastFrameSecRef = useRef<number | null>(null);
  const paperRef = useRef<HTMLPreElement>(null);

  const [paused, setPaused] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (paused) return;
    const frame = feed.history[feed.history.length - 1];
    // Dedupe: same newest frame ⇒ nothing to print (10 Hz → 1 Hz, and
    // StrictMode's double effect run is a no-op the second time through).
    if (!frame || frame.timeSec === lastFrameSecRef.current) return;
    lastFrameSecRef.current = frame.timeSec;
    const lines = buildFeed(feed, prevIdsRef.current);
    prevIdsRef.current = activeAlarmIds(feed.alarms);
    const ring = ringRef.current;
    if (!ring) return;
    for (const l of lines) ring.push(l);
    if (lines.length) setTick((t) => t + 1);
  }, [feed, paused]);

  // Keep the latest line in view while the machine runs; frozen while paused.
  useEffect(() => {
    const el = paperRef.current;
    if (el && !paused) el.scrollTop = el.scrollHeight;
  });

  const lines = ringRef.current.lines();

  return (
    <section
      data-testid="tty-window"
      aria-label="Teletype hardcopy log"
      className={`mcc-panel bg-mcc-panel border border-mcc-line rounded-md flex flex-col min-h-0 overflow-hidden ${className}`}
    >
      <header className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-mcc-line shrink-0">
        <span className="mcc-label text-[10px] font-bold tracking-[0.18em] text-mcc-text">
          ORBITDECK TTY · HARDCOPY · 1200 BAUD
        </span>
        <span className="flex items-center gap-1">
          <button
            type="button"
            data-testid="tty-pause"
            aria-pressed={paused}
            onClick={() => setPaused((p) => !p)}
            className={`${btnBase} ${paused ? btnOn : btnIdle}`}
            title={paused ? 'Resume hardcopy loop' : 'Freeze the paper'}
          >
            {paused ? 'RESUME PRINTOUT' : 'PAUSE PRINTOUT'}
          </button>
          <button
            type="button"
            data-testid="tty-clear"
            onClick={() => {
              ringRef.current?.clear();
              setTick((t) => t + 1);
            }}
            className={`${btnBase} ${btnIdle}`}
            title="Tear off the roll (clear printed lines)"
          >
            CLEAR
          </button>
        </span>
      </header>

      <pre
        ref={paperRef}
        data-testid="tty-paper"
        className="flex-1 min-h-0 m-0 overflow-y-auto px-2 py-1.5 bg-mcc-void text-mcc-nominal font-mono text-[10px] leading-tight whitespace-pre"
      >
        {lines.length > 0 ? (
          lines.join('\n')
        ) : (
          <span className="text-mcc-dim">AWAITING FIRST FRAME</span>
        )}
      </pre>
    </section>
  );
}
