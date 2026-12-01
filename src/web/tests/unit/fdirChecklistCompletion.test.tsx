/**
 * WITNESS TEST — the free-play FDIR checklist walked to completion THROUGH the
 * docked console, with the resulting AAR built from the REAL run timing.
 *
 * WHY THIS FILE EXISTS. Research rounds 37-39 recorded that no test walked the
 * FDIR checklist to completion through the console. Two shipped defects lived
 * inside that gap:
 *
 *   6ee7a86c  ConsoleLayout.tsx:463 — the checklist tile's callback was
 *             `() => twinStore.handleScenarioComplete()`. The panel's timing
 *             argument was dropped on the floor, so the store fell back to
 *             `elapsed = 1`, `stepsDone = activeScenario.steps.length` and
 *             `rejected = 0`: every free-play run produced a full-marks AAR
 *             regardless of what the operator actually did.
 *   321bf750  twinStore.handleScenarioComplete — server persistence added
 *             inside the handler; no test drove the handler through the
 *             console either.
 *
 * WHAT IS REAL HERE. The real `ConsoleLayout` (TTC console, which docks the
 * checklist), the real lazy `FDIRChecklistPanel` (reached only after its
 * dynamic chunk resolves), the real `twinStore` singleton — its
 * `handleScenarioComplete`, its active scenario and its AAR record — and the
 * real main-thread twin (jsdom has no `Worker`, so `getTwinTransport()`
 * selects `MainThreadTwinTransport`) that services the recovery uplink.
 *
 * WHAT IS STUBBED, AND ONLY THAT. External/network boundaries: the socket room
 * relay, the scenario-pack fetch, AAR persistence and API auth. Plus
 * DISPLAY-ONLY tiles that sit beside the checklist on the TTC console but are
 * not part of this subject (master alarm, strip charts, ground wall, pass table,
 * telemetry dashboard — the dashboard would otherwise pull recharts into the
 * suite). `twinStore.handleScenarioComplete` and the panel's
 * `onCompleteScenario` wiring are deliberately NOT mocked: the real production
 * path is the thing under witness.
 *
 * THE LOAD-BEARING DISCRIMINATOR. The scenario clock is advanced THREE seconds
 * before the walk starts. A real record must say `durationSeconds = 3` and
 * `reactionTimeSeconds = 3` (the first step completion is stamped at 3 s).
 * With the pre-6ee7a86c callback — timing dropped — the store computes
 * `elapsed = max(1, round(0)) = 1` and `reactionTimeSeconds = elapsed = 1`.
 * The two assertions below therefore go RED on exactly that revert, while a
 * fabricated-steps path (which also yields 4/4) cannot rescue them.
 *
 * Determinism: every clock is the vitest fake clock; the walk advances it by a
 * fixed 3 s and the four clicks happen at a fixed instant. No wall-clock or
 * live-feed dependency exists anywhere in this file.
 *
 * Gate policy: plain DOM assertions only — no jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConsoleLayout } from '../../src/components/mcc/ConsoleLayout';

// ── external / network boundaries (the ONLY stubs on the AAR path) ──────────

// twinStore's room bindings (exactly the eight it imports) plus the two the
// master-alarm tile reads; the tile itself is stubbed below.
vi.mock('../../src/services/socketService', () => ({
  onMirrorState: () => () => {},
  onHostCommand: () => () => {},
  onRemoteEffect: () => () => {},
  onRoomError: () => () => {},
  onRoomConnectionChange: () => () => {},
  sendHostState: () => {},
  sendHostRelease: () => {},
  getJoinedRoomId: () => null,
  getRoomRole: () => null,
  isRoomConnected: () => false,
}));

// Boot-time pack fetch: settle immediately so no network or wall-clock work is
// pending anywhere in the suite.
vi.mock('../../src/services/scenarioPackService', () => ({
  loadScenarioPacks: () => Promise.resolve({ scenarios: [], invalid: [] }),
}));

// 321bf750 added this call INSIDE handleScenarioComplete. It is a network
// boundary, so it is stubbed — but the store handler that calls it still runs
// in full, and the record it builds is what the assertions read.
vi.mock('../../src/services/aarPersist', () => ({
  persistAar: () => Promise.resolve({ ok: false, reason: 'no-token' }),
}));

vi.mock('../../src/services/apiAuth', () => ({
  getApiToken: async () => null,
  clearApiToken: () => {},
  getApiTokenExpiresInMs: () => null,
}));

// ── display-only tiles beside the checklist (not part of the subject) ───────

vi.mock('../../src/components/mcc/MasterAlarmPanel', () => ({
  MasterAlarmPanel: () => <div data-testid="stub-alarms" />,
}));

vi.mock('../../src/components/mcc/StackedStripPanel', () => ({
  StackedStripPanel: () => <div data-testid="stub-strips" />,
}));

vi.mock('../../src/components/mcc/GroundTrackWall', () => ({
  GroundTrackWall: () => <div data-testid="stub-ground-wall" />,
}));

vi.mock('../../src/components/mcc/PassLutTable', () => ({
  PassLutTable: () => <div data-testid="stub-passlut" />,
}));

vi.mock('../../src/components/console/TelemetryDashboard', () => ({
  TelemetryDashboard: () => <div data-testid="stub-telemetry" />,
}));

// Imported AFTER the mock factories are registered (vitest hoists vi.mock
// above static imports; this ordering note mirrors twinStore.aarIntegrity).
import { twinStore } from '../../src/state/twinStore';

// ── helpers ─────────────────────────────────────────────────────────────────

/** The current step's single action button (label set by the real panel). */
function actionButton(): HTMLElement {
  const btn = screen.getAllByRole('button').find((b) =>
    /Uplink Recovery CMD|Confirm & Proceed/.test(b.textContent ?? ''),
  );
  if (!btn) throw new Error('no current-step action button rendered');
  return btn;
}

