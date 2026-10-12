/**
 * W59 — the sub-satellite point derivation extracted out of GroundTrackWall.tsx.
 *
 * WHY THIS FILE EXISTS: `subSatPoint` is a PURE normaliser over two numbers
 * (undefined / non-finite in, `LatLon | null` out). It has no React and no JSX,
 * so exporting it from the wall's `.tsx` was pure cost: `react/only-export-components`
 * reports it, and the practical consequence is that Fast Refresh stops
 * hot-patching — every tweak to the coastline/terminator markup reloads the whole
 * wall chunk instead.
 *
 * It is re-exported from GroundTrackWall.tsx so `GroundTrackWall.test.tsx`, which
 * imports it purely to pin the A06 MAJOR-1 longitude-wrapping fix, keeps its
 * existing path.
 *
 * The body is the original implementation verbatim. Note it depends on
 * `normalizeLonDeg` from `groundWallMath` — a sibling `.ts` leaf — so this
 * module pulls in no component, no JSX and no cycle.
 */
import { normalizeLonDeg, type LatLon } from './groundWallMath';

/**
 * A06 MAJOR-1 fix: the live sub-satellite point, normalised once.
 * Longitudes arrive in either convention — ±180 (model path) or 0..360
 * (OrbitPropagator/SGP4 path, e.g. 200°E). lonLatToXY does NOT clamp, so an
 * un-normalised 200°E projected off-canvas (x > width). Wrapping through
 * normalizeLonDeg here keeps the crosshair, footprint ring and station
 * lighting all on-canvas and consistent. Exported pure for unit testing.
 */
export function subSatPoint(
  scLat: number | undefined,
  scLon: number | undefined,
): LatLon | null {
  return scLat !== undefined && scLon !== undefined && Number.isFinite(scLat) && Number.isFinite(scLon)
    ? { latDeg: scLat, lonDeg: normalizeLonDeg(scLon) }
    : null;
}