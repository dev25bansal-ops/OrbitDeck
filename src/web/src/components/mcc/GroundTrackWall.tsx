/**
 * M05b — MCC ground-track wall (dep-free SVG situation display).
 *
 * A dark equirectangular world wall for the mission-control console:
 * embedded coarse coastlines (data/mccCoastlines), faint lat/lon graticule,
 * ground-station triangle markers (lit green when inside the current
 * footprint circle), the spacecraft zero-elevation footprint polygon, the
 * ground-track polyline with honest antimeridian breaks, and a sub-satellite
 * crosshair. No map library, no network tiles, no external fonts.
 *
 * Fully presentational: it derives NOTHING on its own. Feed it pre-sampled
 * {tMs,latDeg,lonDeg} track samples (same shape passLut.computePasses eats)
 * plus the live sub-satellite point; with no track samples it renders an
 * honest "AWAITING TRACK" state over the bare map.
 *
 * compact=true drops the header/legend and shrinks labels for wall-tile use.
 */
import React, { useMemo } from 'react';
import { GROUND_STATIONS, type GroundStation } from '../../data/groundStations';
import { COASTLINE_GROUPS } from '../../data/mccCoastlines';
import type { GroundTrackSample } from '../../utils/passLut';
import {
  footprintCentralAngleDeg,
  greatCircleFootprintPoints,
  isWithinFootprint,
  lonLatToXY,
  normalizeLonDeg,
  splitPolylineAtAntimeridian,
  WALL_DEFAULT_ALTITUDE_KM,
  type LatLon,
} from './groundWallMath';

export interface GroundTrackWallProps {
  /** Pre-sampled ground track; the component never propagates or derives. */
  trackSamples?: GroundTrackSample[];
  /** Live sub-satellite latitude, degrees north (omit to hide footprint). */
  scLat?: number;
  /** Live sub-satellite longitude, degrees east. */
  scLon?: number;
  /** Circular-orbit altitude above the ellipsoid, km. Default 550. */
  altitudeKm?: number;
  /** Station set to plot. Defaults to the full M05a registry. */
  stations?: GroundStation[];
  /** Wrapper sizing/placement classes (integrator's call). */
  className?: string;
  /** Wall-tile mode: no header/legend, smaller labels. */
  compact?: boolean;
}

// Equirectangular canvas: 2°/unit wide, 1°/unit tall.
const VIEW_W = 360;
const VIEW_H = 180;

const MERIDIANS = [-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150];
const PARALLELS = [-60, -40, -20, 0, 20, 40, 60];

