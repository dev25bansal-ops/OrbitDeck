/**
 * D36 (2026-09-30): MasterAlarmPanel COMPONENT (render) suite.
 *
 * The panel already has two PURE suites — alarmLogic.test.ts (the lamp/ack/T+
 * derivation) and alarmAnnounce.test.ts (the announcement decision table).
 * Neither can see markup, live regions, focus or interaction, so this file
 * pins exactly that layer: which lamp face is lit/pulsed per severity and per
 * ack state, what the sr-only G01 live region actually renders (presence,
 * role, and the identity-diffed text), the ACK/MASTER controls' accessible
 * names + keyboard reachability + what they call, the A04 MAJOR-M4 per-mount
 * tone token and the A04 MINOR-m2 double-click guard, and the silent seed.
 *
 * Store policy: `state/twinStore.ts` is lead-owned and untouched. It is stubbed
 * with a minimal pub/sub double (as the other store-coupled suites stub their
 * service modules) so the REAL `useTwinAlarms()` slice hook — signature cache +
 * F2 frame coalescing — still runs over it, and drives the panel from tests
 * through the same subscribe/notify contract the app uses. `utils/mccTones` is
 * stubbed too: no test here can reach WebAudio.
 *
 * Gate policy (house rule, see LaunchSequencer.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only (textContent / getAttribute /
 * classList / disabled), so the file type-checks without matcher augmentations.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AlarmItem } from '../../types/satellite';
import { MasterAlarmPanel } from './MasterAlarmPanel';

/**
 * Hoisted test double for the twinStore alarm channel + the aural annunciator.
 * `vi.hoisted` so the `vi.mock` factories below can close over it at mock
 * registration time (a plain module-level const would be in TDZ there).
 */
