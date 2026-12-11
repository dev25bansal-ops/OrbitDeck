/**
 * MISSION-COMP audit (chart + stamp integrity) — MissionDebriefModal.
 *
 * The mcc wave pinned a NaN-gap defect on the StripChart (a DIFFERENT component). This
 * modal is a separate recharts LineChart that had never been audited for the same class.
 * Two distinct hazards were found here, both deterministic:
 *
 *   (a) NaN/Infinity sample in the plotted series — `chartData` was built with
 *       `?? null`, which maps ABSENT (undefined) to a gap but leaves a present NaN AS NaN
 *       (`NaN ?? null === NaN`). recharts then plots that sample as a spike/dip, not a
 *       gap. The verdict SUMMARY has the same class one level up: `peakRw2CurrentAmps
 *       .branch.toFixed(2)` and `.socAtEndPct.branch.toFixed(1)` print the literal string
 *       "NaN" for a non-finite figure (a NaN peak is reachable: `peak` in branchSimulator
 *       is a `Math.max` reduce, so one NaN poisons the whole peak — and the result is
 *       structured-cloned back from the physics worker, which PRESERVES NaN).
 *
 *   (c) fork-window stamp — the out-of-window prose rendered `T+${initialForkTimeSec
 *       .toFixed(0)} s`, so a NEGATIVE preselect ("fork before launch") prints the
 *       malformed `T+-5 s`; the chart XAxis tick / Tooltip label format the sampled `t`,
 *       so a non-finite `t` prints `T+NaN`. Both are unsigned mission-elapsed stamps that
 *       must clamp negatives and print a placeholder for non-finite.
 *
 * (b) ZERO-data run (empty history): walked here and found CLEAN — `fork` is undefined,
 * the RUN button is disabled, no result/chart ever mounts, and the only T+ label is the
 * fork readout which already degrades to "T+—". Pinned against a plausible regression
 * (a readout that rendered "T+NaN" for an absent frame).
 *
 * THE FIX. `finiteOrGap` (a present non-finite → null gap, finite passes through),
 * `fmtFig` (a non-finite verdict figure → "—" placeholder, never "NaN"), and
 * `fmtForkSec`/`fmtTPlusSec` (unsigned clamp + non-finite placeholder) — see the component.
 *
 * Method note: the simulator is mocked at the module boundary (the seam
 * MissionDebriefModal.debrief1.test.tsx already uses) and the twin store is mocked to a
 * fixed history. recharts is replaced by a DATA-FIDEL stand-in: it records the `data`
 * array the component hands it, renders each row's series values (so a NaN sample is
 * visible as the text "NaN" vs a gap as "null"), and drives the real tick/tooltip
 * formatters over that data so the stamp assertions land on rendered labels. No pixels,
 * no geometry — everything asserted is the DOM text the operator would read.
 *
 * Gate policy (house rule): ZERO jest-dom matchers — plain DOM/string assertions, scoped
 * to the specific element (element existence asserted before a negative text claim).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionDebriefModal } from './MissionDebriefModal';
import { runCounterfactualAsync } from '../../sim/branchSimulator';
import type { BranchResult, BranchSeriesPoint } from '../../sim/branchSimulator';

const H = vi.hoisted(() => {
  const make = (t: number) => ({
    timeSec: t,
    timestamp: '00:00:00',
    missionStartMs: 1_700_000_000_000,
    state: { timestamp: 1_700_000_000_000 + t * 1000 },
    isAlarmActive: false,
  });
  return {
    history: [62, 63, 64].map(make),
    getHistory: () => H.history,
    getMissionEventJournal: () => [],
    getActiveScenario: () => ({ title: 'chart-integrity fixture scenario' }),
  };
});

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    getHistory: H.getHistory,
    getMissionEventJournal: H.getMissionEventJournal,
    getActiveScenario: H.getActiveScenario,
  },
}));

vi.mock('../../sim/branchSimulator', () => ({
  runCounterfactualAsync: vi.fn(),
}));
const runMock = vi.mocked(runCounterfactualAsync);

// recharts stand-in: capture the data the component plots and drive its real
// tick/tooltip formatters over it. Context carries `data` from LineChart to the axes.
vi.mock('recharts', async () => {
  const React = await import('react');
  const Ctx = React.createContext<Record<string, unknown>[]>([]);
  const vals = (r: Record<string, unknown>): string =>
    `${r.baselineRw2}|${r.branchRw2}|${r.baselineRate}|${r.branchRate}`;
  return {
    LineChart: ({ data, children }: { data?: Record<string, unknown>[]; children?: React.ReactNode }) => (
      <div data-testid="chart">
        <Ctx.Provider value={data ?? []}>
          <div data-testid="chart-values">
            {(data ?? []).map((r, i) => <span key={i} data-testid="datum">{vals(r)}</span>)}
          </div>
          {children}
        </Ctx.Provider>
      </div>
    ),
    XAxis: ({ dataKey, tickFormatter }: { dataKey?: string; tickFormatter?: (v: unknown) => string }) => {
      const data = React.useContext(Ctx);
      return (
        <div data-testid="xaxis">
          {data.map((r, i) => <span key={i}>{tickFormatter ? tickFormatter(r[dataKey ?? 't']) : String(r[dataKey ?? 't'])}</span>)}
        </div>
      );
    },
    Tooltip: ({ labelFormatter }: { labelFormatter?: (v: unknown) => string }) => {
      const data = React.useContext(Ctx);
      return (
        <div data-testid="tooltip-labels">
          {data.map((r, i) => <span key={i}>{labelFormatter ? labelFormatter(r.t) : String(r.t)}</span>)}
        </div>
      );
    },
    Line: ({ name }: { name?: string }) => <span data-testid="line">{name}</span>,
    YAxis: () => null,
    CartesianGrid: () => null,
    Legend: () => null,
    ReferenceLine: () => null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  };
});

/** A complete, self-consistent BranchResult; tests override the poisoned fields. */
const cleanPoint = (t: number): BranchSeriesPoint => ({
  t, rw2CurrentAmps: 0.38, bodyRateMagDegS: 0.01, batterySocPct: 92, globalHealth: 96,
});
const resultFor = (over: { baseline?: BranchSeriesPoint[]; summary?: Partial<BranchResult['summary']> } = {}): BranchResult => {
  const baseline = over.baseline ?? [cleanPoint(62), cleanPoint(63), cleanPoint(64)];
  return {
    fromMissionTimeSeconds: 62,
    horizonSeconds: 120,
    baseline,
    branch: baseline.map((p) => ({ ...p })),
    baselineEvents: [],
    branchEvents: [],
    summary: {
      peakRw2CurrentAmps: { branch: 0.38, baseline: 0.41 },
      settleTimeSeconds: { branch: 40, baseline: null },
      socAtEndPct: { branch: 91.0, baseline: 88.0 },
      verdict: 'stub verdict',
      ...over.summary,
    },
  };
};

