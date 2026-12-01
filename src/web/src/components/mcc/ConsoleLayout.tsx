/**
 * M03 (2026-09-18): ConsoleLayout — one docked flight console position.
 *
 * Left column is the position identity placard + the independent mission
 * clock (M02); the main area renders the position's panel roster from
 * consolePositions.ts. Strip tiles are fed from the twinStore 1 Hz
 * presentation history (TelemetrySnapshot[] — each frame carries the full
 * SatelliteState, so channel extraction is a pure field lookup). A channel
 * with no live frame yet, or with no extractor at all (payload channels the
 * twin does not telemeter), renders an honest NO DATA stub — the console
 * never draws a fabricated trace.
 *
 * Render discipline (mirrors M04): ConsoleLayout itself subscribes ONLY to
 * the 1 Hz history slice and the scenario slice; tile children subscribe
 * independently. The heavy lazy tiles (telemetry / checklist / space-weather
 * modal) take the raw 10 Hz state because they legitimately re-render per
 * physics tick, while the map tile throttles its own state slice to ~1 Hz
 * (M11 MINOR-3) and keys track re-derivation on 10 s mission-time buckets
 * plus replay identity (A02 MINOR-7). The strip columns and the identity
 * placard therefore stay at 1 Hz.
 *
 * Bundle budget: map / telemetry / checklist / space-weather are React.lazy
 * (three.js-free but still heavy: recharts, SGP4, world map); strips,
 * alarms and the clock are lightweight MCC modules imported directly.
 */
import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { useMissionClock } from '../../hooks/useMissionClock';
import type { TelemetrySnapshot } from '../../types/replay';
import { getChannel, getPanelExtractor } from '../../data/channelResolver';
import { getRecording, subscribeRecording, getRecordingRevision } from '../../state/recordingStore';
import { twinStore } from '../../state/twinStore';
import {
  useTwinAlarms,
  useTwinScenario,
  useTwinSlice,
  useTwinState,
  useTwinTicker,
} from '../../state/twinStoreHooks';
import { MasterAlarmPanel } from './MasterAlarmPanel';
import { StackedStripPanel, type StripChannel } from './StackedStripPanel';
import {
  getConsolePosition,
  type ChannelDef,
  type ConsolePositionId,
  type PanelRef,
} from './consolePositions';

// ── heavy tiles: lazy so a console that never docks them costs zero bytes ───
// M10: the 'map' kind now docks the MCC GroundTrackWall + PassLutTable
// (direct imports — they are small dep-free SVG modules, no chunk needed).
import { GroundTrackWall } from './GroundTrackWall';
import { PassLutTable } from './PassLutTable';
import { GROUND_STATIONS } from '../../data/groundStations';
import { computePasses, type GroundTrackSample } from '../../utils/passLut';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { selectKp, useTelemetryStore } from '../../state/telemetryStore';
const TelemetryDashboard = React.lazy(() =>
  import('../console/TelemetryDashboard').then((m) => ({ default: m.TelemetryDashboard })),
);
const FDIRChecklistPanel = React.lazy(() =>
  import('../fdir/FDIRChecklistPanel').then((m) => ({ default: m.FDIRChecklistPanel })),
);
const SpaceWeatherHUDModal = React.lazy(() =>
  import('../spaceweather/SpaceWeatherHUDModal').then((m) => ({ default: m.SpaceWeatherHUDModal })),
);

// ── channel id → SatelliteState extraction ──────────────────────────────────
// Resolution goes through data/channelResolver.ts — the single resolution
// point shared with the windowed panels and the trend recorder. The active
// map is profile-driven when a spacecraft profile is loaded, else the bundled
// channelCatalog map. Absent ids are NOT telemetered on the twin: their strips
// render NO DATA.

/** 1 Hz presentation history as a signature-cached slice. useTwinReplay is
 *  NOT usable here: its signature is length-based, so once the store caps
 *  history (120 frames) the array would go stale. Keying on the newest
 *  frame timestamp keeps strips live at exactly 1 Hz. */
function useTwinHistory(): TelemetrySnapshot[] {
  return useTwinSlice(
    (s) => s.history,
    (h) => `${h.length}|${h.length > 0 ? h[h.length - 1].state.timestamp : 0}`,
  );
}

