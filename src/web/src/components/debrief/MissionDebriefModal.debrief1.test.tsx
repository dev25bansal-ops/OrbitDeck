/**
 * W59 (DEBRIEF-1) — a verdict must describe the run that produced it.
 *
 * THE DEFECT. `MissionDebriefModal` holds one `result` state and clears it nowhere. Changing
 * the fork frame (`forkIdx`) or the horizon (`horizonS`) does NOT invalidate it, and the
 * result panel re-renders with its ORIGINAL header — "3 · Verdict — fork at T+62 s, horizon
 * 120 s" — while the two controls above it now read T+65 s / 60 s. The operator slides the
 * fork to a different moment and the panel below keeps confidently reporting the old
 * comparison.
 *
 * WHY THIS IS NOT COSMETIC IN THIS DIALOG. The header sentence is built from
 * `result.fromMissionTimeSeconds` and `result.horizonSeconds` — fields the simulator
 * stamped, not the current controls. So the one line that tells the operator WHICH run
 * they are reading is a stale label attached to a result that was computed for a different
 * fork. The whole premise of ADV-01 is a counterfactual: "had RW-2 → RW-4 been uplinked 30 s
 * earlier". A verdict labelled with the wrong fork instant is a different counterfactual
 * from the one the operator believes they are reading — and nothing on the panel says so.
 *
 * The same class of defect was already found and fixed in the SIBLING authoring modal
 * (`ScenarioAuthoringModal.w59.test.tsx` — the "flight-tested" badge describing an edited
 * document). A claim in this repo must describe the thing it is a claim about.
 *
 * THE FIX. Any change to the fork frame or the horizon invalidates the verdict: the result
 * is dropped, so the panel disappears and the operator re-runs to get an answer about the
 * run they just set up. (The alternative — keeping the result and re-labelling it — was
 * rejected: a verdict is a product of a simulation, and there is no honest way to
 * re-present a stale one under new settings.)
 *
 * Method note: the simulator is mocked at the module boundary and the twin store is mocked
 * to a fixed 5-frame history; the component under test is real. `forkIdx` is moved through
 * the REAL range input and the result is installed by resolving the real async run, so
 * every assertion is driven by a DOM event and reads real rendered state.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM/string assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MissionDebriefModal } from './MissionDebriefModal';
import { runCounterfactualAsync } from '../../sim/branchSimulator';
import type { BranchResult } from '../../sim/branchSimulator';

const H = vi.hoisted(() => {
  const make = (t: number) => ({
    timeSec: t,
    timestamp: '00:00:00',
    // The real fork path reads `fork.missionStartMs ?? fork.state.timestamp - timeSec*1000`.
    missionStartMs: 1_700_000_000_000,
    state: { timestamp: 1_700_000_000_000 + t * 1000 },
    isAlarmActive: false,
  });
  return {
    history: [62, 63, 64, 65, 66].map(make),
    getHistory: () => H.history,
    getMissionEventJournal: () => [],
    getActiveScenario: () => ({ title: 'DEBRIEF-1 fixture scenario' }),
  };
});

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    getHistory: H.getHistory,
    getMissionEventJournal: H.getMissionEventJournal,
    getActiveScenario: H.getActiveScenario,
  },
}));

/**
 * A result stamped for a SPECIFIC fork instant and horizon. The simulator is mocked, so
 * these are supplied per-call by the tests to model "the run that just finished" — the
 * component reads them back into the verdict header, which is exactly the contract under
 * test.
 */
const resultFor = (fromMissionTimeSeconds: number, horizonSeconds: number): BranchResult => ({
  fromMissionTimeSeconds,
  horizonSeconds,
  baseline: [{ t: fromMissionTimeSeconds, rw2CurrentAmps: 0.38, bodyRateMagDegS: 0.01, batterySocPct: 92, globalHealth: 96 }],
  branch: [{ t: fromMissionTimeSeconds, rw2CurrentAmps: 0.22, bodyRateMagDegS: 0.004, batterySocPct: 91, globalHealth: 97 }],
  baselineEvents: [],
  branchEvents: [],
  summary: {
    peakRw2CurrentAmps: { branch: 0.22, baseline: 3.0 },
    settleTimeSeconds: { branch: 40, baseline: null },
    socAtEndPct: { branch: 91.0, baseline: 88.0 },
    verdict: `stub verdict for fork T+${fromMissionTimeSeconds} s over ${horizonSeconds} s`,
  },
});

vi.mock('../../sim/branchSimulator', () => ({
  runCounterfactualAsync: vi.fn(),
}));

const runMock = vi.mocked(runCounterfactualAsync);

const body = (): string => document.body.textContent ?? '';
const forkSlider = (): HTMLInputElement =>
  screen.getByLabelText('Fork mission time in seconds') as HTMLInputElement;
const horizonSelect = (): HTMLSelectElement =>
  screen.getByLabelText('Simulation horizon in seconds') as HTMLSelectElement;

