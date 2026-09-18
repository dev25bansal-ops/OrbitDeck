import React, { useMemo } from 'react';
import { SatelliteState } from '../../types/satellite';
import { Globe2, Radio } from 'lucide-react';
import { OrbitPropagator } from '../../sim/orbitPropagator';
import { groundTrackLatitudeDeg } from '../../utils/groundTrack';

interface OrbitGroundTrackMapProps {
  state: SatelliteState;
}

// Ground-track fix: tiny singleton holding the active twin so OrbitGroundTrackMap can
// derive a single SGP4 epoch coherent with the live marker (which uses
// missionStartMs + missionTimeSeconds*1000). Set once by useSatelliteState on mount.
let _twinRef: { getMissionStartMs(): number } | null = null;
export function setOrbitGroundTrackTwinRef(twin: { getMissionStartMs(): number } | null): void {
  _twinRef = twin;
}

export const OrbitGroundTrackMap: React.FC<OrbitGroundTrackMapProps> = ({ state }) => {
  const satX = ((state.longitudeDeg + 180) / 360) * 100;
  const satY = ((90 - state.latitudeDeg) / 180) * 100;

  // I2/I16: Ground track via SGP4 when TLE available, with memo cache per 10s window to limit propagation cost
  // H-3 fix: deps narrowed to [memoKey, spacecraftModel.id] — previously included missionTimeSeconds/longitudeDeg/inclination
  // which change every 0.1s, defeating the 10s memo and forcing 46 SGP4 propagates ~30ms every tick (300ms/s waste).
  // Now recomputes 0.1×/s. Fallback sine uses stale longitude for ≤10s (≤0.6° error) — acceptable vs SGP4 path which is primary.
  // Ground-track fix: epoch is now missionStartMs + missionTimeSeconds*1000 (same as the live marker
  // computed in physicsEngine.update). Previously the polyline used
  // Date.now() + (missionTimeSeconds*1000 - (Date.now() % 10000)), which mixed wall clock with sim
  // time and made the polyline slide at ~2x the live marker.
  const memoKey = Math.floor(state.missionTimeSeconds / 10);
  const groundTrackPoints = useMemo(() => {
    // Use SGP4 if spacecraft model carries TLE (I2 fix for Kepler drift)
    const m = state.spacecraftModel as { tleLine1?: string; tleLine2?: string };
    if (m.tleLine1 && m.tleLine2) {
      try {
        const prop = new OrbitPropagator(m.tleLine1, m.tleLine2);
        const pts: string[] = [];
        // Sample ±45 min in 2-min steps (46 points) — cached per memoKey (10s)
        // oxlint-disable-next-line react(purity) — Date.now is the fallback for the case where the
        // twin hasn't been registered yet (no TLE-driven marker, so this branch is rarely hit);
        // when the twin is registered, missionStartMs + missionTimeSeconds*1000 anchors the epoch.
        const baseTimeMs = _twinRef
          ? _twinRef.getMissionStartMs() + state.missionTimeSeconds * 1000
          : Date.now() + (state.missionTimeSeconds * 1000 - (Date.now() % 10000));
        for (let offsetMin = -45; offsetMin <= 45; offsetMin += 2) {
          const sampleDate = new Date(baseTimeMs + offsetMin * 60 * 1000);
          const pos = prop.propagate(sampleDate);
          if (!pos) continue;
          const x = ((pos.longitudeDeg + 180) / 360) * 100;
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
    const periodMin = state.orbitalPeriodMin || 95.2;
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
      const x = ((lng + 180) / 360) * 100;
      // FEAT-17: ×60 to match the 60-unit-high viewBox (grid lines/stations), not ×100.
      const y = ((90 - lat) / 180) * 60;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [memoKey, state.spacecraftModel.id]);

  return (
    <div className="flex flex-col h-full bg-mcc-panel border border-mcc-line rounded-xl overflow-hidden font-mono text-xs shadow-lg">
      {/* Header */}
      <div className="bg-mcc-panel2 p-3 border-b border-mcc-line flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <Globe2 className="w-3.5 h-3.5 text-mcc-info" />
          <span className="font-bold text-mcc-text uppercase tracking-wider">
            2D ORBITAL GROUND TRACK & GS PASS MATRIX
          </span>
        </div>
        <div className="flex items-center space-x-2 text-[10px]">
          <span className="text-mcc-dim">ALT: <strong className="text-mcc-info">{state.altitudeKm.toFixed(1)} km</strong></span>
          <span className="text-mcc-line">|</span>
          <span className="text-mcc-dim">VEL: <strong className="text-mcc-nominal">{state.velocityKmS.toFixed(2)} km/s</strong></span>
          <span className="text-mcc-line">|</span>
          <span className="text-mcc-dim">INC: <strong className="text-mcc-caution">{state.inclinationDeg.toFixed(1)}°</strong></span>
        </div>
      </div>

      {/* SVG Map Canvas */}
      <div className="relative flex-1 bg-mcc-panel2 overflow-hidden flex items-center justify-center p-2.5">
        <svg viewBox="0 0 100 60" className="w-full h-full border border-mcc-line rounded-lg bg-mcc-void shadow-inner">
          {/* Latitude & Longitude Grid Lines */}
          {[10, 20, 30, 40, 50].map(y => (
            <line key={`lat-${y}`} x1="0" y1={y} x2="100" y2={y} stroke="#1e2a3a" strokeWidth="0.3" strokeDasharray="1 1" />
          ))}
          {[16.6, 33.3, 50, 66.6, 83.3].map(x => (
            <line key={`lng-${x}`} x1={x} y1="0" x2={x} y2="60" stroke="#1e2a3a" strokeWidth="0.3" strokeDasharray="1 1" />
          ))}

          {/* Continents Outline */}
          <path
            d="M 12 18 Q 18 12 25 15 Q 32 20 28 32 Q 22 42 16 30 Z"
            fill="#0b1018"
            stroke="#1e2a3a"
            strokeWidth="0.4"
          />
          {/* Eurasia + Africa */}
          <path
            d="M 45 10 Q 60 8 75 14 Q 85 22 75 35 Q 65 30 55 25 Q 48 38 46 22 Z"
            fill="#0b1018"
            stroke="#1e2a3a"
            strokeWidth="0.4"
          />
          {/* India Subcontinent Focus */}
          <path
            d="M 68 24 Q 72 26 73 32 Q 70 38 67 33 Q 66 28 68 24 Z"
            fill="rgba(34, 211, 238, 0.12)"
            stroke="#22d3ee"
            strokeWidth="0.6"
          />
          {/* Australia */}
          <path
            d="M 78 40 Q 86 42 85 49 Q 80 52 75 46 Z"
            fill="#0b1018"
            stroke="#1e2a3a"
            strokeWidth="0.4"
          />

          {/* Eclipse Shadow Region */}
          {state.inEclipse && (
            <rect x="0" y="0" width="100" height="60" fill="rgba(0, 0, 0, 0.45)" />
          )}

          {/* Orbit Ground Track Polyline */}
          <polyline
            fill="none"
            stroke="#22d3ee"
            strokeWidth="0.7"
            strokeDasharray="1.5 0.8"
            points={groundTrackPoints}
          />

          {/* Ground Station Markers */}
          {state.groundStations.map(gs => {
            const gx = ((gs.longitude + 180) / 360) * 100;
            const gy = ((90 - gs.latitude) / 180) * 60;
            return (
              <g key={gs.id}>
                {/* Elevation Footprint Ring */}
                <circle
                  cx={gx}
                  cy={gy}
                  r="6"
                  fill={gs.isInPass ? 'rgba(34, 211, 238, 0.15)' : 'rgba(100, 116, 139, 0.15)'}
                  stroke={gs.isInPass ? '#22d3ee' : '#64748b'}
                  strokeWidth="0.3"
                />
                {/* Center Pin */}
                <circle
                  cx={gx}
                  cy={gy}
                  r="1.0"
                  fill={gs.isInPass ? '#22d3ee' : '#64748b'}
                />
                <text
                  x={gx + 1.3}
                  y={gy + 0.5}
                  fill="#cfe3f5"
                  fontSize="2"
                  fontWeight="bold"
                  fontFamily="monospace"
                >
                  {gs.name.split(' ')[0]}
                </text>
              </g>
            );
          })}

          {/* Live Sub-Satellite Point & Footprint */}
          <circle
            cx={satX}
            cy={(satY * 60) / 100}
            r="7.5"
            fill="rgba(225, 29, 72, 0.12)"
            stroke="#e11d48"
            strokeWidth="0.4"
            strokeDasharray="1 0.5"
          />
          <circle
            cx={satX}
            cy={(satY * 60) / 100}
            r="1.5"
            fill="#e11d48"
            className="animate-ping"
          />
          <circle
            cx={satX}
            cy={(satY * 60) / 100}
            r="1.1"
            fill="#be123c"
          />
        </svg>

        {/* Floating Sub-Satellite Coordinates Badge */}
        <div className="absolute bottom-4 left-4 bg-mcc-panel/95 backdrop-blur-md px-3 py-1.5 rounded-lg border border-mcc-line text-[10px] space-y-0.5 shadow-md">
          <div className="text-mcc-dim">
            LAT: <span className="text-mcc-text font-bold">{state.latitudeDeg >= 0 ? `${state.latitudeDeg.toFixed(2)}°N` : `${Math.abs(state.latitudeDeg).toFixed(2)}°S`}</span>
          </div>
          <div className="text-mcc-dim">
            LNG: <span className="text-mcc-text font-bold">{state.longitudeDeg >= 0 ? `${state.longitudeDeg.toFixed(2)}°E` : `${Math.abs(state.longitudeDeg).toFixed(2)}°W`}</span>
          </div>
        </div>

        {/* Active Ground Station Pass Telemetry */}
        <div className="absolute top-4 right-4 bg-mcc-panel/95 backdrop-blur-md px-3.5 py-2 rounded-lg border border-mcc-line text-[10px] shadow-md max-w-[220px]">
          <div className="flex items-center space-x-1.5 text-mcc-info font-bold mb-0.5">
            <Radio className="w-3.5 h-3.5 text-mcc-info animate-pulse" />
            <span className="truncate">{state.activeGroundStation.name}</span>
          </div>
          <div className="text-mcc-dim text-[9px] flex justify-between">
            <span>AZ: {state.activeGroundStation.azimuthDeg.toFixed(1)}°</span>
            <span>EL: {state.activeGroundStation.elevationDeg.toFixed(1)}°</span>
            <span>RNG: {state.activeGroundStation.slantRangeKm.toFixed(0)}km</span>
          </div>
        </div>
      </div>

      {/* Ground Station Network Table Footer */}
      <div className="bg-mcc-panel2 p-2.5 border-t border-mcc-line grid grid-cols-5 gap-2 text-[10px]">
        {state.groundStations.map(gs => (
          <div
            key={gs.id}
            className={`p-2 rounded-lg border shadow-sm ${
              gs.isInPass
                ? 'bg-mcc-info/15 border-mcc-info/50 text-cyan-300 font-bold'
                : 'bg-mcc-panel border-mcc-line text-mcc-text'
            }`}
          >
            <div className="truncate font-bold">{gs.name.split(' ')[0]}</div>
            <div className="text-[9px] text-mcc-dim truncate">{gs.country} ({gs.frequencyBand})</div>
            <div className="text-[9px] mt-0.5">
              {gs.isInPass ? (
                <span className="text-mcc-nominal font-bold animate-pulse">IN PASS (AOS)</span>
              ) : (
                <span className="text-mcc-dim">Pass in -{Math.floor(gs.nextPassInSeconds / 60)}m</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
