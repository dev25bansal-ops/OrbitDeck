/**
 * W59 — regression suite for components/ui, the shared design-system
 * primitives every other team builds on.
 *
 * WHY THIS FILE PINS DEFAULTS SPECIFICALLY: a bug in a shared primitive has a
 * blast radius of the whole console, and the failure is silent — the panels
 * that consume it still render. These tests therefore pin the DEFAULTS
 * (which are the part callers forget), not just the happy path.
 *
 * ConsoleButton is a shared primitive with no current consumer
 * (grep: zero call sites), so this is the moment to pin its contract before
 * other teams start using it — including the accessible-name and pressed-state
 * behaviour that is easy to regress once real call sites appear.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { ConsoleButton } from './ConsoleButton';
import { SeverityChip } from './SeverityChip';
import type { AlarmSeverity } from './SeverityChip';

afterEach(cleanup);

describe('ui/ConsoleButton — defaults that every caller inherits', () => {
  it('renders a real <button>, never a div with a click handler', () => {
    render(<ConsoleButton>Go</ConsoleButton>);
    // A non-button would be unreachable by getByRole('button').
    expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy();
  });

  it('defaults type="button" so it cannot submit a surrounding form', () => {
    // THE most important default on a button primitive: the HTML default is
    // type="submit", so a bare <ConsoleButton> inside a <form> would submit
    // the form and reload the console.
    render(<ConsoleButton>Go</ConsoleButton>);
    const btn = screen.getByRole('button', { name: 'Go' }) as HTMLButtonElement;
    expect(btn.getAttribute('type')).toBe('button');
  });

  it('lets a caller override the type for a submit button', () => {
    render(<ConsoleButton type="submit">Send</ConsoleButton>);
    const btn = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(btn.getAttribute('type')).toBe('submit');
  });

  it('mirrors active=true into aria-pressed (W59/ISS-34)', () => {
    render(<ConsoleButton active>Picked</ConsoleButton>);
    const btn = screen.getByRole('button', { name: 'Picked' });
    // The pre-fix contract made the caller set this by hand, so the default
    // was a toggle button that announced as an ordinary button.
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  it('omits aria-pressed entirely when not active', () => {
    render(<ConsoleButton>Idle</ConsoleButton>);
    const btn = screen.getByRole('button', { name: 'Idle' });
    // A plain action button must not claim to be a toggle. `undefined` (not
    // "false") is the correct absent state.
    expect(btn.hasAttribute('aria-pressed')).toBe(false);
  });

  it("never overrides a caller-supplied aria-pressed", () => {
    // A caller may legitimately want active visuals WITHOUT pressed state,
    // or vice versa; their explicit value must win.
    render(<ConsoleButton aria-pressed={false} active>Custom</ConsoleButton>);
    expect(screen.getByRole('button', { name: 'Custom' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('honours an explicit aria-pressed with no active prop', () => {
    render(<ConsoleButton aria-pressed>Forced</ConsoleButton>);
    expect(screen.getByRole('button', { name: 'Forced' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('supports disabled without firing onClick', () => {
    const onClick = vi.fn();
    render(<ConsoleButton disabled onClick={onClick}>Locked</ConsoleButton>);
    const btn = screen.getByRole('button', { name: 'Locked' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('includes disabled styling classes so disabled buttons give visual and pointer feedback', () => {
    const { container } = render(<ConsoleButton disabled>Locked</ConsoleButton>);
    const btn = container.querySelector('button')!;
    expect(btn.className).toContain('disabled:cursor-not-allowed');
    expect(btn.className).toContain('disabled:opacity-50');
  });

  it('forwards arbitrary button props (aria-label, data-testid, id)', () => {
    render(
      <ConsoleButton aria-label="Open panel" data-testid="panel-btn" id="panel-btn" title="tip">
        <span aria-hidden="true">★</span>
      </ConsoleButton>,
    );
    const btn = screen.getByRole('button', { name: 'Open panel' });
    expect(btn.getAttribute('data-testid')).toBe('panel-btn');
    expect(btn.id).toBe('panel-btn');
    expect(btn.getAttribute('title')).toBe('tip');
  });

  it('is operable by keyboard (Enter/Space reach onClick natively)', () => {
    // A <button> gets this for free; the assertion guards against a future
    // refactor swapping the element for a div (the previous agent's failure
    // mode on this repo). fireEvent.click on a button in jsdom does not
    // synthesise key activation, so assert the ELEMENT TYPE contract instead:
    // a native button is keyboard-operable by definition.
    const onClick = vi.fn();
    const { container } = render(<ConsoleButton onClick={onClick}>Go</ConsoleButton>);
    expect(container.querySelector('button')).not.toBeNull();
    expect(container.querySelector('div[onClick], div[role="button"]')).toBeNull();
    fireEvent.click(container.querySelector('button')!);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('merges className last so callers can override the token defaults', () => {
    const { container } = render(<ConsoleButton className="w-full">Wide</ConsoleButton>);
    const btn = container.querySelector('button')!;
    expect(btn.className).toContain('w-full');
    // The base tokens survive alongside the override.
    expect(btn.className).toContain('font-mono');
  });

  it('applies the sm and md size variants', () => {
    const { container: a } = render(<ConsoleButton size="sm">A</ConsoleButton>);
    const { container: b } = render(<ConsoleButton>B</ConsoleButton>);
    expect(a.querySelector('button')!.className).toContain('text-[9px]');
    expect(b.querySelector('button')!.className).toContain('text-[10px]');
  });

  it('does not pass the active prop through to the DOM', () => {
    const { container } = render(<ConsoleButton active>Go</ConsoleButton>);
    expect(container.querySelector('button')!.hasAttribute('active')).toBe(false);
  });
});

describe('ui/SeverityChip — accessible by default', () => {
  it('renders the flight-rule annunciator label for each severity', () => {
    const cases: Array<[AlarmSeverity, string]> = [
      ['emergency', 'EMRG'],
      ['critical', 'CRIT'],
      ['warning', 'CAUT'],
    ];
    for (const [severity, label] of cases) {
      const { unmount } = render(<SeverityChip severity={severity} />);
      expect(screen.getByText(label)).toBeTruthy();
      unmount();
    }
  });

  it('is a non-interactive span, not a button', () => {
    const { container } = render(<SeverityChip severity="critical" />);
    const chip = container.firstElementChild!;
    expect(chip.tagName).toBe('SPAN');
    expect(chip.getAttribute('role')).toBeNull();
    expect(chip.hasAttribute('tabindex')).toBe(false);
  });

  it('merges caller classes without dropping the severity band', () => {
    const { container } = render(<SeverityChip severity="emergency" className="text-xs" />);
    const chip = container.firstElementChild as HTMLElement;
    expect(chip.className).toContain('text-xs');
    expect(chip.className).toContain('border-mcc-critical');
  });

  it('gives every severity a distinct band class', () => {
    const bandOf = (severity: AlarmSeverity) => {
      const { container, unmount } = render(<SeverityChip severity={severity} />);
      const cls = (container.firstElementChild as HTMLElement).className;
      unmount();
      return cls;
    };
    expect(bandOf('emergency')).not.toBe(bandOf('critical'));
    expect(bandOf('critical')).not.toBe(bandOf('warning'));
  });
});