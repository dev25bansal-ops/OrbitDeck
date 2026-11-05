import React, { useState } from 'react';
import {
  Book, AlertTriangle, X, Search
} from 'lucide-react';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';

/**
 * K4-21: the battery-cell runaway numbers shown in FOD-EPS-01 are rendered FROM
 * the shared flight-rule constant the twin actually gates on — `isFodBatteryEmergency`
 * (`src/shared/fodThresholds.ts`) is called by the fault branch at
 * `sim/physicsEngine.ts:997` and its temperature term is this very `emergencyTempC`.
 * They used to be retyped as prose, which is how the rulebook and the instructor
 * control came to disagree (45 °C here, 55 °C there). Same single-source pattern the
 * SARASWATI service already uses (`services/saraswatiToolUseService.ts:183`).
 * Pinned by `FlightOpsRulebookModal.test.tsx`.
 */
const EPS_CELL = FOD_THRESHOLDS.eps.batteryCell;

interface FlightOpsRulebookModalProps {
  onClose: () => void;
}

export const FlightOpsRulebookModal: React.FC<FlightOpsRulebookModalProps> = ({ onClose }) => {
  // W42: THERMAL/COMMS rules now exist (FOD-THERMAL-01/02, FOD-COMMS-01/02), so their
  // filter options are restored — previously removed by FEAT-11 when the arrays were empty.
  const [selectedSubsystem, setSelectedSubsystem] = useState<'ALL' | 'ADCS' | 'EPS' | 'PROP' | 'THERMAL' | 'COMMS'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const rules = [
    {
      id: 'FOD-ADCS-01',
      subsystem: 'ADCS',
      title: 'Reaction Wheel High Motor Current Excursion',
      // W68: single-sourced from the shared ADCS rulebook band (K7-37 drift
      // class). The engine's FOD gate is isFodAdcsWarning: current > warnAmps
      // (0.55) for >= warnConsecutiveFrames (3) frames. The pre-fix prose read
      // "0.60 A for > 5 frames" — 0.60 is the DELIBERATELY SEPARATE S6
      // fault-trip tier (ADCS_FAULT_TRIP_CURRENT_AMPS), not the FOD rulebook
      // warning band, and 5 frames matches nothing.
      triggerCondition: `I_motor > ${FOD_THRESHOLDS.adcs.rwCurrent.warningAmps.toFixed(2)} A for > ${FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames} consecutive telemetry frames (10 Hz)`,
      hazardLevel: 'CRITICAL',
      immediateAction: 'Uplink command ADCS_SWITCH_WHEEL_SPARE to isolate failed wheel and spin up redundant unit #4.',
      consequenceOfDelay: 'Coil thermal runaway or bearing seizure causing momentum saturation and spacecraft tumble (>0.5°/s).',
    },
    {
      id: 'FOD-ADCS-02',
      subsystem: 'ADCS',
      title: 'Star Tracker Loss of Star Pattern Lock',
      triggerCondition: 'Tracked_Stars < 3 OR Quaternion_Valid == FALSE for > 3 seconds',
      hazardLevel: 'CRITICAL',
      immediateAction: 'Designate Star Tracker #2 as primary navigation source (ADCS_SWITCH_SECONDARY_STAR_TRACKER) and issue FPGA warm watchdog reset to ST-1.',
      consequenceOfDelay: 'Attitude control Kalman filter divergence leading to antenna mispointing and Loss of Signal (LOS).',
    },
    {
      id: 'FOD-EPS-01',
      subsystem: 'EPS',
      title: 'Battery Cell Internal Short & Thermal Runaway',
      triggerCondition: `T_cell > ${EPS_CELL.emergencyTempC}°C AND V_cell < ${EPS_CELL.emergencyVoltageV}V during nominal charge cycle`,
      hazardLevel: 'EMERGENCY',
      immediateAction: 'Command PDU solid-state relay bypass (EPS_ISOLATE_BATTERY_CELL) and engage non-essential load shedding.',
      consequenceOfDelay: 'Thermal propagation to adjacent cells causing irreversible battery pack explosion and total vehicle loss.',
    },
    {
      id: 'FOD-EPS-02',
      subsystem: 'EPS',
      title: 'Regulated 28V Main Power Bus Undervoltage',
      // W68: single-sourced from the shared bus rule (K7-37 drift class) — the
      // critical-voltage trip and its persistence window the engine's
      // bus-undervoltage branch gates on, not retyped prose.
      triggerCondition: `V_bus < ${FOD_THRESHOLDS.eps.bus.criticalV.toFixed(1)}V for > ${FOD_THRESHOLDS.eps.bus.persistenceSec.toFixed(1)} seconds`,
      hazardLevel: 'CRITICAL',
      immediateAction: 'Uplink EPS_ENABLE_EMERGENCY_SHEDDING to de-power optical/SAR payload and payload heaters.',
      consequenceOfDelay: 'Power-On-Reset (POR) brownout loop on On-Board Computer (OBC).',
    },
    {
      id: 'FOD-PROP-01',
      subsystem: 'PROP',
      title: 'RCS Propellant Manifold Overpressure',
      // W68: single-sourced from the shared propulsion rule — the warning bar
      // and the nominal envelope the engine's tank-pressure branch gates on.
      triggerCondition: `P_tank > ${FOD_THRESHOLDS.propulsion.tankPressure.warningBar.toFixed(1)} Bar (Nominal operating envelope: ${FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar.toFixed(1)} - ${FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar.toFixed(1)} Bar)`,
      hazardLevel: 'WARNING',
      immediateAction: 'Uplink PROPULSION_PURGE_VALVE to vent excess propellant through secondary thruster nozzle.',
      consequenceOfDelay: 'Pneumatic relief seal burst inducing uncommanded delta-V and spin perturbation.',
    },
    {
      // W42: THERMAL/COMMS rules added — the filter offered these subsystems but the
      // rules array had none (dead filter option). Commands are twin-implemented (linted
      // by tests/unit/rulebookCommands.test.ts).
      id: 'FOD-THERMAL-01',
      subsystem: 'THERMAL',
      title: 'Payload Bay Thermal Soak During Extended Sunlit Coast',
      triggerCondition: 'T_payload > 45°C AND solar vector beta angle < 20° for > 120 s',
      hazardLevel: 'WARNING',
      immediateAction: 'Reorient to SunPointing to minimize payload radiator flux (SET_ATTITUDE_MODE mode=SunPointing) and verify payload telemetry in low-power standby.',
      consequenceOfDelay: 'Payload focal-plane overheating causing permanent detector degradation and science-data loss.',
    },
    {
      id: 'FOD-THERMAL-02',
      subsystem: 'THERMAL',
      title: 'Battery Pack Underheating During Eclipse (Cell Chill)',
      triggerCondition: 'T_cell < 5°C on any cell while in eclipse AND heater duty cycle nominal',
      hazardLevel: 'CAUTION',
      immediateAction: 'Confirm heater state with a read-only query (TELEMETRY_QUERY_ADCS_SUBSYSTEM subsystem=EPS); keep EPS_SHED_NONESSENTIAL_LOADS latched until cells trend toward 20°C after eclipse exit.',
      consequenceOfDelay: 'Lithium-plating on cold cells permanently reducing capacity and increasing internal resistance.',
    },
    {
      id: 'FOD-COMMS-01',
      subsystem: 'COMMS',
      title: 'Downlink Signal Degradation Following Attitude Divergence',
      triggerCondition: 'Eb/N0 margin < 3 dB OR antenna boresight error > 5° during scheduled pass',
      hazardLevel: 'CRITICAL',
      immediateAction: 'Recover attitude reference first (ADCS_SWITCH_SECONDARY_STAR_TRACKER, then ADCS_RESET_STAR_TRACKER) — the link restores automatically once boresight error < 1°.',
      consequenceOfDelay: 'Pass data volume lost; missed command uplink window extends fault isolation by a full orbit.',
    },
    {
      id: 'FOD-COMMS-02',
      subsystem: 'COMMS',
      title: 'No Command Assist During Ground Station Handover',
      triggerCondition: 'Two stations report simultaneous AOS (pass model anomaly)',
      hazardLevel: 'CAUTION',
      immediateAction: 'Hold non-essential uplinks, remain in current attitude mode (SET_ATTITUDE_MODE mode=NadirPointing), and await operator confirmation of the authoritative station.',
      consequenceOfDelay: 'Conflicting command streams risk duplicated telecommands and corrupted onboard sequence state.',
    }
  ];

  const filteredRules = rules.filter(r => {
    const matchSub = selectedSubsystem === 'ALL' || r.subsystem === selectedSubsystem;
    const matchSearch = r.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                        r.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
                        r.triggerCondition.toLowerCase().includes(searchQuery.toLowerCase());
    return matchSub && matchSearch;
  });

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Modal Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-sky-100 border border-sky-300 rounded-xl text-sky-700 shadow-sm">
              <Book className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-900">
                  FLIGHT OPERATIONS DIRECTIVE (FOD) MALFUNCTION & FDIR RULEBOOK
                </h2>
                {/* K4-14: this badge read "NASA / ISRO Standard" over content that
                 *  nowhere in this repo is credited to either agency. The rules derive
                 *  from OrbitDeck's own note "OrbitDeckVault/40 Build/FOD Malfunction
                 *  Rulebook.md" (tags: operations, fdir, procedures, standards), which
                 *  cites no external standard and stops at FOD-PROP-01; the THERMAL/COMMS
                 *  rules below were authored here (W42). Honest relabel, same treatment
                 *  FEAT-10 gave the fleet footer ("Static demo dataset — live fleet
                 *  telemetry is on the roadmap", ConstellationFleetView.tsx) and FEAT-11
                 *  gave this modal's empty state. */}
                <span
                  data-testid="rulebook-provenance"
                  className="bg-sky-50 text-sky-800 border border-sky-300 text-[10px] px-2 py-0.5 rounded-full font-bold"
                >
                  Training scenario pack
                </span>
              </div>
              <p data-testid="rulebook-subtitle" className="text-[11px] text-slate-500 mt-0.5">
                Subsystem malfunction decision trees authored for this console · Telemetry Thresholds · Uplink Command Constraints
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            aria-label="Close flight operations rulebook"
            title="Close flight operations rulebook"
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter Toolbar */}
        <div className="bg-slate-100/70 px-6 py-3 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <span className="text-slate-600 font-bold">Filter Subsystem:</span>
            {(['ALL', 'ADCS', 'EPS', 'PROP', 'THERMAL', 'COMMS'] as const).map(sub => (
              <button
                key={sub}
                onClick={() => setSelectedSubsystem(sub)}
                aria-pressed={selectedSubsystem === sub}
                aria-label={`Filter by ${sub} subsystem`}
                className={`px-3 py-1 rounded-md text-[10px] font-bold transition shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  selectedSubsystem === sub ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 hover:text-slate-900 border border-slate-200'
                }`}
              >
                {sub}
              </button>
            ))}
          </div>

          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search malfunction rules..."
              aria-label="Search malfunction rules by title, ID, or trigger"
              className="w-full bg-white border border-slate-300 rounded-lg pl-8 pr-3 py-1 text-[11px] text-slate-800 placeholder-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 shadow-sm"
            />
          </div>
        </div>

        {/* Rulebook Cards List */}
        <div className="flex-1 p-6 overflow-y-auto space-y-3.5 bg-slate-50/50">
          {filteredRules.length === 0 && (
            // FEAT-11: honest empty state instead of a silently blank rulebook.
            <div className="p-8 bg-white rounded-xl border border-dashed border-slate-300 text-center text-slate-500">
              <span className="font-bold text-slate-600 block">No rules match the selected subsystem</span>
              <span className="text-[10px] block mt-1">
                Adjust the subsystem filter or clear the search query to see the rulebook.
              </span>
            </div>
          )}
          {filteredRules.map(rule => (
            <div
              key={rule.id}
              className="p-4 bg-white rounded-xl border border-slate-200 space-y-2.5 shadow-sm hover:border-slate-300 transition"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2.5">
                  <span className="bg-slate-100 border border-slate-300 text-sky-800 px-2 py-0.5 rounded-md font-bold text-[10px]">
                    {rule.id}
                  </span>
                  <span className="font-bold text-slate-900 text-xs">{rule.title}</span>
                </div>

                <span className={`px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase shadow-sm ${
                  rule.hazardLevel === 'EMERGENCY' ? 'bg-rose-100 text-rose-800 border border-rose-400 animate-pulse' :
                  rule.hazardLevel === 'CRITICAL' ? 'bg-rose-50 text-rose-800 border border-rose-300' :
                  'bg-amber-100 text-amber-800 border border-amber-300'
                }`}>
                  {rule.hazardLevel}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3.5 text-[11px] pt-1 border-t border-slate-100">
                <div>
                  <span className="text-[10px] text-slate-500 font-semibold block">ANOMALY TRIGGER CONDITION</span>
                  <code className="text-amber-800 font-bold text-[10px] block mt-0.5 bg-amber-50 p-2 rounded-lg border border-amber-200">
                    {rule.triggerCondition}
                  </code>
                </div>

                <div>
                  <span className="text-[10px] text-slate-500 font-semibold block">IMMEDIATE MANDATORY FDIR ACTION</span>
                  <p className="text-emerald-700 font-bold mt-0.5">
                    {rule.immediateAction}
                  </p>
                </div>
              </div>

              <div className="pt-2 text-[10px] text-rose-800 bg-rose-50 p-2.5 rounded-lg border border-rose-200 flex items-start space-x-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                <span><strong>Consequence of Hesitation:</strong> {rule.consequenceOfDelay}</span>
              </div>
            </div>
          ))}
        </div>

        {/* Footer — K4-14: the left span asserted "Compliant with SpaceOps Mission
         *  Control Guidelines & ECSS-E-ST-70C". The only other ECSS-E-ST-70C mention in
         *  this repo is a roadmap item for a future AAR qualification export
         *  (OrbitDeckVault/40 Build/…Strategic Roadmap.md §3.2, "Implementation
         *  Approach"), i.e. planned work, not a certification record — so compliance
         *  could not be substantiated and is now stated as origin instead. The right
         *  span's "Automatic Decision Tree Validation Enabled" described checks that DO
         *  exist (tests/unit/rulebookCommands.test.ts, plus the threshold contracts in
         *  tests/unit/scenarioThresholdConsistency.test.ts and
         *  tests/unit/fodThresholdPhysicsContract.test.ts); it now names what they
         *  validate instead of announcing a feature. */}
        <div className="bg-slate-50 px-6 py-3.5 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500">
          <span data-testid="rulebook-disclaimer">
            Training scenario pack authored for this console — not a certified NASA, ISRO or ECSS-E-ST-70C procedure
          </span>
          <span data-testid="rulebook-validation">
            Thresholds and uplink commands are machine-checked against the digital twin
          </span>
        </div>
      </div>
    </div>
  );
};
