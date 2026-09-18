import React, { useState, useEffect, useRef } from 'react';
import { SatelliteState, AlarmItem, SubsystemType } from '../../types/satellite';
import {
  Activity, Zap, Flame, Radio, ShieldAlert, Terminal, CheckCircle2,
  AlertOctagon, Volume2, VolumeX, Send, Rocket
} from 'lucide-react';
import { audioManager } from '../../utils/audioManager';
import { ReactionWheelSparkline } from './ReactionWheelSparkline';
import type { ChartPoint } from './ReactionWheelChart';

// PERF-01 (2026-09-13): recharts used to be imported statically here, dragging
// the whole charts-* vendor chunk (~400 KB min) onto the critical path via
// WorkspaceGrid → App. The chart subtree is now a separate module loaded with
// React.lazy (same pattern as WorkspaceGrid's 3D viewer lazy boundary); while
// it streams in, the ADCS tab renders the dependency-free SVG sparkline —
// same box, same rolling window, no layout shift.
const ReactionWheelChart = React.lazy(() =>
  import('./ReactionWheelChart').then(m => ({ default: m.ReactionWheelChart }))
);

interface TelemetryDashboardProps {
  state: SatelliteState;
  alarms: AlarmItem[];
  onAcknowledgeAlarm: (id: string) => void;
  // ENH-03: worker RPC — command execution is async.
  onExecuteCommand: (cmd: string, params?: Record<string, any>) => Promise<{ success: boolean; message: string }>;
}

interface TelemetryPoint extends ChartPoint {
  rw2_temp: number;
  bat_soc: number;
  pitch_rate: number;
  bus_v: number;
  tank_pressure: number;
}

