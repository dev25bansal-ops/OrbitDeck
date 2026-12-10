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
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AlarmItem } from '../../types/satellite';
import { AlarmHistoryModal } from './AlarmHistoryModal';
import { ModalLayer } from '../layout/ModalLayer';
import { useModalStore } from '../../state/modalStore';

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
// Hermetic ModalLayer (modalLayerRegistry.test.tsx precedent): stub the lazy
// slots the AAR stack renders so the layer mounts without pulling the whole
// modal graph. The history slot renders the REAL component under test.
vi.mock('../instructor/InstructorControlPanel', () => ({ InstructorControlPanel: () => null }));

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

/** Dispatch a real Escape the way a keypress travels: on the focused node,
 *  bubbling through document (capture then bubble) to window. */
const pressEscapeOn = (target: HTMLElement | Document | Window): KeyboardEvent => {
  const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  fireEvent(target, ev);
  return ev;
};

beforeEach(() => {
  H.reset();
});

afterEach(() => {
  cleanup();
});

describe('AlarmHistoryModal — keyboard-reachable history scroll region (K3R-51)', () => {
  it('distinguishes no matches from a mission with no recorded alarms', () => {
    seed([alarm({ id: 'A-1', title: 'Bus undervoltage' })]);
    render(<AlarmHistoryModal onClose={() => {}} />);
    const cleared = screen.getByRole('button', { name: 'CLEARED' });
    fireEvent.click(cleared);
    expect(cleared.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('No alarms match this filter')).toBeTruthy();
    expect(screen.queryByText('No alarms recorded this mission')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ACTIVE' }));
    expect(screen.getByText('Bus undervoltage')).toBeTruthy();
  });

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


// ─── Escape ownership: a BURIED alarm-history instance must not eat the key ──
//
// THE DEFECT THIS PINS (I12 half-application). AlarmHistoryModal is an MCC
// modal in the registry ('alarmHistory', escapeOrder 17) whose own header
// comment says Esc-to-close "stays with the host window manager" — but its
// mount-once listener is a document-CAPTURE handler that unconditionally
// preventDefault()s and closes on Escape, whether or not it is the topmost
// overlay. With the AAR auto-opened above it (data-driven, escapeOrder 1) the
// visible dialog is the AAR. One Escape: the buried alarm panel's capture
// listener fires FIRST, closes itself and preventDefaults — ModalLayer honours
// defaultPrevented and skips — so the visible AAR never closes and Escape on
// the visible dialog reads as dead.
//
// The topmost test below mounts the REAL ModalLayer over the REAL modal
// registry (whose visible-set, ordered by escapeOrder, is the app's actual
// notion of "topmost"), with only the heavy lazy chunks stubbed — the
// modalLayerRegistry.test.tsx precedent, factories inlined so vi.mock
// hoisting is self-contained.
describe('AlarmHistoryModal — Escape belongs to the TOPMOST overlay, not a buried instance', () => {
  beforeEach(() => {
    useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
  });

  afterEach(() => {
    useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
  });

  it('with the AAR open above it, one Escape closes the AAR — the buried history neither closes nor claims the key', () => {
    seed([alarm({ id: 'A-1' })]);
    const historyClosed = vi.fn();
    const clearAarRecord = vi.fn();
    const ctx = { aarRecord: { id: 1 }, clearAarRecord } as never;

    render(<ModalLayer ctx={ctx} />);
    // The alarm-history def needs its own store flag: it is a registry modal.
    useModalStore.setState({ open: { alarmHistory: true } });
    // The history's instance renders inside the registry's own <Modal> — the
    // same component under test, now the BURIED one. Its onClose is the
    // registry's closeModalDef, but the red assertion is behavioural: the
    // AAR must close instead.
    const target = document.body;

    const first = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    fireEvent(target, first);

    expect(clearAarRecord, 'the VISIBLE AAR did not close — a buried capture listener ate the Escape').toHaveBeenCalledTimes(1);
    expect(
      useModalStore.getState().open.alarmHistory,
      'the buried alarm-history panel closed itself under the AAR',
    ).toBe(true);
    expect(first.defaultPrevented).toBe(true);
  });

  it('a bare history modal (topmost by definition) still closes on Escape and claims the key', () => {
    seed([alarm({ id: 'A-1' })]);
    const onClose = vi.fn();
    render(<AlarmHistoryModal onClose={onClose} />);

    const ev = pressEscapeOn(document.body);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented, 'the topmost consumer must claim the keypress (I12)').toBe(true);
  });
});
