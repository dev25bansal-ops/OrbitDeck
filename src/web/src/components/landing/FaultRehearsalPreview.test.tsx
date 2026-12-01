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
    expect(root.textContent).toContain('94 / 100');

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
});
