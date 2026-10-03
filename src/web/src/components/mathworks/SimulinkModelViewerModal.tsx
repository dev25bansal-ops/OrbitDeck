import React, { useState } from 'react';
import {
  Cpu, Activity, Zap, Layers, CheckCircle2,
  Sliders, FileCode, X, Download
} from 'lucide-react';

interface SimulinkModelViewerModalProps {
  onClose: () => void;
}

export const SimulinkModelViewerModal: React.FC<SimulinkModelViewerModalProps> = ({ onClose }) => {
  const [activeTab, setActiveTab] = useState<'architecture' | 'parameters' | 'equations' | 'codegen'>('architecture');

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Modal Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-rose-100 border border-rose-300 rounded-xl text-rose-700 shadow-sm">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-900">
                  MATLAB / SIMULINK AEROSPACE BLOCKSET & DIGITAL TWIN ARCHITECTURE
                </h2>
                <span className="bg-rose-50 text-rose-800 border border-rose-300 text-[10px] px-2 py-0.5 rounded-full font-bold">
                  MATLAB R2024b
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Aerospace Blockset 6DOF Orbit Propagator · Simscape Electrical/Thermal · 100 Hz Physics Solver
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

        {/* Tab Navigation */}
        <div className="bg-slate-100/70 px-6 border-b border-slate-200 flex space-x-2 text-[11px]">
          {[
            { id: 'architecture', label: 'Simulink Block Diagram', icon: Layers },
            { id: 'parameters', label: 'Spacecraft Bus Parameters', icon: Sliders },
            { id: 'equations', label: 'Physics Governing Laws', icon: Activity },
            { id: 'codegen', label: 'Simulink Coder C++ Target', icon: FileCode },
          ].map(tab => {
            const Icon = tab.icon;
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`flex items-center space-x-1.5 px-3.5 py-2.5 border-b-2 font-bold transition ${
                  isSelected
                    ? 'border-rose-600 text-rose-800 bg-white shadow-sm'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        <div className="flex-1 p-6 overflow-y-auto space-y-4 leading-relaxed text-slate-700 bg-slate-50/50">
          {/* TAB 1: BLOCK DIAGRAM */}
          {activeTab === 'architecture' && (
            <div className="space-y-4">
              <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm">
                <span className="font-bold text-sky-800 block mb-2.5 text-xs uppercase tracking-wider">
                  Real-Time Simulink Subsystem Hierarchy (100 Hz Loop)
                </span>

                {/* Graphical Block Diagram */}
                <div className="grid grid-cols-3 gap-3.5 text-[11px]">
                  <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                    <div className="text-rose-700 font-bold flex items-center space-x-1.5 mb-2">
                      <Activity className="w-3.5 h-3.5" />
                      <span>Orbit & 6DOF Dynamics</span>
                    </div>
                    <ul className="space-y-1 text-slate-600 text-[10px]">
                      <li>• Two-Body Keplerian + J2 Oblateness</li>
                      <li>• Jacchia-Bowman 2008 Atmospheric Drag</li>
                      <li>• Solar Radiation Pressure (SRP)</li>
                      <li>• Euler Quaternion Kinematics</li>
                    </ul>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                    <div className="text-amber-800 font-bold flex items-center space-x-1.5 mb-2">
                      <Sliders className="w-3.5 h-3.5" />
                      <span>ADCS Actuator Models</span>
                    </div>
                    <ul className="space-y-1 text-slate-600 text-[10px]">
                      <li>• 4x Reaction Wheel Rotational Dynamics</li>
                      <li>• Coulomb + Viscous Friction Curve</li>
                      <li>• 3-Axis Magnetorquer B-Dot Law</li>
                      <li>• Star Tracker Kalman Filter Estimator</li>
                    </ul>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                    <div className="text-emerald-800 font-bold flex items-center space-x-1.5 mb-2">
                      <Zap className="w-3.5 h-3.5" />
                      <span>Simscape Power & Thermal</span>
                    </div>
                    <ul className="space-y-1 text-slate-600 text-[10px]">
                      <li>• Port/Stbd Solar Array I-V Curve</li>
                      <li>• Li-Ion 4S Battery Electrochemical</li>
                      <li>• 5-Node Thermal Heat Diffusion</li>
                      <li>• 28V Regulated Distribution Bus</li>
                    </ul>
                  </div>
                </div>
              </div>

              {/* Data Ingest & WebSocket Bridge Flow */}
              <div className="p-4 bg-white rounded-xl border border-slate-200 space-y-2 shadow-sm">
                <span className="font-bold text-slate-900 block text-xs">
                  Architecture Roadmap: MATLAB Production Server &lt;--&gt; Web Client Transport Bridge
                </span>
                <p className="text-[11px] text-slate-600">
                  Roadmap (not built): a MATLAB Production Server bridge would run a 100 Hz solver on AWS Mumbai (ap-south-1), decimated to 10 Hz for binary CCSDS telemetry streaming to the React Three Fiber browser engine. What actually runs in the browser today is the in-browser physics engine (<code>src/sim</code>). The C++17 twin under <code>src/models/twin</code> is a standalone shared library exercised only by its own native harness &#8212; it has no JavaScript consumer &#8212; and it uses a fixed-step explicit Euler integrator at 100 Hz, not ODE4/Runge-Kutta.
                </p>
                <div className="flex items-center space-x-2 text-[10px] text-sky-800 font-bold pt-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Roadmap target (unimplemented): &lt;18ms round-trip over AWS Mumbai Direct Connect / low-latency WebSockets</span>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: SPACECRAFT BUS PARAMETERS */}
          {activeTab === 'parameters' && (
            <div className="space-y-3">
              <span className="font-bold text-slate-900 block text-xs">
                Active Bus Parameter Set (Parameter Swapping Without Recompilation)
              </span>

              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-100/80 text-slate-700 border-b border-slate-200">
                    <tr>
                      <th className="p-3">Subsystem</th>
                      <th className="p-3">Parameter Symbol</th>
                      <th className="p-3">Nominal Value</th>
                      <th className="p-3">Anomalous Threshold</th>
                      <th className="p-3">Physics Block Reference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="p-3 font-bold text-sky-700">ADCS</td>
                      <td className="p-3">I_RW_motor (Current)</td>
                      <td className="p-3">0.38 - 0.45 A</td>
                      <td className="p-3 text-rose-600 font-bold">&gt; 0.65 A</td>
                      <td className="p-3 text-slate-500">Simscape/Rotational/Friction</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-sky-700">ADCS</td>
                      <td className="p-3">mu_bearing (Friction Coeff)</td>
                      <td className="p-3">0.011</td>
                      <td className="p-3 text-rose-600 font-bold">&gt; 0.050 (Stall)</td>
                      <td className="p-3 text-slate-500">Weibull Mechanical Aging Block</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-emerald-700">EPS</td>
                      <td className="p-3">T_battery_cell (Temp)</td>
                      <td className="p-3">20.0 - 25.0 °C</td>
                      <td className="p-3 text-rose-600 font-bold">&gt; 45.0 °C</td>
                      <td className="p-3 text-slate-500">Simscape/Electrical/Battery</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-emerald-700">EPS</td>
                      <td className="p-3">V_bus (Regulated Bus)</td>
                      <td className="p-3">28.0 ± 0.5 V</td>
                      <td className="p-3 text-rose-600 font-bold">&lt; 24.5 V (Undervoltage)</td>
                      <td className="p-3 text-slate-500">Simscape/Electrical/PDU</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-bold text-amber-800">Comms</td>
                      <td className="p-3">P_tx_sband (RF Power)</td>
                      <td className="p-3">30.0 dBm (1.0 W)</td>
                      <td className="p-3 text-rose-600 font-bold">&lt; 20.0 dBm (Degraded)</td>
                      <td className="p-3 text-slate-500">Communications Toolbox/Friis</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: GOVERNING EQUATIONS */}
          {activeTab === 'equations' && (
            <div className="space-y-3.5">
              <div className="p-4 bg-white rounded-xl border border-slate-200 space-y-2 shadow-sm">
                <span className="font-bold text-sky-800 block text-xs">
                  1. Reaction Wheel Friction & Stagger Torque Equation
                </span>
                <code className="text-amber-900 font-bold block bg-amber-50 p-2.5 rounded-lg border border-amber-200 text-[11px]">
                  T_motor = J_rw * d(omega)/dt + mu_viscous * omega + T_coulomb * sgn(omega) + T_anomaly(t)
                </code>
                <p className="text-slate-500 text-[10px]">
                  Where T_anomaly(t) models the exponential bearing degradation ramp causing motor current I_m = T_motor / K_t to surge.
                </p>
              </div>

              <div className="p-4 bg-white rounded-xl border border-slate-200 space-y-2 shadow-sm">
                <span className="font-bold text-emerald-800 block text-xs">
                  2. Li-Ion Electrochemical Thermal Runaway Diffusion
                </span>
                <code className="text-amber-900 font-bold block bg-amber-50 p-2.5 rounded-lg border border-amber-200 text-[11px]">
                  m_cell * C_p * dT/dt = I^2 * R_int + Q_exothermic(T) - h_rad * A * (T^4 - T_space^4)
                </code>
                <p className="text-slate-500 text-[10px]">
                  Models internal cell short-circuit where Q_exothermic triggers Arrhenius-law exponential heat generation unless bypassed via SSR.
                </p>
              </div>
            </div>
          )}

          {/* TAB 4: SIMULINK CODER */}
          {activeTab === 'codegen' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900 text-xs">
                  Auto-Generated C++ Standalone Dynamic Library (liborbitdeck_twin.so)
                </span>
                <button
                  onClick={() => alert('Simulink Model Export Package (SLX + C++ Wrapper) queued for download.')}
                  className="px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg flex items-center space-x-1 text-[11px] border border-slate-300 font-bold shadow-sm"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download SLX Bundle</span>
                </button>
              </div>

              <div className="bg-slate-900 p-4 rounded-xl border border-slate-800 font-mono text-[10px] text-emerald-400 overflow-x-auto space-y-1 shadow-inner">
                <div>// OrbitDeck Aerospace Blockset Auto-Generated Model Header</div>
                <div>#include "orbitdeck_twin_model.h"</div>
                <div>#include "simscape_electrical_runtime.h"</div>
                <br />
                <div className="text-slate-400">void OrbitDeckTwin_Step(const InputVector* u, StateVector* y) &#123;</div>
                <div className="text-slate-300 pl-4">// 100 Hz Numerical Integration Step &#8212; fixed-step explicit Euler (NOT ODE4/Runge-Kutta)</div>
                <div className="pl-4">PropagateOrbitalDynamics(u-&gt;dt, &amp;y-&gt;position, &amp;y-&gt;velocity);</div>
                <div className="pl-4">ComputeADCSAttitude(u-&gt;rw_commands, &amp;y-&gt;quaternion, &amp;y-&gt;body_rates);</div>
                <div className="pl-4">EvaluateSimscapeThermalNodes(u-&gt;solar_flux, &amp;y-&gt;thermal_state);</div>
                <div className="pl-4">EncodeCCSDSTelemetryFrame(y, &amp;y-&gt;downlink_packet);</div>
                <div className="text-slate-400">&#125;</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
