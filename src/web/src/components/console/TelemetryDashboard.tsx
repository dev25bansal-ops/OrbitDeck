import React, { useState, useEffect, useRef } from 'react';
import { SatelliteState, AlarmItem, SubsystemType } from '../../types/satellite';
import {
  Activity, Zap, Flame, Radio, ShieldAlert, Terminal, CheckCircle2,
  AlertOctagon, Volume2, VolumeX, Send, Rocket
} from 'lucide-react';
import { audioManager } from '../../utils/audioManager';
// A07 MAJOR-2 (client half): the quick-uplink buttons and the free-text
// terminal are bound to the SINGLE-SOURCED flight vocabulary — the button
// literals are typed against it (a rename in @shared breaks the build), and
// every free-text line is parse-checked through the same commandConsoleLogic
// grammar the TCC console uses before any RPC.
// B06 (A07 MAJOR-1): the parse gate and the quick buttons are now SEAT-
// AWARE — a trainee seat is filtered to the single-sourced
// TRAINEE_ALLOWED_COMMANDS (exactly what the server RBAC gate permits),
// instructor/SOLO keep the full FLIGHT_COMMANDS vocabulary, and an
// out-of-authority command is rejected client-side with an honest
// NOT AUTHORIZED message instead of a doomed RPC.
import { type FlightCommand } from '@shared/commandVocabulary';
// CELL2-WARN-TIER: the cell #2 temperature tile trips on the single-sourced warning tier
// the twin classifies with (see the tile + caption below) — imported, not restated.
import { ADCS_FAULT_TRIP_CURRENT_AMPS, FOD_THRESHOLDS, isFodBatteryWarning } from '@shared/fodThresholds';
import { consoleAccess, notAuthorizedForSeat, parseCommand } from '../mcc/commandConsoleLogic';
import {
  getRoomRole,
  isRoomConnected,
  onRoomConnectionChange,
  onSessionState,
} from '../../services/socketService';
import { ReactionWheelSparkline } from './ReactionWheelSparkline';
import type { ChartPoint } from './ReactionWheelChart';
// MISSION-TIME-AXIS (audit): the strip chart's x-axis must speak mission time (T+), the
// same domain every other console surface uses — NEVER the wall clock. During a mission-clock
// HOLD the twin keeps ticking while mission time freezes, so a wall-clock stamp on the axis
// advanced on a different domain than the data it labelled. The single-sourced formatter owns
// the T+HH:MM:SS layout (missionClockFormat.ts's anti-divergence convention, NEW-TCLK-1).
import { CLOCK_3H, formatMissionClock } from '../mcc/missionClockFormat';

/** Quick-uplink literals typed against the shared vocabulary (compile-time membership). */
const CMD_PURGE_VALVE: FlightCommand = 'PROPULSION_PURGE_VALVE';
const CMD_SWITCH_WHEEL_SPARE: FlightCommand = 'ADCS_SWITCH_WHEEL_SPARE';
const CMD_ENTER_SAFE_HOLD: FlightCommand = 'ADCS_ENTER_SAFE_HOLD';

/**
 * K4-19: the alarmed telemetry-sampling path keeps the extra FDIR fidelity it exists
 * for, but it must not silently restore the full 10 Hz chart-update rate that the M-3
 * throttle removed. 250 ms ~= 4 Hz: an order of magnitude below the 10 Hz parent
 * tick, so an annunciating transient is still resolved on the strip chart while the
 * throttle intent (bounded chart allocations per minute) survives the alarm case.
 */
const ALARM_SAMPLE_MIN_INTERVAL_MS = 250;

/**
 * ALARM-EMPTY (audit 2026-12-01): the flt-health warnLow band, copied from the single-sourced
 * channel catalog (`src/data/channelCatalog.ts:66`, `{ warnLow: 70, redlineLow: 40 }`). Green
 * on the annunciator banner requires globalHealth at or above this band — a real, healthy
 * measurement — not merely that the alarm LIST is empty. The catalog is a data module; this
 * leaf pins the same value so green cannot be claimed for an unhealthy fleet.
 */
const FEED_HEALTHY_WARN_LOW = 70;

/**
 * HIGH (audit 2026-09-30): a missing RW-2 reading must render as
 * unavailable, not throw. `state.reactionWheels[1]?.currentDrawAmps.toFixed(3)`
 * only optional-chained the ARRAY INDEX, so a frame that carries the RW-2 node
 * without the field (or with it null) reached `.toFixed` on undefined/null and
 * the TypeError escaped to the root ErrorBoundary, blanking the whole console.
 * A missing reading is a legitimate state, not an exception: the twin telemetry
 * layer models it as nullable (twinStoreHooks.ts:233-243 -> `?? null`) and the
 * 3D hotspot renders 'RW-2: NO DATA' for it (Satellite3DViewerR3F.tsx:331-333).
 * `typeof`/`Number.isFinite` also reject NaN, which renders 'NaN' rather than
 * throwing but is equally not a measurement.
 */
function readTelemetry(value: number | undefined, digits: number): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'NO DATA';
}

