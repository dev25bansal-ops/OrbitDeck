/**
 * NEW-TSH-1 (audit 2026-10-31) — getSnapshot purity, stable snapshot identity,
 * and race-safe cache refresh for the twinStore slice hooks.
 *
 * WHAT IS REAL: the genuine `twinStore` module singleton (same harness as the
 * useSatelliteState K2-09 suite). The ticker stays stopped; window commits are
 * injected via `overrideState` / `setActiveScenario` / `setAarRecord` so the
 * commit and notification counts are exact.
 *
 * THE DEFECT (pre-fix twinStoreHooks.ts ~:112-120 and ~:311-322): `getSnapshot`
 * recomputed the slice AND wrote `cacheRef.current` inside the render phase.
 * THE FIX keeps the signature cache — it is load-bearing here: the factory
 * selector builds a fresh object per read, so a raw return changes identity on
 * every call and spins React — and moves every cache WRITE into the subscribe
 * callback: an eager refresh at subscription time (folds the documented
 * missed-update race) plus a refresh in the store-listener flush, both outside
 * render. `getSnapshot` is now a pure read.
 *
 * RED ON PRE-FIX BYTES: the purity tests (1, 3, 5) count store reads executed
 * while a probe component body is running — pre-fix ≥ 1 per render, post-fix
 * exactly 0 (mount seed excluded by re-arming the counter after mount).
 * PASS ON BOTH (behaviour preserved): premise (0), fold window (2), scenario
 * and AAR propagation (4), StrictMode (6), commit-while-unmounted (7).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

import { twinStore, type TwinSnapshot } from './twinStore';
import { useTwinSlice, useTwinScenario, useTwinAarRecord, useTwinViewerPins } from './twinStoreHooks';
import { SCENARIO_LIBRARY } from '../scenarios/scenarioLibrary';
import type { AARRecord, SatelliteState } from '../types/satellite';

/** Measurement sink for the probes. */
const probe = {
  /** True only while a probe component BODY (render phase) is executing. */
  inRender: false,
  sliceReadsInRender: 0,
  scenarioReadsInRender: 0,
  aarReadsInRender: 0,
  /** Committed probe renders (counted in an effect — one per commit). */
  renders: 0,
  /** Raw store notifications (counted by a direct twinStore.subscribe spy). */
  notifications: 0,
  /** The exact value each committed render received. */
  values: [] as unknown[],
};

function armCounters() {
// oxlint-disable-next-line react/immutability
  probe.inRender = false;
  probe.sliceReadsInRender = 0;
  probe.scenarioReadsInRender = 0;
  probe.aarReadsInRender = 0;
  probe.notifications = 0;
  probe.values = [];
}

// ── rAF under manual control (deterministic F2 flushes) ─────────────────────
const frames = new Map<number, () => void>();
let frameSeq = 0;
const flushFrames = () => {
  const pending = [...frames.entries()];
  frames.clear();
  for (const [, cb] of pending) cb();
};

// ── store-read spies (render-phase purity probes at the store seam) ─────────
const real = {
  getScenarioList: twinStore.getScenarioList,
  getAarRecord: twinStore.getAarRecord,
};

// ── probes: each reads through one of the three useSyncExternalStore sites ──
//
// W59: the `probe.inRender` flip and `probe.values.push` in each probe below
// are DELIBERATE render-phase measurements. This suite's entire subject is
// "did this selector run during render, and what value reached render N" —
// the purity tests (1, 3, 5) count store reads executed while a probe body
// is running, which is only observable if the flag is set DURING render.
// Moving these into effects would delete the measurement and invert the
// meaning of the counts. `react(immutability)` is aimed at production code
// mutating shared state so a later render disagrees with an earlier one;
// `probe` is a test-local counter buffer that nothing renders from.
// SUPPRESSED WITH REASON rather than contorted into effects.
const altSlice = (snap: TwinSnapshot) => {
  // Runs wherever getSnapshot recomputes the slice: in the render phase when
  // the impure pre-fix getSnapshot executes, outside render on fixed bytes.
  if (probe.inRender) probe.sliceReadsInRender += 1;
  return { alt: snap.state.altitudeKm };
};
const altSig = (_v: { alt: number }, snap: TwinSnapshot) =>
  String(Math.round(snap.state.altitudeKm / 100));

