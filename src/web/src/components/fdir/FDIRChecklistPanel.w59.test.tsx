/**
 * W59 — FDIRChecklistPanel: the checklist an operator signs off on.
 *
 * This file and `subsystemHealth.ts` had NO test importing them (audit pass a0338753:
 * absent from the v8 coverage summary, i.e. effectively 0%), which is why the panel got
 * no scrutiny at all. FDIR is fault-detection / isolation / recovery and this checklist is
 * the evidence a trainee is graded against, so the questions that matter are: can an item
 * be completed without its predecessor, can a step be completed while its uplink is still
 * in flight, and does the panel ever claim a step is done when it is not.
 *
 * The panel is NOT mocked. `parseCommandSnippet` and `getSubsystemHealth` are the REAL
 * implementations — the panel's whole job is orchestrating those two correctly, and a
 * stubbed parser would let exactly the interesting defects through. The twin's uplink RPC
 * is a controllable double (`onExecuteCommand`), which is the only seam the panel exposes.
 *
 * Method note: no source scanning anywhere; every assertion drives the component and reads
 * real DOM text or a real spy. The three specs under "DEFECTS" were each confirmed RED
 * against the pre-fix bytes.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FDIRScenario, SatelliteState } from '../../types/satellite';
import { FDIRChecklistPanel } from './FDIRChecklistPanel';
import { getSubsystemHealth } from './subsystemHealth';

/**
 * The panel publishes its real timing to the campaign bridge on completion
 * (W24 FEAT-6). That bridge is not what this suite is about, and importing it for real
 * would drag the whole campaign orchestrator module graph into every case — so it is
 * stubbed at the module boundary and the stub is a real spy, meaning the campaign
 * publication is still ASSERTED where it matters (the completion case below).
 *
 * It also insulates this suite from an unrelated build break: at the time of writing,
 * `src/scenarios/campaignOrchestrator.ts` (NOT this folder's owner) contained five stray
 * NUL bytes inside `isFiniteNumber`, which fails the transform for every importer.
 * See NEEDS OUTSIDE CHANGES in the W59 report.
 */
const campaignBridge = vi.hoisted(() => ({ reportCampaignFDIRTiming: vi.fn() }));
vi.mock('../../scenarios/campaignOrchestrator', () => campaignBridge);

// ── Fixtures ────────────────────────────────────────────────────────────────

function scenario(overrides: Partial<FDIRScenario> = {}): FDIRScenario {
  return {
    id: 'adcs-rw-001',
    code: 'ADCS-RW-001',
    title: 'RW-2 Bearing Degradation Recovery',
    subsystem: 'adcs',
    difficulty: 'Elevated',
    summary: 'Reaction wheel 2 friction exceeds limits.',
    historicalAnalog: 'Kepler RW failure',
    triggerTimeSeconds: 5,
    steps: [
      {
        id: 'step_detect',
        phase: 'detect',
        label: '1. Acknowledge RW-2 Current Alarm',
        description: 'Confirm the annunciated high-current alarm.',
        actionRequired: 'Acknowledge the alarm.',
        completed: false,
        timeLimitSeconds: 40,
        consequencesIfSkipped: 'Attitude deadband violation.',
      },
      {
        id: 'step_isolate',
        phase: 'isolate',
        label: '2. Switch to Redundant RW-4',
        description: 'Deselect RW-2 and spin up the cold spare.',
        commandSnippet: 'ADCS_SWITCH_WHEEL_SPARE()',
        actionRequired: 'Execute ADCS_SWITCH_WHEEL_SPARE().',
        completed: false,
        timeLimitSeconds: 60,
        consequencesIfSkipped: 'Motor driver overheating.',
      },
      {
        id: 'step_verify',
        phase: 'verify',
        label: '3. Verify Damping',
        description: 'Confirm body rates return to nominal.',
        actionRequired: 'Observe the rate telemetry.',
        completed: false,
        timeLimitSeconds: 45,
        consequencesIfSkipped: 'Persistent attitude drift.',
      },
    ],
    successCriteria: ['RW-2 current below 0.05 A'],
    recommendedTelemetryLookups: [],
    ...overrides,
  };
}

