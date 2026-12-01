/**
 * M10 (2026-09-18): mccTrack — shared live ground-track derivation for the
 * MCC map tiles (ConsoleLayout 'map' kind + VideoWall ground-track slot).
 *
 * W4D (2026-09-19): when the active spacecraft model carries a TLE
 * (tleLine1 + tleLine2), the track is now derived with real SGP4 through
 * OrbitPropagator — matching how OrbitGroundTrackMap propagates — and only
 * falls back to the honest circular-orbit model (unchanged, byte-compatible)
 * when no TLE is present or SGP4 yields fewer than SGP4_MIN_SAMPLES valid
 * points across the window (e.g. a garbage/expired TLE that the propagator
 * rejects).
 *
 * Epoch anchoring: SGP4 samples are stamped at tMs = state.timestamp +
 * m * 60_000. state.timestamp is the epoch-ms of the newest twin frame — the
 * twin's own clock — so the derived track stays coherent with the live
 * marker the tiles render from that same frame. This deliberately avoids the
 * wall-clock mixing that made the legacy OrbitGroundTrackMap polyline slide
 * (see the missionStartMs anchor caveat there).
 */
import type { SatelliteState } from '../types/satellite';
import { OrbitPropagator } from '../sim/orbitPropagator';
import type { GroundTrackSample } from './passLut';
import { groundTrackLatitudeDeg } from './groundTrack';

/** Which derivation produced the track — surfaced by tiles as "SGP4 / MODEL". */
export type TrackSource = 'SGP4' | 'MODEL';

/** Minimum valid SGP4 points across the window before we trust the track. */
const SGP4_MIN_SAMPLES = 10;

/** Non-empty TLE pair on the active spacecraft model, if any. */
function tleLines(state: SatelliteState): [string, string] | null {
  const m = state.spacecraftModel as { tleLine1?: string; tleLine2?: string } | undefined;
  const line1 = m?.tleLine1?.trim();
  const line2 = m?.tleLine2?.trim();
  return line1 && line2 ? [line1, line2] : null;
}

/**
 * SGP4 samples ±spanMin around the frame clock at stepMin intervals, or null
 * when unavailable (no TLE, propagator throw, or too few finite points).
 */
function sgp4TrackSamples(
  state: SatelliteState,
  spanMin: number,
  stepMin: number,
): GroundTrackSample[] | null {
  const lines = tleLines(state);
  if (!lines) return null;
  try {
    const prop = new OrbitPropagator(lines[0], lines[1]);
    const out: GroundTrackSample[] = [];
    for (let m = -spanMin; m <= spanMin; m += stepMin) {
      const tMs = state.timestamp + m * 60_000;
      const pos = prop.propagate(new Date(tMs));
      if (!pos || !Number.isFinite(pos.latitudeDeg) || !Number.isFinite(pos.longitudeDeg)) {
        continue;
      }
      // OrbitPropagator normalises longitude to [0, 360); GroundTrackSample
      // speaks [-180, 180].
      out.push({
        tMs,
        latDeg: pos.latitudeDeg,
        lonDeg: pos.longitudeDeg > 180 ? pos.longitudeDeg - 360 : pos.longitudeDeg,
      });
    }
    return out.length >= SGP4_MIN_SAMPLES ? out : null;
  } catch {
    // Malformed TLE rejected by the propagator — caller falls back to model.
    return null;
  }
}

/**
 * W59 (2026-10-05): honesty guard for the MODEL path. The loop above pushes
 * unconditionally, and the circular-orbit model divides by `orbitalPeriodMin`
 * and takes Math.asin of a product — so a cold twin (inclinationDeg NaN before
 * the model is populated, or a non-finite longitude/period) produced a full
 * 46-sample track of latDeg: NaN. Downstream that NaN polyline was drawn by the
 * MCC map tiles and the VideoWall ground-track slot, and passLut's
 * isValidSample filter SILENTLY DROPPED every sample — so the pass planner
 * reported "no passes" instead of an error, i.e. an empty sky read as a
 * healthy one. The SGP4 path has always guarded (Number.isFinite at the
 * sample push); this gives the model path the same contract.
 *
 * The filter is a NO-OP for every finite state — it only DROPS samples that
 * were never usable — so the byte-compatible finite-input output (span/step
 * defaults, sample count, per-sample arithmetic) is untouched. We still return
 * the array even if it empties out, so the shape stays a GroundTrackSample[].
 */