/**
 * ABSENT-SAMPLE (audit 2026-12-01): a strip-chart sample must carry an ABSENT reading as
 * absence, not as a plausible zero. The pre-fix accumulator did `(x ?? 0).toFixed(n)`, so a
 * dropped frame plotted a flat 0 A / 0 V / 0 Bar line — indistinguishable from a real zero —
 * directly beside a tile that renders `NO DATA` for the same missing node (readTelemetry above).
 * `NaN` is the project's in-band "not a measurement" marker: `Number.isFinite` already rejects
 * it everywhere a sample is read, and the charts break their line on it rather than drawing a
 * fabricated zero. A genuine `0` reading stays `0` — this only fires for undefined/null/NaN.
 */
function absentOr(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
}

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
  rw2_temp: number | null;
  bat_soc: number | null;
  pitch_rate: number | null;
  bus_v: number | null;
  tank_pressure: number | null;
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
  // K4-48: this log list PREPENDS (pushLog puts the newest entry at the head), so a
  // positional key (`key={idx}`) re-binds every surviving row to a DIFFERENT entry on
  // each push — React then reuses the previous row's DOM and text for another
  // command and drops its state, and two rows can briefly share one identity. Every
  // entry therefore carries a monotonic id minted once at creation; the key is that
  // id, never the position. The counter lives in a ref so the id is stable across
  // re-renders and is never reset by a re-rendered list.
  // SEED-LOG (audit 2026-12-01): this list used to be seeded with two FABRICATED success
  // events at first paint — "CCSDS TM/TC SYNC OK — 100 Hz PHYSICS / 10 Hz TELEMETRY" and
  // "DOWNLINK CARRIER LOCKED … — ISTRAC GS-1", stamped with invented T- times as if they had
  // happened this run (and the "100 Hz PHYSICS" rate was unbacked: the transport tick is
  // 100 ms / 10 Hz). A cold terminal must read cold, not as a run that already succeeded.
  // The log now starts empty; every row is minted by a real uplink (pushLog, below). The id
  // counter starts past the (now absent) seeds so the monotonic-id contract is unchanged.
  const nextLogIdRef = useRef(0);
  const [commandLogs, setCommandLogs] = useState<{ id: number; time: string; text: string; success: boolean }[]>([]);

  // B06 (A07 MAJOR-1): seat truth from the room socket (same minimal pattern
  // the TCC console uses). No room → null role → SOLO → full vocabulary, so
  // the single-operator dashboard behaves exactly as before. In a room, the
  // quick buttons and the free-text gate filter to consoleAccess's allowed
  // set — the trainee seat gets precisely TRAINEE_ALLOWED_COMMANDS.
  const [roomRole, setRoomRole] = useState<string | null>(() =>
    isRoomConnected() ? getRoomRole() : null,
  );
  const [roomConnected, setRoomConnected] = useState<boolean>(() => isRoomConnected());
  useEffect(() => {
    const read = () => {
      const connected = isRoomConnected();
      setRoomConnected(connected);
      setRoomRole(connected ? getRoomRole() : null);
    };
    const offConnection = onRoomConnectionChange(read);
    const offSession = onSessionState(read);
    read(); // mount-time truth (covers a room joined before this panel mounted)
    return () => {
      offConnection();
      offSession();
    };
  }, []);
  const allowedCommands = consoleAccess(roomRole, roomConnected).allowedCommands;
  const canUplink = (cmd: FlightCommand) => allowedCommands.includes(cmd);

  // Telemetry History Accumulator for Real-Time Charts — M-3 fix: throttle 10Hz → 1Hz
  // Before: useEffect([state]) pushed on every 10Hz state update → child double-renders 10×/s (300 allocs/min)
  // After (nominal): sample once per second, when floor(missionTimeSeconds) advances.
  // K4-19: the alarm branch used to be an unconditional `hasAlarm || ...`, so ONE active
  // alarm silently restored the pre-M-3 behaviour — setHistory ran on every one of the
  // 10 Hz parent updates (10 allocs/s = 600 allocs/min) for the whole duration of the alarm.
  // The alarm path now samples at most once per ALARM_SAMPLE_MIN_INTERVAL_MS, which keeps
  // the FDIR fidelity the branch exists for without discarding the throttle.
  const lastSampleSecondRef = useRef<number>(-1);
  const lastAlarmSampleAtRef = useRef<number>(-Infinity);
  // K4-30: the RW-2 tiles read `state.reactionWheels[1]` (array POSITION) while this
  // accumulator read `find(w => w.id === 2)` (wheel IDENTITY). Those disagree the moment
  // the array is not exactly [RW1, RW2, RW3] in id order — after ADCS_SWITCH_WHEEL_SPARE
  // promotes RW-4, or any frame that omits or reorders a wheel — so a tile could show
  // another wheel's current/temperature (and raise a false RW-2 alarm) while the strip
  // chart plotted RW-2's real numbers. Resolve RW-2 ONCE, by id, so the value on the tile
  // is the value on the chart by construction.
  const rw2 = state.reactionWheels.find((w) => w.id === 2);
  // `rw2` is `ReactionWheel | undefined` (the twin telemetry layer models a wheel node
  // as nullable), so the tiles below compare `(rw2?.x ?? 0) > threshold`, NOT
  // `rw2?.x > threshold`: an ABSENT reading must land BELOW the threshold and render
  // nominal rather than annunciate. The `?? 0` also keeps the comparison strictly
  // numeric under strictNullChecks (TS18048); runtime behaviour when the reading IS
  // present is unchanged.
  // oxlint-disable-next-line react(set-state-in-effect)
  useEffect(() => {
    const curSec = Math.floor(state.missionTimeSeconds);
    const hasAlarm = state.activeAlarmsCount > 0;
    const isNewMissionSecond = curSec !== lastSampleSecondRef.current;
    // Wall clock, not the mission clock: the parent re-renders at 10 Hz regardless of how
    // fast (or frozen) missionTimeSeconds advances, and the goal here is to bound RENDER
    // rate, not mission seconds.
    const alarmIntervalElapsed =
      Date.now() - lastAlarmSampleAtRef.current >= ALARM_SAMPLE_MIN_INTERVAL_MS;
    const shouldSample = hasAlarm
      ? isNewMissionSecond || alarmIntervalElapsed
      : isNewMissionSecond;
    if (!shouldSample) return;
    lastSampleSecondRef.current = curSec;
    if (hasAlarm) lastAlarmSampleAtRef.current = Date.now();

    const rw1 = state.reactionWheels.find((w) => w.id === 1)?.currentDrawAmps;
    const rw2Amps = rw2?.currentDrawAmps;
    const rw3 = state.reactionWheels.find((w) => w.id === 3)?.currentDrawAmps;
    const rw2Temp = rw2?.temperatureC;

    // ABSENT-SAMPLE (audit 2026-12-01): an absent reading is NOT a zero. The chart and the
    // tile must agree: tiles render NO DATA via readTelemetry (below); the strip chart carries
    // absence through as a non-finite marker (absentOr) so the line BREAKS rather than drawing
    // a fabricated 0 A / 0 V / 0 Bar line over a tile that says NO DATA. A genuine 0 is preserved.
    //
    // MISSION-TIME-AXIS (audit 2026-12-01): the x-axis speaks mission time (T+), not the wall
    // clock. `toLocaleTimeString` advanced even when mission time was held (a HOLD freezes MET
    // while the twin keeps ticking), so the strip's x-domain disagreed with the rest of the
    // console. The mission clock is single-sourced through formatMissionClock (CLOCK_3H).
    const newPt: TelemetryPoint = {
      time: formatMissionClock(state.missionTimeSeconds, CLOCK_3H),
      rw1_amps: absentOr(rw1),
      rw2_amps: absentOr(rw2Amps),
      rw3_amps: absentOr(rw3),
      rw2_temp: absentOr(rw2Temp),
      bat_soc: absentOr(state.battery?.stateOfChargePct),
      pitch_rate: absentOr(state.attitude?.ratesDegS?.[1]),
      bus_v: absentOr(state.battery?.busVoltageV),
      tank_pressure: absentOr(state.propulsion?.tankPressureBar),
    };

    setHistory((prev) => {
      const next = [...prev, newPt];
      if (next.length > 30) next.shift();
      return next;
    });
  }, [state, rw2]);

  const toggleSound = () => {
    // L-8 fix: drive the audio manager directly; the subscription installed above
    // updates soundMuted so this dashboard's speaker icon re-renders in sync with
    // the header icon.
    audioManager.toggle();
  };

  // A07 MAJOR-3: in-flight guard mirroring CommandConsole's busyRef — a
  // double-click (or button-mash while an RPC is pending) must not fire two
  // uplinks of the same command.
  const cmdBusyRef = useRef(false);

  const pushLog = (text: string, success: boolean) => {
    // MISSION-TIME-AXIS (audit 2026-12-01): this terminal stamps its scrollback with the
    // WALL clock (`new Date().toLocaleTimeString`), while the sibling CommandConsole — same
    // uplink surface, same twin clock — stamps each entry with mission time T+ (derived from
    // `useMissionClock().metSeconds`; CommandConsole.tsx:189-201). On a console where every
    // other surface speaks T+, a wall-clock stamp here advances on a different domain than the
    // twin data it reports (and keeps advancing through a mission-clock HOLD). Aligned to the
    // SAME single-sourced mission clock the strip x-axis now uses.
    const stamp = formatMissionClock(state.missionTimeSeconds, CLOCK_3H);
    setCommandLogs(prev => [{ id: ++nextLogIdRef.current, time: stamp, text, success }, ...prev.slice(0, 15)]);
  };

  const handleSendCommand = async (cmdToRun?: string) => {
    const raw = (cmdToRun || commandInput).trim();
    if (!raw || cmdBusyRef.current) return;

    // A07 MAJOR-2: grammar gate BEFORE the RPC — the terminal cannot invent
    // a command the engine would not take. B06 (A07 MAJOR-1): the gate is
    // the SEAT'S allowed set — unknown names are rejected with the same
    // closest-vocabulary suggestions the TCC console prints, and a genuine
    // flight command outside this seat's authority is rejected honestly as
    // NOT AUTHORIZED (client-side mirror of the server RBAC gate) instead
    // of firing a doomed RPC. k=v params ride through to onExecuteCommand
    // like the real console.
    const parsed = parseCommand(raw, allowedCommands);
    if (!parsed.ok || !parsed.command) {
      const forbidden = notAuthorizedForSeat(raw.trim().split(/\s+/)[0] ?? '', allowedCommands);
      const sugg = parsed.suggestions?.length
        ? ` Closest: ${parsed.suggestions.join(', ')}.`
        : '';
      pushLog(
        `> ${raw} -> REJECT: ${forbidden ? `${forbidden} NOT AUTHORIZED for this seat (instructor only)` : `${parsed.error ?? 'Rejected.'}${sugg}`}`,
        false,
      );
      if (!cmdToRun) setCommandInput('');
      return;
    }

    cmdBusyRef.current = true;
    if (!cmdToRun) setCommandInput('');
    try {
      const res = await onExecuteCommand(parsed.command, parsed.params ?? {});
      pushLog(`> ${raw} -> ${res.message || (res.success ? 'ACK' : 'CMD REJ')}`, res.success);
    } catch (e) {
      // A07 MAJOR-3: an RPC fault must surface as an honest ERR line, not a
      // swallowed rejection that leaves the terminal looking idle-and-clean.
      pushLog(`> ${raw} -> ERR: ${e instanceof Error ? e.message : 'Execution fault — no ACK received.'}`, false);
    } finally {
      cmdBusyRef.current = false;
    }
  };

  // ALARM-EMPTY: a defensive view of the alarm feed. The prop is `AlarmItem[]`, but a real
  // caller can hand us `undefined` across a not-yet-connected socket boundary (WorkspaceGrid
  // passes `alarms ?? []`; ConsoleLayout passes useTwinAlarms()'s live list). `feedPresent`
  // distinguishes a LIVE, evaluated feed (an array — even an empty one means "no active
  // alarms") from an ABSENT feed (undefined — we were told nothing). Green requires BOTH a
  // present feed AND a healthy real reading; absence of either is not evidence of health.
  const feedPresent = Array.isArray(alarms);
  const feed = alarms ?? [];

  return (
    <div className="flex flex-col h-full bg-mcc-panel border border-mcc-line overflow-hidden shadow-lg">
      <h1 className="sr-only">Telemetry Dashboard</h1>
      {/* Top Alarm Annunciator Banner */}
      <div className="bg-mcc-panel2 px-3.5 py-2.5 border-b border-mcc-line flex items-center justify-between">
        <div className="flex items-center space-x-2 overflow-x-auto">
          <span className="text-[12px] leading-tight font-mono font-extrabold text-mcc-dim uppercase tracking-wider flex items-center space-x-1 shrink-0">
            <ShieldAlert className="w-3.5 h-3.5 text-mcc-info" />
            {/* Label collapses below sm: at 375 px "ANNUNCIATOR:" alone
                ate 104 px of a 298 px row, leaving the one alarm button —
                the control that clears a critical — 143 px wide with its
                title and ACK badge clipped. The shield keeps the row's
                identity; the word returns at sm. */}
            <span className="hidden sm:inline">ANNUNCIATOR:</span>
          </span>

          {/* ALARM-EMPTY (audit 2026-12-01): the pre-fix banner keyed GREEN on LIST EMPTINESS
              (`alarms.length === 0`), so an absent OR empty alarm feed rendered "ALL SUBSYSTEMS
              NOMINAL (GREEN)". An empty feed is NOT a healthy reading — it is the absence of a
              reading, and announcing GREEN there asserts a health the console was never told
              (an empty list is also what a dead/stalled feed delivers). Two fixes: `(alarms ?? [])`
              so an undefined feed cannot throw on `.length`, and green now requires a POSITIVE
              health signal — a PRESENT feed (`feedPresent`) AND a REAL, healthy measurement from
              the SAME state (globalHealth finite and ≥ the single-sourced flt-health warnLow,
              channelCatalog.ts:66). Absence of the feed, or of a healthy reading, reads ALARM
              FEED — NO DATA. NOTHING here pairs "empty" with "green"; the no-item state is
              neutral, never green by default. */}
          {!feedPresent || feed.length === 0 ? (
            feedPresent && Number.isFinite(state.globalHealth) && state.globalHealth >= FEED_HEALTHY_WARN_LOW ? (
              <span className="text-xs font-mono text-mcc-nominal font-bold flex items-center space-x-1 min-w-0">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">ALL SUBSYSTEMS NOMINAL (GREEN)</span>
              </span>
            ) : (
              <span className="text-xs font-mono text-mcc-caution font-bold flex items-center space-x-1 min-w-0">
                <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">ALARM FEED — NO DATA</span>
              </span>
            )
          ) : (
            feed.slice(0, 2).map(alarm => (
              <button
                key={alarm.id}
                type="button"
                onClick={() => onAcknowledgeAlarm(alarm.id)}
                // W59 (audit): this was a `<div onClick>` — not focusable, not in the
                // tab order, and invisible to a screen-reader user, so the one control
                // that clears an annunciated critical alarm was reachable by mouse
                // ONLY. In a keyboard-driven console that means an alarm can fire and
                // never be acknowledged without a pointing device. `role="button"` is
                // implied by the element; the aria-label names the action and the
                // subsystem together so the button announces what it acknowledges.
                aria-label={`Acknowledge ${alarm.severity} alarm on ${alarm.subsystem}: ${alarm.title}`}
                className={`px-2.5 py-1 min-h-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent text-xs font-mono flex items-center space-x-2 cursor-pointer transition shadow-sm text-left ${
                  alarm.severity === 'emergency' || alarm.severity === 'critical'
                    ? 'bg-mcc-critical/15 border border-mcc-critical/50 text-mcc-critical animate-pulse motion-reduce:animate-none'
                    : 'bg-mcc-caution/15 border border-mcc-caution/50 text-mcc-caution'
                } ${alarm.acknowledged ? 'opacity-60 ring-1 ring-mcc-line' : 'ring-2 ring-mcc-critical font-bold'}`}
              >
                <AlertOctagon className="w-3.5 h-3.5 text-mcc-critical" />
                <span className="font-extrabold">[{alarm.subsystem.toUpperCase()}]</span>
                <span className="truncate max-w-[200px]">{alarm.title}</span>
                {!alarm.acknowledged && (
                  // F7: the ACK chip used raw hover:bg-rose-700; the token
                  // ladder's hover step is a deeper critical tint.
                  <span className="bg-mcc-critical hover:bg-mcc-critical/80 text-white text-[12px] leading-tight px-1.5 py-0.5 rounded font-bold uppercase">
                    ACK
                  </span>
                )}
              </button>
            ))
          )}
        </div>

        <button
          onClick={toggleSound}
          // W59 (audit): the dashboard's mute control was named by `title` alone,
          // which a screen reader does not reliably expose as the accessible name.
          // An explicit aria-label (matching MissionHeader's wording for the same
          // action) makes both controls announce identically.
          aria-label={soundMuted ? 'Unmute audio cues' : 'Mute audio cues'}
          aria-pressed={soundMuted}
          className="text-mcc-dim hover:text-mcc-text p-1 min-h-[24px] min-w-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent text-xs"
          title={soundMuted ? 'Unmute Audio Cues' : 'Mute Audio Cues'}
        >
          {!soundMuted ? <Volume2 className="w-4 h-4 text-mcc-info" /> : <VolumeX className="w-4 h-4 text-mcc-dim" />}
        </button>
      </div>

      {/* Subsystem Navigation Tabs */}
      <div className="flex border-b border-mcc-line bg-mcc-void/70 px-2 pt-1.5 text-xs font-mono overflow-x-auto">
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
              // W59 (audit): `aria-pressed` pins which subsystem panel is showing. The
              // active panel was previously conveyed by colour alone, so a screen-reader
              // user tabbing through the five subsystems had no way to tell which one
              // was open. `role="tab"`/`aria-selected` would be the fuller pattern, but
              // this strip does not implement arrow-key tab navigation yet — claiming
              // the tab role without the roving-focus contract would misrepresent it.
              aria-pressed={isActive}
              className={`flex items-center space-x-1.5 px-3 py-2 font-bold rounded-t-lg transition border-t-2 shrink-0 ${
                isActive
                  ? 'bg-mcc-panel text-mcc-info border-mcc-info shadow-sm'
                  : 'text-mcc-dim border-transparent hover:text-mcc-text hover:bg-mcc-panel/60'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Panel Content */}
      <div className="flex-1 p-3.5 overflow-y-auto space-y-3 bg-mcc-panel2/50">
        {/* TAB 1: ADCS */}
        {activeTab === 'adcs' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono">
              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">ATTITUDE MODE</div>
                <div className="text-sm font-extrabold text-mcc-info mt-0.5">{state.attitude.mode}</div>
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">Rates: {state.attitude.ratesDegS.map(r => readTelemetry(r, 3)).join(', ')} °/s</div>
              </div>

              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">RW-2 MOTOR CURRENT</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  // RW2-CURRENT-TIER: the trip is the single-sourced fault-trip constant —
                  // imported, not restated as a 0.6 literal (was `> 0.6`, the same value).
                  (rw2?.currentDrawAmps ?? 0) > ADCS_FAULT_TRIP_CURRENT_AMPS ? 'text-mcc-critical animate-pulse motion-reduce:animate-none' : 'text-mcc-nominal'
                }`}>
                  {readTelemetry(rw2?.currentDrawAmps, 3)} A
                </div>
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">Threshold: &lt; {ADCS_FAULT_TRIP_CURRENT_AMPS.toFixed(2)} A</div>
              </div>

              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">RW-2 TEMPERATURE</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  // RW2-TEMP-TIER: the trip is the single-sourced WHEEL critical-temperature
                  // tier the twin classifies with (physicsEngine.ts:1018:
                  // `rw2.temperatureC > THRESHOLDS.rw2Temp.critC`, which
                  // fodThresholdPhysicsContract pins === FOD_THRESHOLDS.adcs.rwCurrent.
                  // criticalTempC, 45 °C). The old `> 35` was a private literal equal to the
                  // BATTERY-cell warning tier, so the tile painted the wheel critical-red
                  // across 36–44 °C while the twin held it healthy.
                  (rw2?.temperatureC ?? 0) > FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC ? 'text-mcc-critical' : 'text-mcc-nominal'
                }`}>
                  {readTelemetry(rw2?.temperatureC, 1)} °C
                </div>
                {/* RW2-TEMP-TIER: the caption names the tier the tile actually trips on — the
                    single-sourced wheel crit tier, so trigger and label cannot drift. */}
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">Limit: &gt; {FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC}°C</div>
              </div>

              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">STAR TRACKER #1</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  state.starTrackers[0]?.locked ? 'text-mcc-nominal' : 'text-mcc-critical animate-pulse motion-reduce:animate-none'
                }`}>
                  {state.starTrackers[0]?.locked ? `LOCKED (${state.starTrackers[0].trackedStars}★)` : 'LOCK LOST'}
                </div>
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">ST-2: {state.starTrackers[1]?.locked ? 'Online' : 'Off'}</div>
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
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono">
              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">BUS VOLTAGE</div>
                <div className="text-sm font-extrabold text-mcc-info mt-0.5">{readTelemetry(state.battery?.busVoltageV, 2)} V</div>
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">28V Regulated Bus</div>
              </div>
              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">BATTERY STATE OF CHARGE</div>
                <div className="text-sm font-extrabold text-mcc-nominal mt-0.5">{readTelemetry(state.battery?.stateOfChargePct, 1)}%</div>
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">Li-Ion 4S Pack</div>
              </div>
              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">SOLAR GENERATION</div>
                <div className="text-sm font-extrabold text-mcc-caution mt-0.5">
                  {(() => {
                    // SOLAR-ABSENT (audit 2026-12-01): a missing array is NOT 0 W. The pre-fix
                    // expression `(a ?? 0) + (b ?? 0)` silently contributed 0 for an absent wing,
                    // so one missing array reported half the real total as if it were the whole,
                    // and both missing rendered a confident "0.0 W". Both are absent data dressed
                    // as a measurement. readTelemetry is the established "no measurement" path
                    // every sibling tile uses; the total is only shown when BOTH wings report.
                    const p0 = state.solarArrays[0]?.powerWatts;
                    const p1 = state.solarArrays[1]?.powerWatts;
                    const ok0 = typeof p0 === 'number' && Number.isFinite(p0);
                    const ok1 = typeof p1 === 'number' && Number.isFinite(p1);
                    return ok0 && ok1 ? `${(p0 + p1).toFixed(1)} W` : 'NO DATA W';
                  })()}
                </div>
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">Port + Starboard</div>
              </div>
              <div className="bg-mcc-panel p-2.5 border border-mcc-line shadow-sm">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">CELL #2 TEMPERATURE</div>
                <div className={`text-sm font-extrabold mt-0.5 ${
                  // NEW-POSCELL: cell #2 by id — index 1 was correct only by seed order.
                  // CELL2-WARN-TIER: the trip is the single-sourced warning tier the twin
                  // classifies cell #2 with (isFodBatteryWarning → warningTempC, 35 °C), the
                  // same tier the engine raises `bat_cell2_warn` on (physicsEngine.ts:1091).
                  // The old `> 40` was a private literal that sat 5 °C above it, so the tile
                  // stayed NOMINAL across the whole 35–40 °C band the engine was already
                  // alarming on — the exact drift W60 (CCS-THRESH) closed for this same field
                  // in the sibling CCSDS packet inspector.
                  isFodBatteryWarning(state.battery.cells.find((c) => c.id === 2)?.temperatureC ?? 0) ? 'text-mcc-critical animate-pulse motion-reduce:animate-none' : 'text-mcc-nominal'
                }`}>
                  {/* CELL2-UNBOUNDED: `readTelemetry` here too. This tile was the last
                      unguarded `.toFixed` on an optional-chained lookup, and it fails
                      two different ways depending on which half of the chain is missing:
                      an ABSENT node short-circuits past `.toFixed` and renders a bare
                      `°C` with no reading (which `EPS_ISOLATE_BATTERY_CELL(cellId=2)` —
                      a command this panel's own terminal can uplink — produces), while a
                      PRESENT node with a null field reaches `.toFixed` and throws,
                      escaping to the root ErrorBoundary. Both are the same defect the
                      RW-2 audit fixed one tile over, and the sibling tiles above already
                      read through this helper. */}
                  {readTelemetry(state.battery.cells.find((c) => c.id === 2)?.temperatureC, 1)} °C
                </div>
                {/* CELL2-WARN-TIER: the caption names the tier the tile actually trips on —
                    the single-sourced warning tier (35 °C), not the 45 it never checks. */}
                <div className="text-[12px] leading-tight text-mcc-dim mt-1">Limit: {FOD_THRESHOLDS.eps.batteryCell.warningTempC}°C</div>
              </div>
            </div>

            {/* Battery Cells Matrix */}
            <div className="bg-mcc-panel p-3.5 border border-mcc-line shadow-sm">
              <span className="text-xs font-mono font-bold text-mcc-text mb-2 block">BATTERY CELL HEALTH & VOLTAGE DISTRIBUTION</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {state.battery.cells.map(cell => (
                  <div key={cell.id} className={`p-2.5 border text-xs font-mono ${
                    cell.status === 'critical' ? 'bg-mcc-critical/15 border-mcc-critical/50 text-mcc-critical' :
                    cell.status === 'offline' ? 'bg-mcc-void border-mcc-line text-mcc-dim' :
                    'bg-mcc-panel2 border-mcc-line text-mcc-text'
                  }`}>
                    <div className="font-bold flex items-center justify-between">
                      <span>Cell #{cell.id}</span>
                      <span className={`text-[12px] leading-tight uppercase font-extrabold ${cell.status === 'nominal' ? 'text-mcc-nominal' : 'text-mcc-critical'}`}>
                        {cell.status}
                      </span>
                    </div>
                    {/* CELL2-UNBOUNDED (matrix): same class of defect, every field, every
                        cell. This block renders all N cells, so one malformed cell
                        blanked the whole console. Routed through `readTelemetry` like the
                        RW-2 and cell-#2 tiles. */}
                    <div className="text-mcc-dim text-[12px] leading-tight mt-1">{readTelemetry(cell.voltageV, 2)} V | {readTelemetry(cell.temperatureC, 1)}°C</div>
                    <div className="text-mcc-dim text-[12px] leading-tight">{readTelemetry(cell.currentDrawAmps, 2)} A Draw</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: THERMAL */}
        {activeTab === 'thermal' && (
          <div className="bg-mcc-panel p-3.5 border border-mcc-line shadow-sm space-y-2 text-xs font-mono">
            <span className="font-bold text-mcc-text block">SATELLITE THERMAL NODAL NETWORK</span>
            <div className="space-y-1.5">
              {(state.thermalNodes ?? []).length === 0 && (
                <div
                  data-testid="thermal-empty"
                  className="flex items-center justify-center border border-dashed border-mcc-line bg-mcc-panel2 p-4"
                >
                  <span className="text-[11px] font-mono tracking-widest text-mcc-caution">NO THERMAL DATA</span>
                </div>
              )}
              {(state.thermalNodes ?? []).map(node => (
                <div key={node.id} className="flex items-center justify-between p-2.5 bg-mcc-panel2 border border-mcc-line">
                  <div>
                    <span className="text-mcc-info font-extrabold">{node.id}</span> — <span className="text-mcc-text font-semibold">{node.name}</span>
                  </div>
                  <div className="flex items-center space-x-3">
                    <span className={`font-bold ${(node.temperatureC ?? 0) > node.maxTempLimitC ? 'text-mcc-critical' : 'text-mcc-nominal'}`}>
                      {readTelemetry(node.temperatureC, 1)} °C
                    </span>
                    <span className="text-mcc-dim text-[12px] leading-tight">[{node.minTempLimitC}°C / {node.maxTempLimitC}°C]</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: COMMS */}
        {activeTab === 'comms' && (
          <div className="bg-mcc-panel p-3.5 border border-mcc-line shadow-sm text-xs font-mono space-y-2">
            <span className="font-bold text-mcc-text block">S-BAND LINK BUDGET & DOWNLINK TELEMETRY</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="p-2.5 bg-mcc-panel2 border border-mcc-line">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">CARRIER FREQUENCY</div>
                <div className="text-mcc-info font-extrabold text-sm mt-0.5">{state.rf?.frequencyMhz ?? 'NO DATA'} MHz</div>
              </div>
              <div className="p-2.5 bg-mcc-panel2 border border-mcc-line">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">SIGNAL-TO-NOISE (SNR)</div>
                <div className="text-mcc-nominal font-extrabold text-sm mt-0.5">{readTelemetry(state.rf?.snrDb, 1)} dB</div>
              </div>
              <div className="p-2.5 bg-mcc-panel2 border border-mcc-line">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">BIT ERROR RATE (BER)</div>
                <div className="text-mcc-text font-extrabold text-sm mt-0.5">
                  {typeof state.rf?.bitErrorRate === 'number' && Number.isFinite(state.rf.bitErrorRate)
                    ? state.rf.bitErrorRate.toExponential(1)
                    : 'NO DATA'}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: PROPULSION */}
        {activeTab === 'propulsion' && (
          <div className="bg-mcc-panel p-3.5 border border-mcc-line shadow-sm text-xs font-mono space-y-3">
            <span className="font-bold text-mcc-text block">COLD-GAS RCS PROPULSION TELEMETRY</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="p-2.5 bg-mcc-panel2 border border-mcc-line">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">TANK PRESSURE</div>
                <div className="text-mcc-info font-extrabold text-sm mt-0.5">{readTelemetry(state.propulsion?.tankPressureBar, 1)} Bar</div>
              </div>
              <div className="p-2.5 bg-mcc-panel2 border border-mcc-line">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">PROPELLANT REMAINING</div>
                <div className="text-mcc-nominal font-extrabold text-sm mt-0.5">{readTelemetry(state.propulsion?.propellantMassKg, 2)} kg</div>
              </div>
              <div className="p-2.5 bg-mcc-panel2 border border-mcc-line">
                <div className="text-mcc-dim text-[12px] leading-tight font-bold">CHAMBER TEMP</div>
                <div className="text-mcc-text font-extrabold text-sm mt-0.5">{readTelemetry(state.propulsion?.chamberTempC, 1)} °C</div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-mcc-line">
              <span className="text-[12px] leading-tight text-mcc-dim">Valve State: <strong className="text-mcc-text">{state.propulsion.valveState}</strong></span>
              {/* B06 (A07 MAJOR-1): quick buttons honor the seat's actual
                  authority — a trainee seat cannot uplink this one. */}
              <button
                onClick={() => handleSendCommand(CMD_PURGE_VALVE)}
                disabled={!canUplink(CMD_PURGE_VALVE)}
                title={canUplink(CMD_PURGE_VALVE) ? undefined : `${CMD_PURGE_VALVE} — NOT AUTHORIZED for this seat (instructor only)`}
                className="px-2.5 py-1 bg-mcc-void hover:bg-mcc-line text-mcc-info border border-mcc-line transition text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-mcc-void"
              >
                Purge RCS Manifold
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Command Uplink Console */}
      <div className="bg-mcc-panel2 p-3 border-t border-mcc-line">
        <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
          <span className="text-[12px] leading-tight font-mono font-bold text-mcc-dim flex items-center space-x-1">
            <Terminal className="w-3 h-3 text-mcc-info" />
            <span>COMMAND UPLINK TERMINAL</span>
          </span>
          <div className="flex items-center space-x-1.5 text-[12px] leading-tight font-mono">
            {/* B06 (A07 MAJOR-1): both shortcuts are instructor-only —
                disabled on a trainee seat (server RBAC is authoritative). */}
            <button
              onClick={() => handleSendCommand(CMD_SWITCH_WHEEL_SPARE)}
              disabled={!canUplink(CMD_SWITCH_WHEEL_SPARE)}
              title={canUplink(CMD_SWITCH_WHEEL_SPARE) ? undefined : `${CMD_SWITCH_WHEEL_SPARE} — NOT AUTHORIZED for this seat (instructor only)`}
              className="bg-mcc-panel hover:bg-mcc-line text-mcc-info px-2 py-0.5 border border-mcc-line transition font-bold shadow-sm disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-mcc-panel"
            >
              Uplink: RW-2 -&gt; RW-4 Spare
            </button>
            <button
              onClick={() => handleSendCommand(CMD_ENTER_SAFE_HOLD)}
              disabled={!canUplink(CMD_ENTER_SAFE_HOLD)}
              title={canUplink(CMD_ENTER_SAFE_HOLD) ? undefined : `${CMD_ENTER_SAFE_HOLD} — NOT AUTHORIZED for this seat (instructor only)`}
              className="bg-mcc-panel hover:bg-mcc-caution/15 text-mcc-caution px-2 py-0.5 border border-mcc-line transition font-bold shadow-sm disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-mcc-panel"
            >
              Uplink: Safe-Hold
            </button>
          </div>
        </div>

        {/* Command Output Log */}
        <div className="bg-mcc-void h-16 p-2 overflow-y-auto font-mono text-[12px] leading-tight text-mcc-text space-y-0.5 border border-mcc-line shadow-inner">
          {commandLogs.map(log => (
            <div key={log.id} className={log.success ? 'text-mcc-nominal' : 'text-mcc-critical'}>
              <span className="text-mcc-dim">[{log.time}]</span> {log.text}
            </div>
          ))}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => { e.preventDefault(); handleSendCommand(); }}
          className="mt-2 flex items-center space-x-2"
        >
          <label htmlFor="cmd-uplink-input" className="sr-only">
            Telemetry command uplink — type a command name (e.g. ADCS_SWITCH_WHEEL_SPARE)
          </label>
          <input
            id="cmd-uplink-input"
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="Type command name (e.g. ADCS_SWITCH_WHEEL_SPARE, EPS_ISOLATE_BATTERY_CELL)..."
            // W59 (audit): the placeholder was the field's ONLY name. A placeholder is
            // not an accessible name — it vanishes as soon as the operator types, and
            // several screen readers skip it entirely, leaving an unlabelled text
            // field at the bottom of the console. The visible <label> is sr-only so the
            // layout is unchanged.
            className="flex-1 bg-mcc-panel border border-mcc-line px-3 py-1 text-xs font-mono text-mcc-text placeholder-mcc-dim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent shadow-sm"
          />
          <button
            type="submit"
            className="bg-mcc-accent hover:bg-white text-mcc-void px-3.5 py-1 text-xs font-mono flex items-center space-x-1 transition font-bold shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <span>Uplink</span>
            <Send className="w-3 h-3" />
          </button>
        </form>
      </div>
    </div>
  );
};