function SliceProbe() {
// oxlint-disable-next-line react/immutability
  probe.inRender = true;
  const v = useTwinSlice(altSlice, altSig);
// oxlint-disable-next-line react/immutability
  probe.inRender = false;
// oxlint-disable-next-line react/immutability
  probe.values.push(v);
  React.useEffect(() => {
    probe.renders += 1;
  });
  return null;
}

function ScenarioProbe() {
// oxlint-disable-next-line react/immutability
  probe.inRender = true;
  const v = useTwinScenario();
// oxlint-disable-next-line react/immutability
  probe.inRender = false;
// oxlint-disable-next-line react/immutability
  probe.values.push(v);
  React.useEffect(() => {
    probe.renders += 1;
  });
  return null;
}

function AarProbe() {
// oxlint-disable-next-line react/immutability
  probe.inRender = true;
  const v = useTwinAarRecord();
// oxlint-disable-next-line react/immutability
  probe.inRender = false;
// oxlint-disable-next-line react/immutability
  probe.values.push(v);
  React.useEffect(() => {
    probe.renders += 1;
  });
  return null;
}

/** Re-render drivers: bumping the holder re-renders the probe with the store unchanged.
 *  W59: each holder publishes its setter to the module-level `bump` handle
 *  DURING render (see the reason on the probes above) — the test needs a
 *  reference to a setter it can call from outside the component tree, and
 *  there is no ref/effect idiom that publishes one without an act() round
 *  trip. Nothing renders from `bump`, so this is not shared render state. */
const bump = { slice: null as (() => void) | null, scenario: null as (() => void) | null, aar: null as (() => void) | null };

function SliceHolder() {
  const [tick, setTick] = React.useState(0);
// oxlint-disable-next-line react/immutability
  bump.slice = () => setTick((t) => t + 1);
  return <div data-testid={`h${tick}`}><SliceProbe /></div>;
}
function ScenarioHolder() {
  const [tick, setTick] = React.useState(0);
// oxlint-disable-next-line react/immutability
  bump.scenario = () => setTick((t) => t + 1);
  return <div data-testid={`h${tick}`}><ScenarioProbe /></div>;
}
function AarHolder() {
  const [tick, setTick] = React.useState(0);
// oxlint-disable-next-line react/immutability
  bump.aar = () => setTick((t) => t + 1);
  return <div data-testid={`h${tick}`}><AarProbe /></div>;
}

function makeState(alt: number): SatelliteState {
  return { ...twinStore.getSnapshot().state, altitudeKm: alt };
}

const aarRecord = (endTime: number): AARRecord => ({
  scenarioId: 's1',
  scenarioTitle: 'purity spec',
  startTime: 0,
  endTime,
  durationSeconds: 1,
  status: 'Recovered',
  score: 100,
  reactionTimeSeconds: 1,
  stepsCompleted: 1,
  totalSteps: 1,
  hesitationCount: 0,
  mistakes: [],
  seniorBaselineComparison: { averageOperatorTimeSeconds: 1, expertTimeSeconds: 1, userTimeSeconds: 1 },
  telemetryLogCount: 0,
  subsystemIntegrityPcts: { adcs: 100, eps: 100, thermal: 100, comms: 100 },
});

beforeEach(() => {
  vi.useFakeTimers();
  frames.clear();
  frameSeq = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    const id = frameSeq + 1;
    frameSeq = id;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id);
  });
  twinStore.getScenarioList = () => {
    if (probe.inRender) probe.scenarioReadsInRender += 1;
    return real.getScenarioList();
  };
  twinStore.getAarRecord = () => {
    if (probe.inRender) probe.aarReadsInRender += 1;
    return real.getAarRecord();
  };
  armCounters();
  probe.renders = 0;
});

