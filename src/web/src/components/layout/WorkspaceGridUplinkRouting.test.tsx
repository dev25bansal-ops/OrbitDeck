/**
 * MCC-F1 (audit, VERIFIED) — the dashboard's quick-uplink buttons and free-text
 * terminal were wired straight to `twinStore.executeCommand` (App.tsx:98 →
 * WorkspaceGrid.tsx:116 → TelemetryDashboard onExecuteCommand), while the ONLY
 * routed uplink callers were CommandConsole.tsx:257 and voiceUplink.tsx:97.
 * Repro: a follower seat in a room clicks `ADCS_ENTER_SAFE_HOLD` on the
 * dashboard → the UI prints ACK while the host twin is unchanged; the console
 * path for the same seat routes the command to the gateway.
 *
 * This suite pins the OUTCOME at the dashboard call site: the handler
 * WorkspaceGrid hands to TelemetryDashboard must run the SAME
 * decideUplinkRoute decision the console runs —
 *
 *   - follower seat (connected, not hosting) → the gateway send
 *     (sendTelecommand) fires and the local executor does NOT; the OK line is
 *     only printed after the gateway's broadcast ACK is correlated
 *     (matchUplinkAck: exact commandName + parameters + this seat's operatorId);
 *   - room host seat → local execution through the App-provided handler;
 *   - SOLO (no room) → local execution;
 *   - follower seat with no room id / no gateway → honest REJECT, nothing sent.
 *
 * Mocking policy (mirrors CommandConsole.test.tsx, the working seam): twinStore,
 * socketService are mocked at the module boundary; gateway frames are delivered
 * by invoking the handlers the component SUBSCRIBED. The lazy TelemetryDashboard
 * is stubbed by a probe whose ONLY surface is the onExecuteCommand prop — the
 * exact seam under test (the dashboard's own behaviour has its own suite).
 * Probe results are collected out-of-band (no setState) so the assertions never
 * depend on a re-render the probe itself would have to cause.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { WorkspaceGrid } from './WorkspaceGrid';

const mocks = vi.hoisted(() => ({
  // Stands in for twinStore.executeCommand — the exact function App.tsx passes
  // as onExecuteCommand (useSatelliteState.ts:143: `handleExecuteCommand:
  // twinStore.executeCommand`).
  executeCommand: vi.fn(),
  isHosting: vi.fn(),
  sendTelecommand: vi.fn(),
  getJoinedRoomId: vi.fn(),
  getRoomRole: vi.fn(),
  isRoomConnected: vi.fn(),
  effectHandlers: [] as ((e: unknown) => void)[],
  errorHandlers: [] as ((e: { code?: string; message?: string }) => void)[],
  /** `${success}:${message}` strings the dashboard would log, in call order. */
  results: [] as string[],
}));

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    executeCommand: mocks.executeCommand,
    isHosting: mocks.isHosting,
  },
}));

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => mocks.getJoinedRoomId(),
  getRoomRole: () => mocks.getRoomRole(),
  isRoomConnected: () => mocks.isRoomConnected(),
  sendTelecommand: (roomId: string, commandName: string, parameters?: Record<string, unknown>) =>
    mocks.sendTelecommand(roomId, commandName, parameters),
  onRemoteEffect: (cb: (e: unknown) => void) => {
    mocks.effectHandlers.push(cb);
    return () => {
      mocks.effectHandlers = mocks.effectHandlers.filter((h) => h !== cb);
    };
  },
  onRoomError: (cb: (e: { code?: string; message?: string }) => void) => {
    mocks.errorHandlers.push(cb);
    return () => {
      mocks.errorHandlers = mocks.errorHandlers.filter((h) => h !== cb);
    };
  },
}));

// The dashboard is a probe: its protruding surface IS the prop under test.
vi.mock('../console/TelemetryDashboard', () => ({
  TelemetryDashboard: ({
    onExecuteCommand,
  }: {
    onExecuteCommand: (
      cmd: string,
      params?: Record<string, unknown>,
    ) => Promise<{ success: boolean; message: string }>;
  }) => (
    <button
      type="button"
      data-testid="dashboard-quick-uplink"
      onClick={() => {
        void onExecuteCommand('ADCS_ENTER_SAFE_HOLD', {}).then((r) => {
          mocks.results.push(`${r.success}:${r.message}`);
        });
      }}
    >
      Uplink: Safe-Hold
    </button>
  ),
}));

// Remaining lazy/heavy panels of the grid: not under test here.
vi.mock('../3d/Satellite3DViewerR3F', () => ({
  Satellite3DViewerR3F: () => <div data-testid="viewer-3d" />,
}));
vi.mock('../fdir/FDIRChecklistPanel', () => ({
  FDIRChecklistPanel: () => <div data-testid="fdir-panel" />,
}));
vi.mock('../console/OrbitGroundTrackMap', () => ({
  OrbitGroundTrackMap: () => <div data-testid="ground-track-map" />,
}));

