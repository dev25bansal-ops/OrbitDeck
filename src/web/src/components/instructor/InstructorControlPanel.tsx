import React, { useState } from 'react';
import { FDIRScenario } from '../../types/satellite';
// FEAT-1: `Zap` (Payload Overcurrent) removed — that fault type has no physicsEngine
// handler (healthPenaltyForFault returns 0), so the button only faked a critical alarm.
import {
  Sliders, Activity, Flame, Radio, ShieldCheck, ChevronRight, PlusCircle,
  Zap, Antenna, Thermometer,
} from 'lucide-react';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';
import { getActiveFaultSelection } from '../../data/channelResolver';

/**
 * NEW-FOD-ICP: the EPS button advertised `Triggers battery short >55°C`. 55 was the
 * pre-FOD-1 raw literal the engine fired on; that branch is retired (see the comment at
 * `sim/physicsEngine.ts:994-996`), and cell #2 is now classified by
 * `isFodBatteryEmergency`, whose temperature tier is this `emergencyTempC` (45 °C,
 * `shared/fodThresholds.ts`) — reached via `THRESHOLDS.batteryCell2Temp`, which derives
 * from the same constant. The deck is an instructor's promise about what the injected
 * fault will do, so it is rendered FROM the flight rule instead of retyping it; the old
 * prose is what let this panel and the FDIR rulebook disagree.
 * Same single-source pattern as `components/fod/FlightOpsRulebookModal.tsx` and
 * `services/saraswatiToolUseService.ts:183`. Pinned by InstructorControlPanel.test.tsx.
 */
const EPS_CELL = FOD_THRESHOLDS.eps.batteryCell;

/**
 * ICP-FRICTION: the same single-source discipline as NEW-FOD-ICP above, applied to the
 * ADCS button.
 *
 * It read "Ramps bearing friction to 0.08". The engine clamps at `Math.min(0.085, …)`
 * (physicsEngine.ts), so the deck promised a value the injection cannot reach, and the
 * `0.08` was a second, undeclared copy of the ramp. The caption is now built from the
 * constants the engine reads (`FOD_THRESHOLDS.adcs.rw2Friction`), and it states the
 * TIME as well as the ceiling — because the ceiling alone is misleading too: at the
 * default rate and intensity 1.0 the ramp needs ~46 s to reach 0.080 and saturates at
 * 0.085 after ~49 s. An instructor reading "to 0.08" could watch for ten seconds,
 * see nothing, and conclude the button was broken.
 */
const RW2_FRICTION = FOD_THRESHOLDS.adcs.rw2Friction;
const rw2FrictionCeiling = RW2_FRICTION.max;
/** Mission time for the ramp to saturate at the ceiling, at intensity 1.0. */
const rw2FrictionSaturationSec = Math.round(
  (RW2_FRICTION.max - RW2_FRICTION.baseline) / RW2_FRICTION.ratePerSec,
);

/**
 * NEW-ICP-LITERALS (W67, caption half): the severity caption used to be prose typed a
 * second time beside the slider it describes — `0.2×–2.0×` under `min="0.2" max="2"`.
 * Same duplication class as NEW-FOD-ICP above, except here the twin is the panel's own
 * control rather than the physics engine, so the fix is same-file and safe: ONE
 * definition drives both the control's bounds and the caption, and the two can no
 * longer disagree in silence.
 *
 * `toFixed(1)` is load-bearing, not cosmetics. `INTENSITY_MAX` is `2`, so a naive
 * `${INTENSITY_MAX}×` would print `2×` and silently rewrite copy an instructor reads
 * today; the spec asserts the rendered caption byte-for-byte for exactly that reason.
 * The `×` (U+00D7) and `–` (U+2013) are the original codepoints, unchanged — this file
 * is UTF-8/LF and is never round-tripped through another encoding.
 */