/**
 * History frames → sweep-chart samples for one channel ([] = no data).
 *
 * G3: when an imported recording is loaded, the samples come from THE
 * RECORDING'S OWN TIME AXIS, not from the twin's `history`. This is why the
 * first wiring did not visibly work: `history` is the twin's 1 Hz frame log, so
 * a stopped console has no frames at all and every channel read "not
 * telemetered" even though the recording carried it. A recording is a complete
 * series on its own; requiring the simulator to also be running would make
 * "replay my captured pass" impossible, which is the whole point of G3.
 */
function samplesForChannel(def: ChannelDef, history: TelemetrySnapshot[]): { tMs: number; value: number }[] {
  const recording = getRecording();
  if (recording) {
    const series = recording.samples.get(def.id);
    if (!series) return [];
    const out: { tMs: number; value: number }[] = [];
    for (let i = 0; i < recording.timesSec.length; i += 1) {
      const v = series[i];
      // Absent samples are skipped, never plotted as 0 — the strip must not
      // draw a confident line through a gap that is not in the data.
      if (v !== undefined && Number.isFinite(v)) out.push({ tMs: recording.timesSec[i] * 1000, value: v });
    }
    return out;
  }
  const extract = getPanelExtractor(def.id);
  if (!extract) return [];
  const out: { tMs: number; value: number }[] = [];
  for (const frame of history) {
    const v = extract(frame.state);
    if (v !== null && Number.isFinite(v)) out.push({ tMs: frame.state.timestamp, value: v });
  }
  return out;
}

// ── shared bits ──────────────────────────────────────────────────────────────

/**
 * CORRECTNESS (F3): a STABLE React key for one console tile.
 *
 * The tile stack used `key={`${panel.kind}-${i}`}` — the array index. The panel
 * roster is data (CONSOLE_POSITIONS), so inserting, reordering or filtering a
 * panel shifts every later index, and React then re-keys each tile to the
 * element that previously occupied that slot: the DOM node, its scroll
 * position and its local state survive while the panel rendered into it
 * changes. A strip bank can end up painting one panel's channels under another
 * panel's title. The key must be the panel's IDENTITY, not its position.
 *
 * `kind + title` is that identity and is unique across the shipped roster —
 * the only untitled panel is the singleton `{ kind: 'alarms' }`, and no console
 * lists the same kind twice under the same title. A hand-edited roster that
 * does list a duplicate still needs DISTINCT keys, and two identical React keys
 * corrupt reconciliation exactly as badly as an index, so a colliding identity
 * gets an encounter-order suffix rather than being allowed to collide.
 */
