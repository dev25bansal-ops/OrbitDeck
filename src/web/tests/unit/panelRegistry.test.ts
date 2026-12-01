/**
 * D07 (test depth): unit suite for the MCC panel registry
 * (`src/web/src/components/mcc/panelRegistry.ts`).
 *
 * The registry is the catalogue the MCC window manager docks into a window:
 * one `PanelDef` per panel id (title, default open size, min resize size and a
 * React.lazy-friendly async `load()`), plus the `getPanelComponent` lookup
 * (per-id lazy memoization + the A01 m2 prototype-chain / malformed-entry
 * guards) and the m9 active-console-position store that `telemetry-strips`
 * resolves its roster against at render time.
 *
 * NOTE: the module does NOT expose `getPanelById` / `getPanelsForConsole`
 * helpers — its public surface is `PANEL_REGISTRY`, `getPanelComponent`,
 * `setActiveConsolePosition` / `getActiveConsolePosition`. Those are the real
 * equivalents exercised here. Console-slot↔panel assignment lives in
 * `consolePositions.ts` (already covered by its own colocated suite); this
 * file only asserts the registry's integration with it (the active position is
 * a real console id).
 *
 * Importing `panelRegistry` is lightweight: the panel bodies are reached only
 * inside `load()` closures, so none of the heavy MCC components are pulled in
 * at module-eval time and `lazy()` never invokes `load()` eagerly.
 *
 * D-39 (this wave): the `telemetry-strips` body is rendered through two
 * stubbed boundaries — `StackedStripPanel` (records the channels it receives as
 * data attributes) and the lead-owned `twinStore` (a hand-driven pub/sub
 * double serving a 1 Hz history) — so the suite measures exactly what the
 * registry owns: active console position → channel roster →
 * CHANNEL_EXTRACTORS over the twin history → per-channel samples. The channel
 * catalog, its extractors, `panelSampling` and `useTwinSlice` itself are the
 * REAL modules.
 *
 * K5-14: the stub boundary used to be `twinStoreHooks` ITSELF, which silently
 * discarded the slice hook's second (`signature`) argument — so the selector
 * layer never executed and this file stayed green with it broken. The double
 * is now one layer down, at the store, and the D-39 case set drives real
 * commits through it (see the K5-14 describe at the foot of the file).
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { StripChannel } from '../../src/components/mcc/StackedStripPanel';
import {
  PANEL_REGISTRY,
  getPanelComponent,
  getActiveConsolePosition,
  setActiveConsolePosition,
  type PanelDef,
} from '../../src/components/mcc/panelRegistry';
import {
  CONSOLE_POSITIONS,
  getConsolePosition,
} from '../../src/components/mcc/consolePositions';
import { loadRecording, clearRecording } from '../../src/state/recordingStore';
import { parseTelemetryCsv } from '../../src/data/telemetryRecording';

// ── telemetry-strips seams (hoisted: used by the vi.mock factories below) ────

/** One twin history frame — only the fields the exercised extractors read. */
interface FakeFrameState {
  timestamp: number;
  globalHealth: number;
  altitudeKm: number;
  velocityKmS: number;
  spaceWeather: { kpIndex: number };
  battery: {
    busVoltageV: number;
    stateOfChargePct: number;
    totalCurrentAmps: number;
    netPowerWatts: number;
    cells: { id: number; temperatureC: number }[];
  };
  solarArrays: { panel: string; currentAmps: number }[];
  thermalNodes: { temperatureC: number }[];
}
interface FakeFrame {
  state: FakeFrameState;
}

const makeFrame = (timestamp: number): FakeFrame => ({
  state: {
    timestamp,
    globalHealth: 92,
    altitudeKm: 550,
    velocityKmS: 7.58,
    spaceWeather: { kpIndex: 2.4 },
    battery: {
      busVoltageV: 28.1,
      stateOfChargePct: 74,
      totalCurrentAmps: 6.2,
      netPowerWatts: 84,
      cells: [
        { id: 1, temperatureC: 22.5 },
        { id: 2, temperatureC: 24.1 },
      ],
    },
    solarArrays: [
      { panel: 'Port', currentAmps: 5.4 },
      { panel: 'Starboard', currentAmps: 5.1 },
    ],
    thermalNodes: [{ temperatureC: 20.8 }],
  },
});

/**
 * K5-14: the STORE is the seam here (it is lead-owned and drags the whole twin
 * transport in), not the slice hook. `useTwinSlice` is REAL for every case in
 * this file — its signature cache, its getSnapshot identity stability and the
 * F2 frame coalescing all execute over the double below. The previous double
 * stubbed `twinStoreHooks` itself and silently dropped the hook's second
 * (`signature`) argument, so that whole layer never ran and a green file
 * proved nothing about it. Same seam shape MasterAlarmPanel.test.tsx uses.
 */
