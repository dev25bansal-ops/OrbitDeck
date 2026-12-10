/**
 * W68 — the "Remote flight command to uplink" picker must not offer a seat any
 * command the server's RBAC gate would refuse.
 *
 * THE DEFECT. The joined-phase command `<select>` (MultiplayerRoomModal.tsx)
 * rendered `SUPPORTED_COMMANDS` (= the full `FLIGHT_COMMANDS`, 12 entries) to
 * EVERY role. But the server's `authorizeCommandAction` (src/server/src/
 * server.ts) does not let every role uplink every command:
 *   - a trainee may uplink ONLY `TRAINEE_ALLOWED_COMMANDS`
 *     (TELEMETRY_QUERY_ADCS_SUBSYSTEM, ADCS_SWITCH_SECONDARY_STAR_TRACKER);
 *   - an observer is read-only and may uplink NONE.
 * The rest — ADCS_SWITCH_WHEEL_SPARE (deliberately instructor-only per
 * commandVocabulary.ts) and EPS_ENABLE_EMERGENCY_SHEDDING ("NOT added to
 * TRAINEE_ALLOWED_COMMANDS … server RBAC gate keeps it instructor-only"), plus
 * five more — the server answers with FORBIDDEN / INSTRUCTOR_REQUIRED.
 *
 * So a trainee sat in front of a picker listing 9 commands, 7 of which their
 * UPLINK would be refused. The operator could not tell the two uplinkable
 * commands from the seven dead ones, and the picker's DEFAULT value
 * (`SUPPORTED_COMMANDS[0]` = ADCS_SWITCH_WHEEL_SPARE) was itself an
 * instructor-only command for a trainee seat.
 *
 * The shared vocabulary already carries the answer single-sourced:
 * `TRAINEE_ALLOWED_COMMANDS` is the same list the TCC console and the server
 * RBAC gate import, so the picker filters to it per role and can never drift
 * from the gate. This suite asserts the EXECUTED option list per role — no
 * source scan, so a role that regresses to the full list fails loudly.
 *
 * Host contract mirrors MultiplayerRoomModal.test.tsx: socketService + twinStore
 * mocked at the module boundary, the component rendered real, phase driven
 * through the mocked promises, toast mocked (the assertions are on the DOM
 * option list, not on toasts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FLIGHT_COMMANDS, TRAINEE_ALLOWED_COMMANDS } from '@shared/commandVocabulary';
import type { RoomSessionView } from '@shared/roomEvents';
import { MultiplayerRoomModal } from './MultiplayerRoomModal';

const socketMock = vi.hoisted(() => {
  const connectionListeners = new Set<(value: boolean) => void>();
  const sessionListeners = new Set<(session: RoomSessionView) => void>();
  const errorListeners = new Set<(payload: { code: string; message?: string; details?: unknown }) => void>();
  return {
    connectionListeners,
    sessionListeners,
    errorListeners,
    emitConnection(value: boolean) {
      for (const l of [...connectionListeners]) l(value);
    },
    emitSession(session: RoomSessionView) {
      for (const l of [...sessionListeners]) l(session);
    },
    emitError(payload: { code: string; message?: string; details?: unknown }) {
      for (const l of [...errorListeners]) l(payload);
    },
    configureRoomRole: vi.fn(),
    createRoom: vi.fn(),
    joinRoom: vi.fn(),
    getRoomConnection: vi.fn(),
    disconnectFromRoom: vi.fn(),
    onRoomConnectionChange: vi.fn((cb: (value: boolean) => void) => {
      connectionListeners.add(cb);
      return () => connectionListeners.delete(cb);
    }),
    onSessionState: vi.fn((cb: (s: RoomSessionView) => void) => {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    }),
    onRoomError: vi.fn((cb: (p: { code: string; message?: string; details?: unknown }) => void) => {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    }),
    sendInjectAnomaly: vi.fn(),
    sendClearFaults: vi.fn(),
    sendTelecommand: vi.fn(),
    sendHostCommand: vi.fn(),
  };
});

const twinMock = vi.hoisted(() => ({
  startHosting: vi.fn(),
  stopHosting: vi.fn(),
  startFollowing: vi.fn(),
  stopFollowing: vi.fn(),
}));

const toastMock = vi.hoisted(() => vi.fn());

vi.mock('../../services/socketService', () => socketMock);
vi.mock('../../state/twinStore', () => ({ twinStore: twinMock }));
vi.mock('../../utils/toast', () => ({ showToast: toastMock }));

function renderModal(): ReturnType<typeof render> {
  return render(<MultiplayerRoomModal onClose={() => undefined} />);
}

async function clickButton(name: RegExp): Promise<void> {
  const button = await screen.findByRole('button', { name });
  await act(async () => {
    fireEvent.click(button);
  });
}

/**
 * Drive setup -> connected -> joined as the given seat role. The role is chosen
 * in the SETUP phase (the only place the role toggle renders); the command
 * picker is reached in the JOINED phase, so a fresh render is required per role.
 */