const INTENSITY_MIN = 0.2;
const INTENSITY_MAX = 2;
const INTENSITY_STEP = 0.1;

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

  // G2 discoverability half (same split as MultiplayerRoomModal:190-200, whose
  // comment names it): the deck offers only the faults the ACTIVE PROFILE admits.
  // Null selection — the bundled catalog, i.e. the default build — means the FULL
  // set and must keep showing every button; `null` is "no profile", never "all
  // disabled" (channelResolver.ts:72-86). The handler is still the enforcement
  // half: faultSelectionProblem refuses an out-of-profile fault with a named
  // diagnostic, so this filter decides what is ADVERTISED, not what is allowed.
  const activeFaultSelection = getActiveFaultSelection();
  const admitsFault = (fault: string): boolean =>
    activeFaultSelection === null ||
    (activeFaultSelection.enabled as readonly string[]).includes(fault);

  return (
    <div
      role="region"
      aria-label="Instructor Injection Deck"
      className="flex flex-col h-full bg-white border border-slate-300 rounded-2xl overflow-hidden shadow-2xl font-mono text-xs"
    >
      {/* Header */}
      <div className="bg-slate-50 p-3.5 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <Sliders className="w-4 h-4 text-amber-600" />
          <span className="font-bold text-slate-900 uppercase tracking-wider">
            INSTRUCTOR INJECTION DECK
          </span>
        </div>
        <button
          type="button"
          onClick={onClearAllFaults}
          aria-label="Reset nominal telemetry and clear all faults"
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
              Curated FDIR Scenarios ({scenarios?.length ?? 0})
            </span>
            {onOpenAuthoringStudio && (
              <button
                type="button"
                onClick={onOpenAuthoringStudio}
                aria-label="Author YAML in scenario authoring studio"
                className="px-2.5 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-md border border-indigo-300 transition text-[10px] flex items-center space-x-1 font-bold shadow-sm"
              >
                <PlusCircle className="w-3 h-3 text-indigo-600" />
                <span>Author YAML</span>
              </button>
            )}
          </div>

          <div className="space-y-2">
            {(scenarios ?? []).map(sc => {
              const isSelected = Boolean(activeScenario && sc.id === activeScenario.id);
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => onSelectScenario?.(sc)}
                  aria-pressed={isSelected}
                  aria-label={`Select scenario ${sc.code}: ${sc.title ?? 'Untitled'}`}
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
              <output htmlFor="fault-intensity" className="text-amber-700 font-bold">
                {(Number.isFinite(intensity) ? intensity : 1.0).toFixed(1)}x
              </output>
            </div>
          </div>
          <div className="px-1 pb-2 flex items-center space-x-2">
            <input
              id="fault-intensity"
              type="range"
              min={INTENSITY_MIN}
              max={INTENSITY_MAX}
              step={INTENSITY_STEP}
              value={intensity}
              onChange={(event) => {
                const v = Number(event.target.value);
                setIntensity(Number.isFinite(v) ? v : 1.0);
              }}
              className="flex-1 accent-amber-600"
            />
            <span className="text-[9px] text-slate-400">{INTENSITY_MIN.toFixed(1)}×–{INTENSITY_MAX.toFixed(1)}×</span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {admitsFault('RW2_BEARING_DEGRADATION') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('RW2_BEARING_DEGRADATION', intensity)}
              className="p-2.5 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-rose-700 font-bold">
                <Activity className="w-3.5 h-3.5 text-rose-600" />
                <span>ADCS: RW-2 Friction</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Ramps bearing friction to {rw2FrictionCeiling} (saturates ~{rw2FrictionSaturationSec}s)
              </p>
            </button>
          )}

            {admitsFault('BATTERY_CELL2_THERMAL_RUNAWAY') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('BATTERY_CELL2_THERMAL_RUNAWAY', intensity)}
              className="p-2.5 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-rose-700 font-bold">
                <Flame className="w-3.5 h-3.5 text-rose-600" />
                <span>EPS: Cell #2 Excursion</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Triggers battery short &gt;{EPS_CELL.emergencyTempC}°C
              </p>
            </button>
          )}

            {admitsFault('STAR_TRACKER_LOCK_LOSS') && (
            <button
              type="button"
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
          )}

            {/* G2: the grid used to stop at three faults while the engine grew to
                seven, so PROPULSION / COMMS / POWER-RAIL / SENSOR-RAIL could not be
                injected by hand at all. Each button below is backed by a real engine
                arm and a real recovery command — the FEAT-1 rule that removed the
                payload-overcurrent button still applies: no control that changes no
                physics. Pinned by a test that walks SUPPORTED_FAULT_TYPES. */}
            {admitsFault('PROPULSION_OVERPRESSURE') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('PROPULSION_OVERPRESSURE', intensity)}
              className="p-2.5 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-rose-700 font-bold">
                <Flame className="w-3.5 h-3.5 text-rose-600" />
                <span>PROP: Tank Overpressure</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Ramps tank pressure toward burst; vents via PROPULSION_PURGE_VALVE
              </p>
            </button>
          )}

            {admitsFault('COMMS_LINK_LOSS') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('COMMS_LINK_LOSS', intensity)}
              className="p-2.5 bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-amber-800 font-bold">
                <Antenna className="w-3.5 h-3.5 text-amber-600" />
                <span>TTC: Transponder Power Loss</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                TX power collapses; downlink drops during a pass (watch TX POWER)
              </p>
            </button>
          )}

            {admitsFault('POWER_RAIL_FAILURE') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('POWER_RAIL_FAILURE', intensity)}
              className="p-2.5 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-rose-700 font-bold">
                <Zap className="w-3.5 h-3.5 text-rose-600" />
                <span>EPS: Bus Rail Collapse</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Drags the regulated bus below its 24 V redline
              </p>
            </button>
          )}

            {admitsFault('SENSOR_RAIL_DROPOUT') && (
            <button
              type="button"
              onClick={() => onInjectManualFault('SENSOR_RAIL_DROPOUT', intensity)}
              className="p-2.5 bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-400 rounded-xl text-left transition group shadow-sm"
            >
              <div className="flex items-center space-x-1.5 text-amber-800 font-bold">
                <Thermometer className="w-3.5 h-3.5 text-amber-600" />
                <span>EPS: Sensor Rail Dead</span>
              </div>
              <p className="text-[10px] text-slate-500 group-hover:text-slate-600 mt-0.5">
                Cell-1 thermistor reads open-circuit while the bus stays nominal
              </p>
            </button>
          )}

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
