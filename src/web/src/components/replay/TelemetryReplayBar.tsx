import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  Play, Pause, Download, GitBranch
} from 'lucide-react';
import type { TelemetrySnapshot } from '../../types/replay';
// F2 (MCC review): the ONE shortcut-exclusion rule — editable fields AND
// activatable controls (buttons, tabs, links). The pre-fix local guard listed
// only INPUT/TEXTAREA/SELECT/contentEditable, so Space on a focused ACK button
// was preventDefault'd and toggled the replay transport instead of activating.
import { isEditableOrActivatable, isEditableTarget } from '../mcc/windowUiMath';
import { RecordingImportButton } from './RecordingImportButton';
// R-TR-1 (2026-12-02): the ONE playback time on the console is this bar's
// playhead. Feed it to the imported-recording store so point-in-time readers
// (the trend recorder's sampler, the SUBSYSTEMS wall) resolve recorded values
// at the time the operator is actually looking at, instead of a clock that sat
// at 0 forever (see recordingStore.setRecordingClock).
import { setRecordingClock } from '../../state/recordingStore';

// The replay-frame type moved to types/replay.ts (architecture pass): state/
// and hooks/ must not import a TYPE from a component file. Re-exported here
// so the component keeps its historical public surface.
export type { TelemetrySnapshot };

interface TelemetryReplayBarProps {
  history: TelemetrySnapshot[];
  isLive: boolean;
  playbackIndex: number;
  onToggleLive: (live: boolean) => void;
  onSeek: (index: number) => void;
  onExportCsv: () => void;
  /** ADV-01: open the mission debrief seeded at the current frame. */
  onForkCounterfactual?: () => void;
}

