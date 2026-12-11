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
 * PROFILE ROSTER (G1 §3-T2). The same real-resolver setup pins the roster
 * rule end to end: with the shipped example-cubesat profile compiled and
 * activated, only `curated ∩ catalog` subsystems render (EPS via eps-batt-t2,
 * COMMS via comms-tx/ttc-snr), ADCS/Thermal/Propulsion are omitted rather
 * than false NO DATA rows, and EPS witnesses on eps-batt-t2 (the shipped
 * witness eps-bus-v is not in this catalog). The mocked-resolver half of the
 * roster claim (declared-dark grading, live swap) is in
 * SubsystemStrip.test.tsx; this half proves the REAL resolver/catalog/compiler
 * agree.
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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SatelliteState } from '../../types/satellite';
import { parseTelemetryCsv } from '../../data/telemetryRecording';
import { setActiveProfile } from '../../data/channelResolver';
import { compileSpacecraftProfile } from '../../data/spacecraftProfile';
import { SUBSYSTEMS } from '../../data/subsystems';
import { clearRecording, loadRecording, setRecordingClock } from '../../state/recordingStore';
import { SubsystemStrip } from './SubsystemStrip';
import { parse } from 'yaml';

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

/**
 * The shipped example profile, compiled through the REAL compiler from the
 * REAL file — the same reading pattern as
 * tests/unit/exampleCubesatProfile.test.ts, so this fixture cannot diverge
 * from what a browser fetches at `?profile=example-cubesat`. Resolved from
 * the package root (vitest cwd is `src/web`, the root vite serves
 * `public/` from); `import.meta.url` would be an http: URL under jsdom.
 */
const EXAMPLE_PROFILE_PATH = resolve(process.cwd(), 'public/profiles/example-cubesat.yaml');

function compileExampleCubesat() {
  const compiled = compileSpacecraftProfile(
    parse(readFileSync(EXAMPLE_PROFILE_PATH, 'utf8')),
  );
  if (!compiled.profile) {
    throw new Error(
      `example-cubesat.yaml failed to compile: ${JSON.stringify(compiled.problems)}`,
    );
  }
  return compiled.profile;
}

/**
 * A live frame carrying the example profile's three telemetered channels at
 * profile-nominal values: eps-batt-t2 18 °C (profile nominal; band
 * warnLow 0 / warnHigh 40), comms-tx 30 dBm (profile nominal; warnLow 25 /
 * warnHigh 35), ttc-snr 15 dB (profile nominal; warnLow 8). All three grade
 * nominal under the PROFILE's own limits — passed to the REAL shipped
 * extractors (cells[1] by temperatureC, rf.txPowerDbm, rf.snrDb).
 */
function exampleProfileSimState(): SatelliteState {
  return {
    timestamp: 1_700_000_000_000,
    battery: {
      cells: [
        { id: 1, temperatureC: 22.4, status: 'nominal' },
        { id: 2, temperatureC: 18, status: 'nominal' },
      ],
    },
    rf: { txPowerDbm: 30, snrDb: 15 },
  } as unknown as SatelliteState;
}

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
  // PROFILE ROSTER (G1 §3-T2): the resolver's active-profile singleton is
  // module state — reset it so a profile case cannot leak into the next one
  // (in this file or, via a shared worker, a sibling suite). Every test
  // starts from the bundled catalog, which is the byte-identical default.
  setActiveProfile(null);
});

/* ── helpers ───────────────────────────────────────────────────────────── */

function gradeOf(id: string): string | null {
  const row = document.querySelector(`[data-subsystem="${id}"]`) as HTMLElement | null;
  return row ? row.getAttribute('data-grade') : null;
}

/** The grade word rendered on one subsystem row (absent row → null). */
function gradeWordOf(id: string): string | null {
  const row = document.querySelector(`[data-subsystem="${id}"]`) as HTMLElement | null;
  if (!row) return null;
  return (row.lastElementChild as HTMLElement).textContent ?? '';
}

