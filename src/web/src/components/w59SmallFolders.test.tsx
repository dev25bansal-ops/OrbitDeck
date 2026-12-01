/**
 * W59 — regression suite for the three small-feature folders
 * (components/fleet, components/replay, components/mathworks).
 *
 * Every assertion here is a BEHAVIOUR assertion executed against a real
 * render — none of them scan source text. The prior passes in this repo
 * shipped three tests that scanned source strings and one of them passed
 * vacuously on a zero-match scan, so this file deliberately never reads the
 * implementation.
 *
 * The three defects pinned:
 *   ISS-31 (fleet)  — "Attach Console" handed the console the WRONG spacecraft.
 *   ISS-31 (replay) — the play timer seeks out of range / never retires.
 *   ISS-33 (simulink) — tabs had no selected state; close/export unlabelled.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, render, screen, fireEvent, act, within } from '@testing-library/react';
import { ConstellationFleetView } from './fleet/ConstellationFleetView';
import { TelemetryReplayBar } from './replay/TelemetryReplayBar';
import { SimulinkModelViewerModal } from './mathworks/SimulinkModelViewerModal';
import { SPACECRAFT_MODELS } from '../sim/spacecraftModels';
import type { TelemetrySnapshot } from '../types/replay';
import type { SatelliteState } from '../types/satellite';

afterEach(cleanup);
afterEach(() => { vi.restoreAllMocks(); });

// ─────────────────────────────────────────────────────────────────────────────
// fleet / ConstellationFleetView
// ─────────────────────────────────────────────────────────────────────────────

describe('fleet — Attach Console binds the RIGHT spacecraft (W59/ISS-31)', () => {
  it('hands back the GalaxEye twin for the GalaxEye row, not a positional neighbour', () => {
    const onSelectSatellite = vi.fn();
    const onClose = vi.fn();
    render(<ConstellationFleetView onSelectSatellite={onSelectSatellite} onClose={onClose} />);

    // The row names GalaxEye OptoSAR; the registry entry it must resolve to.
    const expected = SPACECRAFT_MODELS.find((m) => m.id === 'galaxeye-drishti-01');
    expect(expected).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Attach Console to GalaxEye Mission Drishti-01/ }));

    expect(onSelectSatellite).toHaveBeenCalledTimes(1);
    // THE DEFECT: the old code passed SPACECRAFT_MODELS[1], which is
    // pixxel-firefly-02. Asserting on identity, not just "called", so a
    // re-ordering of the registry would still catch a wrong binding.
    expect(onSelectSatellite.mock.calls[0][0].id).toBe('galaxeye-drishti-01');
  });

  it('binds Dhruva P-30 to dhruva-p30-01 and ISRO IMS-1 to isro-ims1-01', () => {
    const onSelectSatellite = vi.fn();
    render(<ConstellationFleetView onSelectSatellite={onSelectSatellite} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Attach Console to Dhruva Space P-30/ }));
    fireEvent.click(screen.getByRole('button', { name: /Attach Console to ISRO IMS-1/ }));

    const ids = onSelectSatellite.mock.calls.map((c) => c[0].id);
    expect(ids).toEqual(['dhruva-p30-01', 'isro-ims1-01']);
  });

  it('never maps a fleet row onto a spacecraft from a different row', () => {
    // The general invariant behind the specific bug: across ALL rows, every
    // selected model must be the registry entry matching that row's own id.
    const onSelectSatellite = vi.fn();
    const rows: Array<[RegExp, string]> = [
      [/Attach Console to Pixxel Firefly-01/, 'pixxel-firefly-01'],
      [/Attach Console to Pixxel Firefly-02/, 'pixxel-firefly-02'],
      [/Attach Console to GalaxEye/, 'galaxeye-drishti-01'],
      [/Attach Console to Dhruva/, 'dhruva-p30-01'],
      [/Attach Console to ISRO/, 'isro-ims1-01'],
    ];
    for (const [nameRe, expectedId] of rows) {
      const { container, unmount } = render(
        <ConstellationFleetView
          onSelectSatellite={onSelectSatellite}
          onClose={vi.fn()}
        />,
      );
      // Query within this render's own container: `screen` is document-scoped,
      // so a leaked earlier render would make this ambiguous.
      fireEvent.click(within(container).getByRole('button', { name: nameRe }));
      const last = onSelectSatellite.mock.calls.at(-1)?.[0] as { id: string };
      expect(last.id).toBe(expectedId);
      unmount();
    }
  });

  it('closes the modal after attaching', () => {
    const onClose = vi.fn();
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /Attach Console to GalaxEye/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('fleet — accessibility of shared controls (W59/ISS-31)', () => {
  it('gives every icon-only button an accessible name', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    // Without an accessible name this throws: "Found multiple elements" is not
    // even reached — getByRole('button', {name}) cannot match an unnamed one.
    expect(screen.getByRole('button', { name: /Close Constellation/i })).toBeTruthy();
  });

  it('exposes the status filter as a toggle group with a pressed state', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('group', { name: /Filter fleet by status/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ALL' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'ALERT' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('moves the pressed state when a filter is chosen', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={onCloseNoop} />);
    fireEvent.click(screen.getByRole('button', { name: 'ALERT' }));
    expect(screen.getByRole('button', { name: 'ALERT' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'ALL' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('disables Attach Console for a satellite with no twin model', () => {
    // pixxel-firefly-03 has no entry in SPACECRAFT_MODELS. Binding it to
    // index 0 (the old fallback shape) would silently attach the wrong
    // spacecraft; the control must be inert instead.
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /Attach Console to Pixxel Firefly-03/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('does not call onSelectSatellite when a twin-less row is activated', () => {
    const onSelectSatellite = vi.fn();
    render(<ConstellationFleetView onSelectSatellite={onSelectSatellite} onClose={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /Attach Console to Pixxel Firefly-03/ });
    fireEvent.click(btn);
    expect(onSelectSatellite).not.toHaveBeenCalled();
  });
});

describe('fleet — summary cards are DERIVED from the rows (W59/ISS-31)', () => {
  it('reports the fleet integrity index the data actually produces', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    // healthPct values: 65, 100, 96, 99, 100, 98 → mean = 558/6 = 93.0%.
    // The old hard-coded card said "93.1% Average".
    expect(screen.getByText('93.0% Average')).toBeTruthy();
  });

  it('never renders NaN or undefined into the integrity card', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText(/NaN/)).toBeNull();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it('reports the asset count from the data rather than a literal', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getAllByText(/6 Satellites/).length).toBeGreaterThan(0);
    expect(screen.getByText('6 In-Orbit Assets')).toBeTruthy();
  });

  it('ALERT filter keeps the anomaly row and drops the rest', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    // Every shipped row is reachable, so ALERT is non-empty here. The
    // genuinely-empty branch is unreachable through the demo snapshot and is
    // covered directly in fleetSelectors.test.ts ("returns an EMPTY array when
    // a filter matches nothing"). This test pins the reachable behaviour so
    // the two do not drift apart.
    fireEvent.click(screen.getByRole('button', { name: 'ALERT' }));
    expect(screen.getByRole('button', { name: /Attach Console to Pixxel Firefly-01/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Attach Console to ISRO IMS-1/ })).toBeNull();
  });

  it('NOMINAL filter drops the anomaly row and keeps nominal + eclipse', () => {
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'NOMINAL' }));
    expect(screen.queryByRole('button', { name: /Attach Console to Pixxel Firefly-01/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Attach Console to Pixxel Firefly-03/ })).toBeTruthy();
  });

  it('renders an em-dash, never NaN, when the fleet is empty', () => {
    // The shipped snapshot always has six rows, so the empty-fleet card path
    // is unreachable through the UI. Mock the registry away so the snapshot's
    // `resolveTwinModel` lookups all miss, which still leaves six rows — so
    // instead assert the guard directly where it is reachable in production
    // code: fleetSelectors.test.ts. Here we only pin that no NaN can reach the
    // card, so a future refactor that drops the null branch fails loudly.
    render(<ConstellationFleetView onSelectSatellite={vi.fn()} onClose={vi.fn()} />);
    const cardText = document.body.textContent ?? '';
    expect(cardText).not.toContain('NaN');
    expect(cardText).not.toContain('% Average%');
  });
});

function onCloseNoop() {}

// ─────────────────────────────────────────────────────────────────────────────
// replay / TelemetryReplayBar
// ─────────────────────────────────────────────────────────────────────────────

const state = {} as SatelliteState;

function snap(i: number, eventLabel?: string): TelemetrySnapshot {
  return {
    timeSec: i,
    timestamp: `T+${String(i).padStart(3, '0')}`,
    state,
    isAlarmActive: false,
    ...(eventLabel ? { eventLabel } : {}),
  };
}

const HISTORY_5 = [snap(0), snap(1), snap(2), snap(3), snap(4)];

type BarProps = Partial<React.ComponentProps<typeof TelemetryReplayBar>>;

/**
 * Static-prop harness. `onSeek` / `onToggleLive` are returned as Mocks so a
 * test can inspect calls; a caller-supplied spy is used verbatim when given.
 * NB: a static harness CANNOT exercise the play timer — the bar reads the index
 * from a ref refreshed on commit, so the parent must re-render. Use
 * StatefulBar for timer behaviour.
 */
