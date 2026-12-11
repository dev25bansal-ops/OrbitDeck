/**
 * Guided first-run entry — ScenarioAuthoringModal "Start from a template" row.
 *
 * WHAT THIS PINS.
 *  1. Every starter template in SCENARIO_TEMPLATES is a VALID canonical pack:
 *     it passes validateScenarioAgainstSchema AND compiles through
 *     compileScenario with NO loader diagnostics (the real loader records a
 *     diagnostic per bad pack — compileScenario returning non-null input-clean
 *     is not enough, a warning-only diagnostic would still compile, so the
 *     diagnostics array is asserted empty per template).
 *  2. Clicking a template on a PRISTINE editor loads it immediately (no arm).
 *  3. Clicking a template on a DIRTY editor (yamlCode differs from the modal's
 *     initial document) only ARMS the replacement ("Click again to replace
 *     editor"); the editor is untouched after the first click and replaced
 *     after the second — and a further edit disarms the arm.
 *  4. Editing the document after loading a template marks any flight-test
 *     verdict as stale (the pre-existing W59 behaviour, re-verified here).
 *
 * Mocking discipline: module boundaries only (toast, scenarioPackService,
 * twinStore, packFlightTest) — the REAL modal, loader (compileScenario /
 * validateScenarioAgainstSchema) and fault routing run, so a template that
 * drifts from the schema fails these tests, not just a type check.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { showToast } from '../../utils/toast';
import { publishScenarioPack } from '../../services/scenarioPackService';
import { twinStore } from '../../state/twinStore';
import { flightTestScenarioAsync } from '../../sim/packFlightTest';
import type { FlightTestReport } from '../../sim/packFlightTest';
import {
  compileScenario,
  loaderDiagnostics,
  validateScenarioAgainstSchema,
} from '../../scenarios/loader';
import { SCENARIO_TEMPLATES, ScenarioAuthoringModal } from './ScenarioAuthoringModal';
import { parse } from 'yaml';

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
}));

const publishMock = vi.mocked(publishScenarioPack);
const refreshMock = vi.mocked(twinStore.refreshScenarioPacks);
const flightMock = vi.mocked(flightTestScenarioAsync);
void showToast;
void publishMock;
void refreshMock;

/** A passing report whose steps mirror the modal's initial document. */
const PASSING_REPORT: FlightTestReport = {
  pass: true,
  verdict: 'flight test passed: every step reachable',
  faultType: 'RW2_BEARING_DEGRADATION',
  intensity: 1,
  onsetTimeS: 5,
  vehicleId: null,
  steps: [{
    id: 'step_detect_jitter',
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

function editor(): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: /edit scenario yaml/i }) as HTMLTextAreaElement;
}

function body(): string {
  return document.body.textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  refreshMock.mockResolvedValue();
  publishMock.mockResolvedValue({ ok: true, errors: [], message: 'published' });
  flightMock.mockResolvedValue(PASSING_REPORT);
});

afterEach(() => {
  cleanup();
});

describe('ScenarioAuthoringModal — starter templates pass the real loader', () => {
  it('packs the three guided-entry templates (minimal drill, battery fault, attitude drift)', () => {
    expect(SCENARIO_TEMPLATES.map((t) => t.name)).toEqual([
      'Minimal drill',
      'Battery fault',
      'Attitude drift',
    ]);
    // scenario_ids deliberately avoid the ten bundled library packs (…-01…10)
    // and keep the modal's initial SCN-ADCS-05; the shipped ids are pinned by
    // tests/unit/scenarioLoader.test.ts, so any future collision is loud there.
    const ids = SCENARIO_TEMPLATES.map((t) => {
      const doc = parse(t.yaml) as Record<string, unknown>;
      return String(doc['scenario_id']);
    });
    expect(ids).toEqual(['SCN-ADCS-11', 'SCN-EPS-11', 'SCN-ADCS-12']);
  });

  it.each(SCENARIO_TEMPLATES.map((t) => [t.name, t] as const))(
    'template "%s" validates and compiles clean through the canonical loader',
    (name, template) => {
      const before = loaderDiagnostics.length;
      const doc = parse(template.yaml) as unknown;
      // Shared schema rules (the modal's Step 3).
      expect(validateScenarioAgainstSchema(doc), name).toEqual([]);
      // Full compile (schema + W59 shape gate + fault routing + telemetry
      // signatures): non-null AND no diagnostic recorded for this source.
      const compiled = compileScenario(template.yaml, `templates-test://${template.id}`);
      expect(compiled, name).not.toBeNull();
      const mine = loaderDiagnostics.slice(before).filter((d) => d.source === `templates-test://${template.id}`);
      expect(mine, name).toEqual([]);
    },
  );

  it('loads a template into the pristine editor on the first click (no arm)', async () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    const initial = editor().value;
    expect(initial).toContain('SCN-ADCS-05');

    fireEvent.click(screen.getByRole('button', { name: 'Battery fault' }));

    expect(editor().value).toBe(SCENARIO_TEMPLATES[1].yaml);
    expect(editor().value).toContain('SCN-EPS-11');
    // A valid template compiles: the schema check flips to Pass after debounce.
    await waitFor(() => expect(body()).toContain('Schema Check: Pass (YAML'));
  });

  it('arms before replacing a dirty editor, then replaces on the second click', async () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    // Make the editor dirty: any deviation from the initial document counts.
    fireEvent.change(editor(), { target: { value: `${editor().value}\n# operator edit\n` } });
    const dirty = editor().value;

    fireEvent.click(screen.getByRole('button', { name: 'Attitude drift' }));
    // First click only arms — editor untouched, button flipped to confirm text.
    expect(editor().value).toBe(dirty);
    expect(body()).toContain('Click again to replace editor');
    expect(body()).toContain('discard your unsaved YAML edits');

    fireEvent.click(screen.getByRole('button', { name: /click again to replace editor/i }));
    expect(editor().value).toBe(SCENARIO_TEMPLATES[2].yaml);
    await waitFor(() => expect(body()).toContain('Schema Check: Pass (YAML'));
  });

  it('disarms a pending template replacement when the editor is edited again', () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    fireEvent.change(editor(), { target: { value: `${editor().value}\n# operator edit\n` } });

    fireEvent.click(screen.getByRole('button', { name: 'Minimal drill' }));
    expect(body()).toContain('Click again to replace editor');

    // Any further edit resets the arm (the yamlCode effect), so a stale confirm
    // can never replace a document the operator has since changed their mind in.
    fireEvent.change(editor(), { target: { value: `${editor().value}# more typing\n` } });
    expect(body()).not.toContain('Click again to replace editor');
    expect(screen.getByRole('button', { name: 'Minimal drill' })).toBeTruthy();
  });

  it('a template loaded after a flight test is not covered by the old verdict', async () => {
    render(<ScenarioAuthoringModal onAddCustomScenario={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /flight test/i }));
    await waitFor(() => expect(body()).toContain('Flight-tested'));

    // Pristine editor → template loads immediately; the tested text no longer
    // matches the document, so the badge must flip to the stale state.
    fireEvent.click(screen.getByRole('button', { name: 'Minimal drill' }));
    await waitFor(() => expect(body()).toContain('Edited — changes not re-tested'));
    expect(body()).not.toContain('✓ Flight-tested');
  });
});
