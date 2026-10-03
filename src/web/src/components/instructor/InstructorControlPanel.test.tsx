/**
 * NEW-FOD-ICP (W62) — first spec for InstructorControlPanel.
 *
 * The EPS injection button promised `Triggers battery short >55°C`. 55 °C is the
 * retired pre-FOD-1 literal: the engine now classifies cell #2 through
 * `isFodBatteryEmergency` (`shared/fodThresholds.ts`), called at
 * `sim/physicsEngine.ts:997`, whose temperature tier is 45 °C — and the branch
 * comment at `physicsEngine.ts:994-996` says plainly that the raw `> 55` gate was
 * replaced. An instructor deck is a promise about what the twin will do, so the
 * number here has to be the twin's number.
 *
 * The gate is read OUT OF THE RENDERED BUTTON TEXT and fed back through the engine's
 * own predicate, so the expectation is fault-model behaviour, not a restatement of
 * the label: a label of 55 fails the boundary check even though 55 is "also above 45".
 *
 * Gate policy (house rule, see FlightOpsRulebookModal.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FOD_THRESHOLDS, isFodBatteryEmergency } from '@shared/fodThresholds';
import type { FDIRScenario } from '../../types/satellite';
import { InstructorControlPanel } from './InstructorControlPanel';

const scenario = (overrides: Partial<FDIRScenario> = {}): FDIRScenario => ({
  id: 'eps-bat-002',
  code: 'EPS-BAT-002',
  title: 'Battery Cell #2 Thermal Runaway',
  subsystem: 'eps',
  difficulty: 'Critical',
  summary: 'Internal short in cell #2.',
  historicalAnalog: 'Miranda-class pack failure.',
  triggerTimeSeconds: 120,
  steps: [],
  successCriteria: [],
  recommendedTelemetryLookups: [],
  ...overrides,
});

/** Render the deck and return the EPS injection button. */
function renderDeck() {
  const onInjectManualFault = vi.fn();
  const active = scenario();
  render(
    <InstructorControlPanel
      scenarios={[active]}
      activeScenario={active}
      onSelectScenario={vi.fn()}
      onInjectManualFault={onInjectManualFault}
      onClearAllFaults={vi.fn()}
    />,
  );
  const button = screen.getByText('EPS: Cell #2 Excursion').closest('button');
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error('EPS injection button not rendered');
  }
  return { button, onInjectManualFault };
}

/** The temperature the deck advertises, parsed out of the rendered copy. */
function advertisedTempC(text: string): number {
  const parsed = /Triggers battery short\s*>\s*([\d.]+)\s*°C/.exec(text);
  if (!parsed) throw new Error(`deck does not state a battery-short temperature: "${text}"`);
  return Number(parsed[1]);
}

afterEach(cleanup);

describe('NEW-FOD-ICP · EPS injection button advertises the twin gate', () => {
  it('prints the temperature the emergency actually classifies at', () => {
    const label = renderDeck().button.textContent ?? '';
    const shownTempC = advertisedTempC(label);

    // The advertised value is the boundary itself, not merely "something hot":
    // one tick past it (with sagging voltage) is a runaway, the boundary alone
    // is not, because `isFodBatteryEmergency` uses a strict `>`.
    expect(isFodBatteryEmergency(shownTempC + 0.1, FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV - 0.1)).toBe(true);
    expect(isFodBatteryEmergency(shownTempC, FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV - 0.1)).toBe(false);
    // 55 °C — the retired literal — fails that second check while still reading as
    // "a temperature above the emergency tier", which is exactly how it hid.
  });

  it('is on the same side of the rule as the FDIR rulebook', () => {
    const shownTempC = advertisedTempC(renderDeck().button.textContent ?? '');
    expect(shownTempC).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
  });

  it('advertises no retired battery temperature anywhere in the deck', () => {
    const { container } = render(
      <InstructorControlPanel
        scenarios={[scenario()]}
        activeScenario={scenario()}
        onSelectScenario={vi.fn()}
        onInjectManualFault={vi.fn()}
        onClearAllFaults={vi.fn()}
      />,
    );
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/55\s*°?C/);
  });
});

describe('InstructorControlPanel · ordinary deck behaviour (first coverage)', () => {
  it('injects the named twin fault at the slider severity', () => {
    const { button, onInjectManualFault } = renderDeck();
    fireEvent.change(screen.getByLabelText('Fault injection severity'), { target: { value: '1.5' } });
    fireEvent.click(button);
    expect(onInjectManualFault).toHaveBeenCalledWith('BATTERY_CELL2_THERMAL_RUNAWAY', 1.5);
  });

  it('lists the curated scenarios and selects one', () => {
    const onSelectScenario = vi.fn();
    const active = scenario();
    const spare = scenario({ id: 'adcs-rw-001', code: 'ADCS-RW-001', title: 'RW-2 Bearing Friction' });
    render(
      <InstructorControlPanel
        scenarios={[active, spare]}
        activeScenario={active}
        onSelectScenario={onSelectScenario}
        onInjectManualFault={vi.fn()}
        onClearAllFaults={vi.fn()}
      />,
    );
    expect(screen.getByText('Curated FDIR Scenarios (2)').textContent).toContain('2');
    fireEvent.click(screen.getByText('ADCS-RW-001'));
    expect(onSelectScenario).toHaveBeenCalledWith(spare);
  });

  it('offers a reset that clears every injected fault', () => {
    const onClearAllFaults = vi.fn();
    render(
      <InstructorControlPanel
        scenarios={[scenario()]}
        activeScenario={scenario()}
        onSelectScenario={vi.fn()}
        onInjectManualFault={vi.fn()}
        onClearAllFaults={onClearAllFaults}
      />,
    );
    fireEvent.click(screen.getByText('Reset Nominal').closest('button') as HTMLButtonElement);
    expect(onClearAllFaults).toHaveBeenCalledTimes(1);
  });
});

