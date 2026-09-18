import React, { useState } from 'react';
import { FDIRScenario } from '../../types/satellite';
// FEAT-1: `Zap` (Payload Overcurrent) removed — that fault type has no physicsEngine
// handler (healthPenaltyForFault returns 0), so the button only faked a critical alarm.
import {
  Sliders, Activity, Flame, Radio, ShieldCheck, ChevronRight, PlusCircle
} from 'lucide-react';

interface InstructorControlPanelProps {
  scenarios: FDIRScenario[];
  activeScenario: FDIRScenario;
  onSelectScenario: (scenario: FDIRScenario) => void;
  onInjectManualFault: (faultType: string, intensity: number) => void;
  onClearAllFaults: () => void;
  onOpenAuthoringStudio?: () => void;
}

export const InstructorControlPanel: React.FC<InstructorControlPanelProps> = ({
  scenarios,
  activeScenario,
  onSelectScenario,
  onInjectManualFault,
  onClearAllFaults,
  onOpenAuthoringStudio,
}) => {
  const [intensity, setIntensity] = useState(1.0);

  return (
    <div className="flex flex-col h-full bg-white border border-slate-300 rounded-2xl overflow-hidden shadow-2xl font-mono text-xs">
      {/* Header */}
      <div className="bg-slate-50 p-3.5 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <Sliders className="w-4 h-4 text-amber-600" />
          <span className="font-bold text-slate-900 uppercase tracking-wider">
            INSTRUCTOR INJECTION DECK
          </span>
        </div>
        <button
          onClick={onClearAllFaults}
          className="px-3 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-lg border border-emerald-300 transition flex items-center space-x-1 font-bold shadow-sm"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          <span>Reset Nominal</span>
        </button>
      </div>

      <div className="p-4 flex-1 overflow-y-auto space-y-4 bg-slate-50/50">
        {/* Scenario Selection & Authoring Studio Trigger */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-600 uppercase">
              Curated FDIR Scenarios ({scenarios.length})
            </span>
            {onOpenAuthoringStudio && (
              <button
                onClick={onOpenAuthoringStudio}
                className="px-2.5 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-md border border-indigo-300 transition text-[10px] flex items-center space-x-1 font-bold shadow-sm"
              >
                <PlusCircle className="w-3 h-3 text-indigo-600" />
                <span>Author YAML</span>
              </button>
            )}
          </div>

          <div className="space-y-2">
            {scenarios.map(sc => {
              const isSelected = sc.id === activeScenario.id;
              return (
                <button
                  key={sc.id}
                  onClick={() => onSelectScenario(sc)}
                  className={`w-full text-left p-3 rounded-xl border transition shadow-sm flex items-center justify-between ${
                    isSelected
                      ? 'bg-sky-50 border-sky-500 text-sky-900 ring-2 ring-sky-400/20'
                      : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <div>
                    <div className="flex items-center space-x-2">
                      <span className="bg-slate-100 text-slate-800 px-1.5 py-0.2 rounded font-bold text-[10px] border border-slate-200">
                        {sc.code}
                      </span>
                      <span className="font-bold">{sc.title}</span>
                    </div>
                    <p className="text-[10px] text-slate-500 mt-1 line-clamp-1">
                      {sc.summary}
                    </p>
                  </div>
                  <ChevronRight className={`w-4 h-4 shrink-0 ${isSelected ? 'text-sky-600' : 'text-slate-400'}`} />
                </button>
              );
            })}
          </div>
        </div>

        {/* Manual Subsystem Fault Injection */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-slate-600 uppercase">
              Manual Subsystem Injections
            </span>
            <div className="flex items-center space-x-1 text-[10px] text-slate-500 font-semibold">
              <label htmlFor="fault-intensity">Severity:</label>
              <output className="text-amber-700 font-bold">{intensity.toFixed(1)}x</output>
            </div>
          </div>
          <div className="px-1 pb-2 flex items-center space-x-2">
            <input
              id="fault-intensity"
              aria-label="Fault injection severity"
              type="range"
              min="0.2"
              max="2"
              step="0.1"
              value={intensity}
              onChange={(event) => setIntensity(Number(event.target.value))}
              className="flex-1 accent-amber-600"
            />
            <span className="text-[9px] text-slate-400">0.2×–2.0×</span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              onClick={() => onInjectManualFault('RW2_BEARING_DEGRADATION', intensity)}
              className="p-2.5 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-rose-700 font-bold">
                <Activity className="w-3.5 h-3.5 text-rose-600" />
                <span>ADCS: RW-2 Friction</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Ramps bearing friction to 0.08
              </p>
            </button>

            <button
              onClick={() => onInjectManualFault('BATTERY_CELL2_THERMAL_RUNAWAY', intensity)}
              className="p-2.5 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-rose-700 font-bold">
                <Flame className="w-3.5 h-3.5 text-rose-600" />
                <span>EPS: Cell #2 Excursion</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Triggers battery short &gt;55°C
              </p>
            </button>

            <button
              onClick={() => onInjectManualFault('STAR_TRACKER_LOCK_LOSS', intensity)}
              className="p-2.5 bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-amber-800 font-bold">
                <Radio className="w-3.5 h-3.5 text-amber-600" />
                <span>ADCS: ST-1 Lock Loss</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Corrupts star pattern FPGA
              </p>
            </button>

            {/* FEAT-1: Payload Overcurrent injection removed. The sim has no branch for
                'PAYLOAD_OVERCURRENT' (healthPenaltyForFault → 0), so the button previously
                played a critical alarm while nothing in the physics changed — silent fake.
                UI surface dropped instead of shipping a no-op control. */}
          </div>
        </div>
      </div>
    </div>
  );
};
