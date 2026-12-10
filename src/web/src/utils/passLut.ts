/**
 * M05a — Pass look-up-table math (PURE).
 *
 * Given a pre-sampled ground track ({tMs, latDeg, lonDeg}[] — the same
 * sub-satellite-point shape OrbitGroundTrackMap.tsx derives from SGP4 /
 * the sine fallback model) and the static M05a station registry, compute
 * visibility windows (passes) per station.
 *
 * Elevation/azimuth geometry DELEGATES to the canonical spherical-Earth
 * implementation in utils/orbitalGeometry.ts (lookAngles, R=6378.137 km,
 * slant-range law of cosines) — computeElevationDeg/computeAzimuthDeg are
 * thin wrappers, so planner, LUT, and engine agree bit-for-bit by
 * construction. AOS/LOS window detection mirrors groundPassPlanner's
 * state machine (elevation strictly above the station's minElevationDeg).
 *
 * No timers, no DOM, no imports from sim/ — safe for worker + test use.
 */

import type { GroundStation } from '../data/groundStations';

/** One sub-satellite-point sample of a pre-computed ground track. */
export interface GroundTrackSample {
  /** Wall-clock sample time, epoch milliseconds. */
  tMs: number;
  /** Sub-satellite latitude, degrees north. */
  latDeg: number;
  /** Sub-satellite longitude, degrees east. */
  lonDeg: number;
}

/** One computed visibility window over one station. */
export interface PassRow {
  stationId: string;
  /**
   * Acquisition of Signal — the interpolated instant the elevation crosses
   * the station's mask upward (GT-01). When the crossing has no bracketing
   * invisible sample (a pass already open at the track's first sample) this
   * is that first sample's time.
   */
  aosMs: number;
  /**
   * Loss of Signal — the interpolated instant the elevation crosses the mask
   * downward (GT-01). When there is no closing sample (a pass still open at
   * the track's end) this is the final sample's time.
   */
  losMs: number;
  /** losMs - aosMs in seconds. */
  durationS: number;
  /** Highest elevation observed within the window, degrees. */
  peakElevationDeg: number;
  /** Azimuth (deg, 0..360, clockwise from north) at peak elevation. */
  maxAzimuthDeg?: number;
}

export interface PassLutOptions {
  /** Spacecraft altitude above the ellipsoid, km. Default 550 (LEO). */
  altitudeKm?: number;
  /** Set false to omit maxAzimuthDeg from rows (default true). */
  includeAzimuth?: boolean;
}

/** WGS84 equatorial radius, km. Architecture pass: the canonical constant
 *  moved to utils/orbitalGeometry (was duplicated across planner/engine/LUT);
 *  re-exported here for the MCC consumers' single import site. (A06 T4:
 *  6378.137 is the EQUATORIAL radius; the mean radius is 6371.0 km.) */
export { EARTH_RADIUS_KM } from './orbitalGeometry';
import { lookAngles } from './orbitalGeometry';

/** Default LEO altitude used by the mission-control twin (km). */
export const DEFAULT_LEO_ALTITUDE_KM = 550;

/**
 * Topocentric elevation of the spacecraft as seen from a station, from the
 * sub-satellite point only. Delegates to orbitalGeometry.lookAngles (the
 * canonical spherical-Earth implementation) — identical math to
 * groundPassPlanner.ts computeElevation() by construction.
 */
export function computeElevationDeg(
  trackLatDeg: number,
  trackLonDeg: number,
  station: Pick<GroundStation, 'latDeg' | 'lonDeg' | 'altM'>,
  altitudeKm: number = DEFAULT_LEO_ALTITUDE_KM,
): number {
  return lookAngles(
    trackLatDeg,
    trackLonDeg,
    altitudeKm,
    station.latDeg,
    station.lonDeg,
    station.altM,
  ).elevationDeg;
}

/**
 * Azimuth (clockwise from true north, 0..360 deg) from the station to the
 * sub-satellite point. Delegates to orbitalGeometry.lookAngles; azimuth is
 * altitude-independent, so a fixed 0 km altitude is passed (only
 * .azimuthDeg is read).
 */
export function computeAzimuthDeg(
  trackLatDeg: number,
  trackLonDeg: number,
  station: Pick<GroundStation, 'latDeg' | 'lonDeg'>,
): number {
  return lookAngles(trackLatDeg, trackLonDeg, 0, station.latDeg, station.lonDeg, 0)
    .azimuthDeg;
}

function isValidSample(s: GroundTrackSample): boolean {
  return (
    Number.isFinite(s.tMs) && Number.isFinite(s.latDeg) && Number.isFinite(s.lonDeg)
  );
}