async function driveToJoinedAs(role: 'instructor' | 'trainee' | 'observer'): Promise<void> {
  renderModal();
  if (role !== 'trainee') {
    await clickButton(new RegExp(`^${role}$`, 'i'));
  }
  await clickButton(/^connect as/i);
  await clickButton(/^join room$/i);
  await screen.findByRole('combobox', { name: /remote flight command/i });
}

/** The option values the command picker currently offers this seat. */
function commandOptionValues(): string[] {
  const select = screen.getByRole('combobox', { name: /remote flight command/i }) as HTMLSelectElement;
  return Array.from(select.querySelectorAll('option')).map((o) => o.value);
}

beforeEach(() => {
  vi.clearAllMocks();
  socketMock.connectionListeners.clear();
  socketMock.sessionListeners.clear();
  socketMock.errorListeners.clear();
  socketMock.getRoomConnection.mockResolvedValue({ id: 'mock-socket' });
  socketMock.joinRoom.mockResolvedValue(undefined);
  socketMock.createRoom.mockResolvedValue({ ok: true, status: 201 });
});

afterEach(() => {
  cleanup();
});

describe('W68 — the command picker offers only the commands the server lets this seat send', () => {
  it('a TRAINEE seat is offered exactly TRAINEE_ALLOWED_COMMANDS — the rest the server refuses', async () => {
    await driveToJoinedAs('trainee');

    const offered = commandOptionValues();

    // Exactly the two the server's trainee whitelist admits …
    expect(offered.sort()).toEqual([...TRAINEE_ALLOWED_COMMANDS].sort());
    // … and none of the commands the RBAC gate answers FORBIDDEN with.
    for (const instructorOnly of [
      'ADCS_SWITCH_WHEEL_SPARE',
      'EPS_ENABLE_EMERGENCY_SHEDDING',
      'EPS_ISOLATE_BATTERY_CELL',
      'EPS_SHED_NONESSENTIAL_LOADS',
      'PROPULSION_PURGE_VALVE',
      'ADCS_ENTER_SAFE_HOLD',
      'ADCS_RESET_STAR_TRACKER',
    ]) {
      expect(offered, `trainee picker still offers instructor-only ${instructorOnly}`).not.toContain(instructorOnly);
    }
  });

  it('a trainee seat does not default-select an instructor-only command', async () => {
    // The pre-fix default was SUPPORTED_COMMANDS[0] = ADCS_SWITCH_WHEEL_SPARE,
    // an instructor-only command — so the picker pointed at a command the
    // seat's UPLINK would be refused before the operator touched anything.
    await driveToJoinedAs('trainee');

    const select = screen.getByRole('combobox', { name: /remote flight command/i }) as HTMLSelectElement;
    expect(select.value).toBe(TRAINEE_ALLOWED_COMMANDS[0]);
    expect(select.value).not.toBe('ADCS_SWITCH_WHEEL_SPARE');
  });

  it('an INSTRUCTOR seat is still offered the full FLIGHT_COMMANDS vocabulary', async () => {
    await driveToJoinedAs('instructor');

    const offered = commandOptionValues();
    // No regression: the fix must not silently strip the instructor's uplinks.
    expect(offered.sort()).toEqual([...FLIGHT_COMMANDS].sort());
    expect(offered).toHaveLength(FLIGHT_COMMANDS.length);
  });

  it('an OBSERVER seat (read-only) is offered no uplinkable command and the UPLINK is inert', async () => {
    await driveToJoinedAs('observer');

    const select = screen.getByRole('combobox', { name: /remote flight command/i }) as HTMLSelectElement;
    // The server lets an observer uplink nothing, so no real command may be selectable.
    const offered = commandOptionValues();
    for (const cmd of FLIGHT_COMMANDS) {
      expect(offered, `observer picker still offers ${cmd}`).not.toContain(cmd);
    }
    // And the control that would send one is disabled, not a silent no-op.
    expect(select.disabled).toBe(true);
    const uplink = screen.getByRole('button', { name: /^uplink$/i }) as HTMLButtonElement;
    expect(uplink.disabled).toBe(true);
  });
});

