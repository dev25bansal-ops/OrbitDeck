/**
 * MissionTimeline.component.test.tsx — renders the component itself.
 *
 * WHY THIS FILE EXISTS: `MissionTimeline.test.ts` is a 27 KB suite that reads
 * like a component test and is not one. It imports `describe/it/expect` from
 * vitest and pulls in `type GroundTrackSample` plus 25 symbols — every one of
 * them from `./timelineMath`. It never imports the component:
 *
 *     import { describe, it, expect } from 'vitest';
 *     import type { GroundTrackSample } from '../../utils/passLut';
 *     import { …25 names… } from './timelineMath';
 *
 * That is consistent with the 0 % coverage reported for `MissionTimeline.tsx`
 * in the CI coverage gate. It is NOT an inadequacy in the maths — 40 kB of
 * `timelineMath.test.ts` is a serious suite — it is that the component's own
 * React surface (the ~10 s track memo, the hold-marker subscription, the click
 * to-seek path, the debounced flash chip, the ResizeObserver) has never been
 * executed. This file closes the first half of that gap.
 *
 * SCOPE NOTE: this suite pins ONE correctness defect (F2) and the surrounding
 * mount/cleanup contract. It is not a replacement for the maths suite.
 *
 * The twin store, the mission clock and the JSON campaign are MOCKED. A real
 * twin boots a WASM worker; a real clock installs a 1 Hz interval. Both would
 * make this suite a leak detector for code it is not testing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// ── the twin store ───────────────────────────────────────────────────────────
// `useTwinSlice` is mocked, NOT the store: the hook is a
// useSyncExternalStore wrapper, so mocking it is the honest seam and leaves
// the component's real memo/dependency code in the execution path.

/** Every slice MissionTimeline asks for, resolved off this record. */
type Slices = {
  state: Record<string, unknown>;
  history: unknown[];
  alarms: unknown[];
};
let slices: Slices;
let stateKey: string;

vi.mock('../../state/twinStoreHooks', () => ({
  useTwinSlice: (select: (s: Slices) => unknown): unknown => select(slices),
  useTwinTicker: (): void => {},
}));

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    getSnapshot: (): { history: unknown[] } => ({ history: slices.history }),
    setIsLive: (): void => {},
    handleSeek: (): void => {},
  },
}));

// ── the mission clock ────────────────────────────────────────────────────────
const CLOCK = {
  phase: 'ASCENT',
  running: true,
  epochMs: 1_700_000_000_000,
  liftoffAtMs: 1_700_000_000_000,
  metSeconds: 600,
  tMinusSeconds: null,
  liftoffReached: true,
};
vi.mock('../../hooks/useMissionClock', () => ({ useMissionClock: (): unknown => CLOCK }));

// ── the shared hold coordinator ──────────────────────────────────────────────
// The snapshot MUST be referentially stable: `useSyncExternalStore` compares
// it by identity and a fresh object per call is an infinite render loop (a
// lesson learned the hard way — the first run of this file hit "Maximum update
// depth exceeded" for exactly this reason).
vi.mock('./launchSequence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./launchSequence')>();
  const SNAP = { released: new Set<string>(), ackId: null as string | null };
  return {
    ...actual,
    holdCoordinator: {
      subscribe: (): (() => void) => () => {},
      getSnapshot: () => SNAP,
    },
  };
});

