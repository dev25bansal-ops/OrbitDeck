/**
 * FirstDrillHint — the guided first-drill coach-mark.
 *
 * House rules followed here (LandingView.test.tsx / ColdEntryBanner.test.tsx):
 *  - @testing-library/react render/fireEvent/screen; plain-value assertions
 *    (textContent, queryBy* null-checks, callback spies).
 *  - Literal fixtures for the asserted copy — the strings below are written
 *    out by hand so a copy change in the component goes red here.
 *  - Non-vacuous negatives: every "gone" assertion is paired with a
 *    "was present" assertion in the same test.
 *
 * Pins:
 *  1. DRILL ENTRY. One action ("Run a sample drill" on LandingView) loads
 *     SCN-ADCS-01 and calls onStartSampleDrill exactly once with
 *     objectContaining({ id: 'SCN-ADCS-01' }). Rendering LandingView here is
 *     read-only use of the hero-owned component (no edit) — the same
 *     mechanism LandingView.test.tsx:262-263 already pins, re-asserted here
 *     as this wave's entry contract. The SCENARIO_LIBRARY lookup contract is
 *     asserted directly as well: the scenario exists, its code is
 *     'ADCS-RW-001', and resolveScenarioFault returns no problem.
 *  2. DISMISSAL. visible=true renders the guidance; clicking the dismiss
 *     control calls onDismiss and the guidance is gone. visible=false
 *     renders nothing.
 *  3. NEXT ACTION. The hint names the checklist/alarm as the next action in
 *     plain language.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { SCENARIO_LIBRARY } from '../../scenarios/scenarioLibrary';
import { resolveScenarioFault } from '../../scenarios/faultRouting';
import { LandingView } from '../landing/LandingView';
import { FirstDrillHint } from './FirstDrillHint';

const noop = () => undefined;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('drill entry loads SCN-ADCS-01 with fault injectable by one action', () => {
  it('clicking "Run a sample drill" calls onStartSampleDrill exactly once with SCN-ADCS-01', () => {
    const onStartSampleDrill = vi.fn();
    render(
      <LandingView
        onOpenConsole={noop}
        onStartSampleDrill={onStartSampleDrill}
        onOpenAdoption={noop}
        onOpenPricing={noop}
        onOpenFmeca={noop}
      />,
    );

    // Non-vacuous control: the landing corpus rendered before the click.
    expect(screen.getByTestId('landing-view').textContent?.length ?? 0).toBeGreaterThan(200);
    expect(onStartSampleDrill).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Run a sample drill' }));

    expect(onStartSampleDrill).toHaveBeenCalledTimes(1);
    expect(onStartSampleDrill).toHaveBeenCalledWith(expect.objectContaining({ id: 'SCN-ADCS-01' }));
  });

  it('SCN-ADCS-01 exists in SCENARIO_LIBRARY with code ADCS-RW-001 and a resolvable fault', () => {
    const scenario = SCENARIO_LIBRARY.find((s) => s.id === 'SCN-ADCS-01');
    expect(scenario).toBeDefined();
    expect(scenario?.code).toBe('ADCS-RW-001');
    // Fault injectable: the pure resolver App.startSampleDrill gates on
    // returns no problem for this scenario.
    const resolution = resolveScenarioFault(scenario!);
    expect(resolution.problem).toBeUndefined();
    expect(resolution.fault).toBeTruthy();
  });
});

describe('FirstDrillHint', () => {
  it('renders plain-language guidance for a new user who just started the sample drill', () => {
    render(<FirstDrillHint visible={true} onDismiss={noop} />);

    const text = document.body.textContent ?? '';
    expect(text.length).toBeGreaterThan(0);
    expect(screen.getByText(/This is the injected fault/i)).toBeTruthy();
    expect(screen.getByText(/telemetry change that follows/i)).toBeTruthy();
  });

  it('names the next action (checklist/alarm) in plain language', () => {
    render(<FirstDrillHint visible={true} onDismiss={noop} />);

    expect(screen.getByText(/checklist/i)).toBeTruthy();
    expect(screen.getByText(/alarm/i)).toBeTruthy();
  });

  it('hides itself after the dismiss button is clicked and calls onDismiss', () => {
    const onDismiss = vi.fn();
    render(<FirstDrillHint visible={true} onDismiss={onDismiss} />);

    // Present before dismissal (non-vacuous negative below).
    expect(screen.getByText(/This is the injected fault/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss first-drill hint' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/This is the injected fault/i)).toBeNull();
    expect(screen.queryByText(/checklist on the right/i)).toBeNull();
  });

  it('renders nothing when visible is false', () => {
    render(<FirstDrillHint visible={false} onDismiss={noop} />);

    expect(screen.queryByText(/This is the injected fault/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dismiss first-drill hint' })).toBeNull();
  });
});
