import React from 'react';
import { SatelliteState } from '../../types/satellite';
import { useTelemetryStore, selectF107 } from '../../state/telemetryStore';
import {
  SunMedium, ShieldAlert, X
} from 'lucide-react';

// FEAT-12: the X-ray status line was hardcoded to "Quiet / Background" while
// the flux class next to it went live. Derive the status from the live
// A/B/C/M/X class, mirroring the server-side classifier in
// src/server/src/streams/spaceWeatherParser.ts (classifyXray bands).
function xrayStatusText(fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'): string {
  switch (fluxClass) {
    case 'A':
    case 'B':
      return 'Status: Quiet / Background';
    case 'C':
      return 'Status: C-Class Flare Active';
    case 'M':
      return 'Status: M-Class Flare — Moderate';
    case 'X':
      return 'Status: X-Class Flare — Major';
  }
}

// FEAT-12: the Kp storm line was hardcoded to "G0 (No Storm Activity)". Use
// the standard NOAA G-scale bands (Kp 5/6/7/8/9 => G1..G5) against the live
// sw.kpIndex. No G-scale helper exists client-side (the server only parses,
// not classifies, Kp — see spaceWeatherParser.ts), so the bands live here.
function kpStormText(kp: number): string {
  if (kp >= 9) return 'G5 (Extreme Storm)';
  if (kp >= 8) return 'G4 (Severe Storm)';
  if (kp >= 7) return 'G3 (Strong Storm)';
  if (kp >= 6) return 'G2 (Moderate Storm)';
  if (kp >= 5) return 'G1 (Minor Storm)';
  return 'G0 (No Storm Activity)';
}

interface SpaceWeatherHUDModalProps {
  state: SatelliteState;
  onClose: () => void;
}

