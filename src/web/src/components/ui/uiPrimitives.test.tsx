/**
 * W59 — regression suite for components/ui, the shared design-system
 * primitives every other team builds on.
 *
 * WHY THIS FILE PINS DEFAULTS SPECIFICALLY: a bug in a shared primitive has a
 * blast radius of the whole console, and the failure is silent — the panels
 * that consume it still render. These tests therefore pin the DEFAULTS
 * (which are the part callers forget), not just the happy path.
 *
 * Q10: ConsoleButton was removed as a zero-consumer primitive (grep-proven:
 * no non-test importer in src/web/src, no repo-wide consumer outside docs
 * and this suite). The same class of dead surface this queue removes — a
 * control that looks functional but nothing uses — so the primitive and its
 * pinning tests are deleted together; see HARDENING-LOOP-LOG.md Q10 entry.
 * SeverityChip remains the sole ui/ primitive and its suite below is kept
 * at full strength.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SeverityChip } from './SeverityChip';
import type { AlarmSeverity } from './SeverityChip';

afterEach(cleanup);

describe('ui/SeverityChip — accessible by default', () => {
  it('renders the flight-rule annunciator label for each severity', () => {
    const cases: Array<[AlarmSeverity, string]> = [
      ['emergency', 'EMRG'],
      ['critical', 'CRIT'],
      ['warning', 'CAUT'],
    ];
    for (const [severity, label] of cases) {
      const { container, unmount } = render(<SeverityChip severity={severity} />);
      expect(screen.getByText(label).getAttribute('aria-hidden')).toBe('true');
      expect(container.querySelector('.sr-only')?.textContent).toBe({ emergency: 'Emergency', critical: 'Critical', warning: 'Caution' }[severity]);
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