export const TelemetryReplayBar: React.FC<TelemetryReplayBarProps> = ({
  history,
  isLive,
  playbackIndex,
  onToggleLive,
  onSeek,
  onExportCsv,
  onForkCounterfactual,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 5>(1);
  // P2: onSeek via a ref so the playback interval stays subscribed — a parent
  // re-render (1 Hz history tick) must not tear down and recreate the timer.
  const onSeekRef = useRef(onSeek);
  useLayoutEffect(() => {
    onSeekRef.current = onSeek;
  });
  const playbackRef = useRef({ index: playbackIndex, length: history.length });
  // BUG-01: assigned in useLayoutEffect (never during render) so a concurrent
  // re-render cannot commit a torn snapshot into the replay interval below.
  useLayoutEffect(() => {
    playbackRef.current = { index: playbackIndex, length: history.length };
  });

  // L-2 fix: stable replay timer. Previously depended on playbackIndex/history.length, so every
  // 100ms seek tore down and recreated the timer. A snapshot is 1 second (not 0.1s).
  // FEAT-19: speed now compresses wall-clock time instead of skipping frames — the interval
  // is 1000/speed ms and each tick advances exactly one 1-second snapshot, so 5x replays
  // five snapshots per second rather than jumping 5 s every second. The effect re-subscribes
  // on playbackSpeed changes so the new cadence applies immediately mid-playback.
  useEffect(() => {
    if (isLive || !isPlaying) return;
    const interval = setInterval(() => {
      const { index, length } = playbackRef.current;
      // W59/ISS-31: a buffer with nothing left to play must retire the timer
      // WITHOUT a seek.
      //
      // WHY: `handleSelectSpacecraft` / `handleSelectScenario` commit
      // `{ history: [] }` and deliberately leave playbackIndex at its old
      // (high) value — nothing clamps it (twinStore.ts:639). Two failure modes
      // follow, both because the old code always issued onSeek():
      //
      //  - length 0: the old clamp `Math.max(0, length - 1)` evaluated to 0,
      //    so next was 0 and the bar called onSeek(0) — an index into an EMPTY
      //    array — while isPlaying was still true. The store's own
      //    `handleSeek` then hits its `h[index]` guard and commits
      //    playbackIndex 0, so the playhead read "frame 0 of 0".
      //  - the singleton buffer: with exactly one frame there is nothing to
      //    advance to, but the timer kept firing onSeek(last) every second.
      //
      // Retiring here stops the transport instead of parking it on a seek
      // through a buffer that has been reset out from under it.
      if (length <= 1) {
        setIsPlaying(false);
        return;
      }
      const last = length - 1;
      // W59/ISS-31: clamp the *current* index, then advance. Advancing first
      // and clamping after (`Math.min(Math.max(0, index), last) + 1`) seeks to
      // last + 1 whenever the index is already at the end — one past the
      // newest frame, i.e. out of range for the bar's own `max`.
      const next = Math.min(Math.max(0, index) + 1, last);
      onSeekRef.current(next);
      if (next >= last) setIsPlaying(false);
    }, 1000 / playbackSpeed);
    return () => clearInterval(interval);
  }, [isLive, isPlaying, playbackSpeed]);

  // W59/ISS-31: leaving replay mode must also stop the transport. The timer
  // effect above returns early when isLive, so a play state raised just before
  // the operator pressed "RETURN LIVE" survived: the button showed LIVE while
  // `isPlaying` stayed true, and the next switch back to replay auto-advanced
  // frames the operator never started. Belt-and-braces alongside the explicit
  // setIsPlaying(false) already on the LIVE button and the R key.
  useEffect(() => {
    if (isLive && isPlaying) setIsPlaying(false);
  }, [isLive, isPlaying]);

  // §3.D quick-win: keyboard shortcuts for replay control.
  // Space = play/pause, ←/→ = step ±1 frame, R = return to live.
  // The window listener is bound once; the handler ref is refreshed every commit
  // via useLayoutEffect (BUG-01: never assigned during render) so the handler
  // always sees the latest playback state without rebinding on every history tick.
  const handleKeydownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    handleKeydownRef.current = (e: KeyboardEvent) => {
    // Never hijack modified keystrokes (Ctrl/Cmd+R = reload, etc.).
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // A07 MINOR-2: ignore auto-repeat — holding a key must not machine-gun
    // play/pause toggles or seek steps at the OS repeat cadence.
    if (e.repeat) return;
    // Skip while an operator is focused on a form field or an activatable
    // control — typing must not drive playback, and Space on a focused button
    // must stay the button's (F2: preventDefault here suppressed native
    // activation app-wide). Focus is read from activeElement so focus inside a
    // panel reaches the right decision; the event target is the fallback.
    // R-HK-4: keys a focused control NATIVELY consumes keep the full exemption
    // (F2): Space/Enter anywhere, and arrows on the ARIA widgets that own them
    // (tab/tablist/radio/slider — the WAI-ARIA keyboard pattern). Chords and
    // plain letters (R) are not native button keys: editable-only, or every
    // shortcut would die on the button a click leaves focused.
    const subject = document.activeElement ?? (e.target as Element | null);
    const nativeKey =
      e.key === ' ' || e.key === 'Enter' ||
      (e.key.startsWith('Arrow') &&
        subject instanceof Element &&
        subject.closest('[role="tab"],[role="tablist"],[role="radio"],[role="slider"],a[href]') !== null);
    const exempt = nativeKey ? isEditableOrActivatable(subject) : isEditableTarget(subject);
    if (exempt) {
      return;
    }

    if (e.key === ' ') {
      if (history.length === 0) return;
      e.preventDefault();
      if (isLive) {
        onToggleLive(false);
        setIsPlaying(true);
      } else {
        setIsPlaying(!isPlaying);
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (history.length === 0) return;
      const last = history.length - 1;
      const base = isLive ? last : playbackIndex;
      const next = e.key === 'ArrowLeft' ? Math.max(0, base - 1) : Math.min(last, base + 1);
      onToggleLive(false);
      setIsPlaying(false);
      onSeek(next);
    } else if (e.key === 'r' || e.key === 'R') {
      onToggleLive(true);
      setIsPlaying(false);
      if (history.length > 0) onSeek(history.length - 1);
    }
    };
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => handleKeydownRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const maxIndex = Math.max(0, history.length - 1);
  // W59/ISS-32: clamp the index BEFORE indexing. `history[playbackIndex]` with
  // a stale out-of-range playbackIndex (a spacecraft/scenario switch commits
  // `history: []` without resetting the index, twinStore.ts:639) returned
  // undefined and the bar printed '--:--:--' — the operator's only clock
  // readout — for every frame until the next seek happened to land in range.
  const safeIndex = Math.min(Math.max(0, playbackIndex), maxIndex);
  const currentSnapshot = history[safeIndex];
  // A07 NIT-2: keep the frame index while scanning — the old code re-ran
  // history.indexOf(evt) (O(n)) per bookmark per render; this is O(n) once.
  const bookmarkedEvents = useMemo(
    () => history.flatMap((h, i) => (h.eventLabel ? [{ frame: i, evt: h }] : [])),
    [history],
  );
  // A07 MINOR-2: the scrubber's visible position (live rides the newest frame).
  const playheadIndex = isLive ? maxIndex : safeIndex;

  // R-TR-1: drive the recording clock from the displayed playhead. This runs
  // on every COMMIT (a playback tick re-renders the host, a scrub/drag seeks,
  // a keyboard step seeks, LIVE rides the newest frame) and on mount — the
  // bar is always mounted alongside the console, so a recording loaded while
  // the bar is parked still gets its clock synced immediately. `history` is
  // the twin's 1 Hz frame log and each frame is one 1-second step, so the
  // frame's `timeSec` IS the playback time the strips and the BUF readout
  // show. Layout effect, not render: a clock write is an external-store
  // mutation (it notifies point-in-time grading surfaces) and must not run in
  // the render phase. The store no-ops when no recording is loaded and
  // dedupes unchanged clocks, so this is cheap per commit. The mount-time
  // `history` is included as an input so a bar that mounts before the first
  // frame still syncs once frames arrive.
  const playheadFrame = isLive ? history[maxIndex] : history[safeIndex];
  const playheadSec = playheadFrame?.timeSec;
  useLayoutEffect(() => {
    if (playheadSec !== undefined && Number.isFinite(playheadSec)) {
      setRecordingClock(playheadSec);
    }
  }, [playheadSec]);

  return (
    // Below md this bar wraps: phone width cannot hold the 256 px playback
    // cluster + scrubber + a ~500 px metrics cluster in one row (measured:
    // the document grew to 650 px inside a 375 px viewport and the whole MCC
    // page gained a horizontal scroll). Each cluster takes its own line; the
    // metrics cluster wraps internally. From md up this is the original row.
    <div className="bg-mcc-panel/95 backdrop-blur-md border-t border-mcc-line px-4 py-2 flex flex-wrap lg:flex-nowrap items-center justify-between gap-y-1.5 font-mono text-xs z-30 shrink-0 select-none shadow-md">
      {/* Playback Controls */}
      <div className="flex items-center space-x-2 w-64 shrink-0 basis-full lg:basis-auto justify-center lg:justify-start">
        {/* W59/ISS-32: icon-only controls need accessible names. Play/Pause
            and the speed chips announced as bare "button"/"1x" with no state.
            The e2e suite keys off the SCRUBBER label, so these additions are
            additive and cannot collide with it. */}
        <button
          type="button"
          disabled={history.length === 0}
          onClick={() => {
            if (history.length === 0) return;
            if (isLive) {
              onToggleLive(false);
              setIsPlaying(true);
            } else {
              setIsPlaying(!isPlaying);
            }
          }}
          aria-label={!isLive && isPlaying ? 'Pause replay' : 'Play historical telemetry'}
          aria-pressed={!isLive && isPlaying}
          className={`p-1.5 transition border shadow-sm disabled:opacity-40 disabled:cursor-not-allowed ${
            !isLive && isPlaying
              ? 'bg-mcc-caution text-black border-mcc-caution'
              : 'bg-mcc-panel2 text-mcc-info border-mcc-line hover:bg-mcc-line'
          }`}
          title={`${isPlaying ? 'Pause Replay' : 'Play Historical Telemetry'} (Space) · ←/→ step frame · R return live`}
        >
          {!isLive && isPlaying ? <Pause className="w-3.5 h-3.5" aria-hidden="true" /> : <Play className="w-3.5 h-3.5" aria-hidden="true" />}
        </button>

        <button
          type="button"
          onClick={() => {
            onToggleLive(true);
            setIsPlaying(false);
            if (history.length > 0) onSeek(maxIndex);
          }}
          aria-pressed={isLive}
          className={`px-3 py-1 text-[11px] font-bold border transition flex items-center space-x-1.5 shadow-sm ${
            isLive
              ? 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/50 ring-2 ring-mcc-nominal/20'
              : 'bg-mcc-panel2 text-mcc-dim border-mcc-line hover:bg-mcc-line'
          }`}
        >
          <div className={`w-2 h-2 rounded-full ${isLive ? 'bg-mcc-nominal animate-pulse' : 'bg-mcc-dim'}`} />
          <span>{isLive ? 'LIVE · SNAPSHOTS 1 Hz' : 'RETURN LIVE'}</span>
        </button>

        {/* Speed Selector */}
        {!isLive && (
          <div role="group" aria-label="Replay speed" className="flex items-center bg-mcc-panel2 border border-mcc-line p-0.5 text-[10px]">
            {([1, 2, 5] as const).map(s => (
              <button
                key={s}
                type="button"
                aria-label={`Replay at ${s}x speed`}
                aria-pressed={playbackSpeed === s}
                onClick={() => setPlaybackSpeed(s)}
                className={`px-2 py-0.5 font-bold ${playbackSpeed === s ? 'bg-mcc-accent text-mcc-void shadow-sm' : 'text-mcc-dim'}`}
              >
                {s}x
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Center Timeline Scrubber — own line below md, min-w-0 so the slider
          yields instead of forcing the row wider than the viewport. */}
      <div className="basis-full lg:basis-auto lg:flex-1 lg:mx-6 min-w-0 flex items-center space-x-3">
        {/* A07 MINOR-2: the T+ label shows the PLAYHEAD position (what the
            operator is looking at), not the buffer length; MINOR-3:
            mcc-faint for the 10px label (F7: was raw slate-400 — the token
            tier is the measured AA contrast home). */}
        {/* W50: "T+" here once lied — this number is the BUFFER FRAME INDEX
            (1 snapshot = 1 s), not the MET the header chip shows. Label it
            what it is so the header MET and this readout can never again
            read as one clock contradicting the other. */}
        <span className="text-[10px] text-mcc-faint font-semibold shrink-0" title="Replay buffer frame (1 frame = 1 s snapshot)">
          {history.length === 0 ? 'NO DATA' : `BUF #${Math.max(0, playheadIndex).toString().padStart(3, '0')}`}
        </span>

        <div className="relative flex-1 flex items-center">
          <input
            type="range"
            min={0}
            max={maxIndex}
            value={playheadIndex}
            disabled={history.length === 0}
            onChange={(e) => {
              if (history.length === 0) return;
              onToggleLive(false);
              setIsPlaying(false);
              const v = Number(e.target.value);
              if (!Number.isFinite(v)) return;
              onSeek(Math.min(Math.max(0, Math.floor(v)), maxIndex));
            }}
            /* A07 MINOR-2: a bare slider announced only its numeric value to
               screen readers; label + valuetext say what it IS and where the
               playhead sits. */
            aria-label="Telemetry replay position"
            aria-valuetext={`${isLive ? 'LIVE' : 'REPLAY'} frame ${playheadIndex} of ${maxIndex}`}
            className="w-full h-2 bg-mcc-line appearance-none cursor-pointer accent-mcc-info hover:accent-mcc-accent"
          />

          {/* Bookmark Event Markers */}
          {bookmarkedEvents.map(({ frame, evt }) => {
            const posPct = maxIndex > 0 ? (frame / maxIndex) * 100 : 0;
            const seekToBookmark = () => {
              if (history.length === 0) return;
              onToggleLive(false);
              setIsPlaying(false);
              onSeek(frame);
            };
            return (
              /* W59/ISS-32: this was a <div role="button"> — focusable and
                 Enter/Space activatable, but it was not in the document's
                 button order for Tab purposes in every browser and, more
                 concretely, the sibling range input still held the pointer.
                 It is now a real <button type="button">, which restores native
                 activation, removes the hand-rolled key handler, and keeps the
                 existing aria-label (so no query-by-label in another team's
                 test changes). */
              <button
                key={frame}
                type="button"
                style={{ left: `${posPct}%` }}
                className="absolute -top-1 w-2.5 h-4 bg-mcc-critical rounded-sm cursor-pointer hover:scale-125 transition shadow-sm"
                title={evt.eventLabel}
                aria-label={`Jump to event: ${evt.eventLabel}`}
                onClick={seekToBookmark}
              />
            );
          })}
        </div>

        <span className="text-[10px] text-mcc-info font-bold shrink-0">
          {currentSnapshot ? currentSnapshot.timestamp : '--:--:--'}
        </span>
      </div>

      {/* Telemetry Metrics & Export Actions */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0 text-[10px] basis-full lg:basis-auto lg:shrink-0">
        {/* A07 MINOR-4: mcc-faint for the 10px metric label (F7: was raw
            slate-400; the token tier carries the same measured contrast). */}
        <div className="text-mcc-faint font-semibold">
          {history.length === 0 ? (
            <span role="note">NO DATA — buffer empty</span>
          ) : (
            <>BUFFER: <strong className="text-mcc-text">{history.length} frames</strong></>
          )}
        </div>
        {onForkCounterfactual && (
          <button
            onClick={onForkCounterfactual}
            className="px-3 py-1 bg-mcc-info/15 hover:bg-mcc-info/25 text-mcc-crew border border-mcc-info/50 flex items-center space-x-1.5 transition font-bold shadow-sm"
            title="Fork a deterministic counterfactual from the current frame (ADV-01)"
          >
            <GitBranch className="w-3.5 h-3.5 text-mcc-info" />
            <span>Fork Counterfactual</span>
          </button>
        )}
        <button
          onClick={onExportCsv}
          className="px-3 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text border border-mcc-line flex items-center space-x-1.5 transition font-bold shadow-sm"
          title="Export CSV Flight Telemetry"
        >
          <Download className="w-3.5 h-3.5 text-mcc-info" />
          <span>Export CSV</span>
        </button>
        {/* G3: the round-trip. Export produces exactly the shape Load accepts,
            so a team can take their own recording out and back in. */}
        <RecordingImportButton />
      </div>
    </div>
  );
};
