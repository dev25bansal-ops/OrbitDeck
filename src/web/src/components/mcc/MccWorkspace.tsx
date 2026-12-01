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
 * occupied by multiplayer-room members show a badge (cyan ring + YOU for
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
 * Each tab carries aria-controls pointing at its docked panel id; the
 * docked <section> owns that id and role="tabpanel" + aria-labelledby, and
 * carries a visible heading so the panel has its own accessible name. In
 * WINDOWS mode the docked panel is unmounted, so aria-controls is withheld
 * and there is no tabpanel — the relation is honestly absent, not dangling.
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
import { ConsoleLayout } from './ConsoleLayout';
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
  <div className="mcc-panel p-3 text-[12px] leading-tight text-mcc-dim font-mono">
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
      className={`flex-1 min-h-0 flex flex-col gap-2 p-3 ${className} outline-none`}
      data-testid="mcc-workspace"
    >
      <h1 className="sr-only">Mission Control Center Workspace</h1>
      {/* Console position tab bar — real MCC desks, one click to switch seats.
          A02 MINOR-5: the role="tablist" now contains ONLY the six tabs; the
          crew overflow chip, the console status label and the WM-mode toggle
          are siblings in the same bar (non-tab children inside a tablist
          break the AT contract). */}
      <div className="flex items-center gap-1 shrink-0 border-b border-mcc-line">
        <div
          ref={tablistRef}
          role="tablist"
          aria-label="Console position"
          onKeyDown={onTablistKeyDown}
          className="flex items-center min-w-0 overflow-x-auto mcc-hscroll"
        >
        {CONSOLE_POSITIONS.map((p) => {
          const selected = p.id === position;
          const occ = seats[p.id];
          // W5B occupancy badge: YOU = cyan ring + tag, other = green dot +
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
              // A02 MINOR-5: point each tab at its ConsoleLayout panel id;
              // in WINDOWS mode the docked panel is not mounted, so the
              // relation is honestly withheld.
              aria-controls={wmMode ? undefined : `mcc-console-${p.id}`}
              onClick={() => onPosition(p.id)}
              title={`${p.blurb} — ${seatTip}`}
              data-testid={`console-tab-${p.id}`}
              className={`mcc-tab px-3 py-2 min-h-[34px] text-[12px] leading-tight font-mono flex items-center gap-2 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                selected ? 'font-semibold' : ''
              }`}
            >
              <span
                aria-hidden
                data-testid={`seat-dot-${p.id}`}
                className={dotClass}
              />
              <span className="tracking-[0.1em] text-[11px]">{p.callsign}</span>
              <span className="text-[11px] opacity-70">{p.title}</span>
              {occ?.isMe && (
                <span
                  data-testid={`seat-you-${p.id}`}
                  className="text-[9px] leading-tight font-bold px-1 py-px bg-mcc-crew/20 text-mcc-crew tracking-wider"
                >
                  YOU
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
            className="px-1.5 py-0.5 border border-mcc-line bg-mcc-panel2 text-[12px] leading-tight font-mono text-mcc-dim shrink-0"
          >
            +{overflowCount}
          </span>
        )}
        <span className="ml-auto text-[12px] leading-tight uppercase tracking-wider text-mcc-dim font-mono hidden xl:inline mr-2">
          {active ? `CONSOLE ${active.callsign} — ${active.title}` : 'CONSOLE —'}
        </span>
        {/* W4: docked grid ⇄ floating window manager */}
        <button
          onClick={toggleWmMode}
          aria-pressed={wmMode}
          aria-label={wmMode ? 'Switch to docked console layout' : 'Switch to floating window layout'}
          data-testid="wm-mode-toggle"
          title="Toggle between the fixed console grid and draggable, snappable MCC windows — layout saved per console position; mode is global"
          className={`px-3 py-1.5 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent border text-[12px] leading-tight font-mono tracking-wider transition-colors duration-200 cursor-pointer shrink-0 ${
            wmMode
              ? 'bg-mcc-info text-black border-mcc-info font-bold'
              : 'bg-mcc-panel text-mcc-dim border-mcc-line hover:text-mcc-text hover:bg-mcc-panel2 hover:border-mcc-dim/50'
          }`}
        >
          {wmMode ? '▣ WINDOWS' : '▦ DOCKED'}
        </button>
      </div>

      {wmMode ? (
        <div className="flex-1 min-h-0" data-testid="mcc-window-mode">
          {/* A02 MAJOR-2 (MINOR-4): a rejected lazy import throws PAST the
              Suspense fallback up to the route boundary and blanks the whole
              workspace — catch it here with an honest offline panel instead. */}
          <RouteErrorBoundary
            routeName="/mcc:window-manager"
            fallback={
              <div className="h-full mcc-panel p-3 text-[11px] text-mcc-dim font-mono flex items-center justify-center">
                WINDOW MANAGER — MODULE OFFLINE (switch back to DOCKED above)
              </div>
            }
          >
            <React.Suspense
              fallback={
                <div className="h-full flex items-center justify-center font-mono text-xs text-mcc-info animate-pulse motion-reduce:animate-none">
                  Starting window manager…
                </div>
              }
            >
              <WindowManagerShell positionId={position} className="h-full" />
            </React.Suspense>
          </RouteErrorBoundary>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col gap-3">
          <div className="flex-1 min-h-0 grid grid-cols-12 gap-3">
            {/* tabpanel: named by its tab via aria-labelledby. It does NOT own
                the `mcc-console-<id>` id — ConsoleLayout's docked <section>
                owns that landmark (see ConsoleLayout.tsx:591 and the e2e specs
                that probe #mcc-console-FLIGHT), so the selected tab's
                aria-controls resolves to exactly one element, never two. */}
            <section
              className="col-span-12 xl:col-span-8 min-h-0"
              role="tabpanel"
              aria-labelledby={`console-tab-${position}`}
            >
              <h2 className="sr-only">{`${active?.callsign ?? position} console panel`}</h2>
              <ConsoleLayout position={position} className="h-full" />
            </section>

            <aside
              className="col-span-12 xl:col-span-4 min-h-0 flex flex-col gap-3"
              aria-label="Flight director rail"
            >
              {/* The rail is height-constrained (one viewport column), so its
                  two tall panels SHARE the height and scroll internally —
                  previously both were shrink-0, the stack grew to ~830 px in a
                  620 px column, and the voice loop fell below the fold. */}
              <LaunchSequencer className="flex-1 min-h-0 overflow-y-auto" />
              <GoNoGoPoll label="FLIGHT READINESS" className="flex-1 min-h-0 overflow-y-auto" />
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
          {/* W5E: whole-mission Gantt docked along the bottom (windows mode
              opens it via the START menu instead). Architecture pass: the old
              fixed h-40 was shorter than the content-sized lane stack (axis +
              up to 5 lanes ≈ 168px + header), so the EPS/GS lanes were clipped
              behind the replay bar — the strip now takes its natural height
              and the console grid above absorbs the squeeze via its own
              internal scroll. */}
          <MissionTimeline className="shrink-0 max-h-[32vh] overflow-hidden" trackSamples={trackSamples} />
        </div>
      )}
    </main>
  );
};

export default MccWorkspace;