const panelKey = (panels: readonly PanelRef[]): (panel: PanelRef) => string => {
  // How many panels share each identity.
  const counts = new Map<string, number>();
  for (const p of panels) {
    const base = p.kind + ' ' + (p.title ?? '');
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const emitted = new Set<string>();
  return (panel: PanelRef): string => {
    const base = panel.kind + ' ' + (panel.title ?? '');
    // Unique across the roster: the key is pure identity, position-independent.
    if ((counts.get(base) ?? 0) <= 1) return base;
    // Duplicate: suffix in encounter order so no two tiles ever share a key.
    let n = 0;
    while (emitted.has(base + '#' + n)) n += 1;
    emitted.add(base + '#' + n);
    return base + '#' + n;
  };
};

const TileFrame: React.FC<{ title: string; children: React.ReactNode; className?: string }> = ({
  title,
  children,
  className = '',
}) => (
  <section
    className={`mcc-panel flex flex-col min-h-0 overflow-hidden ${className}`}
    aria-label={title}
  >
    <header className="mcc-tile-head mcc-label flex items-baseline justify-between gap-2 px-2.5 py-1.5 shrink-0">
      <span className="text-[9px] font-semibold tracking-[0.14em] text-mcc-dim">{title}</span>
    </header>
    <div className="flex-1 min-h-0 p-2">{children}</div>
  </section>
);

const TileFallback: React.FC<{ title: string }> = ({ title }) => (
  <div className="h-full min-h-24 flex items-center justify-center border border-dashed border-mcc-line rounded bg-mcc-void">
    <span className="text-[10px] font-mono tracking-widest text-mcc-dim animate-pulse motion-reduce:animate-none">
      LOADING {title.toUpperCase()} …
    </span>
  </div>
);

/** Honest empty strip: the channel is docked but nothing is telemetered.
 *  Redesign: this is a NEGATIVE space, so it whispers — a faint dashed frame
 *  and a dim micro-label. It previously used the same 10px bold caution-yellow
 *  as a live alarm, which made "nothing here" the loudest thing on a quiet
 *  console. It must still be unmistakable (never a fake trace), just not shout. */
const NoDataStrip: React.FC<{ def: ChannelDef }> = ({ def }) => (
  <div
    data-testid={`strip-nodata-${def.id}`}
    className="px-2 py-1.5 border-b border-mcc-line/60 last:border-b-0"
  >
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-[10px] font-mono text-mcc-dim truncate">{def.title}</span>
      <span className="text-[9px] font-mono text-mcc-faint shrink-0">
        {def.unit ? `${def.unit} · ` : ''}not telemetered
      </span>
    </div>
  </div>
);

// ── tile renderers ───────────────────────────────────────────────────────────

const StripTile: React.FC<{ panel: PanelRef; history: TelemetrySnapshot[] }> = ({ panel, history }) => {
  const defs = useMemo(
    () => (panel.channelIds ?? []).map((id) => getChannel(id)).filter((d): d is ChannelDef => d !== undefined),
    [panel.channelIds],
  );
  // G3: recompute when a recording loads or clears. Without this the memo below
  // is keyed on [defs, history] — neither of which changes on load — so the
  // tiles kept their cached "not telemetered" result and imported data never
  // appeared. useSyncExternalStore is the React-correct subscription to the
  // external store; the revision is the snapshot it compares.
  const recRevision = useSyncExternalStore(subscribeRecording, getRecordingRevision);
  const { live, dead } = useMemo(() => {
    const live: StripChannel[] = [];
    const dead: ChannelDef[] = [];
    for (const def of defs) {
      const samples = samplesForChannel(def, history);
      if (samples.length > 0) {
        live.push({
          id: def.id,
          title: def.title,
          unit: def.unit,
          samples,
          range: def.range,
          limits: def.limits,
          nominalValue: def.nominalValue,
        });
      } else {
        dead.push(def);
      }
    }
    return { live, dead };
    // recRevision is intentional: see the comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defs, history, recRevision]);

  const title = panel.title ?? 'ENGINEERING STRIPS';
  // StackedStripPanel is its own framed tile (header + channel count); NO
  // DATA stubs join the same column so a mixed group reads as one strip
  // bank. When nothing is live the stub section carries the header itself.
  //
  // K3R-49: on a MIXED bank both the live StackedStripPanel and the dead-stub
  // section used to be SIBLING landmarks named `${title} engineering strips`
  // — two regions with an identical accessible name. That makes
  // getByLabelText / getByRole('region', {name}) ambiguous for every assistive
  // tool and test consumer of a mixed console: a screen reader announcing
  // "<title> engineering strips" gives the operator no way to tell the live
  // bank from the not-telemetered stubs, and any code that resolves the region
  // by name silently picks one of them.
  //
  // The two regions now carry DISTINCT names, both still naming the bank: the
  // live panel keeps `${title} engineering strips` (its name is built inside
  // StackedStripPanel from `subsystem`), and the dead-stub section is qualified
  // with its channel count and an explicit not-telemetered qualifier. Neither
  // name is conveyed by colour or position alone.
  return (
    <div className="flex flex-col gap-2">
      {live.length > 0 && <StackedStripPanel subsystem={title} channels={live} />}
      {/* A MIXED bank must render BOTH: the live StackedStripPanel above and the
         qualified stub below. Gating the stub on live.length === 0 dropped the
         not-telemetered channels from every bank that had at least one live channel,
         so an operator lost the only signal that those strips exist but are dark,
         and the two sibling landmarks never became distinct. */}
      {dead.length > 0 && (
        <section
          className="bg-mcc-void border border-mcc-line p-2 flex flex-col gap-2"
          aria-label={`${title} engineering strips — ${dead.length} channel${dead.length === 1 ? '' : 's'} not telemetered`}
        >
          {live.length === 0 && (
            <header className="flex items-baseline justify-between px-0.5">
              <h3 className="text-[11px] font-mono font-bold tracking-[0.18em] text-mcc-dim uppercase">
                {title}
              </h3>
              <span className="text-[9px] font-mono text-mcc-dim tabular-nums">
                {dead.length} CH · NO DOWNLINK
              </span>
            </header>
          )}
          {dead.map((def) => (
            <NoDataStrip key={def.id} def={def} />
          ))}
        </section>
      )}
    </div>
  );
};

/** Big MET / T- hero readout ('clock' kind). */
const BigClockTile: React.FC<{ panel: PanelRef }> = ({ panel }) => {
  const clock = useMissionClock();
  return (
    <TileFrame title={panel.title ?? 'MISSION CLOCK'}>
      <div className="mcc-inset px-4 py-3 flex flex-col items-center gap-1">
        <span className="mcc-label text-[9px]">{clock.phase}</span>
        <span
          data-testid="big-clock-primary"
          className={`mcc-readout text-4xl font-bold tracking-wider leading-tight ${
            clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
          }`}
        >
          {clock.tMinusDisplay ?? clock.metDisplay}
        </span>
        <div className="flex items-center gap-4 text-[10px] font-mono text-mcc-dim tabular-nums">
          <span>TET {clock.tetDisplay}</span>
          <span>{clock.running ? 'CLOCK RUN' : 'CLOCK STOP'}</span>
        </div>
      </div>
    </TileFrame>
  );
};

/** Space weather: compact dock tile that opens the existing HUD modal. */
const SpaceWxTile: React.FC<{ panel: PanelRef }> = ({ panel }) => {
  const [open, setOpen] = useState(false);
  return (
    <TileFrame title={panel.title ?? 'SPACE WEATHER'}>
      <div className="mcc-inset px-3 py-4 flex flex-col items-center gap-2">
        <span className="text-[10px] font-mono text-mcc-dim tracking-widest">
          HELIOPHYSICAL ENVIRONMENT MONITOR
        </span>
        <button
          type="button"
          data-testid="spacewx-open-btn"
          onClick={() => setOpen(true)}
          className="px-3 py-1.5 rounded border border-mcc-info/50 bg-mcc-info/10 text-mcc-info text-[11px] font-mono font-bold tracking-widest hover:bg-mcc-info/20"
        >
          OPEN SPACE WX HUD
        </button>
      </div>
      {open && (
        <React.Suspense fallback={<TileFallback title="space weather hud" />}>
          <SpaceWxMount onClose={() => setOpen(false)} />
        </React.Suspense>
      )}
    </TileFrame>
  );
};

/** Modal mount: isolates the 10 Hz state subscription to while it is open. */
const SpaceWxMount: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const state = useTwinState();
  return <SpaceWeatherHUDModal state={state} onClose={onClose} />;
};

/** M10: MCC map tile = GroundTrackWall (coastlines + footprint + station
 *  visibility) over a live pass LUT. Track samples are derived from the twin
 *  state with the same circular-orbit model the legacy 2D map falls back to
 *  (±45 min @ 2 min); recomputed per 10 s window, never per tick. */
const MapTile: React.FC<{ panel: PanelRef }> = ({ panel }) => {
  // M11 MINOR-3 fix: same ~1 Hz signature throttle as the VideoWall tile —
  // the map only needs per-second position updates, not every 10 Hz tick.
  const state = useTwinSlice(
    (s) => s.state,
    (st) => `t${Math.floor(st.timestamp / 1000)}`,
  );
  // A02 MINOR-7: mix playback identity into the memo key. The 10 s bucket
  // alone goes stale after a seek inside the same bucket (1 Hz history) and
  // after a pause→live flip at unchanged mission time — either change now
  // re-derives the track immediately.
  const replaySig = useTwinSlice(
    (s) => `${s.isLive ? 'live' : 'replay'}|${s.playbackIndex}`,
    (v) => v,
  );
  const memoKey = `${Math.floor(state.missionTimeSeconds / 10)}|${replaySig}`;
  const samples = React.useMemo<GroundTrackSample[]>(
    () => deriveTrackSamples(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memoKey, state.spacecraftModel?.id],
  );
  const passes = React.useMemo(
    // CORRECTNESS (F1): `state.altitudeKm || 550` turned a NaN altitude (a
    // failed integration) into 550 — NaN is falsy — so the FLIGHT director's
    // pass LUT filled with passes at up to 27 deg peak elevation for a frame
    // that carried no altitude at all. That is a measurement invented from an
    // absent reading, on the surface that decides whether a station is visible.
    // Hand the RAW value to computePasses and let its own
    // `?? DEFAULT_LEO_ALTITUDE_KM` (passLut.ts:137) state the fallback, so the
    // fallback is named once, in one place, instead of as a magic literal here.
    () => computePasses(samples, GROUND_STATIONS, { altitudeKm: state.altitudeKm }),
    [samples, state.altitudeKm],
  );
  // C09: Kp storm watch — live reading from the telemetry store (server NOAA
  // SWPC proxy). kpReading omitted => overlay hidden entirely (quiet default).
  const kp = useTelemetryStore(selectKp);
  const kpReading = React.useMemo(() => {
    if (kp == null) return undefined;
    return {
      kp: kp.latest?.kp ?? null,
      timestampMs: kp.latest?.timestamp ? Date.parse(kp.latest.timestamp) : null,
      fetchedAtMs: kp.fetchedAt ? Date.parse(kp.fetchedAt) : null,
    };
  }, [kp]);
  return (
    <TileFrame title={panel.title ?? 'GROUND TRACK WALL — STATION NETWORK'}>
      <div className="flex flex-col gap-2">
        <div className="h-72">
          <GroundTrackWall
            trackSamples={samples}
            scLat={state.latitudeDeg}
            scLon={state.longitudeDeg}
            altitudeKm={state.altitudeKm}
            kpReading={kpReading}
            nowMs={state.timestamp}
            compact
          />
        </div>
        <PassLutTable passes={passes} nowMs={state.timestamp} trackAvailable={samples.length > 0} />
      </div>
    </TileFrame>
  );
};

/**
 * Telemetry dashboard tile — throttled to ~1 Hz via a 1-second signature slice
 * (MapTile:322 pattern). The full dashboard re-renders at 1 Hz, not at the
 * 10 Hz physics tick; the tile chrome therefore stays at 1 Hz like the strips.
 */
const TelemetryTile: React.FC<{ panel: PanelRef }> = ({ panel }) => {
  const state = useTwinSlice(
    (s) => s.state,
    (st) => `t${Math.floor(st.timestamp / 1000)}`,
  );
  const alarms = useTwinAlarms();
  return (
    <TileFrame title={panel.title ?? 'TELEMETRY DASHBOARD'}>
      <div className="h-96">
        <React.Suspense fallback={<TileFallback title="telemetry dashboard" />}>
          <TelemetryDashboard
            state={state}
            alarms={alarms}
            onAcknowledgeAlarm={(id) => twinStore.acknowledgeAlarm(id)}
            onExecuteCommand={(cmd, params) => twinStore.executeCommand(cmd, params)}
          />
        </React.Suspense>
      </div>
    </TileFrame>
  );
};

const ChecklistTile: React.FC<{ panel: PanelRef }> = ({ panel }) => {
  const state = useTwinState();
  const { activeScenario, scenarioRunId } = useTwinScenario();
  return (
    <TileFrame title={panel.title ?? 'FDIR CHECKLIST'}>
      <div className="h-96 overflow-hidden">
        <React.Suspense fallback={<TileFallback title="fdir checklist" />}>
          <FDIRChecklistPanel
            key={`${activeScenario.id}:${scenarioRunId}`}
            scenario={activeScenario}
            satelliteState={state}
            onExecuteCommand={(cmd, params) => twinStore.executeCommand(cmd, params)}
            // The timing argument is LOAD-BEARING. FDIRChecklistPanel reports the
            // real run — elapsed seconds, per-step completions, rejected commands —
            // and this callback used to drop it on the floor:
            // `() => handleScenarioComplete()`. With no timing the handler falls
            // back to `elapsed=1`, `stepsDone = all steps`, `rejected=0`, so the
            // AAR was built from fabricated inputs: a full-marks record for any
            // run, regardless of what the operator did. Passing it through is what
            // makes the debrief reflect the actual run. (WorkspaceGrid already
            // forwarded it; this site did not.)
            onCompleteScenario={(timing) => twinStore.handleScenarioComplete(timing)}
            onRestartScenario={() => twinStore.handleRestartScenario()}
          />
        </React.Suspense>
      </div>
    </TileFrame>
  );
};

// ── identity column ──────────────────────────────────────────────────────────

const IdentityColumn: React.FC<{ callsign: string; title: string; blurb: string }> = ({
  callsign,
  title,
  blurb,
}) => {
  const clock = useMissionClock();
  return (
    // self-start: the tiles column next to this one is taller than the
    // viewport, and a stretched aside painted ~700 px of empty panel below
    // the last card. The identity cards take their natural height instead.
    // At 1024-1279 px this is the only view in the app: the docked console and
    // this rail are the whole workspace, and that width has the least vertical
    // room. Below xl the identity panel therefore collapses to a single quiet
    // status line (callsign + clock preserved, the blurb and duplicate clock
    // suppressed) so the instruments below it are not pushed off screen. One
    // DOM node at every width keeps the test-id contract unchanged.
    <aside className="col-span-12 xl:col-span-3 flex flex-col gap-3 min-h-0 self-start">
      <div className="mcc-panel p-2.5 xl:p-3">
        <div className="mcc-label text-[9px] hidden xl:block">CONSOLE POSITION</div>
        <div className="flex items-baseline justify-between gap-2 xl:block">
          <div
            data-testid="console-callsign"
            className="mcc-readout text-[13px] xl:text-3xl font-bold tracking-[0.18em] xl:tracking-[0.2em] text-mcc-accent xl:mt-1"
          >
            {callsign}
          </div>
          <span
            className={`mcc-readout text-[13px] tabular-nums font-bold xl:hidden ${
              clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
            }`}
          >
            {clock.tMinusDisplay ?? clock.metDisplay}
          </span>
        </div>
        <div className="text-[10px] xl:text-[11px] font-mono text-mcc-text mt-0.5">
          {title}
          <span className="xl:hidden text-mcc-dim">
            {' · '}
            {clock.running ? 'LIVE — 1 Hz' : 'STANDBY — NO DOWNLINK'}
          </span>
        </div>
        <p className="hidden xl:block text-[10px] font-mono text-mcc-dim leading-relaxed mt-2">{blurb}</p>
      </div>
      <div className="mcc-panel p-3 flex-col gap-2 hidden xl:flex">
        <div className="mcc-label text-[9px]">MISSION CLOCK</div>
        {/* The one thing on a quiet console that should carry weight: the
            primary readout at display size, tabular, no decoration. Its colour
            is NOT decorative — caution while counting down and info after
            liftoff is a flight-state signal several tests pin. */}
        <div
          data-testid="identity-clock-primary"
          className={`mcc-readout text-[28px] leading-none font-bold tabular-nums tracking-tight ${
            clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
          }`}
        >
          {clock.tMinusDisplay ?? clock.metDisplay}
        </div>
        <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] font-mono">
          <dt className="mcc-label">TET</dt>
          <dd className="mcc-readout text-right tabular-nums text-mcc-dim">{clock.tetDisplay}</dd>
          <dt className="mcc-label">MET</dt>
          <dd className="mcc-readout text-right tabular-nums text-mcc-dim">{clock.metDisplay}</dd>
          <dt className="mcc-label">PHASE</dt>
          <dd className="mcc-readout text-right text-mcc-nominal">{clock.phase}</dd>
          <dt className="mcc-label">STATUS</dt>
          <dd className={`mcc-readout text-right ${clock.running ? 'text-mcc-nominal' : 'text-mcc-faint'}`}>
            {clock.running ? 'RUN' : 'STOP'}
          </dd>
        </dl>
      </div>
      <div className="mcc-panel p-3 flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${clock.running ? 'bg-mcc-nominal' : 'bg-mcc-dim'}`}
            aria-hidden
          />
          <span className="mcc-label text-[9px]">
            {clock.running ? 'CONSOLE LIVE — DATA 1 Hz' : 'CONSOLE STANDBY — NO DOWNLINK'}
          </span>
        </div>
        {/* The console is honest that it is stopped, but a first-time visitor
            reads "STANDBY — NO DOWNLINK" as "this is broken", not "waiting for
            you". Walking the flow on 2026-11-29 established the actual gate:
            picking a scenario leaves PHASE at PRELAUNCH, and only BEGIN
            COUNTDOWN in the LaunchSequencer starts the clock. Saying so here
            (rather than only in the cold-entry banner, which a visitor has
            already left by the time they see this) is what makes the console
            self-explanatory. */}
        {!clock.running && (
          <span className="text-[9.5px] leading-snug text-mcc-dim pl-[18px]">
            Press <span className="font-bold text-mcc-info">BEGIN COUNTDOWN</span> in PSLV Launch /
            LEOP Sequence to start the run.
          </span>
        )}
      </div>
    </aside>
  );
};

// ── panel ────────────────────────────────────────────────────────────────────

export interface ConsoleLayoutProps {
  /** Which flight console to dock. Unknown ids render an honest error tile. */
  position: ConsolePositionId;
  className?: string;
}

export const ConsoleLayout: React.FC<ConsoleLayoutProps> = ({ position, className = '' }) => {
  // DOCKED MODE HAS NO OTHER TICKER OWNER.
  //
  // The transport ticker is ref-counted and started by whichever component calls
  // useTwinTicker(). Until this line, the ONLY caller was WindowManagerShell —
  // which MccWorkspace mounts exclusively in WINDOWS mode. In the default DOCKED
  // mode nothing started the ticker, so the twin never ticked, history stayed
  // empty, and every engineering strip rendered "not telemetered" while the
  // mission clock (driven by its own path) ran and the header claimed
  // "CONSOLE LIVE — DATA 1 HZ". Measured 2026-11-30: tickCounter stayed at 0
  // across a 3 s sample, 0 of 4 strips carried a reading, and injecting a fault
  // changed nothing. The ref-counting makes this safe to add alongside the
  // windowed owner: exactly one interval runs whichever modes are mounted.
  useTwinTicker();
  const pos = getConsolePosition(position);
  const history = useTwinHistory();

  if (!pos) {
    return (
      <section
        data-testid="console-unknown"
        className={`mcc-panel p-6 font-mono text-mcc-caution text-sm tracking-widest ${className}`}
      >
        CONSOLE POSITION NOT IN ROSTER: {String(position)}
      </section>
    );
  }

  return (
    <section
      // A02 MINOR-5: stable id targeted by the workspace tab bar's aria-controls.
      id={`mcc-console-${pos.id}`}
      data-testid={`console-${pos.id}`}
      aria-label={`${pos.callsign} console`}
      // Short viewports must not clip the tile stack (the strip bank is the
      // tallest column) — the console section scrolls internally instead.
      className={`bg-mcc-void border border-mcc-line p-3 font-mono overflow-y-auto ${className}`}
    >
      <div className="grid grid-cols-12 gap-3">
        <IdentityColumn callsign={pos.callsign} title={pos.title} blurb={pos.blurb} />
        <div className="col-span-12 xl:col-span-9 grid grid-cols-1 lg:grid-cols-2 gap-3 content-start auto-rows-min">
          {(() => {
            const keyFor = panelKey(pos.panels);
            return pos.panels.map((panel) => {
            // CORRECTNESS (F3): identity key, never the array index — see
            // panelKey above.
            const key = keyFor(panel);
            switch (panel.kind) {
              case 'strip':
                return <StripTile key={key} panel={panel} history={history} />;
              case 'alarms':
                return (
                  <TileFrame key={key} title={panel.title ?? 'MASTER ALARM'}>
                    <MasterAlarmPanel />
                  </TileFrame>
                );
              case 'clock':
                return <BigClockTile key={key} panel={panel} />;
              case 'map':
                return <MapTile key={key} panel={panel} />;
              case 'telemetry':
                return <TelemetryTile key={key} panel={panel} />;
              case 'checklist':
                return <ChecklistTile key={key} panel={panel} />;
              case 'spacewx':
                return <SpaceWxTile key={key} panel={panel} />;
              // A02 NIT-12: the old 'UNDOCKED' default branch was removed —
              // PanelKind is a closed union and all seven kinds are handled
              // above (verified by tsc exhaustiveness). A future new kind
              // without a case here is a compile-visible gap, not a runtime
              // surprise.
            }
            });
          })()}
        </div>
      </div>
    </section>
  );
};

export default ConsoleLayout;