export const TelemetryDashboard: React.FC<TelemetryDashboardProps> = ({
  state,
  alarms,
  onAcknowledgeAlarm,
  onExecuteCommand,
}) => {
  const [activeTab, setActiveTab] = useState<SubsystemType>('adcs');
  const [history, setHistory] = useState<TelemetryPoint[]>([]);
  // L-8 fix: subscribe to the audio manager instead of mirroring it locally — App.tsx
  // and this dashboard now read the same boolean, so the header icon and the
  // dashboard speaker can no longer drift out of sync.
  const [soundMuted, setSoundMuted] = useState(audioManager.getIsMuted());
  useEffect(() => audioManager.subscribe(setSoundMuted), []);
  const [commandInput, setCommandInput] = useState('');
  const [commandLogs, setCommandLogs] = useState<{ time: string; text: string; success: boolean }[]>([
    { time: 'T-00:02:15', text: 'CCSDS TM/TC SYNC OK — 100 Hz PHYSICS / 10 Hz TELEMETRY', success: true },
    { time: 'T-00:01:40', text: 'DOWNLINK CARRIER LOCKED (2.048 Mbps) — ISTRAC GS-1', success: true },
  ]);

  // Telemetry History Accumulator for Real-Time Charts — M-3 fix: throttle 10Hz → 1Hz
  // Before: useEffect([state]) pushed on every 10Hz state update → child double-renders 10×/s (300 allocs/min)
  // After: sample only when floor(missionTimeSeconds) advances or on active alarm (preserves FDIR fidelity)
  const lastSampleSecondRef = useRef<number>(-1);
  // oxlint-disable-next-line react(set-state-in-effect)
  useEffect(() => {
    const curSec = Math.floor(state.missionTimeSeconds);
    const hasAlarm = state.activeAlarmsCount > 0;
    const shouldSample = hasAlarm || curSec !== lastSampleSecondRef.current;
    if (!shouldSample) return;
    lastSampleSecondRef.current = curSec;

    const rw1 = state.reactionWheels.find((w) => w.id === 1)?.currentDrawAmps || 0;
    const rw2 = state.reactionWheels.find((w) => w.id === 2)?.currentDrawAmps || 0;
    const rw3 = state.reactionWheels.find((w) => w.id === 3)?.currentDrawAmps || 0;
    const rw2Temp = state.reactionWheels.find((w) => w.id === 2)?.temperatureC || 0;

    const newPt: TelemetryPoint = {
      time: new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      rw1_amps: parseFloat(rw1.toFixed(3)),
      rw2_amps: parseFloat(rw2.toFixed(3)),
      rw3_amps: parseFloat(rw3.toFixed(3)),
      rw2_temp: parseFloat(rw2Temp.toFixed(1)),
      bat_soc: parseFloat(state.battery.stateOfChargePct.toFixed(1)),
      pitch_rate: parseFloat(state.attitude.ratesDegS[1].toFixed(4)),
      bus_v: parseFloat(state.battery.busVoltageV.toFixed(2)),
      tank_pressure: parseFloat(state.propulsion.tankPressureBar.toFixed(1)),
    };

    setHistory((prev) => {
      const next = [...prev, newPt];
      if (next.length > 30) next.shift();
      return next;
    });
  }, [state]);

  const toggleSound = () => {
    // L-8 fix: drive the audio manager directly; the subscription installed above
    // updates soundMuted so this dashboard's speaker icon re-renders in sync with
    // the header icon.
    audioManager.toggle();
  };

  const handleSendCommand = async (cmdToRun?: string) => {
    const cmd = (cmdToRun || commandInput).trim();
    if (!cmd) return;

    const res = await onExecuteCommand(cmd);
    const nowStr = new Date().toLocaleTimeString('en-US', { hour12: false });
    setCommandLogs(prev => [
      { time: nowStr, text: `> ${cmd} -> ${res.message}`, success: res.success },
      ...prev.slice(0, 15)
    ]);
    if (!cmdToRun) setCommandInput('');
  };

  return (
    <div className="flex flex-col h-full bg-white border border-slate-300 rounded-xl overflow-hidden shadow-lg">
      {/* Top Alarm Annunciator Banner */}
      <div className="bg-slate-50 px-3.5 py-2.5 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center space-x-2 overflow-x-auto">
          <span className="text-[11px] font-mono font-extrabold text-slate-600 uppercase tracking-wider flex items-center space-x-1">
            <ShieldAlert className="w-3.5 h-3.5 text-sky-600" />
            <span>ANNUNCIATOR:</span>
          </span>

          {alarms.length === 0 ? (
            <span className="text-xs font-mono text-emerald-700 font-bold flex items-center space-x-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>ALL SUBSYSTEMS NOMINAL (GREEN)</span>
            </span>
          ) : (
            alarms.slice(0, 2).map(alarm => (
              <div
                key={alarm.id}
                onClick={() => onAcknowledgeAlarm(alarm.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono flex items-center space-x-2 cursor-pointer transition shadow-sm ${
                  alarm.severity === 'emergency' || alarm.severity === 'critical'
                    ? 'bg-rose-100 border border-rose-400 text-rose-900 animate-pulse'
                    : 'bg-amber-100 border border-amber-400 text-amber-900'
                } ${alarm.acknowledged ? 'opacity-60 ring-1 ring-slate-400' : 'ring-2 ring-rose-500 font-bold'}`}
              >
                <AlertOctagon className="w-3.5 h-3.5 text-rose-600" />
                <span className="font-extrabold">[{alarm.subsystem.toUpperCase()}]</span>
                <span className="truncate max-w-[200px]">{alarm.title}</span>
                {!alarm.acknowledged && (
                  <span className="bg-rose-600 hover:bg-rose-700 text-white text-[10px] px-1.5 py-0.5 rounded font-bold uppercase">
                    ACK
                  </span>
                )}
              </div>
            ))
          )}
        </div>

        <button
          onClick={toggleSound}
          className="text-slate-500 hover:text-slate-800 p-1 text-xs"
          title={soundMuted ? 'Unmute Audio Cues' : 'Mute Audio Cues'}
        >
          {!soundMuted ? <Volume2 className="w-4 h-4 text-sky-600" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
        </button>
      </div>

      {/* Subsystem Navigation Tabs */}
      <div className="flex border-b border-slate-200 bg-slate-100/70 px-2 pt-1.5 text-xs font-mono overflow-x-auto">
        {[
          { id: 'adcs', label: 'ADCS Attitude', icon: Activity },
          { id: 'eps', label: 'EPS Power', icon: Zap },
          { id: 'thermal', label: 'Thermal Nodes', icon: Flame },
          { id: 'comms', label: 'RF Telemetry', icon: Radio },
          { id: 'propulsion', label: 'Propulsion RCS', icon: Rocket },
        ].map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as SubsystemType)}
              className={`flex items-center space-x-1.5 px-3 py-2 font-bold rounded-t-lg transition border-t-2 shrink-0 ${
                isActive
                  ? 'bg-white text-sky-700 border-sky-600 shadow-sm'
                  : 'text-slate-500 border-transparent hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Panel Content */}
      <div className="flex-1 p-3.5 overflow-y-auto space-y-3 bg-slate-50/50">
        {/* TAB 1: ADCS */}
        {activeTab === 'adcs' && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-2.5 text-xs font-mono">
              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">ATTITUDE MODE</div>
                <div className="text-sm font-extrabold text-sky-700 mt-0.5">{state.attitude.mode}</div>
                <div className="text-[10px] text-slate-400 mt-1">Rates: {state.attitude.ratesDegS.map(r => r.toFixed(3)).join(', ')} °/s</div>
              </div>

              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">RW-2 MOTOR CURRENT</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  state.reactionWheels[1]?.currentDrawAmps > 0.6 ? 'text-rose-600 animate-pulse' : 'text-emerald-700'
                }`}>
                  {state.reactionWheels[1]?.currentDrawAmps.toFixed(3)} A
                </div>
                <div className="text-[10px] text-slate-400 mt-1">Threshold: &lt; 0.50 A</div>
              </div>

              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">RW-2 TEMPERATURE</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  state.reactionWheels[1]?.temperatureC > 35 ? 'text-rose-600' : 'text-emerald-700'
                }`}>
                  {state.reactionWheels[1]?.temperatureC.toFixed(1)} °C
                </div>
                <div className="text-[10px] text-slate-400 mt-1">Bearing Friction Bay</div>
              </div>

              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">STAR TRACKER #1</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  state.starTrackers[0]?.locked ? 'text-emerald-700' : 'text-rose-600 animate-pulse'
                }`}>
                  {state.starTrackers[0]?.locked ? `LOCKED (${state.starTrackers[0].trackedStars}★)` : 'LOCK LOST'}
                </div>
                <div className="text-[10px] text-slate-400 mt-1">ST-2: {state.starTrackers[1]?.locked ? 'Online' : 'Off'}</div>
              </div>
            </div>

            {/* Real-time Reaction Wheels Strip Chart — PERF-01: lazily-loaded
                recharts subtree; the sparkline fallback keeps the panel live
                (same box size, same rolling window) until the chunk arrives. */}
            <React.Suspense fallback={<ReactionWheelSparkline history={history} />}>
              <ReactionWheelChart history={history} />
            </React.Suspense>
          </div>
        )}

        {/* TAB 2: EPS POWER */}
        {activeTab === 'eps' && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-2.5 text-xs font-mono">
              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">BUS VOLTAGE</div>
                <div className="text-sm font-extrabold text-sky-700 mt-0.5">{state.battery.busVoltageV.toFixed(2)} V</div>
                <div className="text-[10px] text-slate-400 mt-1">28V Regulated Bus</div>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">BATTERY STATE OF CHARGE</div>
                <div className="text-sm font-extrabold text-emerald-700 mt-0.5">{state.battery.stateOfChargePct.toFixed(1)}%</div>
                <div className="text-[10px] text-slate-400 mt-1">Li-Ion 4S Pack</div>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">SOLAR GENERATION</div>
                <div className="text-sm font-extrabold text-amber-700 mt-0.5">
                  {(state.solarArrays[0].powerWatts + state.solarArrays[1].powerWatts).toFixed(1)} W
                </div>
                <div className="text-[10px] text-slate-400 mt-1">Port + Starboard</div>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-sm">
                <div className="text-slate-500 text-[10px] font-bold">CELL #2 TEMPERATURE</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  state.battery.cells[1]?.temperatureC > 40 ? 'text-rose-600 animate-pulse' : 'text-emerald-700'
                }`}>
                  {state.battery.cells[1]?.temperatureC.toFixed(1)} °C
                </div>
                <div className="text-[10px] text-slate-400 mt-1">Limit: 45°C</div>
              </div>
            </div>

            {/* Battery Cells Matrix */}
            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
              <span className="text-xs font-mono font-bold text-slate-800 mb-2 block">BATTERY CELL HEALTH & VOLTAGE DISTRIBUTION</span>
              <div className="grid grid-cols-4 gap-2">
                {state.battery.cells.map(cell => (
                  <div key={cell.id} className={`p-2.5 rounded-lg border text-xs font-mono ${
                    cell.status === 'critical' ? 'bg-rose-50 border-rose-300 text-rose-900' :
                    cell.status === 'offline' ? 'bg-slate-100 border-slate-200 text-slate-400' :
                    'bg-slate-50 border-slate-200 text-slate-800'
                  }`}>
                    <div className="font-bold flex items-center justify-between">
                      <span>Cell #{cell.id}</span>
                      <span className={`text-[10px] uppercase font-extrabold ${cell.status === 'nominal' ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {cell.status}
                      </span>
                    </div>
                    <div className="text-slate-600 text-[11px] mt-1">{cell.voltageV.toFixed(2)} V | {cell.temperatureC.toFixed(1)}°C</div>
                    <div className="text-slate-500 text-[11px]">{cell.currentDrawAmps.toFixed(2)} A Draw</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: THERMAL */}
        {activeTab === 'thermal' && (
          <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm space-y-2 text-xs font-mono">
            <span className="font-bold text-slate-800 block">SATELLITE THERMAL NODAL NETWORK</span>
            <div className="space-y-1.5">
              {state.thermalNodes.map(node => (
                <div key={node.id} className="flex items-center justify-between p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                  <div>
                    <span className="text-sky-700 font-extrabold">{node.id}</span> — <span className="text-slate-700 font-semibold">{node.name}</span>
                  </div>
                  <div className="flex items-center space-x-3">
                    <span className={`font-bold ${node.temperatureC > node.maxTempLimitC ? 'text-rose-600' : 'text-emerald-700'}`}>
                      {node.temperatureC.toFixed(1)} °C
                    </span>
                    <span className="text-slate-400 text-[10px]">[{node.minTempLimitC}°C / {node.maxTempLimitC}°C]</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: COMMS */}
        {activeTab === 'comms' && (
          <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm text-xs font-mono space-y-2">
            <span className="font-bold text-slate-800 block">S-BAND LINK BUDGET & DOWNLINK TELEMETRY</span>
            <div className="grid grid-cols-3 gap-2.5">
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500 text-[10px] font-bold">CARRIER FREQUENCY</div>
                <div className="text-sky-700 font-extrabold text-sm mt-0.5">{state.rf.frequencyMhz} MHz</div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500 text-[10px] font-bold">SIGNAL-TO-NOISE (SNR)</div>
                <div className="text-emerald-700 font-extrabold text-sm mt-0.5">{state.rf.snrDb.toFixed(1)} dB</div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500 text-[10px] font-bold">BIT ERROR RATE (BER)</div>
                <div className="text-slate-800 font-extrabold text-sm mt-0.5">{state.rf.bitErrorRate.toExponential(1)}</div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: PROPULSION */}
        {activeTab === 'propulsion' && (
          <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm text-xs font-mono space-y-3">
            <span className="font-bold text-slate-800 block">COLD-GAS RCS PROPULSION TELEMETRY</span>
            <div className="grid grid-cols-3 gap-2.5">
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500 text-[10px] font-bold">TANK PRESSURE</div>
                <div className="text-sky-700 font-extrabold text-sm mt-0.5">{state.propulsion.tankPressureBar.toFixed(1)} Bar</div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500 text-[10px] font-bold">PROPELLANT REMAINING</div>
                <div className="text-emerald-700 font-extrabold text-sm mt-0.5">{state.propulsion.propellantMassKg.toFixed(2)} kg</div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
                <div className="text-slate-500 text-[10px] font-bold">CHAMBER TEMP</div>
                <div className="text-slate-800 font-extrabold text-sm mt-0.5">{state.propulsion.chamberTempC.toFixed(1)} °C</div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-200">
              <span className="text-[10px] text-slate-500">Valve State: <strong className="text-slate-800">{state.propulsion.valveState}</strong></span>
              <button
                onClick={() => handleSendCommand('PROPULSION_PURGE_VALVE')}
                className="px-2.5 py-1 bg-slate-100 hover:bg-sky-50 text-sky-700 rounded-lg border border-slate-300 transition text-xs font-bold"
              >
                Purge RCS Manifold
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Command Uplink Console */}
      <div className="bg-slate-50 p-3 border-t border-slate-200">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-mono font-bold text-slate-600 flex items-center space-x-1">
            <Terminal className="w-3 h-3 text-sky-600" />
            <span>COMMAND UPLINK TERMINAL</span>
          </span>
          <div className="flex items-center space-x-1.5 text-[10px] font-mono">
            <button
              onClick={() => handleSendCommand('ADCS_SWITCH_WHEEL_SPARE')}
              className="bg-white hover:bg-sky-50 text-sky-700 px-2 py-0.5 rounded-md border border-slate-300 transition font-bold shadow-sm"
            >
              Uplink: RW-2 -&gt; RW-4 Spare
            </button>
            <button
              onClick={() => handleSendCommand('ADCS_ENTER_SAFE_HOLD')}
              className="bg-white hover:bg-amber-50 text-amber-700 px-2 py-0.5 rounded-md border border-slate-300 transition font-bold shadow-sm"
            >
              Uplink: Safe-Hold
            </button>
          </div>
        </div>

        {/* Command Output Log */}
        <div className="bg-slate-900 h-16 rounded-lg p-2 overflow-y-auto font-mono text-[10px] text-slate-200 space-y-0.5 border border-slate-800 shadow-inner">
          {commandLogs.map((log, idx) => (
            <div key={idx} className={log.success ? 'text-emerald-400' : 'text-rose-400'}>
              <span className="text-slate-400">[{log.time}]</span> {log.text}
            </div>
          ))}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => { e.preventDefault(); handleSendCommand(); }}
          className="mt-2 flex items-center space-x-2"
        >
          <input
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="Type command name (e.g. ADCS_SWITCH_WHEEL_SPARE, EPS_ISOLATE_BATTERY_CELL)..."
            className="flex-1 bg-white border border-slate-300 rounded-lg px-3 py-1 text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:border-sky-500 shadow-sm"
          />
          <button
            type="submit"
            className="bg-sky-600 hover:bg-sky-700 text-white px-3.5 py-1 rounded-lg text-xs font-mono flex items-center space-x-1 transition font-bold shadow"
          >
            <span>Uplink</span>
            <Send className="w-3 h-3" />
          </button>
        </form>
      </div>
    </div>
  );
};
