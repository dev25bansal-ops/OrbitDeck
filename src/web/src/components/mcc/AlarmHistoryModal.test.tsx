/**
 * K3R-51: AlarmHistoryModal COMPONENT suite — the keyboard-reachable history
 * scroll region.
 *
 * The modal's timeline lives in an `overflow-y-auto` container. Pre-fix that
 * container carried no `tabIndex`, so it was mouse-wheel scroller only: a
 * keyboard-only operator who tabbed into the dialog had no way to reach rows
 * below the fold, and a long mission's history was unreachable without a
 * mouse. Unlike its sibling panel, which is focusable, this region was not.
 *
 * The pure suites cannot see this: alarmHistory.test.ts covers the merge, not
 * the markup, and no other component suite renders this modal.
 *
 * Gate policy (house rule, see MasterAlarmPanel.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only (tabIndex / getAttribute / classList /
 * document.activeElement), so the file type-checks without matcher
 * augmentations.
 *
 * Store policy: `state/twinStore.ts` is lead-owned and untouched. It is stubbed
 * with the same minimal pub/sub double MasterAlarmPanel.test.tsx uses, so the
 * REAL `useTwinAlarms()` slice hook still runs over it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AlarmItem } from '../../types/satellite';
import { AlarmHistoryModal } from './AlarmHistoryModal';

/** Hoisted twinStore alarm-channel double (vi.hoisted so vi.mock can close over it). */
const H = vi.hoisted(() => {
  const listeners = new Set<(snap: { alarms: AlarmItem[] }) => void>();
  const twinStore = {
    alarms: [] as AlarmItem[],
    getSnapshot: (): { alarms: AlarmItem[] } => ({ alarms: twinStore.alarms }),
    subscribe: (listener: (snap: { alarms: AlarmItem[] }) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Same contract as the real store: commit, then notify every subscriber. */
    setAlarms: (next: AlarmItem[]): void => {
      twinStore.alarms = next;
      const snap = twinStore.getSnapshot();
      for (const listener of [...listeners]) listener(snap);
    },
  };
  const reset = (): void => {
    twinStore.alarms = [];
    listeners.clear();
  };
  return { twinStore, reset };
});

vi.mock('../../state/twinStore', () => ({ twinStore: H.twinStore }));

const BASE = 1_700_000_000_000; // fixed fake epoch — no wall-clock dependence

const alarm = (over: Partial<AlarmItem> = {}): AlarmItem => ({
  id: 'A-1',
  timestamp: BASE,
  subsystem: 'eps',
  component: 'BAT-1',
  severity: 'warning',
  title: 'Test alarm',
  message: 'fixture',
  acknowledged: false,
  cleared: false,
  ...over,
});

/** Seed the board BEFORE mount, so the timeline is populated on first render. */
const seed = (next: AlarmItem[]): void => {
  H.twinStore.setAlarms(next);
};

/**
 * The scroll container, located by its `overflow-y-auto` class rather than by
 * `data-testid` — so the assertion is about the property under test (the
 * scrolling region must be focusable), not about the marker added alongside it.
 */
const scrollRegion = (): HTMLElement => {
  const el = document.querySelector('.overflow-y-auto');
  if (!el) throw new Error('scrollable history region not found');
  return el as HTMLElement;
};

beforeEach(() => {
  H.reset();
});

afterEach(() => {
  cleanup();
});

describe('AlarmHistoryModal — keyboard-reachable history scroll region (K3R-51)', () => {
  it('the scrollable region is in the tab order (tabIndex 0, not -1)', () => {
    seed([alarm({ id: 'A-1' }), alarm({ id: 'A-2', severity: 'critical' })]);
    render(<AlarmHistoryModal onClose={() => {}} />);
    expect(scrollRegion().tabIndex).toBe(0);
  });

  it('the scrollable region actually takes keyboard focus', () => {
    seed([alarm({ id: 'A-1' })]);
    render(<AlarmHistoryModal onClose={() => {}} />);
    const region = scrollRegion();
    region.focus();
    // Pre-fix the region was not focusable, so activeElement stayed on <body>
    // and the operator could not arrow/Page-key their way through history.
    expect(document.activeElement).toBe(region);
  });

  it('the focusable region is exposed as a named landmark', () => {
    seed([alarm({ id: 'A-1' })]);
    render(<AlarmHistoryModal onClose={() => {}} />);
    const region = scrollRegion();
    expect(region.getAttribute('role')).toBe('region');
    expect((region.getAttribute('aria-label') ?? '').length).toBeGreaterThan(0);
  });

  it('the element made focusable is the one that scrolls the timeline', () => {
    seed([alarm({ id: 'A-1', title: 'Bus undervoltage' })]);
    render(<AlarmHistoryModal onClose={() => {}} />);
    const region = scrollRegion();
    expect(region.classList.contains('overflow-y-auto')).toBe(true);
    expect(region.tabIndex).toBe(0);
    expect(region.querySelector('table')).not.toBeNull();
    expect(screen.getAllByTestId('alarm-history-row').length).toBe(1);
  });
});
