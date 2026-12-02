import React from 'react';
import { SatelliteState, AlarmItem, FDIRScenario } from '../../types/satellite';
import { FDIRChecklistPanel } from '../fdir/FDIRChecklistPanel';
import { OrbitGroundTrackMap } from '../console/OrbitGroundTrackMap';
import { twinStore } from '../../state/twinStore';
import {
  getJoinedRoomId,
  getRoomRole,
  isRoomConnected,
  onRemoteEffect,
  onRoomError,
  sendTelecommand,
} from '../../services/socketService';
import {
  classifyRoomError,
  commandEchoDetail,
  decideUplinkRoute,
  emitCommandEcho,
  GATEWAY_ACK_WINDOW_MS,
  matchUplinkAck,
  seatIdForRole,
  type CommandOutcome,
  type PendingUplink,
} from '../mcc/commandConsoleLogic';

// W59 (PERF-01 regression): TelemetryDashboard was STATICALLY imported here,
// which silently undid the code-splitting vite.config.ts documents. It reaches
// recharts through ReactionWheelChart (`import { LineChart, … } from
// 'recharts'`), so the whole 351 KB LineChart chunk landed in the entry's
// static-import closure and onto first paint. The CI preload-set gate has been
// failing because of exactly this — it was correct, the code was not.
//
// The fix is the same shape already used for the 3D viewer below: a React.lazy
// boundary. TelemetryDashboard is always rendered by this grid, so the dynamic
// import resolves immediately in practice; the point is that the module
// *graph* no longer forces recharts into the eager path.
const TelemetryDashboard = React.lazy(() =>
  import('../console/TelemetryDashboard').then(m => ({ default: m.TelemetryDashboard }))
);

// §3.C #6: dynamic-import the 3D viewer so three.js + R3F (~600 KB gz) load
// in a separate chunk instead of the entry bundle. The 2D ground track and
// telemetry panels render immediately; the 3D cockpit streams in on first paint.
// T3D-6/T3D-7 fix: the vanilla three.js viewer (Satellite3DViewer.tsx) and the
// VITE_USE_R3F selector flag are deleted — the R3F viewer is the only viewer.
const Satellite3DViewerR3F = React.lazy(() =>
  import('../3d/Satellite3DViewerR3F').then(m => ({ default: m.Satellite3DViewerR3F }))
);

// MCC-F1 (audit, VERIFIED High): the dashboard's quick-uplink buttons and
// free-text terminal used to receive App's raw `handleExecuteCommand`
// (useSatelliteState.ts:143 — literally `twinStore.executeCommand`) and call it
// directly. The ONLY decideUplinkRoute callers were CommandConsole.tsx and
// voiceUplink.tsx, so a FOLLOWER seat in a room could click
// `ADCS_ENTER_SAFE_HOLD` on the dashboard, read an ACK, and leave the host
// twin — the room's real mission — untouched (the local ACK described a
// private bystander twin).
//
// The fix mirrors the console's routed path AT THIS CALL SITE (no shared
// extraction: the console and voice files are owned elsewhere):
// decideUplinkRoute → 'local' executes through the App-provided handler;
// 'gateway' emits sendTelecommand and prints OK ONLY when the gateway's
// telecommand_executed broadcast is correlated to THIS seat's in-flight uplink
// (matchUplinkAck — exact commandName + parameters + operatorId, the AUDIT
// HIGH-2 contract); 'no-route' rejects honestly with the console's exact line.
// Follower seat with a usable gateway whose room id vanishes mid-flight gets
// the same honest rejection — never a bystander ACK.
const GATEWAY_UPLINK_SEQ = { current: 0 };