afterEach(() => {
  cleanup();
  twinStore.getScenarioList = real.getScenarioList;
  twinStore.getAarRecord = real.getAarRecord;
  twinStore.disarmStartupFault();
  twinStore.disarmScenarioFault();
  twinStore.stopTicker();
  twinStore.setIsLive(true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('NEW-TSH-1 — getSnapshot purity + load-bearing cache (twinStoreHooks)', () => {
  it('0. premise: the store hands one snapshot object per commit, never a fresh one per call', () => {
    const first = twinStore.getSnapshot();
    expect(twinStore.getSnapshot()).toBe(first);
    twinStore.overrideState(makeState(first.state.altitudeKm + 0.1));
    const after = twinStore.getSnapshot();
    expect(after).not.toBe(first);
    expect(twinStore.getSnapshot()).toBe(after);
  });

  it('1. slice site: zero store reads during render after mount; renders only on signature change', async () => {
    render(<SliceHolder />);
    const baseRenders = probe.renders;
    const mountedValue = probe.values[0];
    armCounters();

    // (a) parent-triggered re-render, store UNCHANGED: the child re-renders but
    // must not touch the store (pre-fix: getSnapshot recomputed + could write
    // cacheRef right here, in the render phase).
    await act(async () => {
      bump.slice!();
    });
    expect(probe.renders).toBe(baseRenders + 1);
    expect(probe.sliceReadsInRender).toBe(0);
    expect(probe.values.every((v) => v === mountedValue)).toBe(true);

    // (b) a real commit crossing the signature boundary still propagates,
    // and the render itself still performs zero store reads.
    const alt = twinStore.getSnapshot().state.altitudeKm;
    await act(async () => {
      twinStore.overrideState(makeState(Math.round(alt / 100) * 100 + 1000.5));
      flushFrames();
    });
    expect(probe.renders).toBe(baseRenders + 2);
    expect(probe.sliceReadsInRender).toBe(0);
    expect(probe.values[probe.values.length - 1]).not.toBe(mountedValue);
    const bucket = Math.round(alt / 100);
    const landed = probe.values[probe.values.length - 1] as { alt: number };
    expect(Math.round(landed.alt / 100)).toBe(bucket + 10);
  });

  it('2. the cache is load-bearing: 10 commits fold to 2 renders; unchanged store yields zero extra renders', async () => {
    // Seed the altitude INSIDE the first signature bucket so the window's two
    // crossings are the only renders the fold can produce.
    twinStore.overrideState(makeState(49999.5));
    render(<SliceHolder />);
    const baseRenders = probe.renders;
    armCounters();
    const spy = twinStore.subscribe(() => {
      probe.notifications += 1;
    });
    const seq = [50000.1, 50000.2, 50000.3, 50100.4, 50100.5, 50100.6, 50100.7, 50200.8, 50200.9, 50200.1];
    const versionAtStart = twinStore.getSnapshot().version;
    for (const alt of seq) {
      await act(async () => {
        twinStore.overrideState(makeState(alt));
        flushFrames();
      });
    }
    const commits = twinStore.getSnapshot().version - versionAtStart;
    spy();
    expect(commits).toBe(10);
    expect(probe.notifications).toBe(10);
    // 500 (3x) / 501 (4x) / 502 (3x) — exactly two signature crossings; the
    // first commit of each bucket pins the cached identity (fold semantics).
    expect(probe.renders - baseRenders).toBe(2);
    expect(probe.values[probe.values.length - 1]).toEqual({ alt: 50200.8 });
  });

  it('3. scenario site: zero store reads during render after mount; setActiveScenario still propagates', async () => {
    expect(SCENARIO_LIBRARY.length).toBeGreaterThan(1);
    render(<ScenarioHolder />);
    const baseRenders = probe.renders;
    armCounters();

    await act(async () => {
      bump.scenario!();
    });
    expect(probe.renders).toBe(baseRenders + 1);
    expect(probe.scenarioReadsInRender).toBe(0);

    await act(async () => {
      twinStore.setActiveScenario(SCENARIO_LIBRARY[1]);
    });
    expect(probe.renders).toBe(baseRenders + 2);
    expect(probe.scenarioReadsInRender).toBe(0);
    const last = probe.values[probe.values.length - 1] as { activeScenario: { id: string } };
    expect(last.activeScenario.id).toBe(SCENARIO_LIBRARY[1].id);
  });

  it('4. AAR site: propagation and signature fold preserved, identical-scenarioId+endTime records fold', async () => {
    render(<AarHolder />);
    const baseRenders = probe.renders;
    armCounters();

    const rec = aarRecord(111);
    await act(async () => {
      twinStore.setAarRecord(rec);
    });
    expect(probe.renders).toBe(baseRenders + 1);
    expect(probe.values[probe.values.length - 1]).toBe(rec);

    // Same scenarioId + endTime: the signature folds (cached identity kept) —
    // the load-bearing behaviour of the pre-fix cache, pinned on new bytes.
    const dup = aarRecord(111);
    await act(async () => {
      twinStore.setAarRecord(dup);
    });
    expect(probe.renders).toBe(baseRenders + 1);
    expect(probe.values[probe.values.length - 1]).toBe(rec);

    await act(async () => {
      twinStore.setAarRecord(aarRecord(222));
    });
    expect(probe.renders).toBe(baseRenders + 2);
  });

  it('5. AAR site: zero store reads during render after mount', async () => {
    render(<AarHolder />);
    armCounters();
    await act(async () => {
      bump.aar!();
      twinStore.setAarRecord(aarRecord(333));
    });
    expect(probe.aarReadsInRender).toBe(0);
  });

  it('6. StrictMode: double-subscribe folds without dropping or spinning; latest commit renders', async () => {
    const view = render(
      <React.StrictMode>
        <SliceHolder />
      </React.StrictMode>,
    );
    armCounters();
    const seq = [60000.1, 60000.2, 60100.3];
    for (const alt of seq) {
      await act(async () => {
        twinStore.overrideState(makeState(alt));
        flushFrames();
      });
    }
    expect(probe.sliceReadsInRender).toBe(0);
    const landed = probe.values[probe.values.length - 1] as { alt: number };
    expect(landed.alt).toBe(60100.3);
    view.unmount();
  });

  it('7. a commit while every probe is unmounted is folded by the next mount (no missed update)', async () => {
    const view = render(<SliceHolder />);
    view.unmount();
    await act(async () => {
      twinStore.overrideState(makeState(70000.5));
    });
    armCounters();
    render(<SliceHolder />);
    const landed = probe.values[0] as { alt: number };
    expect(landed.alt).toBe(70000.5);
  });
});


/**
 * NEW-POSCELL (W72) — `useTwinViewerPins` resolved the reaction wheel by id
 * and the battery cell POSITIONALLY (`cells[1]`) inside the same selector, and
 * nothing in the tree tested either read. This drives the real hook through
 * the real store with a deliberately OUT-OF-ORDER cell array: cell id 2 is the
 * one carrying the EPS exothermic runaway, and a positional read answers cell
 * id 3's values instead. The knob it would trip in production is a fault that
 * isolates or clears a cell, which is exactly what an EPS scenario does.
 */
describe('NEW-POSCELL: useTwinViewerPins resolves the battery cell by id', () => {
  const pinsProbe = { values: [] as Array<{ batTempC: number | null; batStatus: string | null }> };

  function PinsProbe() {
    const pins = useTwinViewerPins();
    pinsProbe.values.push({ batTempC: pins.batTempC, batStatus: pins.batStatus });
    return null;
  }

  it('reads cell 2, not the second element, when the array is out of id order', async () => {
    pinsProbe.values.length = 0;
    render(<PinsProbe />);
    const base = twinStore.getSnapshot().state;
    await act(async () => {
      twinStore.overrideState({
        ...base,
        battery: {
          ...base.battery,
          cells: [
            { ...base.battery.cells[0], id: 3, temperatureC: 30, status: 'nominal' },
            { ...base.battery.cells[1], id: 2, temperatureC: 41.2, status: 'warning' },
            { ...base.battery.cells[2], id: 1, temperatureC: 22.4, status: 'nominal' },
          ],
        },
      });
      flushFrames();
    });
    expect(pinsProbe.values.length).toBeGreaterThan(1); // the override actually re-rendered the hook
    expect(pinsProbe.values[pinsProbe.values.length - 1]).toEqual({ batTempC: 41.2, batStatus: 'warning' });

  });

  it('reports null rather than a wrong cell when cell 2 is absent', async () => {
    pinsProbe.values.length = 0;
    render(<PinsProbe />);
    const base = twinStore.getSnapshot().state;
    await act(async () => {
      twinStore.overrideState({
        ...base,
        battery: {
          ...base.battery,
          cells: [
            { ...base.battery.cells[0], id: 1, temperatureC: 22.4, status: 'nominal' },
            { ...base.battery.cells[1], id: 3, temperatureC: 30, status: 'nominal' },
          ],
        },
      });
      flushFrames();
    });
    expect(pinsProbe.values[pinsProbe.values.length - 1]).toEqual({ batTempC: null, batStatus: null });

  });
});

/**
 * W59 — N4 contract pin: `useTwinSlice` must run the SELECTOR CLOSURE OF THE
 * NEWEST COMMIT when it refreshes from the store subscription.
 *
 * WHY THIS NEEDS A PIN: the "latest caller closure" behaviour used to be
 * implemented with two refs written DURING RENDER. W59 replaced that pair
 * with a single `extractRef` refreshed by a plain `useEffect` (no deps — it
 * re-runs after EVERY commit, which is exactly "the closures the newest
 * committed render saw"). That is a strictly narrower write window than the
 * render-phase ref writes — a render that never commits no longer contaminates
 * the selector. (An earlier draft used `useEffectEvent`, React's idiomatic
 * API for this, but `react-hooks/rules-of-hooks` rejects it inside this hook's
 * `subscribe` useCallback; the rejection and the choice are documented at the
 * call site in twinStoreHooks.ts.) This test is the regression net for the
 * swap itself: the hook must still observe the closure from the LATEST render,
 * or every caller passing a selector that reads props/state (ConsoleLayout's
 * channel selectors, panelRegistry's factory selectors) would silently render
 * the first render's values.
 *
 * The prop is threaded through a holder so the closure identity changes
 * between renders while the store stays untouched — the exact N4 footgun.
 *
 * The two render-phase writes below carry the same suppression rationale as
 * the probes at the top of this file: the measurement IS "what value did
 * React commit on render N", so it cannot move into an effect.
 */
describe('W59 — N4: the newest committed selector closure is the one that runs', () => {
  const closureProbe = {
    values: [] as unknown[],
    bump: null as (() => void) | null,
  };
  function ClosureProbe({ channel }: { channel: 'a' | 'b' }) {
    // A factory selector whose RESULT depends on the render-time closure —
    // the shape every panelRegistry caller uses.
    const value = useTwinSlice(
      (snap) => ({ alt: snap.state.altitudeKm, channel }),
      (slice) => `${slice.alt}|${slice.channel}`,
    );
// oxlint-disable-next-line react/immutability
    closureProbe.values.push(value);
    return null;
  }
  function ClosureHolder() {
    const [channel, setChannel] = React.useState<'a' | 'b'>('a');
// oxlint-disable-next-line react/immutability
    closureProbe.bump = () => setChannel('b');
    return <ClosureProbe channel={channel} />;
  }

  beforeEach(() => {
    closureProbe.values.length = 0;
  });

  it('refreshing after a re-render uses the NEW closure, not the mount closure', async () => {
    render(<ClosureHolder />);
    const mountValue = { ...(closureProbe.values[0] as { alt: number; channel: string }) };
    expect(mountValue.channel).toBe('a');

    // Re-render with a different closure; the store is UNCHANGED, so nothing
    // may refresh yet — the mount value keeps its identity (that is the
    // signature cache doing its job, and is why this needs no act()).
    await act(async () => {
      closureProbe.bump!();
    });
    expect(closureProbe.values.length).toBe(2);
    // Identity-stable: same altitude, and the cached entry is not rebuilt.
    expect(closureProbe.values[1]).toBe(closureProbe.values[0]);

    // Now a REAL commit crosses the signature boundary. The refresh runs the
    // selector of the newest committed render ('b'), so the rendered channel
    // flips. On the pre-W59 ref-pair this passed too — but so would a frozen
    // FIRST-render closure have failed here, which is exactly what is pinned.
    const base = twinStore.getSnapshot().state;
    await act(async () => {
      twinStore.overrideState({ ...base, altitudeKm: base.altitudeKm + 0.05 });
      flushFrames();
    });
    const last = closureProbe.values[closureProbe.values.length - 1] as { alt: number; channel: string };
    expect(last.channel).toBe('b');
    expect(last.alt).toBe(base.altitudeKm + 0.05);
  });
});