/**
 * The text of the verdict fieldset's legend, or null when no result is on screen.
 *
 * Selects the legend that NAMED the result rather than the first legend on the panel:
 * `document.querySelector('legend')` always returns "1 · Fork frame" (that fieldset is
 * always mounted), which silently made every negative assertion in this file vacuous —
 * it returned null no matter what the verdict panel was doing. Scanning all legends for
 * the verdict marker is what makes "the verdict is still on screen" a real question.
 */
const verdictLegend = (): string | null => {
  const hit = Array.from(document.querySelectorAll('legend'))
    .map((l) => (l.textContent ?? '').trim())
    .find((t) => t.startsWith('3 ·'));
  return hit ?? null;
};

/**
 * Runs the counterfactual at the CURRENT settings and waits for the verdict to actually
 * appear.
 *
 * The wait is on the VERDICT, not on the mock having been called: `runCounterfactualAsync`
 * resolving is the simulator's promise settling, and the component's `.then` that installs
 * the result runs in a later microtask than that resolution. Waiting on the rendered panel
 * is the only condition that means "the operator can see the answer", which is the state
 * every assertion in this file is about.
 */
const runAndWait = async (): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: /RUN COUNTERFACTUAL/ }));
  await waitFor(() => expect(verdictLegend()).not.toBeNull());
};

beforeEach(() => {
  // Default: the simulator answers with a self-consistent run for whatever horizon it was
  // handed, so any staleness a test observes is the MODAL's and not the fixture's. Tests
  // that care about the exact fork stamp override this with mockResolvedValueOnce.
  runMock.mockImplementation(async (req) => resultFor(req.frameState.timestamp / 1000 - 1_700_000_000, req.horizonSeconds));
  document.getElementById('orbitdeck-toast-root')?.remove();
});

afterEach(() => {
  cleanup();
  runMock.mockReset();
  document.getElementById('orbitdeck-toast-root')?.remove();
});

describe('W59 (DEBRIEF-1) · a verdict cannot outlive the settings that produced it', () => {
  it('drops the verdict when the operator moves the fork frame', async () => {
    // The fork starts at the newest retained frame (index 4 = T+66 s).
    render(<MissionDebriefModal onClose={() => {}} />);
    runMock.mockResolvedValueOnce(resultFor(66, 120));
    await runAndWait();

    // Measured first: a negative claim over a panel that rendered nothing proves nothing.
    expect(verdictLegend()).toContain('fork at T+66 s, horizon 120 s');
    expect(body()).toContain('stub verdict for fork T+66 s');

    // Move the fork to a different frame — exactly what the slider is for.
    fireEvent.change(forkSlider(), { target: { value: '1' } });

    // RED on the pre-fix bytes: the verdict panel is still mounted, and its header still
    // claims "fork at T+66 s" while the control above it reads T+63 s.
    expect(verdictLegend(), 'a stale verdict is still on screen after the fork moved').toBeNull();
    expect(body()).not.toContain('stub verdict for fork T+66 s');
  });

  it('drops the verdict when the operator changes the horizon', async () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    runMock.mockResolvedValueOnce(resultFor(66, 120));
    await runAndWait();
    expect(verdictLegend()).toContain('horizon 120 s');

    fireEvent.change(horizonSelect(), { target: { value: '60' } });

    // Same defect, second control: `result.horizonSeconds` is stamped by the simulator, so
    // the header would keep reading "horizon 120 s" while the select reads "60 s" — and the
    // comparison itself was computed over 120 s of branch, not 60.
    expect(verdictLegend(), 'a stale verdict is still on screen after the horizon changed').toBeNull();
  });

  it('keeps showing the verdict when the operator only toggles the baseline overlay', async () => {
    // Anti-false-negative control. Toggling a DISPLAY option is not a change to the run —
    // the comparison was computed once and hiding the baseline trace does not invalidate
    // it. A fix that dropped the verdict on every state change would fail here, and an
    // operator who unticks "show baseline" to look more closely would lose their verdict.
    render(<MissionDebriefModal onClose={() => {}} />);
    runMock.mockResolvedValueOnce(resultFor(66, 120));
    await runAndWait();

    fireEvent.click(screen.getByRole('checkbox'));

    expect(verdictLegend()).toContain('fork at T+66 s, horizon 120 s');
    expect(body()).toContain('stub verdict for fork T+66 s');
  });

  it('re-runs cleanly: after the fork moves, the next run labels its verdict with the NEW frame', async () => {
    // The fix must not merely clear the panel and then mislabel the replacement. The
    // operator moves the fork, re-runs, and must get a verdict that names the frame they
    // actually chose.
    render(<MissionDebriefModal onClose={() => {}} initialForkTimeSec={62} />);
    runMock.mockResolvedValueOnce(resultFor(62, 120));
    await runAndWait();
    expect(verdictLegend()).toContain('fork at T+62 s');

    fireEvent.change(forkSlider(), { target: { value: '3' } });
    expect(verdictLegend()).toBeNull();

    runMock.mockResolvedValueOnce(resultFor(65, 120));
    await runAndWait();
    expect(verdictLegend()).toContain('fork at T+65 s, horizon 120 s');
    expect(body()).toContain('stub verdict for fork T+65 s');
    expect(body()).not.toContain('stub verdict for fork T+62 s');
  });
});
