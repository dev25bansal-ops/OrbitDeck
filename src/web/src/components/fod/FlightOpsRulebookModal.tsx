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
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="od-dialog-surface max-w-5xl w-full min-w-0 h-[88dvh] flex flex-col overflow-hidden text-[13px]">
        <header className="od-dialog-header flex items-start justify-between gap-3 shrink-0 px-4 sm:px-6 py-4">
          <div className="min-w-0">
            <p data-testid="rulebook-provenance" className="flex items-center gap-2 font-medium text-mcc-dim">
              <Book className="size-4 shrink-0" aria-hidden="true" /> Training scenario pack
            </p>
            <h2 className="mt-1 text-xl sm:text-2xl font-semibold leading-tight text-mcc-text">
              Flight operations rulebook
            </h2>
            <p data-testid="rulebook-subtitle" className="mt-1 text-mcc-dim">
              Malfunction decision trees authored for this console: telemetry thresholds and simulated FDIR actions.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close flight operations rulebook" title="Close flight operations rulebook" className="od-icon-button shrink-0">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto bg-mcc-void p-4 sm:p-6 space-y-5">
          <div className="mcc-panel grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-end">
            <div className="min-w-0">
              <p className="mb-2 font-semibold text-mcc-text">Subsystem</p>
              <div role="group" aria-label="Filter by subsystem" className="flex flex-wrap gap-2">
                {(['ALL', 'ADCS', 'EPS', 'PROP', 'THERMAL', 'COMMS'] as const).map(sub => (
                  <button
                    key={sub}
                    type="button"
                    onClick={() => setSelectedSubsystem(sub)}
                    aria-pressed={selectedSubsystem === sub}
                    aria-label={`Filter by ${sub} subsystem`}
                    className={`od-control min-h-9 focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                      selectedSubsystem === sub ? 'od-control-primary' : ''
                    }`}
                  >
                    {sub === 'ALL' ? 'All' : sub === 'THERMAL' ? 'Thermal' : sub}
                  </button>
                ))}
              </div>
            </div>
            <label className="block min-w-0">
              <span className="mb-2 block font-semibold text-mcc-text">Search rules</span>
              <span className="relative block">
                <Search className="pointer-events-none size-4 absolute left-3 top-1/2 -translate-y-1/2 text-mcc-faint" aria-hidden="true" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search malfunction rules..."
                  aria-label="Search malfunction rules by title, ID, or trigger"
                  className="mcc-inset min-h-9 w-full pl-9 pr-3 text-mcc-text placeholder:text-mcc-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                />
              </span>
            </label>
          </div>

          <section aria-label="Malfunction rules" className="space-y-3">
            <h3 className="text-lg font-semibold text-mcc-text">Malfunction rules <span className="ml-1 text-[13px] font-normal tabular-nums text-mcc-dim">{filteredRules.length} of {rules.length}</span></h3>
            {filteredRules.length === 0 && (
              <div role="status" className="mcc-panel p-5 text-mcc-dim">
                <p className="font-semibold text-mcc-text">No rules match the selected subsystem</p>
                <p className="mt-1">Adjust the subsystem filter or clear the search query to see the rulebook.</p>
              </div>
            )}
            {filteredRules.map(rule => (
              <div key={rule.id} data-testid="rulebook-card" className="mcc-panel overflow-hidden">
                <div className="mcc-tile-head px-4 sm:px-5 py-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-xs text-mcc-dim">{rule.id}</p>
                    <h4 className="mt-1 text-base font-semibold leading-snug text-mcc-text">{rule.title}</h4>
                  </div>
                  <span className={`rounded px-2 py-0.5 font-semibold ${
                    rule.hazardLevel === 'EMERGENCY' || rule.hazardLevel === 'CRITICAL'
                      ? 'bg-mcc-critical/10 text-mcc-critical'
                      : 'bg-mcc-caution/15 text-mcc-caution'
                  }`}>
                    {rule.hazardLevel.charAt(0)}{rule.hazardLevel.slice(1).toLowerCase()}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 px-4 sm:px-5 py-4">
                  <div className="min-w-0">
                    <p className="font-semibold text-mcc-text">Trigger condition</p>
                    <code className="mcc-inset mt-2 block break-words p-3 text-xs leading-relaxed text-mcc-text">{rule.triggerCondition}</code>
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-mcc-text">Immediate FDIR action</p>
                    <p className="mt-2 leading-relaxed text-mcc-dim [overflow-wrap:anywhere]">{rule.immediateAction}</p>
                  </div>
                </div>
                <div className="border-t border-mcc-line px-4 sm:px-5 py-3 flex items-start gap-2.5 text-mcc-dim leading-relaxed">
                  <AlertTriangle className="size-4 shrink-0 mt-0.5 text-mcc-caution" aria-hidden="true" />
                  <p><strong className="text-mcc-text">Consequence of delay:</strong> {rule.consequenceOfDelay}</p>
                </div>
              </div>
            ))}
          </section>

          <footer className="border-t border-mcc-line pt-4 space-y-1 text-mcc-dim">
            <p data-testid="rulebook-disclaimer">
              Training scenario pack authored for this console — not a certified NASA, ISRO or ECSS-E-ST-70C procedure
            </p>
            <p data-testid="rulebook-validation">
              Thresholds and uplink commands are machine-checked against the digital twin
            </p>
          </footer>
        </div>
      </div>
    </div>
  );
};
