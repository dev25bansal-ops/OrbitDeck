/**
 * K4-29 / K4-52: MissionDebriefModal component suite.
 *
 * K4-29 — the out-of-window fork notice used to be dispatched (showToast)
 * from a useState LAZY INITIALIZER (a render-phase side effect; dev-mode
 * StrictMode double-invokes initializers and utils/toast.ts does NOT dedupe).
 * Verification against this suite found the branch itself UNREACHABLE: the
 * preceding `history.findIndex((h) => h.timeSec >= initialForkTimeSec)`
 * returns 0 whenever `initialForkTimeSec < history[0].timeSec`, so the
 * `if (i >= 0) return i` short-circuit always fires first. The refactor moved
 * the notice into a pure `planInitialFork` + a ref-guarded mount effect —
 * behavior-preserving AT THE TIME, precisely because that branch was still dead.
 * See outputs/audit-2026-09-30/reports/J-docs/report-Q2-debriefmodal.md.
 *
 * NEW-MDM-1 — the dead branch is now LIVE: planInitialFork tests the
 * out-of-window condition BEFORE the findIndex, so the operator is warned
 * instead of being silently retargeted to frame 0. The picked index (0) is
 * unchanged; the only observable difference is the warning toast. The K4-29
 * case that asserted `toastNodes().length === 0` for a below-window fork was
 * therefore pinning the BUG rather than a contract, and now asserts exactly
 * one notice — see report-R2-mdm1.md for that assertion's disposition.
 *
 * K4-52 — row ids were a module-global `let rowSeq = 1`. They are only React
 * keys and local row identity (audited: never leave the component), so the
 * global was a correctness NIT, not a live bug; ids are now per-mount
 * (useRef). These suites pin the observable contract: ids are unique WITHIN
 * a mount (edits/removals hit exactly one row) and a fresh mount starts
 * clean — no cross-mount row leakage.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MissionDebriefModal } from './MissionDebriefModal';

/** Hoisted twinStore double: only the three getters this modal calls. */
const H = vi.hoisted(() => {
  const make = (t: number) => ({
    timeSec: t,
    timestamp: '00:00:00',
    state: { timestamp: 1_700_000_000_000 + t * 1000 },
    isAlarmActive: false,
  });
  return {
    history: [62, 63, 64, 65, 66].map(make),
    getHistory: () => H.history,
    getMissionEventJournal: () => [],
    getActiveScenario: () => ({ title: 'K4 fixture scenario' }),
  };
});

vi.mock('../../state/twinStore', () => ({ twinStore: {
  getHistory: H.getHistory,
  getMissionEventJournal: H.getMissionEventJournal,
  getActiveScenario: H.getActiveScenario,
} }));

vi.mock('../../sim/branchSimulator', () => ({
  runCounterfactualAsync: vi.fn(() => new Promise(() => {})),
}));

/** Real utils/toast (no mock): any dispatched toast is DOM-visible, so the
 *  assertions land on the user-observable artifact, not on a spy. Returns the
 *  VISIBLE toast nodes — the root's children excluding the persistent
 *  announcer live region (#orbitdeck-toast-announcer), which is the only
 *  [role="status"] node post gap#6 and carries a `${message} (${seq})` suffix
 *  (utils/toast.ts), so reading it would break the exact-text assertion. */
const toastNodes = (): Element[] => {
  const root = document.getElementById('orbitdeck-toast-root');
  if (!root) return [];
  return Array.from(root.children).filter((el) => el.id !== 'orbitdeck-toast-announcer');
};

const forkSlider = (container: HTMLElement): HTMLInputElement => {
  const el = container.querySelector('input[type="range"]');
  if (!el) throw new Error('fork slider not rendered');
  return el as HTMLInputElement;
};

const forkStrong = (container: HTMLElement): HTMLElement => {
  const el = Array.from(container.querySelectorAll('strong'))
    .find((s) => (s.textContent ?? '').startsWith('T+'));
  if (!el) throw new Error('fork time readout not rendered');
  return el as HTMLElement;
};

beforeEach(() => {
  H.history = [62, 63, 64, 65, 66].map((t) => ({
    timeSec: t,
    timestamp: '00:00:00',
    state: { timestamp: 1_700_000_000_000 + t * 1000 },
    isAlarmActive: false,
  }));
  document.getElementById('orbitdeck-toast-root')?.remove();
});

afterEach(() => {
  cleanup();
  document.getElementById('orbitdeck-toast-root')?.remove();
});