function projectPoints(pts: readonly LatLon[]): string {
  return pts
    .map((p) => {
      const { x, y } = lonLatToXY(p.lonDeg, p.latDeg, VIEW_W, VIEW_H);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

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

/**
 * A06 T7 fix: validate a raw track sample by normalising its longitude
 * BEFORE the bounds filter, so the 0..360 convention is accepted (previously
 * lon ∈ (180, 360) samples were silently dropped, punching holes in the
 * polyline). Returns the sanitised vertex or null for non-finite / |lat| > 90.
 */
function sanitizeSample(s: GroundTrackSample): LatLon | null {
  if (!Number.isFinite(s.latDeg) || !Number.isFinite(s.lonDeg)) return null;
  if (Math.abs(s.latDeg) > 90) return null;
  return { latDeg: s.latDeg, lonDeg: normalizeLonDeg(s.lonDeg) };
}

export const GroundTrackWall: React.FC<GroundTrackWallProps> = ({
  trackSamples,
  scLat,
  scLon,
  altitudeKm,
  stations,
  className = '',
  compact = false,
}) => {
  const altitude =
    altitudeKm !== undefined && Number.isFinite(altitudeKm) && altitudeKm > 0
      ? altitudeKm
      : WALL_DEFAULT_ALTITUDE_KM;
  const stationSet = stations ?? [...GROUND_STATIONS];

  const subSat = subSatPoint(scLat, scLon);

  const trackSegments = useMemo(() => {
    if (!trackSamples || trackSamples.length === 0) return [];
    const pts: LatLon[] = [];
    for (const s of trackSamples) {
      const p = sanitizeSample(s);
      if (p) pts.push(p);
    }
    return splitPolylineAtAntimeridian(pts);
  }, [trackSamples]);

  // A06 T6 fix: depend on the primitive props, not the per-render subSat
  // object literal, so the ring only recomputes when the point actually moves.
  const footprintSegments = useMemo(() => {
    const ss = subSatPoint(scLat, scLon);
    if (!ss) return null;
    const ring = greatCircleFootprintPoints(ss.latDeg, ss.lonDeg, altitude, compact ? 48 : 72);
    ring.push(ring[0] as LatLon);
    return splitPolylineAtAntimeridian(ring);
  }, [scLat, scLon, altitude, compact]);

  const footprintRadiusDeg = subSat ? footprintCentralAngleDeg(altitude) : 0;

  const labelSize = compact ? 3.4 : 4.6;
  const hasTrack = trackSegments.length > 0;

  return (
    <div
      data-testid="ground-track-wall"
      className={`mcc-panel flex flex-col overflow-hidden bg-mcc-void ${className}`}
    >
      {!compact && (
        <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-mcc-line">
          <span className="mcc-label text-mcc-info">Ground Track Wall</span>
          <span className="mcc-label">
            ALT {altitude.toFixed(0)} KM · FP-R {footprintRadiusDeg.toFixed(1)}°
          </span>
        </div>
      )}

      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        className="w-full flex-1"
        role="img"
        aria-label="Mission-control ground track wall"
        preserveAspectRatio="xMidYMid meet"
      >
        {/* Base ocean field */}
        <rect x="0" y="0" width={VIEW_W} height={VIEW_H} fill="var(--color-mcc-void)" />

        {/* Graticule — faint, equator + prime meridian slightly stronger */}
        {PARALLELS.map((lat) => {
          const { y } = lonLatToXY(0, lat, VIEW_W, VIEW_H);
          return (
            <line
              key={`par-${lat}`}
              x1="0"
              y1={y}
              x2={VIEW_W}
              y2={y}
              stroke="var(--color-mcc-line)"
              strokeWidth={lat === 0 ? 0.5 : 0.3}
              strokeOpacity={lat === 0 ? 0.9 : 0.45}
              strokeDasharray={lat === 0 ? undefined : '2 2'}
            />
          );
        })}
        {MERIDIANS.map((lon) => {
          const { x } = lonLatToXY(lon, 0, VIEW_W, VIEW_H);
          return (
            <line
              key={`mer-${lon}`}
              x1={x}
              y1="0"
              x2={x}
              y2={VIEW_H}
              stroke="var(--color-mcc-line)"
              strokeWidth={lon === 0 ? 0.5 : 0.3}
              strokeOpacity={lon === 0 ? 0.9 : 0.45}
              strokeDasharray={lon === 0 ? undefined : '2 2'}
            />
          );
        })}

        {/* Coastlines — coarse embedded registry, no tiles */}
        {COASTLINE_GROUPS.map((group) => {
          const pts = group.path
            .map(([lon, lat]) => {
              const { x, y } = lonLatToXY(lon, lat, VIEW_W, VIEW_H);
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(' ');
          return (
            <polygon
              key={group.name}
              points={pts}
              fill="var(--color-mcc-panel)"
              fillOpacity={0.4}
              stroke="var(--color-mcc-line)"
              strokeWidth={0.5}
              strokeLinejoin="round"
            />
          );
        })}

        {/* Spacecraft footprint circle (great-circle polygon, antimeridian-safe) */}
        {footprintSegments &&
          footprintSegments.map((seg, i) => (
            <polygon
              key={`fp-${i}`}
              points={projectPoints(seg)}
              fill="var(--color-mcc-info)"
              fillOpacity={0.1}
              stroke="var(--color-mcc-info)"
              strokeWidth={0.6}
              strokeOpacity={0.85}
            />
          ))}

        {/* Ground track polyline, split at the antimeridian */}
        {trackSegments.map((seg, i) => (
          <polyline
            key={`track-${i}`}
            points={projectPoints(seg)}
            fill="none"
            stroke="var(--color-mcc-info)"
            strokeWidth={compact ? 0.8 : 1.1}
            strokeOpacity={0.9}
            strokeLinejoin="round"
          />
        ))}

        {/* Ground-station markers: triangle + callsign, green inside footprint */}
        {stationSet.map((st) => {
          const { x, y } = lonLatToXY(st.lonDeg, st.latDeg, VIEW_W, VIEW_H);
          const lit = subSat !== null && isWithinFootprint({ latDeg: st.latDeg, lonDeg: st.lonDeg }, subSat, altitude);
          const color = lit ? 'var(--color-mcc-nominal)' : 'var(--color-mcc-dim)';
          return (
            <g key={st.id} data-testid={`station-${st.id}`} data-visible={lit ? '1' : '0'}>
              <polygon
                points={`${x.toFixed(1)},${(y - 3).toFixed(1)} ${(x - 2.6).toFixed(1)},${(y + 2).toFixed(1)} ${(x + 2.6).toFixed(1)},${(y + 2).toFixed(1)}`}
                fill={lit ? 'var(--color-mcc-nominal)' : 'none'}
                fillOpacity={0.25}
                stroke={color}
                strokeWidth={0.6}
              />
              <text
                x={x + 4}
                y={y + 1.6}
                fontSize={labelSize}
                fontFamily="ui-monospace, monospace"
                fill={color}
              >
                {st.shortCode}
              </text>
            </g>
          );
        })}

        {/* Sub-satellite crosshair marker */}
        {subSat &&
          (() => {
            const { x, y } = lonLatToXY(subSat.lonDeg, subSat.latDeg, VIEW_W, VIEW_H);
            return (
              <g data-testid="subsat-marker">
                <circle cx={x} cy={y} r={2.4} fill="none" stroke="var(--color-mcc-text)" strokeWidth={0.5} />
                <line x1={x - 4} y1={y} x2={x + 4} y2={y} stroke="var(--color-mcc-text)" strokeWidth={0.5} />
                <line x1={x} y1={y - 4} x2={x} y2={y + 4} stroke="var(--color-mcc-text)" strokeWidth={0.5} />
                <circle cx={x} cy={y} r={1} fill="var(--color-mcc-info)" />
              </g>
            );
          })()}

        {/* Honest empty state */}
        {!hasTrack && (
          <text
            x={VIEW_W / 2}
            y={VIEW_H / 2}
            textAnchor="middle"
            fontSize={compact ? 6 : 8}
            fontFamily="ui-monospace, monospace"
            letterSpacing="0.2em"
            fill="var(--color-mcc-dim)"
            data-testid="awaiting-track"
          >
            AWAITING TRACK
          </text>
        )}
      </svg>

      {!compact && (
        <div className="flex items-center gap-4 px-2.5 py-1.5 border-t border-mcc-line text-[9px] font-mono text-mcc-dim">
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 h-0.5 bg-mcc-info" /> TRACK
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-full border border-mcc-info bg-mcc-info/10" /> FOOTPRINT
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-0 h-0 border-l-[5px] border-r-[5px] border-b-[8px] border-l-transparent border-r-transparent border-b-mcc-nominal" />
            GS IN VIEW
          </span>
          <span className="ml-auto">{stationSet.length} STATIONS</span>
        </div>
      )}
    </div>
  );
};
