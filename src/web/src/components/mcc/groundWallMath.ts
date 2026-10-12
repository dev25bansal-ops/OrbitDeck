/**
 * M05b — Pure math helpers for the MCC ground-track wall (no DOM, no timers).
 *
 * Provides:
 *  - lonLatToXY(): equirectangular projection matching the wall viewBox.
 *  - greatCircleFootprintPoints(): instantaneous visibility footprint polygon
 *    from the sub-satellite point (central-angle circle r = acos(R / (R+h)),
 *    spherical Earth R = 6378.137 km — same constant as utils/passLut).
 *  - splitPolylineAtAntimeridian(): normalise vertices to (-180, 180] and
 *    break a polyline wherever consecutive vertices jump 180° or more of
 *    longitude, inserting interpolated ±180 endpoints so the SVG never
 *    draws a wrap-around streak.
 *  - passRowToLutRows() + formatters: display formatting for the pass
 *    look-up-table strip (T+ MET / HH:MM:SS UTC).
 */

import type { PassRow } from '../../utils/passLut';
import { DEFAULT_LEO_ALTITUDE_KM, EARTH_RADIUS_KM } from '../../utils/passLut';
import type { MissionClockFormat } from './missionClockFormat';
import { formatMissionClock } from './missionClockFormat';

const DEG = Math.PI / 180;

/** A bare geographic point (also the polyline vertex type). */
export interface LatLon {
  latDeg: number;
  lonDeg: number;
}