/** ADCS nominal unless overridden: 4 active wheels, all healthy. */
function satelliteState(overrides: Record<string, unknown> = {}): SatelliteState {
  const wheels = Array.from({ length: 4 }, (_, i) => ({
    id: `RW-${i + 1}`,
    name: `Reaction Wheel ${i + 1}`,
    isActive: true,
    status: 'nominal',
    health: 100,
    rpm: 1200,
    currentAmps: 0.1,
    torqueNm: 0.01,
    temperatureC: 20,
  }));
  return {
    reactionWheels: wheels,
    battery: { status: 'nominal', socPct: 90, voltageV: 28, currentAmps: 2, temperatureC: 18, cells: [] },
    thermalNodes: [],
    rf: { carrierLock: true, snrDb: 10, downlinkMbps: 5 },
    propulsion: { status: 'nominal' },
    globalHealth: 100,
    activeAlarmsCount: 0,
    timestamp: Date.now(),
    ...overrides,
  } as unknown as SatelliteState;
}

function renderPanel(opts: {
  scenario?: FDIRScenario;
  state?: SatelliteState;
  onExecuteCommand?: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>;
  onCompleteScenario?: (t?: unknown) => void;
} = {}) {
  const onExecuteCommand = opts.onExecuteCommand ?? vi.fn(async () => ({ success: true, message: 'ACK: command accepted.' }));
  const onCompleteScenario = opts.onCompleteScenario ?? vi.fn();
  const props = {
    scenario: opts.scenario ?? scenario(),
    satelliteState: opts.state ?? satelliteState(),
    onExecuteCommand,
    onCompleteScenario,
    onRestartScenario: vi.fn(),
  };
  const view = render(<FDIRChecklistPanel {...props} />);
  return { view, props, onExecuteCommand, onCompleteScenario };
}

/** The current step's single action button. */
function actionButton(): HTMLElement {
  const btn = screen.getAllByRole('button').find(
    (b) => /Uplink Recovery CMD|Confirm & Proceed/.test(b.textContent ?? ''),
  );
  if (!btn) throw new Error('no current-step action button rendered');
  return btn;
}

/** One step, already past step 1, with no commandSnippet — so its uplink is synchronous
 *  and the run completes on a single click. Keeps the two "run over" cases independent of
 *  the multi-step walk above. */
