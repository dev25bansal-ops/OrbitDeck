/**
 * M03 (2026-09-18): VideoWall — the control-room big screen.
 *
 * Full-bleed grid for the back wall of the MCC: a mission-clock hero strip,
 * the ground-track wall, the master alarm panel, the launch sequencer and a
 * slowly rotating ground-station list. Tiles cycle a focus ring so the wall
 * reads "alive" on a projector with nobody touching it.
 *
 * M10 integration: the concurrent-build guard is retired — GroundTrackWall
 * (with a live model-derived track + pass LUT) and the compact LaunchSequencer
 * are docked directly.
 *
 * Timers: both rotation intervals are registered in a single effect and
 * cleared on unmount — the wall is pause-safe under StrictMode remounts.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useMissionClock } from '../../hooks/useMissionClock';
import { MasterAlarmPanel } from './MasterAlarmPanel';
import { GROUND_STATIONS } from '../../data/groundStations';
// M10 integration: the concurrent-build window is closed — both sibling
// modules shipped (798f558), so the wall docks them directly with LIVE data.
import { GroundTrackWall } from './GroundTrackWall';
import { LaunchSequencer } from './LaunchSequencer';
import { PassLutTable } from './PassLutTable';
import { computePasses } from '../../utils/passLut';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { useTwinSlice } from '../../state/twinStoreHooks';

export interface VideoWallProps {
  className?: string;
}

// ── live tiles (M10: modules shipped, guarded OFFLINE slots retired) ────────

/** Ground-track wall tile: coastlines + footprint + station visibility with
 *  the computed pass LUT underneath. Track recomputed per 10 s window.
 *
 *  Audit Med (K3R-53): the wall re-renders every tileFocus tick (every 8 s)
 *  and every stationFocus tick (every 2.5 s), and `WallGroundTrack` is the
 *  expensive one — it renders `GroundTrackWall` (a full map) and
 *  `PassLutTable`. Wrapping it in `React.memo` is what stops the focus ring
 *  from re-rendering a map the operator never interacts with, twice a cycle,
 *  forever. The wrapper divs carry the ring class and are NOT memoized, so
 *  the ring still moves. `ClockHero` and `StationList` keep their own state
 *  sources and are memoized below for the same reason. */
