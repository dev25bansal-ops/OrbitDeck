/**
 * M10 (2026-09-18): MccWorkspace — the MCC-mode console shell.
 *
 * Composes the wave-1/2 MCC modules into the mission-control-center layout:
 * a console-position tab bar (FLIGHT/GNC/EPS/TTC/COMMS/SCIENCE, M03), the
 * position's panel roster (ConsoleLayout), and the flight-director right rail
 * — launch/LEOP sequencer (M07), GO/NO-GO status poll (M06) and the A/G voice
 * loop (M09, guarded lazy so the shell survives without it).
 *
 * Pure layout: no business logic, no twinStore writes. Rendered by App when
 * viewMode === 'mcc' (deep link ?view=mcc&console=eps).
 *
 * W5B (2026-09-19): the tab bar carries a LIVE CREW overlay — console seats
 * occupied by multiplayer-room members show a badge (cyan ring + YOU for
 * this console, green dot + name tooltip for others, hollow dot when free),
 * and members beyond the six desks surface as a "+n" standby chip. The
 * derivation is pure (seatOccupancy.ts) and the roster is sourced from the
 * room's session_state_update events (useSeatOccupancy.ts); no room → every
 * seat honestly FREE, never a fabricated crew.
 */
import React, { Suspense, useState } from 'react';
import {
  CONSOLE_POSITIONS,
  getConsolePosition,
  type ConsolePositionId,
} from './consolePositions';
import { initialsOf, occupantLabel } from './seatOccupancy';
import { useSeatOccupancy } from '../../hooks/useSeatOccupancy';
import { ConsoleLayout } from './ConsoleLayout';
import { LaunchSequencer } from './LaunchSequencer';
import { GoNoGoPoll } from './GoNoGoPoll';
import { MissionTimeline } from './MissionTimeline';

// W4B: OS-like floating-window mode (draggable/snap/z-order + taskbar).
// Lazy so the docked default pays nothing for the window chrome.
const WindowManagerShell = React.lazy(() =>
  import('./WindowManagerShell').then((m) => ({ default: m.WindowManagerShell })),
);

// M09 ships alongside this integration; guard the import so the workspace
// renders an honest OFFLINE tile if the module is absent (same pattern the
// VideoWall uses for its sibling tiles).
const VoiceLoop = React.lazy(() =>
  import('./VoiceLoop').then((m) => ({
    default: (m.VoiceLoop ?? m.default) as React.ComponentType<{
      className?: string;
      compact?: boolean;
    }>,
  })),
);
const VoiceLoopOffline: React.FC = () => (
  <div className="mcc-panel p-3 text-[11px] text-mcc-dim font-mono">
    VOICE LOOP — MODULE OFFLINE
  </div>
);

interface MccWorkspaceProps {
  position: ConsolePositionId;
  onPosition: (p: ConsolePositionId) => void;
  className?: string;
}