/**
 * Compute all passes over `stations` for a sampled ground track.
 *
 * - Input samples need not be sorted; invalid (non-finite) samples are dropped.
 * - A pass opens when the elevation first rises above station.minElevationDeg
 *   and closes when it first falls back to or below it. Both edges are placed
 *   at the LINEAR INTERPOLATION of the threshold crossing between the two
 *   bracketing samples (GT-01) — the same idea groundPassPlanner applies at its
 *   finer scan step. AOS/LOS are therefore no longer quantized to the sample
 *   grid: at the shipped 45-min span / 2-min step the old bias was up to
 *   120 s late at LOS ("in progress" persisted for up to two extra minutes).
 *   When an edge has no bracket — a pass already open at the first sample, or
 *   still open at the last — that edge keeps the sample time exactly.
 * - Result rows are sorted by aosMs ascending (station-interleaved).
 *
 * Invariant (A06 T2): every row satisfies `losMs >= aosMs` (equivalently
 * `durationS >= 0`). A degenerate pass — a single visible sample, or a pass
 * still open when the track's last sample IS the AOS sample — yields
 * `losMs === aosMs` and `durationS === 0`. Such rows are KEPT on purpose:
 * they are honest zero-length observations of the threshold crossing, and
 * dropping them would hide real (if brief) visibility at coarse sampling.
 * (Bracketless edges keep the sample time, which preserves the degenerate
 * losMs === aosMs equality.)
 */
export function computePasses(
  track: readonly GroundTrackSample[],
  stations: readonly GroundStation[],
  options: PassLutOptions = {},
): PassRow[] {
  const altitudeKm = options.altitudeKm ?? DEFAULT_LEO_ALTITUDE_KM;
  const includeAzimuth = options.includeAzimuth ?? true;

  const samples = track.filter(isValidSample).slice().sort((a, b) => a.tMs - b.tMs);
  if (samples.length === 0) return [];

  /** Interpolated epoch ms at which elevation crosses `mask` between the two
   *  bracketing samples (a below / above or above / below). Both endpoints are
   *  guaranteed on opposite sides of the mask, so the denominator is non-zero
   *  unless an endpoint sits exactly ON the mask (elevation strictly above is
   *  visible, so an "above" endpoint is > mask; below is <= mask, so the
   *  denominator can be zero only for two equal endpoints — impossible for a
   *  real crossing). Guarded anyway: fall back to the visible endpoint's time. */
  const crossingMs = (
    tA: number,
    elA: number,
    tB: number,
    elB: number,
    mask: number,
  ): number => {
    const dEl = elB - elA;
    if (dEl === 0) return elA > mask ? tA : tB;
    const f = (mask - elA) / dEl;
    const clamped = Math.max(0, Math.min(1, f));
    return tA + clamped * (tB - tA);
  };

  const rows: PassRow[] = [];

  for (const station of stations) {
    const mask = station.minElevationDeg;
    let inPass = false;
    let aosMs = 0;
    let peakEl = -90;
    let peakLat = 0;
    let peakLon = 0;
    // The previous sample of the current station's scan — the left bracket
    // for AOS/LOS interpolation (null before the first sample).
    let prev: { tMs: number; el: number } | null = null;

    const close = (losMs: number): void => {
      rows.push({
        stationId: station.id,
        aosMs,
        losMs,
        durationS: (losMs - aosMs) / 1000,
        peakElevationDeg: peakEl,
        ...(includeAzimuth
          ? { maxAzimuthDeg: computeAzimuthDeg(peakLat, peakLon, station) }
          : {}),
      });
      inPass = false;
      peakEl = -90;
    };

    for (const s of samples) {
      const el = computeElevationDeg(s.latDeg, s.lonDeg, station, altitudeKm);
      const visible = el > mask;

      if (visible && !inPass) {
        inPass = true;
        // AOS: interpolate the crossing on the bracket (prev, s) when a
        // preceding invisible sample exists. With no bracket (the track's
        // first sample is already visible) the sample time IS the AOS.
        aosMs =
          prev !== null && !(prev.el > mask)
            ? crossingMs(prev.tMs, prev.el, s.tMs, el, mask)
            : s.tMs;
        peakEl = el;
        peakLat = s.latDeg;
        peakLon = s.lonDeg;
      } else if (visible && inPass) {
        if (el > peakEl) {
          peakEl = el;
          peakLat = s.latDeg;
          peakLon = s.lonDeg;
        }
      } else if (!visible && inPass) {
        // LOS: the previous sample is the last visible one (the pass opened on
        // an earlier iteration), so (prev, s) is the closing bracket.
        const losMs =
          prev !== null && prev.el > mask
            ? crossingMs(prev.tMs, prev.el, s.tMs, el, mask)
            : s.tMs;
        close(losMs);
      }
      prev = { tMs: s.tMs, el };
    }

    // Pass still open at end of track: close at the last sample time
    // (no closing bracket exists, so the edge keeps the sample time).
    if (inPass) close(samples[samples.length - 1].tMs);
  }

  rows.sort((a, b) => a.aosMs - b.aosMs);
  return rows;
}