/**
 * NEW-ICP-LITERALS (W67) — the severity caption.
 *
 * Three kinds of assertion, because they catch different failures and any one alone is
 * weak:
 *
 *  1. THE COPY AN INSTRUCTOR READS, byte for byte. `0.2×–2.0×` is visible promise text.
 *     Deriving the caption from the control's own `max` (which is `2`) naively prints
 *     `2×`, not `2.0×`, so the safe-looking refactor carried a silent copy change; this
 *     assertion is the gate that stops that landing unnoticed. It is also the gate that
 *     turns RED on purpose if someone widens a bound — the deck's promise text changed,
 *     so a human has to re-agree to it. That is the contract, not an obstacle.
 *  2. THE RELATIONSHIP, read back out of the DOM node: the caption's two numbers must be
 *     the `min` / `max` attributes of the slider beside it. This is NOT a mirror of the
 *     label — it is a falsifiable claim that prose and control are one definition, and it
 *     goes red the moment the caption is retyped as prose that disagrees (the defect this
 *     queue row files).
 *  3. THE FORMAT, as an invariant rather than a snapshot: each advertised bound carries
 *     exactly one decimal. This keeps the copy-change guard alive even once a bound is
 *     itself a decimal, where a `raw attribute vs formatted` comparison would be an
 *     accident of today's values rather than a rule.
 *
 * The caption's two special characters are built from their codepoints (U+00D7, U+2013)
 * instead of being pasted raw, so a latin1 round-trip of THIS file cannot silently turn
 * the guard itself into mojibake and make it assert the wrong string.
 *
 * Gate policy, unchanged from the top of this file: ZERO jest-dom matchers, plain DOM.
 */
const TIMES = String.fromCharCode(0xd7); // U+00D7 MULTIPLICATION SIGN
const EN_DASH = String.fromCharCode(0x2013); // U+2013 EN DASH

/** The slider, the caption under it, and the live severity readout beside its label. */
function renderSeverityRow() {
  const { container } = render(
    <InstructorControlPanel
      scenarios={[scenario()]}
      activeScenario={scenario()}
      onSelectScenario={vi.fn()}
      onInjectManualFault={vi.fn()}
      onClearAllFaults={vi.fn()}
    />,
  );
  const input = screen.getByLabelText('Fault injection severity') as HTMLInputElement;
  const caption = input.parentElement?.querySelector('span') as HTMLSpanElement | null;
  const output = container.querySelector('output') as HTMLOutputElement | null;
  if (!caption || !output) throw new Error('severity caption or readout not rendered');
  return { input, caption, output };
}

describe('NEW-ICP-LITERALS · severity caption is the control, not prose', () => {
  it('keeps the advertised copy byte for byte', () => {
    const { caption } = renderSeverityRow();
    expect(caption.textContent).toBe(`0.2${TIMES}${EN_DASH}2.0${TIMES}`);
  });

  it('prints exactly the bounds the slider declares', () => {
    const { input, caption } = renderSeverityRow();
    const derived =
      `${Number(input.min).toFixed(1)}${TIMES}` +
      `${EN_DASH}${Number(input.max).toFixed(1)}${TIMES}`;
    expect(caption.textContent).toBe(derived);
  });

  it('advertises every bound to exactly one decimal, whatever the numbers become', () => {
    const { caption } = renderSeverityRow();
    const bounds = (caption.textContent ?? '')
      .split(EN_DASH)
      .map((part) => part.replaceAll(TIMES, ''));
    expect(bounds).toHaveLength(2);
    // A rule rather than a snapshot: `2` (the naive form of `max`), `2.00`, and `2,0` all
    // fail it, and it keeps biting on a day when a bound is itself a decimal.
    for (const bound of bounds) {
      expect(bound).toBe(Number(bound).toFixed(1));
    }
  });

  it('moves by the step the slider declares, so the caption describes a reachable range', () => {
    const { input, output } = renderSeverityRow();
    const low = Number(input.min);
    // `0.2 + 0.1` is the float 0.30000000000000004, so the grid point is rounded once,
    // the same way the control itself renders it.
    const oneStepUp = Number((low + Number(input.step)).toFixed(1));
    fireEvent.change(input, { target: { value: String(oneStepUp) } });
    expect(output.textContent).toBe(`${oneStepUp.toFixed(1)}x`);
    expect(Number(input.value)).toBe(oneStepUp);
  });
});