const H = vi.hoisted(() => {
  type Snap = { alarms: AlarmItem[]; version: number };
  const snapshotListeners = new Set<(snap: Snap) => void>();
  const muteListeners = new Set<(muted: boolean) => void>();
  /**
   * Mission clock double. The panel NO LONGER gates its annunciator on it
   * (MCC F3, 2026-12-02): countdown state is not evidence of an alarm feed —
   * the twin ticker and the boot fault run without BEGIN COUNTDOWN — so the
   * panel's honesty gate reads the twin snapshot's own feed signal instead.
   * The hook is still mocked because the real singleton starts a 1 Hz driver;
   * the `running` flag is kept so the F3 cases below can prove the panel
   * IGNORES it.
   */
  const clock = { running: true };
  const twinStore = {
    alarms: [] as AlarmItem[],
    /** MCC F3: the panel's feed-liveness gate reads the snapshot VERSION — it
     *  advances only when the twin transport commits a frame, so a stopped
     *  ticker freezes it. Seeded at 1 (twinStore.ts:219) so "never received a
     *  frame" is distinguishable from any real frame. */
    version: 1,
    getSnapshot: (): Snap => ({
      alarms: twinStore.alarms,
      version: twinStore.version,
    }),
    subscribe: (listener: (snap: Snap) => void): (() => void) => {
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    /** Same contract as the real store: commit, then notify every subscriber. */
    setAlarms: (next: AlarmItem[]): void => {
      twinStore.alarms = next;
      twinStore.version += 1;
      const snap = twinStore.getSnapshot();
      for (const listener of [...snapshotListeners]) listener(snap);
    },
    acknowledgeAlarm: vi.fn((_id: string): void => {}),
  };
  const mccTones = {
    muted: false,
    isMuted: (): boolean => mccTones.muted,
    subscribe: (listener: (muted: boolean) => void): (() => void) => {
      muteListeners.add(listener);
      return () => {
        muteListeners.delete(listener);
      };
    },
    setMuted: (next: boolean): void => {
      mccTones.muted = next;
      for (const listener of [...muteListeners]) listener(next);
    },
    toggleMute: vi.fn((): boolean => {
      mccTones.setMuted(!mccTones.muted);
      return mccTones.muted;
    }),
    acquire: vi.fn((_owner: object, _tone: 'critical' | 'caution'): void => {}),
    release: vi.fn((_owner: object, _tone?: 'critical' | 'caution'): void => {}),
  };
  const reset = (): void => {
    twinStore.alarms = [];
    twinStore.version = 1;
    snapshotListeners.clear();
    muteListeners.clear();
    clock.running = true;
    twinStore.acknowledgeAlarm.mockReset();
    mccTones.acquire.mockReset();
    mccTones.release.mockReset();
    mccTones.toggleMute.mockReset();
    mccTones.muted = false;
  };
  return { twinStore, mccTones, clock, reset };
});

vi.mock('../../state/twinStore', () => ({ twinStore: H.twinStore }));
vi.mock('../../utils/mccTones', () => ({ mccTones: H.mccTones }));
vi.mock('../../hooks/useMissionClock', () => ({
  // Only `running` is read by the panel; the rest of MissionClockView is
  // irrelevant to it. Same module-boundary double shape ConsoleLayout.test.tsx
  // uses for the same hook.
  useMissionClock: () => H.clock,
}));

const BASE = 1_700_000_000_000; // fixed fake epoch — no wall-clock dependence

const alarm = (over: Partial<AlarmItem>): AlarmItem => ({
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

/**
 * The real slice hook folds store notifications into one requestAnimationFrame
 * pass (F2). jsdom's rAF is timer-driven and non-deterministic here, so rAF is
 * stubbed to fire on a microtask — the same trick twinStoreHooks.test.ts uses —
 * and every store write is awaited inside act() so exactly one flush lands.
 */
const pushAlarms = async (next: AlarmItem[]): Promise<void> => {
  await act(async () => {
    H.twinStore.setAlarms(next);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

/** Seed the board BEFORE mount (the panel's silent-adoption path). */
const seed = (next: AlarmItem[]): void => {
  H.twinStore.setAlarms(next);
};

const lamp = (testId: string): HTMLElement => screen.getByTestId(testId);
const lampState = (testId: string): string | null => lamp(testId).getAttribute('data-lamp-state');
const lampFace = (testId: string): Element => {
  const face = lamp(testId).querySelector('span');
  if (!face) throw new Error(`${testId}: lamp face is missing`);
  return face;
};
const announcer = (): HTMLElement | null => screen.queryByTestId('alarm-announcer');
const ackCalls = (): string[] =>
  H.twinStore.acknowledgeAlarm.mock.calls.map((call) => String(call[0]));
const tonesAcquired = (tone: 'critical' | 'caution'): object[] =>
  H.mccTones.acquire.mock.calls.filter((call) => call[1] === tone).map((call) => call[0] as object);

beforeEach(() => {
  H.reset();
  seed([]);
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    queueMicrotask(() => cb(0));
    return 1;
  });
  vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterEach(() => {
  cleanup(); // unmount before the harness resets: no notify reaches a dead tree
  H.reset();
  vi.restoreAllMocks();
});

// ── lamps ────────────────────────────────────────────────────────────────────
describe('lamp rendering per severity and ack state', () => {
  it('a clean board on a LIVE console: NOMINAL steady, red + amber dark, list reads ALL SYSTEMS NOMINAL', () => {
    // The live-console arm is unchanged: a running console with an empty,
    // RECEIVED alarm list is a legitimate all-clear. The downlink-gate cases
    // below pin the other half — an empty list on a STOPPED console is not
    // evidence of anything and must not light the green lamp.
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-critical')).toBe('OFF');
    expect(lampState('lamp-caution')).toBe('OFF');
    expect(lampState('lamp-nominal')).toBe('STEADY');
    expect(lampFace('lamp-nominal').classList.contains('bg-mcc-nominal')).toBe(true);
    expect(lampFace('lamp-critical').classList.contains('bg-mcc-line')).toBe(true);
    expect(lamp('lamp-critical').textContent).toContain('Off');
    expect(screen.getByTestId('alarm-list').textContent).toContain('ALL SYSTEMS NOMINAL');
    // A live console must NOT be labelled stale.
    expect(screen.getByTestId('alarm-list').textContent).not.toContain('NO DOWNLINK');
    expect(screen.queryByTestId('alarm-feed-status')).toBeNull();
  });

  it('HONESTY: a genuinely absent feed (twin never delivered a frame) reads NO DOWNLINK', () => {
    // THE F3 REDEFINITION (MCC review 2026-12-01, finding F3). The gate used
    // to be `useMissionClock().running` — countdown state. But the twin
    // ticker and the boot fault run independently of BEGIN COUNTDOWN
    // (hooks/useSatelliteState.ts:36-42 arming a ~1.5 s startup fault), so a
    // fresh pre-countdown MCC boot annunciated a live crit alarm while this
    // panel printed NO DOWNLINK and kept the NOMINAL lamp dark. The honesty
    // state must reflect whether the TWIN is feeding the panel, not the
    // clock. The store's version counter stays at its cold seed (1) until the
    // first frame commit — that is the "no feed" signal.
    H.clock.running = false; // countdown state is IRRELEVANT to the gate now
    H.twinStore.version = 1; // never received a frame
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-nominal')).toBe('OFF');
    expect(lampFace('lamp-nominal').classList.contains('bg-mcc-nominal')).toBe(false);
    const list = screen.getByTestId('alarm-list').textContent ?? '';
    expect(list).not.toContain('ALL SYSTEMS NOMINAL');
    expect(list).toContain('NO DOWNLINK');
    expect(list).toContain('ALARM FEED UNAVAILABLE');
    // The explicit stale state has its own home, so it cannot be mistaken for
    // an alarm row.
    const status = screen.getByTestId('alarm-feed-status');
    expect(status.textContent).toContain('NO DOWNLINK — ALARM FEED UNAVAILABLE');
  });

  it('F3 RED-FIRST: a pre-countdown boot with a LIVE twin feed shows the alarm, not NO DOWNLINK', () => {
    // The repro from the review: fresh MCC boot BEFORE BEGIN COUNTDOWN. The
    // ticker is running and the startup fault lands ~1.5 s after mount, so the
    // store has committed frames (version > seed) and carries a live critical
    // alarm. Pre-fix, `hasDownlink = clock.running` was false here, so the
    // annunciator rang while the panel printed "NO DOWNLINK — ALARM FEED
    // UNAVAILABLE" and left the NOMINAL lamp dark. The panel must believe the
    // feed it is actually receiving.
    H.clock.running = false; // countdown NOT started — the whole point
    H.twinStore.version = 2; // the twin has committed ≥1 frame
    seed([alarm({ id: 'C-1', severity: 'critical', title: 'RW-2 bearing degradation' })]);
    render(<MasterAlarmPanel />);
    // The live feed is trusted: no unavailable face, red lamp flashing.
    expect(screen.queryByTestId('alarm-feed-status')).toBeNull();
    expect(screen.getByTestId('alarm-list').textContent).not.toContain('NO DOWNLINK');
    expect(lampState('lamp-critical')).toBe('FLASH');
    expect(lampState('lamp-nominal')).toBe('OFF'); // alarm active, but not from absence
    // Bells ring for the live alarm.
    expect(tonesAcquired('critical').length).toBe(1);
  });

  it('F3: a live feed with an EMPTY board is a legitimate all-clear, countdown or not', () => {
    H.clock.running = false; // still pre-countdown
    H.twinStore.version = 2; // but the twin IS feeding the panel
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-nominal')).toBe('STEADY');
    expect(screen.getByTestId('alarm-list').textContent).toContain('ALL SYSTEMS NOMINAL');
    expect(screen.queryByTestId('alarm-feed-status')).toBeNull();
  });

  it('F3: the gate follows the FEED, not the clock — a never-fed twin reads NO DOWNLINK even mid-countdown', () => {
    // The other direction of independence: the clock may be counting down
    // while the twin transport has delivered nothing at all (cold worker).
    // Then the stored alarms are last-known values, not a live feed; neither
    // the green lamp nor a fresh all-clear claim may be painted from them.
    // (A ticker stopped AFTER frames arrived is indistinguishable from a slow
    // tick from inside the store — no freshness clock is exposed — so the
    // deterministic contract is the cold one: seed version = no feed.)
    H.clock.running = true; // counting down
    seed([alarm({ id: 'W-1', severity: 'warning', title: 'Bay warm' })]);
    H.twinStore.version = 1; // but no twin FRAME ever arrived (seed() bumps the
    // dead double's counter; the real seed path is the cold constructor value)
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-nominal')).toBe('OFF');
    expect(screen.getByTestId('alarm-feed-status').textContent).toContain(
      'NO DOWNLINK — ALARM FEED UNAVAILABLE',
    );
  });

  it('an unacknowledged critical keeps the FLASH state and a static, explicit status', () => {
    seed([alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' })]);
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-critical')).toBe('FLASH');
    expect(lampState('lamp-caution')).toBe('OFF');
    expect(lampState('lamp-nominal')).toBe('OFF');
    expect(lampFace('lamp-critical').classList.contains('bg-mcc-critical')).toBe(true);
    expect(lamp('lamp-critical').textContent).toContain('Unacknowledged');
    expect(lamp('lamp-critical').textContent).toContain('Critical');
  });

  it('the same alarm, once acknowledged, holds STEADY without pulsing', () => {
    seed([alarm({ id: 'C-1', severity: 'critical', acknowledged: true })]);
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-critical')).toBe('STEADY');
    expect(lampFace('lamp-critical').classList.contains('bg-mcc-critical')).toBe(true);
    expect(lamp('lamp-critical').textContent).not.toContain('Unacknowledged');
  });

  it('a warning drives the amber CAUTION lamp only; emergency joins the red lamp', () => {
    seed([alarm({ id: 'W-1', severity: 'warning', subsystem: 'adcs', title: 'RW warm' })]);
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-caution')).toBe('FLASH');
    expect(lampFace('lamp-caution').classList.contains('bg-mcc-caution')).toBe(true);
    expect(lampState('lamp-critical')).toBe('OFF');
    cleanup();

    seed([alarm({ id: 'E-1', severity: 'emergency', title: 'Tank overpressure' })]);
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-critical')).toBe('FLASH');
    expect(lampState('lamp-caution')).toBe('OFF');
  });

  it('mixed classes light independently: acking one leaves the other flashing', async () => {
    const crit = alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' });
    const warn = alarm({ id: 'W-1', severity: 'warning', subsystem: 'thermal', title: 'Bay warm' });
    seed([crit, warn]);
    render(<MasterAlarmPanel />);
    expect(lampState('lamp-critical')).toBe('FLASH');
    expect(lampState('lamp-caution')).toBe('FLASH');

    await pushAlarms([{ ...crit, acknowledged: true }, warn]);
    expect(lampState('lamp-critical')).toBe('STEADY');
    expect(lampState('lamp-caution')).toBe('FLASH');
    expect(lampState('lamp-nominal')).toBe('OFF');

    await pushAlarms([{ ...crit, acknowledged: true }, { ...warn, acknowledged: true }]);
    expect(lampState('lamp-critical')).toBe('STEADY');
    expect(lampState('lamp-caution')).toBe('STEADY');
    expect(lampState('lamp-nominal')).toBe('OFF');
  });

  it('lamps are role=img with a state-bearing accessible name (A04 MINOR-m6)', () => {
    seed([alarm({ id: 'C-1', severity: 'critical' })]);
    render(<MasterAlarmPanel />);
    expect(lamp('lamp-critical').getAttribute('role')).toBe('img');
    expect(lamp('lamp-critical').getAttribute('aria-label')).toBe('CRITICAL lamp flash');
    expect(lamp('lamp-caution').getAttribute('aria-label')).toBe('CAUTION lamp off');
    expect(lamp('lamp-nominal').getAttribute('aria-label')).toBe('NOMINAL lamp off');
  });
});

// ── master escalation ────────────────────────────────────────────────────────
describe('master escalation and the control row', () => {
  it('the acknowledgement warning and both ack controls are active only while something is unacked', async () => {
    const crit = alarm({ id: 'C-1', severity: 'critical' });
    seed([crit]);
    render(<MasterAlarmPanel />);
    const master = screen.getByTestId('master-alarm-btn');
    expect((master as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('Acknowledgement required')).toBeTruthy();
    expect((screen.getByTestId('ack-btn') as HTMLButtonElement).disabled).toBe(false);

    await pushAlarms([{ ...crit, acknowledged: true }]);
    expect((master as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('Acknowledgement required')).toBeNull();
    expect((screen.getByTestId('ack-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a nominal board cannot be “acked”: the disabled controls call nothing', () => {
    render(<MasterAlarmPanel />);
    fireEvent.click(screen.getByTestId('master-alarm-btn'));
    fireEvent.click(screen.getByTestId('ack-btn'));
    expect(H.twinStore.acknowledgeAlarm).not.toHaveBeenCalled();
  });

  it('forwards className to the labelled section wrapper', () => {
    render(<MasterAlarmPanel className="h-64 w-[420px]" />);
    const section = screen.getByTestId('master-alarm-panel');
    expect(section.classList.contains('h-64')).toBe(true);
    expect(section.classList.contains('w-[420px]')).toBe(true);
    expect(section.getAttribute('aria-label')).toBe('Master alarm and annunciator panel');
  });
});

// ── alarm list rows ──────────────────────────────────────────────────────────
describe('alarm list rows', () => {
  it('renders active alarms newest-first with per-severity chips and T+ against the first alarm', () => {
    seed([
      alarm({ id: 'OLD', timestamp: BASE, severity: 'warning', subsystem: 'adcs', title: 'RW warm' }),
      alarm({ id: 'MID', timestamp: BASE + 65_000, severity: 'critical', subsystem: 'eps', title: 'Bus undervoltage' }),
      alarm({ id: 'NEW', timestamp: BASE + 3_600_000, severity: 'emergency', subsystem: 'propulsion', title: 'Tank overpressure' }),
    ]);
    render(<MasterAlarmPanel />);
    const rows = screen.getAllByRole('listitem');
    expect(rows.length).toBe(3);
    expect(rows[0]!.textContent).toContain('Tank overpressure');
    expect(rows[0]!.textContent).toContain('EMRG');
    expect(rows[0]!.textContent).toContain('T+01:00:00');
    expect(rows[1]!.textContent).toContain('CRIT');
    expect(rows[1]!.textContent).toContain('T+00:01:05');
    expect(rows[2]!.textContent).toContain('CAUT');
    expect(rows[2]!.textContent).toContain('T+00:00:00');
    expect(rows[2]!.textContent).toContain('[adcs]'); // `uppercase` is CSS-only
  });

  it('carries the real T+ stamp on the FIRST committed frame when alarms exist at mount', () => {
    // REGRESSION (W59 epoch refactor). The sticky epoch moved from a synchronous
    // render-time fold to `useState(null)` + a passive `useEffect` keyed on
    // [alarms]. A passive effect runs AFTER paint, so the first committed frame
    // rendered with epochMs === null and every row printed "—" for one frame
    // before the stamp appeared. This folder's discipline is "never render the
    // wrong T+", so a seeded board must show its real stamp on frame 1.
    //
    // METHOD. A plain `render()` assertion cannot see the first frame: RTL wraps
    // it in `act()`, which flushes the passive epoch effect before the test runs,
    // so the board always reads converged here (see the T+ case above). The
    // first committed frame, effects excluded, is exactly what SSR renders —
    // `renderToStaticMarkup` runs the render body only, the same technique
    // StripChart.test.tsx uses. The seeded list IS visible during that render:
    // useTwinSlice seeds its cache through a lazy useState initializer and
    // useSyncExternalStore reads it synchronously on the server path, so the
    // board the operator sees at mount is the board this string is built from.
    // Red-on-revert: with `useState(null)` the initializer hands back null, so
    // frame 1 renders "—" and `toContain('T+00:00:00')` fails; with the lazy
    // `missionEpochFor(alarms, null)` initializer frame 1 already carries it.
    seed([
      alarm({ id: 'OLD', timestamp: BASE, severity: 'warning', subsystem: 'adcs', title: 'RW warm' }),
      alarm({ id: 'NEW', timestamp: BASE + 3_600_000, severity: 'emergency', subsystem: 'propulsion', title: 'Tank overpressure' }),
    ]);
    const markup = renderToStaticMarkup(<MasterAlarmPanel />);
    // Both rows are stamped on frame 1 — the newest against the first alarm,
    // the anchor alarm at T+0.
    expect(markup).toContain('T+00:00:00');
    expect(markup).toContain('T+01:00:00');
    // And the honest no-epoch face ("—") does NOT appear anywhere on frame 1.
    expect(markup).not.toContain('—');
  });

  it('an acknowledged row drops its ACK button for a static ACK marker', () => {
    seed([alarm({ id: 'C-1', severity: 'critical', acknowledged: true, title: 'Bus undervoltage' })]);
    render(<MasterAlarmPanel />);
    expect(screen.queryByRole('button', { name: 'Acknowledge Bus undervoltage' })).toBeNull();
    expect(screen.getByRole('listitem').textContent).toContain('ACK');
  });

  it('the list is a polite live log with an accessible name', () => {
    seed([alarm({ id: 'C-1', severity: 'critical' })]);
    render(<MasterAlarmPanel />);
    const list = screen.getByTestId('alarm-list');
    expect(list.getAttribute('role')).toBe('log');
    expect(list.getAttribute('aria-live')).toBe('polite');
    expect(list.getAttribute('aria-label')).toBe('Active alarm list');
  });

  it('BUG-1 FIXED: the scrollable alarm log is keyboard-focusable', () => {
    // This assertion previously PINNED the defect: the log is
    // `max-h-44 overflow-y-auto`, so a long board scrolled by pointer only and
    // a keyboard/AT user could not reach rows below the fold (axe rule
    // scrollable-region-focusable, WCAG 2.1.1). The panel now carries
    // `tabIndex={0}`, and the test asserts the FIXED behaviour.
    seed([alarm({ id: 'C-1', severity: 'critical' })]);
    render(<MasterAlarmPanel />);
    expect(screen.getByTestId('alarm-list').getAttribute('tabindex')).toBe('0');
  });
});

// ── G01 sr-only live region ──────────────────────────────────────────────────
describe('G01 live region: raise / ack-order announcements', () => {
  it('does not announce on first render — a mounted board is adopted silently', () => {
    seed([
      alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' }),
      alarm({ id: 'W-1', severity: 'warning', title: 'Bay warm' }),
    ]);
    render(<MasterAlarmPanel />);
    expect(announcer()).toBeNull();
  });

  it('a new critical is spoken assertively (role=alert) in the sr-only region', async () => {
    render(<MasterAlarmPanel />);
    await pushAlarms([alarm({ id: 'C-1', severity: 'critical', subsystem: 'eps', title: 'Bus undervoltage' })]);
    const region = announcer();
    expect(region).not.toBeNull();
    expect(region!.getAttribute('role')).toBe('alert');
    expect(region!.classList.contains('sr-only')).toBe(true);
    expect(region!.textContent).toBe('Critical alarm: Bus undervoltage (EPS)');
  });

  it('a caution-only raise is polite (role=status)', async () => {
    render(<MasterAlarmPanel />);
    await pushAlarms([alarm({ id: 'W-1', severity: 'warning', subsystem: 'thermal', title: 'Bay warm' })]);
    const region = announcer();
    expect(region!.getAttribute('role')).toBe('status');
    expect(region!.textContent).toBe('Caution alarm: Bay warm (THERMAL)');
  });

  it('identity diffing: only the unseen alarm is spoken, and a silent commit replays nothing', async () => {
    const c1 = alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' });
    const w1 = alarm({ id: 'W-1', severity: 'warning', subsystem: 'adcs', title: 'Bay warm' });
    seed([c1]);
    render(<MasterAlarmPanel />); // seeded: C-1 is already “spoken”
    expect(announcer()).toBeNull();

    await pushAlarms([c1, w1]);
    const region = announcer();
    expect(region!.textContent).toBe('Caution alarm: Bay warm (ADCS)');
    expect(region!.textContent).not.toContain('Bus undervoltage');

    // Store catches up on the ack: a real commit, no new identity, no state
    // transition → announcement must NOT be re-issued (no replay storm).
    await pushAlarms([c1, { ...w1, acknowledged: true }]);
    expect(announcer()!.textContent).toBe('Caution alarm: Bay warm (ADCS)');
  });

  it('returning to nominal is spoken politely', async () => {
    const c1 = alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' });
    seed([c1]);
    render(<MasterAlarmPanel />);
    await pushAlarms([{ ...c1, cleared: true }]);
    const region = announcer();
    expect(region!.getAttribute('role')).toBe('status');
    expect(region!.textContent).toBe('All systems nominal.');
    expect(lampState('lamp-nominal')).toBe('STEADY');
  });

  it('master escalation without a new identity is its own assertive phrase', async () => {
    const c1 = alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' });
    render(<MasterAlarmPanel />);
    await pushAlarms([c1]); // fresh id → raise phrase
    expect(announcer()!.textContent).toBe('Critical alarm: Bus undervoltage (EPS)');

    await pushAlarms([{ ...c1, acknowledged: true }]); // FLASH → STEADY: silent
    expect(announcer()!.textContent).toBe('Critical alarm: Bus undervoltage (EPS)');

    await pushAlarms([c1]); // STEADY → FLASH, identity already spoken
    expect(announcer()!.getAttribute('role')).toBe('alert');
    expect(announcer()!.textContent).toBe('Master alarm: unacknowledged alert.');
  });

  it('BUG-2: the announcer is never emptied, so a resolved raise keeps living in an alert region', async () => {
    // Pinned AS-IS, not fixed: the effect only ever SETS the announcement
    // (`if (msg) setAnnouncement(msg)`), so after the alarm it describes is
    // acknowledged the visually-hidden node still reads role="alert" with the
    // stale “Critical alarm: …” sentence. An AT user navigating the region is
    // told an active emergency exists when the board is now quiet-but-steady.
    const c1 = alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' });
    render(<MasterAlarmPanel />);
    await pushAlarms([c1]);
    await pushAlarms([{ ...c1, acknowledged: true }]);
    const region = announcer();
    expect(region).not.toBeNull();
    expect(region!.getAttribute('role')).toBe('alert');
    expect(region!.textContent).toBe('Critical alarm: Bus undervoltage (EPS)');
  });
});

// ── ACK controls ─────────────────────────────────────────────────────────────
describe('acknowledgment controls', () => {
  it('every ack control is a keyboard-reachable native button with an accessible name', () => {
    seed([alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' })]);
    render(<MasterAlarmPanel />);
    const rowAck = screen.getByRole('button', { name: 'Acknowledge Bus undervoltage' });
    const next = screen.getByRole('button', {
      name: 'Acknowledge next alarm (highest severity, oldest first)',
    });
    const all = screen.getByRole('button', {
      name: 'Master alarm: acknowledge all and silence tones',
    });
    expect(rowAck.tagName).toBe('BUTTON');
    expect(rowAck.getAttribute('type')).toBe('button');
    expect(rowAck.getAttribute('tabindex')).toBe(null); // native tab order
    rowAck.focus();
    expect(document.activeElement).toBe(rowAck);
    next.focus();
    expect(document.activeElement).toBe(next);
    all.focus();
    expect(document.activeElement).toBe(all);
  });

  it('ACK (next) takes the highest severity, oldest first — one id per press', () => {
    seed([
      alarm({ id: 'W-1', timestamp: BASE, severity: 'warning', title: 'RW warm' }),
      alarm({ id: 'C-2', timestamp: BASE + 100_000, severity: 'critical', title: 'Bus 2' }),
      alarm({ id: 'C-1', timestamp: BASE + 50_000, severity: 'critical', title: 'Bus 1' }),
    ]);
    render(<MasterAlarmPanel />);
    fireEvent.click(screen.getByTestId('ack-btn'));
    expect(ackCalls()).toEqual(['C-1']);
    expect(H.twinStore.acknowledgeAlarm).toHaveBeenCalledTimes(1);
  });

  it('MASTER ALARM acks every unacked alarm once, most urgent first', () => {
    seed([
      alarm({ id: 'W-1', timestamp: BASE, severity: 'warning', title: 'RW warm' }),
      alarm({ id: 'E-1', timestamp: BASE + 10_000, severity: 'emergency', title: 'Tank' }),
      alarm({ id: 'C-1', timestamp: BASE + 50_000, severity: 'critical', title: 'Bus 1' }),
    ]);
    render(<MasterAlarmPanel />);
    fireEvent.click(screen.getByTestId('master-alarm-btn'));
    expect(ackCalls()).toEqual(['E-1', 'C-1', 'W-1']);
  });

  it('Ctrl+Alt+A acknowledges every unacked alarm', () => {
    seed([
      alarm({ id: 'W-1', severity: 'warning', title: 'RW warm' }),
      alarm({ id: 'C-1', severity: 'critical', title: 'Bus 1' }),
    ]);
    render(<MasterAlarmPanel />);
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(ackCalls()).toEqual(['C-1', 'W-1']);
  });

  it('K3R-45: Ctrl+Alt+A is inert while focus sits in a form control', () => {
    seed([
      alarm({ id: 'C-1', severity: 'critical', title: 'Bus 1' }),
      alarm({ id: 'W-1', severity: 'warning', title: 'RW warm' }),
    ]);
    render(<MasterAlarmPanel />);
    const select = document.createElement('select');
    const input = document.createElement('input');
    document.body.appendChild(select);
    document.body.appendChild(input);
    // A SELECT consumes the keystroke exactly as INPUT/TEXTAREA do. The
    // pre-fix guard listed INPUT and TEXTAREA but not SELECT, so this chord
    // silenced the whole board from inside a control the operator was using
    // -- an acknowledge they could not see happen and could not undo.
    fireEvent.keyDown(select, { key: 'a', ctrlKey: true, altKey: true });
    fireEvent.keyDown(input, { key: 'a', ctrlKey: true, altKey: true });
    expect(ackCalls()).toEqual([]);
    // ...and the same chord anywhere else still acknowledges everything.
    fireEvent.keyDown(document.body, { key: 'a', ctrlKey: true, altKey: true });
    expect(ackCalls()).toEqual(['C-1', 'W-1']);
  });

  it('row ACK acknowledges exactly that row’s alarm', () => {
    seed([
      alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' }),
      alarm({ id: 'W-1', severity: 'warning', subsystem: 'adcs', title: 'Bay warm' }),
    ]);
    render(<MasterAlarmPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge Bay warm' }));
    expect(ackCalls()).toEqual(['W-1']);
  });

  it('A04 MINOR-m2: a double press cannot re-target one alarm, and the hold clears once the store catches up', async () => {
    const c1 = alarm({ id: 'C-1', severity: 'critical', title: 'Bus undervoltage' });
    seed([c1]);
    render(<MasterAlarmPanel />);
    const rowAck = screen.getByRole('button', { name: 'Acknowledge Bus undervoltage' });
    fireEvent.click(rowAck);
    fireEvent.click(rowAck); // twinStore's ack is an async worker RPC — still unacked
    expect(ackCalls()).toEqual(['C-1']);

    fireEvent.click(screen.getByTestId('master-alarm-btn')); // silence-all sees it pending
    expect(ackCalls()).toEqual(['C-1']);

    await pushAlarms([{ ...c1, acknowledged: true }]); // snapshot reflects it → id dropped
    await pushAlarms([c1]); // and the alarm comes back unacked
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge Bus undervoltage' }));
    expect(ackCalls()).toEqual(['C-1', 'C-1']);
  });
});

// ── aural annunciator wiring ────────────────────────────────────────────────
describe('aural annunciator wiring (mccTones stub)', () => {
  it('unacked counts acquire their tone; acking releases it', async () => {
    const crit = alarm({ id: 'C-1', severity: 'critical' });
    const warn = alarm({ id: 'W-1', severity: 'warning' });
    seed([crit, warn]);
    render(<MasterAlarmPanel />);
    expect(tonesAcquired('critical').length).toBe(1);
    expect(tonesAcquired('caution').length).toBe(1);

    await pushAlarms([{ ...crit, acknowledged: true }, warn]);
    const released = H.mccTones.release.mock.calls.filter((call) => call[1] === 'critical');
    expect(released.length).toBe(1);
    expect(H.mccTones.release.mock.calls.some((call) => call[1] === 'caution')).toBe(false);
  });

  it('each mount owns its own tone token and releases only itself (A04 MAJOR-M4)', () => {
    seed([alarm({ id: 'C-1', severity: 'critical' })]);
    const first = render(<MasterAlarmPanel />);
    render(<MasterAlarmPanel />);
    const owners = tonesAcquired('critical');
    expect(owners.length).toBe(2);
    expect(owners[0]).not.toBe(owners[1]);

    act(() => first.unmount());
    const blanket = H.mccTones.release.mock.calls.filter((call) => call.length === 1);
    expect(blanket.length).toBe(1);
    expect(blanket[0]![0]).toBe(owners[0]); // the sibling's interest survives
  });

  it('the mute button mirrors the singleton and re-runs the tone effect on a flip', () => {
    seed([alarm({ id: 'C-1', severity: 'critical' })]);
    render(<MasterAlarmPanel />);
    const bell = screen.getByTestId('mute-bell-btn');
    expect(bell.getAttribute('aria-label')).toBe('Mute aural annunciator');
    expect(bell.getAttribute('title')).toBe('Bells ON');

    fireEvent.click(bell);
    expect(H.mccTones.toggleMute).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mute-bell-btn').getAttribute('aria-label')).toBe(
      'Unmute aural annunciator',
    );
    expect(screen.getByTestId('mute-bell-btn').getAttribute('title')).toBe('Bells OFF');

    // `muted` is in the tone effect's deps: a still-unacked board re-declares
    // its tones so the unmute path has live consumers to re-arm.
    expect(tonesAcquired('critical').length).toBe(2);
  });
});