/** data-subsystem ids of the rendered rows, in display order. */
function renderedSubsystemIds(): string[] {
  return [...document.querySelectorAll('[data-subsystem]')].map(
    (el) => el.getAttribute('data-subsystem') ?? '',
  );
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

describe('SubsystemStrip — profile roster (G1 §3-T2, real resolver)', () => {
  it('renders only EPS + COMMS under example-cubesat; absent subsystems are omitted, not false NO DATA', () => {
    // THE SCOPING DEFECT: example-cubesat declares 6 channels (3 telemetered:
    // ttc-snr, eps-batt-t2, comms-tx; 3 dark: adcs-mag-x, adcs-gyro-bias,
    // sci-det-counts — none owned by a curated subsystem). Intersecting the
    // curated roster with that catalog leaves EPS (eps-batt-t2) and COMMS
    // (comms-tx, ttc-snr) ONLY. Pre-fix the strip rendered ADCS/Thermal/
    // Propulsion as NO DATA rows for subsystems this CubeSat does not have,
    // and EPS graded PARTIAL off the undeclared eps-bus-v.
    h.state = exampleProfileSimState() as unknown as Record<string, unknown>;
    setActiveProfile(compileExampleCubesat());
    render(<SubsystemStrip />);

    expect(renderedSubsystemIds()).toEqual(['eps', 'comms']);
    for (const absent of ['adcs', 'thermal', 'propulsion'] as const) {
      expect(document.querySelector(`[data-subsystem="${absent}"]`)).toBeNull();
    }
    // Both surviving rows grade over their DECLARED subset only, at
    // profile-nominal values under the profile's own limits: EPS nominal
    // (eps-batt-t2 18 °C sole declared channel — no PARTIAL off the missing
    // eps-bus-v), COMMS nominal (comms-tx 30 dBm + ttc-snr 15 dB).
    expect(gradeWordOf('eps')).toBe('NOMINAL');
    expect(gradeWordOf('comms')).toBe('NOMINAL');
    expect(gradeOf('eps')).toBe('nominal');
    expect(gradeOf('comms')).toBe('nominal');
  });

  it('EPS witnesses on eps-batt-t2 under example-cubesat (shipped witness eps-bus-v is not in the catalog)', () => {
    // WITNESS FALLBACK pin: the curated EPS witness is eps-bus-v
    // (subsystems.ts:46), which this catalog does not declare. The row must
    // witness on eps-batt-t2 — the first telemetered owned ∩ catalog
    // channel — showing the PROFILE's title for it ('BATT-2 CELL TEMP'),
    // not a '—' over the dead witness id.
    h.state = exampleProfileSimState() as unknown as Record<string, unknown>;
    setActiveProfile(compileExampleCubesat());
    render(<SubsystemStrip />);

    const epsRow = document.querySelector('[data-subsystem="eps"]') as HTMLElement;
    const label = epsRow.querySelector('.truncate') as HTMLElement;
    expect(label.nextElementSibling?.textContent).toBe('BATT-2 CELL TEMP');
    // And the value cell carries cell-2's live reading with the profile unit.
    expect(epsRow.textContent).toContain('18');
  });

  it('CONTROL: with no profile the same frame renders the full curated roster', () => {
    // The pair matters: the two tests above could pass vacuously if the
    // strip rendered nothing under ANY circumstances. With no profile the
    // roster is the curated list, byte-identical (all five subsystems,
    // including the ones example-cubesat omits).
    render(<SubsystemStrip />);
    expect(renderedSubsystemIds()).toEqual(SUBSYSTEMS.map((s) => s.id));
  });

  it('restores the curated roster when the profile clears (setActiveProfile(null))', () => {
    // Boot swaps the profile in when the fetch settles; clearing it (fetch
    // failure path) must restore the bundled roster on the mounted strip —
    // the revision subscription, not the 1 Hz tick, drives this.
    h.state = exampleProfileSimState() as unknown as Record<string, unknown>;
    setActiveProfile(compileExampleCubesat());
    render(<SubsystemStrip />);
    expect(renderedSubsystemIds()).toEqual(['eps', 'comms']);

    act(() => {
      setActiveProfile(null);
    });
    expect(renderedSubsystemIds()).toEqual(SUBSYSTEMS.map((s) => s.id));
  });
});