/** Projected canvas point in SVG user units. */
export interface XY {
  x: number;
  y: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Wrap a longitude into (-180, +180]. */
export function normalizeLonDeg(lonDeg: number): number {
  const wrapped = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  // Represent the -180 boundary consistently as +180.
  return wrapped === -180 ? 180 : wrapped;
}

/**
 * Equirectangular projection into a width x height SVG canvas:
 * lon -180..180 -> x 0..width, lat +90..-90 -> y 0..height.
 *
 * A06 T3: this is a pure linear map with NO clamping — inputs outside the
 * domain project OUTSIDE the canvas (the coordinate space widens), e.g.
 * lon 200°E yields x > width. Callers must normalise longitudes with
 * normalizeLonDeg() first if they can arrive in the 0..360 convention.
 */
export function lonLatToXY(lonDeg: number, latDeg: number, width: number, height: number): XY {
  return {
    x: ((lonDeg + 180) / 360) * width,
    y: ((90 - latDeg) / 180) * height,
  };
}

/** Great-circle central angle between two points, degrees (haversine). */
export function centralAngleDeg(a: LatLon, b: LatLon): number {
  const la1 = a.latDeg * DEG;
  const la2 = b.latDeg * DEG;
  const dLa = la2 - la1;
  const dLo = (b.lonDeg - a.lonDeg) * DEG;
  const h =
    Math.sin(dLa / 2) ** 2 +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return (2 * Math.asin(clamp(Math.sqrt(h), 0, 1))) / DEG;
}

/**
 * Angular radius of the zero-elevation visibility footprint for a circular
 * orbit at `altitudeKm`: r = acos(R / (R + h)). ~23.0° at 550 km LEO.
 */
export function footprintCentralAngleDeg(
  altitudeKm: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
): number {
  const r = earthRadiusKm + Math.max(0, altitudeKm);
  return Math.acos(clamp(earthRadiusKm / r, -1, 1)) / DEG;
}

/**
 * Sample the footprint circle as `n` vertices around the sub-satellite point
 * (great-circle destinations at constant angular distance, bearings 0..360°).
 * Longitudes are normalised to (-180, 180]; split with
 * splitPolylineAtAntimeridian() before projecting.
 */
export function greatCircleFootprintPoints(
  centerLatDeg: number,
  centerLonDeg: number,
  altitudeKm: number,
  n: number = 64,
  earthRadiusKm: number = EARTH_RADIUS_KM,
): LatLon[] {
  const count = Math.max(3, Math.floor(n));
  const d = footprintCentralAngleDeg(altitudeKm, earthRadiusKm) * DEG;
  const p1 = clamp(centerLatDeg, -90, 90) * DEG;
  const l1 = centerLonDeg * DEG;
  const sinP1 = Math.sin(p1);
  const cosP1 = Math.cos(p1);
  const sinD = Math.sin(d);
  const cosD = Math.cos(d);
  const pts: LatLon[] = [];
  for (let i = 0; i < count; i++) {
    const bearing = (i / count) * 2 * Math.PI;
    const sinLat2 = sinP1 * cosD + cosP1 * sinD * Math.cos(bearing);
    const lat2 = Math.asin(clamp(sinLat2, -1, 1));
    const lon2 =
      l1 +
      Math.atan2(
        Math.sin(bearing) * sinD * cosP1,
        cosD - sinP1 * sinLat2,
      );
    pts.push({
      latDeg: lat2 / DEG,
      lonDeg: normalizeLonDeg(lon2 / DEG),
    });
  }
  return pts;
}

/** True when `station` sits inside the footprint circle of `subSat`. */
export function isWithinFootprint(
  station: LatLon,
  subSat: LatLon,
  altitudeKm: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
): boolean {
  return centralAngleDeg(station, subSat) <= footprintCentralAngleDeg(altitudeKm, earthRadiusKm);
}

/**
 * Split a polyline wherever consecutive vertices cross the antimeridian
 * (|Δlon| >= 180° after normalisation). Each crossing becomes a clean break:
 * the outgoing segment ends at ±180 and the incoming segment starts at ∓180
 * with the latitude linearly interpolated between the bracketing vertices.
 * Returns one or more segments; a track that never crosses yields exactly
 * one segment.
 *
 * A06 T5: every vertex is first wrapped with normalizeLonDeg(), so callers
 * may mix the ±180 and 0..360 conventions (a vertex at exactly -180 becomes
 * +180 and does NOT spuriously split its neighbours), and an exact ±180°
 * jump — ambiguous under `> 180` — is treated as a crossing under `>= 180`.
 */
export function splitPolylineAtAntimeridian(points: readonly LatLon[]): LatLon[][] {
  if (points.length === 0) return [];
  const pts: LatLon[] = points.map((p) => ({ latDeg: p.latDeg, lonDeg: normalizeLonDeg(p.lonDeg) }));
  const segments: LatLon[][] = [];
  let current: LatLon[] = [pts[0] as LatLon];

  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1] as LatLon;
    const cur = pts[i] as LatLon;
    const dLon = cur.lonDeg - prev.lonDeg;

    if (Math.abs(dLon) >= 180) {
      // Crossing detected. Unwrap `cur` relative to `prev` and interpolate
      // the crossing latitude at the boundary longitude (±180).
      const boundary = prev.lonDeg >= 0 ? 180 : -180;
      const curUnwrapped =
        cur.lonDeg + (prev.lonDeg >= 0 ? (cur.lonDeg < 0 ? 360 : 0) : cur.lonDeg > 0 ? -360 : 0);
      const span = curUnwrapped - prev.lonDeg;
      const f = span === 0 ? 0 : (boundary - prev.lonDeg) / span;
      const crossLat = prev.latDeg + f * (cur.latDeg - prev.latDeg);

      current.push({ latDeg: crossLat, lonDeg: boundary });
      segments.push(current);
      // Seed the continuation at the UNWRAPPED position, projected back into the
      // canonical [-180, 180] band — NOT at `-boundary`.
      //
      // The pre-fix code seeded `cur` at `-boundary`. When `cur` sat exactly ON
      // the opposite boundary (the normal end-point of a track that wrapped), it
      // already equalled `-boundary`, so the new segment began with two points at
      // the same longitude and the renderer drew a 360°-wide streak across the
      // map — the exact artefact this function exists to prevent. Projecting the
      // unwrapped continuation keeps the two ends of the split pinned to the same
      // crossing latitude at opposite longitudes (K3-20).
      current = [
        { latDeg: crossLat, lonDeg: -boundary },
        { latDeg: cur.latDeg, lonDeg: normalizeLonDeg(curUnwrapped) },
      ];
    } else {
      current.push(cur);
    }
  }
  segments.push(current);
  return segments;
}