export const MccWorkspace: React.FC<MccWorkspaceProps> = ({
  position,
  onPosition,
  className = '',
}) => {
  // W4 integration: DOCKED (fixed grid, default) ⇄ WINDOWS (floating OS-like
  // manager). Choice persists across reloads; both modes share the position.
  const [wmMode, setWmMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('orbitdeck.wmMode') === '1';
    } catch {
      return false;
    }
  });
  const toggleWmMode = () => {
    setWmMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('orbitdeck.wmMode', next ? '1' : '0');
      } catch {
        /* jsdom/private mode — in-session only */
      }
      return next;
    });
  };
  const active = getConsolePosition(position);
  // W5B: live crew roster — which console seats the multiplayer room occupies.
  const { seats, overflow, overflowCount } = useSeatOccupancy();
  return (
    <main
      className={`flex-1 min-h-0 flex flex-col gap-2 p-3 ${className}`}
      data-testid="mcc-workspace"
    >
      {/* Console position tab bar — real MCC desks, one click to switch seats */}
      <div
        role="tablist"
        aria-label="Console position"
        className="flex items-center gap-1 shrink-0 overflow-x-auto"
      >
        {CONSOLE_POSITIONS.map((p) => {
          const selected = p.id === position;
          const occ = seats[p.id];
          // W5B occupancy badge: YOU = cyan ring + tag, other = green dot +
          // name in the tooltip, free = dim hollow dot.
          const dotClass = occ
            ? occ.isMe
              ? 'w-2 h-2 rounded-full bg-cyan-400 ring-2 ring-cyan-300/70 shrink-0'
              : 'w-2 h-2 rounded-full bg-emerald-500 shrink-0'
            : 'w-2 h-2 rounded-full border border-mcc-dim/60 shrink-0';
          const seatTip = occ
            ? `${occ.isMe ? 'OCCUPIED BY YOU' : `SEATED: ${occ.occupant}`} · ${initialsOf(occ.occupant)}`
            : 'SEAT FREE';
          return (
            <button
              key={p.id}
              role="tab"
              aria-selected={selected}
              onClick={() => onPosition(p.id)}
              title={`${p.blurb} — ${seatTip}`}
              data-testid={`console-tab-${p.id}`}
              className={`px-3 py-1 rounded-lg border text-[11px] font-mono flex items-center gap-1.5 transition shrink-0 ${
                selected
                  ? 'bg-mcc-accent text-white border-mcc-accent font-bold shadow-sm shadow-blue-600/30'
                  : 'bg-mcc-panel text-mcc-dim border-mcc-line hover:text-mcc-text hover:bg-mcc-panel2'
              }`}
            >
              <span
                aria-hidden
                data-testid={`seat-dot-${p.id}`}
                className={dotClass}
              />
              <span className="font-extrabold tracking-wider">{p.callsign}</span>
              <span className={selected ? 'text-blue-100' : 'text-mcc-dim'}>{p.title}</span>
              {occ?.isMe && (
                <span
                  data-testid={`seat-you-${p.id}`}
                  className={`text-[9px] font-bold px-1 rounded ${
                    selected ? 'bg-white/25 text-white' : 'bg-cyan-500/20 text-cyan-300'
                  }`}
                >
                  YOU
                </span>
              )}
            </button>
          );
        })}
        {/* W5B: crew members beyond the six consoles — "standing by" */}
        {overflowCount > 0 && (
          <span
            data-testid="seat-overflow-chip"
            title={`Standing by (no console): ${overflow.map(occupantLabel).join(', ')}`}
            className="px-1.5 py-0.5 rounded-md border border-mcc-line bg-mcc-panel2 text-[10px] font-mono text-mcc-dim shrink-0"
          >
            +{overflowCount}
          </span>
        )}
        <span className="ml-auto text-[10px] uppercase tracking-wider text-mcc-dim font-mono hidden xl:inline mr-2">
          {active ? `CONSOLE ${active.callsign} — ${active.title}` : 'CONSOLE —'}
        </span>
        {/* W4: docked grid ⇄ floating window manager */}
        <button
          onClick={toggleWmMode}
          aria-pressed={wmMode}
          aria-label={wmMode ? 'Switch to docked console layout' : 'Switch to floating window layout'}
          data-testid="wm-mode-toggle"
          title="Toggle between the fixed console grid and draggable, snappable MCC windows (layout saved per console position)"
          className={`px-3 py-1 rounded-lg border text-[11px] font-mono tracking-wider transition shrink-0 ${
            wmMode
              ? 'bg-mcc-info text-black border-mcc-info font-bold'
              : 'bg-mcc-panel text-mcc-dim border-mcc-line hover:text-mcc-text hover:bg-mcc-panel2'
          }`}
        >
          {wmMode ? '▣ WINDOWS' : '▦ DOCKED'}
        </button>
      </div>

      {wmMode ? (
        <div className="flex-1 min-h-0" data-testid="mcc-window-mode">
          <React.Suspense
            fallback={
              <div className="h-full flex items-center justify-center font-mono text-xs text-mcc-info animate-pulse">
                Starting window manager…
              </div>
            }
          >
            <WindowManagerShell positionId={position} className="h-full" />
          </React.Suspense>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col gap-3">
          <div className="flex-1 min-h-0 grid grid-cols-12 gap-3">
            <section className="col-span-12 xl:col-span-8 min-h-0" aria-label="Console position panels">
              <ConsoleLayout position={position} className="h-full" />
            </section>

            <aside
              className="col-span-12 xl:col-span-4 min-h-0 flex flex-col gap-3 overflow-y-auto pr-0.5"
              aria-label="Flight director rail"
            >
              <LaunchSequencer className="shrink-0" />
              <GoNoGoPoll label="FLIGHT READINESS" className="shrink-0" />
              <Suspense fallback={<VoiceLoopOffline />}>
                <VoiceLoop compact className="shrink-0" />
              </Suspense>
            </aside>
          </div>
          {/* W5E: whole-mission Gantt docked along the bottom (windows mode
              opens it via the START menu instead) */}
          <MissionTimeline className="h-40 shrink-0" />
        </div>
      )}
    </main>
  );
};

export default MccWorkspace;
