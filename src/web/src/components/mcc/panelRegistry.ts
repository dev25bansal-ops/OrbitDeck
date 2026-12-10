/**
 * W4B (2026-09-19): panelRegistry — the catalogue of panels the MCC window
 * manager can dock into a window. One entry per panel id: default title,
 * open size, min resize size, and a React.lazy-friendly async `load()`.
 *
 * All bodies converge on `ComponentType<{ className?: string }>`: panels that
 * need more (compact mode, pre-bound FLIGHT channels) get a thin wrapper
 * created INSIDE the lazy boundary so StackedStripPanel/VoiceLoop/etc. never
 * enter the main chunk.
 *
 * A01 MAJOR-3: 'command-console' shipped with W4C — the widened
 * `@vite-ignore` specifier could NOT resolve in a production build (TCC was
 * permanently OFFLINE there), so it is now a plain static `import()` like
 * every other panel: Vite code-splits it, TS checks the contract.
 *
 * A01 m9: 'telemetry-strips' resolves its roster against the ACTIVE console
 * position (setActiveConsolePosition) at RENDER time instead of hardcoding
 * FLIGHT; the shell (and MccWorkspace) feed the position on mount/switch.
 */
import React, { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { TelemetrySnapshot } from '../../types/replay';
import { subscribeRecording, getRecordingRevision } from '../../state/recordingStore';
import { subscribeProfileChanged, getProfileRevision } from '../../data/channelResolver';

// ── contract ─────────────────────────────────────────────────────────────────

/** Props every registry body receives (window chrome owns sizing). */
export type PanelBodyProps = { className?: string };

export interface PanelDef {
  title: string;
  /** Default open size (px). */
  size: { w: number; h: number };
  /** Minimum size enforced by the resize handles. */
  minSize?: { w: number; h: number };
  /** React.lazy-compatible loader (module shape: { default: Comp }). */
  load: () => Promise<{ default: ComponentType<PanelBodyProps> }>;
}

// ── active console position (m9) ───────────────────────────────────────────

/**
 * A01 m9: the console position the WINDOW MANAGER is currently showing.
 * WindowManagerShell sets it on mount/positionId change (MccWorkspace should
 * too, so the docked↔windows switch keeps it fresh); the telemetry-strips
 * wrapper reads it at render time. Default FLIGHT keeps every existing
 * consumer's behavior when nobody has called the setter.
 */
/** The position every consumer sees before any shell has reported one. */
const DEFAULT_CONSOLE_POSITION = 'FLIGHT';

let activeConsolePosition = DEFAULT_CONSOLE_POSITION;
const activeConsolePositionListeners = new Set<() => void>();

export function setActiveConsolePosition(pos: string): void {
  if (typeof pos !== 'string' || pos.trim() === '') return;
  const next = pos.toUpperCase();
  if (next === activeConsolePosition) return;
  activeConsolePosition = next;
  for (const listener of activeConsolePositionListeners) listener();
}

export function getActiveConsolePosition(): string {
  return activeConsolePosition;
}

/**
 * K3-26: restore the shipped default. Two independent callers write this
 * store (MccWorkspace on position switch, WindowManagerShell on mount), and
 * nothing could put it back - so every suite that touched it hand-rolled
 * `setActiveConsolePosition('FLIGHT')` in its afterEach, and any suite that
 * forgot inherited the previous test's console. Symmetric with
 * `holdCoordinator.reset()` (launchSequence.ts): a no-op when the store is
 * already at the default, so subscribers are not woken for nothing.
 */
export function resetActiveConsolePosition(): void {
  setActiveConsolePosition(DEFAULT_CONSOLE_POSITION);
}

function subscribeActiveConsolePosition(listener: () => void): () => void {
  activeConsolePositionListeners.add(listener);
  return () => activeConsolePositionListeners.delete(listener);
}

// ── registry ─────────────────────────────────────────────────────────────────

export const PANEL_REGISTRY: Record<string, PanelDef> = {
  'master-alarm': {
    title: 'MASTER ALARM',
    size: { w: 430, h: 360 },
    minSize: { w: 300, h: 220 },
    load: () =>
      import('./MasterAlarmPanel').then((m) => ({ default: m.MasterAlarmPanel })),
  },

  sequencer: {
    title: 'LAUNCH SEQUENCER',
    size: { w: 380, h: 420 },
    minSize: { w: 280, h: 260 },
    load: () =>
      import('./LaunchSequencer').then((m) => ({
        // Windowed mode = video-wall compact tile (clock + next milestones).
        default: (props: PanelBodyProps) =>
          React.createElement(m.LaunchSequencer, { ...props, compact: true }),
      })),
  },

  poll: {
    title: 'GO / NO-GO POLL',
    size: { w: 470, h: 430 },
    minSize: { w: 340, h: 280 },
    load: () => import('./GoNoGoPoll').then((m) => ({ default: m.GoNoGoPoll })),
  },

  'voice-loop': {
    title: 'VOICE LOOP',
    size: { w: 430, h: 340 },
    minSize: { w: 300, h: 220 },
    load: () =>
      import('./VoiceLoop').then((m) => ({
        default: (props: PanelBodyProps) =>
          React.createElement(m.VoiceLoop, { ...props, compact: true }),
      })),
  },

  'ground-wall': {
    title: 'GROUND TRACK WALL',
    size: { w: 660, h: 430 },
    minSize: { w: 360, h: 260 },
    // W4 integration: LIVE tile — the same ~1 Hz slice + 10 s track memo +
    // pass-LUT pattern the VideoWall docked tile uses (created inside the
    // lazy boundary; getPanelComponent caches per id, so the component
    // identity is stable across opens).
    // M3 (Wave 54, audit 1.12): the track/pass derivation was duplicated
    // inside this factory where no import could test it (D-39 regression
    // class). The data now comes from the pure panelSampling module — same
    // expressions, same memo keys, byte-identical outputs.
    load: async () => {
      const [{ GroundTrackWall }, { PassLutTable }, hooks, sampling] = await Promise.all([
        import('./GroundTrackWall'),
        import('./PassLutTable'),
        import('../../state/twinStoreHooks'),
        import('./panelSampling'),
      ]);
      const LiveGroundWall: ComponentType<PanelBodyProps> = ({ className = '' }) => {
        const state = hooks.useTwinSlice(
          (s) => s.state,
          (st) => `t${Math.floor(st.timestamp / 1000)}`,
        );
        const memoKey = Math.floor(state.missionTimeSeconds / 10);
        // K3-28: this read lives in a dependency array, i.e. it is evaluated
        // during render BEFORE the memo body runs. A COLD twin can commit a
        // frame before its spacecraft model exists, and an unguarded `.id`
        // threw a TypeError there - taking the whole window down instead of
        // letting the sampler reach its own honest no-data path ([]).
        const modelId = state.spacecraftModel?.id;
        // K3-27: derive the track AND the pass LUT from ONE memo keyed on the
        // same 10 s bucket. `passes` used to depend on `state.altitudeKm`,
        // which the 1 Hz useTwinSlice signature hands over as a fresh value
        // every tick - so computePasses re-ran at 1 Hz and defeated the very
        // bucket the track above it respects. altitudeKm is now read INSIDE
        // the memo, so it is sampled at bucket rollover: at most 10 s stale by
        // design, never wrong at the rollover itself.
        const { samples, passes } = React.useMemo(
          () => {
            const track = sampling.sampleWallTrackSamples(state);
            return {
              samples: track,
              passes: sampling.sampleWallPasses(track, state.altitudeKm),
            };
          },
          // Deliberate bucket keying, not an omission: the wall derivation is
          // expensive (a +/-45 min track plus a pass solve), so it must not
          // re-run on every 1 Hz frame. `state` is intentionally absent from
          // this list - the rule has no way to express 'recompute when the
          // 10 s bucket rolls', which is the whole contract here.
          // eslint-disable-next-line react-hooks/exhaustive-deps
          [memoKey, modelId],
        );
        return React.createElement(
          'div',
          {
            className: `h-full w-full min-h-0 flex flex-col gap-2 ${className}`,
            'data-testid': 'wm-ground-wall',
          },
          React.createElement(
            'div',
            { className: 'flex-1 min-h-0' },
            React.createElement(GroundTrackWall, {
              trackSamples: samples,
              scLat: state.latitudeDeg,
              scLon: state.longitudeDeg,
              // CORRECTNESS (F1): the raw altitude, matching ConsoleLayout:349,
              // VideoWall:65 and MissionTimeline:349. This site had drifted and
              // still evaluated `state.altitudeKm || 550`, promoting a NaN (a
              // failed integration — NaN is falsy) to a confident 550 km orbit,
              // so the floating wall drew a footprint and an "ALT 550 KM"
              // header for a reading that did not exist. GroundTrackWall's own
              // guard states the nominal orbit honestly; hand it the raw value.
              altitudeKm: state.altitudeKm,
              compact: true,
              className: 'h-full',
            }),
          ),
          React.createElement(PassLutTable, { passes }),
        );
      };
      return { default: LiveGroundWall };
    },
  },

  'command-console': {
    title: 'TCC COMMAND CONSOLE',
    size: { w: 560, h: 470 },
    minSize: { w: 380, h: 300 },
    // MAJOR-3 (A01 audit): plain static specifier — resolvable by Vite in
    // the production build (the widened @vite-ignore string never was).
    load: () =>
      import('./CommandConsole').then((m) => ({ default: m.CommandConsole })),
  },

  'telemetry-strips': {
    title: 'TELEMETRY STRIPS',
    size: { w: 420, h: 470 },
    minSize: { w: 300, h: 260 },
    // D-39: the roster used to ship with a hardcoded empty `samples` array, so
    // every windowed strip read NO DATA forever. Samples now resolve the same
    // way the docked console resolves them (ConsoleLayout.StripTile): the
    // active position's channel ids → CHANNEL_CATALOG defs → CHANNEL_EXTRACTORS
    // over the twinStore 1 Hz history. A channel the twin does not telemeter
    // (or one with no frame yet) still yields empty samples — StripChart's own
    // honest '----' face, never a fabricated trace.
    // M3 (Wave 54, audit 1.12): that derivation moved to the pure
    // panelSampling module (buildPanelChannels/samplesForChannel) so the
    // D-39 class is unit-testable; this factory only wires store → sampler.
    load: async () => {
      const [strips, hooks, sampling] = await Promise.all([
        import('./StackedStripPanel'),
        import('../../state/twinStoreHooks'),
        import('./panelSampling'),
      ]);
      // m9 (A01 audit): resolve the ACTIVE console position's docked strip
      // channels against CHANNEL_CATALOG AT RENDER TIME (was hardcoded FLIGHT,
      // captured once at load). Unknown ids fall back to FLIGHT.
      const LiveStrips: ComponentType<PanelBodyProps> = (props) => {
        const posId = React.useSyncExternalStore(
          subscribeActiveConsolePosition,
          getActiveConsolePosition,
          getActiveConsolePosition,
        );
        // ~1 Hz history slice: keyed on length + newest frame timestamp so the
        // store's 120-frame cap cannot pin a stale array (same key ConsoleLayout uses).
        const history = hooks.useTwinSlice(
          (s) => s.history,
          (h: TelemetrySnapshot[]) => `${h.length}|${h.length > 0 ? h[h.length - 1].state.timestamp : 0}`,
        );
        // G3: recompute when a recording loads or clears, exactly as the docked
        // console does (ConsoleLayout StripTile). Without this the memo below is
        // keyed on [posId, history] — neither changes on load — so a floating
        // strip bank kept its cached samples while the DOCKED tiles repainted,
        // i.e. an imported recording showed on one console surface but not the
        // other. useSyncExternalStore is the React-correct external-store
        // subscription; the revision is the snapshot it compares.
        const recRevision = React.useSyncExternalStore(subscribeRecording, getRecordingRevision);
        // Profile revision: same G3-class trap as recRevision — buildPanelChannels
        // resolves defs through channelResolver, so a profile settling after first
        // render (main.tsx no longer awaits it) must re-derive the channels.
        const profileRevision = React.useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
        // memo per position and per history frame: strips advance at 1 Hz.
        const channels = React.useMemo(
          () => sampling.buildPanelChannels(posId, history),
          // recRevision/profileRevision are intentional: see the comments above.
          // eslint-disable-next-line react-hooks/exhaustive-deps
          [posId, history, recRevision, profileRevision],
        );
        return React.createElement(strips.StackedStripPanel, {
          subsystem: posId,
          channels,
          ...props,
        });
      };
      return { default: LiveStrips };
    },
  },

  'mission-timeline': {
    title: 'MISSION TIMELINE',
    // W5C: whole-mission Gantt strip (LAUNCH/LEOP/OPS/GS lanes on one T axis).
    size: { w: 720, h: 180 },
    minSize: { w: 360, h: 120 },
    load: () =>
      import('./MissionTimeline').then((m) => ({ default: m.MissionTimeline })),
  },

  'trend-recorder': {
    title: 'TREND RECORDER',
    // W5D: 30-min long-horizon trend viewer (9 channels, 1/5/15/30 min windows).
    size: { w: 520, h: 560 },
    minSize: { w: 360, h: 320 },
    load: () => import('./TrendRecorder').then((m) => ({ default: m.TrendRecorder })),
  },

  teletype: {
    title: 'TELETYPE LOG',
    // W6D: NASA-style TTY hardcopy roll (1 Hz HK frames + alarm RAISE/CLEAR).
    size: { w: 620, h: 420 },
    minSize: { w: 360, h: 240 },
    load: () =>
      import('./TeletypeWindow').then((m) => ({ default: m.TeletypeWindow })),
  },
};

// ── lazy component cache ─────────────────────────────────────────────────────

const lazyCache = new Map<string, LazyExoticComponent<ComponentType<PanelBodyProps>>>();

/**
 * Stable React.lazy component per panel id (created once; WindowFrame must
 * NOT call lazy() per render or bodies remount on every parent update).
 * Null for unknown ids — the frame shows an UNKNOWN PANEL face.
 */
export function getPanelComponent(
  panel: string,
): LazyExoticComponent<ComponentType<PanelBodyProps>> | null {
  // m2 (A01 audit): own-property check — a persisted window whose panel id
  // collides with an Object.prototype member ('constructor', 'toString', …)
  // would otherwise read a truthy non-PanelDef off the prototype chain and
  // crash inside lazy(). The typeof-load guard covers malformed entries.
  if (!Object.prototype.hasOwnProperty.call(PANEL_REGISTRY, panel)) return null;
  const def = PANEL_REGISTRY[panel];
  if (!def || typeof def.load !== 'function') return null;
  let comp = lazyCache.get(panel);
  if (!comp) {
    comp = lazy(def.load);
    lazyCache.set(panel, comp);
  }
  return comp;
}
