/**
 * FaultRehearsalPreview — tests the interactive drill preview on the landing page.
 *
 * House rules: NO jest-dom matchers, real user interactions via fireEvent, and
 * explicit verification that NO '$' or '%' marketing glyphs leak into copy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { FaultRehearsalPreview } from './FaultRehearsalPreview';
import type { AARRecord } from '../../types/satellite';

afterEach(cleanup);

describe('FaultRehearsalPreview', () => {
  it('switches fault presets and drives fault -> recovery -> reset transitions', () => {
    const onOpenConsole = vi.fn();
    render(<FaultRehearsalPreview onOpenConsole={onOpenConsole} />);

    const root = screen.getByTestId('landing-interactive-preview');
    expect(root.textContent).toContain('0.84 A');
    expect(root.textContent).toContain('CRITICAL');

    // Recover the fault via the uplink control.
    fireEvent.click(screen.getByRole('button', { name: /Uplink recovery command/i }));
    expect(root.textContent).toContain('0.18 A');
    expect(root.textContent).toContain('PASS');
    // N5 pin change: this assertion used to read '94 / 100' — the fixed literal
    // the preview shipped, which matched no artifact. It now pins the score of
    // the REAL SAMPLE_AAR_RECORD (score: 71) the recovered phase quotes.
    expect(root.textContent).toContain('71 / 100');

    // Switch to EPS brownout preset -> resets cleanly to that preset's faulted state.
    fireEvent.click(screen.getByRole('tab', { name: 'EPS-BUS-002' }));
    expect(root.textContent).toContain('22.9 V');
    expect(root.textContent).toContain('CRITICAL');

    // Reset returns to nominal idle state, and Inject re-triggers the fault.
    fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
    expect(root.textContent).toContain('28.1 V');
    expect(root.textContent).toContain('IDLE');

    fireEvent.click(screen.getByRole('button', { name: /Inject fault/i }));
    expect(root.textContent).toContain('22.9 V');

    // Full console door fires once.
    fireEvent.click(screen.getByRole('button', { name: /Launch full console/i }));
    expect(onOpenConsole).toHaveBeenCalledTimes(1);

    // Zero dollar/percent marketing claims.
    expect(root.textContent).not.toContain('$');
    expect(root.textContent).not.toContain('%');
  });

  it('implements the WAI-ARIA tabs pattern: arrow-key selection, roving tabindex, aria wiring', () => {
    // I9: role="tablist"/role="tab" alone is a PARTIAL tabs pattern. Without
    // arrow-key selection, roving tabindex and an aria-controls→tabpanel wiring,
    // a keyboard user tabs THROUGH all three presets and screen readers get no
    // panel association. This pins the full pattern.
    render(<FaultRehearsalPreview onOpenConsole={vi.fn()} />);

    const tablist = screen.getByRole('tablist');
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);

    // Roving tabindex: only the ACTIVE tab is in the tab order.
    expect(tabs[0].tabIndex).toBe(0);
    expect(tabs[1].tabIndex).toBe(-1);
    expect(tabs[2].tabIndex).toBe(-1);

    // Every tab points at the panel it controls; the panel exists and is a tabpanel.
    const panel = screen.getByRole('tabpanel');
    for (const tab of tabs) {
      const controls = tab.getAttribute('aria-controls');
      expect(controls, 'tab has no aria-controls').toBeTruthy();
      expect(document.getElementById(controls!), 'aria-controls points at no element').toBe(panel);
    }
    // The panel is labelled by the ACTIVE tab.
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id);

    // ArrowRight: selection moves to the next preset, and focus follows it.
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    const eps = screen.getByRole('tab', { name: 'EPS-BUS-002' });
    expect(eps.getAttribute('aria-selected')).toBe('true');
    expect(tabs[0].getAttribute('aria-selected')).toBe('false');
    expect(document.activeElement, 'arrow-key selection did not move focus').toBe(eps);
    expect(screen.getByTestId('landing-interactive-preview').textContent).toContain('22.9 V');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(eps.id);

    // ArrowLeft wraps backwards: EPS -> RW2, then past the first tab to the last.
    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'ADCS-RW-001' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'GNC-ST-003' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('landing-interactive-preview').textContent).toContain('0 stars');
  });

  // N5 (RED FIRST — this block was written before the component imported the
  // record and fails on the shipped hardcoded "94 / 100": the mock answers 71 /
  // 408 s, the rendered panel must quote THOSE numbers, not the literal).
  it('N5: quotes the REAL sample AAR record — score and duration come from the artifact, not a literal', async () => {
    vi.resetModules();
    vi.doMock('../../data/sampleAarRecord', () => ({
      SAMPLE_AAR_RECORD: {
        scenarioId: 'DEMO-ADCS-RW2',
        scenarioTitle: 'Reaction Wheel Bearing Degradation (worked example)',
        startTime: 0,
        endTime: 408_000,
        durationSeconds: 408,
        status: 'Mission Impaired',
        score: 71,
        reactionTimeSeconds: 46,
        stepsCompleted: 4,
        totalSteps: 5,
        hesitationCount: 2,
        mistakes: ['mistake one', 'mistake two'],
        seniorBaselineComparison: {
          averageOperatorTimeSeconds: 165,
          expertTimeSeconds: 95,
          userTimeSeconds: 408,
          basis: 'planning_estimate',
        },
        telemetryLogCount: 5112,
        subsystemIntegrityPcts: { adcs: 78, eps: 94, thermal: 96, comms: 100 },
        isSynthetic: true,
      } satisfies AARRecord,
    }));
    try {
      const mod = await import('./FaultRehearsalPreview');
      render(<mod.FaultRehearsalPreview onOpenConsole={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Uplink recovery command/i }));
      const text = screen.getByTestId('landing-interactive-preview').textContent ?? '';
      // The rendered verdict quotes the record's OWN score and duration.
      expect(text).toContain('71 / 100');
      expect(text).toContain('in 408 s');
      // The old hardcoded figures are gone — they belonged to no artifact.
      expect(text).not.toContain('94 / 100');
      // And it names the record as the worked example it is, not a live run.
      expect(text).toMatch(/worked example/i);
    } finally {
      vi.doUnmock('../../data/sampleAarRecord');
    }
  });

  it('N5: the recovered verdict shows the record\'s baseline comparison and step counts, qualified as a planning estimate', () => {
    // The shipped preview listed "Score, timeline, mistakes, baseline" as the
    // artifact's contents but demonstrated only the score. The recovered phase
    // now renders the baseline (with the W59 qualifier) and the step counts the
    // record actually carries.
    render(<FaultRehearsalPreview onOpenConsole={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Uplink recovery command/i }));
    const text = screen.getByTestId('landing-interactive-preview').textContent ?? '';

    // Step counts, from the record the component now imports.
    expect(text).toMatch(/steps/i);
    // Baseline against the expert figure, with its basis qualifier — never a
    // bare number that reads as a measurement.
    expect(text).toMatch(/vs expert 95 s/i);
    expect(text).toMatch(/planning estimate/i);
  });
});
