/**
 * W59: TeletypeWindow COMPONENT suite — the hardcopy roll is the operator's
 * durable record of what the console printed.
 *
 * WHY THIS FILE EXISTS (the bug it pins). `TeletypeWindow` keeps the roll in a
 * lazy `useState` (`const [ring] = useState(() => new TeletypeRing())`) and
 * READS it during render via `ring.lines()`. But the append effect and the
 * CLEAR button both wrote/cleared through a *different* handle —
 * `ringRef.current` — which nothing ever assigned, so it was permanently
 * `null`. Effects could therefore never reach the buffer they were printing
 * into: the paper stayed on its `Waiting for the first telemetry frame.` placeholder forever,
 * PRINT PDF stayed disabled, and CLEAR was a no-op. The one 1 Hz
 * housekeeping line an operator's hardcopy exists to record never printed.
 *
 * No pure suite can see this: `teletypeLog.test.ts` covers `buildFeed` and
 * `TeletypeRing` in isolation, and `ttyExport.test.ts` covers `buildPdf`. Only
 * a render sees whether the component ever connects the two.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): plain DOM
 * assertions only — no jest-dom matchers — so the file type-checks without
 * matcher augmentations.
 *
 * Store policy: `state/twinStore.ts` is lead-owned and untouched. It is stubbed
 * with the same minimal pub/sub double AlarmHistoryModal.test.tsx uses, so the
 * REAL `useTwinSlice` selector/signature machinery still runs over it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { AlarmItem, SatelliteState } from '../../types/satellite';
import type { TelemetrySnapshot } from '../../types/replay';
import { TeletypeWindow } from './TeletypeWindow';

const BASE = 1_700_000_000_000; // fixed fake epoch — no wall-clock dependence
const BASE_STAMP = 1_787_000_000_000; // the stubbed hardcopy stamp (see PDF mock)

/**
 * Hoisted twinStore snapshot-channel double. `useTwinSlice` reads
 * `snapshot.history` / `snapshot.alarms` and re-renders when the SIGNATURE
 * (`ttySignature` — the newest frame's `timeSec`) changes, so the double must
 * expose a real `history` array and notify subscribers the way the store does.
 */