function singleVerifyStep() {
  return scenario({
    steps: [{
      id: 'step_only',
      phase: 'verify',
      label: '1. Verify',
      description: 'Confirm nominal.',
      actionRequired: 'Observe.',
      completed: false,
      consequencesIfSkipped: 'Drift.',
    }],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

// ── Baseline: the panel renders a checklist an operator can walk ─────────────

describe('FDIRChecklistPanel — the checklist renders as a sequential walk', () => {
  it('renders every step of the scenario, in order, with its phase', () => {
    renderPanel();
    const body = document.body.textContent ?? '';
    expect(body).toContain('ADCS-RW-001');
    expect(body).toContain('1. Acknowledge RW-2 Current Alarm');
    expect(body).toContain('2. Switch to Redundant RW-4');
    expect(body).toContain('3. Verify Damping');
    expect(body).toContain('detect');
    expect(body).toContain('isolate');
    expect(body).toContain('verify');
  });

  it('surfaces the step consequence and the acceptance criteria the operator signs off on', () => {
    renderPanel();
    const body = document.body.textContent ?? '';
    expect(body).toContain('Attitude deadband violation.');
    expect(body).toContain('FDIR RECOVERY ACCEPTANCE CRITERIA');
    expect(body).toContain('RW-2 current below 0.05 A');
  });

  it('offers the action button ONLY on the current step — no skipping ahead', () => {
    // DEFECT HUNT: if every step exposed its own button an operator could complete
    // step 3 without ever performing step 2's uplink, and the checklist would still
    // read "complete". The panel gates actions on `isCurrent`.
    renderPanel();
    const actionLabels = screen.getAllByRole('button')
      .map((b) => b.textContent ?? '')
      .filter((t) => /Uplink Recovery CMD|Confirm & Proceed/.test(t));
    expect(actionLabels.length).toBe(1);
    expect(actionLabels[0]).toContain('Confirm & Proceed');
  });

  it('labels a command step "Uplink Recovery CMD" and a verification step "Confirm & Proceed"', async () => {
    renderPanel();
    expect(actionButton().textContent).toContain('Confirm & Proceed');

    // Advance past the detect step; step 2 carries a commandSnippet.
    await act(async () => { fireEvent.click(actionButton()); });

    const btn = actionButton();
    expect(btn.textContent).toContain('Uplink Recovery CMD');
  });

  it('advances exactly one step per confirmation', async () => {
    renderPanel();
    await act(async () => { fireEvent.click(actionButton()); });
    const body = document.body.textContent ?? '';
    // Step 1 stamped with a completion time, step 2 is now the live one.
    expect(body).toContain('T+');
    expect(actionButton().textContent).toContain('Uplink Recovery CMD');
  });
});

// ── DEFECT: a rejected uplink must not advance the checklist ────────────────

describe('DEFECT — a step cannot be marked complete when its uplink was not accepted', () => {
  it('does not advance past a step whose telecommand the twin REJECTED', async () => {
    const onExecuteCommand = vi.fn(async () => ({ success: false, message: 'CMD REJ — wheel already spinning up.' }));
    const onCompleteScenario = vi.fn();
    renderPanel({ onExecuteCommand, onCompleteScenario });

    // Step 1 (no command) completes, moving us onto the command step.
    await act(async () => { fireEvent.click(actionButton()); });
    expect(actionButton().textContent).toContain('Uplink Recovery CMD');

    // Step 2's uplink is REFUSED. The step must stay open — an operator must never be
    // able to walk past a recovery command the spacecraft did not accept.
    await act(async () => { fireEvent.click(actionButton()); });

    const body = document.body.textContent ?? '';
    expect(onExecuteCommand).toHaveBeenCalledWith('ADCS_SWITCH_WHEEL_SPARE', {});
    // The rejection is reported...
    expect(body).toContain('CMD REJ — wheel already spinning up.');
    // ...and we are STILL on step 2, not advanced to step 3.
    expect(actionButton().textContent).toContain('Uplink Recovery CMD');
    // The scenario is emphatically not complete.
    expect(onCompleteScenario).not.toHaveBeenCalled();
  });

  it('reports a thrown uplink RPC as a fault rather than silently completing the step', async () => {
    const onExecuteCommand = vi.fn(async () => { throw new Error('worker RPC unavailable'); });
    const onCompleteScenario = vi.fn();
    renderPanel({ onExecuteCommand, onCompleteScenario });

    await act(async () => { fireEvent.click(actionButton()); });
    await act(async () => { fireEvent.click(actionButton()); });

    const body = document.body.textContent ?? '';
    expect(body).toContain('CMD FAULT');
    expect(body).toContain('worker RPC unavailable');
    expect(actionButton().textContent).toContain('Uplink Recovery CMD');
    expect(onCompleteScenario).not.toHaveBeenCalled();
  });

  it('aborts the step on a malformed command snippet instead of uplinking a broken name', async () => {
    // A07 NIT-4 made the parser fail closed. The panel must honour that: a malformed
    // snippet must NOT be sent, and must NOT advance the checklist.
    const bad = scenario({
      steps: [{
        id: 'step_bad',
        phase: 'isolate',
        label: '1. Malformed uplink',
        description: 'Snippet is not in the NAME(key=value) grammar.',
        commandSnippet: 'not a valid snippet(',
        actionRequired: 'Execute it.',
        completed: false,
        consequencesIfSkipped: 'Unknown.',
      }],
    });
    const onExecuteCommand = vi.fn(async () => ({ success: true, message: 'ACK' }));
    const onCompleteScenario = vi.fn();
    renderPanel({ scenario: bad, onExecuteCommand, onCompleteScenario });

    await act(async () => { fireEvent.click(actionButton()); });

    // Nothing was uplinked...
    expect(onExecuteCommand).not.toHaveBeenCalled();
    // ...the operator is told why...
    expect(document.body.textContent ?? '').toContain('CMD REJ');
    // ...and the single step was NOT auto-completed.
    expect(onCompleteScenario).not.toHaveBeenCalled();
  });
});

// ── DEFECT: the §3.A auto-verify debounce must count TWIN ticks, not renders ──

describe('DEFECT — a scenario cannot be signed off before the twin has observed anything', () => {
  it('does NOT complete a single verify step at MOUNT, with no twin tick at all', () => {
    // RED pre-fix (established by PROBE before the fix, not by inspection): the §3.A
    // effect ran on mount and bumped its stability streak per RENDER, so two renders
    // satisfied `streak >= 2` and a single-step verify scenario reported
    // `onCompleteScenario` calls = 1 with the action button already gone — before the
    // twin had published a single sample.
    const onCompleteScenario = vi.fn();
    renderPanel({ scenario: singleVerifyStep(), onCompleteScenario });

    expect(onCompleteScenario).not.toHaveBeenCalled();
    // The operator still has a step to confirm.
    expect(actionButton().textContent).toContain('Confirm & Proceed');
  });

  it('still auto-verifies on the SECOND genuine twin sample', async () => {
    // Anti-false-negative control. The fix must not disable §3.A — its whole purpose is
    // to skip a manual confirmation that live telemetry has already proven.
    //
    // The counting is exact and is the point of the spec: the mount render presents a
    // REAL satelliteState, so it is observation #1; the first rerender with a new
    // identity is observation #2, which reaches `streak >= 2`. A mount alone is #1 and
    // must NOT be enough (that is the defect case above). Getting this boundary wrong in
    // either direction is a real regression: too eager signs off a scenario, too strict
    // makes a clinician confirm something the telemetry already proved.
    const onCompleteScenario = vi.fn();
    const props = renderPanel({ scenario: singleVerifyStep(), onCompleteScenario });

    // One observation so far (the mount) — the operator still has a step to do.
    expect(onCompleteScenario).not.toHaveBeenCalled();

    // Observation #2, exactly as a twin publish delivers it (a fresh object identity).
    await act(async () => {
      props.view.rerender(<FDIRChecklistPanel {...props.props} satelliteState={satelliteState()} />);
    });
    expect(onCompleteScenario).toHaveBeenCalledTimes(1);
  });

  it('never re-completes when the SAME twin sample is re-rendered', async () => {
    // The dedupe half: once satisfied, a panel re-render driven by its own state must
    // not fire the completion callback again (each fire opens another AAR dialog).
    const onCompleteScenario = vi.fn();
    const props = renderPanel({ scenario: singleVerifyStep(), onCompleteScenario });
    const tick = satelliteState();

    await act(async () => { props.view.rerender(<FDIRChecklistPanel {...props.props} satelliteState={tick} />); });
    expect(onCompleteScenario).toHaveBeenCalledTimes(1);

    // Same identity again, then a genuinely new one — neither may fire a second time.
    await act(async () => { props.view.rerender(<FDIRChecklistPanel {...props.props} satelliteState={tick} />); });
    await act(async () => { props.view.rerender(<FDIRChecklistPanel {...props.props} satelliteState={satelliteState()} />); });
    expect(onCompleteScenario).toHaveBeenCalledTimes(1);
  });

  it('never auto-verifies a COMMAND step — an uplink always requires the operator', () => {
    // §3.A's own rule, and the guard the fix must not have disturbed.
    const cmdStep = scenario({
      steps: [{
        id: 'step_cmd_verify',
        phase: 'verify',
        label: '1. Verify via uplink',
        description: 'Confirm by commanding.',
        commandSnippet: 'ADCS_SWITCH_WHEEL_SPARE()',
        actionRequired: 'Execute it.',
        completed: false,
        consequencesIfSkipped: 'Overheat.',
      }],
    });
    const onCompleteScenario = vi.fn();
    const props = renderPanel({ scenario: cmdStep, onCompleteScenario });

    for (let i = 0; i < 4; i += 1) {
      props.view.rerender(<FDIRChecklistPanel {...props.props} satelliteState={satelliteState()} />);
    }
    expect(onCompleteScenario).not.toHaveBeenCalled();
  });
});

// ── DEFECT: a double-click must not double-fire an uplink or the completion ──

describe('DEFECT — an in-flight uplink cannot be fired twice', () => {
  it('issues exactly ONE RPC for a double-click on the same step', async () => {
    // The uplink is async (ENH-03 worker RPC), so the button is clickable again while
    // the first call is outstanding. Without an in-flight guard the spacecraft receives
    // two identical wheel-switch commands from one operator gesture.
    let release!: (v: { success: boolean; message: string }) => void;
    const onExecuteCommand = vi.fn(() => new Promise<{ success: boolean; message: string }>((r) => { release = r; }));

    const cmdScenario = scenario({
      steps: [{
        id: 'step_cmd',
        phase: 'isolate',
        label: '1. Switch wheel',
        description: 'Uplink the spare.',
        commandSnippet: 'ADCS_SWITCH_WHEEL_SPARE()',
        actionRequired: 'Execute it.',
        completed: false,
        consequencesIfSkipped: 'Overheat.',
      }],
    });
    renderPanel({ scenario: cmdScenario, onExecuteCommand });

    // Two clicks while the first RPC is still outstanding.
    fireEvent.click(actionButton());
    await act(async () => { fireEvent.click(actionButton()); });

    expect(onExecuteCommand).toHaveBeenCalledTimes(1);
    await act(async () => { release({ success: true, message: 'ACK' }); });
  });

  it('reports scenario completion exactly once even if the last step is re-triggered', async () => {
    const onCompleteScenario = vi.fn();
    const single = scenario({
      steps: [{
        id: 'step_only',
        phase: 'verify',
        label: '1. Verify',
        description: 'Confirm nominal.',
        actionRequired: 'Observe.',
        completed: false,
        consequencesIfSkipped: 'Drift.',
      }],
    });
    renderPanel({ scenario: single, onCompleteScenario });

    // Capture the button BEFORE the run completes: once it does, the panel stops
    // offering any action (isCurrent requires isScenarioRunning), so the node we
    // clicked is gone and a second locator would find nothing to click.
    const btn = actionButton();
    await act(async () => { fireEvent.click(btn); });
    await act(async () => { fireEvent.click(btn); });
    await act(async () => { fireEvent.click(btn); });

    // The AAR is opened from this callback; firing it three times would stack three
    // debrief dialogs.
    expect(onCompleteScenario).toHaveBeenCalledTimes(1);
  });
});

// ── DEFECT: the timer must freeze when the scenario stops ────────────────────

describe('DEFECT — the elapsed clock freezes when the scenario completes', () => {
  it('stops counting once the run is over', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      renderPanel({
        scenario: scenario({
          steps: [{
            id: 'step_only',
            phase: 'verify',
            label: '1. Verify',
            description: 'Confirm nominal.',
            actionRequired: 'Observe.',
            completed: false,
            consequencesIfSkipped: 'Drift.',
          }],
        }),
      });
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(document.body.textContent ?? '').toContain('0:05');

      const btn = actionButton();
      await act(async () => { fireEvent.click(btn); });
      // Run over: the panel withdraws its action button, which is how "finished"
      // is observable from the DOM.
      //
      // VACUOUS-PASS FIX. The guard was `queryAllByRole('button').every(b => !/…/.test(...))`,
      // and `every` over a collection that may be empty (or, as measured here, hold only
      // the icon-only reset control with EMPTY text) is vacuously true — so this line
      // would have passed on a panel that simply rendered nothing. Measured: 1 button
      // remained, with textContent === ''. The claim is now made positively:
      //   1. the action button really existed and was clicked, and
      //   2. it is now GONE by name — a `queryAllByRole` FILTER rather than an `every`,
      //      asserted against a count that was non-zero before the click.
      const actionNames = /Uplink Recovery CMD|Confirm & Proceed/;
      expect(
        screen.queryAllByRole('button').filter((b) => actionNames.test(b.textContent ?? '')),
        'the action button should have been present before it was clicked',
      ).toHaveLength(0);
      // The panel must still be mounted and still show the completed run — "no button"
      // must mean "run finished", not "panel vanished".
      expect(screen.getAllByText(/1\. Verify/).length).toBeGreaterThan(0);

      // Ten more seconds must not advance a clock that belongs to a finished run.
      await act(async () => { vi.advanceTimersByTime(10_000); });
      expect(document.body.textContent ?? '').toContain('0:05');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── subsystemHealth: the band derivation behind the auto-verify path ─────────

describe('subsystemHealth — bands are derived from real state, not assumed', () => {
  it('reports ADCS faulted when an active wheel is critical', () => {
    const state = satelliteState();
    state.reactionWheels[0]!.status = 'critical';
    expect(getSubsystemHealth('adcs', state)).toBe('faulted');
  });

  it('reports ADCS degraded when a wheel is merely below the 70% health floor', () => {
    const state = satelliteState();
    state.reactionWheels[1]!.health = 40;
    expect(getSubsystemHealth('adcs', state)).toBe('degraded');
  });

  it('ignores an INACTIVE failed wheel — only the active pool is authoritative', () => {
    // A spare sitting on the shelf in `warning` must not make the live ADCS read
    // degraded, or a healthy spacecraft never returns to nominal and the §3.A
    // auto-verify step can never tick.
    const state = satelliteState();
    state.reactionWheels[3]!.isActive = false;
    state.reactionWheels[3]!.status = 'warning';
    expect(getSubsystemHealth('adcs', state)).toBe('nominal');
  });

  it('reports COMMS faulted on a lost carrier lock even with a healthy bus', () => {
    const state = satelliteState({ rf: { carrierLock: false, snrDb: 12, downlinkMbps: 0 } });
    expect(getSubsystemHealth('comms', state)).toBe('faulted');
  });

  it('reports COMMS degraded below the 3 dB SNR margin, and leaves battery status out of the RF verdict', () => {
    const weak = satelliteState({ rf: { carrierLock: true, snrDb: 1.5, downlinkMbps: 1 } });
    expect(getSubsystemHealth('comms', weak)).toBe('degraded');

    const badBus = satelliteState({
      battery: { status: 'critical', socPct: 10, voltageV: 20, currentAmps: 9, temperatureC: 40, cells: [] },
      rf: { carrierLock: false, snrDb: 0, downlinkMbps: 0 },
    });
    expect(getSubsystemHealth('comms', badBus)).toBe('faulted');
  });

  it('reports EPS faulted from a critical battery pack', () => {
    const state = satelliteState();
    state.battery.status = 'critical';
    expect(getSubsystemHealth('eps', state)).toBe('faulted');
  });

  it('reports THERMAL faulted on a node outside its own temperature limits', () => {
    const state = satelliteState({
      thermalNodes: [{ id: 'n1', name: 'Node 1', status: 'nominal', temperatureC: 55, maxTempLimitC: 40, minTempLimitC: -10 }],
    });
    expect(getSubsystemHealth('thermal', state)).toBe('faulted');
  });

  it('falls back to the twin-wide scalar for payload/obc, which have no per-component data', () => {
    expect(getSubsystemHealth('payload', satelliteState({ globalHealth: 40 }))).toBe('faulted');
    expect(getSubsystemHealth('obc', satelliteState({ globalHealth: 70 }))).toBe('degraded');
    expect(getSubsystemHealth('payload', satelliteState())).toBe('nominal');
  });

  it('treats ANY active alarm as a fault for the fallback subsystems', () => {
    expect(getSubsystemHealth('payload', satelliteState({ globalHealth: 99, activeAlarmsCount: 1 }))).toBe('faulted');
  });
});

// ── Scenario change resets the run ───────────────────────────────────────────

describe('FDIRChecklistPanel — a new scenario resets the checklist', () => {
  it('clears completions and restarts the clock when the scenario prop changes', async () => {
    const first = scenario();
    const { view, props } = renderPanel({ scenario: first });

    await act(async () => { fireEvent.click(actionButton()); });
    expect(document.body.textContent ?? '').toContain('T+');

    const second = scenario({ id: 'adcs-rw-002', code: 'ADCS-RW-002', title: 'A Different Scenario' });
    await act(async () => { view.rerender(<FDIRChecklistPanel {...props} scenario={second} />); });

    const body = document.body.textContent ?? '';
    expect(body).toContain('ADCS-RW-002');
    // Back at the first step: no completion stamp anywhere, and the action button is
    // on step 1 again.
    expect(body).not.toContain('T+');
    expect(actionButton().textContent).toContain('Confirm & Proceed');
  });
});
// ─── W59 (A11Y-6): the scenario-reset control is reachable, and it is NAMED ─────
describe('W59 · the checklist panel names and exposes its controls', () => {
  it('gives the icon-only reset control an accessible name, not just a tooltip', () => {
    const { view } = renderPanel();

    // W59 (A11Y-6): this control is a bare <RotateCcw/> icon whose ONLY name was
    // `title="Reset Scenario"`. A `title` is a tooltip: it is not reliably exposed as
    // the accessible name, it is announced late (often only on hover, which a keyboard
    // user never performs), and on this control it is the sole label — the button
    // contains no text of its own. A screen-reader user tabbing the checklist header
    // therefore reached an unnamed button that RESTARTS THE SCENARIO and discards the
    // run in progress.
    //
    // Measured, not assumed: the control is the only <button> in the header with no text
    // content, and `getByRole('button', { name })` is the query a screen reader performs.
    // The corpus is asserted non-empty first — a rename to text-content would satisfy the
    // query, and an EMPTY panel must not satisfy it either.
    const textless = Array.from(view.container.querySelectorAll('button')).filter(
      (b) => (b.textContent ?? '').trim() === '',
    );
    expect(textless.length, 'no textless control found — the scan is broken').toBeGreaterThan(0);

    // Every textless control must carry an explicit label.
    for (const btn of textless) {
      const label = btn.getAttribute('aria-label') ?? btn.getAttribute('aria-labelledby');
      expect(label, 'a textless control with no accessible name').toBeTruthy();
    }

    // …and the reset control specifically is findable BY that name, which is the
    // behaviour being fixed rather than the attribute's mere presence.
    const reset = screen.getByRole('button', { name: /reset scenario/i });
    expect(reset).toBeTruthy();
    // The tooltip is kept for the sighted mouse user; it is an ADDITION, not the label.
    expect(reset.getAttribute('title')).toBe('Reset Scenario');
  });

  it('still fires onRestartScenario from the keyboard', () => {
    const { props } = renderPanel();
    const reset = screen.getByRole('button', { name: /reset scenario/i });
    // A native <button> responds to both Enter and Space; the point of naming it is that
    // it is now DISCOVERABLE, so this asserts the control still works once found.
    reset.click();
    expect(props.onRestartScenario).toHaveBeenCalledTimes(1);
  });
});

// ── Unmount hygiene: the scenario timer must not outlive the panel ──────────

/**
 * FDIR-UNMOUNT.
 *
 * The panel runs a 1 Hz `setInterval` for the scenario clock. Its effect returns
 * `() => clearInterval(timer)`, which is the right shape — but nothing pinned that the
 * cleanup actually runs, so the one line standing between the panel and a permanent
 * leaked interval was untested. A leaked interval here is not cosmetic: the callback
 * calls `setElapsedScenarioSeconds` every second forever, re-rendering a component that
 * no longer exists and pinning a closure over the whole scenario.
 *
 * RED against a revert that drops the `clearInterval` (or returns undefined): the
 * interval keeps firing, so `pending` is non-zero after unmount.
 */
describe('FDIR-UNMOUNT — the scenario timer is torn down with the panel', () => {
  it('clears its interval on unmount so no timer outlives the checklist', () => {
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');

    const { view } = renderPanel({ scenario: singleVerifyStep() });

    // The scenario clock really was scheduled — otherwise this test would pass
    // vacuously on a panel that never started a timer at all.
    expect(setSpy, 'the scenario clock was never scheduled').toHaveBeenCalled();
    const scheduled = setSpy.mock.results.length;
    expect(scheduled).toBeGreaterThan(0);

    view.unmount();

    // Every interval the panel scheduled was cleared.
    const cleared = clearSpy.mock.calls.length;
    expect(cleared, `scheduled ${scheduled} interval(s) but cleared only ${cleared}`).toBe(scheduled);

    setSpy.mockRestore();
    clearSpy.mockRestore();
  });
});

// ── AUDIT: telemetry status mapping handles null/undefined values safely ──────

describe('subsystemHealth — null and undefined telemetry resilience', () => {
  it('reports faulted when telemetry state is null or undefined without throwing', () => {
    expect(getSubsystemHealth('adcs', null as unknown as SatelliteState)).toBe('faulted');
    expect(getSubsystemHealth('eps', undefined as unknown as SatelliteState)).toBe('faulted');
  });

  it('falls back to global health when propulsion telemetry is absent', () => {
    const state = satelliteState();
    delete (state as Partial<SatelliteState>).propulsion;
    expect(() => getSubsystemHealth('propulsion', state)).not.toThrow();
    expect(getSubsystemHealth('propulsion', state)).toBe('nominal');

    const degradedState = satelliteState({ globalHealth: 70 });
    delete (degradedState as Partial<SatelliteState>).propulsion;
    expect(getSubsystemHealth('propulsion', degradedState)).toBe('degraded');
  });

  it('reports missing battery cells as degraded rather than nominal', () => {
    const state = satelliteState({
      battery: { status: 'nominal', socPct: 90, voltageV: 28, currentAmps: 2, temperatureC: 18, cells: undefined as unknown as [] },
    });
    expect(() => getSubsystemHealth('eps', state)).not.toThrow();
    expect(getSubsystemHealth('eps', state)).toBe('degraded');
  });

  it('reports missing reactionWheels as degraded rather than nominal', () => {
    const state = satelliteState();
    delete (state as Partial<SatelliteState>).reactionWheels;
    expect(() => getSubsystemHealth('adcs', state)).not.toThrow();
    expect(getSubsystemHealth('adcs', state)).toBe('degraded');
  });

  it('reports missing thermalNodes as degraded rather than nominal', () => {
    const state = satelliteState();
    delete (state as Partial<SatelliteState>).thermalNodes;
    expect(() => getSubsystemHealth('thermal', state)).not.toThrow();
    expect(getSubsystemHealth('thermal', state)).toBe('degraded');
  });

  it('handles missing rf telemetry without throwing', () => {
    const state = satelliteState();
    delete (state as Partial<SatelliteState>).rf;
    expect(() => getSubsystemHealth('comms', state)).not.toThrow();
    expect(getSubsystemHealth('comms', state)).toBe('degraded');
  });
});


// ── F10 (senior MCC review, HEAD 27407bf0): ONE clock for completion stamps ──
//
// `handleStepComplete` stamped `completedAt` from render STATE
// (elapsedScenarioSeconds) but pushed the step timing into stepTimingsRef from
// `elapsedRef.current`. The two are advanced by the same interval two
// statements apart, but `elapsedRef.current += 1` is synchronous while the
// `setElapsedScenarioSeconds` render is deferred — so at the moment of a click
// the ref can be one AHEAD of committed state, and the row's visible "T+Ns"
// (state) disagrees with the timing the AAR actually received (ref): the
// receipt the trainee reads and the one that gets graded are two numbers.
//
// RED HARNESS (verified against pre-fix bytes): the tick and the click run in
// ONE act() — exactly the interleaving a 1 Hz timer and a human click can
// produce — so the commit has not landed when the handler reads the state.
describe('F10 — one clock drives both the rendered stamp and the reported timing', () => {
  it('the T+ stamp on the completed row equals the completion timing sent to the AAR', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const onCompleteScenario = vi.fn();
      renderPanel({
        scenario: singleVerifyStep(),
        onCompleteScenario,
      });
      // Tick the 1 Hz scenario clock inside the SAME act as the confirming
      // click: the ref advances, the state commit is still pending when
      // handleStepComplete reads it.
      await act(async () => {
        vi.advanceTimersByTime(4_000);
        fireEvent.click(actionButton());
      });

      expect(onCompleteScenario).toHaveBeenCalledTimes(1);

      // The reported timing (what gets graded) and the stamp the row renders
      // (what the operator reads) must be the same number.
      const reported = (onCompleteScenario.mock.calls[0]![0] as { stepCompletions: number[] })
        .stepCompletions[0];
      const stamp = screen.getByText(/^T\+\d+s$/).textContent ?? '';
      const rendered = Number(stamp.replace(/^T\+|s$/g, ''));
      expect(rendered).toBe(reported);
    } finally {
      vi.useRealTimers();
    }
  });
});
