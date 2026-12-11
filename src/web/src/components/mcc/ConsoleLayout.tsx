/**
 * M03 (2026-09-18): ConsoleLayout — one docked flight console position.
 *
 * A status band combines position identity and the independent mission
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
 * plus replay identity (A02 MINOR-7). The strip columns and the status
 * band therefore stay at 1 Hz.
 *
 * Bundle budget: map / telemetry / checklist / space-weather are React.lazy
 * (three.js-free but still heavy: recharts, SGP4, world map); strips,
 * alarms and the clock are lightweight MCC modules imported directly.
 */
import React, { Profiler, useCallback, useMemo, useSyncExternalStore } from 'react';
import { openModalId } from '../../state/modalStore';
import { useMissionClock } from '../../hooks/useMissionClock';
import type { TelemetrySnapshot } from '../../types/replay';
import { getActiveProfile, getChannel, getChannelCatalog, subscribeProfileChanged, getProfileRevision } from '../../data/channelResolver';
import { subscribeRecording, getRecordingRevision } from '../../state/recordingStore';
import { twinStore } from '../../state/twinStore';
import {
  useTwinAlarms,
  useTwinScenario,
  useTwinSlice,
  useTwinState,
  useTwinTicker,
} from '../../state/twinStoreHooks';
import { MasterAlarmPanel } from './MasterAlarmPanel';
import { PHASE_LABEL } from './LaunchSequencer';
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

// ── channel id → SatelliteState extraction ──────────────────────────────────
// Resolution goes through data/channelResolver.ts — the single resolution
// point shared with the windowed panels and the trend recorder. The active
// map is profile-driven when a spacecraft profile is loaded, else the bundled
// channelCatalog map. Absent ids are NOT telemetered on the twin: their strips
// render NO DATA.
//
// MCC F4 (2026-12-02): the history→sweep fold itself lives in
// panelSampling.samplesForChannel — ONE implementation for the docked tile,
// the floating strips and (via the resolver seam) the trend recorder. This
// file used to carry a byte-equivalent private copy; two copies of a sampling
// rule is exactly how the docked console and the floating panels drift apart
// about the same channel. The G3 imported-recording branch (the recording's
// own time axis wins over the twin history) is part of that single fold.
import { deriveProfileOnlyChannelIds, samplesForChannel } from './panelSampling';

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
 *
 * MCC F4: the fold is `panelSampling.samplesForChannel` — see its module
 * header for the full contract. This binding exists only so the rest of this
 * file keeps its historical call shape.
 */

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
    className={`mcc-panel flex min-h-0 min-w-0 flex-col overflow-hidden ${className}`}
    aria-label={title}
  >
    <header className="mcc-tile-head flex shrink-0 items-baseline px-4 py-2.5">
      <h3 className="text-sm font-semibold text-mcc-text">{title}</h3>
    </header>
    <div className="min-h-0 min-w-0 flex-1 p-3">{children}</div>
  </section>
);

/**
 * The ONE Suspense/loading fallback for the MCC folder — bordered tile so a
 * loading panel reads as a reserved panel, not a stray line of text.
 * Exported for WindowFrame (floating windows) and MccWorkspace (window-mode
 * shell) so every mcc/ surface shows the same face while a lazy panel loads.
 */
export const TileFallback: React.FC<{ title: string }> = ({ title }) => (
  <div className="h-full min-h-24 flex items-center justify-center border border-dashed border-mcc-line rounded bg-mcc-void">
    <span className="text-sm text-mcc-dim">
      Loading {title}…
    </span>
  </div>
);

/** Keep reserved channels visible without drawing a trace or implying an alarm. */
const NoDataStrip: React.FC<{ def: ChannelDef }> = ({ def }) => (
  <div
    data-testid={`strip-nodata-${def.id}`}
    className="border-b border-mcc-line px-3 py-2.5 last:border-b-0"
  >
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <span className="min-w-0 text-[13px] font-medium text-mcc-text">{def.title}</span>
      <span className="shrink-0 text-[12px] text-mcc-dim">
        {def.unit ? `${def.unit} · ` : ''}not telemetered
      </span>
    </div>
  </div>
);

