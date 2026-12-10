/**
 * MccWorkspace — the MCC-mode console shell.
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
 * W5B: the tab bar carries a LIVE CREW overlay — console seats
 * occupied by multiplayer-room members show a badge (teal dot + You for
 * this console, green dot + name tooltip for others, hollow dot when free),
 * and members beyond the six desks surface as a "+n" standby chip. The
 * derivation is pure (seatOccupancy.ts) and the roster is sourced from the
 * room's session_state_update events (useSeatOccupancy.ts); no room → every
 * seat honestly FREE, never a fabricated crew.
 *
 * A11Y — roving tabindex + tabpanel contract (audited):
 * role="tablist" has NO tabIndex on the container itself (the roving
 * tabindex lives on the tabs: only the selected tab is tabbable, every
 * other tab is tabbable=-1). ArrowLeft/ArrowRight move focus AND selection
 * together (automatic activation, matching the click path) with wrap-around.
 * Each docked tab controls its own tabpanel; inactive panels are hidden and
 * do not mount console contents. In WINDOWS mode the docked panels are
 * unmounted, so aria-controls is withheld rather than left dangling.
 */
import React, { Suspense, useRef, useState } from 'react';
import { RouteErrorBoundary } from '../ErrorBoundary/RouteErrorBoundary';
import {
  CONSOLE_POSITIONS,
  CONSOLE_POSITION_IDS,
  getConsolePosition,
  type ConsolePositionId,
} from './consolePositions';
import { initialsOf, occupantLabel } from './seatOccupancy';
import { useSeatOccupancy } from '../../hooks/useSeatOccupancy';
import { ConsoleLayout, TileFallback } from './ConsoleLayout';
import { LaunchSequencer } from './LaunchSequencer';
import { GoNoGoPoll } from './GoNoGoPoll';
import { MissionTimeline } from './MissionTimeline';
import { useTwinSlice } from '../../state/twinStoreHooks';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { setActiveConsolePosition } from './panelRegistry';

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
  <div className="mcc-panel p-4 text-sm text-mcc-dim">
    Voice loop unavailable.
  </div>
);