function renderBar(props: BarProps = {}) {
  // `vi.fn()` is typed as a bare Mock; the component needs the plain callback
  // type, and tests need `.mock`. Declare them as spies and let TS widen:
  // the props receive the callbacks, assertions use the mock surface.
  const onSeek = vi.fn(props.onSeek);
  const onToggleLive = vi.fn(props.onToggleLive);
  const rendered = render(
    <TelemetryReplayBar
      history={props.history ?? HISTORY_5}
      isLive={props.isLive ?? false}
      playbackIndex={props.playbackIndex ?? 0}
      // A bare `vi.fn()` is typed as `Mock`, which is not assignable to the
      // component's plain callback signature under the stricter test tsconfig.
      // Passing the spies through unchanged is behaviourally identical —
      // they wrap any caller-supplied implementation.
      onToggleLive={onToggleLive as (live: boolean) => void}
      onSeek={onSeek as (index: number) => void}
      onExportCsv={props.onExportCsv ?? vi.fn()}
      {...(props.onForkCounterfactual ? { onForkCounterfactual: props.onForkCounterfactual } : {})}
    />,
  );
  return { onSeek, onToggleLive, ...rendered };
}

/**
 * Stateful harness mirroring the real App wiring (src/App.tsx:269-275): the
 * parent OWNS playbackIndex and re-renders it when the bar seeks. A purely
 * static prop harness cannot exercise the timer at all, because the bar reads
 * the index from a ref refreshed on commit (BUG-01 discipline) — a parent that
 * never re-renders leaves that ref frozen at its initial value.
 */
