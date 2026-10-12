/**
 * W59 — ScenarioAuthoringModal: "flight-tested" must describe the document being published.
 *
 * THE DEFECT. ADV-06 makes a flight test a PRECONDITION of publish ("an untested pack is
 * blocked from publish"), and the gate was:
 *
 *   const report = flightTest.report ?? (await runFlightTest());
 *
 * `flightTest.report` is component state that survives every keystroke in the YAML editor.
 * So the flow an instructor actually takes — load the template, click FLIGHT TEST, watch it
 * go green, then keep authoring (rename the title, retime a step, change the fault) —
 * left the PASS in place. The next "Save to Server" published the EDITED pack while being
 * waved through on the verdict of the PREVIOUS text, and the footer went on showing a green
 * "✓ FLIGHT-TESTED" badge throughout. A pack whose entire advertised property is that it was
 * flight-tested could therefore reach the server untested.
 *
 * THE FIX. `testedYaml` records the exact source text each verdict was computed from. The
 * publish gate reuses a report only when `testedYaml === yamlCode`, and the badge switches
 * to "⟳ EDITED — CHANGES NOT RE-TESTED" so the operator learns WHY the verdict stopped
 * applying instead of being silently trusted or silently dropped.
 *
 * A SECOND BUG in the same handler, found while writing this spec: the success toast read
 * `flightTest.report` from the RENDER CLOSURE rather than from the gate's own `report`
 * value. Those two disagree exactly when the gate just ran a fresh test — i.e. on the very
 * first publish — so the ADV-06 "pack flight-tested (N steps reachable)" suffix never
 * appeared on the common path at all.
 *
 * Method note: these specs execute the real component and the real validation pipeline; the
 * flight simulator, publisher and library-refresh are mocked at the module boundary. Every
 * assertion reads real rendered DOM text or a real spy call — nothing here scans source, so
 * a broken path cannot pass vacuously.
 *
 * Gate policy: matches the sibling suite — jest-dom is available here, but the assertions
 * used are plain DOM/string checks only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { showToast } from '../../utils/toast';
import { publishScenarioPack } from '../../services/scenarioPackService';
import { twinStore } from '../../state/twinStore';
import { flightTestScenarioAsync, FlightTestTimeoutError } from '../../sim/packFlightTest';
import type { FlightTestReport } from '../../sim/packFlightTest';
import { ScenarioAuthoringModal } from './ScenarioAuthoringModal';

vi.mock('../../utils/toast', () => ({ showToast: vi.fn() }));
vi.mock('../../services/scenarioPackService', () => ({
  publishScenarioPack: vi.fn(),
  MissingTokenError: class extends Error {},
}));
vi.mock('../../state/twinStore', () => ({
  twinStore: { refreshScenarioPacks: vi.fn() },
}));
vi.mock('../../sim/packFlightTest', () => ({
  flightTestScenarioAsync: vi.fn(),
  FlightTestTimeoutError: class FlightTestTimeoutError extends Error {},
}));

const publishMock = vi.mocked(publishScenarioPack);
const refreshMock = vi.mocked(twinStore.refreshScenarioPacks);
const toastMock = vi.mocked(showToast);
const flightMock = vi.mocked(flightTestScenarioAsync);

const PUBLISH_OK = { ok: true, errors: [], message: 'Pack "scn-adcs-05" published to the server.' };

/**
 * A structurally COMPLETE passing report. `FlightTestStep` carries `phase`, `snippet`,
 * `timeLimitS` and `reachable` (packFlightTest.ts:49-59) — an under-filled `steps` entry
 * is a type error even where the component only reads `.length` and `.id`, so the
 * fixture states the full shape rather than leaning on a cast.
 */
const PASSING_REPORT: FlightTestReport = {
  pass: true,
  verdict: 'flight test passed: every step reachable',
  faultType: 'RW2_BEARING_DEGRADATION',
  intensity: 1,
  onsetTimeS: 5,
  // The vehicle the twin reported the run against (`packFlightTest.ts` reads it from
  // `getStateRef().spacecraftModel.id`). Null is the honest value for a fixture that never
  // ran a twin, and it is what the module itself produces when no model id is set.
  vehicleId: null,
  steps: [{
    id: 'step_detect',
    phase: 'detect',
    snippet: '',
    timeLimitS: 40,
    reachable: true,
  }],
  alarmTimings: [],
  failures: [],
  simulatedSeconds: 60,
  completed: true,
};

