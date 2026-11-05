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
 * CLEAR rolls in fresh paper; PRINT PDF tears the current roll off as a
 * jsPDF hardcopy via the lazy `ttyExport` module (W6D-PRINT).
 */
import { useEffect, useRef, useState } from 'react';
import { useTwinSlice } from '../../state/twinStoreHooks';
import { showToast } from '../../utils/toast';
import { buildPdf, hardcopyStampMs } from './ttyExport';
import {
  activeAlarmIds,
  buildFeed,
  TeletypeRing,
  ttySignature,
} from './teletypeLog';

export interface TeletypeWindowProps {
  className?: string;
  /** Console callsign stamped on the PRINT PDF header (MCC roster id). */
  position?: string;
}

const btnBase =
  'px-1.5 py-0.5 text-[9px] font-mono font-bold tracking-widest rounded-sm border transition-colors';
const btnIdle = 'border-mcc-line text-mcc-dim bg-mcc-void hover:text-mcc-text';
const btnOn = 'border-mcc-caution text-mcc-caution bg-mcc-caution/10';

export function TeletypeWindow({ className = '', position = 'FLIGHT' }: TeletypeWindowProps) {
  // 1 Hz frame signature — the dedupe that keeps the printout off the 10 Hz path.
  const feed = useTwinSlice(
    (s) => ({ history: s.history, alarms: s.alarms }),
    (slice) => ttySignature(slice),
  );

  // W59 (react/refs), previously `if (!ringRef.current) ringRef.current = new
  // TeletypeRing();` in render — a lazy-init that both READS and WRITES a ref
  // during render (the rule flags both halves).
  //
  // WHY THE RING IS useState AND NOT A REF (W59-A — this fixes a dead
  // hardcopy). An earlier pass deleted the render-time lazy init and
  // introduced a `ringRef`, then kept READING `ringRef.current` from the
  // append effect and the CLEAR handler while the component rendered the
  // buffer off a `useState`-held `ring`. Nothing ever assigned
  // `ringRef.current`, so it was permanently `null` for the lifetime of the
  // mount: the append effect hit its `if (!ring) return` guard and printed
  // NOTHING, CLEAR's `?.` swallowed that same null and silently did nothing,
  // and the paper sat on its `AWAITING FIRST FRAME` placeholder forever —
  // the one 1 Hz housekeeping line the hardcopy exists to record never
  // reached the paper, and PRINT PDF stayed disabled because `lines`, read
  // off the real `ring`, stayed empty. No pure suite could see it
  // (teletypeLog.test.ts and ttyExport.test.ts both pass on their own);
  // only rendering the component showed that the buffer the UI read and the
  // buffer the effects wrote were two different objects.
  //
  // ONE HANDLE, NOT TWO. `useState` owns the only guarantee that matters
  // here — "created exactly once for the lifetime of this mount" — which is
  // precisely the lazy initialiser's promise, and it hands render, the append
  // effect and the CLEAR handler ONE stable handle they all share. The ref it
  // replaced was never mutated or reassigned, so it could only ever alias
  // `ring`: a second name for one buffer, which is exactly the seam the bug
  // lived in. `ring` has a stable identity by construction, so the append
  // effect's `[feed, paused]` dep array stays complete without naming it.
  //
  // Render learns about buffer mutations through `revision` below, because the
  // buffer is mutable while its own identity never changes.
  // Bumps once per appended batch; it is never read by name — it exists purely to
  // invalidate the render that then reads the ring buffer.
  const [revision, setRevision] = useState(0);
  // Lazy initialiser: runs once per mount and its return value is the ring's
  // identity for the rest of this component's life.
  const [ring] = useState(() => new TeletypeRing());
  const prevIdsRef = useRef<ReadonlySet<string>>(new Set());
  const lastFrameSecRef = useRef<number | null>(null);
  const paperRef = useRef<HTMLPreElement>(null);

  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const frame = feed.history[feed.history.length - 1];
    // Dedupe: same newest frame ⇒ nothing to print (10 Hz → 1 Hz, and
    // StrictMode's double effect run is a no-op the second time through).
    if (!frame || frame.timeSec === lastFrameSecRef.current) return;
    lastFrameSecRef.current = frame.timeSec;
    const lines = buildFeed(feed, prevIdsRef.current);
    prevIdsRef.current = activeAlarmIds(feed.alarms);
    for (const l of lines) ring.push(l);
    // W59: was `setTick((t) => t + 1)` — the value is discarded, it exists purely
    // to invalidate the render that then reads `ring.lines()`. Renamed to say what
    // it is for; the mechanism is unchanged. W59-A: the dead `ringRef` read and
    // its `if (!ring) return` guard are gone with it.
    if (lines.length) setRevision((t) => t + 1);
  }, [feed, paused]);

  // Keep the latest line in view while the machine runs; frozen while paused.
  // Deps: revision (the appended-batch counter — lines.length would miss a
  // CLEAR that shrinks the roll) and paused. `revision` is read as the value
  // so the lint rule sees the dep; the scroll itself reads the live DOM.
  useEffect(() => {
    const el = paperRef.current;
    if (el && !paused) el.scrollTop = el.scrollHeight;
    void revision;
  }, [revision, paused]);

  // W59 (react/refs): this reads the ring buffer during render, which is only
  // correct because the append effect above bumps `revision` (read implicitly via
  // setRevision) in the SAME commit that mutates the ring. A render that happens
  // without a new batch — any re-render from elsewhere in the tree — re-reads the
  // buffer and gets the same lines, which is correct: the buffer is append-only.
  // This is the sanctioned "mutable buffer + revision counter" shape, and it is
  // strictly better than the render-time lazy init it replaced: previously the
  // ring could be created by a render that never committed, leaking a buffer that
  // the committed tree then replaced with a second, empty one. W59-A: this is
  // now the ONLY read of the buffer in render, and the append effect writes the
  // very same `ring`, which is what makes the two halves one roll again.
  const lines = ring.lines();

  // W6D-PRINT: tear the roll off as a PDF hardcopy. jsPDF is lazy-imported
  // inside buildPdf, so this button costs nothing until it is pressed.
  const [exporting, setExporting] = useState(false);
  const printHardcopy = async () => {
    if (!lines.length || exporting) return;
    setExporting(true);
    try {
      const frame = feed.history[feed.history.length - 1];
      await buildPdf(Array.from(lines), {
        position,
        // D-08: the paper is stamped wall clock, so MET must be bridged to the
        // twin's pinned mission epoch rather than passed through as an epoch.
        tMs: hardcopyStampMs({
          missionStartMs: frame?.missionStartMs,
          frameTimestampMs: frame?.state.timestamp,
          metSeconds: frame?.timeSec,
        }),
      });
      showToast(`TTY hardcopy PDF saved (${lines.length} lines).`, 'success');
    } catch (e) {
      showToast(`TTY PDF export failed: ${String(e).slice(0, 80)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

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
              ring.clear();
              setRevision((t) => t + 1);
            }}
            className={`${btnBase} ${btnIdle}`}
            title="Tear off the roll (clear printed lines)"
          >
            CLEAR
          </button>
          <button
            type="button"
            data-testid="tty-print"
            onClick={() => void printHardcopy()}
            disabled={lines.length === 0 || exporting}
            className={`${btnBase} ${btnIdle} disabled:opacity-40 disabled:cursor-not-allowed`}
            title="Print the roll as a PDF hardcopy"
          >
            {exporting ? 'PRINTING…' : 'PRINT PDF'}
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