/** Visible toast nodes — root children excluding the announcer live region
 *  (#orbitdeck-toast-announcer), which alone carries role="status" post gap#6
 *  and a `${message} (${seq})` text suffix (utils/toast.ts). Mirrors
 *  MissionDebriefModal.test.tsx's toastNodes helper. */
const toastNodes = (): Element[] => {
  const root = document.getElementById('orbitdeck-toast-root');
  if (!root) return [];
  return Array.from(root.children).filter((el) => el.id !== 'orbitdeck-toast-announcer');
};
const verdictLegend = (): string | null =>
  Array.from(document.querySelectorAll('legend'))
    .map((l) => (l.textContent ?? '').trim())
    .find((t) => t.startsWith('3 ·')) ?? null;
const runAndWait = async (): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: /RUN COUNTERFACTUAL/ }));
  await waitFor(() => expect(verdictLegend()).not.toBeNull());
};
/** The rendered chart data rows (the series the component hands recharts). */
const datumTexts = (): string[] =>
  Array.from(document.querySelectorAll('[data-testid="datum"]')).map((d) => d.textContent ?? '');

beforeEach(() => {
  H.history = [62, 63, 64].map((t) => ({
    timeSec: t, timestamp: '00:00:00',
    missionStartMs: 1_700_000_000_000,
    state: { timestamp: 1_700_000_000_000 + t * 1000 },
    isAlarmActive: false,
  }));
  runMock.mockResolvedValue(resultFor());
  document.getElementById('orbitdeck-toast-root')?.remove();
});