const h = vi.hoisted(() => ({
  history: [] as FakeFrame[],
  listeners: [] as Array<() => void>,
}));

vi.mock('../../src/state/twinStore', () => ({
  twinStore: {
    getSnapshot: (): { history: FakeFrame[] } => ({ history: h.history }),
    subscribe: (listener: () => void): (() => void) => {
      h.listeners.push(listener);
      return () => {
        h.listeners = h.listeners.filter((l) => l !== listener);
      };
    },
  },
}));

/** Commit, THEN notify — the real store's ingest contract, in that order. */
function commitHistory(next: FakeFrame[]): void {
  h.history = next;
  for (const listener of [...h.listeners]) listener();
}

/**
 * The real slice hook folds store notifications into ONE requestAnimationFrame
 * pass (F2). jsdom's rAF is timer-driven, so it is stubbed to fire on a
 * microtask — the trick twinStoreHooks.test.ts / MasterAlarmPanel.test.tsx
 * already use — and the commit is awaited inside act() so exactly one flush
 * lands per write.
 */
async function commitAndFlush(next: FakeFrame[]): Promise<void> {
  await act(async () => {
    commitHistory(next);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

vi.mock('../../src/components/mcc/StackedStripPanel', () => ({
  StackedStripPanel: (props: { subsystem: string; channels: StripChannel[] }) =>
    createElement('div', {
      'data-testid': 'registry-strips',
      'data-subsystem': props.subsystem,
      'data-channels': props.channels.map((c) => c.id).join(','),
      'data-points': props.channels.map((c) => c.samples.length).join(','),
      // Last sample value per channel: counts alone cannot tell a fresh trace
      // from a re-derived identical one, which is exactly what K5-14 must see.
      'data-values': props.channels
        .map((c) => (c.samples.length > 0 ? String(c.samples[c.samples.length - 1].value) : '-'))
        .join(','),
    }),
}));

/** Mount the window body the registry builds inside its lazy boundary. */
async function renderTelemetryStrips(): Promise<{
  subsystem: string | null;
  channels: string[];
  points: number[];
  values: string[];
}> {
  const { default: Body } = await PANEL_REGISTRY['telemetry-strips'].load();
  render(createElement(Body));
  const el = screen.getByTestId('registry-strips');
  return {
    subsystem: el.getAttribute('data-subsystem'),
    channels: (el.getAttribute('data-channels') ?? '').split(','),
    points: (el.getAttribute('data-points') ?? '').split(',').map(Number),
    values: (el.getAttribute('data-values') ?? '').split(','),
  };
}

/** Pristine module default, captured at import time before any test mutates it. */
const INITIAL_CONSOLE = getActiveConsolePosition();

/** The exact set of panel ids the registry ships today. */
const EXPECTED_PANEL_IDS = [
  'master-alarm',
  'sequencer',
  'poll',
  'voice-loop',
  'ground-wall',
  'command-console',
  'telemetry-strips',
  'mission-timeline',
  'trend-recorder',
  'teletype',
];

const panelIds = Object.keys(PANEL_REGISTRY);

// ── registry completeness ──────────────────────────────────────────────────

describe('PANEL_REGISTRY — entry completeness', () => {
  it('ships exactly the expected set of panel ids', () => {
    expect([...panelIds].sort()).toEqual([...EXPECTED_PANEL_IDS].sort());
  });

  it('every entry carries a non-empty title, positive size and a load function', () => {
    expect(panelIds.length).toBeGreaterThan(0);
    for (const id of panelIds) {
      const def: PanelDef = PANEL_REGISTRY[id];
      expect(typeof def.title, `${id}.title type`).toBe('string');
      expect(def.title.trim().length, `${id}.title non-empty`).toBeGreaterThan(0);
      expect(Number.isInteger(def.size.w), `${id}.size.w`).toBe(true);
      expect(Number.isInteger(def.size.h), `${id}.size.h`).toBe(true);
      expect(def.size.w, `${id}.size.w > 0`).toBeGreaterThan(0);
      expect(def.size.h, `${id}.size.h > 0`).toBeGreaterThan(0);
      expect(typeof def.load, `${id}.load is a function`).toBe('function');
    }
  });

  it('every optional minSize fits inside the default open size', () => {
    for (const id of panelIds) {
      const def = PANEL_REGISTRY[id];
      if (def.minSize) {
        expect(def.minSize.w, `${id}.minSize.w <= size.w`).toBeLessThanOrEqual(def.size.w);
        expect(def.minSize.h, `${id}.minSize.h <= size.h`).toBeLessThanOrEqual(def.size.h);
        expect(def.minSize.w, `${id}.minSize.w > 0`).toBeGreaterThan(0);
        expect(def.minSize.h, `${id}.minSize.h > 0`).toBeGreaterThan(0);
      }
    }
  });

  it('every panel declares a min resize size (window chrome relies on it)', () => {
    for (const id of panelIds) {
      expect(PANEL_REGISTRY[id].minSize, `${id} has minSize`).toBeDefined();
    }
  });
});

// ── uniqueness ───────────────────────────────────────────────────────────────

describe('PANEL_REGISTRY — uniqueness', () => {
  it('panel ids are unique and in kebab/lowercase form', () => {
    expect(new Set(panelIds).size).toBe(panelIds.length);
    for (const id of panelIds) {
      expect(id, id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it('no two panels share the same title', () => {
    const titles = panelIds.map((id) => PANEL_REGISTRY[id].title);
    expect(new Set(titles).size).toBe(titles.length);
  });
});

// ── lookup + caching ─────────────────────────────────────────────────────────

describe('getPanelComponent — lookup, memoization and guards', () => {
  it('returns a lazy component for every registered id', () => {
    for (const id of panelIds) {
      const comp = getPanelComponent(id);
      expect(comp, `${id} resolves`).not.toBeNull();
      expect(typeof comp, `${id} is an object`).toBe('object');
      // React.lazy exotic marker — proves it is a lazy component, not a raw def.
      expect(comp!.$$typeof, `${id} is a lazy exotic`).toBeDefined();
    }
  });

  it('memoizes per id: repeated calls return the identical instance', () => {
    const a = getPanelComponent('master-alarm');
    const b = getPanelComponent('master-alarm');
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it('gives distinct ids distinct component instances', () => {
    const poll = getPanelComponent('poll');
    const voice = getPanelComponent('voice-loop');
    expect(poll).not.toBeNull();
    expect(voice).not.toBeNull();
    expect(poll).not.toBe(voice);
  });

  it('returns null for unknown, empty and case-mismatched ids', () => {
    expect(getPanelComponent('no-such-panel')).toBeNull();
    expect(getPanelComponent('')).toBeNull();
    // Registry keys are lowercase; the lookup is exact/case-sensitive.
    expect(getPanelComponent('MASTER-ALARM')).toBeNull();
  });

  it('returns null for Object.prototype keys (A01 m2 prototype-chain guard)', () => {
    for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      // These read truthy off the prototype chain but are NOT own registry keys
      // (exactly the condition the m2 hasOwnProperty guard rejects).
      expect(Object.prototype.hasOwnProperty.call(PANEL_REGISTRY, key), key).toBe(false);
      expect(getPanelComponent(key), key).toBeNull();
    }
  });

  it('returns null for a malformed own entry whose load is missing or not a function', () => {
    const missingLoad = '__test_missing_load__';
    const badLoad = '__test_bad_load__';
    const reg = PANEL_REGISTRY as Record<string, Partial<PanelDef>>;
    reg[missingLoad] = { title: 'BAD', size: { w: 10, h: 10 } };
    reg[badLoad] = { title: 'BAD2', size: { w: 10, h: 10 }, load: 'not-a-function' as unknown as PanelDef['load'] };
    try {
      expect(getPanelComponent(missingLoad)).toBeNull();
      expect(getPanelComponent(badLoad)).toBeNull();
    } finally {
      delete reg[missingLoad];
      delete reg[badLoad];
    }
    // Registry restored to its shipped shape.
    expect(panelIds.every((id) => id in PANEL_REGISTRY)).toBe(true);
    expect(getPanelComponent(missingLoad)).toBeNull();
  });
});

// ── active console position (m9) ─────────────────────────────────────────────

describe('active console position (m9)', () => {
  beforeEach(() => {
    setActiveConsolePosition('FLIGHT');
  });

  it('defaults to FLIGHT on module load', () => {
    expect(INITIAL_CONSOLE).toBe('FLIGHT');
  });

  it('normalizes a valid position to uppercase', () => {
    setActiveConsolePosition('gnc');
    expect(getActiveConsolePosition()).toBe('GNC');
    setActiveConsolePosition('eps');
    expect(getActiveConsolePosition()).toBe('EPS');
  });

  it('ignores empty, whitespace-only and non-string inputs (keeps previous)', () => {
    setActiveConsolePosition('TTC');
    expect(getActiveConsolePosition()).toBe('TTC');
    setActiveConsolePosition('');
    expect(getActiveConsolePosition()).toBe('TTC');
    setActiveConsolePosition('   ');
    expect(getActiveConsolePosition()).toBe('TTC');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setActiveConsolePosition(undefined as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setActiveConsolePosition(42 as any);
    expect(getActiveConsolePosition()).toBe('TTC');
  });

  it('accepts every real console position id and round-trips through the getter', () => {
    for (const pos of CONSOLE_POSITIONS) {
      setActiveConsolePosition(pos.id.toLowerCase());
      expect(getActiveConsolePosition()).toBe(pos.id);
      // The stored value is always an uppercase string.
      expect(getActiveConsolePosition()).toBe(getActiveConsolePosition().toUpperCase());
    }
  });
});

// ── registry ↔ console integration ───────────────────────────────────────────

describe('registry ↔ console integration', () => {
  it('the default active console is a real console position with docked panels', () => {
    const pos = getConsolePosition(INITIAL_CONSOLE);
    expect(pos, `${INITIAL_CONSOLE} is a real console`).toBeDefined();
    expect(pos!.panels.length, `${INITIAL_CONSOLE} has panels`).toBeGreaterThan(0);
  });

  it('every console id the registry can hold resolves to a console position', () => {
    for (const pos of CONSOLE_POSITIONS) {
      setActiveConsolePosition(pos.id);
      expect(getConsolePosition(getActiveConsolePosition())?.id).toBe(pos.id);
    }
    setActiveConsolePosition('FLIGHT');
  });
});

// ── D-39: telemetry-strips live samples ─────────────────────────────────────

describe('telemetry-strips — live channel samples (D-39)', () => {
  beforeEach(() => {
    h.history = [];
    h.listeners = [];
  });
  afterEach(() => {
    cleanup();
    h.listeners = [];
    setActiveConsolePosition('FLIGHT');
  });

  it('every docked strip channel carries samples from the twin history', async () => {
    h.history = [makeFrame(1_000), makeFrame(2_000), makeFrame(3_000)];
    setActiveConsolePosition('EPS');
    const strips = await renderTelemetryStrips();
    expect(strips.subsystem).toBe('EPS');
    expect(strips.channels).toEqual([
      'eps-bus-v',
      'eps-soc',
      'eps-load-i',
      'eps-batt-t',
      'eps-batt-t2',
      'eps-sa-cur-p',
      'eps-sa-cur-s',
      'eps-net-p',
    ]);
    // The shipped defect: this window was frozen at 0 samples for every channel.
    expect(strips.points).toEqual([3, 3, 3, 3, 3, 3, 3, 3]);
  });

  it('keeps channels the twin does not telemeter honest (0 samples, not fabricated)', async () => {
    h.history = [makeFrame(1_000), makeFrame(2_000)];
    setActiveConsolePosition('SCIENCE');
    const strips = await renderTelemetryStrips();
    expect(strips.channels).toEqual([
      'sci-bay-temp',
      'sci-cam-current',
      'sci-data-rate',
      'sci-nadir-error',
    ]);
    expect(strips.points).toEqual([2, 0, 0, 0]);
  });

  it('renders an empty strip bank with no history frames instead of throwing', async () => {
    setActiveConsolePosition('FLIGHT');
    const strips = await renderTelemetryStrips();
    expect(strips.channels).toEqual(['flt-health', 'flt-alt', 'flt-vel', 'flt-kp']);
    expect(strips.points).toEqual([0, 0, 0, 0]);
  });

  it('falls back to the FLIGHT roster for an unknown console id', async () => {
    h.history = [makeFrame(1_000)];
    setActiveConsolePosition('NOT-A-POSITION');
    const strips = await renderTelemetryStrips();
    // The header label keeps the requested id; only the roster falls back.
    expect(strips.subsystem).toBe('NOT-A-POSITION');
    expect(strips.channels).toEqual(['flt-health', 'flt-alt', 'flt-vel', 'flt-kp']);
    expect(strips.points).toEqual([1, 1, 1, 1]);
  });

  it('switches an already-mounted strip bank when the active console changes', async () => {
    h.history = [makeFrame(1_000)];
    const first = await renderTelemetryStrips();
    expect(first.subsystem).toBe('FLIGHT');

    act(() => setActiveConsolePosition('EPS'));

    const el = screen.getByTestId('registry-strips');
    expect(el.getAttribute('data-subsystem')).toBe('EPS');
    expect(el.getAttribute('data-channels')).toBe(
      'eps-bus-v,eps-soc,eps-load-i,eps-batt-t,eps-batt-t2,eps-sa-cur-p,eps-sa-cur-s,eps-net-p',
    );
  });

  it('recomputes the floating strip bank when a recording loads (G3 revision dep)', async () => {
    // THE DEFECT THIS PINS: the floating-window strips memoised only on
    // [posId, history] — neither changes when a recording loads — so the memo
    // never re-ran and the floating bank could never repaint for the new source
    // (whereas the DOCKED ConsoleLayout StripTile already keys on the recording
    // revision). The fix adds getRecordingRevision() to the deps, exactly as
    // ConsoleLayout does. This test drives the RECOMPUTE, which is what the
    // registry owns; it does not assert the recorded values themselves, because
    // rendering a recording is `samplesForChannel`'s job (a separate module with
    // its own tests) — here we only prove the memo is no longer frozen.
    h.history = [makeFrame(1_000)];
    setActiveConsolePosition('EPS');
    await renderTelemetryStrips();

    // Spy on the derivation the memo runs. A frozen memo calls it 0 more times.
    const sampling = await import('../../src/components/mcc/panelSampling');
    const spy = vi.spyOn(sampling, 'buildPanelChannels');
    spy.mockClear();

    const parsed = parseTelemetryCsv('time,eps-bus-v,eps-soc\n0,28.1,80\n1,28.0,79\n');
    if (!parsed.ok) throw new Error('fixture failed');
    await act(async () => {
      loadRecording(parsed.recording);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    // The memo re-ran for the load, and again for the clear below.
    expect(spy).toHaveBeenCalled();

    await act(async () => {
      clearRecording();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    spy.mockRestore();
  });
});

// ── K5-14: the REAL useTwinSlice selector layer over a store double ──────────
//
// The three cases below are the ones the twinStoreHooks stub made impossible.
// Each mounts the registry's telemetry-strips body and then drives a store
// COMMIT; only the real hook subscribes, so only the real hook can repaint.
describe('telemetry-strips — real useTwinSlice over a twinStore commit (K5-14)', () => {
  const el = (): HTMLElement => screen.getByTestId('registry-strips');

  beforeEach(() => {
    h.history = [];
    h.listeners = [];
    // jsdom's rAF is timer-driven; fire it on a microtask so one commit lands
    // exactly one flush (same trick MasterAlarmPanel.test.tsx uses).
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      queueMicrotask(() => cb(0));
      return 1;
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    h.listeners = [];
    setActiveConsolePosition('FLIGHT');
    vi.restoreAllMocks();
  });

  it('repaints every docked channel when the store commits a newer frame', async () => {
    h.history = [makeFrame(1_000), makeFrame(2_000)];
    setActiveConsolePosition('FLIGHT');
    await renderTelemetryStrips();
    expect(el().getAttribute('data-points')).toBe('2,2,2,2');

    await commitAndFlush([makeFrame(1_000), makeFrame(2_000), makeFrame(3_000)]);

    expect(el().getAttribute('data-points')).toBe('3,3,3,3');
    expect(el().getAttribute('data-values')).toBe('92,550,7.58,2.4');
  });

  it('keeps the cached slice when a commit carries the SAME signature', async () => {
    h.history = [makeFrame(1_000), makeFrame(2_000)];
    setActiveConsolePosition('FLIGHT');
    await renderTelemetryStrips();
    expect(el().getAttribute('data-values')).toBe('92,550,7.58,2.4');

    // Same length AND same newest timestamp => the hook's signature
    // (`len|newestTimestamp`) is unchanged, so the hook MUST return its cached
    // array. The tampered 999 km frame must NOT reach the DOM.
    const tampered = makeFrame(2_000);
    tampered.state.altitudeKm = 999;
    await commitAndFlush([makeFrame(1_000), tampered]);

    expect(el().getAttribute('data-values')).toBe('92,550,7.58,2.4');
  });

  it('drops the cache as soon as the signature moves (same length, newer frame)', async () => {
    h.history = [makeFrame(1_000), makeFrame(2_000)];
    setActiveConsolePosition('FLIGHT');
    await renderTelemetryStrips();
    expect(el().getAttribute('data-values')).toBe('92,550,7.58,2.4');

    // Control for the case above: identical content, one newer timestamp. The
    // signature moves, so the cache MUST drop and the 999 km frame must paint.
    const newer = makeFrame(2_500);
    newer.state.altitudeKm = 999;
    await commitAndFlush([makeFrame(1_000), newer]);

    expect(el().getAttribute('data-values')).toBe('92,999,7.58,2.4');
  });
});