// ── jsdom gaps ───────────────────────────────────────────────────────────────
beforeEach(() => {
  // jsdom layout reports clientWidth 0, so the timeline now starts UNMEASURED
  // and paints no SVG until its measure effect reads a width (polish pass:
  // the old 720px seed overflowed narrow tiles on first paint). Stub a
  // width on HTMLElement so the effect can measure — the same pattern the
  // StripChart/TrendRecorder suites use for their canvases.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return 800; },
  });
  slices = { state: {}, history: [], alarms: [] };
  stateKey = 'cold';
  // jsdom has no ResizeObserver. The component's own effect guards on
  // `typeof ResizeObserver === 'undefined'`, so leaving it undefined exercises
  // that guard rather than a stub.
  vi.stubGlobal('ResizeObserver', undefined);
  vi.stubGlobal('IntersectionObserver', undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * F2 — `state.spacecraftModel.id` is read INSIDE the dependency array of the
 * 10 s track memo, i.e. by React while evaluating `[memoKey,
 * state.spacecraftModel.id]`, which happens BEFORE the memo body runs. A COLD
 * twin can commit a frame before its spacecraft model exists, and the
 * unguarded property read throws — taking the whole strip down rather than
 * letting `deriveTrackSamples` reach its own honest no-track face.
 *
 * THE SAME FIX ALREADY SHIPPED TWICE in this folder, which is what makes the
 * unguarded read here a drift rather than a deliberate choice:
 *   - MccWorkspace.tsx:119        `[trackMemoKey, trackState.spacecraftModel?.id]`
 *   - panelRegistry.ts:154        `const modelId = state.spacecraftModel?.id;`
 * VideoWall.tsx:50 and ConsoleLayout.tsx:300 carry the same unguarded read
 * (pinned by the sibling `mccReactHygiene.test.tsx` F2 scan).
 */
describe('F2 — a COLD twin frame (no spacecraftModel yet) must not crash the strip', () => {
  it('SCAN SELF-TEST: the fixture really is cold (a non-null model would pass vacuously)', () => {
    expect(stateKey).toBe('cold');
    expect(slices.state).not.toHaveProperty('spacecraftModel');
    expect((slices.state as { spacecraftModel?: unknown }).spacecraftModel).toBeUndefined();
  });

  it('REGRESSION GUARD: rendering with an undefined spacecraftModel', async () => {
    const { MissionTimeline } = await import('./MissionTimeline');
    // A cold twin: no spacecraftModel, no altitude, mission time 0. This is the
    // state the store can commit before the model is attached.
    slices.state = {
      timestamp: 1_700_000_000_000,
      missionTimeSeconds: 0,
      altitudeKm: 0,
      latitudeDeg: 0,
      longitudeDeg: 0,
      spacecraftModel: undefined,
    };
    let renderError: unknown = null;
    try {
      render(<MissionTimeline />);
    } catch (e) {
      renderError = e;
    }
    expect(
      renderError,
      'F2: MissionTimeline threw on a COLD twin frame (`state.spacecraftModel` is undefined). The read sits in the memo DEPENDENCY ARRAY, so it throws before deriveTrackSamples can reach its own honest no-track face — the whole docked timeline Gantt disappears. Fix: `[memoKey, state.spacecraftModel?.id]`, matching MccWorkspace.tsx:119 and panelRegistry.ts:154.',
    ).toBeNull();
    expect(screen.queryByTestId('mission-timeline')).not.toBeNull();
  });

  it('a WARM twin with a real model still renders (guards the fix against over-correcting to "always undefined")', async () => {
    const { MissionTimeline } = await import('./MissionTimeline');
    slices.state = {
      timestamp: 1_700_000_600_000,
      missionTimeSeconds: 600,
      altitudeKm: 550,
      latitudeDeg: 12,
      longitudeDeg: 34,
      spacecraftModel: { id: 'pslv-c59' },
    };
    render(<MissionTimeline />);
    expect(screen.queryByTestId('mission-timeline')).not.toBeNull();
    expect(screen.queryByTestId('timeline-svg')).not.toBeNull();
  });
});

describe('mount/cleanup contract (no leaked observers, timers or flash chips)', () => {
  it('gap #1: the sr-only seek announcer is persistent from first paint and empty before any seek', async () => {
    const { MissionTimeline } = await import('./MissionTimeline');
    slices.state = {
      timestamp: 1_700_000_600_000,
      missionTimeSeconds: 600,
      altitudeKm: 550,
      spacecraftModel: { id: 'pslv-c59' },
    };
    render(<MissionTimeline />);
    // Persistent (never conditionally mounted) so AT registers the region
    // before the first seek mutates it — the gap #6 lesson applied to #1's
    // house pattern.
    const announcer = screen.getByTestId('timeline-seek-announcer');
    expect(announcer.getAttribute('role')).toBe('status');
    expect(announcer.textContent).toBe('');
    expect(screen.queryByTestId('timeline-seek-flash')).toBeNull();
  });

  it('registers and disconnects a ResizeObserver when one exists, and survives without one', async () => {
    const { MissionTimeline } = await import('./MissionTimeline');
    const observe = vi.fn();
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      private cb: ResizeObserverCallback;
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
      _useCb = (): ResizeObserverCallback => this.cb;
    }
    slices.state = {
      timestamp: 1_700_000_600_000,
      missionTimeSeconds: 600,
      altitudeKm: 550,
      spacecraftModel: { id: 'pslv-c59' },
    };
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { unmount } = render(<MissionTimeline />);
    expect(observe, 'the strip never observed its own wrapper').toHaveBeenCalledTimes(1);
    unmount();
    expect(disconnect, 'RESIZEOBSERVER LEAK: the strip did not disconnect on unmount').toHaveBeenCalledTimes(1);

    cleanup();
    vi.stubGlobal('ResizeObserver', undefined);
    expect(() => render(<MissionTimeline />), 'the strip must survive a jsdom with no ResizeObserver').not.toThrow();
  });

  it('the seek-flash timer is cleared on unmount (no setState after unmount)', async () => {
    const { MissionTimeline } = await import('./MissionTimeline');
    vi.useFakeTimers();
    try {
      slices.state = {
        timestamp: 1_700_000_600_000,
        missionTimeSeconds: 600,
        altitudeKm: 550,
        spacecraftModel: { id: 'pslv-c59' },
      };
      const { unmount } = render(<MissionTimeline />);
      // A click past the gutter resolves to OUT_OF_BUFFER and still raises the
      // flash chip, which arms the 1800 ms clearTimeout.
      const svg = screen.getByTestId('timeline-svg');
      const seen: unknown[] = [];
      const onError = (e: ErrorEvent): void => {
        seen.push(e.error ?? e.message);
      };
      window.addEventListener('error', onError);
      act(() => {
        svg.dispatchEvent(
          new MouseEvent('click', { bubbles: true, clientX: 400, clientY: 40 }),
        );
      });
      window.removeEventListener('error', onError);
      expect(
        screen.queryByTestId('timeline-seek-flash'),
        'the click never raised a flash chip, so the timer path was not exercised',
      ).not.toBeNull();
      // WCAG gap #1: the same discrete seek must mirror into the persistent
      // sr-only announcer, and the visual chip must be aria-hidden so AT
      // hears it exactly once (through the announcer, not the chip).
      const announcer = screen.getByTestId('timeline-seek-announcer');
      expect(announcer.getAttribute('role')).toBe('status');
      expect(announcer.getAttribute('aria-live')).toBe('polite');
      expect(announcer.className).toContain('sr-only');
      expect(announcer.textContent).toContain(
        (screen.getByTestId('timeline-seek-flash').textContent ?? '').trim(),
      );
      expect(screen.getByTestId('timeline-seek-flash').getAttribute('aria-hidden')).toBe('true');
      // Unmount mid-flash, then let the timer fire. A leaked timeout would
      // call setState on an unmounted tree.
      unmount();
      expect(() => {
        act(() => {
          vi.advanceTimersByTime(5000);
        });
      }, 'the flash-chip timer survived unmount').not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});