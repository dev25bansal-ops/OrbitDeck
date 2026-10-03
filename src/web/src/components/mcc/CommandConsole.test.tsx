/**
 * AUDIT HIGH-4 (2026-09-30): CommandConsole had NO component suite at all — a
 * 648-line uplink console whose gateway ACK path, seat lock and abort contract
 * were covered only indirectly, through the pure helpers in
 * commandConsoleLogic. This file covers what the COMPONENT adds on top of that
 * pure layer:
 *
 *  - the ABORT contract: malformed input must never leave the console, and
 *    parseCommandSnippet must reject (not name) a snippet outside the grammar
 *    (AUDIT HIGH-1);
 *  - ACK CORRELATION: a telecommand_executed broadcast from ANOTHER seat must
 *    not print OK for this seat's uplink (AUDIT HIGH-2);
 *  - ERROR CLASSIFICATION: only a real telecommand-uplink rejection prints
 *    GATEWAY REJECT; a transport fault must not (AUDIT HIGH-3).
 *
 * House rules (WindowFrame.test.tsx / MissionTheaterModal.test.tsx):
 *  - @testing-library/react + PLAIN DOM assertions, zero jest-dom matchers.
 *  - twinStore, socketService and useMissionClock are MOCKED, so no physics
 *    worker, no socket and no mission clock module is pulled into this test.
 *  - Gateway frames are delivered by invoking the handlers the component
 *    SUBSCRIBED — the same path the real socket takes (bindCoreHandlers →
 *    onRemoteEffect / onRoomError).
 *
 * The gateway protocol has no per-uplink nonce (roomEvents.RemoteEffect +
 * server.ts telecommand_uplink), so the correlation test drives the real
 * cross-talk shape: another seat uplinks the SAME command with the SAME
 * parameters and its ACK arrives first. The pre-fix console settled OK on it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CommandConsole } from './CommandConsole';
import { parseCommandSnippet } from './commandConsoleLogic';

const mocks = vi.hoisted(() => ({
  executeCommand: vi.fn(),
  isHosting: vi.fn(),
  sendTelecommand: vi.fn(),
  getJoinedRoomId: vi.fn(),
  getRoomRole: vi.fn(),
  isRoomConnected: vi.fn(),
  effectHandlers: [] as ((e: unknown) => void)[],
  errorHandlers: [] as ((e: { code?: string; message?: string }) => void)[],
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
  onRoomConnectionChange: () => () => undefined,
  onSessionState: () => () => undefined,
}));

vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: () => ({ metSeconds: 0, metDisplay: 'T+000:00:00' }),
}));

// ── gateway frame delivery ──────────────────────────────────────────────────

const emitEffect = (effect: {
  type: string;
  commandName?: string;
  parameters?: Record<string, unknown>;
  by?: string;
  role?: string;
}): void => {
  for (const h of [...mocks.effectHandlers]) h(effect);
};

const emitError = (err: { code?: string; message?: string }): void => {
  for (const h of [...mocks.errorHandlers]) h(err);
};

// ── DOM helpers ─────────────────────────────────────────────────────────────

const input = (): HTMLInputElement => screen.getByTestId('cmd-input') as HTMLInputElement;
const logText = (): string =>
  screen.queryAllByTestId('cmd-line').map((el) => el.textContent ?? '').join('\n');
const lineCount = (): number => screen.queryAllByTestId('cmd-line').length;

/**
 * Drain the microtask queue AND one macrotask, so a `finish()` that resolved
 * the in-flight promise has actually committed its log entry. Asserting
 * `not.toContain(...)` without this is VACUOUS: the absence is trivially
 * true simply because React has not re-rendered yet, which is exactly how a
 * broken correlation would slip through this file.
 */
const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
};

/** Type a command line and press Enter, exactly as an operator would. */
const typeAndEnter = (line: string): void => {
  const box = input();
  fireEvent.change(box, { target: { value: line } });
  fireEvent.keyDown(box, { key: 'Enter' });
};

beforeEach(() => {
  mocks.effectHandlers = [];
  mocks.errorHandlers = [];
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
  cleanup(); // unmount first: no gateway subscription survives into the next test
  vi.restoreAllMocks();
});

// ── HIGH-1: the snippet grammar must fail closed ────────────────────────────

