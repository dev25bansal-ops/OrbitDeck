import React, { useEffect, useMemo, useState } from 'react';
import { SatelliteState } from '../../types/satellite';
import { Globe2, Radio } from 'lucide-react';
// W59: the twin-epoch singleton + its setter, and the pure polyline derivation, moved to
// a sibling `.ts` module so this component module exports only components — Fast Refresh
// (`react/only-export-components`) cannot hot-reload a file that mixes the two. Neither
// symbol needs React; the code moved verbatim, so the D-42 epoch contract is unchanged.
import {
  buildGroundTrackPolylinePoints,
  setOrbitGroundTrackTwinRef,
  getOrbitGroundTrackTwinRef,
  projectLongitudeX,
  splitPolylineAtAntimeridian,
} from './groundTrackPolyline';
// W59: `twinStore` and the two orbit imports below moved with the polyline
// derivation, but the COMPONENT still needs twinStore directly — its mount
// effect subscribes to the transport snapshot stream to register the epoch.
// Restored here after the extraction dropped it.
import { twinStore } from '../../state/twinStore';

interface OrbitGroundTrackMapProps {
  state: SatelliteState;
}

/*
 * W59: the module-local `_twinRef` and both exports above (`setOrbitGroundTrackTwinRef`,
 * `buildGroundTrackPolylinePoints`) moved verbatim to ./groundTrackPolyline. The memo
 * below reads the live twin through `getOrbitGroundTrackTwinRef()` — the same object the
 * old module-local held — so registration and the Date.now() fallback behave identically.
 */

