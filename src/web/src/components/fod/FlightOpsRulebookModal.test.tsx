/**
 * K4-21 / K4-14: FlightOpsRulebookModal component suite (first spec for this modal).
 *
 * K4-21 — FOD-EPS-01 restated the battery-cell runaway threshold as prose. The
 *         threshold is owned by `@shared/fodThresholds`
 *         (`FOD_THRESHOLDS.eps.batteryCell.emergencyTempC`), which is what
 *         `sim/physicsEngine.ts` hands to `isFodBatteryEmergency()` when it
 *         classifies cell #2. The suite reads the number OUT OF THE RENDERED
 *         PROSE and feeds it back through the engine's own gate, so the
 *         expected value does not come from a stub: if the prose and the fault
 *         model ever disagree again, these tests fail.
 *
 * K4-14 — the header/footer asserted "NASA / ISRO Standard" and "Compliant with
 *         … ECSS-E-ST-70C" over content this repo only ever credits to its own
 *         vault note. The suite asserts the copy states its actual origin
 *         (a training scenario pack authored for this console) and enforces the
 *         invariant that an external standard may be named ONLY inside an
 *         explicit non-certification clause.
 *
 * The last group pins ordinary behaviour of a previously untested component:
 * subsystem filter, free-text search, and the FEAT-11 honest empty state.
 *
 * Gate policy (house rule, see MissionDebriefModal.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FOD_THRESHOLDS, isFodBatteryEmergency } from '@shared/fodThresholds';
import { FlightOpsRulebookModal } from './FlightOpsRulebookModal';

/** Closest card wrapper of a rule id chip. */
function cardOf(ruleId: string): HTMLElement {
  const card = screen.getByText(ruleId).closest('div[data-testid="rulebook-card"]');
  if (!(card instanceof HTMLElement)) {
    throw new Error(`no rulebook card rendered for ${ruleId}`);
  }
  return card;
}

/** The rendered ANOMALY TRIGGER CONDITION text of one rule. */
function triggerOf(ruleId: string): string {
  const code = cardOf(ruleId).querySelector('code');
  if (!(code instanceof HTMLElement)) {
    throw new Error(`no trigger condition rendered for ${ruleId}`);
  }
  return code.textContent ?? '';
}

function renderedCardCount(): number {
  return document.querySelectorAll('div[data-testid="rulebook-card"]').length;
}

afterEach(cleanup);

describe('K4-21 · FOD-EPS-01 battery-cell runaway threshold', () => {
  it('shows the runaway gate the twin actually classifies with, not a restated number', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const shown = triggerOf('FOD-EPS-01').match(
      /T_cell\s*>\s*([\d.]+)\s*°C\s*AND\s*V_cell\s*<\s*([\d.]+)\s*V/,
    );
    expect(shown, `EPS-01 trigger prose did not state a temp+voltage gate: "${triggerOf('FOD-EPS-01')}"`)
      .not.toBeNull();
    const shownTempC = Number(shown?.[1]);
    const shownVoltageV = Number(shown?.[2]);

    // (1) the prose is sourced from the shared constant, so it cannot drift again;
    expect(shownTempC).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
    expect(shownVoltageV).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV);

    // (2) non-tautological cross-check: the numbers printed for the operator are the
    // numbers the fault model gates on — feed them to the engine's own predicate.
    expect(isFodBatteryEmergency(shownTempC + 0.1, shownVoltageV - 0.1)).toBe(true);
    expect(isFodBatteryEmergency(shownTempC, shownVoltageV - 0.1)).toBe(false);
  });

  it('documents the emergency as a conjunction, so a hot-but-healthy cell is not runaway', () => {
    // The retired instructor-control label ("Triggers battery short >55°C",
    // InstructorControlPanel.tsx:145) and the SARASWATI cache string
    // ('T>45C or V<3.2V', saraswatiToolUseService.ts:270) both describe this gate
    // wrongly — the `or` form would call a 60 °C cell at 4.0 V an emergency, which
    // isFodBatteryEmergency refuses. That wording lives outside this file; this test
    // proves the rulebook itself is on the conjunction side.
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const shown = triggerOf('FOD-EPS-01').match(
      /T_cell\s*>\s*([\d.]+)\s*°C\s*AND\s*V_cell\s*<\s*([\d.]+)\s*V/,
    );
    // NOT `.toMatch(/\bAND\b/)` on that captured string. The regex above already
    // required the literal token `AND` between two numbers with `\s*` around it, so
    // asserting `/\bAND\b/` against its own match re-tested the pattern against
    // itself: it cannot fail while the extraction succeeds, and `shown?.[0]` is
    // `undefined` (not a string) the moment extraction breaks — which `toMatch`
    // coerces, so the assertion could not report the real failure either.
    // What is actually wanted is that the conjunction is SPELLED as a conjunction
    // rather than an `or`/`either` disjunction, so assert on the whole rendered
    // trigger string: it contains `AND`, and contains none of the words that would
    // describe the looser, wrong gate.
    const triggerText = triggerOf('FOD-EPS-01');
    expect(triggerText).toContain(' AND ');
    expect(triggerText.toLowerCase()).not.toMatch(/\bor\b|\beither\b|\bany of\b/);
    expect(shown, 'EPS-01 must state temperature AND voltage, not either alone').not.toBeNull();
    const shownTempC = Number(shown?.[1]);
    const shownVoltageV = Number(shown?.[2]);

    // hot cell, healthy voltage → NOT an emergency
    expect(isFodBatteryEmergency(88, shownVoltageV + 0.6)).toBe(false);
    // cold cell, sagging voltage → NOT an emergency
    expect(isFodBatteryEmergency(FOD_THRESHOLDS.eps.batteryCell.nominalMaxC, shownVoltageV - 0.6)).toBe(false);
    // both → emergency
    expect(isFodBatteryEmergency(shownTempC + 0.1, shownVoltageV - 0.1)).toBe(true);
  });
});