// ── tile renderers ───────────────────────────────────────────────────────────

const StripTile: React.FC<{ panel: PanelRef; history: TelemetrySnapshot[] }> = ({ panel, history }) => {
  // Profile revision: boot renders with the bundled catalog and swaps the
  // active profile in when the fetch settles (main.tsx). Without this dep the
  // defs memo below survives the swap with bundled title/range/limits forever
  // (reviewer finding #1, polish wave) — same subscription pattern as the
  // recording revision directly underneath.
  const profileRevision = useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
  const defs = useMemo(
    () => (panel.channelIds ?? []).map((id) => getChannel(id)).filter((d): d is ChannelDef => d !== undefined),
    // profileRevision is intentional: see the comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panel.channelIds, profileRevision],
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
          // Conditional spread, never `provenance: def.provenance`: the
          // no-key-when-absent invariant (g1SpacecraftProfile.test.ts:366)
          // keeps every shipped bundled def byte-identical.
          ...(def.provenance ? { provenance: def.provenance } : {}),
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
  // PROFILE EMPTY INTERSECTION: under an active spacecraft profile the defs
  // memo above is the curated ids ∩ the profile's channels (getChannel drops
  // absent ids silently — individual absences are silent omission by design:
  // the profile IS the spacecraft definition). When that drops EVERY curated
  // id, `defs` is empty and both banks below vanish, leaving the tile body a
  // bare empty div — indistinguishable from a rendering failure. Render the
  // header plus one explicit line instead. Present-but-dark channels stay on
  // the NoDataStub path (dead.length > 0); profile-only ids are a deferred
  // "PROFILE CHANNELS" strip, not this tile's job. `getActiveProfile()` is
  // read during render keyed on `profileRevision` (the same subscription the
  // defs memo uses), so a profile swap re-renders this state. With no profile
  // active the branch never fires and rendering is byte-identical.
  const profileActive = getActiveProfile() !== null;
  if (profileActive && defs.length === 0) {
    return (
      <section
        className="mcc-panel min-w-0"
        aria-label={`${title} engineering strips — no channels for this position in the active spacecraft profile`}
      >
        <header className="mcc-tile-head flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <h3 className="text-sm font-semibold text-mcc-text">{title}</h3>
        </header>
        <p
          data-testid={`strip-empty-${title}`}
          className="px-3 py-2.5 text-[13px] text-mcc-dim"
        >
          No channels for this position in the active spacecraft profile
        </p>
      </section>
    );
  }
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
          className="mcc-panel min-w-0"
          aria-label={`${title} engineering strips — ${dead.length} channel${dead.length === 1 ? '' : 's'} not telemetered`}
        >
          {live.length === 0 && (
            <header className="mcc-tile-head flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
              <h3 className="text-sm font-semibold text-mcc-text">
                {title}
              </h3>
              <span className="text-[12px] text-mcc-dim tabular-nums">
                {dead.length} ch · No downlink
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
      <div className="mcc-inset flex flex-col items-start gap-2 p-4">
        <span className="text-[13px] font-medium text-mcc-dim">{PHASE_LABEL[clock.phase]}</span>
        <span
          data-testid="big-clock-primary"
          className={`mcc-readout text-[clamp(1.5rem,5cqw,2.25rem)] font-semibold leading-none tracking-tight ${
            clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
          }`}
        >
          {clock.tMinusDisplay ?? clock.metDisplay}
        </span>
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-mcc-dim">
          <span>TET <span className="mcc-readout">{clock.tetDisplay}</span></span>
          <span>{clock.running ? 'Clock running' : 'Clock stopped'}</span>
        </div>
      </div>
    </TileFrame>
  );
};

/** Space weather: compact dock tile that opens the registered HUD modal.
 *
 *  The dialog itself is mounted ONCE by the registry layer
 *  (layout/modalRegistry.tsx `spaceweather` def → ModalSlot in
 *  ModalChrome.tsx, rendered by ModalLayer in App). This tile only flips
 *  the store flag — the same `openModalId` door MissionHeader
 *  (MissionHeader.tsx:319) and the Tools menu (ModalChrome.tsx:146) use.
 *  A local <Modal> mount here would be a second aria-modal dialog with
 *  the same title, invisible to ModalLayer's Escape chain and inert on
 *  backdrop click (Modal only dismisses when given an onClose). */
const SpaceWxTile: React.FC<{ panel: PanelRef }> = ({ panel }) => (
  <TileFrame title={panel.title ?? 'SPACE WEATHER'}>
    <div className="mcc-inset flex flex-col items-start gap-3 p-4">
      <span className="text-[13px] text-mcc-dim">
        Orbital environment and space weather conditions.
      </span>
      <button
        type="button"
        data-testid="spacewx-open-btn"
        onClick={() => openModalId('spaceweather')}
        className="od-control"
      >
        Open space weather
      </button>
    </div>
  </TileFrame>
);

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
    <TileFrame title={panel.title ?? 'GROUND TRACK WALL — STATION NETWORK'} className="@2xl:col-span-2">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="h-52 @sm:h-72">
          <GroundTrackWall
            trackSamples={samples}
            scLat={state.latitudeDeg}
            scLon={state.longitudeDeg}
            altitudeKm={state.altitudeKm}
            kpReading={kpReading}
            nowMs={state.timestamp}
            compact
            className="h-full"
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
    <TileFrame title={panel.title ?? 'TELEMETRY DASHBOARD'} className="@2xl:col-span-2">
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
    <TileFrame title={panel.title ?? 'FDIR CHECKLIST'} className="@2xl:col-span-2">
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

// ── console status ───────────────────────────────────────────────────────────

const ConsoleStatus: React.FC<{ callsign: string; title: string; blurb: string }> = ({
  callsign,
  title,
  blurb,
}) => {
  const clock = useMissionClock();
  return (
    <aside
      aria-label="Console status and mission clock"
      className="mcc-panel grid min-w-0 gap-4 p-4 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] @lg:items-start"
    >
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-mcc-text">
          <span className="sr-only">{title} · </span>
          <span data-testid="console-callsign">{callsign}</span> desk
        </p>
        <p className="mt-1 text-[13px] leading-relaxed text-mcc-dim">{blurb}</p>
        <p className="mt-3 flex items-center gap-2 text-[13px] font-medium text-mcc-text">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${clock.running ? 'bg-mcc-nominal' : 'bg-mcc-dim'}`}
            aria-hidden="true"
          />
          {clock.running ? 'Simulating · 1 Hz' : 'Standby · No downlink'}
        </p>
        {!clock.running && (
          <p className="mt-1 text-[13px] leading-relaxed text-mcc-dim">
            Press <strong className="text-mcc-text">Begin countdown</strong> in the{' '}
            <a
              href="#flight-director-rail"
              className="font-medium text-mcc-info underline decoration-mcc-line-strong underline-offset-2 hover:text-mcc-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mcc-info"
            >
              Flight operations panel
            </a>{' '}
            to start the run.
          </p>
        )}
      </div>
      <div className="min-w-0 border-t border-mcc-line pt-3 @lg:border-t-0 @lg:border-l @lg:pt-0 @lg:pl-4">
        <h2 className="text-[13px] font-semibold text-mcc-text">Mission clock</h2>
        <div
          data-testid="identity-clock-primary"
          className={`mcc-readout mt-2 text-[26px] font-semibold leading-none tracking-tight tabular-nums ${
            clock.tMinusDisplay !== null ? 'text-mcc-caution' : 'text-mcc-info'
          }`}
        >
          {clock.tMinusDisplay ?? clock.metDisplay}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[12px]">
          <div><dt className="text-mcc-dim">TET</dt><dd className="mcc-readout tabular-nums">{clock.tetDisplay}</dd></div>
          <div><dt className="text-mcc-dim">MET</dt><dd className="mcc-readout tabular-nums">{clock.metDisplay}</dd></div>
          <div><dt className="text-mcc-dim">Phase</dt><dd className="text-mcc-text">{PHASE_LABEL[clock.phase]}</dd></div>
          <div><dt className="text-mcc-dim">Status</dt><dd className={clock.running ? 'text-mcc-nominal' : 'text-mcc-faint'}>{clock.running ? 'Running' : 'Stopped'}</dd></div>
        </dl>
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
  // T4: the synthetic PROFILE CHANNELS tile (pos.panels map below) must
  // appear/disappear when the active profile swaps after mount — the parent
  // therefore subscribes to the profile revision itself, keying the
  // derivation memo on it. Without this the tile list would only change on
  // the next 1 Hz history tick.
  const profileRevision = useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
  const profileOnlyChannelIds = useMemo(
    () => (pos?.id === 'FLIGHT' ? deriveProfileOnlyChannelIds(getChannelCatalog()) : []),
    // profileRevision is intentional: see the comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pos?.id, profileRevision],
  );
  // React-19 pilot instrumentation (dev-only): Profiler onRender logger for
  // strip tiles. Mounted ONLY under `import.meta.env.DEV` below (the ternary
  // at the strip case dead-code-eliminates it in production builds).
  //
  // ENABLING A PROFILER-LINKED RENDER: with the React DevTools extension
  // installed, open DevTools → ⚛ Components → Profiler tab ("Record why
  // each component rendered") and click Record; the `profiler-render`
  // console.debug lines from this callback must appear as strips commit,
  // and DevTools' highlight/profiling panels light up for the named
  // `strip:*` profilers only (the wrapper is dev-only, so production is
  // unaffected).
  const onStripProfilerRender = useCallback(
    (
      id: string,
      _phase: 'mount' | 'update' | 'nested-update',
      actualDuration: number,
      baseDuration: number,
    ) => {
      if (!import.meta.env.DEV) return;
      console.debug(`profiler-render ${id}`, {
        id,
        phase: _phase,
        actualDuration,
        baseDuration,
      });
    },
    [],
  );

  if (!pos) {
    return (
      <section
        data-testid="console-unknown"
        className={`mcc-panel p-6 text-sm text-mcc-caution ${className}`}
      >
        Console position not in roster: {String(position)}
      </section>
    );
  }

  return (
    <section
      // A02 MINOR-5: stable id targeted by the workspace tab bar's aria-controls.
      id={`mcc-console-${pos.id}`}
      data-testid={`console-${pos.id}`}
      aria-label={`${pos.callsign} console`}
      className={`@container w-full min-w-0 bg-mcc-void ${className}`}
    >
      <div className="grid min-w-0 gap-4">
        <ConsoleStatus callsign={pos.callsign} title={pos.title} blurb={pos.blurb} />
        <div className="grid min-w-0 auto-rows-min items-start gap-4 @2xl:grid-cols-2">
          {(() => {
            // T4: profile-only channels (panelSampling
            // `deriveProfileOnlyChannelIds`) dock LAST on FLIGHT only, as
            // ONE synthetic strip tile through the unchanged StripTile —
            // telemetered (alias) ids plot live, dark ids keep their honest
            // NO DATA stubs, and a loaded recording promotes a recorded
            // profile-only column exactly as it does for curated ids. The
            // tile is NOT added to the static CONSOLE_POSITIONS roster: it is
            // derived from the active catalog, so it appears/disappears with
            // the profile via `profileOnlyChannelIds` above. `panelKey`
            // identity (kind + title) keys it, so it survives roster edits.
            const panels: PanelRef[] =
              profileOnlyChannelIds.length > 0
                ? [
                    ...pos.panels,
                    { kind: 'strip', title: 'PROFILE CHANNELS', channelIds: profileOnlyChannelIds },
                  ]
                : pos.panels;
            const keyForPanels = panelKey(panels);
            return panels.map((panel) => {
              // CORRECTNESS (F3): identity key, never the array index — see
              // panelKey above.
              const key = keyForPanels(panel);
              switch (panel.kind) {
                case 'strip': {
                  const tile = <StripTile key={key} panel={panel} history={history} />;
                  return import.meta.env.DEV ? (
                    <Profiler
                      key={key}
                      id={`strip:${panel.title ?? key}`}
                      onRender={onStripProfilerRender}
                    >
                      {tile}
                    </Profiler>
                  ) : (
                    tile
                  );
                }
                case 'alarms':
                  return (
                    <section key={key} aria-label={panel.title ?? 'MASTER ALARM'} className="min-w-0">
                      <MasterAlarmPanel />
                    </section>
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