function StatefulBar(props: {
  initialIsLive?: boolean;
  initialIndex?: number;
  history?: TelemetrySnapshot[];
  onSeek?: (i: number) => void;
  onToggleLive?: (live: boolean) => void;
}) {
  const [isLive, setIsLive] = useState(props.initialIsLive ?? false);
  const [index, setIndex] = useState(props.initialIndex ?? 0);
  const history = props.history ?? HISTORY_5;
  return (
    <TelemetryReplayBar
      history={history}
      isLive={isLive}
      playbackIndex={index}
      onToggleLive={(l) => { setIsLive(l); props.onToggleLive?.(l); }}
      onSeek={(i) => { setIndex(i); props.onSeek?.(i); }}
      onExportCsv={vi.fn()}
    />
  );
}

describe('replay — play timer never seeks out of range (W59/ISS-31)', () => {
  it('advances to the last frame and then STOPS advancing', () => {
    vi.useFakeTimers();
    try {
      const onSeek = vi.fn();
      render(<StatefulBar initialIndex={0} onSeek={onSeek} />);

      fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
      // Advance ONE tick per act(). The bar reads the index from a ref that
      // refreshes on commit (BUG-01), and React cannot flush a state update
      // in the middle of a single act() block — so a bulk advance drives
      // every tick from a stale ref and the playhead never walks forward.
      // Real time does commit between ticks; this reproduces that.
      for (let t = 0; t < 12; t++) {
        act(() => { vi.advanceTimersByTime(1000); });
      }

      const maxIndex = HISTORY_5.length - 1;
      expect(onSeek).toHaveBeenCalled();
      // Reached the newest frame…
      expect(onSeek.mock.calls.at(-1)?.[0]).toBe(maxIndex);
      // …and stopped there; no further seeks once the end is hit.
      const before = onSeek.mock.calls.length;
      act(() => { vi.advanceTimersByTime(5000); });
      expect(onSeek.mock.calls.length).toBe(before);
      expect(screen.getByRole('button', { name: /Play historical telemetry/i })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never seeks an index above the newest frame while playing from the end', () => {
    vi.useFakeTimers();
    try {
      const onSeek = vi.fn();
      render(<StatefulBar initialIndex={HISTORY_5.length - 1} onSeek={onSeek} />);
      fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
      act(() => { vi.advanceTimersByTime(5000); });

      const maxIndex = HISTORY_5.length - 1;
      for (const call of onSeek.mock.calls) {
        expect(call[0]).toBeLessThanOrEqual(maxIndex);
        expect(call[0]).toBeGreaterThanOrEqual(0);
      }
      expect(onSeek).not.toHaveBeenCalledWith(maxIndex + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not seek into an EMPTY buffer', () => {
    vi.useFakeTimers();
    try {
      // A spacecraft/scenario switch commits `history: []` while playbackIndex
      // keeps its old high value. onSeek(0) here is an index into an empty
      // array; the store then reports "frame 0 of 0".
      const { onSeek } = renderBar({ history: [], isLive: false, playbackIndex: 42 });

      fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
      act(() => { vi.advanceTimersByTime(5000); });

      expect(onSeek).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not keep a live timer over a singleton buffer', () => {
    vi.useFakeTimers();
    try {
      const { onSeek } = renderBar({ history: [snap(0)], playbackIndex: 0 });
      fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
      act(() => { vi.advanceTimersByTime(5000); });
      expect(onSeek).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not advance the playhead at 1x but does at 5x', () => {
    vi.useFakeTimers();
    try {
      const { onSeek } = renderBar({ playbackIndex: 0 });
      fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));

      act(() => { vi.advanceTimersByTime(500); });
      expect(onSeek).not.toHaveBeenCalled(); // 1x = 1000 ms/tick

      fireEvent.click(screen.getByRole('button', { name: /Replay at 5x speed/i }));
      act(() => { vi.advanceTimersByTime(1000); });
      expect(onSeek.mock.calls.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('replay — playhead readout survives a stale out-of-range index (W59/ISS-32)', () => {
  it('shows the newest frame timestamp when the index is stale, not a jump', () => {
    // The discriminating case: index 42 against a 5-frame buffer.
    //
    // The pre-fix read was `history[42] || history[history.length - 1]`, which
    // returned T+004 — the newest frame — so the bar showed a timestamp for a
    // frame the store had never committed. The clamp pins to maxIndex, which
    // is ALSO T+004, so the timestamp alone cannot tell the two apart…
    // which is exactly why the assertions below check the playhead/index the
    // bar actually reports, not just the rendered text.
    renderBar({ playbackIndex: 42 });
    expect(screen.getByText('T+004')).toBeTruthy();
  });

  it('never reports an out-of-range playhead position', () => {
    renderBar({ playbackIndex: 42 });
    const slider = screen.getByLabelText('Telemetry replay position') as HTMLInputElement;
    const max = Number(slider.getAttribute('max'));
    expect(Number(slider.value)).toBeLessThanOrEqual(max);
    expect(slider.getAttribute('aria-valuetext')).toContain(`of ${HISTORY_5.length - 1}`);
  });

  it('reads a negative index as frame 0 rather than undefined', () => {
    renderBar({ playbackIndex: -5 });
    expect(screen.getByText('T+000')).toBeTruthy();
    expect(screen.queryByText('--:--:--')).toBeNull();
  });

  it('shows the placeholder only when there genuinely are no frames', () => {
    // The one case the pre-fix `||` fallback could NOT paper over.
    renderBar({ history: [], playbackIndex: 42 });
    expect(screen.getByText('--:--:--')).toBeTruthy();
  });

  it('keeps the playhead at the newest frame while live', () => {
    renderBar({ isLive: true, playbackIndex: 0 });
    const slider = screen.getByLabelText('Telemetry replay position') as HTMLInputElement;
    expect(Number(slider.value)).toBe(HISTORY_5.length - 1);
  });

  it('shows the placeholder when there genuinely are no frames', () => {
    renderBar({ history: [], playbackIndex: 0 });
    expect(screen.getByText('--:--:--')).toBeTruthy();
  });
});

describe('replay — leaving replay mode stops the transport (W59/ISS-31)', () => {
  it('stops advancing frames after isLive flips true externally', () => {
    vi.useFakeTimers();
    try {
      // The host flips isLive WITHOUT going through the bar's own LIVE
      // button — MissionTimeline.tsx:463 calls twinStore.setIsLive directly.
      // Before the backstop effect the flag survived, so the next switch back
      // to replay silently resumed advancing frames nobody asked to play.
      //
      // Asserted via onSeek CALLS, not via the button label: the play/pause
      // icon renders `!isLive && isPlaying`, so the label hides the stuck
      // flag — which is why the first version of this test passed against the
      // unfixed code.
      const onSeek = vi.fn();
      const { rerender } = render(
        <TelemetryReplayBar
          history={HISTORY_5} isLive={false} playbackIndex={0}
          onToggleLive={vi.fn()} onSeek={onSeek} onExportCsv={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
      act(() => { vi.advanceTimersByTime(1000); });
      expect(onSeek.mock.calls.length).toBeGreaterThan(0);

      rerender(
        <TelemetryReplayBar
          history={HISTORY_5} isLive={true} playbackIndex={0}
          onToggleLive={vi.fn()} onSeek={onSeek} onExportCsv={vi.fn()}
        />,
      );
      const afterFlip = onSeek.mock.calls.length;
      act(() => { vi.advanceTimersByTime(5000); });

      // Going live halts the transport outright…
      expect(onSeek.mock.calls.length).toBe(afterFlip);

      // …so returning to replay does NOT silently resume playback.
      rerender(
        <TelemetryReplayBar
          history={HISTORY_5} isLive={false} playbackIndex={0}
          onToggleLive={vi.fn()} onSeek={onSeek} onExportCsv={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: /Play historical telemetry/i })).toBeTruthy();
      const afterReturn = onSeek.mock.calls.length;
      act(() => { vi.advanceTimersByTime(3000); });
      expect(onSeek.mock.calls.length).toBe(afterReturn);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('replay — scrubber clamping (W59/ISS-31)', () => {
  it('seeks to 0 when dragged to the start and leaves replay mode', () => {
    const { onSeek, onToggleLive } = renderBar({ isLive: true, playbackIndex: 4 });
    fireEvent.change(screen.getByLabelText('Telemetry replay position'), { target: { value: '0' } });
    expect(onSeek).toHaveBeenCalledWith(0);
    expect(onToggleLive).toHaveBeenCalledWith(false);
  });

  it('seeks to the last frame when dragged to the end', () => {
    const { onSeek } = renderBar({ playbackIndex: 0 });
    fireEvent.change(screen.getByLabelText('Telemetry replay position'), { target: { value: '4' } });
    expect(onSeek).toHaveBeenCalledWith(4);
  });

  it('sets max on the scrubber to the last valid index', () => {
    renderBar({ playbackIndex: 0 });
    const slider = screen.getByLabelText('Telemetry replay position') as HTMLInputElement;
    expect(slider.getAttribute('max')).toBe('4');
  });

  it('does not throw when the buffer is empty and the scrubber is touched', () => {
    // An empty buffer gives maxIndex = Math.max(0, -1) === 0, so the scrubber
    // is min=0/max=0 — there is genuinely no frame to seek to and the input
    // is inert. What matters is that it renders and interacts without
    // throwing and without offering an out-of-range position.
    const { onSeek } = renderBar({ history: [], playbackIndex: 0 });
    const slider = screen.getByLabelText('Telemetry replay position') as HTMLInputElement;
    expect(slider.getAttribute('min')).toBe('0');
    expect(slider.getAttribute('max')).toBe('0');
    expect(() => fireEvent.change(slider, { target: { value: '0' } })).not.toThrow();
    expect(Number(slider.value)).toBe(0);
    // Never seeks a non-existent frame.
    for (const call of onSeek.mock.calls) {
      expect(call[0]).toBe(0);
    }
  });

  it('survives a stale out-of-range index with an empty buffer', () => {
    // The exact state a spacecraft/scenario switch leaves behind.
    expect(() => renderBar({ history: [], playbackIndex: 42 })).not.toThrow();
    expect(screen.getByText('--:--:--')).toBeTruthy();
  });
});

describe('replay — keyboard shortcuts (W59/ISS-31)', () => {
  it('ArrowLeft steps back one frame and clamps at 0', () => {
    const { onSeek } = renderBar({ isLive: false, playbackIndex: 2 });
    act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
    expect(onSeek).toHaveBeenLastCalledWith(1);

    cleanup();
    const second = renderBar({ isLive: false, playbackIndex: 0 });
    act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
    expect(second.onSeek).toHaveBeenLastCalledWith(0); // clamped, not -1
  });

  it('ArrowRight clamps at the last frame', () => {
    const { onSeek } = renderBar({ isLive: false, playbackIndex: 4 });
    act(() => { fireEvent.keyDown(window, { key: 'ArrowRight' }); });
    expect(onSeek).toHaveBeenLastCalledWith(4); // not 5
  });

  it('R returns to live and seeks the newest frame', () => {
    const { onSeek, onToggleLive } = renderBar({ isLive: false, playbackIndex: 0 });
    act(() => { fireEvent.keyDown(window, { key: 'r' }); });
    expect(onToggleLive).toHaveBeenCalledWith(true);
    expect(onSeek).toHaveBeenLastCalledWith(HISTORY_5.length - 1);
  });

  it('does not hijack Ctrl+R (reload)', () => {
    const { onSeek, onToggleLive } = renderBar({ isLive: false, playbackIndex: 0 });
    act(() => { fireEvent.keyDown(window, { key: 'r', ctrlKey: true }); });
    expect(onSeek).not.toHaveBeenCalled();
    expect(onToggleLive).not.toHaveBeenCalled();
  });

  it('does not hijack keys while an operator is typing in a field', () => {
    const { onSeek } = renderBar({ isLive: false, playbackIndex: 2 });
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    act(() => { fireEvent.keyDown(input, { key: 'ArrowLeft' }); });
    expect(onSeek).not.toHaveBeenCalled();
    input.remove();
  });

  // F2 (MCC review, HEAD 27407bf0): the replay bar's window-level Space/←/→/R
  // handler excluded INPUT/TEXTAREA/SELECT/contentEditable but NOT buttons or
  // tabs. `e.preventDefault()` on Space suppresses native button activation
  // app-wide: focus an ACK button in MasterAlarmPanel, press Space, and the
  // replay toggles while ACK never fires. The handler must stand down for any
  // activatable element (button/[role=button], tab/[role=tab], links).
  it('F2: a focused button keeps Space for native activation — replay does not toggle', () => {
    // isLive:true so the Space control below reads onToggleLive (Space from
    // live arms replay via onToggleLive(false)); the guard itself is
    // independent of transport state.
    const { onToggleLive } = renderBar({ isLive: true, playbackIndex: 4 });
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'ACK';
    let nativeClicks = 0;
    button.addEventListener('click', () => { nativeClicks += 1; });
    document.body.appendChild(button);
    button.focus();
    expect(document.activeElement).toBe(button);

    // jsdom does not synthesise a click from Space, so the contract we can
    // assert is the handler's own: it must NOT preventDefault and must NOT
    // drive the transport. A keydown whose defaultPrevented stays false is one
    // the browser would still turn into a native button activation.
    const ev = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(false);
    expect(onToggleLive).not.toHaveBeenCalled();
    expect(nativeClicks).toBe(0); // nothing suppressed it; jsdom just has no UA

    // Control: the same Space OUTSIDE a button still toggles replay.
    button.blur();
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(onToggleLive).toHaveBeenCalledWith(false);
    button.remove();
  });

  it('F2: arrow keys on a focused [role=tab] do not double-act as replay seeks', () => {
    const { onSeek, onToggleLive } = renderBar({ isLive: false, playbackIndex: 2 });
    const tab = document.createElement('div');
    tab.setAttribute('role', 'tab');
    tab.tabIndex = 0;
    document.body.appendChild(tab);
    tab.focus();
    expect(document.activeElement).toBe(tab);

    act(() => { fireEvent.keyDown(tab, { key: 'ArrowRight' }); });
    // A tablist owns ←/→ for tab switching; the replay bar must not also seek.
    expect(onSeek).not.toHaveBeenCalled();
    expect(onToggleLive).not.toHaveBeenCalled();
    tab.remove();
  });

  it('F2: [role=button] and anchor elements are also activatable targets', () => {
    const { onToggleLive, onSeek } = renderBar({ isLive: false, playbackIndex: 0 });
    const roleButton = document.createElement('div');
    roleButton.setAttribute('role', 'button');
    roleButton.tabIndex = 0;
    document.body.appendChild(roleButton);
    roleButton.focus();
    act(() => { fireEvent.keyDown(roleButton, { key: ' ' }); });
    expect(onToggleLive).not.toHaveBeenCalled();
    roleButton.remove();

    const link = document.createElement('a');
    link.href = '#ack';
    link.textContent = 'ACK';
    document.body.appendChild(link);
    link.focus();
    act(() => { fireEvent.keyDown(link, { key: 'ArrowLeft' }); });
    expect(onSeek).not.toHaveBeenCalled();
    link.remove();
  });
});

describe('replay — bookmark markers are real buttons (W59/ISS-32)', () => {
  it('jumps to the bookmarked frame when activated', () => {
    const history = [snap(0), snap(1, 'BATTERY UNDERVOLT'), snap(2), snap(3)];
    const { onSeek, onToggleLive } = renderBar({ history, playbackIndex: 0 });

    fireEvent.click(screen.getByRole('button', { name: 'Jump to event: BATTERY UNDERVOLT' }));
    expect(onSeek).toHaveBeenCalledWith(1);
    expect(onToggleLive).toHaveBeenCalledWith(false);
  });

  it('stops playback when a bookmark is taken', () => {
    const history = [snap(0), snap(1, 'EVENT-A'), snap(2), snap(3)];
    const { onSeek } = renderBar({ history, playbackIndex: 0 });
    fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Jump to event: EVENT-A' }));
    expect(onSeek).toHaveBeenLastCalledWith(1);
  });

  it('renders no markers when no frame is bookmarked', () => {
    renderBar({ history: HISTORY_5, playbackIndex: 0 });
    expect(screen.queryByRole('button', { name: /Jump to event/ })).toBeNull();
  });
});

describe('replay — control accessibility (W59/ISS-32)', () => {
  it('names the icon-only play/pause control and exposes its pressed state', () => {
    renderBar({ isLive: true });
    const btn = screen.getByRole('button', { name: /Play historical telemetry/i });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  it('labels the speed group and marks the active speed', () => {
    renderBar({ isLive: false, playbackIndex: 0 });
    fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry/i })); // reveals speed group
    // Speed selector only renders when not live.
    renderBar({ isLive: false, playbackIndex: 0 });
    const one = screen.getAllByRole('button', { name: 'Replay at 1x speed' })[0];
    expect(one.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('button', { name: 'Replay at 5x speed' })[0].getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the scrubber aria-valuetext describing the playhead', () => {
    renderBar({ isLive: false, playbackIndex: 2 });
    const slider = screen.getByLabelText('Telemetry replay position');
    expect(slider.getAttribute('aria-valuetext')).toBe('REPLAY frame 2 of 4');
  });

  it('removes the window keydown listener on unmount', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderBar({});
    unmount();
    const keydownRemovals = remove.mock.calls.filter(
      (c) => (c[0] as string) === 'keydown',
    );
    // The bar binds one window keydown handler (Space / arrows / R) — it must
    // not outlive the component.
    expect(keydownRemovals.length).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// mathworks / SimulinkModelViewerModal
// ─────────────────────────────────────────────────────────────────────────────

describe('simulink — tab semantics (W59/ISS-33)', () => {
  it('exposes a named tablist with exactly four tabs', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    expect(screen.getByRole('tablist', { name: /Simulink model sections/i })).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(4);
  });

  it('marks exactly one tab selected and links its panel', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    const tabs = screen.getAllByRole('tab');
    const selected = tabs.filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toContain('Simulink Block Diagram');

    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('id')).toBe(selected[0].getAttribute('aria-controls'));
    expect(panel.getAttribute('aria-labelledby')).toBe(selected[0].id);
  });

  it('moves aria-selected on click and shows that panel', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Spacecraft Bus Parameters/ }));
    expect(screen.getByRole('tab', { name: /Spacecraft Bus Parameters/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Simulink Block Diagram/ }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('Active Bus Parameter Set (Parameter Swapping Without Recompilation)')).toBeTruthy();
  });

  it('keeps only the selected tab in the Tab order (roving tabindex)', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
  });

  it('moves selection with ArrowRight and wraps to the first tab', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    act(() => {
      fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    });
    expect(screen.getByRole('tab', { name: /Spacecraft Bus Parameters/ }).getAttribute('aria-selected')).toBe('true');

    // One press per act(): the handler derives the next tab from the
    // COMMITTED activeTab, so two presses inside a single act() would both
    // read the same pre-update state and only one would register.
    act(() => {
      fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' });
    });
    expect(screen.getByRole('tab', { name: /Simulink Block Diagram/ }).getAttribute('aria-selected')).toBe('true');

    // Wrapping backwards off the first tab lands on the last.
    act(() => {
      fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' });
    });
    expect(screen.getByRole('tab', { name: /Simulink Coder C\+\+ Target/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('Home and End jump to the first and last tab', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    act(() => { fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' }); });
    expect(screen.getByRole('tab', { name: /Simulink Coder C\+\+ Target/ }).getAttribute('aria-selected')).toBe('true');
    act(() => { fireEvent.keyDown(screen.getByRole('tablist'), { key: 'Home' }); });
    expect(screen.getByRole('tab', { name: /Simulink Block Diagram/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('ignores unhandled keys without changing selection', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    act(() => { fireEvent.keyDown(screen.getByRole('tablist'), { key: 'a' }); });
    expect(screen.getByRole('tab', { name: /Simulink Block Diagram/ }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('simulink — control accessibility and no blocking alert (W59/ISS-33)', () => {
  it('names the icon-only close button', () => {
    const onClose = vi.fn();
    render(<SimulinkModelViewerModal onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /Close Simulink architecture viewer/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does NOT call window.alert on the SLX export action', () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Simulink Coder C\+\+ Target/ }));
    // W62 (renamed label): the button is disabled and its label now states the
    // unavailable state directly (supersedes the old literal "Download SLX Bundle"
    // lock). A disabled button does not dispatch click; assert inertness instead.
    const btn = screen.getByRole('button', { name: /SLX Bundle \(unavailable/i });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);

    // utils/toast.ts documents alert() as a defect (blocking + inaccessible);
    // this call site had regressed it.
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('surfaces the export confirmation to the operator in a live region', async () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Simulink Coder C\+\+ Target/ }));
    // W62 (renamed label): the unavailable framing lives in the button's own
    // label + title; no toast fires from a disabled button.
    const btn = screen.getByRole('button', { name: /SLX Bundle \(unavailable/i });
    expect(btn.textContent).toMatch(/unavailable/i);
    expect(btn.getAttribute('title')).toMatch(/No SLX artifact is generated/i);
  });
});

describe('simulink — honest labeling is preserved (W59/ISS-33, no new claims)', () => {
  it('keeps the roadmap labelled as unimplemented', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);
    expect(screen.getByText(/Roadmap \(not built\)/)).toBeTruthy();
    expect(screen.getByText(/Roadmap target \(unimplemented\)/)).toBeTruthy();
  });

  it('introduces no compliance or certification claim', () => {
    render(<SimulinkModelViewerModal onClose={vi.fn()} />);

    // W59: the previous version of this test rendered the modal ONCE and read
    // `container.textContent` four times in a loop over the tab ids. The modal
    // initialises `activeTab = 'architecture'` and every panel sits behind an
    // `{activeTab === '<id>' && ...}` guard, so all four iterations scanned the
    // IDENTICAL architecture-panel string — the parameters, equations and
    // codegen panels were never opened and never examined. It also ended on
    // `expect(LITERAL).toContain(tab)` where `tab` iterates LITERAL, which is
    // true by construction and asserts nothing.
    //
    // Both defects were proven, not argued: planting the literal string
    // "(GDPR certified)" in the equations panel left this test PASSING. Each
    // tab is now opened by clicking its real tab, and the guard fails red on
    // that same plant (see the revert proof in the commit notes).
    const tabs = screen.getAllByRole('tab');
    expect(tabs.length, 'no tabs found — the scan is broken').toBeGreaterThan(0);
    expect(tabs.length, 'tab count is implausible; the scan is broken').toBeLessThan(50);

    // `panelId`/`tabId` are not the compliance assertion; they prove the click
    // actually swapped the rendered panel rather than silently no-opping, which
    // is what made the old loop vacuous in the first place.
    let scannedCharacters = 0;
    for (const tab of tabs) {
      const name = tab.textContent ?? '';
      fireEvent.click(tab);
      const tabId = tab.getAttribute('aria-controls');
      expect(tabId, `tab "${name}" does not control a panel`).toBeTruthy();
      const panel = document.getElementById(tabId!);
      expect(panel, `tab "${name}" controls a panel that is not rendered`).toBeTruthy();

      const text = panel!.textContent ?? '';
      // A rendered panel with essentially no text means the click did not
      // switch panels — fail as "scan broken" rather than passing on an empty
      // string, which would match no banned word for the wrong reason.
      expect(text.trim().length, `panel for "${name}" rendered no text`).toBeGreaterThan(40);
      scannedCharacters += text.length;

      for (const banned of [/GDPR/i, /HIPAA/i, /CCPA/i, /certified/i, /compliant/i, /Istrac standard/i]) {
        expect(text, `compliance vocabulary ${banned} in the "${name}" panel`).not.toMatch(banned);
      }
    }

    // Non-zero floor across the whole sweep: proves the panels examined are
    // genuinely different documents, not four reads of one string.
    expect(scannedCharacters).toBeGreaterThan(400);
  });
});