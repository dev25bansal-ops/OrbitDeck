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
 * 'command-console' is the concurrent W4C build: its specifier is a widened
 * `string`, so TS never statically resolves the (not-yet-existing) module and
 * the rejected runtime import falls back to a "TCC OFFLINE" face — the exact
 * guarded-import pattern VideoWall retired in M10, kept here for W4C.
 */
import React, { lazy, type ComponentType, type LazyExoticComponent } from 'react';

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

// ── fallbacks ────────────────────────────────────────────────────────────────

/** Honest offline face while W4C's CommandConsole is unresolvable. */
const TccOffline: ComponentType<PanelBodyProps> = ({ className = '' }) =>
  React.createElement(
    'div',
    {
      className: `h-full w-full flex flex-col items-center justify-center gap-1 ${className}`,
      'data-testid': 'tcc-offline',
    },
    React.createElement(
      'span',
      { className: 'mcc-label text-mcc-caution tracking-[0.35em] text-[12px]' },
      'TCC OFFLINE',
    ),
    React.createElement(
      'span',
      { className: 'mcc-label' },
      'COMMAND CONSOLE MODULE NOT LINKED',
    ),
  );

/** Widened on purpose: TS must NOT resolve './CommandConsole' at build time. */
const COMMAND_CONSOLE_MODULE: string = './CommandConsole';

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
    load: async () => {
      const [{ GroundTrackWall }, { PassLutTable }, hooks, track, passLut, gs] = await Promise.all([
        import('./GroundTrackWall'),
        import('./PassLutTable'),
        import('../../state/twinStoreHooks'),
        import('../../utils/mccTrack'),
        import('../../utils/passLut'),
        import('../../data/groundStations'),
      ]);
      const LiveGroundWall: ComponentType<PanelBodyProps> = ({ className = '' }) => {
        const state = hooks.useTwinSlice(
          (s) => s.state,
          (st) => `t${Math.floor(st.timestamp / 1000)}`,
        );
        const memoKey = Math.floor(state.missionTimeSeconds / 10);
        const samples = React.useMemo(
          () => track.deriveTrackSamples(state),
          // eslint-disable-next-line react-hooks/exhaustive-deps
          [memoKey, state.spacecraftModel.id],
        );
        const passes = React.useMemo(
          () =>
            passLut.computePasses(samples, gs.GROUND_STATIONS, {
              altitudeKm: state.altitudeKm || 550,
            }),
          [samples, state.altitudeKm],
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
              altitudeKm: state.altitudeKm || 550,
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
    load: () =>
      import(/* @vite-ignore */ COMMAND_CONSOLE_MODULE)
        .then(
          (
            mod: {
              CommandConsole?: ComponentType<PanelBodyProps>;
              default?: ComponentType<PanelBodyProps>;
            },
          ) => ({
            default: mod.CommandConsole ?? mod.default ?? TccOffline,
          }),
        )
        .catch(() => ({ default: TccOffline })),
  },

  'telemetry-strips': {
    title: 'TELEMETRY STRIPS',
    size: { w: 420, h: 470 },
    minSize: { w: 300, h: 260 },
    load: () =>
      Promise.all([import('./StackedStripPanel'), import('./consolePositions')]).then(
        ([strips, roster]) => {
          // FLIGHT console's docked strip channels resolved against
          // CHANNEL_CATALOG; empty samples → per-strip honest NO DATA until
          // the twin wiring lands.
          const flight = roster.CONSOLE_POSITIONS.find((p) => p.id === 'FLIGHT');
          const channels = (flight?.panels ?? [])
            .flatMap((p) => p.channelIds ?? [])
            .flatMap((id) => {
              const ch = roster.getChannel(id);
              return ch
                ? [
                    {
                      id: ch.id,
                      title: ch.title,
                      unit: ch.unit,
                      samples: [] as { tMs: number; value: number }[],
                      range: ch.range,
                      limits: ch.limits,
                      nominalValue: ch.nominalValue,
                    },
                  ]
                : [];
            });
          return {
            default: (props: PanelBodyProps) =>
              React.createElement(strips.StackedStripPanel, {
                subsystem: 'FLIGHT',
                channels,
                ...props,
              }),
          };
        },
      ),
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
  const def = PANEL_REGISTRY[panel];
  if (!def) return null;
  let comp = lazyCache.get(panel);
  if (!comp) {
    comp = lazy(def.load);
    lazyCache.set(panel, comp);
  }
  return comp;
}