const dockedPanelId = (position: ConsolePositionId): string => `mcc-tabpanel-${position}`;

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
  // B08 m9 handoff: DOCKED mode also drives the telemetry-strips roster so a
  // seat switch updates windowed STRIPS panels without re-entering WINDOWS.
  React.useEffect(() => {
    setActiveConsolePosition(position);
  }, [position]);
  // W7 integration: feed the docked MissionTimeline a live ground track so the
  // C03 REV lane lights up. ~1 Hz slice + 10 s memo (same discipline as the
  // map tiles); SGP4 when the bus carries a TLE (mccTrack decides).
  const trackState = useTwinSlice(
    (s) => s.state,
    (st) => `t${Math.floor(st.timestamp / 1000)}`,
  );
  const trackMemoKey = Math.floor(trackState.missionTimeSeconds / 10);
  const trackSamples = React.useMemo(
    () => deriveTrackSamples(trackState),
    // W59 (BUG-COLD-TWIN): `modelId` is read in the DEPENDENCY ARRAY, i.e. it
    // is evaluated during render BEFORE the memo body runs. A COLD twin can
    // commit a frame before its spacecraft model exists, and the unguarded
    // `.id` threw a TypeError there — taking down the ENTIRE workspace (tab
    // bar, seat roster, docked console, timeline) instead of letting
    // deriveTrackSamples reach its own honest no-track face. This is the same
    // read panelRegistry.ts:154 guards for K3-28; the two must not drift.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trackMemoKey, trackState.spacecraftModel?.id],
  );
  // A02 MINOR-5: proper tablist keyboard contract — ArrowLeft/ArrowRight move
  // selection + focus with wrap-around (automatic activation: every tab switch
  // dispatches onPosition, matching the click path). Ids come straight from
  // the roster tuple, so keyboard order always matches rendered tab order.
  // Roving tabindex is on the tabs themselves: only the selected tab renders
  // tabIndex={0}; every other tab is tabIndex={-1} so a keyboard user lands
  // on exactly one tab stop no matter how many desks exist, then arrows from
  // there. (Previously the container itself was not tabbable and its handler
  // lived on the tablist div, which meant the handler only fired when focus
  // happened to be somewhere inside it — arrow keys while focus sat on a tab
  // still worked via bubbling, but the tablist container was a dead tab
  // stop the contract claimed was interactive.)
  const tablistRef = useRef<HTMLDivElement>(null);
  const onTablistKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const ids = CONSOLE_POSITION_IDS;
    const current = Math.max(0, ids.indexOf(position));
    const step = event.key === 'ArrowRight' ? 1 : ids.length - 1;
    const next = ids[(current + step) % ids.length];
    onPosition(next);
    tablistRef.current
      ?.querySelector<HTMLElement>(`[data-testid="console-tab-${next}"]`)
      ?.focus();
  };
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className={`flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 lg:gap-6 lg:px-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info ${className}`}
      data-testid="mcc-workspace"
    >
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-5 gap-y-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-mcc-dim">
            Mission control{active ? ` / ${active.callsign}` : ''}
          </p>
          <h1 className="mt-1 text-[26px] font-semibold leading-tight tracking-tight text-mcc-text lg:text-[32px]">
            {active?.title ?? 'Mission control workspace'}
          </h1>
        </div>
        <button
          onClick={toggleWmMode}
          aria-pressed={wmMode}
          aria-label={wmMode ? 'Switch to docked console layout' : 'Switch to floating window layout'}
          data-testid="wm-mode-toggle"
          title="Toggle between the fixed console grid and draggable, snappable MCC windows — layout saved per console position; mode is global"
          className="od-control shrink-0"
        >
          <span aria-hidden="true">{wmMode ? '▣' : '▦'}</span>
          {wmMode ? 'Floating windows' : 'Docked layout'}
        </button>
      </header>
      {/* Crew overflow and layout actions remain outside the roving tablist. */}
      <div className="grid shrink-0 min-w-0 gap-2">
        <div
          ref={tablistRef}
          role="tablist"
          aria-label="Console position"
          onKeyDown={onTablistKeyDown}
          className="grid min-w-0 grid-cols-3 gap-1 rounded-lg border border-mcc-line bg-mcc-panel p-1.5 md:grid-cols-6"
        >
          {CONSOLE_POSITIONS.map((p) => {
            const selected = p.id === position;
            const occ = seats[p.id];
            // W5B occupancy badge: You = teal dot + label, other = green dot +
            // name in the tooltip, free = dim hollow dot.
            // Architecture pass: crew identity is tokenized (--color-mcc-crew),
            // occupants read nominal-green — no raw palette classes left in the
            // console tab strip.
            const dotClass = occ
              ? occ.isMe
                ? 'w-2 h-2 rounded-full bg-mcc-crew ring-2 ring-mcc-crew/70 shrink-0'
                : 'w-2 h-2 rounded-full bg-mcc-nominal shrink-0'
              : 'w-2 h-2 rounded-full border border-mcc-dim/60 shrink-0';
            const seatTip = occ
              ? `${occ.isMe ? 'OCCUPIED BY YOU' : `SEATED: ${occ.occupant}`} · ${initialsOf(occ.occupant)}`
              : 'SEAT FREE';
            return (
              <button
                key={p.id}
                role="tab"
                aria-selected={selected}
                // A11Y: the tabpanel's aria-labelledby names this id. Without it
                // that relation dangled and the tabpanel had an empty name.
                id={`console-tab-${p.id}`}
                // Roving tabindex: the selected tab is the only tabbable tab.
                tabIndex={selected ? 0 : -1}
                aria-controls={wmMode ? undefined : dockedPanelId(p.id)}
                onClick={() => onPosition(p.id)}
                title={`${p.blurb} — ${seatTip}`}
                data-testid={`console-tab-${p.id}`}
                className="mcc-tab min-h-[40px] min-w-0 cursor-pointer px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent after:inset-0 aria-selected:rounded-t-md aria-selected:bg-mcc-panel2"
              >
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] font-semibold">
                  <span aria-hidden data-testid={`seat-dot-${p.id}`} className={dotClass} />
                  {p.callsign}
                </span>
                <span className="sr-only text-[13px] leading-tight text-mcc-dim lg:not-sr-only lg:block">{p.title}</span>
                {/* The occupant's NAME must reach assistive tech, not only the
                    title tooltip: render it sr-only for other-seated seats
                    (the "You" badge below already speaks for the own seat). */}
                {occ && !occ.isMe && (
                  <span data-testid={`seat-occupant-${p.id}`} className="sr-only">
                    {`Seated: ${occ.occupant}`}
                  </span>
                )}
                {occ?.isMe && (
                  <span
                    data-testid={`seat-you-${p.id}`}
                    className="block text-[13px] font-medium leading-tight text-mcc-crew"
                  >
                    You
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {/* W5B: crew members beyond the six consoles — "standing by" */}
        {overflowCount > 0 && (
          <span
            data-testid="seat-overflow-chip"
            title={`Standing by (no console): ${overflow.map(occupantLabel).join(', ')}`}
            // A02 NIT: the bare "+n" glyph needs a spoken name.
            aria-label={`${overflowCount} crew standing by without a console`}
            className="justify-self-start rounded-md bg-mcc-panel2 px-2 py-1 text-[13px] text-mcc-dim"
          >
            +{overflowCount} crew standing by
          </span>
        )}
      </div>

      {wmMode ? (
        <div className="flex min-h-[25rem] min-w-0 flex-1 flex-col" data-testid="mcc-window-mode">
          {/* A02 MAJOR-2 (MINOR-4): a rejected lazy import throws PAST the
              Suspense fallback up to the route boundary and blanks the whole
              workspace — catch it here with an honest offline panel instead. */}
          <RouteErrorBoundary
            routeName="/mcc:window-manager"
            fallback={
              <div className="h-full mcc-panel p-3 text-sm text-mcc-dim flex items-center justify-center">
                Window manager unavailable. Switch back to the docked layout above.
              </div>
            }
          >
            <React.Suspense fallback={<TileFallback title="window manager" />}>
              <WindowManagerShell positionId={position} className="flex-1" />
            </React.Suspense>
          </RouteErrorBoundary>
        </div>
      ) : (
        <div className="grid shrink-0 min-w-0 gap-6 pb-2">
          {/* Two columns from lg (1024px), not xl: below xl the rail —
              which holds BEGIN COUNTDOWN — stacked below the whole console,
              so the desk card's "Press BEGIN COUNTDOWN…" instruction pointed
              at a button under the fold. At lg the rail sits beside the
              desk and the instruction resolves on screen. */}
          <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {/* Keep ConsoleLayout's existing mcc-console-* landmark and
                mount its contents only for the selected position. */}
            <section
              className="min-w-0"
              id={dockedPanelId(position)}
              role="tabpanel"
              aria-labelledby={`console-tab-${position}`}
            >
              <ConsoleLayout position={position} />
            </section>
            {CONSOLE_POSITION_IDS.filter((id) => id !== position).map((id) => (
              <section
                key={id}
                id={dockedPanelId(id)}
                role="tabpanel"
                aria-labelledby={`console-tab-${id}`}
                hidden
              />
            ))}

            <aside
              id="flight-director-rail"
              className="grid min-w-0 gap-4"
              aria-label="Flight director rail"
            >
              <h2 className="border-b border-mcc-line pb-2 text-lg font-semibold text-mcc-text">Flight operations</h2>
              <LaunchSequencer className="min-w-0" />
              <GoNoGoPoll label="FLIGHT READINESS" className="min-w-0" />
              {/* A02 MAJOR-2: a rejected lazy import escapes the Suspense
                  fallback to the route boundary — isolate it so the rail
                  degrades to the honest OFFLINE tile instead. */}
              <RouteErrorBoundary routeName="/mcc:voice-loop" fallback={<VoiceLoopOffline />}>
                <Suspense fallback={<VoiceLoopOffline />}>
                  <VoiceLoop compact className="shrink-0" />
                </Suspense>
              </RouteErrorBoundary>
            </aside>
          </div>
          {/* Windowed mode opens the same timeline from its panel menu. */}
          <MissionTimeline className="min-w-0" trackSamples={trackSamples} />
        </div>
      )}
    </main>
  );
};

export default MccWorkspace;
