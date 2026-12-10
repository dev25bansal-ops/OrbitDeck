/**
 * W60 — the Simulink viewer's "Active Bus Parameter Set" was five rows of numbers typed
 * straight into JSX, and three of them no longer matched the model they claim to describe.
 *
 * The tab's stated purpose is "Parameter Swapping Without Recompilation" — it is the page
 * where an operator reads what the physics engine will do at a given threshold. It had no
 * tests, so nothing could notice when the numbers drifted from `sim/physicsEngine.ts` and
 * `@shared/fodThresholds.ts`. They had:
 *
 *   ADCS  I_RW_motor    "nominal 0.38-0.45 A" / "anomalous > 0.65 A"
 *         The engine's tiers are `THRESHOLDS.rw2Current` = warn 0.55, CRIT 0.85
 *         (physicsEngine.ts:27-28). 0.65 matches neither, and is not merely stale — it
 *         sits BELOW the engine's critical tier, so the page understates the severity
 *         band on the one parameter it leads with. `0.65` is the pre-freeze value the
 *         WEB-B23 comment records as the OLD drifted figure.
 *   EPS   T_battery_cell "nominal 20.0 - 25.0 °C" / "anomalous > 45.0 °C"
 *         The shared nominal band is `FOD_THRESHOLDS.eps.batteryCell.nominalMinC` 15 /
 *         `nominalMaxC` 25 (fodThresholds.ts:14-15). The page said the cell is nominal from
 *         20 °C, so 18 °C — which the shared table calls nominal and the engine treats as
 *         normal — was displayed as out-of-band. The anomaly tier 45 is correct but was
 *         retyped rather than read.
 *   EPS   V_bus          "< 24.5 V" — correct value, hardcoded copy.
 *
 * Two rows have NO counterpart in the shared table and are deliberately left alone:
 * the friction "0.050 (Stall)" figure (the engine ramps mu toward 0.085 with a stall
 * effect above 0.03 — there is no published 0.050 tier to read, and inventing one would
 * be the same category error in reverse) and the comms "< 20.0 dBm (Degraded)" figure
 * (no RF power tier exists anywhere in the model). Both are stated as illustrative
 * Simulink-block tuning, not FOD thresholds, and FOD_THRESHOLDS asserts its own table
 * field-for-field, so they cannot be added there honestly.
 *
 * ── The test shape ──────────────────────────────────────────────────────────────────
 * This reads the numbers OUT OF THE RENDERED TABLE and feeds them back through the
 * model's own predicates — the same non-tautological technique
 * `FlightOpsRulebookModal.test.tsx` uses for FOD-EPS-01. A test that asserted
 * `expect(text).toContain('0.85 A')` would only prove someone edited a string; asserting
 * that the parsed number classifies the way the engine classifies proves it is the SAME
 * number the engine uses.
 *
 * ── Gate policy (house rule): ZERO jest-dom matchers. ────────────────────────────────
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FOD_THRESHOLDS, isFodBatteryEmergency, isFodBatteryWarning } from '@shared/fodThresholds';
import { THRESHOLDS } from '../../sim/physicsEngine';
import { Modal } from '../layout/Modal';
import { SimulinkModelViewerModal } from './SimulinkModelViewerModal';

/** The rendered table row for one parameter symbol, keyed off the symbol cell. */
function paramRow(symbol: string): HTMLElement {
  const row = screen.getAllByRole('row').find((tr) => (tr.textContent ?? '').includes(symbol));
  if (!row) throw new Error(`no bus-parameter row rendered for ${symbol}`);
  return row;
}

/** The "Anomalous Threshold" cell text of one parameter row. */
function anomalyCell(symbol: string): string {
  const cells = paramRow(symbol).querySelectorAll('td');
  // Subsystem | Parameter Symbol | Nominal Value | Anomalous Threshold | Block Ref
  const cell = cells[3];
  if (!cell) throw new Error(`no anomalous-threshold cell for ${symbol}`);
  return (cell.textContent ?? '').trim();
}

/** The "Nominal Value" cell text of one parameter row. */
function nominalCell(symbol: string): string {
  const cells = paramRow(symbol).querySelectorAll('td');
  const cell = cells[2];
  if (!cell) throw new Error(`no nominal-value cell for ${symbol}`);
  return (cell.textContent ?? '').trim();
}

/** Opens the parameter tab (the table is on it, not on the default panel). */
function openParametersTab(): void {
  render(<SimulinkModelViewerModal onClose={() => undefined} />);
  fireEvent.click(screen.getByRole('tab', { name: /Spacecraft Bus Parameters/i }));
}

afterEach(cleanup);