function isFiniteTrackSample(s: GroundTrackSample): boolean {
  return (
    Number.isFinite(s.tMs) && Number.isFinite(s.latDeg) && Number.isFinite(s.lonDeg)
  );
}

/** Honest circular-orbit model track (legacy path, kept byte-compatible). */
function modelTrackSamples(
  state: SatelliteState,
  spanMin: number,
  stepMin: number,
): GroundTrackSample[] {
  const out: GroundTrackSample[] = [];
  // GT-05: was `state.orbitalPeriodMin || 95.2`. That `||` re-introduced the
  // invented-measurement fallback the console path removed (see
  // groundTrackPolyline.ts PERIOD-ZERO): a zero or NaN period was substituted
  // BEFORE the divide, so it produced a clean, finite, plausible 95.2-minute
  // track — a ground track drawn from an orbit period no telemetry ever
  // produced, indistinguishable on the wall from a real one. With no usable
  // period there IS no ground track to draw: the honest answer is an empty
  // track, which every consumer already renders as its no-data face
  // (GroundTrackWall "AWAITING TRACK", the pass LUT's empty state). This is
  // the same contract as the console polyline path, so the two surfaces give
  // the same answer for the same frame.
  const periodMin = state.orbitalPeriodMin;
  const usablePeriod =
    typeof periodMin === 'number' && Number.isFinite(periodMin) && periodMin > 0;
  if (!usablePeriod) return [];
  // A06 T8 (documented simplification): Earth rotation uses the 86 400 s
  // SOLAR day, not the 86 164 s sidereal day — a ~0.27 % nodal-drift rate
  // error, far below the model's circular-orbit approximation. Kept for
  // byte-compat with the legacy twin; do not "fix" without a golden refresh.
  const earthRotDegPerSec = 360 / 86400;
  const satSpeedDegPerSec = 360 / (periodMin * 60);
  for (let m = -spanMin; m <= spanMin; m += stepMin) {
    const timeSec = state.missionTimeSeconds + m * 60;
    const rawLng =
      (((state.longitudeDeg + (satSpeedDegPerSec - earthRotDegPerSec) * (m * 60)) % 360) + 360) %
      360;
    out.push({
      tMs: state.timestamp + m * 60_000,
      latDeg: groundTrackLatitudeDeg(timeSec, state.inclinationDeg, periodMin),
      lonDeg: rawLng > 180 ? rawLng - 360 : rawLng,
    });
  }
  return out.filter(isFiniteTrackSample);
}

/**
 * Sample the live ground track around "now": real SGP4 when the spacecraft
 * model carries a usable TLE, otherwise the circular-orbit model. Signature
 * and model-path output are unchanged from M10 for existing callers/tests.
 */
export function deriveTrackSamples(
  state: SatelliteState,
  spanMin = 45,
  stepMin = 2,
): GroundTrackSample[] {
  // A06 T1: stepMin <= 0 would spin the sampling loop forever (0) or drive it
  // away from the window (negative) — fail fast instead.
  if (!(stepMin > 0)) {
    throw new TypeError(`deriveTrackSamples: stepMin must be > 0, got ${stepMin}`);
  }
  return sgp4TrackSamples(state, spanMin, stepMin) ?? modelTrackSamples(state, spanMin, stepMin);
}

/**
 * A06 N5 probe geometry: 12 points at 15-minute intervals (±82.5 min around
 * the frame clock). The window is WIDER than the default derivation span, so
 * a TLE that clears this gate also clears deriveTrackSamples' — the tile
 * label can no longer claim "SGP4" on a single lucky point while the actual
 * polyline fell back to the model.
 */
const PROBE_SPAN_MIN = 82.5;
const PROBE_STEP_MIN = 15;

/**
 * True when a SGP4 track is available for this state: the model carries a
 * non-empty TLE pair AND the propagator passes the SAME ≥ SGP4_MIN_SAMPLES
 * validity gate deriveTrackSamples applies — evaluated on a cheap 12-point
 * probe. Note: this re-parses the TLE (twoline2satrec) and runs 12
 * propagations (~sub-ms), so it is probe-only — call it on state changes /
 * label refresh, never per animation frame.
 */
export function sgp4TrackAvailable(state: SatelliteState): boolean {
  return sgp4TrackSamples(state, PROBE_SPAN_MIN, PROBE_STEP_MIN) !== null;
}

/** Companion to deriveTrackSamples: which source its output came from. */
export function getTrackSource(state: SatelliteState): TrackSource {
  return sgp4TrackAvailable(state) ? 'SGP4' : 'MODEL';
}

export default deriveTrackSamples;
