/**
 * M03 (2026-09-18): VideoWall — the control-room big screen.
 *
 * Full-bleed grid for the back wall of the MCC: a mission-clock hero strip,
 * the ground-track wall, the master alarm panel, the launch sequencer and a
 * subsystem-health strip. Tiles cycle a focus ring so the wall reads "alive" on
 * a projector with nobody touching it.
 *
 * M10 integration: the concurrent-build guard is retired — GroundTrackWall
 * (with a live model-derived track + pass LUT) and the compact LaunchSequencer
 * are docked directly.
 *
 * Timers: the focus-rotation interval is registered in a single effect and
 * cleared on unmount — the wall is pause-safe under StrictMode remounts. It
 * never starts when the viewer asked for reduced motion
 * (`prefers-reduced-motion: reduce`), and the wall-chrome control can pause or
 * resume it at any time (WCAG 2.2.2 Pause, Stop, Hide): an automatically
 * advancing focus ring is exactly the movement that rule covers.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useMissionClock } from '../../hooks/useMissionClock';
import { selectKp, useTelemetryStore } from '../../state/telemetryStore';
import { MasterAlarmPanel } from './MasterAlarmPanel';
// M10 integration: the concurrent-build window is closed — both sibling
// modules shipped (798f558), so the wall docks them directly with LIVE data.
import { GroundTrackWall } from './GroundTrackWall';
import { LaunchSequencer, PHASE_LABEL } from './LaunchSequencer';
import { PassLutTable } from './PassLutTable';
import { GROUND_STATIONS } from '../../data/groundStations';
import { SubsystemStrip } from './SubsystemStrip';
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
 *  Audit Med (K3R-53): the wall re-renders every 8 s focus tick, and
 *  `WallGroundTrack` is the expensive one — it renders `GroundTrackWall` (a
 *  full map) and `PassLutTable`. Wrapping it in `React.memo` is what stops the
 *  focus ring from re-rendering a map the operator never interacts with, twice
 *  a cycle, forever. The wrapper divs carry the ring class and are NOT
 *  memoized, so the ring still moves. */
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
    // oxlint-disable react-hooks/exhaustive-deps -- intentional 10s-window memo keyed on memoKey, not per-tick `state` (see comment below)
    () => deriveTrackSamples(state),
    // CORRECTNESS (F2): `state.spacecraftModel.id` sat in the DEPENDENCY ARRAY,
    // so it threw BEFORE deriveTrackSamples could reach its own honest
    // no-track face — a COLD twin (the store commits a frame before the
    // spacecraft model exists) took the whole tile down with a TypeError.
    // `?.` matches the guard already shipped at MccWorkspace.tsx:119 and
    // panelRegistry.ts:154; this site had simply drifted.
    [memoKey, state.spacecraftModel?.id],
    // oxlint-enable react-hooks/exhaustive-deps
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
  // C09 (W3): Kp storm watch. Mirrors ConsoleLayout's map tile EXACTLY — the
  // same selectKp slice and the same memo shape — so the wall's ground track and
  // the console's ground track cannot disagree about the storm overlay. Before
  // this wiring the wall silently omitted the overlay the director's view had.
  const kp = useTelemetryStore(selectKp);
  const kpReading = useMemo(() => {
    if (kp == null) return undefined;
    return {
      kp: kp.latest?.kp ?? null,
      timestampMs: kp.latest?.timestamp ? Date.parse(kp.latest.timestamp) : null,
      fetchedAtMs: kp.fetchedAt ? Date.parse(kp.fetchedAt) : null,
    };
  }, [kp]);
  return (
    <div
      data-testid="videowall-groundtrack"
      className={`grid min-h-0 min-w-0 grid-rows-[minmax(18rem,1fr)_auto] gap-3 ${className}`}
    >
      <div className="min-h-0 min-w-0">
        <GroundTrackWall
          trackSamples={samples}
          scLat={state.latitudeDeg}
          scLon={state.longitudeDeg}
          altitudeKm={state.altitudeKm}
          kpReading={kpReading}
          nowMs={state.timestamp}
          className="h-full"
        />
      </div>
      {/* Keep a long pass table scrollable without shrinking the map. */}
      <div className="min-w-0 max-h-56 overflow-auto">
        <PassLutTable passes={passes} nowMs={state.timestamp} trackAvailable={samples.length > 0} />
      </div>
    </div>
  );
});

// ── tiles ────────────────────────────────────────────────────────────────────

