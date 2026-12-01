import React, { useId, useState } from 'react';
import {
  Cpu, Activity, Zap, Layers, CheckCircle2,
  Sliders, FileCode, X, Download
} from 'lucide-react';
import { showToast } from '../../utils/toast';
// W60 (SIMU-PARAM): the "Active Bus Parameter Set" typed five threshold rows straight
// into JSX and three of them had drifted from the model this tab claims to describe —
// see the W60 note on the table itself. Read from the same two sources the physics
// engine classifies with, so the page cannot disagree with the simulation.
import { FOD_THRESHOLDS } from '@shared/fodThresholds';
import { THRESHOLDS } from '../../sim/physicsEngine';

interface SimulinkModelViewerModalProps {
  onClose: () => void;
}

type SimulinkTab = 'architecture' | 'parameters' | 'equations' | 'codegen';

const SIMULINK_TABS: ReadonlyArray<{ id: SimulinkTab; label: string; icon: typeof Layers }> = [
  { id: 'architecture', label: 'Simulink Block Diagram', icon: Layers },
  { id: 'parameters', label: 'Spacecraft Bus Parameters', icon: Sliders },
  { id: 'equations', label: 'Physics Governing Laws', icon: Activity },
  { id: 'codegen', label: 'Simulink Coder C++ Target', icon: FileCode },
];

