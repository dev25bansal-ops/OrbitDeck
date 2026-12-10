/**
 * NEW-SAM-1 spec — ScenarioAuthoringModal publish vs refresh outcome separation.
 *
 * The defect (audit 2026-09-30, MEDIUM): `handlePublishToServer` returned
 * `twinStore.refreshScenarioPacks()` from inside the publish `.then`, so a refresh
 * rejection AFTER an accepted publish fell into the generic
 * `.catch(() => showToast('Publish failed unexpectedly.', 'error'))` — the operator
 * was told a SUCCESSFUL publish (the POST returned 2xx, the pack IS stored) had
 * failed. K1-12 (W62) made refresh reject less often but left `loadScenarioPacks`
 * rejectable BY CONTRACT ("this function has no try/catch — … it can therefore
 * REJECT", scenarioPackService.ts:98-99), so the path is live.
 *
 * What these tests pin:
 *   1. server-rejected publish → precise error toast + inline server errors, no
 *      refresh, and NEVER the generic 'Publish failed unexpectedly.' — case 1.
 *   2. accepted publish + refresh resolves → success toast, refresh attempted,
 *      no degraded/error toast and no false claims — case 2.
 *   3. accepted publish + refresh REJECTS → success toast PLUS an honest degraded
 *      'warning' naming both facts (stored + reload failed), the error logged via
 *      console.error (never swallowed — that would reopen K1-12), the publish
 *      button re-enabled (no corrupt state), and 'Publish failed unexpectedly.'
 *      NEVER shown — case 3. ← THE DISCRIMINATOR: RED on the pre-fix bytes.
 *   4. defensively rejected publish promise → stays a hard 'error' (the fix must
 *      not tip into over-optimism; no real failure may become a soft warning).
 *
 * Mocking discipline: module boundaries only (toast, scenarioPackService,
 * twinStore, packFlightTest) — no network, no twin instance, no physics worker.
 * The REAL modal is rendered (loader/faultRouting/yaml real, so the default
 * canonical YAML genuinely compiles and genuinely enables "Save to Server").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { showToast } from '../../utils/toast';
import { publishScenarioPack } from '../../services/scenarioPackService';
import { twinStore } from '../../state/twinStore';
import { flightTestScenarioAsync } from '../../sim/packFlightTest';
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
  flightTestScenarioAsync: vi.fn(async () => ({
    pass: true,
    verdict: 'flight test passed: every step reachable',
    faultType: 'RW2_BEARING_DEGRADATION',
    intensity: 1,
    onsetTimeS: 5,
    steps: [{ id: 'step_detect_jitter' }],
    alarmTimings: [],
    failures: [],
    simulatedSeconds: 60,
    completed: true,
  })),
}));

const publishMock = vi.mocked(publishScenarioPack);
const refreshMock = vi.mocked(twinStore.refreshScenarioPacks);
const toastMock = vi.mocked(showToast);
const flightMock = vi.mocked(flightTestScenarioAsync);

const PUBLISH_OK = { ok: true, errors: [], message: 'Pack "scn-adcs-05" published to the server.' };

/** Two-step publish: the first click arms, the second click publishes. */
function renderAndClickPublish() {
  render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
  const button = screen.getByRole('button', { name: /save to server/i });
  fireEvent.click(button);
  fireEvent.click(screen.getByRole('button', { name: /click again to publish/i }));
  return button;
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  // Default: a healthy flight test, an accepted publish, a refresh that resolves.
  refreshMock.mockResolvedValue();
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  consoleErrorSpy.mockRestore();
});