const ClockHero: React.FC = React.memo(function ClockHero() {
  const clock = useMissionClock();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
      <div>
        <p className="text-[13px] font-medium text-mcc-dim">Mission clock</p>
        <p
          data-testid="videowall-clock"
          className={`mcc-readout mt-1 text-[28px] font-semibold leading-none tracking-tight sm:text-[36px] ${
            clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
          }`}
        >
          {clock.tMinusDisplay ?? clock.metDisplay}
        </p>
      </div>
      <dl className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
        <div><dt className="text-mcc-dim">TET</dt><dd className="mcc-readout">{clock.tetDisplay}</dd></div>
        <div><dt className="text-mcc-dim">Phase</dt><dd className="font-medium">{PHASE_LABEL[clock.phase]}</dd></div>
      </dl>
      <span
        role="status"
        aria-live="polite"
        aria-label={`Mission clock ${clock.running ? 'running' : 'stopped'}`}
        className={`rounded-md border px-2 py-1 text-[13px] font-medium ${
          clock.running ? 'border-mcc-nominal text-mcc-nominal' : 'border-mcc-line-strong text-mcc-dim'
        }`}
      >
        {clock.running ? 'Running' : 'Stopped'}
      </span>
    </div>
  );
});

// K3R-53: the alarm panel and the sequencer are store-subscribing panels, not
// children of the wall's focus state. Each is memoized at MODULE scope (it was
// built inside VideoWall's render body, so every 8 s focus tick minted new
// component types and React remounted both panels, flickering the wall). With
// the wrappers hoisted, a focus tick rebuilds four divs, not four panels.
const MemoMasterAlarmPanel = React.memo(MasterAlarmPanel, () => true);
const MemoLaunchSequencer = React.memo(LaunchSequencer, () => true);

// ── wall ─────────────────────────────────────────────────────────────────────

const FOCUS_CYCLE_MS = 8000;
const TILE_COUNT = 4; // ground wall · alarms · sequencer · subsystems

/** Reduced-motion guard (same pattern as LandingView.tsx). jsdom (and any
 *  browser without matchMedia) is treated as "no preference" — the try/catch
 *  keeps a missing/stubbed API from taking the wall down. */
function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export const VideoWall: React.FC<VideoWallProps> = ({ className = '' }) => {
  const [tileFocus, setTileFocus] = useState(0);
  // W1: an automatically advancing focus ring is exactly the movement WCAG
  // 2.2.2 covers. Start paused when the viewer asked for reduced motion; the
  // chrome button still lets them opt back in (a user-initiated animation is
  // permitted).
  const [rotating, setRotating] = useState(() => !prefersReducedMotion());

  // Pause-safe rotation: one effect, cleared on unmount AND whenever paused.
  useEffect(() => {
    if (!rotating) return undefined;
    const tileTimer = window.setInterval(
      () => setTileFocus((i) => (i + 1) % TILE_COUNT),
      FOCUS_CYCLE_MS,
    );
    return () => {
      window.clearInterval(tileTimer);
    };
  }, [rotating]);

  const ring = (idx: number): string =>
    tileFocus === idx ? 'ring-1 ring-mcc-accent' : 'ring-0 ring-transparent';


  return (
    <main
      id="main-content"
      tabIndex={-1}
      data-testid="video-wall"
      aria-label="Mission control video wall"
      className={`min-h-0 min-w-0 overflow-y-auto bg-mcc-void px-4 py-4 lg:px-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info ${className}`}
    >
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3 lg:mb-6">
        <div>
          <p className="text-[13px] font-medium text-mcc-dim">Mission control</p>
          <h1 className="mt-1 text-[26px] font-semibold leading-tight tracking-tight lg:text-[32px]">Video wall</h1>
        </div>
        {/* WCAG 2.2.2: the operator can stop focus rotation without leaving the wall. */}
        <button
          type="button"
          data-testid="videowall-rotation-toggle"
          aria-pressed={!rotating}
          onClick={() => setRotating((r) => !r)}
          className="od-control"
        >
          {rotating ? 'Pause rotation' : 'Resume rotation'}
        </button>
      </header>
      <div className="grid min-w-0 items-start gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:gap-6">
        <div className="mcc-panel min-w-0 p-4 md:col-span-2">
          <ClockHero />
        </div>
        <div className={`min-w-0 rounded-lg md:col-span-2 xl:col-span-1 xl:row-span-3 xl:self-stretch ${ring(0)}`}>
          <WallGroundTrack className="h-full" />
        </div>
        <div className={`min-w-0 overflow-hidden rounded-lg ${ring(1)}`}>
          <MemoMasterAlarmPanel className="h-full" />
        </div>
        <div className={`min-w-0 rounded-lg ${ring(2)}`}>
          <MemoLaunchSequencer compact className="min-w-0" />
        </div>
        {/* UNIFICATION: the fourth tile used to repeat the ground station roster,
            which the ground-track tile beside it already carries (and which the
            header strip also names). A wall's fourth quadrant is worth far more
            showing whether the SUBSYSTEMS are healthy — state no other wall tile
            answers. Grouping comes from data/subsystems.ts, so this tile and the
            MCC strip bank cannot disagree about what "EPS" means. */}
        <div className={`min-w-0 rounded-lg md:col-span-2 xl:col-span-1 ${ring(3)}`}>
          <SubsystemStrip className="h-full" />
        </div>
      </div>
    </main>
  );
};

export default VideoWall;
