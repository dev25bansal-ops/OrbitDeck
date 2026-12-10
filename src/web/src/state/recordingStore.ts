/**
 * G3 — the imported-recording store.
 *
 * A loaded recording is a THIRD source of channel values, alongside the bundled
 * catalog and an active spacecraft profile (G1). The console panels never learn
 * about it: they call `getExtractor(id)` and now may receive an extractor whose
 * output is read from the recording rather than the twin's live state.
 *
 * WHY A STORE AND NOT A PROP. The console samples channels at 1 Hz through
 * `panelSampling` and `ConsoleLayout`, both of which call the resolver directly.
 * Threading a recording through forty components would be a large diff with a
 * high chance of one panel missing it — the "surface that looks complete" defect
 * this project keeps finding. A module-level source the resolver consults means
 * every panel gets imported data the moment it is loaded, with no per-panel
 * opt-in to forget.
 */

import type { TelemetryRecording } from '../data/telemetryRecording';
import { sampleAt } from '../data/telemetryRecording';

let active: TelemetryRecording | null = null;
/** Synthetic playback clock, seconds from the start of the recording. */
let clockSec = 0;
/**
 * Monotonic revision, bumped on every load/clear.
 *
 * WHY A COUNTER AND NOT A SUBSCRIPTION. Console tiles compute their strips in a
 * `useMemo` keyed on `[defs, history]`. Load a recording and neither changes —
 * the twin's history is untouched — so the memo returns its cached result and
 * the panels keep showing "not telemetered" even though the store holds data.
 * Exposing a revision lets a tile add it to its dependency list and recompute on
 * load, without pulling every console surface into a new subscription model.
 */
let revision = 0;
const listeners = new Set<() => void>();
/**
 * R-TR-1 (2026-12-02): playhead subscribers — a SECOND, deliberately separate
 * listener set for clock movement.
 *
 * The load/clear `revision` above is consumed by memo keys that rescan whole
 * series (every docked strip folds the recording per revision). Folding clock
 * movement into it would re-scan every strip series at the replay cadence
 * (up to 5 Hz) for no reason — the strips draw the full recording regardless
 * of the clock. But surfaces that grade a POINT-IN-TIME value (the wall's
 * SubsystemStrip) must re-grade when the playhead moves. This channel carries
 * exactly that movement and nothing else, so only point-in-time readers pay
 * for it.
 */
let clockRevision = 0;
const clockListeners = new Set<() => void>();

function notify(): void {
  revision += 1;
  for (const l of [...listeners]) {
    try {
      l();
    } catch (err) {
      console.error('[recordingStore] subscriber failed', err);
    }
  }
}

/** Subscribe to load/clear. Returns an unsubscribe function. */
export function subscribeRecording(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current revision; a tile depends on this to recompute when data changes. */
export function getRecordingRevision(): number {
  return revision;
}

/** Subscribe to PLAYHEAD movement (setRecordingClock). Separate from
 *  subscribeRecording — see the clockListeners note above. */
export function subscribeRecordingClock(listener: () => void): () => void {
  clockListeners.add(listener);
  return () => clockListeners.delete(listener);
}

/** Monotonic count of accepted clock changes; stable snapshot for
 *  useSyncExternalStore consumers that re-grade at the playhead. */
export function getRecordingClockRevision(): number {
  return clockRevision;
}

export function loadRecording(recording: TelemetryRecording): void {
  active = recording;
  clockSec = 0;
  notify();
}

export function clearRecording(): void {
  active = null;
  clockSec = 0;
  notify();
}

export function getRecording(): TelemetryRecording | null {
  return active;
}

export function hasRecording(): boolean {
  return active !== null;
}

export function getRecordingClock(): number {
  return clockSec;
}

export function setRecordingClock(sec: number): void {
  if (!active) return;
  // Clamp into the recording's own span. A clock past the end would sample the
  // last value forever and look like a hung console.
  const last = active.timesSec[active.timesSec.length - 1] ?? 0;
  const next = Math.max(0, Math.min(last, sec));
  // Dedupe: the replay bar may call this every commit (render or tick) while
  // the playhead has not actually moved; point-in-time readers must not
  // re-grade for a clock that says the same thing.
  if (!Number.isFinite(next) || next === clockSec) return;
  clockSec = next;
  clockRevision += 1;
  for (const l of [...clockListeners]) {
    try {
      l();
    } catch (err) {
      console.error('[recordingStore] clock subscriber failed', err);
    }
  }
}

/**
 * Build an extractor that reads one channel from the active recording.
 *
 * The signature matches a normal channel extractor (state → number), but the
 * `state` argument is IGNORED: an imported recording does not care what the
 * simulated twin is doing. That is the point — the console shows the team's
 * data, not the simulator's.
 *
 * Returns undefined when the recording has no such channel, so the panel
 * renders NO DATA rather than a fabricated series.
 */
export function recordingExtractor(channel: string): ((state: unknown) => number) | undefined {
  if (!active || !active.samples.has(channel)) return undefined;
  const recording = active;
  return () => {
    const v = sampleAt(recording, channel, clockSec);
    // A missing sample must not become 0: return NaN and let the panel's own
    // finite-guard render it as no-reading. Returning 0 would draw a real line
    // at zero for data that does not exist.
    return v === undefined ? NaN : v;
  };
}