afterEach(() => {
  cleanup();
  runMock.mockReset();
  document.getElementById('orbitdeck-toast-root')?.remove();
});

describe('MISSION-COMP (a) · a non-finite sample is a gap, a non-finite figure is not "NaN"', () => {
  it('hands a NaN sample to the chart as a GAP (null), not a spike', async () => {
    // Poison the MIDDLE sample of both series (rw2 + body rate). Pre-fix, `NaN ?? null`
    // === NaN, so the datum recharts received carried a NaN and the stand-in renders it
    // as the text "NaN" (a plotted spike). Post-fix `finiteOrGap` turns it into null (gap).
    const baseline = [
      cleanPoint(62),
      { t: 63, rw2CurrentAmps: Number.NaN, bodyRateMagDegS: Number.NaN, batterySocPct: 92, globalHealth: 96 },
      cleanPoint(64),
    ];
    runMock.mockResolvedValueOnce(resultFor({ baseline }));
    render(<MissionDebriefModal onClose={() => {}} />);
    await runAndWait();

    const rows = datumTexts();
    expect(rows).toHaveLength(3);
    // Non-vacuous: the region is present and populated (a clean datum rendered a number).
    expect(rows[0]).toContain('0.38');
    // RED on revert: the poisoned row would read "NaN|NaN|NaN|NaN" (a spike); the fix
    // nulled all four fields, so the row reads "null" (a gap) and no "NaN" appears anywhere.
    expect(rows[1]).toBe('null|null|null|null');
    const all = datumTexts().join(' ');
    expect(all).not.toContain('NaN');
    expect(all).toContain('null');
  });

  it('a non-finite verdict figure prints a placeholder, never the literal string "NaN"', async () => {
    // `peak` is a Math.max reduce — one NaN sample poisons the whole peak; `socAtEndPct`
    // reads the last sample. Both can be non-finite. Pre-fix `NaN.toFixed(2)` === "NaN".
    runMock.mockResolvedValueOnce(
      resultFor({ summary: { peakRw2CurrentAmps: { branch: Number.NaN, baseline: 0.41 }, socAtEndPct: { branch: Number.NaN, baseline: 88.0 } } }),
    );
    const { container } = render(<MissionDebriefModal onClose={() => {}} />);
    await runAndWait();

    const figure = (label: string) => Array.from(container.querySelectorAll('dl dt'))
      .find((term) => term.textContent === label)?.parentElement?.querySelector('dd');
    const peak = figure('Peak RW-2');
    const soc = figure('End SoC');
    expect(peak, 'peak summary value must render').toBeTruthy();
    expect(soc, 'soc summary value must render').toBeTruthy();
    // RED on revert: both values would contain the literal "NaN".
    expect(peak!.textContent).not.toContain('NaN');
    expect(soc!.textContent).not.toContain('NaN');
    // The placeholder carries the unit, so the figure reads as "absent", not as a value.
    expect(peak!.textContent).toContain('— A');
    expect(soc!.textContent).toContain('—%');
    // The FINITE baseline side is untouched — the guard must not clobber a real number.
    expect(peak!.textContent).toContain('0.41 A');
  });
});

