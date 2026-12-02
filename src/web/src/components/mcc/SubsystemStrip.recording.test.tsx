/**
 * MCC R-TR-2 (2026-12-02): with a recording loaded, the SUBSYSTEMS wall must
 * grade the data the strips show — the recording — not the simulator.
 *
 * THE DEFECT. SubsystemStrip read `CHANNEL_EXTRACTORS` directly
 * (SubsystemStrip.tsx:22,61,68). With an imported recording loaded, every strip
 * and the trend bank drew the recording for a channel id while the wall graded
 * the simulator's live value for the SAME id — "two surfaces, one id, different
 * data", exactly the drift `channelResolver.getPanelExtractor` exists to
 * prevent. The wall's grading must resolve through the same seam as the strips.
 *
 * HONESTY CONSTRAINT. The recording extractor answers number | undefined at the
 * recording clock. When the recorded channel has no sample there, the wall must
 * fall to its existing NO DATA face — never invent a value, never fall through
 * to the simulator.
 *
 * ── Why this suite uses the REAL modules ────────────────────────────────────
 * The sibling SubsystemStrip.test.tsx stubs the resolver and the catalog to pin
 * legibility and roll-up laws in isolation. The claim HERE is about agreement
 * between two REAL surfaces (recording store ↔ wall grading), so the resolver,
 * the channel catalog, the subsystem taxonomy and the recording store all run
 * for real; only the twin slice is stubbed (there is no store in jsdom).
 *
 * House style: plain DOM assertions only, NO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import { parseTelemetryCsv } from '../../data/telemetryRecording';
import { clearRecording, loadRecording, setRecordingClock } from '../../state/recordingStore';
import { SubsystemStrip } from './SubsystemStrip';

/* ── fixtures ──────────────────────────────────────────────────────────── */

const h = vi.hoisted(() => ({
  /** The live frame the wall's twin slice returns (a HEALTHY vehicle). */
  state: {} as Record<string, unknown>,
}));

vi.mock('../../state/twinStoreHooks', () => ({
  useTwinSlice: (sel: (s: unknown) => unknown) => sel({ state: h.state }),
}));

/** A nominal live frame: bus 28.1 V (inside warn band 26–30), SOC 76 %,
 *  cells at 22–24 °C, net power positive, load ~1 A. Under the pre-fix code
 *  this frame grades the whole EPS subsystem NOMINAL. */
function nominalSimState(): SatelliteState {
  return {
    timestamp: 1_700_000_000_000,
    battery: {
      busVoltageV: 28.1,
      stateOfChargePct: 76,
      totalCurrentAmps: 1.2,
      netPowerWatts: 12,
      cells: [
        { id: 1, temperatureC: 22.4, status: 'nominal' },
        { id: 2, temperatureC: 22.6, status: 'nominal' },
      ],
    },
  } as unknown as SatelliteState;
}

/** eps-bus-v on the recording's own time axis: 28 (nominal) at t=0, 23.5 V at
 *  t=10 — below the 24 V redline (gradeChannel: critical), while the live
 *  simulator frame above still says 28.1 V nominal. */
const RECORDED_CSV = 'time,eps-bus-v\n0,28\n10,23.5\n20,28.2\n';

function loadFixture(): void {
  const parsed = parseTelemetryCsv(RECORDED_CSV);
  if (!parsed.ok) throw new Error(`fixture rejected: ${JSON.stringify(parsed.errors)}`);
  loadRecording(parsed.recording);
}

beforeEach(() => {
  h.state = nominalSimState() as unknown as Record<string, unknown>;
});

afterEach(() => {
  cleanup();
  clearRecording();
});

/* ── helpers ───────────────────────────────────────────────────────────── */

function gradeOf(id: string): string | null {
  const row = document.querySelector(`[data-subsystem="${id}"]`) as HTMLElement | null;
  return row ? row.getAttribute('data-grade') : null;
}

/* ── tests ─────────────────────────────────────────────────────────────── */

describe('MCC R-TR-2: the wall grades the recording through the panel-extractor seam', () => {
  it('grades from the RECORDED value at the clock — not the simulator’s nominal value', () => {
    loadFixture();
    // Park the playback clock on the recorded out-of-limits sample (t=10 s).
    setRecordingClock(10);
    // Non-vacuity: the simulator frame alone grades EPS nominal (see the
    // control case below for the no-recording half of the proof).
    render(<SubsystemStrip />);

    // RED pre-fix: 'nominal' — the wall read CHANNEL_EXTRACTORS and graded the
    // simulator's 28.1 V while every strip drew the recording's 23.5 V.
    expect(gradeOf('eps')).toBe('critical');
  });

  it('CONTROL: with no recording loaded the same live frame grades NOMINAL', () => {
    // Proves the fixture's simulator frame is genuinely healthy, so the red
    // half above can only flip because the wall now follows the recording.
    render(<SubsystemStrip />);
    expect(gradeOf('eps')).toBe('nominal');
  });

  it('a recorded channel with NO sample at the clock falls to the existing NO DATA face', () => {
    // The recording carries only eps-bus-v; every other EPS channel has no
    // sample in it. The recording extractor returns NaN for those, which must
    // grade as dark (nodata / partial), never as a simulator pass and never as
    // an invented value.
    loadFixture();
    setRecordingClock(10);
    render(<SubsystemStrip />);
    // eps-bus-v is critical at t=10 while the other five EPS channels are dark
    // → the row is CRITICAL (a measured defect outranks darkness).
    expect(gradeOf('eps')).toBe('critical');
    // A subsystem the recording omits ENTIRELY (thermal: sci-bay-temp) is all
    // dark — the NO DATA face, not the simulator's nominal temperature.
    expect(gradeOf('thermal')).toBe('nodata');
  });

  it('at a clock where the recording is nominal in-limits, the wall grades NOMINAL', () => {
    // Clock parked at t=0: recorded 28 V (inside 26–30). eps-bus-v nominal,
    // other EPS channels dark → PARTIAL (the W7 honest middle state), which is
    // exactly what the strips' data supports — and NOT a simulator fall-through
    // for the channels the recording omits.
    loadFixture();
    setRecordingClock(0);
    render(<SubsystemStrip />);
    expect(gradeOf('eps')).toBe('partial');
  });

  it('a SEEK while mounted re-grades the wall at the new playhead (no stale memo)', () => {
    // The strip is already on screen when the operator scrubs. The clock
    // revision must be a MEMO INPUT, not just a subscription: a memo keyed on
    // the twin slice alone returns the pre-seek rows, because the seek moves
    // the clock while `state` stays reference-identical.
    loadFixture();
    setRecordingClock(0);
    render(<SubsystemStrip />);
    expect(gradeOf('eps')).toBe('partial'); // t=0: recorded 28 V nominal

    // RED pre-fix (and red with a [state]-only memo): the seek lands on the
    // recorded 23.5 V sample but the wall keeps grading the t=0 rows.
    act(() => {
      setRecordingClock(10);
    });
    expect(gradeOf('eps')).toBe('critical');
  });
});