describe('HIGH-1 — a snippet outside the grammar is an error, never a command name', () => {
  it('rejects lowercase / unparenthesised / unterminated snippets', () => {
    // Every one of these misses the NAME(key=value) regex. Pre-fix each
    // returned a bare { name } with NO error, which both callers (the FDIR
    // checklist and the pack flight-test harness) treat as "uplink this name".
    for (const bad of [
      'eps_isolate_battery_cell(cellId=2)',
      'EPS_ISOLATE_BATTERY_CELL cellId=2',
      'EPS_ISOLATE_BATTERY_CELL(cellId=2',
      'EPS-ISOLATE-BATTERY-CELL',
      '',
    ]) {
      const r = parseCommandSnippet(bad);
      expect(r.error, bad).toBeTruthy();
      expect(r.params, bad).toEqual({});
    }
  });

  it('still accepts the well-formed snippets the flight packs ship', () => {
    // Guards the OTHER direction: the fix must not reject the grammar.
    for (const good of [
      'ADCS_SWITCH_WHEEL_SPARE',
      'ADCS_SWITCH_WHEEL_SPARE()',
      'EPS_ISOLATE_BATTERY_CELL(cellId=2, force=yes)',
      'TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)',
    ]) {
      expect(parseCommandSnippet(good).error, good).toBeUndefined();
    }
  });

  it('a malformed terminal line ABORTS in the console: nothing is uplinked', async () => {
    render(<CommandConsole />);
    typeAndEnter('EPS_ISOLATE_BATTERY_CELL cellId'); // parameter token with no '='
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('Malformed parameter');
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });
});

// ── HIGH-2: ACK correlation is seat-scoped, not commandName-only ────────────

describe('HIGH-2 — another seat\'s ACK can never print OK for this uplink', () => {
  it('ignores a same-name ACK from a different seat, accepts our own', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendTelecommand).toHaveBeenCalledWith('R-AUDIT', 'ADCS_ENTER_SAFE_HOLD', {});

    // Another seat uplinked the SAME command with the SAME params and its ACK
    // lands first. Pre-fix (commandName-only correlation) this settled OK.
    emitEffect({
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'TRAINEE-77',
      role: 'trainee',
    });
    await flush();
    expect(lineCount(), 'another seat\'s ACK must NOT produce a scrollback line').toBe(0);
    expect(logText()).not.toContain('ROOM ACK');

    // Our own seat's ACK does settle it.
    emitEffect({
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await waitFor(() => expect(logText()).toContain('ROOM ACK'));
  });

  it('ignores an ACK whose parameters are not the ones we sent', async () => {
    render(<CommandConsole />);
    typeAndEnter('EPS_ISOLATE_BATTERY_CELL cellId=2');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));

    emitEffect({
      type: 'command',
      commandName: 'EPS_ISOLATE_BATTERY_CELL',
      parameters: { cellId: 3 }, // a different uplink, same name, our seat
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await flush();
    expect(lineCount(), 'an ACK echoing other parameters must NOT settle our uplink').toBe(0);
    expect(logText()).not.toContain('ROOM ACK');

    emitEffect({
      type: 'command',
      commandName: 'EPS_ISOLATE_BATTERY_CELL',
      parameters: { cellId: 2 },
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await waitFor(() => expect(logText()).toContain('ROOM ACK'));
  });

  it('an anomaly effect never settles a command uplink', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    emitEffect({ type: 'anomaly', by: 'TRAINEE-77' });
    await flush();
    expect(lineCount(), 'an anomaly frame must NOT settle a command uplink').toBe(0);
    // Settle the pending uplink so the test leaves no live 5 s timer behind.
    emitError({ code: 'NO_HOST', message: 'No hosting console in this room' });
    await waitFor(() => expect(logText()).toContain('GATEWAY REJ'));
  });
});

// ── HIGH-3: a transport fault is not a gateway rejection ────────────────────

describe('HIGH-3 — only a real uplink rejection prints GATEWAY REJECT', () => {
  it('a telecommand rejection code reports GATEWAY REJ', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    emitError({ code: 'NO_HOST', message: 'No hosting console in this room' });
    await waitFor(() => expect(logText()).toContain('GATEWAY REJ'));
    expect(logText()).toContain('No hosting console in this room');
  });

  it('a transport fault reports UPLINK FAULT with the outcome UNKNOWN', async () => {
    // Pre-fix EVERY room error became 'GATEWAY REJ — ...', so a dropped socket
    // was indistinguishable from the gateway refusing this telecommand.
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    emitError({ code: 'CONNECT', message: 'xhr poll error' });
    await waitFor(() => expect(logText()).toContain('UPLINK FAULT'));
    expect(logText()).not.toContain('GATEWAY REJ');
    expect(logText()).toContain('UNKNOWN');
  });
});
