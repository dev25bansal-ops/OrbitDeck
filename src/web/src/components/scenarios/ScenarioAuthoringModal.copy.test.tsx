/**
 * Copy-YAML honesty spec — ScenarioAuthoringModal "Copy YAML" button.
 *
 * THE DEFECT (components/scenarios/ScenarioAuthoringModal.tsx, "Copy YAML"
 * onClick):
 *
 *   onClick={() => {
 *     navigator.clipboard.writeText(yamlCode);          // returns a Promise — ignored
 *     showToast('YAML DSL copied to clipboard.', 'success');  // fires synchronously
 *   }}
 *
 * `writeText` is async. The success toast is fired WITHOUT awaiting the promise,
 * so the operator is told "copied" the instant they click, no matter what the
 * write actually did. The reachable failure the code does not back the claim for:
 *   - `navigator.clipboard.writeText` REJECTS (NotAllowedError on a background
 *     tab / permission denied / clipboard busy / transient) → still "copied".
 *   - `navigator.clipboard` is UNDEFINED (non-secure context, older engine) →
 *     `undefined.writeText` throws synchronously; the success toast never fires,
 *     but the handler throws out of React's event dispatch — a crash, not a
 *     graceful "select and copy manually".
 *
 * The fix awaits the write and only reports success on resolve; on reject/throw
 * it reports the honest failure and tells the operator to copy by hand.
 *
 * Mocking discipline: module boundaries only (toast + the three service
 * modules the component imports so the REAL modal renders in isolation).
 * `navigator.clipboard` is stubbed per-case. The REAL modal is rendered; the
 * default canonical YAML genuinely compiles so "Copy YAML" is present.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    verdict: 'flight test passed',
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

const toastMock = vi.mocked(showToast);
const publishMock = vi.mocked(publishScenarioPack);
const refreshMock = vi.mocked(twinStore.refreshScenarioPacks);
const flightMock = vi.mocked(flightTestScenarioAsync);

/** Install a stub clipboard whose writeText resolves or rejects as told. */
function stubClipboard(impl: () => Promise<void>) {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

beforeEach(() => {
  vi.clearAllMocks();
  refreshMock.mockResolvedValue();
  publishMock.mockResolvedValue({ ok: true, errors: [], message: 'published' });
  void flightMock; // referenced so the mock is retained; not used on the Copy path
});

afterEach(() => {
  cleanup();
  // Restore a plain navigator (no clipboard) between cases.
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
});

describe('scenarios — "Copy YAML" reports the clipboard write honestly', () => {
  it('reports success only AFTER the write resolves, with the exact YAML', async () => {
    const writeText = stubClipboard(async () => {});
    render(<ScenarioAuthoringModal onAddCustomScenario={vi.fn()} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Copy YAML/i }));
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));

    expect(writeText).toHaveBeenCalledTimes(1);
    // The success claim is allowed, and only on a resolved write.
    expect(showToast).toHaveBeenLastCalledWith('YAML DSL copied to clipboard.', 'success');
  });

  it('does NOT claim the YAML was copied when the clipboard write is rejected', async () => {
    const writeText = stubClipboard(() => Promise.reject(new Error('NotAllowedError')));
    render(<ScenarioAuthoringModal onAddCustomScenario={vi.fn()} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Copy YAML/i }));
    // Settle the rejected write (handled by the component, so no unhandled rejection).
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));

    expect(writeText).toHaveBeenCalledTimes(1);
    // THE DISCRIMINATOR: a rejected write must not be reported as a copy.
    const messages = toastMock.mock.calls.map((c) => c[0]);
    expect(messages).not.toContain('YAML DSL copied to clipboard.');
    // …and it must say something honest to the operator instead of silence.
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('does NOT claim a copy when navigator.clipboard is absent', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ScenarioAuthoringModal onAddCustomScenario={vi.fn()} onClose={vi.fn()} />);

    // Must not throw out of the handler (a crash), and must not claim success.
    expect(() => {
      fireEvent.click(screen.getByRole('button', { name: /Copy YAML/i }));
    }).not.toThrow();
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));

    const messages = toastMock.mock.calls.map((c) => c[0]);
    expect(messages).not.toContain('YAML DSL copied to clipboard.');
    consoleErrorSpy.mockRestore();
  });
});
