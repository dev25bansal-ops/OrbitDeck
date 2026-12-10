/**
 * MCC R-TR-1 (2026-12-02): the imported recording's playback clock must follow
 * the replay bar's playhead.
 *
 * THE DEFECT. The F5 change made the trend recorder sample loaded recordings
 * through `getPanelExtractor` → `recordingExtractor` → `sampleAt(recording,
 * channel, clockSec)`. But `recordingStore.setRecordingClock` had ZERO
 * production callers, so `clockSec` sat at 0 forever: every 1 Hz trend tick
 * pushed the recording's t=0 value stamped at the live frame timestamp — a
 * flat line of the recording's FIRST sample published as REC data, while every
 * strip drew the recording's real series for the same channel id.
 *
 * THE SEAM. There is exactly ONE playback time on the console: the replay
 * bar's playhead (the frame the scrubber and the BUF # readout show). The bar
 * now drives `setRecordingClock(playhead.timeSec)` on every commit — per seek
 * and per playback tick — so a loaded recording's trend point at the displayed
 * time T is the recorded value at T. This suite pins that wiring end to end:
 * the REAL bar drives the REAL store, and the REAL trend recorder samples
 * through the real resolver seam.
 *
 * Pre-fix capture: with playback advanced to frame 10 s, the ingested trend
 * value was 24 — the recording's t=0 sample — not 24.5 (the recorded value at
 * 10 s). Verbatim from the red run:
 *
 *   AssertionError: expected 24 to be 24.5 // Object.is equality
 *
 * House style: plain DOM assertions only, NO jest-dom matchers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TelemetrySnapshot } from '../../types/replay';
import type { SatelliteState } from '../../types/satellite';
import { TelemetryReplayBar } from './TelemetryReplayBar';
import { parseTelemetryCsv } from '../../data/telemetryRecording';
import { clearRecording, getRecordingClock, loadRecording } from '../../state/recordingStore';
import { TrendRecorder } from '../../state/trendRecorder';
import type { TrendFeedSnapshot } from '../../state/trendRecorder';

/* ── fixtures ──────────────────────────────────────────────────────────── */

const state = {} as TelemetrySnapshot['state'];

/** 21 one-second frames, mission seconds 0..20 — one frame per playback tick. */
const HISTORY_21: TelemetrySnapshot[] = Array.from({ length: 21 }, (_, i) => ({
  timeSec: i,
  timestamp: `T+0:${String(i).padStart(2, '0')}`,
  state,
  isAlarmActive: false,
}));

/** eps-bus-v on the recording's own time axis; the simulator stream below says
 *  28.1 V, so a t=0 (or simulator) leak is unmistakable against 24/24.5/25. */
const RECORDED_CSV = 'time,eps-bus-v\n0,24\n10,24.5\n20,25\n';

function loadFixture(): void {
  const parsed = parseTelemetryCsv(RECORDED_CSV);
  if (!parsed.ok) throw new Error(`fixture rejected: ${JSON.stringify(parsed.errors)}`);
  loadRecording(parsed.recording);
}

/** The live frame the twin streams — the simulator's bus voltage. */
function simState(timestamp: number): SatelliteState {
  return {
    timestamp,
    battery: {
      busVoltageV: 28.1,
      stateOfChargePct: 76,
      cells: [{ temperatureC: 22.4 }],
    },
  } as unknown as SatelliteState;
}

/** One recorder ingest through the REAL resolver seam. */
function ingestOne(ts: number): TrendFeedSnapshot {
  return { history: [{ state: simState(ts) }], isLive: true };
}

/**
 * The host harness from the lifecycle suite: the bar reads its frame index
 * from a ref refreshed on commit (BUG-01), so the parent must actually
 * re-render for a tick to advance — `onSeek` mirrors the index back, which is
 * what the real host (twinStore) does.
 */
