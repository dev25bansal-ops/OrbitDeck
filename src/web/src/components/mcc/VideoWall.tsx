/**
 * M03 (2026-09-18): VideoWall — the control-room big screen.
 *
 * Full-bleed grid for the back wall of the MCC: a mission-clock hero strip,
 * the ground-track wall, the master alarm panel, the launch sequencer and a
 * slowly rotating ground-station list. Tiles cycle a focus ring so the wall
 * reads "alive" on a projector with nobody touching it.
 *
 * Concurrent-build discipline: GroundTrackWall and LaunchSequencer are being
 * authored right now by other agents. They are imported through a GUARDED
 * lazy loader — the specifier is a runtime variable so `tsc -b` and the
 * bundle build never resolve a file that may not exist, and any load failure
 * (missing module, missing export) falls back to an honest OFFLINE slot
 * tile. When the real components land with a named export matching the file
 * name (or a default export), they light up with zero changes here.
 *
 * Timers: both rotation intervals are registered in a single effect and
 * cleared on unmount — the wall is pause-safe under StrictMode remounts.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useMissionClock } from '../../hooks/useMissionClock';
import { MasterAlarmPanel } from './MasterAlarmPanel';
import { GROUND_STATIONS } from '../../data/groundStations';

export interface VideoWallProps {
  className?: string;
}

// ── guarded lazy tiles (concurrent-build contract, see header) ──────────────

const OfflineSlot: React.FC<{ label: string }> = ({ label }) => (
  <div
    data-testid={`offline-slot-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
    className="h-full w-full flex flex-col items-center justify-center gap-2 border border-dashed border-mcc-line rounded-lg bg-mcc-void"
  >
    <span className="text-[11px] font-mono font-bold tracking-[0.2em] text-mcc-caution">
      {label} — OFFLINE
    </span>
    <span className="text-[9px] font-mono tracking-widest text-mcc-dim">
      AWAITING MODULE ON SHARED BUS
    </span>
  </div>
);

/**
 * Lazy-load `./Name` by a runtime-computed specifier: TS never resolves it
 * at compile time (so an absent sibling cannot break the build) and the
 * rejection/no-export paths both degrade to an OFFLINE slot.
 */
function guardedWallTile(name: string, label: string): React.LazyExoticComponent<
  React.ComponentType<{ className?: string }>
> {
  const specifier = `./${name}`;
  return React.lazy(() =>
    import(/* @vite-ignore */ specifier)
      .then((mod: { [key: string]: unknown }) => {
        const candidate = mod[name] ?? mod.default;
        if (
          candidate == null ||
          (typeof candidate !== 'function' && typeof candidate !== 'object')
        ) {
          throw new Error(`${name}: no component export`);
        }
        return { default: candidate as React.ComponentType<{ className?: string }> };
      })
      .catch(() => ({ default: () => <OfflineSlot label={label} /> })),
  );
}

const GroundTrackWallTile = guardedWallTile('GroundTrackWall', 'GROUND TRACK WALL');
const LaunchSequencerTile = guardedWallTile('LaunchSequencer', 'LAUNCH SEQUENCER');

// ── tiles ────────────────────────────────────────────────────────────────────

const ClockHero: React.FC = () => {
  const clock = useMissionClock();
  return (
    <div className="mcc-panel px-4 py-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 h-full">
      <span className="mcc-label text-[10px] tracking-[0.25em]">ORBITDECK MISSION CONTROL · MAIN DISPLAY UNIT</span>
      <span
        data-testid="videowall-clock"
        className={`mcc-readout text-3xl font-bold tracking-wider leading-none ${
          clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
        }`}
      >
        {clock.tMinusDisplay ?? clock.metDisplay}
      </span>
      <div className="flex items-center gap-4 text-[10px] font-mono tabular-nums">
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
};

const StationList: React.FC<{ focusIdx: number }> = ({ focusIdx }) => {
  const rows = useMemo(() => GROUND_STATIONS.map((s) => s.id), []);
  return (
    <section
      className="mcc-panel p-2 flex flex-col min-h-0 h-full"
      aria-label="Ground station network rotation"
    >
      <header className="mcc-label flex items-baseline justify-between px-1 pb-1 text-[9px]">
        <span className="tracking-[0.2em]">GROUND NETWORK · ISTRAC / DSN</span>
        <span className="tabular-nums">{rows.length} SITES</span>
      </header>
      <ul className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
        {GROUND_STATIONS.map((s, i) => {
          const focused = i === focusIdx % rows.length;
          return (
            <li
              key={s.id}
              data-station={s.id}
              data-focused={focused ? '1' : '0'}
              className={`flex items-center gap-2 px-2 py-1 rounded border text-[10px] font-mono transition-colors ${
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
};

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
    const stationTimer = window.setInterval(
      () => setStationFocus((i) => (i + 1) % GROUND_STATIONS.length),
      STATION_ROTATE_MS,
    );
    return () => {
      window.clearInterval(tileTimer);
      window.clearInterval(stationTimer);
    };
  }, []);

  const ring = (idx: number): string =>
    tileFocus === idx ? 'ring-1 ring-mcc-accent' : 'ring-0 ring-transparent';

  return (
    <section
      data-testid="video-wall"
      aria-label="Mission control video wall"
      className={`bg-mcc-void border border-mcc-line rounded-lg p-2 grid grid-cols-4 grid-rows-[auto_1fr_1fr] gap-2 min-h-0 ${className}`}
    >
      <div className="col-span-4 min-h-0">
        <ClockHero />
      </div>
      <div className={`col-span-2 row-span-2 min-h-0 ${ring(0)}`}>
        <React.Suspense fallback={<OfflineSlot label="GROUND TRACK WALL" />}>
          <GroundTrackWallTile className="h-full w-full" />
        </React.Suspense>
      </div>
      <div className={`col-span-2 min-h-0 overflow-hidden ${ring(1)}`}>
        <MasterAlarmPanel className="h-full" />
      </div>
      <div className={`col-span-1 min-h-0 ${ring(2)}`}>
        <React.Suspense fallback={<OfflineSlot label="LAUNCH SEQUENCER" />}>
          <LaunchSequencerTile className="h-full w-full" />
        </React.Suspense>
      </div>
      <div className={`col-span-1 min-h-0 ${ring(3)}`}>
        <StationList focusIdx={stationFocus} />
      </div>
    </section>
  );
};

export default VideoWall;