// ─── Pass-LUT display formatting ────────────────────────────────────────────

export type LutStatus = 'past' | 'now' | 'future';

/** One display-ready LUT row derived from a PassRow. */
export interface LutRow {
  stationId: string;
  /** Callsign-style label (shortCode when a map is supplied, else id). */
  stationLabel: string;
  aosMs: number;
  losMs: number;
  durationS: number;
  peakElevationDeg: number;
  /** "T+HH:MM:SS" mission-elapsed AOS; '' when no MET epoch was supplied. */
  aosTPlus: string;
  /** "HH:MM:SS" wall-clock AOS in UTC. */
  aosUtc: string;
  /** "MM:SS" (or "HH:MM:SS" above one hour) pass duration. */
  durationLabel: string;
  /** Peak elevation with one decimal, e.g. "72.4". */
  elevationLabel: string;
  status: LutStatus;
  /** 0..2 for the next three upcoming (incl. in-progress) rows; else null. */
  nextRank: number | null;
}

export interface LutFormatOptions {
  /** Mission-epoch (MET=0) wall-clock time, ms. Omit to drop T+ labels. */
  metEpochMs?: number;
  /** "Now" for status/rank computation. Default Date.now(). */
  nowMs?: number;
  /** stationId -> short display label (typically station.shortCode). */
  stationLabels?: Record<string, string>;
}

function pad2(v: number): string {
  return v.toString().padStart(2, '0');
}

/**
 * Format mission-elapsed seconds as "T+HH:MM:SS" (or "T-HH:MM:SS" before
 * the epoch). Values beyond 99 h grow the hours field to 3 digits.
 *
 * Two-digit hours, SIGNED — the only signed T+ stamp in the folder, because the
 * ground wall previews a pass that has not happened yet and negative elapsed time
 * is meaningful. Since K3-21 the arithmetic lives in the shared
 * missionClockFormat module; this wrapper pins only this surface's contract.
 */
export function formatTPlus(missionElapsedSec: number): string {
  return formatMissionClock(missionElapsedSec, GROUND_WALL_CLOCK);
}

/**
 * The ground wall's clock contract. A non-finite input renders `T+--:--:--`
 * rather than the previous `T+00:00:00`, which displayed a broken mission clock
 * as a perfectly plausible "we are at the very start of the mission" reading
 * (K3-38).
 */
const GROUND_WALL_CLOCK: MissionClockFormat = {
  hoursWidth: 2,
  signed: true,
  nonFinite: 'invalid',
};

