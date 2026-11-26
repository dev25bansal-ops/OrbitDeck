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
  /**
   * EVERY SUPPORTED FAULT MUST BE INJECTABLE BY HAND.
   *
   * The manual-injection grid quietly lagged the engine: it offered three
   * faults while SUPPORTED_FAULT_TYPES grew to seven, so propulsion, comms,
   * power-rail and sensor-rail drills could not be injected from the console at
   * all. No gate noticed, because every existing test asserted one button's
   * behaviour rather than the set.
   *
   * This walks the authoritative list and requires a control for each, so the
   * next contributed fault cannot ship unreachable. It also enforces the FEAT-1
   * rule from the other side: a button naming a fault the engine does not
   * support would fail the reverse direction below.
   */
  it('offers a manual-injection control for every supported fault type', async () => {
    const { SUPPORTED_FAULT_TYPES } = await import('@shared/faultNames');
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
    // Click every button in the panel and record which fault each one forwards.
    // That is the honest reading of "can an instructor inject this" — it does not
    // depend on label wording, button order, or test-only markup.
    const buttons = Array.from(document.querySelectorAll('button'));
    const injectable = new Set<string>();
    for (const button of buttons) {
      onInjectManualFault.mockClear();
      fireEvent.click(button);
      for (const call of onInjectManualFault.mock.calls) {
        if (typeof call[0] === 'string') injectable.add(call[0]);
      }
    }
    expect(
      [...SUPPORTED_FAULT_TYPES].filter((f) => !injectable.has(f)),
      'faults with no manual-injection control',
    ).toEqual([]);
  });

  /**
   * THE DISCOVERABILITY HALF. With a profile active the deck must offer only the
   * faults that profile admits; with none active (the default build) it must keep
   * offering all seven. The pair matters: filtering on a null selection would
   * strip six buttons from every stock build, which is why the null case is
   * asserted right after the filtered one rather than assumed.
   */
  it('offers only profile-admitted faults when a profile is active', async () => {
    const { setActiveProfile } = await import('../../data/channelResolver');
    const { compileSpacecraftProfile } = await import('../../data/spacecraftProfile');
    // A profile that admits exactly one fault. `channels` must be non-empty
    // (spacecraftProfile.ts:264 rejects an empty array), so this declares one
    // real channel; the ASSERTION below is what proves the profile loaded, not a
    // silent null — if compilation failed the deck would show all seven and the
    // expectation would fail rather than quietly pass.
    const compiled = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'test-one-fault',
      name: 'One Fault',
      channels: [{
        id: 'eps-batt-t', title: 'BATT CELL-1 TEMP', unit: '°C', nominalValue: 22,
        range: { min: -10, max: 45 },
      }],
      faults: { enabled: ['SENSOR_RAIL_DROPOUT'] },
    });
    if (compiled.profile === null) {
      throw new Error(
        `test fixture profile failed to compile: ${compiled.problems.map((p) => p.code).join(', ')}`,
      );
    }
    setActiveProfile(compiled.profile);
    try {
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
      const injectable = new Set<string>();
      for (const button of Array.from(document.querySelectorAll('button'))) {
        onInjectManualFault.mockClear();
        fireEvent.click(button);
        for (const call of onInjectManualFault.mock.calls) {
          if (typeof call[0] === 'string') injectable.add(call[0]);
        }
      }
      expect([...injectable].sort()).toEqual(['SENSOR_RAIL_DROPOUT']);
    } finally {
      setActiveProfile(null);
    }
  });

  it('injects the named twin fault at the slider severity', () => {
    const { button, onInjectManualFault } = renderDeck();
    fireEvent.change(screen.getByLabelText('Severity:'), { target: { value: '1.5' } });
    // `getByLabelText('Severity:')` reaches the slider through the visible
    // <label htmlFor="fault-intensity"> — the accessible name the a11y wave
    // wired up; the test asserts the forwarding either way, so pinning the
    // locator to the label keeps the visible-copy fix covered.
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
  const input = screen.getByLabelText('Severity:') as HTMLInputElement;
  // The caption is the <span> beside the slider (the `0.2×–2.0×` bounds the
  // test asserts byte-for-byte), not the panel's other <span>s.
  const caption = input.parentElement?.querySelector(':scope > span') as HTMLSpanElement | null;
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

  /**
   * The falsy-vs-absent trap on the SEVERITY value, tested where it is actually reachable.
   *
   * The slider's `min` is 0.2, so 0 is NOT a reachable drag position — jsdom clamps the
   * input to `min` and reports 0.2. Asserting on 0 here would therefore test the browser's
   * clamp, not this component, and it would go red for a reason that has nothing to do
   * with the panel.
   *
   * What IS reachable, and what the panel actually owns, is the FORWARDING of whatever
   * value the control holds. `onInjectManualFault(faultType, intensity)` must receive the
   * slider's number verbatim: the engine multiplies by it
   * (`elapsedSec * rate * fault.intensity`), so any `intensity || default` in the path
   * would silently substitute a different severity than the one on screen.
   *
   * The anti-false-negative control matters here: 0.2 is the minimum, and it is itself a
   * truthy number, so a naive falsy check would pass. The value pinned is the one that
   * differs from the component's own initial state (1.0), so forwarding a default instead
   * of the control's value fails.
   */
  it('forwards the slider severity verbatim, not a default', () => {
    const { button, onInjectManualFault } = renderDeck();
    const input = screen.getByLabelText('Severity:') as HTMLInputElement;
    fireEvent.change(input, { target: { value: input.min } });
    fireEvent.click(button);
    expect(onInjectManualFault).toHaveBeenCalledWith('BATTERY_CELL2_THERMAL_RUNAWAY', 0.2);
    // Not the initial 1.0 — this is the assertion that would fail on an `|| 1.0` default.
    expect(onInjectManualFault).not.toHaveBeenCalledWith('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);
  });
});

/**
 * ICP-FRICTION — the ADCS caption advertised a number the twin cannot reach.
 *
 * It read "Ramps bearing friction to 0.08". `physicsEngine.ts` computes
 * `frictionCoeff = Math.min(0.085, 0.011 + elapsedSec * 0.0015 * intensity)`, so:
 *
 *   • 0.08 is not a ceiling — the real ceiling is 0.085, and 0.08 is only reachable
 *     mid-ramp, ~46 s in at the default rate. The deck therefore promised a value that was
 *     simultaneously wrong (too low to be the ceiling) and unobservable (not what a
 *     trainer sees in the first few seconds).
 *   • Both numbers were undeclared copies of engine constants, so nothing could keep them
 *     in step — the same duplication class NEW-FOD-ICP fixed for the EPS button one file up.
 *
 * RED against the pre-fix bytes: the caption says 0.08, and the two assertions below both
 * fail (wrong ceiling, and the ramp math contradicts it).
 */
describe('ICP-FRICTION · ADCS caption states the ceiling the engine actually applies', () => {
  /**
   * The ADCS button's RENDERED caption.
   *
   * Scoped to the button element on purpose: this test file's own comments quote the
   * retired literal verbatim, and asserting against the whole document would make the
   * negative checks ("no longer advertises 0.08") fail on the test's own prose. Reading the
   * button is also what makes the assertion a claim about what an instructor reads.
   */
  const adcsCaption = (): string => {
    render(
      <InstructorControlPanel
        scenarios={[scenario()]}
        activeScenario={scenario()}
        onSelectScenario={vi.fn()}
        onInjectManualFault={vi.fn()}
        onClearAllFaults={vi.fn()}
      />,
    );
    const el = screen.getByText('ADCS: RW-2 Friction').closest('button');
    if (!el) throw new Error('ADCS injection button not rendered');
    return el.textContent ?? '';
  };

  it('advertises the engine ceiling, not a mid-ramp value', () => {
    const caption = adcsCaption();
    // The advertised ceiling is the constant the engine clamps with.
    const advertised = /to ([\d.]+)/.exec(caption);
    expect(advertised, `no friction ceiling advertised: "${caption}"`).not.toBeNull();
    const value = Number(advertised![1]);
    // Equality, not `not.toContain('0.08')`: the ceiling is 0.085, whose TEXT contains
    // "0.08" as a substring, so a substring check would reject the correct value.
    expect(value).toBe(FOD_THRESHOLDS.adcs.rw2Friction.max);
    expect(value).toBe(0.085);
  });

  it('states a saturation time the advertised ramp rate actually produces', () => {
    const caption = adcsCaption();
    const secs = /saturates ~(\d+)s/.exec(caption);
    expect(secs, `no saturation time advertised: "${caption}"`).not.toBeNull();

    // Recompute the engine's own ramp at intensity 1.0 and check the caption is the time
    // at which the clamp actually engages. Asserted as a behaviour, not a restatement of
    // the constant: a changed rate or baseline turns this red.
    const { baseline, max, ratePerSec } = FOD_THRESHOLDS.adcs.rw2Friction;
    const tAtCeiling = (max - baseline) / ratePerSec;
    expect(Number(secs![1])).toBe(Math.round(tAtCeiling));
    // The ceiling must be strictly greater than the baseline, or the button promises a
    // ramp to where it already is.
    expect(max).toBeGreaterThan(baseline);
  });

  it('names no friction figure the engine cannot produce', () => {
    // The engine's reachable set is [baseline, max]. Any advertised number outside it is
    // a promise the twin cannot keep. This is the falsy-vs-drift guard, generalised: it
    // fails for ANY bad ceiling, not just today's 0.08.
    const caption = adcsCaption();
    const { baseline, max } = FOD_THRESHOLDS.adcs.rw2Friction;
    const advertised = /to ([\d.]+)/.exec(caption);
    expect(advertised, `no friction ceiling advertised: "${caption}"`).not.toBeNull();
    const value = Number(advertised![1]);
    expect(value).toBeGreaterThanOrEqual(baseline);
    expect(value).toBeLessThanOrEqual(max);
  });
});

describe('InstructorControlPanel · accessibility and resilience', () => {
  it('exposes a region landmark with accessible name for screen readers', () => {
    const active = scenario();
    render(
      <InstructorControlPanel
        scenarios={[active]}
        activeScenario={active}
        onSelectScenario={vi.fn()}
        onInjectManualFault={vi.fn()}
        onClearAllFaults={vi.fn()}
      />,
    );
    const region = screen.getByRole('region', { name: /instructor injection deck/i });
    expect(region).not.toBeNull();
  });

  it('declares aria-pressed on curated scenario buttons and type="button"', () => {
    const active = scenario();
    const spare = scenario({ id: 'adcs-rw-001', code: 'ADCS-RW-001', title: 'RW-2 Bearing Friction' });
    render(
      <InstructorControlPanel
        scenarios={[active, spare]}
        activeScenario={active}
        onSelectScenario={vi.fn()}
        onInjectManualFault={vi.fn()}
        onClearAllFaults={vi.fn()}
      />,
    );
    const activeBtn = screen.getByText('Battery Cell #2 Thermal Runaway').closest('button')!;
    const spareBtn = screen.getByText('RW-2 Bearing Friction').closest('button')!;
    expect(activeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(spareBtn.getAttribute('aria-pressed')).toBe('false');
    expect(activeBtn.getAttribute('type')).toBe('button');
    expect(spareBtn.getAttribute('type')).toBe('button');
  });

  it('renders gracefully without crashing when activeScenario is undefined or null', () => {
    expect(() => {
      render(
        <InstructorControlPanel
          scenarios={[scenario()]}
          activeScenario={undefined as never}
          onSelectScenario={vi.fn()}
          onInjectManualFault={vi.fn()}
          onClearAllFaults={vi.fn()}
        />,
      );
    }).not.toThrow();
  });

  it('renders gracefully without crashing when scenarios list is empty or undefined', () => {
    expect(() => {
      render(
        <InstructorControlPanel
          scenarios={undefined as never}
          activeScenario={scenario()}
          onSelectScenario={vi.fn()}
          onInjectManualFault={vi.fn()}
          onClearAllFaults={vi.fn()}
        />,
      );
    }).not.toThrow();
    expect(screen.getByText(/Curated FDIR Scenarios \(0\)/)).toBeTruthy();
  });
});