function mount(over: { isLive: boolean; playbackIndex: number }): {
  onSeek: ReturnType<typeof vi.fn>;
  rerender: () => void;
} {
  const onSeek = vi.fn();
  const onToggleLive = vi.fn();
  const onExportCsv = vi.fn();
  const ref = { current: { index: over.playbackIndex } };

  const seek = (i: number): void => {
    onSeek(i);
    ref.current.index = i;
  };

  const view = render(
    <TelemetryReplayBar
      history={HISTORY_21}
      isLive={over.isLive}
      playbackIndex={ref.current.index}
      onToggleLive={onToggleLive}
      onSeek={seek}
      onExportCsv={onExportCsv}
    />,
  );

  const rerender = (): void => {
    view.rerender(
      <TelemetryReplayBar
        history={HISTORY_21}
        isLive={over.isLive}
        playbackIndex={ref.current.index}
        onToggleLive={onToggleLive}
        onSeek={seek}
        onExportCsv={onExportCsv}
      />,
    );
  };

  return { onSeek, rerender };
}

afterEach(() => {
  cleanup();
  clearRecording();
  vi.useRealTimers();
});

describe('MCC R-TR-1: the replay playhead drives the recording clock', () => {
  it('advanced playback to T makes the ingested trend point the recorded value at T', () => {
    vi.useFakeTimers();
    loadFixture();
    const h = mount({ isLive: false, playbackIndex: 0 });

    // Start playback the way an operator does (the play button, not a prop).
    fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
    for (let i = 0; i < 10; i += 1) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      h.rerender();
    }

    // Non-vacuity: the transport really advanced the playhead.
    expect(h.onSeek.mock.calls.length).toBeGreaterThan(0);

    const rec = new TrendRecorder();
    rec.ingestSnapshot(ingestOne(1_700_000_000_000));
    const series = rec.getSeries('eps-bus-v');
    expect(series).toHaveLength(1);
    // RED pre-fix: 24 — the recording's t=0 value pushed onto a live-stamped
    // frame at a forever-0 clock. The displayed time is 10 s, so the trend
    // point must be the recorded value there.
    expect(series[0]!.value).toBe(24.5);
    // The ring keeps the FEED's time axis (one point per 1 Hz frame).
    expect(series[0]!.tMs).toBe(1_700_000_000_000);
    // The one playback clock now reads T = 10 s (the displayed frame).
    expect(getRecordingClock()).toBe(10);
  });

  it('loading a recording while already parked syncs without moving the playhead', () => {
    const h = mount({ isLive: false, playbackIndex: 10 });
    act(loadFixture);

    expect(h.onSeek).not.toHaveBeenCalled();
    expect(getRecordingClock()).toBe(10);
    const rec = new TrendRecorder();
    rec.ingestSnapshot(ingestOne(1_700_000_000_000));
    expect(rec.getSeries('eps-bus-v')[0]!.value).toBe(24.5);
  });

  it('mounting mid-playback with a recording already loaded syncs the clock immediately', () => {
    loadFixture();
    mount({ isLive: false, playbackIndex: 10 });

    const rec = new TrendRecorder();
    rec.ingestSnapshot(ingestOne(1_700_000_000_000));
    // RED pre-fix: 24 (clock parked at 0 and never driven).
    expect(rec.getSeries('eps-bus-v')[0]!.value).toBe(24.5);
    expect(getRecordingClock()).toBe(10);
  });

  it('in LIVE mode the playhead rides the newest frame, and so does the clock', () => {
    loadFixture();
    mount({ isLive: true, playbackIndex: 0 });

    const rec = new TrendRecorder();
    rec.ingestSnapshot(ingestOne(1_700_000_000_000));
    // RED pre-fix: 24 — again the t=0 value, not the recording's end value.
    expect(rec.getSeries('eps-bus-v')[0]!.value).toBe(25);
    // The bar's displayed playhead is maxIndex (frame 20 → 20 s), clamped by
    // the recording's own span (its last sample is at 20 s).
    expect(getRecordingClock()).toBe(20);
  });
});