/** Format epoch milliseconds as UTC "HH:MM:SS". */
export function formatUtcHms(epochMs: number): string {
  // K3-55 (re-filed: the queue entry pointed at ttyExport.ts, which has no
  // formatUtcHms). Reject a non-finite epoch BEFORE constructing the Date.
  // The pre-fix order built `new Date(NaN)` first and only tested it on the
  // next line, so every broken epoch allocated an Invalid Date that was then
  // thrown away -- once per LUT row, per render, on the operator wall.
  if (!Number.isFinite(epochMs)) return '--:--:--';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** Format a duration in seconds as "MM:SS", upgrading to "HH:MM:SS" ≥ 1 h. */
export function formatDurationHms(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return hh > 0 ? `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}` : `${pad2(mm)}:${pad2(ss)}`;
}

/**
 * Convert raw PassRows into display-ready LutRows:
 * sorted by AOS ascending, each tagged past / now / future against `nowMs`,
 * with the next three upcoming (in-progress counts as upcoming) ranked 0..2.
 */
export function passRowToLutRows(
  passes: readonly PassRow[],
  options: LutFormatOptions = {},
): LutRow[] {
  const nowMs = options.nowMs ?? Date.now();
  const metEpochMs = options.metEpochMs;
  const labels = options.stationLabels;
  const hasMet = metEpochMs !== undefined && Number.isFinite(metEpochMs);

  const sorted = passes
    .filter((p) => Number.isFinite(p.aosMs) && Number.isFinite(p.losMs))
    .slice()
    .sort((a, b) => a.aosMs - b.aosMs);

  let upcomingSeen = 0;
  return sorted.map((p) => {
    const status: LutStatus =
      p.losMs < nowMs ? 'past' : p.aosMs <= nowMs ? 'now' : 'future';
    let nextRank: number | null = null;
    if (status !== 'past') {
      if (upcomingSeen < 3) nextRank = upcomingSeen;
      upcomingSeen += 1;
    }
    return {
      stationId: p.stationId,
      stationLabel: labels?.[p.stationId] ?? p.stationId,
      aosMs: p.aosMs,
      losMs: p.losMs,
      durationS: p.durationS,
      peakElevationDeg: p.peakElevationDeg,
      aosTPlus: hasMet ? formatTPlus((p.aosMs - (metEpochMs as number)) / 1000) : '',
      aosUtc: formatUtcHms(p.aosMs),
      durationLabel: formatDurationHms(p.durationS),
      // W59: this was the LAST unguarded formatter in the row — `aosUtc`,
      // `durationLabel` and `aosTPlus` all coerce a non-finite input to a dash,
      // but `peakElevationDeg.toFixed(1)` rendered the literal string "NaN" in
      // the MAX EL column. The row filter above only validates aosMs/losMs, so
      // any pass row carrying a non-finite peak elevation reached this line.
      // computePasses cannot currently produce one (peakEl is seeded to -90 and
      // only ever assigned a computed elevation), but this is an exported
      // formatter taking a `readonly PassRow[]` from outside the module, and
      // printing "NaN" where a number belongs is exactly the failure an operator
      // cannot distinguish from a real reading. Render the same dash the sibling
      // formatters use.
      elevationLabel: Number.isFinite(p.peakElevationDeg)
        ? p.peakElevationDeg.toFixed(1)
        : '--',
      status,
      nextRank,
    };
  });
}

/** Default altitude re-export so the wall module has one import site. */
export const WALL_DEFAULT_ALTITUDE_KM = DEFAULT_LEO_ALTITUDE_KM;

// ─── C09 — Kp-index storm-watch overlay ─────────────────────────────────────
//
// NOAA SWPC planetary K-index bands (https://www.swpc.noaa.gov/products/
// planetary-k-index). Kp is quoted in thirds (0.0, 0.3, 0.7 ...), and the
// storm thresholds land on integer boundaries: Kp 5 = G1 (minor storm),
// 6 = G2, 7 = G3, 8 = G4, 9 = G5 (extreme). We collapse those into four
// display bands:
//   QUIET     kp < 3
//   UNSETTLED 3.0 <= kp < 5.0   (active/unsettled, below storm)
//   STORM     5.0 <= kp < 7.0   (G1-G2)
//   SEVERE    kp >= 7.0         (G3+)
// A null / un-usable Kp yields UNKNOWN — the overlay never fabricates.

export type KpBand = 'QUIET' | 'UNSETTLED' | 'STORM' | 'SEVERE' | 'UNKNOWN';

/** Short human-readable band label for the corner badge. */
export const KP_BAND_LABELS: Record<KpBand, string> = {
  QUIET: 'QUIET',
  UNSETTLED: 'UNSETTLED',
  STORM: 'STORM G1+',
  SEVERE: 'SEVERE G3+',
  UNKNOWN: 'Kp —',
};

/**
 * Classify a Kp value into a display band. Non-finite values are treated as
 * null (UNKNOWN) — a NaN must never masquerade as QUIET.
 */
export function kpBand(kp: number | null): { band: KpBand; label: string } {
  if (kp === null || !Number.isFinite(kp)) return { band: 'UNKNOWN', label: KP_BAND_LABELS.UNKNOWN };
  const band: KpBand = kp < 3 ? 'QUIET' : kp < 5 ? 'UNSETTLED' : kp < 7 ? 'STORM' : 'SEVERE';
  return { band, label: KP_BAND_LABELS[band] };
}

/**
 * Full-wall tint opacity for a band. Subtle by design (max 0.18) so the
 * overlay never obscures stations/passes drawn above it.
 */
export function kpTintOpacity(band: KpBand): number {
  switch (band) {
    case 'QUIET':
      return 0;
    case 'UNSETTLED':
      return 0.06;
    case 'STORM':
      return 0.12;
    case 'SEVERE':
      return 0.18;
    case 'UNKNOWN':
      return 0.04;
  }
}

/** Tint colour per band (storms read as red/amber, unknown as neutral). */
export function kpTintFill(band: KpBand): string {
  switch (band) {
    case 'QUIET':
      return 'var(--color-mcc-nominal)';
    case 'UNSETTLED':
      return 'var(--color-mcc-caution)';
    case 'STORM':
    case 'SEVERE':
      return 'var(--color-mcc-critical)';
    case 'UNKNOWN':
      return 'var(--color-mcc-dim)';
  }
}

/**
 * A Kp reading plus its data timestamp, as the overlay receives it from
 * telemetryStore's selectKp() (latest entry) — `fetchedAtMs` falls back to
 * the snapshot-level fetch time when the entry itself has no timestamp.
 */
export interface KpReading {
  /** Planetary K-index value, or null when the feed has no usable value. */
  kp: number | null;
  /** Data timestamp (ms epoch) of the reading; null when unknown. */
  timestampMs: number | null;
  /** When the server last successfully fetched the feed (ms epoch). */
  fetchedAtMs: number | null;
}

/** Everything the wall needs to render the storm-watch overlay honestly. */
export interface KpOverlayInfo {
  band: KpBand;
  /** Band label, e.g. "QUIET" / "STORM G1+" / "Kp —". */
  label: string;
  /** Numeric reading label, e.g. "5.3" — never shown when stale/missing. */
  valueLabel: string | null;
  /** Human data age, e.g. "now", "12m", "3h" — '' when unknown. */
  ageLabel: string;
  /** True when data exists but is too old to present as live (>= 30 min). */
  stale: boolean;
  /** True when there is no Kp data at all. */
  noData: boolean;
  /** Full-wall tint opacity (kpTintOpacity of the effective band). */
  tintOpacity: number;
  /** Tint colour (kpTintFill of the effective band). */
  tintFill: string;
}

/** Readings older than this are presented as UNKNOWN / "Kp · OFFLINE". */
export const KP_STALE_MS = 30 * 60 * 1000;

/** Effective band for display: a stale reading demotes to UNKNOWN. */
export function kpEffectiveBand(reading: KpReading, nowMs?: number): {
  band: KpBand;
  label: string;
  stale: boolean;
  noData: boolean;
  ageMs: number | null;
} {
  const now = nowMs ?? Date.now();
  // Age uses the reading timestamp first, then the fetch time as the best
  // known lower bound on staleness. Neither => unusably old (unknown age).
  const basisMs = reading.timestampMs ?? reading.fetchedAtMs;
  const ageMs = basisMs !== null && Number.isFinite(basisMs) ? Math.max(0, now - basisMs) : null;
  const stale = ageMs === null || ageMs >= KP_STALE_MS;
  const noData = reading.kp === null;
  const effective = stale || noData ? kpBand(null) : kpBand(reading.kp);
  return { band: effective.band, label: effective.label, stale, noData, ageMs };
}

/**
 * Compose the full overlay state from a raw reading. Stale or missing data
 * is demoted to UNKNOWN: the numeric value is withheld (valueLabel null) and
 * the caller is expected to show "Kp · OFFLINE" / "Kp · NO DATA" instead.
 */
export function kpOverlayInfo(reading: KpReading, nowMs?: number): KpOverlayInfo {
  const eff = kpEffectiveBand(reading, nowMs);
  const kp = reading.kp;
  // K3-43: one guard, one printable value. The pre-fix chain
  //   `eff.stale || eff.noData ? null : kp === null ? null : kp.toFixed(1)`
  // carried an unreachable arm: kpEffectiveBand derives noData as
  // `reading.kp === null`, so once the outer guard passed, the inner
  // null test could never be true. `kp === null` IS the noData condition,
  // tested once, on the local that also narrows the type.
  const valueLabel = eff.stale || kp === null ? null : kp.toFixed(1);
  const ageLabel =
    eff.ageMs === null
      ? ''
      : eff.ageMs < 60_000
        ? 'now'
        : eff.ageMs < 3_600_000
          ? `${Math.floor(eff.ageMs / 60_000)}m`
          : `${Math.floor(eff.ageMs / 3_600_000)}h`;
  return {
    band: eff.band,
    label: eff.label,
    valueLabel,
    ageLabel,
    stale: eff.stale,
    noData: eff.noData,
    tintOpacity: kpTintOpacity(eff.band),
    tintFill: kpTintFill(eff.band),
  };
}

// ── Wave 54 (MCC audit, lead-executed): terminator + next-pass preview ──

/**
 * W54: approximate subsolar point for a wall-clock epoch. Solar declination
 * uses the standard day-of-year sinusoid (23.44° max); the subsolar
 * longitude advances ~15°/hour, anchored at noon on the prime meridian.
 * Display-grade only (the 3D scene uses the full sunGeometry path).
 */
export function subsolarLatLonDeg(epochMs: number): LatLon {
  if (!Number.isFinite(epochMs)) return SUBSOLAR_FALLBACK;
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return SUBSOLAR_FALLBACK;
  const startOfYear = Date.UTC(d.getUTCFullYear(), 0, 0);
  const dayOfYear = (d.getTime() - startOfYear) / 86_400_000;
  const declination = 23.44 * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365.25);
  const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const lon = 180 - utcHours * 15; // noon at 0° lon; east-positive convention
  return { latDeg: declination, lonDeg: normalizeLonDeg(lon) };
}

