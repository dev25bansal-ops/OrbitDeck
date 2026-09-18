/**
 * M10 (2026-09-18): mccTrack — shared live ground-track derivation for the
 * MCC map tiles (ConsoleLayout 'map' kind + VideoWall ground-track slot).
 *
 * Same circular-orbit model the legacy 2D map falls back to (±span @ step
 * minutes, correct latitude via groundTrackLatitudeDeg, longitude drift from
 * the Earth-rotation difference), emitted in the GroundTrackSample shape the
 * M05a pass-LUT and M05b wall consume. Honest model track — NOT SGP4; the
 * TLE-driven polyline stays in OrbitGroundTrackMap where the propagator is
 * already memoized per 10 s window.
 */
import type { SatelliteState } from '../types/satellite';
import type { GroundTrackSample } from './passLut';
import { groundTrackLatitudeDeg } from './groundTrack';

/** Sample the circular-orbit ground track around "now". */
export function deriveTrackSamples(
  state: SatelliteState,
  spanMin = 45,
  stepMin = 2,
): GroundTrackSample[] {
  const out: GroundTrackSample[] = [];
  const periodMin = state.orbitalPeriodMin || 95.2;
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
  return out;
}

export default deriveTrackSamples;