describe('MISSION-COMP (c) · fork-window stamps are unsigned and non-finite-safe', () => {
  it('a NEGATIVE preselect ("fork before launch") clamps to T+0, not "T+-5 s"', async () => {
    // -5 < history[0] (62) → the out-of-window notice fires. Pre-fix it rendered
    // `T+${(-5).toFixed(0)} s` === "T+-5 s". The mission clock is unsigned from T+0.
    const { container } = render(<MissionDebriefModal onClose={() => {}} initialForkTimeSec={-5} />);
    const toasts = toastNodes();
    expect(toasts.length).toBe(1);
    // RED on revert: the toast would read "Fork frame T+-5 s has scrolled out ...".
    expect(toasts[0].textContent).toContain('T+0 s');
    expect(toasts[0].textContent).not.toContain('T+-5 s');
    expect(toasts[0].textContent).not.toContain('T+-');
    // The retarget to the oldest frame is intact.
    const strong = container.querySelector('input[type="range"]')?.closest('label')?.querySelector('strong');
    expect(strong?.textContent).toBe('T+62');
  });

  it('the chart tick and tooltip do not print "T+NaN" for a non-finite sampled t', async () => {
    // chartData.t comes from the sampled mission time (fork + elapsed); a non-finite fork
    // frame state is the way it could be non-finite. Pre-fix `T+${NaN.toFixed(0)}` === "T+NaN".
    const baseline = [
      { t: Number.NaN, rw2CurrentAmps: 0.38, bodyRateMagDegS: 0.01, batterySocPct: 92, globalHealth: 96 },
      cleanPoint(63),
      cleanPoint(64),
    ];
    runMock.mockResolvedValueOnce(resultFor({ baseline }));
    const { container } = render(<MissionDebriefModal onClose={() => {}} />);
    await runAndWait();

    const xaxis = container.querySelector('[data-testid="xaxis"]');
    const tooltip = container.querySelector('[data-testid="tooltip-labels"]');
    expect(xaxis, 'x-axis rendered').toBeTruthy();
    expect(tooltip, 'tooltip rendered').toBeTruthy();
    // RED on revert: both would contain the literal "T+NaN".
    expect(xaxis!.textContent).not.toContain('T+NaN');
    expect(tooltip!.textContent).not.toContain('T+NaN');
    // The placeholder is present (non-vacuity): the poisoned t stamped as "T+—".
    expect(xaxis!.textContent).toContain('T+—');
    expect(tooltip!.textContent).toContain('T+— s');
  });

  it('a non-finite result fork instant does not stamp the verdict legend as "T+NaN"', async () => {
    runMock.mockResolvedValueOnce({ ...resultFor(), fromMissionTimeSeconds: Number.NaN });
    render(<MissionDebriefModal onClose={() => {}} />);
    await runAndWait();
    const legend = verdictLegend();
    expect(legend, 'verdict legend must render').toBeTruthy();
    // RED on revert: `NaN.toFixed(0)` === "NaN" → "fork at T+NaN s".
    expect(legend!).not.toContain('T+NaN');
    expect(legend!).toContain('T+—');
  });
});

describe('MISSION-COMP (b) · zero-data run (a scenario opened and closed)', () => {
  it('empty history: no chart, no NaN label, RUN disabled, fork readout degrades to T+—', () => {
    H.history = [];
    const { container } = render(<MissionDebriefModal onClose={() => {}} />);

    // No result has run, so no chart may render.
    expect(container.querySelector('[data-testid="chart"]')).toBeNull();
    // The fork readout is the only T+ label on this path — it must degrade, not go NaN.
    const strong = container.querySelector('input[type="range"]')?.closest('label')?.querySelector('strong');
    expect(strong, 'fork readout must render').toBeTruthy();
    // RED on revert if the readout ever formatted an absent frame's time: "T+—".
    expect(strong!.textContent).toBe('T+—');
    expect(container.textContent).not.toContain('NaN');
    // RUN cannot start a run with no fork frame.
    const run = screen.getByRole('button', { name: /RUN COUNTERFACTUAL/ }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
  });
});
