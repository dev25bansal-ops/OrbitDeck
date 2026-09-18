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
 */
import React, { Suspense } from 'react';
import {
  CONSOLE_POSITIONS,
  getConsolePosition,
  type ConsolePositionId,
} from './consolePositions';
import { ConsoleLayout } from './ConsoleLayout';
import { LaunchSequencer } from './LaunchSequencer';
import { GoNoGoPoll } from './GoNoGoPoll';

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
  const active = getConsolePosition(position);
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
          return (
            <button
              key={p.id}
              role="tab"
              aria-selected={selected}
              onClick={() => onPosition(p.id)}
              title={p.blurb}
              data-testid={`console-tab-${p.id}`}
              className={`px-3 py-1 rounded-lg border text-[11px] font-mono flex items-center gap-1.5 transition shrink-0 ${
                selected
                  ? 'bg-mcc-accent text-white border-mcc-accent font-bold shadow-sm shadow-blue-600/30'
                  : 'bg-mcc-panel text-mcc-dim border-mcc-line hover:text-mcc-text hover:bg-mcc-panel2'
              }`}
            >
              <span className="font-extrabold tracking-wider">{p.callsign}</span>
              <span className={selected ? 'text-blue-100' : 'text-mcc-dim'}>{p.title}</span>
            </button>
          );
        })}
        <span className="ml-auto text-[10px] uppercase tracking-wider text-mcc-dim font-mono hidden xl:inline">
          {active ? `CONSOLE ${active.callsign} — ${active.title}` : 'CONSOLE —'}
        </span>
      </div>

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
    </main>
  );
};

export default MccWorkspace;
