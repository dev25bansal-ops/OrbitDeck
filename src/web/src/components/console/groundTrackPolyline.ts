/**
 * W59 — the ground-track polyline DERIVATION, extracted from
 * OrbitGroundTrackMap.tsx.
 *
 * WHY this split exists: `OrbitGroundTrackMap.tsx` is a React component module and
 * exported two things that are not components: the tiny twin-epoch singleton setter and
 * the pure polyline builder. oxlint's `react(only-export-components)` rule (Vite Fast
 * Refresh) reported both and prevented clean hot-reload of the panel.
 *
 * Neither symbol needs React: the builder is a pure function over `SatelliteState` and
 * the setter only assigns a module-local ref. They now live in this `.ts` sibling, moved
 * VERBATIM (the D-42 comments explaining the epoch-anchoring contract travelled with
 * them). The component module imports `_twinRef` for its own memo and re-exports both
 * public symbols, so `OrbitGroundTrackMap.test.ts` keeps importing from the old path.
 */
import { SatelliteState } from '../../types/satellite';
import { OrbitPropagator } from '../../sim/orbitPropagator';
import { groundTrackLatitudeDeg } from '../../utils/groundTrack';

// Ground-track fix: tiny singleton holding the active twin so OrbitGroundTrackMap can
// derive a single SGP4 epoch coherent with the live marker (which uses
// missionStartMs + missionTimeSeconds*1000).
// D-42 (defect register): this setter historically had NO call site, so _twinRef stayed
// null forever and the Date.now() fallback below was the ONLY epoch path — reproducing
// the ~2x polyline slide this header claims was fixed. The component's mount effect now
// registers it from the twin store's transport snapshot stream (token-handle
// subscription, same pattern as missionClock.subscribe): every tick carries the twin's
// authoritative getMissionStartMs(). _twinRef stays null only while genuinely
// unregistered (before mount / before the first snapshot / without a twin).
let _twinRef: { getMissionStartMs(): number } | null = null;
export function setOrbitGroundTrackTwinRef(twin: { getMissionStartMs(): number } | null): void {
  _twinRef = twin;
}

/**
 * D-42: pure polyline derivation (extracted from the component memo so the
 * epoch-anchoring contract is unit-testable). `twin` null → the legacy
 * Date.now() fallback, reserved for the genuinely-unregistered state. The
 * no-TLE model path is epoch-free and identical either way.
 */