export const OrbitGroundTrackMap: React.FC<OrbitGroundTrackMapProps> = ({ state }) => {
  // W59: the marker used to open-code `((state.longitudeDeg + 180) / 360) * 100`,
  // a [-180, 180] projection fed the twin's [0, 360) longitude. For lng > 180 (the
  // western hemisphere, half of every orbit) it painted the dot past x = 100, where
  // the viewBox clips it — the satellite marker was INVISIBLE for half of every
  // orbit while the station table below still annunciated "IN PASS (AOS)". Sharing
  // `projectLongitudeX` with the polyline builder is also what makes the marker and
  // the track provably agree: they are now the same projection by construction.
  const satX = projectLongitudeX(state.longitudeDeg);
  const satY = Number.isFinite(state.latitudeDeg) ? ((90 - state.latitudeDeg) / 180) * 60 : 30;

  // HONESTY (audit): a lost position fix must paint NO marker.
  // `projectLongitudeX` substitutes x = 50 for a non-finite longitude and `satY`
  // substitutes y = 30 for a non-finite latitude, so a frame with no fix at all
  // rendered a confident dot at (50, 30) — the map asserting a position the
  // telemetry does not carry, while the coordinate badge below printed NO DATA.
  // A half-lost fix is no fix: painting the surviving half against a substituted
  // partner invents the other coordinate just the same. Require BOTH finite;
  // otherwise the track is drawn and the current-position marker is omitted.
  const hasPositionFix =
    Number.isFinite(state.latitudeDeg) && Number.isFinite(state.longitudeDeg);

  // Audit Med-5: dynamic accessible label for the live ground-track SVG.
  // The old static "2D orbital ground track and ground station pass map"
  // never reflected the live satellite position, so a screen-reader user
  // got no orientation change as the twin moved. Build the label from the
  // same telemetry the badge renders, with NO DATA fallbacks matching it.
  const fmtLatLon = (): string => {
    const lat = Number.isFinite(state.latitudeDeg) ? state.latitudeDeg : null;
    const lon = Number.isFinite(state.longitudeDeg) ? state.longitudeDeg : null;
    if (lat === null || lon === null) return 'no position data';
    const wrapped = (((lon + 180) % 360) + 360) % 360 - 180;
    const latStr = lat >= 0 ? `${lat.toFixed(2)}°N` : `${Math.abs(lat).toFixed(2)}°S`;
    const lonStr = wrapped >= 0 ? `${wrapped.toFixed(2)}°E` : `${Math.abs(wrapped).toFixed(2)}°W`;
    return `satellite at ${latStr} latitude and ${lonStr} longitude`;
  };
  const inEclipseText = state.inEclipse ? ', in eclipse' : '';
  const activeGsText = state.activeGroundStation
    ? `, in pass over ${state.activeGroundStation.name}`
    : '';
  const groundTrackAriaLabel = `2D orbital ground track and ground station pass map — ${fmtLatLon()}${activeGsText}${inEclipseText}, altitude ${Number.isFinite(state.altitudeKm) ? `${state.altitudeKm.toFixed(1)} km` : 'no data'}, velocity ${Number.isFinite(state.velocityKmS) ? `${state.velocityKmS.toFixed(2)} km/s` : 'no data'}`;

  // D-42: latest authoritative mission epoch from the twin's snapshot stream.
  // It exists to key the memo below — the memo itself reads the module `_twinRef`
  // registered by the effect — so the twin-anchored polyline replaces the
  // Date.now() fallback immediately on registration, not at the next memoKey flip.
  const [twinEpochMs, setTwinEpochMs] = useState<number | null>(null);

  // D-42: wire the singleton ref to the twin store's transport snapshot stream
  // (token-handle unsubscribe, same pattern as missionClock.subscribe). The
  // transport pushes the twin's getMissionStartMs() with every tick; unregistering
  // on unmount returns _twinRef to null — the genuinely-unregistered state the
  // Date.now() fallback covers.
  useEffect(() => {
    let epochMs: number | null = null;
    let registered = false;
    const unsubscribe = twinStore.transport.onSnapshot(({ missionStartMs }) => {
      if (!Number.isFinite(missionStartMs)) return;
      epochMs = missionStartMs;
      if (!registered) {
        registered = true;
        setOrbitGroundTrackTwinRef({ getMissionStartMs: () => epochMs ?? Date.now() });
        setTwinEpochMs(epochMs);
      } else {
        // Idempotent: only an epoch change (e.g. transport failover builds a fresh
        // twin) re-renders; unchanged values bail out.
        setTwinEpochMs((prev) => (prev === epochMs ? prev : epochMs));
      }
    });
    return () => {
      unsubscribe();
      if (registered) setOrbitGroundTrackTwinRef(null);
    };
  }, []);

  // I2/I16: Ground track via SGP4 when TLE available, with memo cache per 10s window to limit propagation cost
  // H-3 fix: deps narrowed to [memoKey, spacecraftModel.id] — previously included missionTimeSeconds/longitudeDeg/inclination
  // which change every 0.1s, defeating the 10s memo and forcing 46 SGP4 propagates ~30ms every tick (300ms/s waste).
  // Now recomputes 0.1×/s. Fallback sine uses stale longitude for ≤10s (≤0.6° error) — acceptable vs SGP4 path which is primary.
  // D-42: deps also key on twinEpochMs so the twin-registration flips the memo immediately (see effect above).
  const memoKey = Math.floor(state.missionTimeSeconds / 10);
  const groundTrackPoints = useMemo(
    // W59: `_twinRef` moved to ./groundTrackPolyline with the derivation; read it
    // through the exported accessor rather than reaching into that module's
    // internals. Same object, same epoch contract — the memo still keys on
    // twinEpochMs above so registration flips it immediately.
    () => buildGroundTrackPolylinePoints(state, getOrbitGroundTrackTwinRef()),
    // W59: `?.` — a telemetry frame that has lost its model metadata (no
    // `spacecraftModel`) must not throw out of the deps array. The builder
    // already guards the same case (groundTrackPolyline.ts:53-54), but the deps
    // array is evaluated BEFORE the callback runs, so an unguarded `.id` read
    // there threw `Cannot read properties of undefined` and blanked the whole
    // panel for the exact frame the builder was hardened to draw from.
    [memoKey, state.spacecraftModel?.id, twinEpochMs],
  );

  return (
    <div className="flex flex-col h-full bg-mcc-panel border border-mcc-line overflow-hidden font-mono text-xs shadow-lg">
      {/* Header */}
      <div className="bg-mcc-panel2 p-3 border-b border-mcc-line flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center space-x-2">
          <Globe2 className="w-3.5 h-3.5 text-mcc-info" />
          <span className="font-bold text-mcc-text uppercase tracking-wider">
            2D ORBITAL GROUND TRACK & GS PASS MATRIX
          </span>
        </div>
        <div className="flex items-center space-x-2 text-[10px]">
          <span className="text-mcc-dim">ALT: <strong className="text-mcc-info">{Number.isFinite(state.altitudeKm) ? state.altitudeKm.toFixed(1) : 'NO DATA'} km</strong></span>
          <span className="text-mcc-line">|</span>
          <span className="text-mcc-dim">VEL: <strong className="text-mcc-nominal">{Number.isFinite(state.velocityKmS) ? state.velocityKmS.toFixed(2) : 'NO DATA'} km/s</strong></span>
          <span className="text-mcc-line">|</span>
          <span className="text-mcc-dim">INC: <strong className="text-mcc-caution">{Number.isFinite(state.inclinationDeg) ? state.inclinationDeg.toFixed(1) : 'NO DATA'}°</strong></span>
        </div>
      </div>

      {/* SVG Map Canvas */}
      <div className="relative flex-1 bg-mcc-panel2 overflow-hidden flex items-center justify-center p-2.5">
        <svg
          viewBox="0 0 100 60"
          role="img"
          aria-label={groundTrackAriaLabel}
          className="w-full h-full border border-mcc-line bg-mcc-void shadow-inner"
        >
          {/* Latitude & Longitude Grid Lines */}
          {[10, 20, 30, 40, 50].map(y => (
            <line key={`lat-${y}`} x1="0" y1={y} x2="100" y2={y} stroke="#2e4568" strokeWidth="0.3" strokeDasharray="1 1" />
          ))}
          {[16.6, 33.3, 50, 66.6, 83.3].map(x => (
            <line key={`lng-${x}`} x1={x} y1="0" x2={x} y2="60" stroke="#2e4568" strokeWidth="0.3" strokeDasharray="1 1" />
          ))}

          {/* Continents Outline — W50: land fill was #0b1220, identical to the
              ocean void, so the map read as bare line-art. Panel tone + a
              brighter stroke gives real land/ocean separation. */}
          <path
            d="M 12 18 Q 18 12 25 15 Q 32 20 28 32 Q 22 42 16 30 Z"
            fill="#1c3152"
            stroke="#3d5a85"
            strokeWidth="0.4"
          />
          {/* Eurasia + Africa */}
          <path
            d="M 45 10 Q 60 8 75 14 Q 85 22 75 35 Q 65 30 55 25 Q 48 38 46 22 Z"
            fill="#1c3152"
            stroke="#3d5a85"
            strokeWidth="0.4"
          />
          {/* India Subcontinent Focus (muted so the cyan ground track dominates) */}
          <path
            d="M 68 24 Q 72 26 73 32 Q 70 38 67 33 Q 66 28 68 24 Z"
            fill="rgba(56, 189, 248, 0.08)"
            stroke="rgba(56, 189, 248, 0.45)"
            strokeWidth="0.45"
          />
          {/* Australia */}
          <path
            d="M 78 40 Q 86 42 85 49 Q 80 52 75 46 Z"
            fill="#1c3152"
            stroke="#3d5a85"
            strokeWidth="0.4"
          />

          {/* Eclipse Shadow Region */}
          {state.inEclipse && (
            <rect x="0" y="0" width="100" height="60" fill="rgba(0, 0, 0, 0.45)" />
          )}

          {/* Orbit Ground Track Polyline — W59: split into runs at the antimeridian so a
              track crossing ±180° does not draw a spurious full-width streak (SVG joins
              consecutive points, and consecutive samples jump from x≈99 to x≈2). */}
          {splitPolylineAtAntimeridian(groundTrackPoints).map((run, i) => (
            <polyline
              key={`track-${i}`}
              fill="none"
              stroke="#22d3ee"
              strokeWidth="0.7"
              strokeDasharray="1.5 0.8"
              points={run}
            />
          ))}

          {/* Ground Station Markers */}
          {(state.groundStations ?? []).map(gs => {
            const gx = projectLongitudeX(gs.longitude);
            const gy = Number.isFinite(gs.latitude) ? ((90 - gs.latitude) / 180) * 60 : 30;
            return (
              <g key={gs.id}>
                {/* Elevation Footprint Ring */}
                <circle
                  cx={gx}
                  cy={gy}
                  r="6"
                  fill={gs.isInPass ? 'rgba(34, 211, 238, 0.15)' : 'rgba(100, 116, 139, 0.15)'}
                  stroke={gs.isInPass ? '#22d3ee' : '#9fb1c8'}
                  strokeWidth="0.3"
                />
                {/* Center Pin */}
                <circle
                  cx={gx}
                  cy={gy}
                  r="1.0"
                  fill={gs.isInPass ? '#22d3ee' : '#9fb1c8'}
                />
                <text
                  x={gx + 1.6}
                  y={gy - 1.2}
                  fill="#eaf2fc"
                  fontSize="2"
                  fontWeight="bold"
                  fontFamily="monospace"
                  /* W50: labels used to collide with the footprint ring and
                     with neighbouring stations; paint-order halo keeps them
                     legible over any layer underneath. */
                  stroke="#0b1220"
                  strokeWidth="0.7"
                  paintOrder="stroke"
                  strokeLinejoin="round"
                >
                  {/* GT-06: prefer the registry shortCode; four names begin
                      "ISTRAC", so the old split produced four identical
                      labels. Split kept as the fallback for old frames. */}
                  {gs.shortCode ?? gs.name.split(' ')[0]}
                </text>
              </g>
            );
          })}

          {/* Live Sub-Satellite Point & Footprint — W59: cy is `satY` directly. The
              marker used to be computed as (lat+180-style) * 100 and then rescaled by
              60/100 at every call site, a two-step derivation of the same number.
              HONESTY: rendered only with a complete position fix — see
              `hasPositionFix`. Without one the map keeps the ground track but paints
              no current-position dot, matching the NO DATA badge below. */}
          {hasPositionFix && (
            <g data-testid="satellite-marker">
              <circle
                cx={satX}
                cy={satY}
                r="7.5"
                fill="rgba(225, 29, 72, 0.12)"
                stroke="#e11d48"
                strokeWidth="0.4"
                strokeDasharray="1 0.5"
              />
              <circle
                cx={satX}
                cy={satY}
                r="1.5"
                fill="#e11d48"
                className="animate-ping"
              />
              <circle
                cx={satX}
                cy={satY}
                r="1.1"
                fill="#be123c"
              />
            </g>
          )}
          {!hasPositionFix && (
            <text
              x="50"
              y="31"
              textAnchor="middle"
              fill="#93a5bd"
              fontSize="2.8"
              fontFamily="monospace"
            >
              NO POSITION FIX
            </text>
          )}
        </svg>

        {/* Floating Sub-Satellite Coordinates Badge */}
        <div className="absolute bottom-4 left-4 bg-mcc-panel/95 backdrop-blur-md px-3.5 py-1.5 border border-mcc-line text-[10px] space-y-0.5 shadow-md">
          <div className="text-mcc-dim">
            LAT: <span className="text-mcc-text font-bold">
              {Number.isFinite(state.latitudeDeg)
                ? (state.latitudeDeg >= 0 ? `${state.latitudeDeg.toFixed(2)}°N` : `${Math.abs(state.latitudeDeg).toFixed(2)}°S`)
                : 'NO DATA'}
            </span>
          </div>
          <div className="text-mcc-dim">
            LNG: <span className="text-mcc-text font-bold">
              {Number.isFinite(state.longitudeDeg)
                ? (() => {
                    const wrapped = (((state.longitudeDeg + 180) % 360) + 360) % 360 - 180;
                    return wrapped >= 0 ? `${wrapped.toFixed(2)}°E` : `${Math.abs(wrapped).toFixed(2)}°W`;
                  })()
                : 'NO DATA'}
            </span>
          </div>
        </div>

        {/* Active Ground Station Pass Telemetry */}
        {state.activeGroundStation && (
          <div className="absolute top-4 right-4 bg-mcc-panel/95 backdrop-blur-md px-3.5 py-2 border border-mcc-line text-[10px] shadow-md max-w-[220px]">
            <div className="flex items-center space-x-1.5 text-mcc-info font-bold mb-0.5">
              <Radio className="w-3.5 h-3.5 text-mcc-info animate-pulse" />
              <span className="truncate">{state.activeGroundStation.name}</span>
            </div>
            <div className="text-mcc-dim text-[9px] flex justify-between">
              <span>AZ: {Number.isFinite(state.activeGroundStation.azimuthDeg) ? state.activeGroundStation.azimuthDeg.toFixed(1) : 'NO DATA'}°</span>
              <span>EL: {Number.isFinite(state.activeGroundStation.elevationDeg) ? state.activeGroundStation.elevationDeg.toFixed(1) : 'NO DATA'}°</span>
              <span>RNG: {Number.isFinite(state.activeGroundStation.slantRangeKm) ? state.activeGroundStation.slantRangeKm.toFixed(0) : 'NO DATA'}km</span>
            </div>
          </div>
        )}
      </div>

      {/* Ground Station Network Table Footer */}
      {(state.groundStations ?? []).length === 0 ? (
        <div
          role="status"
          className="bg-mcc-panel2 p-3 border-t border-mcc-line text-[10px] leading-relaxed text-mcc-dim"
        >
          NO GROUND STATIONS IN THIS STATE — the map shows the ground track with no station
          markers. Pass predictions and network status are unavailable.
        </div>
      ) : (
        <div className="bg-mcc-panel2 p-2.5 border-t border-mcc-line grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2 text-[10px]">
          {(state.groundStations ?? []).map(gs => (
            <div
              key={gs.id}
              className={`p-2 border shadow-sm ${
                gs.isInPass
                  ? 'bg-mcc-info/15 border-mcc-info/50 text-cyan-300 font-bold'
                  : 'bg-mcc-panel border-mcc-line text-mcc-text'
              }`}
            >
              <div className="truncate font-bold">{gs.shortCode ?? gs.name.split(' ')[0]}</div>
              <div className="text-[9px] text-mcc-dim truncate">{gs.country} ({gs.frequencyBand})</div>
              <div className="text-[9px] mt-0.5">
                {gs.isInPass ? (
                  <span className="text-mcc-nominal font-bold animate-pulse">IN PASS (AOS)</span>
                ) : (
                  <span className="text-mcc-dim">Pass in ~{Math.floor(gs.nextPassInSeconds / 60)}m</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
