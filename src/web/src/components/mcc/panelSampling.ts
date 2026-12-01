/**
 * M3 (Wave 54 · 2026-09-24): panelSampling — pure data derivation for the
 * panelRegistry windowed panels ('ground-wall' + 'telemetry-strips').
 *
 * Why this module exists: the D-39 bug class is "a sampled value reads
 * NO DATA forever because the wired source never updates". After D-39 the
 * registry's lazy factories re-derived their samples correctly — but the
 * derivation lived INSIDE `load()` closures (panelRegistry.ts old:118-157
 * wall factory, old:189-198 `samplesForChannel`, old:202-224 `buildChannels`),
 * where no import path could unit-test it, so a regression there re-created
 * the D-39 class with no failing test (audit finding 1.12). These functions
 * are that logic, extracted byte-for-byte: panelRegistry keeps its lazy
 * dynamic-imports for the COMPONENTS and imports this module for the DATA.
 *
 * Contract:
 * - DETERMINISTIC: no React, no store subscription, no DOM, no timers, no
 *   component imports (the StripChannel type import is type-only, erased at
 *   build). The one module-level read is the imported-recording store
 *   (G3): `samplesForChannel` consults it exactly as the docked console's tile
 *   does, so a loaded recording is a SAMPLING SOURCE on both surfaces rather
 *   than only a recompute key. That store is a plain singleton, not a
 *   subscription — the caller still owns the revision dep that triggers the
 *   recompute (panelRegistry).
 * - TOTAL: a frozen or absent source (empty history, no extractor, non-finite
 *   state, a recording that omits the channel) returns the documented no-data
 *   state — [] — and never throws, never hangs, and never fabricates a trace.
 *
 * CORRECTNESS (F1): `sampleWallPasses` originally carried a
 * `altitudeKm || 550` fallback — see its docstring for why `||` was wrong and
 * `??` is the contract.
 */
import type { ChannelDef, StripSample } from '../../types/channels';
import type { TelemetrySnapshot } from '../../types/replay';
import type { SatelliteState } from '../../types/satellite';
import type { GroundTrackSample, PassRow } from '../../utils/passLut';
import { computePasses } from '../../utils/passLut';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { GROUND_STATIONS } from '../../data/groundStations';
import { getChannel, getPanelExtractor } from '../../data/channelResolver';
import { getRecording } from '../../state/recordingStore';
import { CONSOLE_POSITIONS, getConsolePosition } from './consolePositions';
import type { StripChannel } from './StackedStripPanel';

/** Wall pass-LUT altitude when the twin reports NO altitude at all. `??`, never
 *  `||`: see {@link sampleWallPasses} for why a falsy-but-measured altitude must
 *  not be substituted. */
const WALL_DEFAULT_ALTITUDE_KM = 550;

/**
 * Live ground-track samples for the windowed GROUND TRACK WALL.
 * Same call the docked MapTile makes (`deriveTrackSamples(state)` with the
 * default ±45 min @ 2 min window); the registry keys re-derivation on 10 s
 * mission-time buckets exactly as before.
 */
export function sampleWallTrackSamples(state: SatelliteState): GroundTrackSample[] {
  return deriveTrackSamples(state);
}

/**
 * Pass LUT rows for the windowed wall. An empty or all-non-finite track returns
 * [] (the honest AWAITING TRACK face), never a fabricated row.
 *
 * CORRECTNESS (F1): this used to be `{ altitudeKm: altitudeKm || 550 }`. `||`
 * substitutes on FALSINESS, not absence, so a NaN altitude — a failed
 * integration — became a confident 550 km orbit and the pass LUT filled with
 * rows at up to 27 deg peak elevation for a frame carrying no altitude at all:
 * a measurement invented from an absent reading, on the surface that decides
 * whether a station is visible. `??` names the fallback for genuinely ABSENT
 * input only; NaN passes through to computePasses, which produces no passes.
 * Matches the F1 fix already shipped in ConsoleLayout:349 / VideoWall:65 /
 * MissionTimeline:349.
 */
export function sampleWallPasses(
  track: readonly GroundTrackSample[],
  altitudeKm: number | undefined,
): PassRow[] {
  return computePasses(track, GROUND_STATIONS, {
    altitudeKm: altitudeKm ?? WALL_DEFAULT_ALTITUDE_KM,
  });
}

/**
 * History frames → sweep-chart samples for one channel. Absent extractor
 * (deliberately untelemetered ids) → [] and frames whose value is null /
 * non-finite are skipped — the D-39 honesty contract: [] renders the
 * StripChart '----' face, never a fabricated trace.
 *
 * G3: when an imported recording is loaded, the samples come from THE
 * RECORDING'S OWN TIME AXIS, not from the twin's `history` — exactly as the
 * docked ConsoleLayout.StripTile resolves them. A recording is a complete
 * series of its own; a stopped console has no twin frames at all, so a sampler
 * that read only `history` returned [] for a channel the recording carried,
 * and the floating strips could never render imported data. The recording WINS
 * over live history (loading one is the operator's explicit choice), while a
 * channel the recording omits stays [] — honest NO DATA, never a twin-derived
 * line that would look like the recording contained it.
 */
export function samplesForChannel(
  def: ChannelDef,
  history: TelemetrySnapshot[],
): StripSample[] {
  const recording = getRecording();
  if (recording) {
    const series = recording.samples.get(def.id);
    if (!series) return [];
    const out: StripSample[] = [];
    for (let i = 0; i < recording.timesSec.length; i += 1) {
      const v = series[i];
      // Absent samples are skipped, never plotted as 0 — the strip must not
      // draw a confident line through a gap that is not in the data.
      if (v !== undefined && Number.isFinite(v)) {
        out.push({ tMs: recording.timesSec[i]! * 1000, value: v });
      }
    }
    return out;
  }
  const extract = getPanelExtractor(def.id);
  if (!extract) return [];
  const out: StripSample[] = [];
  for (const frame of history) {
    const v = extract(frame.state);
    if (v !== null && Number.isFinite(v)) {
      out.push({ tMs: frame.state.timestamp, value: v });
    }
  }
  return out;
}

/**
 * The windowed TELEMETRY STRIPS channel bank: resolve the console position's
 * docked strip channel ids against the channel catalog and run
 * `samplesForChannel` over the 1 Hz twin history. Unknown position ids fall
 * back to FLIGHT (m9 contract). Channels with no data yet stay PRESENT with
 * `samples: []` — the registry ships the whole bank to StackedStripPanel,
 * whose StripChart renders the honest '----' face; this function must not
 * drop or fabricate them.
 */
export function buildPanelChannels(
  posId: string,
  history: TelemetrySnapshot[],
): StripChannel[] {
  const pos =
    getConsolePosition(posId) ?? CONSOLE_POSITIONS.find((p) => p.id === 'FLIGHT');
  return (pos?.panels ?? [])
    .flatMap((p) => p.channelIds ?? [])
    .flatMap((id) => {
      const ch = getChannel(id);
      return ch
        ? [
            {
              id: ch.id,
              title: ch.title,
              unit: ch.unit,
              samples: samplesForChannel(ch, history),
              range: ch.range,
              limits: ch.limits,
              nominalValue: ch.nominalValue,
            },
          ]
        : [];
    });
}