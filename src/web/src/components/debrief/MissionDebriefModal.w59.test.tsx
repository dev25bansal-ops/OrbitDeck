/**
 * W59 — MissionDebriefModal: a "what if" that never ran must not read as "nothing changed".
 *
 * THE DEFECT. The branch-timeline row's offset input declares `max={horizonS}`, but an
 * HTML `max` attribute only constrains the SPINNER — a typed value is not clamped by it,
 * and the handler took whatever number came back. `branchSimulator.ts:267-271` walks the
 * branch from the fork to `horizonSeconds` and applies only events with
 * `atMissionTimeSeconds <= t`, so any row authored past the horizon was DISCARDED.
 *
 * The consequence is worse than a validation gap: the operator then read a verdict
 * reporting no difference from the baseline — the exact answer a real counterfactual that
 * failed to help would also produce. "My what-if was never simulated" and "my what-if made
 * no difference" were indistinguishable, in a dialog whose entire purpose is that
 * comparison. The ADV-01 header even promises the baseline "doubles as a
 * checkpoint-fidelity check" — a silently dropped branch undermines that too.
 *
 * THE FIX. `clampOffsetToHorizon` bounds the value at authoring time to the same limit the
 * input advertises, and `offsetExceedsHorizon` marks a row whose stored offset is out of
 * range (reachable when the HORIZON shrinks after a row was typed under a wider one).
 *
 * Method note: the simulator is mocked at the module boundary so no physics runs, and the
 * twin store is mocked to a fixed history. The component under test is NOT mocked. Every
 * assertion drives a real DOM event and reads real input state — nothing scans source, so
 * a broken path cannot pass vacuously.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MissionDebriefModal } from './MissionDebriefModal';

const H = vi.hoisted(() => {
  const make = (t: number) => ({
    timeSec: t,
    timestamp: '00:00:00',
    state: { timestamp: 1_700_000_000_000 + t * 1000 },
    isAlarmActive: false,
  });
  return {
    history: [62, 63, 64, 65, 66].map(make),
    getHistory: () => H.history,
    getMissionEventJournal: () => [],
    getActiveScenario: () => ({ title: 'W59 fixture scenario' }),
  };
});

vi.mock('../../state/twinStore', () => ({ twinStore: {
  getHistory: H.getHistory,
  getMissionEventJournal: H.getMissionEventJournal,
  getActiveScenario: H.getActiveScenario,
} }));

vi.mock('../../sim/branchSimulator', () => ({
  runCounterfactualAsync: vi.fn(() => new Promise(() => {})),
}));

/** The default horizon is 120 s (MissionDebriefModal.tsx:91). */
const DEFAULT_HORIZON_S = 120;

function offsets(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll('input[type="number"]')) as HTMLInputElement[];
}

function horizonSelect(): HTMLSelectElement {
  const el = screen.getByLabelText('Simulation horizon in seconds') as HTMLSelectElement;
  if (!el) throw new Error('horizon select not rendered');
  return el;
}

function addRow(kind: 'inject' | 'clear' | 'command' = 'inject'): void {
  const label = { inject: '+ inject', clear: '+ clear', command: '+ telecommand' } as const;
  fireEvent.click(screen.getByText(label[kind]));
}

beforeEach(() => {
  document.getElementById('orbitdeck-toast-root')?.remove();
});

afterEach(() => {
  cleanup();
  document.getElementById('orbitdeck-toast-root')?.remove();
});

describe('W59 — a branch offset is clamped to the horizon the run will actually use', () => {
  it('refuses to store an offset beyond the horizon', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow();

    // Type far past the 120 s horizon, the way an operator who misjudges the timeline would.
    fireEvent.change(offsets()[0], { target: { value: '900' } });

    // RED pre-fix: `Math.max(0, Number(...) || 0)` stored 900 verbatim.
    expect(Number(offsets()[0].value)).toBeLessThanOrEqual(DEFAULT_HORIZON_S);
    expect(offsets()[0].value).not.toBe('900');
  });

  it('clamps to the horizon in force when the horizon is later NARROWED', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow();

    // 100 s is in range under the default 120 s horizon.
    fireEvent.change(offsets()[0], { target: { value: '100' } });
    expect(offsets()[0].value).toBe('100');

    // Narrow the horizon to 60 s. The row is now out of range and would be discarded by
    // the simulator — the defect this spec exists for.
    fireEvent.change(horizonSelect(), { target: { value: '60' } });

    // The operator is told, rather than silently getting "no difference from baseline".
    expect(document.body.textContent ?? '').toContain('outside the 60 s horizon');
    expect(document.body.textContent ?? '').toContain('this row will not run');
  });

  it('shows no out-of-range warning for a row inside the horizon (anti-false-negative)', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow();
    fireEvent.change(offsets()[0], { target: { value: '30' } });

    expect(offsets()[0].value).toBe('30');
    expect(document.body.textContent ?? '').not.toContain('this row will not run');
  });

  it('keeps clamping below zero to zero — a negative offset is not a "before the fork" action', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow();
    fireEvent.change(offsets()[0], { target: { value: '-40' } });
    // The pre-existing Math.max(0, …) floor is preserved by the new clamp.
    expect(offsets()[0].value).toBe('0');
  });

  it('treats a non-numeric entry as zero rather than storing NaN into the branch timeline', () => {
    // NaN would propagate into `atMissionTimeSeconds = forkT + NaN` and make the event
    // unsortable for the simulator — and would render as "NaN" in the row's own label.
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow();
    fireEvent.change(offsets()[0], { target: { value: 'abc' } });

    const stored = Number(offsets()[0].value);
    expect(Number.isNaN(stored)).toBe(false);
    expect(stored).toBe(0);
    expect(document.body.textContent ?? '').not.toContain('NaN');
  });

  it('leaves other rows untouched when one row is clamped', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow('inject');
    addRow('clear');

    fireEvent.change(offsets()[0], { target: { value: '500' } });

    // Row 1 clamped, row 2 untouched — the clamp is per-row, not a blanket reset.
    expect(Number(offsets()[0].value)).toBeLessThanOrEqual(DEFAULT_HORIZON_S);
    expect(offsets()[1].value).toBe('0');
  });
});

describe('W59 — the debrief controls carry accessible names', () => {
  it('names the fork slider and the horizon select for assistive technology', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    // RED pre-fix: the range input had NO accessible name (the wrapping <label> text "Mission
    // time (s):" is not associated, since there is no htmlFor/id pair), so a screen reader
    // announced only "slider" with no indication of what it moves.
    const slider = screen.getByLabelText('Fork mission time in seconds');
    expect(slider).toBeTruthy();
    expect(slider.getAttribute('type')).toBe('range');
    expect(horizonSelect()).toBeTruthy();
  });

  it('names the per-row fault and command pickers so they are distinguishable', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    addRow('inject');
    addRow('command');
    // Two rows, two identical-looking selects with no accessible name each.
    const fault = screen.getByLabelText('Branch row 1 fault to inject');
    const cmd = screen.getByLabelText('Branch row 2 telecommand');
    expect(fault).toBeTruthy();
    expect(cmd).toBeTruthy();
  });
});