function body(): string {
  return document.body.textContent ?? '';
}

/** The editable YAML editor is the LAST textarea (the read-only summary box precedes it). */
function editor(): HTMLTextAreaElement {
  const all = Array.from(document.querySelectorAll('textarea'));
  return all[all.length - 1] as HTMLTextAreaElement;
}

/** Type `text` as an operator would: replace the whole document, then fire change. */
function typeYaml(text: string): void {
  fireEvent.change(editor(), { target: { value: text } });
}

/** A minimal but SCHEMA-VALID canonical document — the pre-flight-test text. */
const BASE_YAML = [
  'scenario_id: SCN-ADCS-05',
  'code: ADCS-RW-005',
  'title: "Reaction Wheel #3 Jitter"',
  'subsystem: adcs',
  'difficulty: Elevated',
  'summary: Hall sensor noise induces speed oscillation.',
  'historical_analog: "ESA OPS-SAT anomaly log"',
  'trigger_time_s: 5',
  'inject:',
  '  target_component: "reaction_wheel[3]"',
  '  fault_type: RW2_BEARING_DEGRADATION',
  '  onset_time_s: 5.0',
  '  intensity: 1.0',
  'steps:',
  '  - id: step_detect',
  '    phase: detect',
  '    label: "1. Acknowledge alarm"',
  '    description: "Inspect telemetry."',
  '    action_required: "Acknowledge the alarm."',
  '    consequences_if_skipped: "Abort."',
  '    time_limit_s: 40',
  'success_criteria:',
  '  - "Speed variance bounded"',
].join('\n');

/** The SAME document with one substantive edit: a different fault, different onset. */
const EDITED_YAML = BASE_YAML
  .replace('RW2_BEARING_DEGRADATION', 'STAR_TRACKER_LOCK_LOSS')
  .replace('onset_time_s: 5.0', 'onset_time_s: 12.0');

beforeEach(() => {
  vi.clearAllMocks();
  refreshMock.mockResolvedValue();
  publishMock.mockResolvedValue(PUBLISH_OK);
  flightMock.mockResolvedValue(PASSING_REPORT);
});

afterEach(() => {
  cleanup();
});