/**
 * What the wall draws when the mission clock is cold: the equinox terminator.
 *
 * A non-finite epoch used to fall straight through to `new Date(NaN)`, whose
 * NaN degrees propagated into every sampled terminator point, so the wall drew a
 * ring of NaN coordinates — invisible geometry that still cost a full sample
 * loop every frame, and that a caller could not distinguish from a real
 * terminator. Returning this explicit neutral value degrades to a correct-looking
 * equinox line instead (K3-38).
 */
const SUBSOLAR_FALLBACK: LatLon = { latDeg: 0, lonDeg: 0 };

/** Minimum terminator samples; a great circle needs three to close. */
const MIN_TERMINATOR_STEPS = 3;

/**
 * W54: terminator great circle — points exactly 90° of angular distance from
 * the subsolar point, sampled at `steps` azimuths. Pure spherical trig; the
 * caller maps them through lonLatToXY and splits at the antimeridian.
 *
 * `steps` is coerced, never trusted: the loop is bounded by the same value it
 * indexes with. The pre-fix code looped `i < steps` but then closed the ring by
 * reading `pts[0]`, so `terminatorPointsDeg(epoch, 0)` iterated zero times and
 * threw `TypeError: Cannot read properties of undefined (reading 'latDeg')` — a
 * caller that computed `steps` from a collapsed viewport crashed the whole wall
 * render (K3-25).
 */