const emitEffect = (effect: {
  type: string;
  commandName?: string;
  parameters?: Record<string, unknown>;
  by?: string;
}): void => {
  for (const h of [...mocks.effectHandlers]) h(effect);
};

const satelliteState = { missionTimeSeconds: 42 } as never;

function renderGrid(over: Record<string, unknown> = {}) {
  return render(
    <WorkspaceGrid
      satelliteState={satelliteState}
      alarms={[]}
      selectedComponent={null}
      setSelectedComponent={vi.fn()}
      activeScenario={null}
      viewMode="groundtrack"
      onAcknowledgeAlarm={vi.fn()}
      onExecuteCommand={mocks.executeCommand}
      onCompleteScenario={vi.fn()}
      onRestartScenario={vi.fn()}
      {...over}
    />,
  );
}

const clickQuickUplink = async (): Promise<void> => {
  // The dashboard sits behind WorkspaceGrid's React.lazy boundary (PERF-01):
  // the probe appears asynchronously, exactly like the real panel.
  const probe = await screen.findByTestId('dashboard-quick-uplink');
  fireEvent.click(probe);
};

beforeEach(() => {
  mocks.effectHandlers = [];
  mocks.errorHandlers = [];
  mocks.results = [];
  mocks.executeCommand.mockReset();
  mocks.executeCommand.mockResolvedValue({ success: true, message: 'ACK' });
  mocks.isHosting.mockReset();
  mocks.isHosting.mockReturnValue(false);
  mocks.sendTelecommand.mockReset();
  mocks.getJoinedRoomId.mockReset();
  mocks.getJoinedRoomId.mockReturnValue('R-AUDIT');
  mocks.getRoomRole.mockReset();
  mocks.getRoomRole.mockReturnValue('instructor');
  mocks.isRoomConnected.mockReset();
  mocks.isRoomConnected.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MCC-F1 — dashboard uplinks ride the routed path, not the local twin', () => {
  it('a follower seat uplinks through the gateway and never touches the local twin', async () => {
    renderGrid();
    await clickQuickUplink();

    // RED on the pre-fix wiring (onExecuteCommand passed straight through):
    // the click went to twinStore.executeCommand and the gateway was never asked.
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendTelecommand).toHaveBeenCalledWith('R-AUDIT', 'ADCS_ENTER_SAFE_HOLD', {});
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);

    // No OK may be printed before the gateway confirms: the in-flight uplink is
    // still pending (console semantics — ACK only on the correlated broadcast).
    expect(mocks.results).toHaveLength(0);

    // The gateway's telecommand_executed broadcast (this seat, exact parameters)
    // settles the uplink with the console's ROOM ACK line.
    act(() => {
      emitEffect({
        type: 'command',
        commandName: 'ADCS_ENTER_SAFE_HOLD',
        parameters: {},
        by: 'ROOM-INSTRUCTOR',
      });
    });
    await waitFor(() => expect(mocks.results).toHaveLength(1));
    expect(mocks.results[0]).toBe('true:ROOM ACK — executed by ROOM-INSTRUCTOR');
    // The local twin stayed untouched even after the ACK.
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });

  it('another seat\'s ACK cannot settle this seat\'s dashboard uplink (AUDIT HIGH-2 parity)', async () => {
    renderGrid();
    await clickQuickUplink();
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));

    act(() => {
      emitEffect({
        type: 'command',
        commandName: 'ADCS_ENTER_SAFE_HOLD',
        parameters: {},
        by: 'SOMEONE-ELSE',
      });
    });
    // Cross-talk must not print OK: the line stays pending.
    expect(mocks.results).toHaveLength(0);
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });

  it('a room HOST seat executes locally through the App-provided handler', async () => {
    mocks.isHosting.mockReturnValue(true);
    renderGrid();
    await clickQuickUplink();

    // Control: the physics authority keeps the direct local path.
    await waitFor(() => expect(mocks.executeCommand).toHaveBeenCalledTimes(1));
    expect(mocks.executeCommand).toHaveBeenCalledWith('ADCS_ENTER_SAFE_HOLD', {});
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
    await waitFor(() => expect(mocks.results).toHaveLength(1));
    expect(mocks.results[0]).toBe('true:ACK');
  });

  it('a SOLO (not-in-room) seat executes locally through the App-provided handler', async () => {
    mocks.isRoomConnected.mockReturnValue(false);
    renderGrid();
    await clickQuickUplink();

    await waitFor(() => expect(mocks.executeCommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
    await waitFor(() => expect(mocks.results).toHaveLength(1));
    expect(mocks.results[0]).toBe('true:ACK');
  });

  it('a follower seat with no room id REJECTS honestly — nothing is sent anywhere', async () => {
    mocks.getJoinedRoomId.mockReturnValue(null);
    renderGrid();
    await clickQuickUplink();

    // Same honest line the console prints for 'no-route'.
    await waitFor(() => expect(mocks.results).toHaveLength(1));
    expect(mocks.results[0]).toBe('false:FOLLOWING HOST — uplink via room console only.');
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
  });
});
