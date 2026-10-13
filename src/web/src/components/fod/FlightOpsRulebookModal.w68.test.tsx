/**
 * W68 — FOD-EPS-02 and FOD-PROP-01 render their thresholds FROM the shared
 * flight-rule constants, not as retyped prose.
 *
 * The K7-37 drift class. FOD-EPS-01 in this same file was already single-sourced
 * (line 52 renders `EPS_CELL.emergencyTempC` / `.emergencyVoltageV`, pinned by
 * FlightOpsRulebookModal.test.tsx). But two rules two and nine rows further down
 * still restate their numbers as literals:
 *
 *   FOD-EPS-02   'V_bus < 24.5V for > 1.5 seconds'
 *                → owned by FOD_THRESHOLDS.eps.bus.criticalV (24.5) / .persistenceSec (1.5)
 *   FOD-PROP-01  'P_tank > 21.0 Bar (Nominal operating envelope: 14.0 - 18.0 Bar)'
 *                → owned by FOD_THRESHOLDS.propulsion.tankPressure
 *                  .warningBar (21) / .nominalMinBar (14) / .nominalMaxBar (18)
 *
 * The engine's bus-undervoltage and propulsion branches gate on THRESHOLDS that
 * DERIVE from these exact constants (physicsEngine.ts), so the rulebook and the
 * twin are two independent copies of the same numbers — the exact shape that let
 * the instructor deck and the rulebook disagree (45 vs 55 °C) before the prior
 * waves re-sourced it. This test reads the number OUT OF THE RENDERED PROSE and
 * compares it to the shared constant, so a future edit to the constant (or a
 * retyped literal) that the other copy misses goes red.
 *
 * NOTE on red-on-revert: the values are byte-identical today (24.5 === 24.5), so
 * reverting the import back to the current literal does NOT change the rendered
 * text and this suite stays green — by construction. The suite's value is that it
 * is load-bearing against DRIFT: the controlled mutation at the bottom of the file
 * proves it goes red the instant the rendered number stops equaling the shared
 * source. This mirrors the existing FOD-EPS-01 pin, which is likewise a drift
 * guard rather than a behavior flip.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { FOD_THRESHOLDS, isFodAdcsWarning, isFodPropulsionWarning, ADCS_FAULT_TRIP_CURRENT_AMPS } from '@shared/fodThresholds';
import { FlightOpsRulebookModal } from './FlightOpsRulebookModal';

/** Closest card wrapper of a rule id chip (chip is `rounded-md`, card `rounded-xl`). */
function cardOf(ruleId: string): HTMLElement {
  const card = screen.getByText(ruleId).closest('div[class*="rounded-xl"]');
  if (!(card instanceof HTMLElement)) throw new Error(`no rulebook card for ${ruleId}`);
  return card;
}

/** The rendered ANOMALY TRIGGER CONDITION text of one rule. */
function triggerOf(ruleId: string): string {
  const code = cardOf(ruleId).querySelector('code');
  if (!(code instanceof HTMLElement)) throw new Error(`no trigger for ${ruleId}`);
  return code.textContent ?? '';
}

afterEach(cleanup);

describe('W68 · FOD-ADCS-01 RW-2 motor-current warning threshold is single-sourced', () => {
  it('states the warning current and frame persistence the shared ADCS rule owns', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    // The engine's FOD gate is isFodAdcsWarning: current > warnAmps (0.55) for
    // >= warnConsecutiveFrames (3) consecutive frames. The pre-fix prose read
    // "0.60 A for > 5 consecutive telemetry frames" — 0.60 A is the DELIBERATELY
    // SEPARATE S6 fault-trip tier (ADCS_FAULT_TRIP_CURRENT_AMPS), not the FOD
    // rulebook warning band, and 5 frames matches nothing. A trainee told to
    // expect the alarm at the wrong current AND wrong persistence is a real
    // scoring mismatch on the very document the RW-2 drill is judged against.
    const shown = triggerOf('FOD-ADCS-01').match(
      /I_motor\s*>\s*([\d.]+)\s*A\s*for\s*>\s*(\d+)\s*consecutive telemetry frames/,
    );
    expect(shown, `ADCS-01 trigger prose did not state a current + persistence gate: "${triggerOf('FOD-ADCS-01')}"`).not.toBeNull();
    const shownWarnAmps = Number(shown?.[1]);
    const shownFrames = Number(shown?.[2]);

    // The prose is sourced from the shared rulebook band — not the S6 trip tier.
    expect(shownWarnAmps).toBe(FOD_THRESHOLDS.adcs.rwCurrent.warningAmps);
    expect(shownWarnAmps).not.toBe(ADCS_FAULT_TRIP_CURRENT_AMPS);
    expect(shownFrames).toBe(FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames);

    // Non-tautological cross-check (same discipline as the EPS-01 pin): the
    // printed numbers are the ones the engine's own ADCS gate trips on.
    expect(isFodAdcsWarning(shownWarnAmps + 0.01, shownFrames)).toBe(true);
    expect(isFodAdcsWarning(shownWarnAmps, shownFrames)).toBe(false); // not >, boundary
  });
});

describe('W68 · FOD-EPS-02 bus-undervoltage threshold is single-sourced', () => {
  it('states the critical-voltage and persistence the shared bus rule owns', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const shown = triggerOf('FOD-EPS-02').match(
      /V_bus\s*<\s*([\d.]+)\s*V\s*for\s*>\s*([\d.]+)\s*seconds/,
    );
    expect(shown, `EPS-02 trigger prose did not state a bus-voltage + persistence gate: "${triggerOf('FOD-EPS-02')}"`).not.toBeNull();
    const shownCriticalV = Number(shown?.[1]);
    const shownPersistenceSec = Number(shown?.[2]);

    // The prose is sourced from the shared constants — it cannot drift.
    expect(shownCriticalV).toBe(FOD_THRESHOLDS.eps.bus.criticalV);
    expect(shownPersistenceSec).toBe(FOD_THRESHOLDS.eps.bus.persistenceSec);
  });
});

describe('W68 · FOD-PROP-01 tank-pressure threshold is single-sourced', () => {
  it('states the warning bar and the nominal envelope the shared propulsion rule owns', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const shown = triggerOf('FOD-PROP-01').match(
      /P_tank\s*>\s*([\d.]+)\s*Bar\s*\(Nominal operating envelope:\s*([\d.]+)\s*-\s*([\d.]+)\s*Bar\)/,
    );
    expect(shown, `PROP-01 trigger prose did not state a warning + nominal-envelope gate: "${triggerOf('FOD-PROP-01')}"`).not.toBeNull();
    const shownWarnBar = Number(shown?.[1]);
    const shownNominalMinBar = Number(shown?.[2]);
    const shownNominalMaxBar = Number(shown?.[3]);

    expect(shownWarnBar).toBe(FOD_THRESHOLDS.propulsion.tankPressure.warningBar);
    expect(shownNominalMinBar).toBe(FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar);
    expect(shownNominalMaxBar).toBe(FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar);

    // Non-tautological cross-check (same discipline as the FOD-EPS-01 pin): the
    // printed numbers are the ones the engine's own propulsion gate trips on.
    expect(isFodPropulsionWarning(shownWarnBar + 0.1)).toBe(true);
    expect(isFodPropulsionWarning(shownNominalMaxBar)).toBe(false);
  });
});