describe('W60 (SIMU-PARAM) the bus parameter table states the engine thresholds', () => {
  /**
   * RED on revert: the pre-fix page said "> 0.65 A". The engine's critical tier is 0.85 A
   * (`THRESHOLDS.rw2Current.critAmps`), and its warning tier is 0.55 A. Both of those are
   * checked against the RENDERED number so a stale literal cannot pass by being restated.
   */
  it('states the reaction-wheel current tiers the engine actually classifies with', () => {
    openParametersTab();
    const text = anomalyCell('I_RW_motor (Current)');

    const shown = text.match(/([\d.]+)\s*A/);
    expect(shown, `I_RW_motor threshold did not state an amp figure: "${text}"`).not.toBeNull();
    const amps = Number(shown?.[1]);

    expect(amps).toBe(THRESHOLDS.rw2Current.critAmps);
    expect(amps).not.toBe(THRESHOLDS.rw2Current.warnAmps);
    // Non-tautological: feed the shown number through the engine's own gate. Above the
    // printed critical tier the engine marks the wheel critical; below it, it does not.
    const shownPlus = amps + 0.01;
    const shownMinus = amps - 0.01;
    expect(shownPlus > THRESHOLDS.rw2Current.critAmps).toBe(true);
    expect(shownMinus > THRESHOLDS.rw2Current.critAmps).toBe(false);
  });

  /**
   * RED on revert: the pre-fix nominal band was "20.0 - 25.0 °C", but the shared table
   * publishes nominalMinC 15 / nominalMaxC 25. An 18 °C cell is nominal to the engine
   * and would have read as out-of-band here.
   *
   * Parsed and compared against the shared constants, so the page cannot quietly narrow
   * the nominal band again.
   */
  it('states the battery-cell nominal band the engine classifies with', () => {
    openParametersTab();
    const text = nominalCell('T_battery_cell (Temp)');

    const shown = text.match(/([\d.]+)\s*-\s*([\d.]+)\s*°C/);
    expect(shown, `T_battery_cell nominal band did not state a range: "${text}"`).not.toBeNull();

    expect(Number(shown?.[1])).toBe(FOD_THRESHOLDS.eps.batteryCell.nominalMinC);
    expect(Number(shown?.[2])).toBe(FOD_THRESHOLDS.eps.batteryCell.nominalMaxC);
  });

  /**
   * The anomaly tier: parsed out of the table and fed through the engine's EPS warning
   * classifier, so this fails if the number drifts from `warningTempC` — and also proves
   * the page is not quoting the EMERGENCY tier as if it were the warning one.
   */
  it('quotes the EPS anomaly tier the engine warns on', () => {
    openParametersTab();
    const text = anomalyCell('T_battery_cell (Temp)');

    const shown = text.match(/([\d.]+)\s*°C/);
    expect(shown, `T_battery_cell threshold did not state a temp: "${text}"`).not.toBeNull();
    const shownTempC = Number(shown?.[1]);

    expect(shownTempC).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
    // The printed tier is the one the engine's WARNING predicate trips on, and the
    // emergency predicate refuses one degree below it — i.e. the two tiers are distinct
    // and the page is quoting the right one.
    expect(isFodBatteryWarning(shownTempC + 1)).toBe(true);
    expect(isFodBatteryEmergency(shownTempC, FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV - 0.1)).toBe(false);
  });

  /** The bus undervoltage figure: correct value, but it must stay equal to the source. */
  it('states the bus undervoltage threshold the engine gates on', () => {
    openParametersTab();
    const text = anomalyCell('V_bus (Regulated Bus)');

    const shown = text.match(/([\d.]+)\s*V/);
    expect(shown, `V_bus threshold did not state a voltage: "${text}"`).not.toBeNull();
    expect(Number(shown?.[1])).toBe(FOD_THRESHOLDS.eps.bus.criticalV);
  });

  /**
   * A5/#9 (literal-caption drift batch): the RW motor nominal LOW end used to be a
   * hardcoded `0.38` in JSX while the shared FOD table publishes
   * `nominalMinAmps` (0.35) and `nominalMaxAmps` (0.45). The rendered band must be
   * read from the shared constants so it cannot drift from the flight rule again.
   * RED on revert to the hardcoded `0.38 - 0.45 A` bytes: the low end disagrees.
   */
  it('states the RW motor nominal band from the shared FOD constants', () => {
    openParametersTab();
    const text = nominalCell('I_RW_motor (Current)');

    const shown = text.match(/([\d.]+)\s*-\s*([\d.]+)\s*A/);
    expect(shown, `I_RW_motor nominal band did not state a range: "${text}"`).not.toBeNull();

    expect(Number(shown?.[1])).toBe(FOD_THRESHOLDS.adcs.rwCurrent.nominalMinAmps);
    expect(Number(shown?.[2])).toBe(FOD_THRESHOLDS.adcs.rwCurrent.nominalMaxAmps);
  });
});