export function terminatorPointsDeg(epochMs: number, steps = 36): LatLon[] {
  const count = Math.max(MIN_TERMINATOR_STEPS, Math.floor(Number.isFinite(steps) ? steps : MIN_TERMINATOR_STEPS));
  const sub = subsolarLatLonDeg(epochMs);
  const phi0 = sub.latDeg * DEG;
  const lambda0 = sub.lonDeg * DEG;
  const pts: LatLon[] = [];
  for (let i = 0; i < count; i++) {
    const theta = (i / count) * 2 * Math.PI;
    const phi1 = Math.asin(Math.cos(phi0) * Math.cos(theta));
    const dLon = Math.atan2(
      Math.sin(theta) * Math.cos(phi0),
      -Math.sin(phi0) * Math.sin(phi1)
    );
    pts.push({ latDeg: phi1 / DEG, lonDeg: normalizeLonDeg((lambda0 + dLon) / DEG) });
  }
  // Close the ring. `count >= MIN_TERMINATOR_STEPS` guarantees pts[0] exists.
  pts.push({ latDeg: pts[0].latDeg, lonDeg: pts[0].lonDeg });
  return pts;
}

/**
 * W54: next-pass anticipation — linearly extrapolate the last `lookback`
 * samples of a ground track by `ahead` more, using the mean lat/lon delta
 * per sample. Display-grade preview only; the caller splits antimeridian-
 * safe with splitPolylineAtAntimeridian.
 *
 * NO latitude clamp. The pre-fix code clamped the extrapolated latitude to
 * ±72° with an uncommented magic bound and did NOT apply the same clamp to the
 * input track, so for any orbit inclined above 72° the observed ground track ran
 * pole-to-pole while its own next-pass preview flattened into a horizontal
 * band at exactly ±72° — the line visibly detached from the track it was
 * predicting, for every such mission. The equirectangular projection the caller
 * applies is defined over the full [-90, 90] domain, so the clamp bought
 * nothing and only destroyed the preview (K3-19).
 */