export function buildGroundTrackPolylinePoints(
  state: SatelliteState,
  twin: { getMissionStartMs(): number } | null,
): string {
  // Use SGP4 if spacecraft model carries TLE (I2 fix for Kepler drift)
  // W59: the whole TLE branch is guarded, not just the propagate call. The
  // `m.tleLine1` READ sat OUTSIDE the try below, so a state frame with no
  // `spacecraftModel` (a telemetry frame that has lost its model metadata — the
  // same class of "legitimate state, not an exception" the TelemetryDashboard
  // `readTelemetry` guard exists for) threw `Cannot read properties of undefined`
  // straight out of a render-phase `useMemo`, blanking the whole ground-track panel
  // instead of falling back to the sine model this function already has.
  const m = state.spacecraftModel as { tleLine1?: string; tleLine2?: string } | undefined;
  if (m?.tleLine1 && m?.tleLine2) {
    try {
      const prop = new OrbitPropagator(m.tleLine1, m.tleLine2);
      const pts: string[] = [];
      // Sample ±45 min in 2-min steps (46 points)
      // Date.now is the fallback for the case where the twin hasn't been registered yet
      // (no snapshot has delivered the authoritative missionStartMs); when the twin is
      // registered, missionStartMs + missionTimeSeconds*1000 anchors the epoch — the same
      // derivation as the live marker in physicsEngine.update.
      //
      // Capture nowMs ONCE: both uses in the fallback are the same logical instant —
      // the wall-clock anchor and the 10s-bucket remainder that zeroes the sub-bucket
      // part. Reading the clock twice lets a bucket boundary fall between the reads,
      // so the remainder is computed from the new bucket while the anchor still belongs
      // to the old one, shifting baseTimeMs by up to 10 s (epoch mixing).
      // oxlint-disable-next-line react(purity)
      const nowMs = Date.now();
      const baseTimeMs = twin
        ? twin.getMissionStartMs() + state.missionTimeSeconds * 1000
        : nowMs + (state.missionTimeSeconds * 1000 - (nowMs % 10000));
      for (let offsetMin = -45; offsetMin <= 45; offsetMin += 2) {
        const sampleDate = new Date(baseTimeMs + offsetMin * 60 * 1000);
        const pos = prop.propagate(sampleDate);
        if (!pos) continue;
        const x = projectLongitudeX(pos.longitudeDeg);
        // FEAT-17: map latitude onto the 60-unit-high viewBox (matches grid/stations);
        // the prior ×100 clipped the track below −18° latitude and stretched it ~1.67×.
        const y = ((90 - pos.latitudeDeg) / 180) * 60;
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      if (pts.length > 2) return pts.join(' ');
    } catch { /* fallback */ }
  }
  // Fallback sine model (was legacy drift ~4.2°/48h, kept for buses without TLE)
  const pts: string[] = [];
  // PERIOD-ZERO (audit): was `state.orbitalPeriodMin || 95.2`. The `||` is invisible to a
  // "no NaN" assertion because it substitutes BEFORE the divide — a zero or NaN period
  // produced a clean, finite, plausible 95.2-minute ground track, byte-identical to the
  // nominal one. That is an invented measurement: a track drawn from an orbit period no
  // telemetry ever produced, indistinguishable on screen from a real 95.2-min orbit.
  // The same falsy-vs-absent class as `windowS || 60` and `altitudeKm || 550`.
  //
  // Only a period that can never describe an orbit is replaced. A real period is used
  // verbatim, however small. With no usable period there IS no ground track to draw:
  // the correct answer is an empty polyline, which the component already renders as
  // "no track", rather than a fabricated one. The finiteness guard below is belt-and-
  // braces for the latitude divide, which would otherwise feed NaN into `y.toFixed`.
  const periodMin = state.orbitalPeriodMin;
  const usablePeriod = typeof periodMin === 'number' && Number.isFinite(periodMin) && periodMin > 0;
  if (!usablePeriod) return '';
  // GT-02: a lost longitude fix is the same invented-measurement class as a
  // degenerate period. `projectLongitudeX` substitutes x = 50 (the prime
  // meridian) for a non-finite longitude — correct for keeping NaN out of an
  // SVG attribute, but fatal HERE: with a finite period and inclination the
  // model painted a full 46-point VERTICAL track at 0° longitude while the
  // coordinate badge said "LNG: NO DATA". A state with no longitude has no
  // ground track; return the same empty polyline the period guard above does.
  if (!Number.isFinite(state.longitudeDeg)) return '';
  for (let offsetMin = -45; offsetMin <= 45; offsetMin += 2) {
    const timeSec = state.missionTimeSeconds + offsetMin * 60;
    const earthRotDegPerSec = 360 / 86400;
    const satOrbitalSpeedDegPerSec = 360 / (periodMin * 60);
    const lng = ((state.longitudeDeg + (satOrbitalSpeedDegPerSec - earthRotDegPerSec) * (offsetMin * 60)) % 360 + 360) % 360;
    // FEAT-18: physically correct circular-orbit ground-track latitude — bounded
    // within ±90° (±min(i, 180°−i)) and phased by the actual orbitalPeriodMin (the
    // prior sin(timeSec * 0.0011) * inclinationDeg model exceeded ±90° for
    // inclinations above 90° and implied a fixed ~95-minute period).
    const lat = groundTrackLatitudeDeg(timeSec, state.inclinationDeg, periodMin);
    const x = projectLongitudeX(lng);
    // FEAT-17: ×60 to match the 60-unit-high viewBox (grid lines/stations), not ×100.
    const y = ((90 - lat) / 180) * 60;
    // A non-finite longitude/latitude would serialise as "NaN" into an SVG polyline
    // `points` attribute, which silently blanks the whole track.
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

/**
 * W59: the live twin ref itself. The component's memo reads it on every recompute, so
 * it is exported from here (rather than duplicated) instead of staying a private
 * module-local in the component file.
 */
export function getOrbitGroundTrackTwinRef(): { getMissionStartMs(): number } | null {
  return _twinRef;
}

/**
 * W59: the ONE longitude→x projection for this map, shared by the sub-satellite
 * marker and both polyline paths (they were each open-coding it and disagreed).
 *
 * WHY A WRAPPER IS NEEDED. The map frame is [-180, 180]: the grid lines sit at
 * x = 16.6/33.3/50/66.6/83.3, and the station markers use
 * `((gs.longitude + 180) / 360) * 100` against registry `lonDeg` values that are
 * degrees east in [-180, 180] (Santiago is -70.6693). The SATELLITE side of the map
 * is fed a different convention: the twin normalises longitude to [0, 360)
 * (physicsEngine.ts:212/754/761, OrbitPropagator.propagate:38 `lng = (lng + 360) % 360`).
 *
 * Projecting a [0, 360) angle with a [-180, 180] formula is correct only while
 * lng < 180. For lng in (180, 360) — the western hemisphere, half of every orbit —
 * it silently adds a phantom 180°, painting the point 180° east of where it
 * belongs. Because x > 100 falls outside `viewBox="0 0 100 60"` and SVG clips to
 * the viewport, the sub-satellite dot and the whole ground track were NOT DRAWN at
 * all for roughly half of every orbit — while the station table underneath still
 * annunciated "IN PASS (AOS)" for a station the marker was nowhere near.
 *
 * Wrapping to [-180, 180] first makes the projection convention-agnostic: the same
 * meridian lands in the same place whether it arrives as -70.6693 or 289.3307.
 */
export function projectLongitudeX(longitudeDeg: number): number {
  // Non-finite input (a telemetry frame that has lost its position fix) must not
  // become NaN geometry: treat it as the prime meridian rather than propagating
  // NaN into an SVG attribute, where it would blank the whole track.
  if (!Number.isFinite(longitudeDeg)) return 50;
  // Two `+ 360` / `% 360` rounds so NEGATIVE input wraps too (JS `%` keeps the
  // dividend's sign), yielding [-180, 180).
  const wrapped = (((longitudeDeg + 180) % 360) + 360) % 360 - 180;
  return ((wrapped + 180) / 360) * 100;
}

/**
 * W59: split a polyline `points` string into renderable runs at the antimeridian.
 *
 * WHY. A wrap-correct polyline still draws a spurious horizontal streak when the
 * track crosses ±180°: consecutive samples jump from x ≈ 99 to x ≈ 2, and SVG joins
 * consecutive points with a straight segment — so the map shows the satellite
 * streaking the full width of the planet in 2 minutes. Returning one string per
 * contiguous run lets the component emit a separate <polyline> per run and leaves
 * the gap genuinely empty.
 *
 * The threshold is 50 units (half the 100-unit map) rather than an exact
 * discontinuity test: consecutive samples are ~9° of longitude apart (~2.5 units),
 * so any jump wider than half the map is unambiguously a wrap, never real motion.
 */
export function splitPolylineAtAntimeridian(points: string): string[] {
  const tokens = points.split(' ').filter(Boolean);
  if (tokens.length === 0) return [];
  const runs: string[] = [];
  let current: string[] = [];
  let previousX: number | null = null;
  for (const token of tokens) {
    const x = Number(token.split(',')[0]);
    const wrapped = previousX !== null && Number.isFinite(x) && Math.abs(x - previousX) > 50;
    if (wrapped) {
      runs.push(current.join(' '));
      current = [];
    }
    current.push(token);
    if (Number.isFinite(x)) previousX = x;
  }
  runs.push(current.join(' '));
  // A run of one point renders nothing for a dashed stroke, and an empty string
  // would be a malformed `points` attribute — drop both.
  return runs.filter((run) => run.split(' ').length >= 2);
}