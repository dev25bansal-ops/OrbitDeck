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
 *
 * C09 — Kp storm-watch overlay: a corner badge (band + Kp value + data age)
 * plus a subtle full-wall tint whose opacity scales with the NOAA storm band.
 * Staleness honesty: data older than 30 min (or missing timestamps) renders as
 * UNKNOWN with "Kp · OFFLINE" / "Kp · NO DATA" — never a stale value shown
 * as if live. The tint sits just above the ocean/coastline layers and below
 * every interactive layer (footprint/track/stations/subsat), so it can never
 * obscure them.
 */
import React, { useMemo } from 'react';
import { GROUND_STATIONS, type GroundStation } from '../../data/groundStations';
import { COASTLINE_GROUPS } from '../../data/mccCoastlines';
import type { GroundTrackSample } from '../../utils/passLut';
import {
  extendTrackProjection,
  footprintCentralAngleDeg,
  greatCircleFootprintPoints,
  isWithinFootprint,
  kpOverlayInfo,
  lonLatToXY,
  normalizeLonDeg,
  splitPolylineAtAntimeridian,
  terminatorPointsDeg,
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
  /**
   * C09 Kp storm-watch input — the telemetryStore Kp slice (selectKp()) plus
   * the snapshot fetch time, expressed as a raw reading. Omit to hide the
   * overlay entirely (walls that have no telemetry feed).
   */
  kpReading?: {
    kp: number | null;
    timestampMs: number | null;
    fetchedAtMs: number | null;
  };
  /** "Now" for Kp staleness/age computation. Default Date.now(). */
  nowMs?: number;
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

/** Terminator geometry is re-derived on this many milliseconds, not every frame. */
const TERMINATOR_BUCKET_MS = 10_000;

function projectPoints(pts: readonly LatLon[]): string {
  return pts
    .map((p) => {
      const { x, y } = lonLatToXY(p.lonDeg, p.latDeg, VIEW_W, VIEW_H);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

/** Stable content key for an antimeridian-split segment (MCC audit): the
 *  segment's first vertex + length + a cheap content hash. Index keys (`fp-i`)
 *  re-key every segment when a split adds/removes one (e.g. the footprint ring
 *  crossing ±180°), churning DOM nodes mid-flight. The hash is the projected
 *  points string — identical content always yields the same key. */
function segmentKey(prefix: string, seg: readonly LatLon[]): string {
  const points = projectPoints(seg);
  let h = 0;
  for (let i = 0; i < points.length; i += 1) {
    h = ((h << 5) - h + points.charCodeAt(i)) | 0;
  }
  return `${prefix}-${seg[0]?.latDeg.toFixed(2) ?? 'x'}-${seg[0]?.lonDeg.toFixed(2) ?? 'x'}-${(h >>> 0).toString(36)}`;
}

/**
 * W59: `subSatPoint` moved to the sibling `subSatPoint.ts` — a pure
 * longitude/latitude normaliser has no business forcing a Fast Refresh reload
 * of this component chunk. Re-exported so `GroundTrackWall.test.tsx`, which
 * imports it only to pin the A06 MAJOR-1 wrap fix, keeps its import path.
 */
import { subSatPoint } from './subSatPoint';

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
  kpReading,
  nowMs,
  className = '',
  compact = false,
}) => {
  const hasAltitude = altitudeKm !== undefined && Number.isFinite(altitudeKm) && altitudeKm > 0;
  const altitude = hasAltitude ? altitudeKm : WALL_DEFAULT_ALTITUDE_KM;
  // K3R-33: `[...GROUND_STATIONS]` allocated a brand-new array on every
  // render, which gave any memo keyed on the station set a new key every
  // pass (and so could never hold). GROUND_STATIONS is a module-level
  // `readonly` registry that nothing mutates — reference it, and memoise so
  // a caller-supplied prop keeps a stable key too.
  const stationSet = useMemo(() => stations ?? GROUND_STATIONS, [stations]);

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
    // K3R-34: `ring[0] as LatLon` ASSERTED a non-empty ring instead of checking
    // it. On a degenerate ring the push appended `undefined`, projectPoints then
    // read `undefined.lonDeg`, and the entire wall render threw — the same
    // crash class K3-25 fixed on the terminator side. A closed polygon needs
    // three vertices, so anything shorter is not drawable: draw nothing.
    if (ring.length < 3) return null;
    ring.push(ring[0]);
    return splitPolylineAtAntimeridian(ring);
  }, [scLat, scLon, altitude, compact]);

  // W54: next-pass projection — extrapolated from the sanitized track.
  const projectionSegments = useMemo(() => {
    const pts: LatLon[] = [];
    for (const s of trackSamples ?? []) {
      const p = sanitizeSample(s);
      if (p) pts.push(p);
    }
    if (pts.length < 2) return [];
    return splitPolylineAtAntimeridian(extendTrackProjection(pts));
  }, [trackSamples]);

  // W54: day/night terminator, re-derived on 10-second windows so a 10 Hz
  // nowMs prop does not rebuild the great-circle every tick.
  // K3R-32: the bucket was computed INSIDE the dependency array, so the same
  // expression ran twice per render — and when `nowMs` was omitted it called
  // Date.now() during render, a value that differs on every tick, re-arming
  // the memo each pass. That defeated the 10-second window this comment
  // promises and made the dependency list impure. Hoist the bucket to a
  // value computed once per render: the dependency is now pure, and still
  // only moves on the 10 s boundary.
  const terminatorBucketMs =
    Math.floor((nowMs ?? Date.now()) / TERMINATOR_BUCKET_MS) * TERMINATOR_BUCKET_MS;
  const terminatorSegments = useMemo(
    () => splitPolylineAtAntimeridian(terminatorPointsDeg(terminatorBucketMs)),
    [terminatorBucketMs],
  );

  const footprintRadiusDeg = subSat ? footprintCentralAngleDeg(altitude) : 0;

  const labelSize = compact ? 3.4 : 4.6;
  const hasTrack = trackSegments.length > 0;

  // K3R-33: station lighting is one haversine + one projection per station,
  // and it ran inline inside the JSX map — i.e. for the whole registry on
  // EVERY render, including renders that changed nothing but the Kp badge.
  // Memoised on the primitives it actually reads. `subSat` is a fresh object
  // literal per render, so the memo calls subSatPoint itself rather than
  // taking that object as a dependency.
  const stationMarkers = useMemo(() => {
    const ss = subSatPoint(scLat, scLon);
    return stationSet.map((st) => {
      const { x, y } = lonLatToXY(st.lonDeg, st.latDeg, VIEW_W, VIEW_H);
      const lit = ss !== null && isWithinFootprint({ latDeg: st.latDeg, lonDeg: st.lonDeg }, ss, altitude);
      return {
        id: st.id,
        shortCode: st.shortCode,
        x,
        y,
        lit,
        color: lit ? 'var(--color-mcc-nominal)' : 'var(--color-mcc-dim)',
      };
    });
    // `labelSize` is deliberately NOT a dep: the memo body never reads it —
    // the label font size is applied in the JSX map below (fontSize={labelSize})
    // from the render-scope value, so a compact flip updates the labels on the
    // same render that flips them, memo or no memo.
  }, [stationSet, scLat, scLon, altitude]);

  // C09 — Kp storm-watch overlay state (pure math, memoised on the reading).
  const kpInfo = useMemo(
    () => (kpReading !== undefined ? kpOverlayInfo(kpReading, nowMs) : null),
    [kpReading, nowMs],
  );
  // Badge status line: honest about missing vs stale vs live data. W50: a
  // bare "Kp data stale · 11h" read as a broken app on a demo screen — the
  // wording now leads with a deliberate state word (LIVE / OFFLINE / NO DATA).
  const kpStatus = useMemo(() => {
    if (!kpInfo) return null;
    if (kpInfo.noData) return 'Kp · NO DATA';
    if (kpInfo.stale) {
      return kpInfo.ageLabel ? `Kp · OFFLINE — last fix ${kpInfo.ageLabel} ago` : 'Kp · OFFLINE';
    }
    const val = kpInfo.valueLabel ?? '—';
    return kpInfo.ageLabel ? `Kp ${val} · ${kpInfo.ageLabel}` : `Kp ${val}`;
  }, [kpInfo]);

  return (
    <div
      data-testid="ground-track-wall"
      className={`mcc-panel flex min-h-0 min-w-0 flex-col overflow-hidden bg-mcc-void ${className}`}
    >
      {!compact && (
        <header className="mcc-tile-head flex shrink-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
          <h2 className="text-base font-semibold text-mcc-text">Ground track</h2>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-mcc-dim">
            <span>{hasAltitude ? 'Altitude ' : 'Reference altitude '}<span className="mcc-readout">{altitude.toFixed(0)} km</span></span>
            <span>Footprint radius <span className="mcc-readout">{footprintRadiusDeg.toFixed(1)}°</span></span>
          </div>
        </header>
      )}

      {/* role="group", NOT role="img": an image role collapses the whole
          situation wall to one label and drops every station marker, the
          track, the footprint and the terminator from the a11y tree. */}
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        className="min-h-0 w-full flex-1"
        role="group"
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

        {/* C09 — Kp storm tint: above ocean/coastlines, below all interactive
            layers. Opacity 0..0.18 from the pure band mapping; zero for QUIET. */}
        {kpInfo && kpInfo.tintOpacity > 0 && (
          <rect
            x="0"
            y="0"
            width={VIEW_W}
            height={VIEW_H}
            fill={kpInfo.tintFill}
            fillOpacity={kpInfo.tintOpacity}
            data-testid="kp-storm-tint"
          />
        )}

        {/* Spacecraft footprint circle (great-circle polygon, antimeridian-safe) */}
        {footprintSegments &&
          footprintSegments.map((seg) => (
            <polygon
              key={segmentKey('fp', seg)}
              points={projectPoints(seg)}
              fill="var(--color-mcc-info)"
              fillOpacity={0.1}
              stroke="var(--color-mcc-info)"
              strokeWidth={0.6}
              strokeOpacity={0.85}
            />
          ))}

        {/* Ground track polyline, split at the antimeridian */}
        {trackSegments.map((seg) => (
          <polyline
            key={segmentKey('track', seg)}
            points={projectPoints(seg)}
            fill="none"
            stroke="var(--color-mcc-info)"
            strokeWidth={compact ? 0.8 : 1.1}
            strokeOpacity={0.9}
            strokeLinejoin="round"
          />
        ))}

        {/* W54: next-pass projection — dashed linear extrapolation of the
            current track, antimeridian-split. Display-grade anticipation. */}
        {projectionSegments.map((seg) => (
          <polyline
            key={segmentKey('projection', seg)}
            points={projectPoints(seg)}
            fill="none"
            stroke="var(--color-mcc-info)"
            strokeWidth={compact ? 0.5 : 0.7}
            strokeOpacity={0.45}
            strokeDasharray="1.5 1.5"
            strokeLinejoin="round"
            data-testid="next-pass-projection"
          />
        ))}

        {/* W54: day/night terminator — the same sun geometry truth the 3D
            scene shows, as a soft band over ocean/coastlines and under the
            interactive layers. */}
        {terminatorSegments.map((seg) => (
          <polyline
            key={segmentKey('terminator', seg)}
            points={projectPoints(seg)}
            fill="none"
            stroke="var(--color-mcc-caution)"
            strokeWidth={compact ? 0.6 : 0.9}
            strokeOpacity={0.5}
            strokeDasharray="0.8 1.6"
            strokeLinejoin="round"
            data-testid="day-night-terminator"
          />
        ))}

        {/* Ground-station markers: triangle + callsign, green inside footprint.
            A11y: in-view is a colour-only cue, so every marker is named with a
            role="img" + label that says IN VIEW / OUT OF VIEW in words. */}
        {stationMarkers.map((st) => (
          <g
            key={st.id}
            data-testid={`station-${st.id}`}
            data-visible={st.lit ? '1' : '0'}
            role="img"
            aria-label={`${st.shortCode} station ${st.lit ? 'in view' : 'out of view'}`}
          >
            <polygon
              points={`${st.x.toFixed(1)},${(st.y - 3).toFixed(1)} ${(st.x - 2.6).toFixed(1)},${(st.y + 2).toFixed(1)} ${(st.x + 2.6).toFixed(1)},${(st.y + 2).toFixed(1)}`}
              fill={st.lit ? 'var(--color-mcc-nominal)' : 'none'}
              fillOpacity={0.25}
              stroke={st.color}
              strokeWidth={0.6}
            />
            <text
              x={st.x + 4}
              y={st.y + 1.6}
              fontSize={labelSize}
              fontFamily="ui-monospace, monospace"
              fill={st.color}
            >
              {st.shortCode}
            </text>
          </g>
        ))}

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

      {/* Keep storm-watch metadata off the plotting surface. */}
      {kpInfo && (
        <div
          data-testid="kp-storm-badge"
          className={`flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t px-4 py-2 text-[12px] leading-snug ${
            kpInfo.stale || kpInfo.noData
              ? 'border-mcc-line bg-mcc-panel text-mcc-dim'
              : kpInfo.band === 'SEVERE' || kpInfo.band === 'STORM'
                // C09 fix: mcc-crit / mcc-warn were never declared in the @theme
                // token layer, so Tailwind emitted no class and the badge lost
                // ALL colour in exactly the storm bands it exists to signal.
                ? 'border-mcc-critical/60 bg-mcc-panel text-mcc-critical'
                : kpInfo.band === 'UNSETTLED'
                  ? 'border-mcc-caution/60 bg-mcc-panel text-mcc-caution'
                  : 'border-mcc-line bg-mcc-panel text-mcc-nominal'
          }`}
        >
          <span data-testid="kp-band-label" className="flex items-center gap-1">
            {/* W50: availability dot — amber for stale/offline, red for no
                data, green for a live reading. Colour alone never carries the
                state (the status line says it in words too). */}
            <span
              aria-hidden
              className={`inline-block w-1.5 h-1.5 rounded-full ${
                kpInfo.stale || kpInfo.noData
                  ? kpInfo.noData ? 'bg-mcc-critical' : 'bg-mcc-caution'
                  : 'bg-mcc-nominal'
              }`}
            />
            {kpInfo.label}
          </span>
          {kpStatus && <span data-testid="kp-status-line" className="mcc-readout text-mcc-dim">{kpStatus}</span>}
        </div>
      )}

      {!compact && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-mcc-line px-4 py-3 text-[12px] text-mcc-dim">
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 h-0.5 bg-mcc-info" /> Track
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-full border border-mcc-info bg-mcc-info/10" /> Footprint
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-0 h-0 border-l-[5px] border-r-[5px] border-b-[8px] border-l-transparent border-r-transparent border-b-mcc-nominal" />
            Station in view
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 border-t-2 border-dotted border-mcc-info opacity-45" /> Next pass projection
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 border-t-2 border-dotted border-mcc-caution opacity-50" /> Day/night terminator
          </span>
          <span className="sm:ml-auto">{stationSet.length} stations</span>
        </div>
      )}
    </div>
  );
};