/**
 * Let real macrotasks and microtasks run (two rounds flushes the async uplink
 * continuation and any resulting store commit through React's act queue).
 * `setTimeout` is NOT faked, so this works inside a fake-timer suite.
 */
async function flushAsync(rounds = 1): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}

/**
 * Resolve the lazy FDIRChecklistPanel chunk. The dynamic import goes through
 * Vite's module runner, which needs REAL I/O to settle — so this waits on real
 * macrotasks (setTimeout is not faked) rather than advancing fake time. The
 * wait itself runs inside `act` so React does not warn about suspended data
 * finishing outside one. The bound is 200 polls x 25 ms (~5 s); if the panel
 * still has not rendered, fail loudly rather than assert on an empty page.
 */
async function settleChecklist(code: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if ((document.body.textContent ?? '').includes(code)) return;
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    });
  }
  throw new Error(
    `FDIR checklist panel never mounted on the TTC console (no "${code}" text after 200 polls)`,
  );
}

/** Click the current step's action control the way an operator does. */
async function clickAction(): Promise<void> {
  const btn = actionButton();
  await act(async () => {
    fireEvent.click(btn);
  });
  // Let the async uplink continuation and any resulting store commit land.
  await flushAsync(2);
}

beforeEach(() => {
  // A non-null record at the end must be caused by THIS run.
  twinStore.setAarRecord(null);
  // ONLY the scenario clock is faked. setTimeout stays real so the lazy
  // checklist chunk (Vite module runner I/O) can actually resolve — the same
  // scoping the existing FDIR panel suite uses for its timer case.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// ── the witness ─────────────────────────────────────────────────────────────

describe('free-play FDIR checklist → AAR, through the docked console', () => {
  it('walks all four steps and records the REAL elapsed time in the AAR', async () => {
    const scenario = twinStore.getActiveScenario();
    expect(
      scenario.steps.length,
      'the bundled active scenario no longer has four steps; the witness drives the shipped RW-2 recovery walk',
    ).toBe(4);

    render(<ConsoleLayout position="TTC" />);
    await settleChecklist(scenario.code);

    // The operator lets the run clock tick for three seconds before acting.
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    expect(document.body.textContent ?? '').toContain('0:03');

    // Step 1 — detect: visual confirmation, no uplink.
    expect(actionButton().textContent).toContain('Confirm & Proceed');
    await clickAction();

    // Step 2 — isolate: diagnostic telemetry query, auto-acknowledged, no uplink.
    expect(actionButton().textContent).toContain('Uplink Recovery CMD');
    await clickAction();
    expect(document.body.textContent ?? '').toContain('diagnostic snapshot captured');

    // Step 3 — isolate: the real recovery uplink, serviced by the real twin.
    await clickAction();
    expect(document.body.textContent ?? '').toContain('CMD ACK');

    // Step 4 — verify: visual confirmation.
    expect(actionButton().textContent).toContain('Confirm & Proceed');

    // Three steps in, the run is NOT signed off — no premature AAR.
    expect(twinStore.getAarRecord()).toBeNull();

    // The final confirmation completes the run:
    // panel → onCompleteScenario(timing) → ConsoleLayout.tsx:463 → real
    // twinStore.handleScenarioComplete(timing) → setAarRecord.
    await clickAction();

    const record = twinStore.getAarRecord();
    expect(
      record,
      'the completed walk must produce an AAR through the real store path',
    ).not.toBeNull();
    if (!record) throw new Error('unreachable: asserted non-null above');

    expect(record.scenarioId).toBe(scenario.id);
    expect(record.stepsCompleted).toBe(4);
    expect(record.totalSteps).toBe(4);
    expect(
      record.durationSeconds,
      'durationSeconds must come from the forwarded elapsedSeconds (3), not the no-timing fallback max(1, 0) = 1',
    ).toBe(3);
    expect(
      record.reactionTimeSeconds,
      'reactionTimeSeconds must come from stepCompletions[0] (3), not the no-timing fallback to elapsed',
    ).toBe(3);
    expect(record.hesitationCount).toBe(0);

    // The run is finished in the DOM too — the panel withdrew its action
    // controls but is still mounted showing the completed checklist.
    const remainingActions = screen
      .queryAllByRole('button')
      .filter((b) => /Uplink Recovery CMD|Confirm & Proceed/.test(b.textContent ?? ''));
    expect(remainingActions).toHaveLength(0);
    expect(document.body.textContent ?? '').toContain(scenario.code);
  });

  it('produces no AAR for a console whose checklist was never worked', async () => {
    // Non-vacuity control for the witness above: the record comes from the
    // operator's four-step walk, not from mounting the console or from the
    // §3.A health debounce signing the run off on its own.
    const scenario = twinStore.getActiveScenario();

    render(<ConsoleLayout position="TTC" />);
    await settleChecklist(scenario.code);
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });

    expect(twinStore.getAarRecord()).toBeNull();
    // The first step is still live and waiting for the operator.
    expect(actionButton().textContent).toContain('Confirm & Proceed');
  });
});