export function extendTrackProjection(
  samples: readonly LatLon[],
  lookback = 6,
  ahead = 12
): LatLon[] {
  if (samples.length < 2) return [];
  const tail = samples.slice(-Math.max(2, lookback));
  let dLat = 0;
  let dLon = 0;
  for (let i = 1; i < tail.length; i++) {
    // Longitude delta must unwrap across the antimeridian.
    let d = tail[i].lonDeg - tail[i - 1].lonDeg;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    dLat += tail[i].latDeg - tail[i - 1].latDeg;
    dLon += d;
  }
  const n = tail.length - 1;
  dLat /= n;
  dLon /= n;
  const last = tail[tail.length - 1];
  const out: LatLon[] = [];
  for (let i = 1; i <= ahead; i++) {
    // Linear extrapolation can overshoot the pole for a steep tail; fold it back
    // into the valid [-90, 90] band rather than flattening it (see K3-19).
    out.push({
      latDeg: clampLatitude(last.latDeg + dLat * i),
      lonDeg: normalizeLonDeg(last.lonDeg + dLon * i),
    });
  }
  return out;
}

/**
 * Fold an extrapolated latitude into the valid [-90, 90] band.
 *
 * Values inside the band pass through untouched — including the ±72° region the
 * old clamp used to truncate. Beyond it the value is mirrored back in, which
 * keeps a steep extrapolation visually continuous instead of sticking it to the
 * pole.
 */
function clampLatitude(latDeg: number): number {
  if (!Number.isFinite(latDeg)) return latDeg;
  if (latDeg > 90) return 180 - latDeg;
  if (latDeg < -90) return -180 - latDeg;
  return latDeg;
}
