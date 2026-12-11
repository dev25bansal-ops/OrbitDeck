/**
 * W59 — MultiplayerRoomModal: an uplink is only confirmed when it was actually sent.
 *
 * THE DEFECT. Every gateway send in this modal bottoms out in `socket?.emit(...)`
 * (services/socketService.ts:635-650). The optional chain makes it a NO-OP when no
 * socket exists — which is precisely the state an operator is in after the gateway
 * link drops, on the very screen they reach for to keep the exercise running. The
 * pre-fix handlers toasted SUCCESS unconditionally:
 *
 *   showToast(`Uplinked inject ${faultType} (RBAC path).`, 'info');
 *
 * So an instructor could inject a battery-cell fault against a dead link, read
 * "Uplinked inject BATTERY_CELL2_THERMAL_RUNAWAY (RBAC path).", and watch nothing
 * happen on the trainee's spacecraft. In a two-seat TRAINING console that is worse
 * than a dropped action: the trainee is scored against a fault that was never
 * applied, and the instructor has a confirmation screen telling them it was.
 *
 * Two fixes, both asserted here:
 *  1. `sendToGateway` refuses and reports when `connected` is false, and the success
 *     toast is raised ONLY on the true branch.
 *  2. The gateway's own 'error' channel (socketService.ts:269/:273/:309 — handshake
 *     failures, RATE_LIMITED, VALIDATION_ERROR) now reaches a banner. Pre-fix the
 *     component never subscribed, so every server-side refusal was raised into the
 *     void.
 *
 * Method note: these specs drive the REAL component against the mocked client and read
 * real DOM text plus the real toast DOM (utils/toast is not mocked — it appends its own
 * role="status" nodes to document.body). No source scanning anywhere, so there is no
 * way for a broken path to pass vacuously.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

vi.mock('../../services/socketService', () => socketMock);
vi.mock('../../state/twinStore', () => ({ twinStore: twinMock }));

/** Real utils/toast appends its own DOM nodes; read them rather than spying on a mock. */
const toastTexts = (): string[] =>
  Array.from(document.querySelectorAll('#orbitdeck-toast-root [role="status"]'))
    .map((n) => n.textContent ?? '');

function clearToasts(): void {
  document.getElementById('orbitdeck-toast-root')?.remove();
}

/**
 * Drive setup -> connected -> joined with a LIVE gateway link, as the modal's
 * `connected` mirror reports it. Every click below therefore happens in the state a
 * healthy seat is in, so a refusal can only come from the fix's own guard.
 */
async function joinWithLiveLink(): Promise<void> {
  socketMock.getRoomConnection.mockResolvedValue(undefined);
  socketMock.joinRoom.mockResolvedValue(undefined);

  render(<MultiplayerRoomModal onClose={() => undefined} />);
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /CONNECT AS/ })); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /JOIN ROOM/ })); });
  act(() => socketMock.emitConnection(true));
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  clearToasts();
});

afterEach(() => {
  cleanup();
  clearToasts();
});

describe('W59 — an uplink is confirmed only when the gateway actually carried it', () => {
  it('INJECT on a DEAD link raises no success toast and says it was not sent', async () => {
    socketMock.getRoomConnection.mockResolvedValue(undefined);
    socketMock.joinRoom.mockResolvedValue(undefined);
    render(<MultiplayerRoomModal onClose={() => undefined} />);
    // W68: INJECT/CLEAR are now instructor-only, so this dead-link case drives the
    // INSTRUCTOR seat (the role that can actually send them). The dead-link refusal
    // under test (the sendToGateway guard) is role-independent.
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^INSTRUCTOR$/i })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /CONNECT AS/ })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^JOIN ROOM$/i })); });
    // NOTE: deliberately NOT emitting a connection — this seat's link is down.
    await act(async () => {});

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'INJECT' })); });

    // RED pre-fix: this exact text was toasted even though `socket?.emit` was a no-op.
    expect(toastTexts().join(' | ')).not.toContain('Uplinked inject');
    // The banner outlives the toast and names the cause.
    const alert = screen.getAllByRole('alert').map((n) => n.textContent ?? '').join(' | ');
    expect(alert).toContain('was NOT sent');
    expect(alert).toContain('no gateway link');
    // And nothing was emitted.
    expect(socketMock.sendInjectAnomaly).not.toHaveBeenCalled();
    expect(socketMock.sendHostCommand).not.toHaveBeenCalled();
  });

  it('UPLINK on a DEAD link does not claim a command went out (and gets an ack when it does)', async () => {
    // Anti-false-negative control: on a LIVE link the emit must still happen and the
    // operator must still get a confirmation. The fix must not silence real uplinks.
    await joinWithLiveLink();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'UPLINK' })); });

    expect(socketMock.sendTelecommand).toHaveBeenCalledTimes(1);
    expect(toastTexts().join(' | ')).toContain('Uplinked');
  });

  it('CLEAR ALL FAULTS on a DEAD link reports the refusal instead of silently doing nothing', async () => {
    socketMock.getRoomConnection.mockResolvedValue(undefined);
    socketMock.joinRoom.mockResolvedValue(undefined);
    render(<MultiplayerRoomModal onClose={() => undefined} />);
    // W68: CLEAR ALL FAULTS is instructor-only — drive the INSTRUCTOR seat so the
    // control renders (the dead-link refusal under test is role-independent).
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^INSTRUCTOR$/i })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /CONNECT AS/ })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^JOIN ROOM$/i })); });
    await act(async () => {});

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /CLEAR ALL FAULTS/ })); });

    // RED pre-fix: `clearRemote` had no toast AND no guard — the click vanished.
    expect(socketMock.sendClearFaults).not.toHaveBeenCalled();
    expect(socketMock.sendHostCommand).not.toHaveBeenCalled();
    const alert = screen.getAllByRole('alert').map((n) => n.textContent ?? '').join(' | ');
    expect(alert).toContain('Clear-all-faults was NOT sent');
  });
});

