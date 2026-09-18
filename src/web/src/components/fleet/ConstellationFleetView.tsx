import React, { useState } from 'react';
import { SpacecraftModel } from '../../types/satellite';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import {
  Satellite, X, ChevronRight
} from 'lucide-react';

interface FleetSatellite {
  id: string;
  name: string;
  noradId: number;
  model: SpacecraftModel;
  altitudeKm: number;
  lat: number;
  lng: number;
  healthPct: number;
  status: 'Nominal' | 'Anomaly Active' | 'In Pass' | 'Safe Mode' | 'Eclipse';
  activeAlarmCount: number;
  batterySocPct: number;
  solarWatts: number;
  nextPassGs: string;
  nextPassInMin: number;
  conjunctionRisk: 'LOW' | 'MED' | 'HIGH';
  missDistanceKm: number;
}

interface ConstellationFleetViewProps {
  onSelectSatellite: (model: SpacecraftModel) => void;
  onClose: () => void;
}

export const ConstellationFleetView: React.FC<ConstellationFleetViewProps> = ({
  onSelectSatellite,
  onClose,
}) => {
  const [filter, setFilter] = useState<'ALL' | 'NOMINAL' | 'ALERT'>('ALL');

  const fleetData: FleetSatellite[] = [
    {
      id: 'pixxel-firefly-01',
      name: 'Pixxel Firefly-01 (Shakuntala)',
      noradId: 52163,
      model: SPACECRAFT_MODELS[0],
      altitudeKm: 520.4,
      lat: 13.4,
      lng: 77.8,
      healthPct: 65,
      status: 'Anomaly Active',
      activeAlarmCount: 2,
      batterySocPct: 91.2,
      solarWatts: 134.0,
      nextPassGs: 'ISTRAC Bengaluru GS-1',
      nextPassInMin: 0,
      conjunctionRisk: 'LOW',
      missDistanceKm: 142.5,
    },
    {
      id: 'pixxel-firefly-02',
      name: 'Pixxel Firefly-02 (Anand)',
      noradId: 54361,
      model: SPACECRAFT_MODELS[0],
      altitudeKm: 524.1,
      lat: -28.2,
      lng: 135.4,
      healthPct: 100,
      status: 'Nominal',
      activeAlarmCount: 0,
      batterySocPct: 98.4,
      solarWatts: 142.5,
      nextPassGs: 'Santiago Ground Facility',
      nextPassInMin: 14,
      conjunctionRisk: 'LOW',
      missDistanceKm: 890.0,
    },
    {
      id: 'pixxel-firefly-03',
      name: 'Pixxel Firefly-03',
      noradId: 58922,
      model: SPACECRAFT_MODELS[0],
      altitudeKm: 518.9,
      lat: 64.1,
      lng: -18.2,
      healthPct: 96,
      status: 'Eclipse',
      activeAlarmCount: 0,
      batterySocPct: 84.5,
      solarWatts: 0.0,
      nextPassGs: 'Svalbard Polar Station',
      nextPassInMin: 6,
      conjunctionRisk: 'LOW',
      missDistanceKm: 345.0,
    },
    {
      id: 'galaxeye-drishti-01',
      name: 'GalaxEye Mission Drishti-01 (OptoSAR)',
      noradId: 59712,
      model: SPACECRAFT_MODELS[1],
      altitudeKm: 535.2,
      lat: 22.8,
      lng: 88.4,
      healthPct: 99,
      status: 'Nominal',
      activeAlarmCount: 0,
      batterySocPct: 94.0,
      solarWatts: 210.0,
      nextPassGs: 'ISTRAC Port Blair',
      nextPassInMin: 11,
      conjunctionRisk: 'LOW',
      missDistanceKm: 650.0,
    },
    {
      id: 'dhruva-p30-01',
      name: 'Dhruva Space P-30 Pathfinder',
      noradId: 56218,
      model: SPACECRAFT_MODELS[2],
      altitudeKm: 505.0,
      lat: 45.1,
      lng: 12.4,
      healthPct: 100,
      status: 'Nominal',
      activeAlarmCount: 0,
      batterySocPct: 96.8,
      solarWatts: 88.4,
      nextPassGs: 'Kiruna ESOC Station',
      nextPassInMin: 21,
      conjunctionRisk: 'MED',
      missDistanceKm: 4.2,
    },
    {
      id: 'isro-ims1-01',
      name: 'ISRO IMS-1 Disaster Sentinel',
      noradId: 32789,
      model: SPACECRAFT_MODELS[3],
      altitudeKm: 630.0,
      lat: -8.4,
      lng: 55.1,
      healthPct: 98,
      status: 'Nominal',
      activeAlarmCount: 0,
      batterySocPct: 92.5,
      solarWatts: 165.0,
      nextPassGs: 'ISTRAC Mauritius Station',
      nextPassInMin: 32,
      conjunctionRisk: 'LOW',
      missDistanceKm: 420.0,
    }
  ];

  const filtered = fleetData.filter(s => {
    if (filter === 'NOMINAL') return s.status === 'Nominal' || s.status === 'Eclipse';
    if (filter === 'ALERT') return s.status === 'Anomaly Active' || s.activeAlarmCount > 0;
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-6xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Top Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-sky-100 border border-sky-300 rounded-xl text-sky-700 shadow-sm">
              <Satellite className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-900">
                  CONSTELLATION & FLEET OPERATIONS OVERVIEW
                </h2>
                <span className="bg-sky-50 text-sky-800 border border-sky-300 text-[10px] px-2 py-0.5 rounded-full font-bold">
                  6 In-Orbit Assets
                </span>
              </div>
              {/* FEAT-10: honest labeling — this is a static demo snapshot, not a live matrix. */}
              <p className="text-[11px] text-slate-500 mt-0.5">
                Multi-Mission Fleet Health · Autonomous Conjunction Assessment (SSA) · Sample Fleet Snapshot (demo data)
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {/* Filter Buttons */}
            <div className="bg-slate-100 rounded-lg p-0.5 border border-slate-300 flex items-center text-[10px]">
              {(['ALL', 'NOMINAL', 'ALERT'] as const).map(f => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1 rounded-md transition font-bold ${
                    filter === f ? 'bg-sky-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            <button
              onClick={onClose}
              className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Metric Summary Cards */}
        <div className="bg-slate-50/50 p-4 border-b border-slate-200 grid grid-cols-4 gap-3">
          <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="text-slate-500 text-[10px] font-bold">TOTAL IN-ORBIT ASSETS</div>
            <div className="text-xl font-bold text-sky-700 mt-0.5">6 Satellites</div>
            <div className="text-[10px] text-slate-400 mt-1">4 Indian Commercial + 2 Scientific</div>
          </div>

          <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="text-slate-500 text-[10px] font-bold">FLEET INTEGRITY INDEX</div>
            <div className="text-xl font-bold text-emerald-700 mt-0.5">93.1% Average</div>
            <div className="text-[10px] text-slate-400 mt-1">5 Nominal / 1 Active Anomaly</div>
          </div>

          <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="text-slate-500 text-[10px] font-bold">ACTIVE GROUND PASSES</div>
            <div className="text-xl font-bold text-amber-700 mt-0.5">1 Pass Active</div>
            <div className="text-[10px] text-slate-400 mt-1">ISTRAC Bengaluru GS-1 (AOS)</div>
          </div>

          <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="text-slate-500 text-[10px] font-bold">SPACE TRAFFIC / CONJUNCTIONS</div>
            <div className="text-xl font-bold text-emerald-700 mt-0.5">0 High Risk</div>
            <div className="text-[10px] text-slate-400 mt-1">1 Watch: P-30 (4.2km Debris Dist)</div>
          </div>
        </div>

        {/* Main Satellite Grid */}
        <div className="flex-1 p-5 overflow-y-auto space-y-3 bg-slate-100/50">
          {filtered.map(sat => {
            const isFaulted = sat.status === 'Anomaly Active' || sat.activeAlarmCount > 0;

            return (
              <div
                key={sat.id}
                className={`p-4 rounded-xl border transition flex items-center justify-between shadow-sm ${
                  isFaulted
                    ? 'bg-rose-50 border-rose-400 ring-2 ring-rose-300'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                {/* Spacecraft Identification */}
                <div className="flex items-center space-x-3.5 w-72 shrink-0">
                  <div className={`p-2.5 rounded-xl border shadow-sm ${
                    isFaulted
                      ? 'bg-rose-100 border-rose-400 text-rose-700 animate-pulse'
                      : 'bg-slate-50 border-slate-200 text-sky-700'
                  }`}>
                    <Satellite className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <span className="font-bold text-slate-900">{sat.name}</span>
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      NORAD #{sat.noradId} · {sat.model.category} · Alt: {sat.altitudeKm}km
                    </div>
                  </div>
                </div>

                {/* Subsystem Health & Status Badge */}
                <div className="flex items-center space-x-4">
                  <div className="text-center w-28">
                    <span className="text-[10px] text-slate-500 block font-semibold">STATUS</span>
                    <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase shadow-sm ${
                      sat.status === 'Anomaly Active' ? 'bg-rose-100 text-rose-800 border border-rose-400 animate-pulse' :
                      sat.status === 'Eclipse' ? 'bg-indigo-100 text-indigo-800 border border-indigo-300' :
                      'bg-emerald-100 text-emerald-800 border border-emerald-300'
                    }`}>
                      {sat.status}
                    </span>
                  </div>

                  <div className="text-center w-24">
                    <span className="text-[10px] text-slate-500 block font-semibold">BUS HEALTH</span>
                    <span className={`font-extrabold text-sm ${
                      sat.healthPct > 85 ? 'text-emerald-700' : sat.healthPct > 60 ? 'text-amber-700' : 'text-rose-700'
                    }`}>
                      {sat.healthPct}%
                    </span>
                  </div>

                  <div className="text-center w-24">
                    <span className="text-[10px] text-slate-500 block font-semibold">BATTERY SOC</span>
                    <span className="text-slate-800 font-bold">{sat.batterySocPct.toFixed(1)}%</span>
                  </div>

                  <div className="text-center w-24">
                    <span className="text-[10px] text-slate-500 block font-semibold">SOLAR PWR</span>
                    <span className="text-amber-700 font-bold">{sat.solarWatts.toFixed(0)} W</span>
                  </div>

                  <div className="text-center w-36">
                    <span className="text-[10px] text-slate-500 block font-semibold">NEXT GROUND PASS</span>
                    <span className="text-sky-700 font-bold">
                      {sat.nextPassInMin === 0 ? 'IN PASS NOW' : `In -${sat.nextPassInMin}m`}
                    </span>
                    <span className="text-[9px] text-slate-400 block truncate">{sat.nextPassGs}</span>
                  </div>

                  <div className="text-center w-28">
                    <span className="text-[10px] text-slate-500 block font-semibold">CONJUNCTION</span>
                    <span className={`text-[10px] font-bold ${
                      sat.conjunctionRisk === 'HIGH' ? 'text-rose-600' : sat.conjunctionRisk === 'MED' ? 'text-amber-600' : 'text-emerald-700'
                    }`}>
                      {sat.conjunctionRisk} ({sat.missDistanceKm.toFixed(1)}km)
                    </span>
                  </div>
                </div>

                {/* Action: Connect Digital Twin */}
                <button
                  onClick={() => {
                    onSelectSatellite(sat.model);
                    onClose();
                  }}
                  className="px-3.5 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg font-bold text-xs flex items-center space-x-1.5 transition shadow"
                >
                  <span>Attach Console</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Footer — FEAT-10: integration claim reworded honestly; no live CelesTrak/NORAD feed exists yet. */}
        <div className="bg-slate-50 px-6 py-3 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
          <span>CCSDS Standard Space-Ground Telemetry Transport Protocol</span>
          <span>Fleet definitions adapted from public constellation specifications</span>
          <span className="text-[10px] text-slate-400 italic">
            Static demo dataset — live fleet telemetry is on the roadmap
          </span>
        </div>
      </div>
    </div>
  );
};