describe('ScenarioAuthoringModal — publish vs refresh outcomes (NEW-SAM-1)', () => {
  it('case 1: a server-rejected publish is reported with the precise server error, never attempts a refresh', async () => {
    publishMock.mockResolvedValue({
      ok: false,
      errors: ['steps: required by the canonical schema'],
      message: 'Scenario YAML failed server-side schema validation.',
    });
    renderAndClickPublish();

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        'Scenario YAML failed server-side schema validation.',
        'error',
      ),
    );
    expect(refreshMock).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalledWith('Publish failed unexpectedly.', 'error');
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining('published'), 'success');
    // inline server-error strip shows the FIRST server error (serverErrors[0],
    // not the summary message) — the strip is state the operator keeps after the
    // toast auto-dismisses.
    await screen.findByText(/^Server: steps: required by the canonical schema/);
  });

  it('case 2: accepted publish + successful refresh shows the success toast and hot-reloads, with no degraded/error claim', async () => {
    publishMock.mockResolvedValue(PUBLISH_OK);
    renderAndClickPublish();

    // W59 LOOSENED, with justification: this asserted the toast equals PUBLISH_OK.message
    // EXACTLY, which passed only because of a stale-closure bug — the publish handler read
    // `flightTest.report` from the render closure, where it was still null right after the
    // gate ran a fresh flight test, so the ADV-06 "pack flight-tested (N steps reachable)"
    // suffix silently never appeared on the common path (a first-time publish). W59 reads the
    // verdict the gate actually used, so the truthful suffix now appears. The case's REAL
    // contract is the outcome of the REFRESH — success toast, hot-reload, no degraded/error
    // claim — and those three assertions below are unchanged and still exact.
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining(PUBLISH_OK.message), 'success'),
    );
    expect(refreshMock).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /save to server/i })).not.toBeDisabled(),
    );
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining('could not reload'), 'warning');
    expect(toastMock).not.toHaveBeenCalledWith('Publish failed unexpectedly.', 'error');
  });

  it('case 3: accepted publish + rejected refresh tells the operator DEGRADED, not FAILED (discriminator: RED pre-fix)', async () => {
    publishMock.mockResolvedValue(PUBLISH_OK);
    refreshMock.mockRejectedValue(new Error('hostile pack threw inside loadScenarioPacks'));
    const button = renderAndClickPublish();

    // The publish itself was acknowledged truthfully… (see case 2 for why this is now
    // stringContaining rather than an exact match — the W59 stale-closure fix.)
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining(PUBLISH_OK.message), 'success'),
    );
    // …and the refresh failure is REPORTED (console.error — swallowing it would
    // reopen K1-12), announced as a degraded state, and NOT as a publish failure.
    await waitFor(() => expect(consoleErrorSpy).toHaveBeenCalled());
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('published and stored on the server'), 'warning'),
    );
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('could not reload'), 'warning');
    expect(toastMock).not.toHaveBeenCalledWith('Publish failed unexpectedly.', 'error');

    // State hygiene after the shared-catch era: spinner released, no phantom
    // server validation errors, nothing left "disabled".
    await waitFor(() => expect(button).not.toBeDisabled());
    expect(screen.queryByText(/^Server: /)).not.toBeInTheDocument();
  });

  it('case 4 guard: a genuinely rejected publish promise stays a hard error (no over-optimism)', async () => {
    publishMock.mockRejectedValue(new Error('transport exploded before the request'));
    renderAndClickPublish();

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('Publish failed unexpectedly.', 'error'),
    );
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining('published'), 'success');
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining('could not reload'), 'warning');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /save to server/i })).not.toBeDisabled(),
    );
  });

  it('flight test runs first and a failing flight test blocks publish entirely', async () => {
    flightMock.mockResolvedValueOnce({
      pass: false,
      verdict: 'step step_switch_filtering never reached',
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1,
      onsetTimeS: 5,
      // The vehicle the twin reported against; null for a fixture that never ran a twin.
      vehicleId: null,
      steps: [{ id: 'step_detect_jitter', phase: 'detect', snippet: 'ACK_ALARM', timeLimitS: 40, reachable: true }],
      alarmTimings: [],
      failures: [{ id: 'step_switch_filtering', phase: 'isolate', snippet: 'ADCS_SWITCH_WHEEL_SPARE()', timeLimitS: 60, reachable: false }],
      simulatedSeconds: 60,
      completed: true,
    });
    publishMock.mockResolvedValue(PUBLISH_OK);
    renderAndClickPublish();

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        'Pack flight test failed: step step_switch_filtering never reached',
        'error',
      ),
    );
    expect(publishMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('renders on the dark MCC palette with high-contrast CTAs, focus rings, and responsive layout', () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    const dialog = screen.getByRole('dialog', { name: /FDIR Scenario Authoring Studio/i });
    expect(dialog).toHaveClass('od-dialog-backdrop');
    expect(dialog.innerHTML).not.toMatch(/\b(bg-white|bg-slate-50|bg-slate-100|bg-slate-200|rounded-2xl)\b/);
    expect(dialog.querySelector('.od-dialog-surface')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /edit scenario yaml/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Parsed scenario preview' })).toBeTruthy();

    const saveBtn = screen.getByRole('button', { name: /save to server/i });
    expect(saveBtn).toHaveClass('od-control');
    expect(saveBtn).not.toHaveClass('od-control-primary');

    const compileBtn = screen.getByRole('button', { name: /compile & load to simulator/i });
    expect(compileBtn).toHaveClass('od-control', 'od-control-primary');

    expect(saveBtn.parentElement?.className).toContain('flex-wrap');
    expect(saveBtn.parentElement?.className).toContain('gap-2');
  });
});
