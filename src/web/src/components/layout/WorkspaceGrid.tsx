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

/** Console instruments and the recovery desk. */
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
  // In a rehearsal the next action leads, including when the checklist is
  // focused from the sample-drill entry. The keys keep both instruments mounted
  // when the desk changes order; telemetry history does not restart here.
  const panelClass = 'min-w-0 flex flex-col xl:min-h-0';
  const checklist = (
    <section
      key="checklist"
      id="fdir-checklist"
      tabIndex={-1}
      aria-label="FDIR Checklist and Procedures"
      className={`${panelClass} focus-visible:outline-offset-4 ${activeScenario ? '' : 'md:col-span-2 xl:col-span-1'}`}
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
        <div className="mcc-panel flex-1 p-5">
          <h2 className="text-lg font-semibold">Recovery checklist</h2>
          <p className="mt-3 text-sm text-mcc-dim">No active scenario</p>
          <p className="mt-1 max-w-[32ch] text-sm text-mcc-dim">Select a scenario to open its procedure.</p>
        </div>
      )}
    </section>
  );
  const telemetry = (
    <section key="telemetry" aria-label="Telemetry and Alarms Dashboard" className={panelClass}>
      <React.Suspense fallback={
        <div role="status" className="mcc-panel grid min-h-48 flex-1 place-items-center p-4 text-sm text-mcc-dim">
          Loading telemetry…
        </div>
      }>
        <TelemetryDashboard
          state={satelliteState}
          alarms={alarms ?? []}
          onAcknowledgeAlarm={onAcknowledgeAlarm}
          onExecuteCommand={routedExecuteCommand}
        />
      </React.Suspense>
    </section>
  );
  const viewport = (
    <section
      key="viewport"
      aria-label={viewMode === '3d' ? '3D Digital Twin Viewport' : 'Orbit Ground Track Map'}
      className={`${panelClass} xl:overflow-y-auto ${activeScenario ? 'md:col-span-2 xl:col-span-1' : ''}`}
    >
      {viewMode === '3d' ? (
        <div className="min-w-0 xl:min-h-0 xl:flex-1">
          <React.Suspense fallback={
            <div role="status" className="mcc-panel grid h-full min-h-56 place-items-center p-4 text-sm text-mcc-dim">
              Initializing 3D Digital Twin…
            </div>
          }>
            <Satellite3DViewerR3F state={satelliteState} onSelectComponent={setSelectedComponent} />
          </React.Suspense>
        </div>
      ) : (
        <OrbitGroundTrackMap state={satelliteState} />
      )}
    </section>
  );
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label="Mission Console Workspace"
      className={`grid min-h-0 min-w-0 flex-1 content-start gap-5 overflow-y-auto px-4 py-4 md:grid-cols-2 lg:gap-6 lg:p-6 xl:grid-rows-[minmax(0,1fr)] ${
        activeScenario
          ? 'xl:grid-cols-[minmax(0,0.87fr)_minmax(0,1.13fr)_minmax(0,1fr)]'
          : 'xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1.1fr)_minmax(0,0.65fr)]'
      }`}
    >
      {/* The console workspace's single document h1 (sr-only: the visible
          chrome names the view). Every view root owns exactly one h1 — the
          header brand is deliberately not a heading (reviewer finding #3). */}
      <h1 className="sr-only">Mission Console Workspace</h1>
      {activeScenario ? [checklist, telemetry, viewport] : [viewport, telemetry, checklist]}
    </main>
  );
};