async function routeDashboardUplink(
  executeLocal: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>,
  cmd: string,
  params?: Record<string, unknown>,
): Promise<{ success: boolean; message: string }> {
  const roomConnected = isRoomConnected();
  const roomId = getJoinedRoomId();
  const route = decideUplinkRoute({
    roomConnected,
    // ENH-07 truth: the public isHosting() flag is physics authority — a
    // room-connected seat that is not hosting runs against a bystander twin.
    isHost: twinStore.isHosting(),
    roomId,
    gatewayAvailable: typeof sendTelecommand === 'function',
  });

  if (route === 'no-route') {
    return { success: false, message: 'FOLLOWING HOST — uplink via room console only.' };
  }

  if (route === 'gateway') {
    // Room vanished between the route decision and the send — same honest
    // rejection the console prints, never a bystander ACK.
    if (!roomId) {
      return { success: false, message: 'FOLLOWING HOST — uplink via room console only.' };
    }
    const uplink: PendingUplink = {
      seq: (GATEWAY_UPLINK_SEQ.current += 1),
      commandName: cmd,
      parameters: params ?? {},
      // Trainee seats carry a server-minted operatorId the client never sees
      // (SEC-01): seatIdForRole returns null there, so those ACKs correlate on
      // exact parameters only — the same residual the console documents.
      seatId: seatIdForRole(roomConnected ? getRoomRole() : null),
    };
    const inFlight = [uplink];
    const result = await new Promise<{ outcome: CommandOutcome; message: string }>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let offEffect: () => void = () => {};
      let offError: () => void = () => {};
      const finish = (r: { outcome: CommandOutcome; message: string }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        offEffect();
        offError();
        resolve(r);
      };
      // Subscribe BEFORE emitting so an instant host echo cannot race us.
      offEffect = onRemoteEffect((eff) => {
        if (eff.type !== 'command') return;
        if (matchUplinkAck(inFlight, eff) === null) return;
        finish({
          outcome: 'OK',
          message:
            uplink.seatId === null
              ? `ROOM ACK — ${eff.by} executed this command (parameters matched; the gateway does not expose this seat's id to it).`
              : `ROOM ACK — executed by ${eff.by}`,
        });
      });
      offError = onRoomError((err) => {
        // AUDIT HIGH-3 parity: only a real telecommand-uplink rejection is a
        // GATEWAY REJECT; a transport fault reports the outcome UNKNOWN.
        const verdict = classifyRoomError(err);
        finish({ outcome: verdict.outcome, message: verdict.message });
      });
      timer = setTimeout(
        () =>
          finish({
            outcome: 'ERR',
            message: `NO GATEWAY REPORT within ${GATEWAY_ACK_WINDOW_MS / 1000}s — uplink unconfirmed.`,
          }),
        GATEWAY_ACK_WINDOW_MS,
      );
      sendTelecommand(roomId, cmd, uplink.parameters);
    });
    emitCommandEcho(commandEchoDetail(result.outcome, cmd, 0, result.message));
    return { success: result.outcome === 'OK', message: result.message };
  }

  // route === 'local' — SOLO or the room's physics host.
  try {
    const res = await executeLocal(cmd, params ?? {});
    const message = res.message || (res.success ? 'ACK' : 'CMD REJ');
    emitCommandEcho(commandEchoDetail(res.success ? 'OK' : 'REJECT', cmd, 0, message));
    return { success: res.success, message };
  } catch (e) {
    return {
      success: false,
      message: e instanceof Error ? e.message : 'Execution fault — no ACK received.',
    };
  }
}

interface WorkspaceGridProps {
  satelliteState: SatelliteState;
  alarms?: AlarmItem[];
  // W59: selectedComponent stays in the props contract — App.tsx passes it and the
  // grid is the console's composition seam — but nothing in the LAYOUT reads it:
  // component highlighting is handled inside Satellite3DViewerR3F, which receives
  // setSelectedComponent directly. It is omitted from the destructuring below
  // (an underscore-prefixed alias would be a lie, since the caller sends the
  // un-prefixed name), not deleted, to avoid churning the console shell's API.
  selectedComponent: string | null;
  setSelectedComponent: (id: string | null) => void;
  activeScenario?: FDIRScenario | null;
  scenarioRunId?: number;
  viewMode: '3d' | 'groundtrack';
  onAcknowledgeAlarm: (id: string) => void;
  // ENH-03: worker RPC — command execution is async.
  onExecuteCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }>;
  onCompleteScenario: () => void;
  onRestartScenario: () => void;
}

