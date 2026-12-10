import React, { useId, useState } from 'react';
import {
  Cpu, Activity, Zap, Layers,
  Sliders, FileCode, X, Download
} from 'lucide-react';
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

  return (
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="od-dialog-surface max-w-5xl w-full min-w-0 h-[88dvh] flex flex-col overflow-hidden text-[13px]">
        <header className="od-dialog-header flex items-start justify-between gap-3 px-4 sm:px-6 py-4 shrink-0">
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-medium text-mcc-dim">
              <Cpu className="size-4 shrink-0" aria-hidden="true" /> MATLAB R2024b reference
            </p>
            <h2 className="mt-1 text-xl sm:text-2xl font-semibold leading-tight text-mcc-text">
              Simulink &amp; digital twin architecture
            </h2>
            <p className="mt-1 text-mcc-dim">Aerospace Blockset, Simscape Electrical and Thermal, and the 100 Hz physics model.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Simulink architecture viewer" className="od-icon-button shrink-0">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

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
          className="bg-mcc-panel px-4 sm:px-6 py-1 border-b border-mcc-line grid grid-cols-2 md:grid-cols-4 gap-x-2 gap-y-1 shrink-0"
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
                className="mcc-tab min-w-0 flex items-center gap-2 px-2 py-2.5 text-left font-semibold leading-snug before:hidden after:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent"
              >
                <Icon className="size-4 shrink-0 hidden sm:block" aria-hidden="true" />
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
          className="flex-1 min-h-0 p-4 sm:p-6 overflow-y-auto space-y-4 leading-relaxed text-mcc-dim bg-mcc-void focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent"
        >
          {/* TAB 1: BLOCK DIAGRAM */}
          {activeTab === 'architecture' && (
            <div className="space-y-6">
              <section>
                <h3 className="font-semibold text-mcc-text mb-3 text-lg">Simulink subsystem hierarchy <span className="font-mono text-xs text-mcc-dim">100 Hz loop</span></h3>

                {/* Graphical Block Diagram */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                  <div className="p-4 mcc-panel min-w-0">
                    <div className="text-mcc-text font-semibold flex items-center gap-2 mb-2">
                      <Activity className="w-3.5 h-3.5" />
                      <span>Orbit & 6DOF Dynamics</span>
                    </div>
                    <ul className="space-y-1 list-disc pl-4 text-mcc-dim">
                      <li>Two-Body Keplerian + J2 Oblateness</li>
                      <li>Jacchia-Bowman 2008 Atmospheric Drag</li>
                      <li>Solar Radiation Pressure (SRP)</li>
                      <li>Euler Quaternion Kinematics</li>
                    </ul>
                  </div>

                  <div className="p-4 mcc-panel min-w-0">
                    <div className="text-mcc-text font-semibold flex items-center gap-2 mb-2">
                      <Sliders className="w-3.5 h-3.5" />
                      <span>ADCS Actuator Models</span>
                    </div>
                    <ul className="space-y-1 list-disc pl-4 text-mcc-dim">
                      <li>4x Reaction Wheel Rotational Dynamics</li>
                      <li>Coulomb + Viscous Friction Curve</li>
                      <li>3-Axis Magnetorquer B-Dot Law</li>
                      <li>Star Tracker Kalman Filter Estimator</li>
                    </ul>
                  </div>

                  <div className="p-4 mcc-panel min-w-0">
                    <div className="text-mcc-text font-semibold flex items-center gap-2 mb-2">
                      <Zap className="w-3.5 h-3.5" />
                      <span>Simscape Power & Thermal</span>
                    </div>
                    <ul className="space-y-1 list-disc pl-4 text-mcc-dim">
                      <li>Port/Stbd Solar Array I-V Curve</li>
                      <li>Li-Ion 4S Battery Electrochemical</li>
                      <li>5-Node Thermal Heat Diffusion</li>
                      <li>28V Regulated Distribution Bus</li>
                    </ul>
                  </div>
                </div>
              </section>

              {/* Data Ingest & WebSocket Bridge Flow */}
              <section className="space-y-3">
                <h3 className="font-semibold text-mcc-text text-lg">Runtime and roadmap</h3>
                <div className="mcc-panel grid divide-y divide-mcc-line md:grid-cols-2 md:divide-y-0 md:divide-x">
                  <div className="min-w-0 p-4 sm:p-5 space-y-2">
                    <h4 className="font-semibold text-base text-mcc-text">Current implementation</h4>
                    <p>OrbitDeck uses the in-browser physics engine (<code className="text-mcc-text">src/sim</code>).</p>
                    <p>The C++17 twin (<code className="text-mcc-text">src/models/twin</code>) runs only in its native harness and has no JavaScript consumer. It uses fixed-step explicit Euler at 100 Hz, not ODE4/Runge-Kutta.</p>
                  </div>
                  <div className="min-w-0 p-4 sm:p-5 space-y-2">
                    <h4 className="font-semibold text-base text-mcc-text">Roadmap (not built)</h4>
                    <p>A MATLAB Production Server bridge would run a 100 Hz solver on AWS Mumbai (ap-south-1) and stream binary CCSDS telemetry at 10 Hz to the React Three Fiber browser engine.</p>
                    <p><strong className="text-mcc-text">Roadmap target (unimplemented):</strong> &lt;18 ms round-trip over AWS Mumbai Direct Connect / low-latency WebSockets.</p>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 2: SPACECRAFT BUS PARAMETERS */}
          {activeTab === 'parameters' && (
            <div className="space-y-3">
              <h3 className="font-semibold text-mcc-text text-lg">Active Bus Parameter Set (Parameter Swapping Without Recompilation)</h3>
              <div role="region" aria-label="Bus parameter thresholds table" tabIndex={0} className="mcc-panel max-w-full overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent">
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
                <table className="min-w-[42rem] w-full text-left">
                  <thead className="bg-mcc-panel2 text-mcc-dim border-b border-mcc-line">
                    <tr>
                      <th scope="col" className="p-3">Subsystem</th>
                      <th scope="col" className="p-3">Parameter Symbol</th>
                      <th scope="col" className="p-3">Nominal Value</th>
                      <th scope="col" className="p-3">Anomalous Threshold</th>
                      <th scope="col" className="p-3">Physics Block Reference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-mcc-line">
                    <tr>
                      <td className="p-3 font-semibold text-mcc-text">ADCS</td>
                      <td className="p-3 text-mcc-text">I_RW_motor (Current)</td>
                      <td className="p-3 text-mcc-text">{FOD_THRESHOLDS.adcs.rwCurrent.nominalMinAmps.toFixed(2)} - {FOD_THRESHOLDS.adcs.rwCurrent.nominalMaxAmps.toFixed(2)} A</td>
                      <td className="p-3 text-mcc-critical font-bold">&gt; {THRESHOLDS.rw2Current.critAmps.toFixed(2)} A</td>
                      <td className="p-3 text-mcc-faint">Simscape/Rotational/Friction</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-semibold text-mcc-text">ADCS</td>
                      <td className="p-3 text-mcc-text">mu_bearing (Friction Coeff)</td>
                      <td className="p-3 text-mcc-text">0.011</td>
                      <td className="p-3 text-mcc-critical font-bold">&gt; 0.050 (Stall)</td>
                      <td className="p-3 text-mcc-faint">Weibull Mechanical Aging Block</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-semibold text-mcc-text">EPS</td>
                      <td className="p-3 text-mcc-text">T_battery_cell (Temp)</td>
                      <td className="p-3 text-mcc-text">{FOD_THRESHOLDS.eps.batteryCell.nominalMinC.toFixed(1)} - {FOD_THRESHOLDS.eps.batteryCell.nominalMaxC.toFixed(1)} °C</td>
                      <td className="p-3 text-mcc-critical font-bold">&gt; {FOD_THRESHOLDS.eps.batteryCell.emergencyTempC.toFixed(1)} °C</td>
                      <td className="p-3 text-mcc-faint">Simscape/Electrical/Battery</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-semibold text-mcc-text">EPS</td>
                      <td className="p-3 text-mcc-text">V_bus (Regulated Bus)</td>
                      <td className="p-3 text-mcc-text">28.0 ± 0.5 V</td>
                      <td className="p-3 text-mcc-critical font-bold">&lt; {FOD_THRESHOLDS.eps.bus.criticalV.toFixed(1)} V (Undervoltage)</td>
                      <td className="p-3 text-mcc-faint">Simscape/Electrical/PDU</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-semibold text-mcc-text">Comms</td>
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
            <div className="space-y-4">
              <h3 className="font-semibold text-mcc-text text-lg">Governing equations</h3>
              <div className="mcc-panel min-w-0 p-4 sm:p-5 space-y-3">
                <h4 className="font-semibold text-mcc-text text-base">
                  1. Reaction Wheel Friction & Stagger Torque Equation
                </h4>
                <code className="mcc-inset block p-3 text-xs text-mcc-text [overflow-wrap:anywhere]">
                  T_motor = J_rw * d(omega)/dt + mu_viscous * omega + T_coulomb * sgn(omega) + T_anomaly(t)
                </code>
                <p className="max-w-prose text-mcc-dim">
                  Where T_anomaly(t) models the exponential bearing degradation ramp causing motor current I_m = T_motor / K_t to surge.
                </p>
              </div>

              <div className="mcc-panel min-w-0 p-4 sm:p-5 space-y-3">
                <h4 className="font-semibold text-mcc-text text-base">
                  2. Li-Ion Electrochemical Thermal Runaway Diffusion
                </h4>
                <code className="mcc-inset block p-3 text-xs text-mcc-text [overflow-wrap:anywhere]">
                  m_cell * C_p * dT/dt = I^2 * R_int + Q_exothermic(T) - h_rad * A * (T^4 - T_space^4)
                </code>
                <p className="max-w-prose text-mcc-dim">
                  Models internal cell short-circuit where Q_exothermic triggers Arrhenius-law exponential heat generation unless bypassed via SSR.
                </p>
              </div>
            </div>
          )}

          {/* TAB 4: SIMULINK CODER */}
          {activeTab === 'codegen' && (
            <div className="space-y-3">
              <div className="flex items-start justify-between flex-wrap gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-mcc-text text-lg">Standalone C++ library</h3>
                  <p className="font-mono text-xs text-mcc-dim">liborbitdeck_twin.so</p>
                </div>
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
                  className="od-control max-w-full text-left"
                >
                  <Download className="size-4 shrink-0" aria-hidden="true" />
                  <span>SLX Bundle (unavailable — no artifact in this build)</span>
                </button>
              </div>

              <section className="mcc-panel overflow-hidden">
                <h4 className="mcc-tile-head px-4 py-3 font-semibold text-mcc-text">Illustrative C++ model header</h4>
                <div className="p-4 font-mono text-xs text-mcc-text [overflow-wrap:anywhere] space-y-1">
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
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