describe('W59 — an edited document cannot be published on the old verdict', () => {
  it('re-runs the flight test after the YAML is edited, instead of reusing the old PASS', async () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);

    // 1. Flight-test the default template. This is the normal authoring flow.
    fireEvent.click(screen.getByRole('button', { name: /flight test/i }));
    await waitFor(() => expect(body()).toContain('FLIGHT-TESTED'));
    expect(flightMock).toHaveBeenCalledTimes(1);

    // 2. The operator keeps authoring — a different fault and onset. The pack is now
    //    materially different from the one that was tested.
    typeYaml(EDITED_YAML);
    await waitFor(() => expect(body()).toContain('Schema Check: PASS (YAML'));

    // The badge must stop claiming this text was flight-tested.
    // RED pre-fix: still "✓ FLIGHT-TESTED" over the edited document.
    expect(body()).not.toContain('✓ FLIGHT-TESTED');
    expect(body()).toContain('EDITED — CHANGES NOT RE-TESTED');

    // 3. Publish. The gate must NOT reuse the old report.
    fireEvent.click(screen.getByRole('button', { name: /save to server/i }));
    // RED pre-fix: flightMock stayed at 1 — the old verdict authorised the new text.
    await waitFor(() => expect(flightMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
  });

  it('publishes the pack id derived from the EDITED document, not the tested one', async () => {
    const editedId = BASE_YAML.replace('SCN-ADCS-05', 'SCN-ADCS-09');
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /flight test/i }));
    await waitFor(() => expect(body()).toContain('FLIGHT-TESTED'));

    typeYaml(editedId);
    await waitFor(() => expect(body()).toContain('EDITED — CHANGES NOT RE-TESTED'));

    fireEvent.click(screen.getByRole('button', { name: /save to server/i }));
    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
    // The POST body is the edited text; the id is derived from it.
    expect(publishMock.mock.calls[0][0]).toBe('scn-adcs-09');
    expect(publishMock.mock.calls[0][1]).toContain('SCN-ADCS-09');
  });

  it('still reuses the verdict when the document is UNCHANGED (anti-false-negative control)', async () => {
    // The fix must not make every publish re-run a 30 s headless simulation. A second
    // publish of byte-identical YAML is legitimately covered by the existing verdict.
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /flight test/i }));
    await waitFor(() => expect(body()).toContain('FLIGHT-TESTED'));
    expect(flightMock).toHaveBeenCalledTimes(1);

    // A no-op "edit" that re-enters the identical text must not invalidate the verdict:
    // typeYaml sets the same string, so `testedYaml === yamlCode` still holds.
    typeYaml(editor().value);
    fireEvent.click(screen.getByRole('button', { name: /save to server/i }));
    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
    expect(flightMock).toHaveBeenCalledTimes(1);
  });

  it('blocks publish when the re-run test on the EDITED document FAILS', async () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    flightMock.mockResolvedValueOnce(PASSING_REPORT);
    fireEvent.click(screen.getByRole('button', { name: /flight test/i }));
    await waitFor(() => expect(body()).toContain('FLIGHT-TESTED'));

    // The edit breaks the pack: the twin can no longer reach the steps.
    typeYaml(EDITED_YAML);
    await waitFor(() => expect(body()).toContain('EDITED — CHANGES NOT RE-TESTED'));
    flightMock.mockResolvedValueOnce({ ...PASSING_REPORT, pass: false, verdict: 'step step_detect unreachable' });

    fireEvent.click(screen.getByRole('button', { name: /save to server/i }));

    // RED pre-fix: the stale PASS authorised the publish and this never happened.
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('step step_detect unreachable'), 'error'),
    );
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('reports the flight-tested suffix on a first publish (W59 stale-closure fix)', async () => {
    // Pre-fix the success toast read `flightTest.report` from the render closure, which is
    // still null immediately after the gate runs a fresh test — so on the FIRST publish the
    // ADV-06 "pack flight-tested (N steps reachable)" note silently never appeared. The two
    // sibling cases in ScenarioAuthoringModal.test.tsx were asserting the message EXACTLY and
    // therefore pinned that bug; they are now stringContaining (see the note there).
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: /save to server/i }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('pack flight-tested (1 steps reachable)'), 'success'),
    );
  });
});

describe('W59 (ADV-06) · a flight-test run that produces NO verdict blocks publish', () => {
  // THE DEFECT. The publish gate's own contract (ScenarioAuthoringModal.tsx, "flight-test
  // FIRST — an untested pack is blocked from publish") is enforced by exactly one guard:
  //
  //     const report = staleReport ?? (await runFlightTest());
  //     if (report && !report.pass) { showToast(..., 'error'); return; }
  //
  // `runFlightTest` returns `null` — not a report — whenever the headless RUN fails rather
  // than the VERDICT: `flightTestScenarioAsync` rejects (FlightTestTimeoutError when the
  // worker took the pack and the 90 s budget expired, FlightTestRuntimeError when the twin
  // threw off-thread). For a null report the guard `report && !report.pass` is false, so
  // the gate falls through and publishes the pack with a plain success toast — an untested
  // pack reaches the server exactly as ADV-06 forbids. The W59 stale-report fix (the
  // sibling cases above) closed the STALE-VERDICT hole; this is the NO-VERDICT hole the
  // same gate still has, and it is the falsy-vs-null conflation the CampaignRunner suite
  // pins in its own AUDIT-1 block.
  //
  // The existing "a failing flight test blocks publish" case in ScenarioAuthoringModal.test.tsx
  // mocks a `pass: false` REPORT, which the guard catches — it never exercises the error
  // path that returns null.
  it('does not publish when the headless run errors (no report) and does not claim success', async () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    // The worker took the pack and the 90 s budget expired: a named error, NO partial
    // report. runFlightTest catches this and returns null — the run failed, the verdict
    // is not merely failing.
    flightMock.mockRejectedValueOnce(new FlightTestTimeoutError());

    fireEvent.click(screen.getByRole('button', { name: /save to server/i }));

    // The operator is told the run produced no verdict (error, not success)…
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('no verdict'), 'error'),
    );
    // …and the untested pack never reaches the server.
    expect(publishMock).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining('published'), 'success');
  });
});