/**
 * 3.1 — WorkspaceGrid (60 lines): 3-column console layout
 * Left 5 cols: 3D Viewport or Ground Track | Center 4 cols: Telemetry | Right 3 cols: FDIR
 * Keeps App as shell; no business logic, pure layout.
 */
export const WorkspaceGrid: React.FC<WorkspaceGridProps> = ({
  satelliteState,
  alarms,
  setSelectedComponent,
  activeScenario,
  scenarioRunId,
  viewMode,
  onAcknowledgeAlarm,
  onExecuteCommand,
  onCompleteScenario,
  onRestartScenario,
}) => {
  // MCC-F1: every dashboard uplink (quick buttons + free-text terminal) goes
  // through the SAME routed path as the command console. Stable identity so the
  // dashboard's busy-guard callbacks are not rebuilt every render.
  const routedExecuteCommand = React.useCallback(
    (cmd: string, params?: Record<string, unknown>) => routeDashboardUplink(onExecuteCommand, cmd, params),
    [onExecuteCommand],
  );
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label="Mission Console Workspace"
      className="flex-1 p-3 grid grid-cols-12 gap-3 min-h-0 overflow-y-auto lg:overflow-hidden outline-none"
    >
      <h1 className="sr-only">Mission Console Workspace</h1>
      <section
        aria-label={viewMode === '3d' ? '3D Digital Twin Viewport' : 'Orbit Ground Track Map'}
        className="col-span-12 lg:col-span-5 h-full flex flex-col min-h-0"
      >
        {viewMode === '3d' ? (
          <React.Suspense
            fallback={
              // N11: mcc token ladder (border-mcc-line / text-mcc-info) instead
              // of the raw border-slate-300 + text-sky-400 that escaped the
              // mcc-only palette scan.
              <div className="w-full h-full bg-mcc-void border border-mcc-line rounded-xl flex items-center justify-center font-mono text-xs text-mcc-info animate-pulse motion-reduce:animate-none">
                Initializing 3D Digital Twin…
              </div>
            }
          >
            <Satellite3DViewerR3F state={satelliteState} onSelectComponent={setSelectedComponent} />
          </React.Suspense>
        ) : (
          <OrbitGroundTrackMap state={satelliteState} />
        )}
      </section>

      <section
        aria-label="Telemetry and Alarms Dashboard"
        className="col-span-12 lg:col-span-4 h-full flex flex-col min-h-0"
      >
        {/* W59: Suspense boundary for the lazy TelemetryDashboard. Falls back
            to the same panel-sized placeholder the 3D viewer uses, so the
            console grid keeps its layout instead of collapsing while the
            recharts chunk streams in. */}
        <React.Suspense
          fallback={
            <div className="flex-1 min-h-0 flex items-center justify-center border border-white/10 bg-black/30">
              <span className="font-mono text-[12px] leading-tight uppercase tracking-widest text-mcc-crew">
                Loading telemetry…
              </span>
            </div>
          }
        >
          <TelemetryDashboard
            state={satelliteState}
            alarms={alarms ?? []}
            onAcknowledgeAlarm={onAcknowledgeAlarm}
            onExecuteCommand={routedExecuteCommand}
          />
        </React.Suspense>
      </section>

      <section
        aria-label="FDIR Checklist and Procedures"
        className="col-span-12 lg:col-span-3 h-full flex flex-col min-h-0"
      >
        {activeScenario ? (
          <FDIRChecklistPanel
            key={`${activeScenario.id}:${scenarioRunId ?? 0}`}
            scenario={activeScenario}
            satelliteState={satelliteState}
            onExecuteCommand={onExecuteCommand}
            onCompleteScenario={onCompleteScenario}
            onRestartScenario={onRestartScenario}
          />
        ) : (
          <div className="flex-1 min-h-0 flex items-center justify-center border border-white/10 bg-black/30 text-mcc-text font-mono text-xs">
            No active scenario
          </div>
        )}
      </section>
    </main>
  );
};