export const SpaceWeatherHUDModal: React.FC<SpaceWeatherHUDModalProps> = ({ state, onClose }) => {
  const sw = state.spaceWeather;
  // FEAT-12: F10.7 is polled server-side from NOAA f107_cm_flux.json and
  // exposed via /api/streams/live -> telemetry store, but it is NOT part of
  // SpaceWeatherState, so subscribe to the store slice instead of printing the
  // hardcoded "142.5 sfu". Orbital decay rate is in no feed at all — render an
  // honest "—" rather than the fake "< 1.2 m / day".
  const f107 = useTelemetryStore(selectF107);
  const f107Flux = f107?.latest?.flux ?? null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-4xl w-full h-[84vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-amber-100 border border-amber-300 rounded-xl text-amber-700 shadow-sm">
              <SunMedium className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-900">
                  SPACE WEATHER & ORBITAL RADIATION ENVIRONMENT (SWPC FEED)
                </h2>
                <span className="bg-amber-50 text-amber-800 border border-amber-300 text-[10px] px-2 py-0.5 rounded-full font-bold">
                  NOAA GOES-18 Live Sync
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Solar X-Ray Flares · Kp Geomagnetic Index · South Atlantic Anomaly (SAA) Radiation Belt Intercept
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Space Weather Environmental Matrix Grid */}
        <div className="p-6 flex-1 overflow-y-auto space-y-4 bg-slate-50/50 text-slate-700">
          {/* Top Key Environmental Cards */}
          <div className="grid grid-cols-4 gap-3">
            {/* Solar X-Ray Flux */}
            <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 text-[10px] font-semibold">
                <span>SOLAR X-RAY FLUX</span>
                <span className="bg-slate-100 px-1 py-0.2 rounded text-slate-600">1-8 Å</span>
              </div>
              <div className="text-2xl font-bold text-amber-700 mt-1 flex items-baseline space-x-1.5">
                <span>{sw.solarXrayFlux}-Class</span>
                <span className="text-xs text-slate-400 font-normal">({sw.solarXrayMagnitude.toExponential(1)} W/m²)</span>
              </div>
              <div className="text-[10px] text-slate-500 mt-1">{xrayStatusText(sw.solarXrayFlux)}</div>
            </div>

            {/* Planetary Kp Index */}
            <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 text-[10px] font-semibold">
                <span>GEOMAGNETIC KP INDEX</span>
                <span className="bg-slate-100 px-1 py-0.2 rounded text-slate-600">0 - 9</span>
              </div>
              <div className="text-2xl font-bold text-sky-700 mt-1">
                Kp {sw.kpIndex.toFixed(1)}
              </div>
              <div className="text-[10px] text-slate-500 mt-1">{kpStormText(sw.kpIndex)}</div>
            </div>

            {/* Solar Wind Velocity */}
            <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 text-[10px] font-semibold">
                <span>SOLAR WIND SPEED</span>
                <span className="bg-slate-100 px-1 py-0.2 rounded text-slate-600">DSCOVR</span>
              </div>
              <div className="text-2xl font-bold text-emerald-700 mt-1">
                {sw.solarWindSpeedKmS} <span className="text-xs font-normal text-slate-400">km/s</span>
              </div>
              <div className="text-[10px] text-slate-500 mt-1">Proton Flux: {sw.protonFluxPfu.toFixed(1)} pfu</div>
            </div>

            {/* Single Event Upset (SEU) Risk */}
            <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm">
              <div className="flex items-center justify-between text-slate-500 text-[10px] font-semibold">
                <span>SEU PROBABILITY</span>
                <span className="bg-slate-100 px-1 py-0.2 rounded text-slate-600">FPGA / RAM</span>
              </div>
              <div className={`text-2xl font-bold mt-1 ${
                sw.seuRiskLevel === 'NOMINAL' ? 'text-emerald-700' : 'text-rose-700'
              }`}>
                {sw.seuRiskLevel}
              </div>
              <div className="text-[10px] text-slate-500 mt-1">Radiation Shielding: 2.5mm Al</div>
            </div>
          </div>

          {/* SAA Traversal Warning Banner */}
          <div className={`p-4 rounded-xl border flex items-center justify-between shadow-sm ${
            sw.isInSaaRegion
              ? 'bg-rose-50 border-rose-400 text-rose-900 animate-pulse'
              : 'bg-white border-slate-200 text-slate-800'
          }`}>
            <div className="flex items-center space-x-3.5">
              <ShieldAlert className={`w-6 h-6 ${sw.isInSaaRegion ? 'text-rose-600' : 'text-emerald-600'}`} />
              <div>
                <div className="font-bold text-xs">
                  {sw.isInSaaRegion ? 'CAUTION: SATELLITE INSIDE SOUTH ATLANTIC ANOMALY (SAA)' : 'SAA STATUS: OUTSIDE RADIATION BELT BOUNDARY'}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Van Allen inner radiation belt dips to 200–500 km between 0°–50°S latitude and 90°W–40°E longitude. Single-Event Upset (SEU) rate increases ~100× in optical and FPGA payload components.
                </p>
              </div>
            </div>

            <span className={`px-3 py-1 rounded-md text-[10px] font-bold uppercase shrink-0 ${
              sw.isInSaaRegion ? 'bg-rose-100 text-rose-800 border border-rose-400' : 'bg-slate-100 text-emerald-800 border border-slate-300'
            }`}>
              {sw.isInSaaRegion ? 'RADIATION INTERCEPT' : 'CLEAR TRAJECTORY'}
            </span>
          </div>

          {/* Atmospheric Density & Orbital Drag Model */}
          <div className="p-4 bg-white rounded-xl border border-slate-200 space-y-2 shadow-sm">
            <span className="font-bold text-sky-800 block text-xs">
              Jacchia-Bowman 2008 / NRLMSISE-00 Thermospheric Density Model
            </span>
            <div className="grid grid-cols-3 gap-3 text-[11px] pt-1">
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <span className="text-slate-500 text-[10px] block font-semibold">ATMOSPHERIC DENSITY</span>
                <span className="font-bold text-slate-800 mt-0.5 block">{sw.atmosphericDensityKgM3.toExponential(3)} kg/m³</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <span className="text-slate-500 text-[10px] block font-semibold">SOLAR RADIO FLUX (F10.7)</span>
                {f107Flux !== null ? (
                  <span className="font-bold text-slate-800 mt-0.5 block">{f107Flux.toFixed(1)} sfu</span>
                ) : (
                  // FEAT-12: feed absent (cache warming / NOAA down) — no fake number.
                  <span className="font-bold text-slate-400 mt-0.5 block">—</span>
                )}
                {f107Flux === null && (
                  <span className="text-[10px] text-slate-400 block">not available from current feed</span>
                )}
              </div>
              <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                <span className="text-slate-500 text-[10px] block font-semibold">ORBITAL DECAY RATE</span>
                {/* FEAT-12: decay rate is not part of SpaceWeatherState or any
                    live feed — show an honest absence, keep the grid cell. */}
                <span className="font-bold text-slate-400 mt-0.5 block">—</span>
                <span className="text-[10px] text-slate-400 block">not available from current feed</span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-slate-50 px-6 py-3.5 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500">
          <span>Space Environment Center / NOAA Space Weather Prediction Center Interface</span>
          <span>Automatic Solar Radiation Pressure (SRP) Dynamic Compensation Active</span>
        </div>
      </div>
    </div>
  );
};