describe('MissionDebriefModal — K4-29 fork pick is pure; notice never render-dispatched', () => {
  it('fork time BELOW the retained window: retargets to oldest frame (index 0), StrictMode shows NO duplicate toast', () => {
    // t=40 < history[0]=62 — the OUT-OF-WINDOW case. NEW-MDM-1 makes the
    // notice reachable, so the pinned contract is: correct retarget to the
    // oldest retained frame AND exactly ONE warning toast. The count of 1 is
    // what proves the ref guard still holds under StrictMode's double-invoked
    // effect (utils/toast.ts appends a node per call and does NOT dedupe).
    // NOTE: this assertion read `expect(toastNodes().length).toBe(0)` while
    // the branch was dead. That silence WAS the defect, so it is corrected
    // here (0 -> 1) rather than left pinning the bug — strengthened, not
    // weakened: the retarget/index/readout assertions are untouched.
    const { container } = render(
      <MissionDebriefModal onClose={() => {}} initialForkTimeSec={40} />,
      { reactStrictMode: true },
    );
    expect(toastNodes().length).toBe(1);
    expect(forkSlider(container).value).toBe('0');
    expect(forkStrong(container).textContent).toBe('T+62');
  });

  it('NEW-MDM-1 out-of-window fork: warns once, naming both the requested and the oldest retained frame', () => {
    // Fixture-derived, not code-derived: `requested` is the prop this test
    // passes and `oldestRetained` comes from the beforeEach history fixture
    // ([62..66]) — neither is read back from planInitialFork.
    // RED against the pre-fix bytes: findIndex((h) => h.timeSec >= 40) matched
    // frame 0 (62 >= 40) and returned before the out-of-window test, so
    // toastNodes() was empty and the message was never shown.
    const requested = 40;
    const oldestRetained = H.history[0].timeSec;
    const { container } = render(
      <MissionDebriefModal onClose={() => {}} initialForkTimeSec={requested} />,
    );
    const toasts = toastNodes();
    expect(toasts.length).toBe(1);
    expect(toasts[0].textContent).toBe(
      `Fork frame T+${requested} s has scrolled out of the retained history `
      + `window — starting from the oldest retained frame (T+${oldestRetained} s).`,
    );
    // The retarget itself is unchanged by the fix.
    expect(forkSlider(container).value).toBe('0');
    expect(forkStrong(container).textContent).toBe(`T+${oldestRetained}`);
  });

  it('boundary: fork exactly AT the oldest retained frame is in-window — pick 0, NO notice', () => {
    // Regression GUARD for the reorder: the out-of-window test is strict (`<`),
    // so t === history[0].timeSec must stay silent and still pick index 0.
    // GREEN on the pre-fix bytes too — it exists to prove the fix does not
    // over-trigger, not to demonstrate the defect.
    const oldestRetained = H.history[0].timeSec;
    const { container } = render(
      <MissionDebriefModal onClose={() => {}} initialForkTimeSec={oldestRetained} />,
    );
    expect(toastNodes().length).toBe(0);
    expect(forkSlider(container).value).toBe('0');
    expect(forkStrong(container).textContent).toBe(`T+${oldestRetained}`);
  });

  it('in-window fork: NO toast, first frame >= requested time is picked', () => {
    const { container } = render(
      <MissionDebriefModal onClose={() => {}} initialForkTimeSec={63} />,
    );
    expect(toastNodes().length).toBe(0);
    expect(forkSlider(container).value).toBe('1');
    expect(forkStrong(container).textContent).toBe('T+63');
  });

  it('fork ahead of the newest frame: falls back to newest, no toast', () => {
    const { container } = render(
      <MissionDebriefModal onClose={() => {}} initialForkTimeSec={999} />,
    );
    expect(toastNodes().length).toBe(0);
    expect(forkSlider(container).value).toBe('4');
    expect(forkStrong(container).textContent).toBe('T+66');
  });

  it('no preselect + empty history: latest pick degrades to index 0 without crashing', () => {
    H.history = [];
    const { container } = render(<MissionDebriefModal onClose={() => {}} />);
    expect(toastNodes().length).toBe(0);
    expect(forkSlider(container).value).toBe('0');
    expect(forkStrong(container).textContent).toBe('T+—');
  });
});

describe('MissionDebriefModal — K4-52 per-mount row identity', () => {
  const add = (...kinds: ('inject' | 'clear' | 'command')[]): void => {
    const label = { inject: '+ inject', clear: '+ clear', command: '+ telecommand' } as const;
    for (const k of kinds) fireEvent.click(screen.getByText(label[k]));
  };
  const offsets = (): HTMLInputElement[] =>
    Array.from(document.querySelectorAll('input[type="number"]')) as HTMLInputElement[];

  it('ids are unique within a mount: editing row 1 does not touch row 2', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    add('inject', 'inject');
    expect(offsets().length).toBe(2);
    // Interior point (37s), not a boundary: duplicate ids would make
    // updateRow patch BOTH rows and row 2 would also read '37'.
    fireEvent.change(offsets()[0], { target: { value: '37' } });
    expect(offsets()[0].value).toBe('37');
    expect(offsets()[1].value).toBe('0');
  });

  it('remove targets exactly one row', () => {
    render(<MissionDebriefModal onClose={() => {}} />);
    add('inject', 'clear', 'command');
    expect(offsets().length).toBe(3);
    const middleRow = offsets()[1].closest('div');
    if (!middleRow) throw new Error('row container not found');
    fireEvent.click(Array.from(middleRow.querySelectorAll('button'))
      .find((b) => b.textContent === 'remove') as HTMLElement);
    expect(offsets().length).toBe(2);
    // The surviving rows are inject + telecommand (the 'clear' row is gone):
    // one fault picker and one command picker remain.
    expect(screen.getAllByText('select fault…').length).toBe(1);
    expect(screen.getAllByText('select command…').length).toBe(1);
  });

  it('a second mount starts with zero rows — no cross-mount row leakage', () => {
    // RED only if row state lived outside the component (the module-global
    // counter itself was harmless; this pins the surrounding contract that
    // per-mount ids + per-mount state stay per-mount).
    const first = render(<MissionDebriefModal onClose={() => {}} />);
    add('inject', 'clear');
    expect(offsets().length).toBe(2);
    first.unmount();
    render(<MissionDebriefModal onClose={() => {}} />);
    expect(offsets().length).toBe(0);
    add('inject');
    expect(offsets().length).toBe(1);
    expect(offsets()[0].value).toBe('0');
  });
});