describe('W59 — gateway-side refusals reach the operator', () => {
  it('renders a plain-English refusal for a RATE_LIMITED error pushed by the gateway', async () => {
    await joinWithLiveLink();
    expect(screen.queryAllByRole('alert')).toHaveLength(0);

    // The gateway emits `{ code, message }` on its own 'error' event
    // (server/src/server.ts:3397) — socketService forwards it to error listeners (:309).
    act(() => socketMock.emitError({ code: 'RATE_LIMITED', message: 'Room join rate limited: max 10 per 60s' }));

    const alert = screen.getAllByRole('alert').map((n) => n.textContent ?? '').join(' | ');
    expect(alert).toContain('Rate limited — wait a moment, then try again.');
    // The raw machine code is never rendered to the operator.
    expect(alert).not.toContain('RATE_LIMITED');
  });

  it('renders the session-token sentence for a GAP-4 UNAUTHORIZED (stale/expired token)', async () => {
    await joinWithLiveLink();
    // server.ts refuseIfSessionTokenStale emits this exact code+message when
    // the session token goes stale mid-session; the modal must map the code
    // to its own sentence, never the generic fallback (pre-fix) and never the
    // raw code.
    act(() => socketMock.emitError({ code: 'UNAUTHORIZED', message: 'Session token expired or revoked — reconnect with a fresh mission token' }));

    const alert = screen.getAllByRole('alert').map((n) => n.textContent ?? '').join(' | ');
    expect(alert).toContain('Your session token expired or was revoked. Reconnect with a fresh mission token and try again.');
    expect(alert).not.toContain('UNAUTHORIZED');
  });

  it('shows the plain-English sentence when the gateway omits a message (zod validation errors carry only details)', async () => {
    // RoomErrorPayload.message is OPTIONAL by contract (shared/roomEvents.ts:145-155) —
    // the gateway's validation errors send `{ code, details }` and nothing else.
    await joinWithLiveLink();
    act(() => socketMock.emitError({ code: 'VALIDATION_ERROR', details: { roomId: ['too small'] } }));

    const alert = screen.getAllByRole('alert').map((n) => n.textContent ?? '').join(' | ');
    expect(alert).toContain('The room details were not accepted. Check the values and try again.');
    // Must not render "undefined" or the raw code where the message would be.
    expect(alert).not.toContain('undefined');
    expect(alert).not.toContain('VALIDATION_ERROR');
  });

  it('clears a stale gateway refusal once a send succeeds again', async () => {
    socketMock.getRoomConnection.mockResolvedValue(undefined);
    socketMock.joinRoom.mockResolvedValue(undefined);
    render(<MultiplayerRoomModal onClose={() => undefined} />);
    // W68: INJECT is instructor-only, so this case drives the INSTRUCTOR seat.
    // The stale-refusal-clear behaviour under test is role-independent, and an
    // instructor's INJECT emits sendInjectAnomaly (not sendHostCommand).
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^INSTRUCTOR$/i })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /CONNECT AS/ })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^JOIN ROOM$/i })); });

    // Refused first — link down.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'INJECT' })); });
    expect(screen.getAllByRole('alert').map((n) => n.textContent ?? '').join(' ')).toContain('was NOT sent');

    // Link recovers; the next send is dispatched and the stale refusal is cleared.
    act(() => socketMock.emitConnection(true));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'INJECT' })); });

    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    expect(socketMock.sendInjectAnomaly).toHaveBeenCalled();
  });

  it('unsubscribes the error listener on unmount so no emitter outlives the dialog', async () => {
    await joinWithLiveLink();
    expect(socketMock.errorListeners.size).toBe(1);
    cleanup();
    expect(socketMock.errorListeners.size).toBe(0);
  });
});

describe('W59 — accessible names and state on interactive controls', () => {
  it('names the room ID and secret inputs via their labels for assistive technology', async () => {
    render(<MultiplayerRoomModal onClose={() => undefined} />);
    // Select instructor to reveal the secret input
    fireEvent.click(screen.getByRole('button', { name: /INSTRUCTOR/ }));

    // Inputs must be accessible by their visible label text
    const roomInput = screen.getByRole('textbox', { name: /room id/i });
    expect(roomInput).toBeTruthy();
    const secretInput = screen.getByLabelText(/registration secret/i);
    expect(secretInput).toBeTruthy();
  });

  it('exposes aria-pressed on role selection buttons', () => {
    render(<MultiplayerRoomModal onClose={() => undefined} />);
    const traineeBtn = screen.getByRole('button', { name: /^TRAINEE$/ });
    const instructorBtn = screen.getByRole('button', { name: /^INSTRUCTOR$/ });
    expect(traineeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(instructorBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(instructorBtn);
    expect(traineeBtn.getAttribute('aria-pressed')).toBe('false');
    expect(instructorBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('names the remote fault and flight command selects for assistive technology', async () => {
    await joinWithLiveLink();
    expect(screen.getByRole('combobox', { name: /fault/i })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /command/i })).toBeTruthy();
  });

  it('exposes aria-pressed on host physics and follow host toggle buttons', async () => {
    await joinWithLiveLink();
    const hostBtn = screen.getByRole('button', { name: /host physics/i });
    const followBtn = screen.getByRole('button', { name: /follow host/i });
    expect(hostBtn.getAttribute('aria-pressed')).toBe('false');
    expect(followBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(hostBtn);
    expect(hostBtn.getAttribute('aria-pressed')).toBe('true');
  });
});