const H = vi.hoisted(() => {
  const listeners = new Set<(snap: unknown) => void>();
  const blank = {
    battery: { busVoltageV: 28.02, stateOfChargePct: 74.8 },
    reactionWheels: [{ id: 2, speedRpm: 4123 }],
    rf: { rxSignalDbm: -86.2 },
    altitudeKm: 552.1,
  };
  const twinStore = {
    history: [] as TelemetrySnapshot[],
    alarms: [] as AlarmItem[],
    version: 0,
    getSnapshot: (): unknown => ({
      history: twinStore.history,
      alarms: twinStore.alarms,
      version: twinStore.version,
    }),
    subscribe: (listener: (snap: unknown) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Same contract as the real store: commit, then notify every subscriber. */
    setHistory: (next: TelemetrySnapshot[]): void => {
      twinStore.history = next;
      twinStore.version += 1;
      const snap = twinStore.getSnapshot();
      for (const listener of [...listeners]) listener(snap);
    },
    setAlarms: (next: AlarmItem[]): void => {
      twinStore.alarms = next;
      twinStore.version += 1;
      const snap = twinStore.getSnapshot();
      for (const listener of [...listeners]) listener(snap);
    },
  };
  const reset = (): void => {
    twinStore.history = [];
    twinStore.alarms = [];
    twinStore.version = 0;
    listeners.clear();
  };
  return { twinStore, reset, blankState: blank };
});

vi.mock('../../state/twinStore', () => ({ twinStore: H.twinStore }));

// The PDF writer is stubbed so the suite never drags jsPDF (and a real file
// download) into jsdom. What is asserted is the FIDELITY contract — the roll
// handed to the exporter must be exactly the roll on the paper — not jsPDF's
// own layout, which ttyExport.test.ts covers.
const PDF = vi.hoisted(() => ({
  buildPdf: vi.fn(async (): Promise<void> => {}),
  stamp: vi.fn(() => BASE_STAMP),
}));
vi.mock('./ttyExport', () => ({
  buildPdf: PDF.buildPdf,
  hardcopyStampMs: PDF.stamp,
}));

const toast = vi.hoisted(() => ({ calls: [] as { message: string; variant: string }[] }));
vi.mock('../../utils/toast', () => ({
  showToast: (message: string, variant = 'info'): void => {
    toast.calls.push({ message, variant });
  },
}));

const alarm = (over: Partial<AlarmItem> = {}): AlarmItem => ({
  id: 'A-1',
  timestamp: BASE,
  subsystem: 'adcs',
  component: 'RW-2',
  severity: 'warning',
  title: 'Wheel overcurrent',
  message: 'fixture',
  acknowledged: false,
  cleared: false,
  ...over,
});

const frame = (timeSec: number): TelemetrySnapshot =>
  ({
    timeSec,
    timestamp: `T+${timeSec}`,
    state: { ...H.blankState } as unknown as SatelliteState,
    isAlarmActive: false,
  }) as TelemetrySnapshot;

/** The paper element, by its test id. */
const paper = (): HTMLElement => {
  const el = screen.getByTestId('tty-paper');
  if (!(el instanceof HTMLElement)) throw new Error('tty-paper is not an element');
  return el;
};

/** Visible text of the roll, with the empty-state placeholder normalised out. */
const paperText = (): string => paper().textContent?.replace('Waiting for the first telemetry frame.', '').trim() ?? '';

/**
 * The real slice hook folds store notifications into ONE requestAnimationFrame
 * pass (F2, see twinStoreHooks.ts). jsdom's rAF is timer-driven and
 * non-deterministic here, so rAF is stubbed to fire on a microtask — the same
 * trick MasterAlarmPanel.test.tsx and twinStoreHooks.test.ts use — and every
 * store write is awaited inside act() so exactly one flush lands.
 */
const pushHistory = async (next: TelemetrySnapshot[]): Promise<void> => {
  await act(async () => {
    H.twinStore.setHistory(next);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

/** Commit + click, both flushed, as one user-visible step. */
const clickAndFlush = async (testId: string): Promise<void> => {
  await act(async () => {
    screen.getByTestId(testId).click();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

/** Seed the roll BEFORE mount, so the first feed pass has a frame to print. */
const seed = (next: TelemetrySnapshot[]): void => {
  H.twinStore.setHistory(next);
};

beforeEach(() => {
  H.reset();
  toast.calls.length = 0;
  PDF.buildPdf.mockClear();
  PDF.stamp.mockClear();
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    queueMicrotask(() => cb(0));
    return 1;
  });
  vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TeletypeWindow hardcopy roll', () => {
  it('prints the newest frame HK line onto the paper (W59: was never printed)', () => {
    // W59 REGRESSION. Before the fix the append effect read `ringRef.current`,
    // which no code path ever assigned, so it was always null and the `for` loop
    // that pushes into the ring never ran: the paper stayed on the empty-state
    // placeholder no matter how many frames the store delivered.
    H.twinStore.setHistory([frame(12), frame(34)]);

    render(<TeletypeWindow />);

    expect(paperText()).toContain('HK');
    expect(paperText()).toContain('BUS 28.02V');
    expect(paperText()).toContain('T+000:00:34');
  });

  it('leaves the honest empty state when the store has no frame yet', () => {
    render(<TeletypeWindow />);

    expect(paper().textContent).toContain('Waiting for the first telemetry frame.');
  });

  it('makes the full-width printout reachable for keyboard scrolling', () => {
    render(<TeletypeWindow />);
    const roll = screen.getByRole('region', { name: 'Hardcopy printout' });
    expect(roll.tabIndex).toBe(0);
    expect(roll.classList.contains('overflow-auto')).toBe(true);
    roll.focus();
    expect(document.activeElement).toBe(roll);
  });

  it('prints one HK line per new frame, not one per store notification', async () => {
    // W59: the 1 Hz dedupe is the component's reason for existing over the raw
    // feed — re-delivering the SAME frame must not reprint it.
    seed([frame(10)]);
    render(<TeletypeWindow />);
    const afterFirst = paperText();
    expect(afterFirst.split('HK').length - 1).toBe(1);

    await pushHistory([frame(10)]);
    expect(paperText()).toBe(afterFirst);

    await pushHistory([frame(10), frame(11)]);
    const afterSecond = paperText();
    expect(afterSecond).not.toBe(afterFirst);
    expect(afterSecond.split('HK').length - 1).toBe(2);
  });

  it('CLEAR tears off the roll and PRINT PDF re-disables (W59: CLEAR was a no-op)', async () => {
    // W59 REGRESSION. The CLEAR handler called `ringRef.current?.clear()` — the
    // optional chain swallowed the null handle, so the button silently did
    // nothing and the PRINT button stayed enabled over a stale roll.
    seed([frame(20)]);
    render(<TeletypeWindow />);
    expect(paperText()).toContain('HK');

    const printBtn = screen.getByTestId('tty-print');
    expect(printBtn.hasAttribute('disabled')).toBe(false);

    await clickAndFlush('tty-clear');

    expect(paperText()).toBe('');
    expect(paper().textContent).toContain('Waiting for the first telemetry frame.');
    expect(printBtn.hasAttribute('disabled')).toBe(true);
  });

  it('prints an alarm RAISE once and its CLEAR once (delta against the printed baseline)', async () => {
    // The RAISE/CLEAR diff is the other thing the roll exists for.
    //
    // The real store commits state, alarms AND the 1 Hz history frame together
    // (twinStore.ts: `this.commit({ state, alarms, history })`), and this
    // window subscribes to a 1 Hz frame-time signature — so an alarm delta
    // always reaches the roll riding the frame that carries it. Seeding the two
    // in separate commits here would model a store that does not exist.
    seed([frame(30)]);
    H.twinStore.setAlarms([alarm()]);
    render(<TeletypeWindow />);
    expect(paperText()).toContain('RAISED');

    // Same commit as the new frame: raised alarm goes cleared.
    await act(async () => {
      H.twinStore.setAlarms([alarm({ cleared: true })]);
      H.twinStore.setHistory([frame(30), frame(31)]);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    const afterClear = paperText();
    expect(afterClear).toContain('CLEARED');
    // The RAISE must not be reprinted alongside its own CLEAR.
    expect(afterClear.split('RAISED').length - 1).toBe(1);
  });

  it('PAUSE freezes the paper and RESUME prints the backlog it missed', async () => {
    seed([frame(40)]);
    render(<TeletypeWindow />);
    const beforePause = paperText();
    expect(beforePause).toContain('T+000:00:40');

    await clickAndFlush('tty-pause');
    expect(screen.getByTestId('tty-pause').getAttribute('aria-pressed')).toBe('true');

    await pushHistory([frame(40), frame(41), frame(42)]);
    // Frozen: the roll must not have moved.
    expect(paperText()).toBe(beforePause);

    await clickAndFlush('tty-pause');
    const afterResume = paperText();
    expect(afterResume).not.toBe(beforePause);
    expect(afterResume).toContain('T+000:00:42');
  });
});

describe('TeletypeWindow PRINT PDF', () => {
  it('hands the exporter exactly the lines printed on the paper', async () => {
    // The hardcopy is the operator's OFF-MCC record. If the exporter received
    // anything other than the visible roll — a stale array, the raw feed, a
    // different slice — the PDF would disagree with the screen it was printed
    // from, which is the one thing a debrief hardcopy must never do.
    seed([frame(50)]);
    render(<TeletypeWindow position="TTC" />);
    await pushHistory([frame(50), frame(51)]);

    const onPaper = paperText();
    expect(onPaper.split('HK').length - 1).toBe(2);

    await act(async () => {
      screen.getByTestId('tty-print').click();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(PDF.buildPdf).toHaveBeenCalledTimes(1);
    const [exported, meta] = PDF.buildPdf.mock.calls[0] as unknown as [
      string[],
      { position: string; tMs: number },
    ];
    // Same order, same content, no extra and no missing lines.
    expect(exported).toEqual(onPaper.split('\n'));
    expect(exported.join('\n')).toBe(onPaper);
    expect(meta.position).toBe('TTC');
    expect(meta.tMs).toBe(BASE_STAMP);
    expect(toast.calls).toEqual([
      { message: `TTY hardcopy PDF saved (${exported.length} lines).`, variant: 'success' },
    ]);
  });

  it('refuses to print an empty roll', async () => {
    // The button is disabled, and the handler guards independently — a
    // programmatic click on a stale node must not emit a blank hardcopy.
    render(<TeletypeWindow />);

    await act(async () => {
      screen.getByTestId('tty-print').click();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(PDF.buildPdf).not.toHaveBeenCalled();
  });

  it('reports an export failure and re-enables the button (no stuck PRINTING…)', async () => {
    // A throw inside the lazy jsPDF import (offline, blocked module) must not
    // leave the panel latched on "PRINTING…" forever — the operator would have
    // no way to retry the hardcopy.
    seed([frame(60)]);
    render(<TeletypeWindow />);
    PDF.buildPdf.mockRejectedValueOnce(new Error('jspdf chunk failed to load'));

    await act(async () => {
      screen.getByTestId('tty-print').click();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(toast.calls).toHaveLength(1);
    expect(toast.calls[0].variant).toBe('error');
    expect(toast.calls[0].message).toContain('TTY PDF export failed');
    expect(screen.getByTestId('tty-print').textContent).toBe('Print PDF');
    expect(screen.getByTestId('tty-print').hasAttribute('disabled')).toBe(false);
  });

  it('re-enables PRINT after a successful export', async () => {
    seed([frame(70)]);
    render(<TeletypeWindow />);

    await act(async () => {
      screen.getByTestId('tty-print').click();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(screen.getByTestId('tty-print').textContent).toBe('Print PDF');
    expect(screen.getByTestId('tty-print').hasAttribute('disabled')).toBe(false);
  });
});