describe('W68 — fault injection and clear-all are instructor-only, as the server gate enforces', () => {
  // The server's authorizeCommandAction makes inject/clear INSTRUCTOR_REQUIRED
  // (server.ts) for every non-instructor role, and the host_command relay
  // re-applies the same gate. Pre-fix the INJECT / CLEAR ALL FAULTS buttons
  // were live for every role, so a trainee or observer clicked INJECT, got a
  // success-shaped toast ("Proposed inject … to the host seat.") first, and
  // only then received the async INSTRUCTOR_REQUIRED refusal. The controls must
  // be inert for the roles the server would refuse, mirroring the command
  // picker's canUplink handling.
  it('an INSTRUCTOR seat sees INJECT and CLEAR ALL FAULTS enabled', async () => {
    await driveToJoinedAs('instructor');

    const inject = screen.getByRole('button', { name: /^inject$/i }) as HTMLButtonElement;
    const clear = screen.getByRole('button', { name: /^clear all faults$/i }) as HTMLButtonElement;
    expect(inject.disabled).toBe(false);
    expect(clear.disabled).toBe(false);
  });

  it('a TRAINEE seat sees INJECT and CLEAR ALL FAULTS disabled (the server would refuse them)', async () => {
    await driveToJoinedAs('trainee');

    const inject = screen.getByRole('button', { name: /^inject$/i }) as HTMLButtonElement;
    const clear = screen.getByRole('button', { name: /^clear all faults$/i }) as HTMLButtonElement;
    expect(inject.disabled).toBe(true);
    expect(clear.disabled).toBe(true);
  });

  it('an OBSERVER seat sees INJECT and CLEAR ALL FAULTS disabled (read-only)', async () => {
    await driveToJoinedAs('observer');

    const inject = screen.getByRole('button', { name: /^inject$/i }) as HTMLButtonElement;
    const clear = screen.getByRole('button', { name: /^clear all faults$/i }) as HTMLButtonElement;
    expect(inject.disabled).toBe(true);
    expect(clear.disabled).toBe(true);
  });

  it('a trainee click on the (disabled) INJECT button emits nothing', async () => {
    await driveToJoinedAs('trainee');

    const inject = screen.getByRole('button', { name: /^inject$/i }) as HTMLButtonElement;
    // Even if a disabled button were forced through (a stale event, a keyboard
    // path), the handler must not emit for a non-instructor seat.
    fireEvent.click(inject);
    expect(socketMock.sendHostCommand).not.toHaveBeenCalled();
    expect(socketMock.sendInjectAnomaly).not.toHaveBeenCalled();
  });
});