describe('K4-14 · rulebook provenance copy', () => {
  it('states what the content is: a training scenario pack authored for this console', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const badge = screen.getByTestId('rulebook-provenance').textContent ?? '';
    expect(badge.toLowerCase()).toContain('training scenario pack');
    expect(screen.getByTestId('rulebook-subtitle').textContent).toMatch(/authored for this console/);
    // Origin, not authority: the header must not grade itself "Official".
    expect(badge).not.toMatch(/official|standard|certified/i);
  });

  it('names an external standard only inside an explicit non-certification clause', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const offenders = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.children.length === 0)
      .map((el) => (el.textContent ?? '').trim())
      .filter((text) => /NASA|ISRO|ECSS/i.test(text))
      .filter((text) => !/\bnot\b/i.test(text));

    expect(offenders, `authority claims without a negation: ${JSON.stringify(offenders)}`).toEqual([]);
    expect(screen.getByTestId('rulebook-disclaimer').textContent).toMatch(/not a certified/);
  });

  it('keeps only the provenance claim this repo can substantiate', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);
    // Checkable claim: thresholds/commands are linted against the twin
    // (tests/unit/rulebookCommands.test.ts, scenarioThresholdConsistency.test.ts).
    expect(screen.getByTestId('rulebook-validation').textContent)
      .toMatch(/machine-checked against the digital twin/);
    // And it is not phrased as compliance with an outside body.
    expect(screen.getByTestId('rulebook-validation').textContent)
      .not.toMatch(/compliant|compliance/i);
  });
});

describe('Rulebook behaviour (first coverage for an untested modal)', () => {
  it('filters the list by subsystem, leaving only EPS rules', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /Filter by EPS subsystem/i }));

    expect(screen.queryByText('FOD-EPS-01')).not.toBeNull();
    expect(screen.queryByText('FOD-ADCS-01')).toBeNull();
    expect(screen.queryByText('FOD-COMMS-02')).toBeNull();
  });

  it('searches trigger conditions, not just titles', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);
    const input = screen.getByPlaceholderText('Search malfunction rules...');
    fireEvent.change(input, { target: { value: 'P_tank' } });

    expect(screen.queryByText('FOD-PROP-01')).not.toBeNull();
    expect(screen.queryByText('FOD-EPS-02')).toBeNull();
  });

  it('shows the FEAT-11 honest empty state, and no cards, when nothing matches', () => {
    render(<FlightOpsRulebookModal onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText('Search malfunction rules...'), {
      target: { value: 'zzz-no-such-rule' },
    });

    expect(screen.getByText('No rules match the selected subsystem')).not.toBeNull();
    expect(screen.queryByText('FOD-EPS-01')).toBeNull();
    expect(renderedCardCount()).toBe(0);
  });

  it('closes through the provided handler', () => {
    let closed = 0;
    const { container } = render(<FlightOpsRulebookModal onClose={() => { closed += 1; }} />);
    // The header close button is the only button before the filter toolbar, and it
    // carries no accessible name (icon-only) — located structurally, NOT by label.
    const closeButton = container.querySelector('header button, div button');
    if (!(closeButton instanceof HTMLButtonElement)) {
      throw new Error('no close button rendered');
    }
    fireEvent.click(closeButton);
    expect(closed).toBe(1);
  });

  it('uses the dark MCC palette, responsive card grid, and focus-visible rings with no light-mode classes', () => {
    const { container } = render(<FlightOpsRulebookModal onClose={() => undefined} />);

    const html = container.innerHTML;
    for (const forbidden of ['bg-white', 'bg-slate-50', 'bg-slate-100', 'text-slate-900', 'bg-sky-600', 'rounded-2xl']) {
      expect(html).not.toContain(forbidden);
    }

    const activeFilter = screen.getByRole('button', { name: /Filter by ALL subsystem/i });
    expect(activeFilter.getAttribute('aria-pressed')).toBe('true');
    expect(activeFilter.classList.contains('od-control-primary')).toBe(true);
    expect(activeFilter.className).toContain('focus-visible:ring-mcc-accent');

    const search = screen.getByPlaceholderText('Search malfunction rules...');
    expect(search.className).toContain('focus-visible:ring-mcc-accent');

    expect(container.querySelector('.grid-cols-1.md\\:grid-cols-2')).not.toBeNull();
  });
});