const WallGroundTrack: React.FC<{ className?: string }> = React.memo(function WallGroundTrack({ className = '' }) {
  // M11 MINOR-3 fix: signature-cached slice throttled to ~1 Hz (one render
  // per whole-second bucket of the physics timestamp) instead of the full
  // 10 Hz useTwinState — the wall tile's scLat/scLon/altitudeKm readout and
  // the 10 s track recompute never need per-tick updates.
  const state = useTwinSlice(
    (s) => s.state,
    (st) => `t${Math.floor(st.timestamp / 1000)}`,
  );
  const memoKey = Math.floor(state.missionTimeSeconds / 10);
  const samples = useMemo(
    () => deriveTrackSamples(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // CORRECTNESS (F2): `state.spacecraftModel.id` sat in the DEPENDENCY ARRAY,
    // so it threw BEFORE deriveTrackSamples could reach its own honest
    // no-track face — a COLD twin (the store commits a frame before the
    // spacecraft model exists) took the whole tile down with a TypeError.
    // `?.` matches the guard already shipped at MccWorkspace.tsx:119 and
    // panelRegistry.ts:154; this site had simply drifted.
    [memoKey, state.spacecraftModel?.id],
  );
  const passes = useMemo(
    // CORRECTNESS (F1): `|| 550` turned a NaN altitude (a failed integration,
    // falsy) into 550, so the video-wall pass LUT showed passes at up to 27 deg
    // peak elevation for a frame carrying no altitude at all — a measurement
    // invented from an absent reading. Hand the RAW value to computePasses and
    // let its own `?? DEFAULT_LEO_ALTITUDE_KM` (passLut.ts:137) name the
    // fallback once, in one place.
    () => computePasses(samples, GROUND_STATIONS, { altitudeKm: state.altitudeKm }),
    [samples, state.altitudeKm],
  );
  return (
    <div
      data-testid="videowall-groundtrack"
      className={`h-full w-full min-h-0 flex flex-col gap-2 ${className}`}
    >
      <div className="flex-1 min-h-0">
        <GroundTrackWall
          trackSamples={samples}
          scLat={state.latitudeDeg}
          scLon={state.longitudeDeg}
          altitudeKm={state.altitudeKm}
          compact
          className="h-full"
        />
      </div>
      <PassLutTable passes={passes} />
    </div>
  );
});

// ── tiles ────────────────────────────────────────────────────────────────────

const ClockHero: React.FC = React.memo(function ClockHero() {
  const clock = useMissionClock();
  return (
    <div className="mcc-panel px-4 py-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 h-full">
      <span className="mcc-label text-[12px] leading-tight tracking-[0.25em]">ORBITDECK MISSION CONTROL · MAIN DISPLAY UNIT</span>
      <span
        data-testid="videowall-clock"
        className={`mcc-readout text-3xl font-bold tracking-wider leading-none ${
          clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
        }`}
      >
        {clock.tMinusDisplay ?? clock.metDisplay}
      </span>
      <div className="flex items-center gap-4 text-[12px] leading-tight font-mono tabular-nums">
        <span className="text-mcc-dim">
          TET <span className="mcc-readout">{clock.tetDisplay}</span>
        </span>
        <span className="text-mcc-dim">
          PHASE <span className="text-mcc-nominal">{clock.phase}</span>
        </span>
        <span
          className={`px-1.5 py-0.5 rounded border text-mcc-text ${
            clock.running ? 'border-mcc-nominal' : 'border-mcc-dim text-mcc-dim'
          }`}
        >
          {clock.running ? 'LIVE' : 'STOP'}
        </span>
      </div>
    </div>
  );
});

const StationList: React.FC<{ focusIdx: number }> = React.memo(function StationList({ focusIdx }: { focusIdx: number }) {
  // CORRECTNESS (F5): this used to be `const rows = useMemo(() =>
  // GROUND_STATIONS.map((s) => s.id), [])`. GROUND_STATIONS is a module
  // CONSTANT, so the memo could never invalidate — it recomputed nothing and
  // guarded nothing — and `rows` was read only for `.length`. It was dead
  // indirection over a constant. Read the roster directly: one fewer hook, and
  // the station count is now visibly the roster's own count.
  const stationCount = GROUND_STATIONS.length;
  // An empty roster has nothing to rotate: a bare modulo would be NaN.
  const focusRow = stationCount > 0 ? focusIdx % stationCount : -1;
  return (
    <section
      className="mcc-panel p-2 flex flex-col min-h-0 h-full"
      aria-label="Ground station network rotation"
    >
      <header className="mcc-label flex items-baseline justify-between px-1 pb-1 text-[12px] leading-tight">
        <span className="tracking-[0.2em]">GROUND NETWORK · ISTRAC / DSN</span>
        <span className="tabular-nums">{stationCount} SITES</span>
      </header>
      <ul className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
        {GROUND_STATIONS.map((s, i) => {
          const focused = i === focusRow;
          return (
            <li
              key={s.id}
              data-station={s.id}
              data-focused={focused ? '1' : '0'}
              className={`flex items-center gap-2 px-2 py-1 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent rounded border text-[12px] leading-tight font-mono transition-colors ${
                focused
                  ? 'border-mcc-accent bg-mcc-accent/10 text-mcc-text'
                  : 'border-mcc-line bg-mcc-panel2 text-mcc-dim'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${focused ? 'bg-mcc-info animate-pulse' : 'bg-mcc-line'}`}
                aria-hidden
              />
              <span className="w-12 shrink-0 font-bold tracking-wider text-mcc-text">{s.shortCode}</span>
              <span className="flex-1 truncate uppercase">{s.name}</span>
              <span className="shrink-0 tabular-nums">
                {s.latDeg.toFixed(1)}° {s.lonDeg >= 0 ? 'E' : 'W'} {Math.abs(s.lonDeg).toFixed(1)}°
              </span>
              <span className="shrink-0 uppercase">{s.agency}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
});

// ── wall ─────────────────────────────────────────────────────────────────────

const FOCUS_CYCLE_MS = 8000;
const STATION_ROTATE_MS = 2500;
const TILE_COUNT = 4; // ground wall · alarms · sequencer · stations

export const VideoWall: React.FC<VideoWallProps> = ({ className = '' }) => {
  const [tileFocus, setTileFocus] = useState(0);
  const [stationFocus, setStationFocus] = useState(0);

  // Pause-safe rotation: one effect, both timers cleared on unmount.
  useEffect(() => {
    const tileTimer = window.setInterval(
      () => setTileFocus((i) => (i + 1) % TILE_COUNT),
      FOCUS_CYCLE_MS,
    );
    const stationTimer = window.setInterval(() => {
      const sites = GROUND_STATIONS.length;
      setStationFocus((i) => (sites > 0 ? (i + 1) % sites : 0));
    }, STATION_ROTATE_MS);
    return () => {
      window.clearInterval(tileTimer);
      window.clearInterval(stationTimer);
    };
  }, []);

  const ring = (idx: number): string =>
    tileFocus === idx ? 'ring-1 ring-mcc-accent' : 'ring-0 ring-transparent';

  // K3R-53: the alarm panel and the sequencer are store-subscribing panels, not
  // children of the wall's focus state. Each of them is memoized at its own
  // boundary (they already re-render only when their store slices change), so
  // the wall's 8 s / 2.5 s focus rotations do not re-render them: the tile
  // wrappers below are the only nodes rebuilt on a focus change. `WallGroundTrack`
  // and `ClockHero` are already memoized above; these two complete the set so
  // a focus tick rebuilds four divs, not four panels.
  const MemoMasterAlarmPanel = React.memo(MasterAlarmPanel, (_prev, _next) => true);
  const MemoLaunchSequencer = React.memo(LaunchSequencer, (_prev, _next) => true);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      data-testid="video-wall"
      aria-label="Mission control video wall"
      className={`bg-mcc-void border border-mcc-line rounded-lg p-2 grid grid-cols-4 grid-rows-[auto_1fr_1fr] gap-2 min-h-0 ${className} outline-none`}
    >
      <h1 className="sr-only">Mission Control Video Wall</h1>
      <div className="col-span-4 min-h-0">
        <ClockHero />
      </div>
      <div className={`col-span-2 row-span-2 min-h-0 ${ring(0)}`}>
        <WallGroundTrack />
      </div>
      <div className={`col-span-2 min-h-0 overflow-hidden ${ring(1)}`}>
        <MemoMasterAlarmPanel className="h-full" />
      </div>
      <div className={`col-span-1 min-h-0 ${ring(2)}`}>
        <MemoLaunchSequencer compact className="h-full overflow-hidden" />
      </div>
      <div className={`col-span-1 min-h-0 ${ring(3)}`}>
        <StationList focusIdx={stationFocus} />
      </div>
    </main>
  );
};

export default VideoWall;
