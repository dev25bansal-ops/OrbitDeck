/**
 * FaultRehearsalPreview — tests the interactive drill preview on the landing page.
 *
 * House rules: NO jest-dom matchers, real user interactions via fireEvent, and
 * explicit verification that NO '$' or '%' marketing glyphs leak into copy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { FaultRehearsalPreview } from './FaultRehearsalPreview';
import type { AARRecord } from '../../types/satellite';

afterEach(cleanup);

describe('FaultRehearsalPreview', () => {
  it('starts nominal and preserves keyboard focus through Inject → Recover → Reset', () => {
    const onOpenConsole = vi.fn();
    render(<FaultRehearsalPreview onOpenConsole={onOpenConsole} />);

    const panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByText('0.19 A')).toBeTruthy();
    expect(panel.getByRole('status').textContent).toContain('NOMINAL');
    const inject = panel.getByRole('button', { name: 'Inject fault' });
    expect(panel.queryByRole('button', { name: 'Recover' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Reset' })).toBeNull();

    inject.focus();
    fireEvent.click(inject);
    expect(panel.getByText('0.84 A')).toBeTruthy();
    expect(panel.getByRole('status').textContent).toContain('CRITICAL');
    const recover = panel.getByRole('button', { name: 'Recover' });
    expect(document.activeElement).toBe(recover);
    fireEvent.click(screen.getByRole('tab', { name: 'ADCS-RW-001' }));
    expect(panel.getByText('0.84 A')).toBeTruthy();

    fireEvent.click(recover);
    expect(panel.getByText('0.18 A')).toBeTruthy();
    expect(panel.getByRole('status').textContent).toContain('RECOVERED');
    const reset = panel.getByRole('button', { name: 'Reset' });
    expect(document.activeElement).toBe(reset);
    expect(panel.queryByRole('button', { name: 'Inject fault' })).toBeNull();

    fireEvent.click(reset);
    expect(panel.getByText('0.19 A')).toBeTruthy();
    expect(document.activeElement).toBe(panel.getByRole('button', { name: 'Inject fault' }));

    fireEvent.click(screen.getByRole('button', { name: 'Launch full console' }));
    expect(onOpenConsole).toHaveBeenCalledTimes(1);
    const text = screen.getByTestId('landing-interactive-preview').textContent ?? '';
    expect(text).not.toMatch(/[$%]|run live|uplink recovery/i);
  });

  it('starts each selected preset nominal, with the fixed worked example outside the walkthrough', () => {
    render(<FaultRehearsalPreview onOpenConsole={vi.fn()} />);
    const panel = within(screen.getByRole('tabpanel'));
    const example = screen.getByRole('region', { name: /worked example: reaction-wheel after-action report/i });
    expect(example.textContent).toContain('Not a result of this walkthrough');
    expect(example.textContent).toContain('71 / 100');
    expect(panel.queryByText(/71 \/ 100/)).toBeNull();

    fireEvent.click(panel.getByRole('button', { name: 'Inject fault' }));
    fireEvent.click(screen.getByRole('tab', { name: 'EPS-BUS-002' }));
    expect(panel.getByText('28.1 V')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Inject fault' }));
    expect(panel.getByText('22.9 V')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Recover' }));
    expect(panel.getByText('27.8 V')).toBeTruthy();
    expect(panel.queryByText(/71 \/ 100/)).toBeNull();
    expect(example.textContent).toContain('71 / 100');

    fireEvent.click(screen.getByRole('tab', { name: 'ADCS-RW-001' }));
    expect(panel.getByText('0.19 A')).toBeTruthy();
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
    expect(panel.textContent).toContain('28.1 V');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(eps.id);

    // ArrowLeft wraps backwards: EPS -> RW2, then past the first tab to the last.
    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'ADCS-RW-001' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'GNC-ST-003' }).getAttribute('aria-selected')).toBe('true');
    expect(panel.textContent).toContain('7 stars');
  });

  it('N5: renders the worked report’s score and duration from the sample record', async () => {
    vi.resetModules();
    vi.doMock('../../data/sampleAarRecord', () => ({
      SAMPLE_AAR_RECORD: {
        scenarioId: 'DEMO-ADCS-RW2',
        scenarioTitle: 'Reaction Wheel Bearing Degradation (worked example)',
        startTime: 0,
        endTime: 512_000,
        durationSeconds: 512,
        status: 'Mission Impaired',
        score: 64,
        reactionTimeSeconds: 46,
        stepsCompleted: 4,
        totalSteps: 5,
        hesitationCount: 2,
        mistakes: ['mistake one', 'mistake two'],
        seniorBaselineComparison: {
          averageOperatorTimeSeconds: 165,
          expertTimeSeconds: 95,
          userTimeSeconds: 512,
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
      const text = screen.getByRole('region', { name: /worked example: reaction-wheel after-action report/i }).textContent ?? '';
      // Deliberately differs from the real fixture, so hardcoded figures fail.
      expect(text).toContain('64 / 100');
      expect(text).toContain('in 512 s');
      expect(text).not.toContain('71 / 100');
      // And it names the record as the worked example it is, not a live run.
      expect(text).toMatch(/worked example/i);
    } finally {
      vi.doUnmock('../../data/sampleAarRecord');
    }
  });

  it('N5: the worked example shows step counts and qualifies the expert baseline as a planning estimate', () => {
    render(<FaultRehearsalPreview onOpenConsole={vi.fn()} />);
    const text = screen.getByRole('region', { name: /worked example: reaction-wheel after-action report/i }).textContent ?? '';

    // Step counts, from the record the component now imports.
    expect(text).toMatch(/steps/i);
    // Baseline against the expert figure, with its basis qualifier — never a
    // bare number that reads as a measurement.
    expect(text).toMatch(/vs expert 95 s/i);
    expect(text).toMatch(/planning estimate/i);
  });
});