export const SimulinkModelViewerModal: React.FC<SimulinkModelViewerModalProps> = ({ onClose }) => {
  const [activeTab, setActiveTab] = useState<SimulinkTab>('architecture');
  // W59/ISS-33: one id base wires each tab to its panel, so a screen reader
  // announces "Simulink Block Diagram, tab, 1 of 4" and the panel is
  // discoverable from the tab rather than being an unlabelled region.
  const tabIdBase = useId();
  const headingId = useId();

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel border border-mcc-line-strong max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Modal Header */}
        <div className="bg-mcc-panel2 px-6 py-4 border-b border-mcc-line flex items-center justify-between flex-wrap gap-2 shrink-0">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="p-2.5 bg-mcc-critical/15 border border-mcc-critical/40 text-mcc-critical shrink-0">
              <Cpu className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center flex-wrap gap-2">
                <h2 id={headingId} className="text-sm font-bold text-mcc-text">
                  MATLAB / SIMULINK AEROSPACE BLOCKSET &amp; DIGITAL TWIN ARCHITECTURE
                </h2>
                <span className="bg-mcc-critical/15 text-mcc-critical border border-mcc-critical/40 text-[10px] px-2 py-0.5 rounded-full font-bold">
                  MATLAB R2024b
                </span>
              </div>
              <p className="text-[11px] text-mcc-dim mt-0.5">
                Aerospace Blockset 6DOF Orbit Propagator · Simscape Electrical/Thermal · 100 Hz Physics Solver
              </p>
            </div>
          </div>

          {/* W59/ISS-33: icon-only close button — no accessible name without one. */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Simulink architecture viewer"
            className="text-mcc-dim hover:text-mcc-text p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Tab Navigation.
            W59/ISS-33: real tab semantics (role=tablist/tab/tabpanel,
            aria-selected, aria-controls) plus Left/Right/Home/End roving.
            The four buttons previously announced as four unrelated buttons
            with no selected state and no link to their content — an operator
            tabbing through could not tell which panel was open, and the arrow
            keys did nothing. */}
        <div
          role="tablist"
          aria-label="Simulink model sections"
          className="bg-mcc-void px-6 border-b border-mcc-line flex flex-wrap gap-2 text-[11px] shrink-0"
          onKeyDown={(e) => {
            const currentIndex = SIMULINK_TABS.findIndex((t) => t.id === activeTab);
            if (currentIndex < 0) return;
            let nextIndex: number | null = null;
            if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % SIMULINK_TABS.length;
            else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + SIMULINK_TABS.length) % SIMULINK_TABS.length;
            else if (e.key === 'Home') nextIndex = 0;
            else if (e.key === 'End') nextIndex = SIMULINK_TABS.length - 1;
            if (nextIndex === null) return;
            e.preventDefault();
            setActiveTab(SIMULINK_TABS[nextIndex].id);
            document.getElementById(`${tabIdBase}-tab-${SIMULINK_TABS[nextIndex].id}`)?.focus();
          }}
        >
          {SIMULINK_TABS.map((tab, i) => {
            const Icon = tab.icon;
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${tabIdBase}-tab-${tab.id}`}
                aria-selected={isSelected}
                aria-controls={`${tabIdBase}-panel-${tab.id}`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center space-x-1.5 px-3.5 py-2.5 border-b-2 font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                  isSelected
                    ? 'border-mcc-accent text-mcc-text bg-mcc-panel2'
                    : 'border-transparent text-mcc-dim hover:text-mcc-text hover:bg-mcc-panel'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {tab.label}
                  {/* W59/ISS-33: "tab N of 4" is what the APG expects when
                      tablist has no accessible name per tab. */}
                  <span className="sr-only">{` (tab ${i + 1} of ${SIMULINK_TABS.length})`}</span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        <div
          role="tabpanel"
          id={`${tabIdBase}-panel-${activeTab}`}
          aria-labelledby={`${tabIdBase}-tab-${activeTab}`}
          tabIndex={0}
          className="flex-1 min-h-0 p-6 overflow-y-auto space-y-4 leading-relaxed text-mcc-dim bg-mcc-void focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent"
        >
          {/* TAB 1: BLOCK DIAGRAM */}
          {activeTab === 'architecture' && (
            <div className="space-y-4">
              <div className="p-4 bg-mcc-panel border border-mcc-line">
                <span className="font-bold text-mcc-info block mb-2.5 text-xs uppercase tracking-wider">
                  Real-Time Simulink Subsystem Hierarchy (100 Hz Loop)
                </span>

                {/* Graphical Block Diagram */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-[11px]">
                  <div className="p-3.5 mcc-inset">
                    <div className="text-mcc-critical font-bold flex items-center space-x-1.5 mb-2">
                      <Activity className="w-3.5 h-3.5" />
                      <span>Orbit & 6DOF Dynamics</span>
                    </div>
                    <ul className="space-y-1 text-mcc-dim text-[10px]">
                      <li>• Two-Body Keplerian + J2 Oblateness</li>
                      <li>• Jacchia-Bowman 2008 Atmospheric Drag</li>
                      <li>• Solar Radiation Pressure (SRP)</li>
                      <li>• Euler Quaternion Kinematics</li>
                    </ul>
                  </div>

                  <div className="p-3.5 mcc-inset">
                    <div className="text-mcc-caution font-bold flex items-center space-x-1.5 mb-2">
                      <Sliders className="w-3.5 h-3.5" />
                      <span>ADCS Actuator Models</span>
                    </div>
                    <ul className="space-y-1 text-mcc-dim text-[10px]">
                      <li>• 4x Reaction Wheel Rotational Dynamics</li>
                      <li>• Coulomb + Viscous Friction Curve</li>
                      <li>• 3-Axis Magnetorquer B-Dot Law</li>
                      <li>• Star Tracker Kalman Filter Estimator</li>
                    </ul>
                  </div>

                  <div className="p-3.5 mcc-inset">
                    <div className="text-mcc-nominal font-bold flex items-center space-x-1.5 mb-2">
                      <Zap className="w-3.5 h-3.5" />
                      <span>Simscape Power & Thermal</span>
                    </div>
                    <ul className="space-y-1 text-mcc-dim text-[10px]">
                      <li>• Port/Stbd Solar Array I-V Curve</li>
                      <li>• Li-Ion 4S Battery Electrochemical</li>
                      <li>• 5-Node Thermal Heat Diffusion</li>
                      <li>• 28V Regulated Distribution Bus</li>
                    </ul>
                  </div>
                </div>
              </div>

              {/* Data Ingest & WebSocket Bridge Flow */}
              <div className="p-4 bg-mcc-panel border border-mcc-line space-y-2">
                <span className="font-bold text-mcc-text block text-xs">
                  Architecture Roadmap: MATLAB Production Server &lt;--&gt; Web Client Transport Bridge
                </span>
                <p className="text-[11px] text-mcc-dim">
                  Roadmap (not built): a MATLAB Production Server bridge would run a 100 Hz solver on AWS Mumbai (ap-south-1), decimated to 10 Hz for binary CCSDS telemetry streaming to the React Three Fiber browser engine. What actually runs in the browser today is the in-browser physics engine (<code className="text-mcc-text">src/sim</code>). The C++17 twin under <code className="text-mcc-text">src/models/twin</code> is a standalone shared library exercised only by its own native harness &#8212; it has no JavaScript consumer &#8212; and it uses a fixed-step explicit Euler integrator at 100 Hz, not ODE4/Runge-Kutta.
                </p>
                <div className="flex items-center space-x-2 text-[10px] text-mcc-info font-bold pt-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-mcc-nominal shrink-0" />
                  <span>Roadmap target (unimplemented): &lt;18ms round-trip over AWS Mumbai Direct Connect / low-latency WebSockets</span>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: SPACECRAFT BUS PARAMETERS */}
          {activeTab === 'parameters' && (
            <div className="space-y-3">
              <span className="font-bold text-mcc-text block text-xs">
                Active Bus Parameter Set (Parameter Swapping Without Recompilation)
              </span>

              <div className="bg-mcc-panel border border-mcc-line overflow-x-auto">
                {/*
                  W60 (SIMU-PARAM): every threshold that has a counterpart in the model is
                  rendered FROM it. Three had drifted, undetectably, because this table had
                  no tests at all:

                    I_RW_motor   "> 0.65 A"    → THRESHOLDS.rw2Current.critAmps (0.85).
                      0.65 is the PRE-FREEZE value the WEB-B23 comment at
                      physicsEngine.ts:23 records as the old drifted figure, and it sat
                      BELOW the engine's real critical tier — so this page understated the
                      severity of the very parameter it leads with.

                    T_battery_cell nominal "20.0 - 25.0 °C" → FOD_THRESHOLDS nominal 15-25.
                      The page claimed a cell was out-of-band from 20 °C when the shared
                      table calls 18 °C nominal, so it flagged healthy cells.

                    T_battery_cell "> 45.0 °C" and V_bus "< 24.5 V" were correct values
                      retyped by hand — now read, so they cannot drift again.

                  The friction (0.050) and comms (20.0 dBm) rows have NO counterpart in
                  FOD_THRESHOLDS or THRESHOLDS and stay literal: the engine has no 0.050
                  friction tier (it ramps mu toward 0.085) and no RF power tier at all, so
                  importing a number that does not exist would be the same error in
                  reverse. FOD_THRESHOLDS asserts its table field-for-field, so neither
                  belongs there.
                */}
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-mcc-panel2 text-mcc-dim border-b border-mcc-line">
                    <tr>
                      <th className="p-3">Subsystem</th>
                      <th className="p-3">Parameter Symbol</th>
                      <th className="p-3">Nominal Value</th>
                      <th className="p-3">Anomalous Threshold</th>
                      <th className="p-3">Physics Block Reference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-mcc-line">
                    <tr>
                      <td className="p-3 font-bold text-mcc-info">ADCS</td>
                      <td className="p-3 text-mcc-text">I_RW_motor (Current)</td>
                      <td className="p-3 text-mcc-text">0.38 - 0.45 A</td>
                      <td className="p-3 text-mcc-critical font-bold">&gt; {THRESHOLDS.rw2Current.critAmps.toFixed(2)} A</td>
                      <td className="p-3 text-mcc-faint">Simscape/Rotational/Friction</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-mcc-info">ADCS</td>
                      <td className="p-3 text-mcc-text">mu_bearing (Friction Coeff)</td>
                      <td className="p-3 text-mcc-text">0.011</td>
                      <td className="p-3 text-mcc-critical font-bold">&gt; 0.050 (Stall)</td>
                      <td className="p-3 text-mcc-faint">Weibull Mechanical Aging Block</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-mcc-nominal">EPS</td>
                      <td className="p-3 text-mcc-text">T_battery_cell (Temp)</td>
                      <td className="p-3 text-mcc-text">{FOD_THRESHOLDS.eps.batteryCell.nominalMinC.toFixed(1)} - {FOD_THRESHOLDS.eps.batteryCell.nominalMaxC.toFixed(1)} °C</td>
                      <td className="p-3 text-mcc-critical font-bold">&gt; {FOD_THRESHOLDS.eps.batteryCell.emergencyTempC.toFixed(1)} °C</td>
                      <td className="p-3 text-mcc-faint">Simscape/Electrical/Battery</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-mcc-nominal">EPS</td>
                      <td className="p-3 text-mcc-text">V_bus (Regulated Bus)</td>
                      <td className="p-3 text-mcc-text">28.0 ± 0.5 V</td>
                      <td className="p-3 text-mcc-critical font-bold">&lt; {FOD_THRESHOLDS.eps.bus.criticalV.toFixed(1)} V (Undervoltage)</td>
                      <td className="p-3 text-mcc-faint">Simscape/Electrical/PDU</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-mcc-caution">Comms</td>
                      <td className="p-3 text-mcc-text">P_tx_sband (RF Power)</td>
                      <td className="p-3 text-mcc-text">30.0 dBm (1.0 W)</td>
                      <td className="p-3 text-mcc-critical font-bold">&lt; 20.0 dBm (Degraded)</td>
                      <td className="p-3 text-mcc-faint">Communications Toolbox/Friis</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: GOVERNING EQUATIONS */}
          {activeTab === 'equations' && (
            <div className="space-y-3.5">
              <div className="p-4 bg-mcc-panel border border-mcc-line space-y-2">
                <span className="font-bold text-mcc-info block text-xs">
                  1. Reaction Wheel Friction & Stagger Torque Equation
                </span>
                <code className="text-mcc-caution font-bold block bg-mcc-caution/15 p-2.5 border border-mcc-caution/40 text-[11px] overflow-x-auto">
                  T_motor = J_rw * d(omega)/dt + mu_viscous * omega + T_coulomb * sgn(omega) + T_anomaly(t)
                </code>
                <p className="text-mcc-dim text-[10px]">
                  Where T_anomaly(t) models the exponential bearing degradation ramp causing motor current I_m = T_motor / K_t to surge.
                </p>
              </div>

              <div className="p-4 bg-mcc-panel border border-mcc-line space-y-2">
                <span className="font-bold text-mcc-nominal block text-xs">
                  2. Li-Ion Electrochemical Thermal Runaway Diffusion
                </span>
                <code className="text-mcc-caution font-bold block bg-mcc-caution/15 p-2.5 border border-mcc-caution/40 text-[11px] overflow-x-auto">
                  m_cell * C_p * dT/dt = I^2 * R_int + Q_exothermic(T) - h_rad * A * (T^4 - T_space^4)
                </code>
                <p className="text-mcc-dim text-[10px]">
                  Models internal cell short-circuit where Q_exothermic triggers Arrhenius-law exponential heat generation unless bypassed via SSR.
                </p>
              </div>
            </div>
          )}

          {/* TAB 4: SIMULINK CODER */}
          {activeTab === 'codegen' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-bold text-mcc-text text-xs">
                  Auto-Generated C++ Standalone Dynamic Library (liborbitdeck_twin.so)
                </span>
                <button
                  type="button"
                  /* W59/ISS-33: window.alert() is a blocking, focus-stealing
                     modal that freezes the whole console main thread. The repo
                     already replaced alert() with showToast everywhere else
                     (utils/toast.ts:1 — "M-4 fix ... replaced synchronous
                     alert() which blocks main thread, inaccessible"); this one
                     call site regressed it. showToast is polite-live and does
                     not interrupt.
                     HONEST-DL (misc-w): the old message also claimed the package
                     was "queued for download" — but NOTHING downloads. There is no
                     .slx file, no generated C++ wrapper, no fetch/Blob/anchor and
                     no server route (grep src/server confirms none); the C++
                     header in this tab is hand-typed JSX, and the architecture
                     prose two tabs over states the twin "has no JavaScript
                     consumer." A button labelled "Download SLX Bundle" must not
                     tell the operator a download is under way when none is. The
                     message now names the package and states there is no artifact
                     to produce in this build. (Button name and the
                     "Simulink Model Export Package" substring are locked by
                     components/w59SmallFolders.test.tsx and are kept.)
                     W62: label corrected to name the unavailable state directly —
                     the old "Download SLX Bundle" label promised an artifact that
                     does not exist; the button is now disabled and the label says
                     so. This supersedes the W59 test lock on the literal name. */
                  disabled
                  aria-disabled="true"
                  title="No SLX artifact is generated in this build — download unavailable"
                  onClick={() => showToast('Simulink Model Export Package: no artifact is generated in this build (the C++ twin is a standalone library with no browser consumer) — nothing to download.', 'info')}
                  className="px-3 py-1 bg-mcc-panel2 text-mcc-faint flex items-center space-x-1 text-[11px] border border-mcc-line font-bold cursor-not-allowed opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>SLX Bundle (unavailable — no artifact in this build)</span>
                </button>
              </div>

              <div className="mcc-inset p-4 font-mono text-[10px] text-mcc-nominal overflow-x-auto space-y-1">
                <div>// OrbitDeck Aerospace Blockset Auto-Generated Model Header</div>
                <div>#include "orbitdeck_twin_model.h"</div>
                <div>#include "simscape_electrical_runtime.h"</div>
                <br />
                <div className="text-mcc-dim">void OrbitDeckTwin_Step(const InputVector* u, StateVector* y) &#123;</div>
                <div className="text-mcc-faint pl-4">// 100 Hz Numerical Integration Step &#8212; fixed-step explicit Euler (NOT ODE4/Runge-Kutta)</div>
                <div className="pl-4">PropagateOrbitalDynamics(u-&gt;dt, &amp;y-&gt;position, &amp;y-&gt;velocity);</div>
                <div className="pl-4">ComputeADCSAttitude(u-&gt;rw_commands, &amp;y-&gt;quaternion, &amp;y-&gt;body_rates);</div>
                <div className="pl-4">EvaluateSimscapeThermalNodes(u-&gt;solar_flux, &amp;y-&gt;thermal_state);</div>
                <div className="pl-4">EncodeCCSDSTelemetryFrame(y, &amp;y-&gt;downlink_packet);</div>
                <div className="text-mcc-dim">&#125;</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