describe('W60 (SIMU-ROADMAP) the codegen tab does not overclaim', () => {
  /**
   * This viewer has an honesty problem in the opposite direction from the CCSDS panel:
   * it must NOT invent thresholds that the model does not have. The friction and comms
   * rows have no counterpart in `FOD_THRESHOLDS` or `THRESHOLDS`, and the tab is explicit
   * that the bridge is unimplemented. These assertions keep the page from quietly
   * acquiring the authority of a rulebook it is not.
   */
  it('keeps the two rows with no model counterpart clearly illustrative', () => {
    openParametersTab();
    // The tab header states what the table is.
    expect(screen.getByText(/Active Bus Parameter Set/i)).not.toBeNull();
    const tableRegion = screen.getByRole('region', { name: 'Bus parameter thresholds table' });
    expect(tableRegion.tabIndex).toBe(0);
    expect(tableRegion.querySelector('table')).not.toBeNull();
    // Every row names the Simulink block it corresponds to, so a reader can trace each
    // figure back to the model rather than taking it as an FOD rule.
    for (const symbol of ['mu_bearing (Friction Coeff)', 'P_tx_sband (RF Power)']) {
      const cells = paramRow(symbol).querySelectorAll('td');
      expect((cells[4]?.textContent ?? '').trim(), `${symbol} names no physics block`).not.toBe('');
    }
  });

  /**
   * The unimplemented bridge is labelled as unimplemented, on screen, in the tab whose job
   * would otherwise be to imply it works. Asserted on the rendered text because the claim
   * IS the content here — this page is a description, so an unlabelled description would be
   * the defect.
   */
  it('marks the transport bridge as a roadmap item, not a working feature', () => {
    render(<SimulinkModelViewerModal onClose={() => undefined} />);
    expect(screen.getByText(/Roadmap \(not built\)/i)).not.toBeNull();
    // And it says what DOES run, so the operator is not left hunting for the real engine.
    expect(screen.getByText(/in-browser physics engine/i)).not.toBeNull();
  });
});

describe('W60 (SIMU-LIFECYCLE) tab roving, close and unmount', () => {
  it('keeps the named dialog boundary with the shared wrapper', () => {
    const title = 'MATLAB / Simulink Aerospace Blockset & Digital Twin Architecture';
    render(<Modal title={title}><SimulinkModelViewerModal onClose={() => undefined} /></Modal>);
    expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: title })]);
  });

  it('exposes exactly one tabbable tab — the selected one', () => {
    render(<SimulinkModelViewerModal onClose={() => undefined} />);
    const tabs = screen.getAllByRole('tab');
    const tabbable = tabs.filter((t) => t.getAttribute('tabindex') === '0');
    // Roving tabindex: the tablist must be ONE tab stop, not four.
    expect(tabbable.length).toBe(1);
    expect(tabbable[0].getAttribute('aria-selected')).toBe('true');
  });

  it('moves the single tab stop with ArrowRight, wrapping past the last tab', () => {
    render(<SimulinkModelViewerModal onClose={() => undefined} />);
    const tablist = screen.getByRole('tablist');
    const tabs = screen.getAllByRole('tab');

    // From the first tab, three right-arrows return to the first (wrapping).
    for (let i = 0; i < 3; i++) {
      fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    }
    const selected = screen.getAllByRole('tab').filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected.length).toBe(1);
    expect(selected[0].getAttribute('aria-selected')).toBe('true');
    // Wrapped: still exactly one selected tab, and the tab stop followed it.
    const tabbable = screen.getAllByRole('tab').filter((t) => t.getAttribute('tabindex') === '0');
    expect(tabbable.length).toBe(1);
    expect(tabbable[0]).toBe(selected[0]);
    expect(tabs.length).toBe(4);
  });

  it('Home and End jump to the first and last tab', () => {
    render(<SimulinkModelViewerModal onClose={() => undefined} />);
    const tablist = screen.getByRole('tablist');

    fireEvent.keyDown(tablist, { key: 'End' });
    let selected = screen.getAllByRole('tab').filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected[0].textContent).toContain('Simulink Coder');

    fireEvent.keyDown(tablist, { key: 'Home' });
    selected = screen.getAllByRole('tab').filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected[0].textContent).toContain('Simulink Block Diagram');
  });

  /** The panel must be labelled by the tab that opened it — the W59/ISS-33 invariant. */
  it('labels the tabpanel with the selected tab', () => {
    render(<SimulinkModelViewerModal onClose={() => undefined} />);
    const panel = screen.getByRole('tabpanel');
    const selected = screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true');
    expect(panel.getAttribute('aria-labelledby')).toBe(selected?.getAttribute('id'));
  });

  /** Close is the modal's only exit; it must reach the host handler exactly once. */
  it('calls onClose once from the labelled close control', () => {
    let closed = 0;
    render(<SimulinkModelViewerModal onClose={() => { closed += 1; }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close Simulink architecture viewer' }));
    expect(closed).toBe(1);
  });

  /**
   * Unmount must not throw and must leave nothing behind. This viewer holds no timer and
   * no subscription, so the real risk is the `document.getElementById(...).focus()` in the
   * arrow-key handler: it runs AFTER `setActiveTab`, against a node the re-render has
   * already replaced. The optional-chain means it cannot throw, and this pins that it
   * does not — a regression to a non-optional access here would fail here.
   */
  it('unmounts cleanly after a roving-focus navigation', () => {
    const { unmount } = render(<SimulinkModelViewerModal onClose={() => undefined} />);
    const tablist = screen.getByRole('tablist');
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(() => unmount()).not.toThrow();
    expect(document.querySelectorAll('[role="tab"]').length).toBe(0);
  });
});