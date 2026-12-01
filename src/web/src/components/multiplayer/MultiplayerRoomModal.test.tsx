/**
 * K4-11 + K4-45: lifecycle spec for the multiplayer room modal.
 *
 * K4-11 (MEDIUM): `phase === 'joined' && session` gated the WHOLE joined sub-tree,
 * so a seat that joined but holds no session projection rendered an empty dialog
 * with no LEAVE control. `joinRoom()` resolves on the gateway's MEMBERSHIP ack,
 * while `session` arrives on a separate broadcast (socketService.ts:303-308 vs
 * :513), so that state is ordinary, not theoretical.
 *
 * K4-45 (LOW): unmount — Escape, route change, anything — dropped the singleton
 * gateway socket and this seat's hosting/following with no notice at all.
 *
 * Host contract for this suite:
 *  - the multiplayer client is mocked at the MODULE BOUNDARY
 *    ('../../services/socketService'): no socket is opened, no fetch, no network,
 *    and phase transitions are driven explicitly through the mocked promises;
 *  - the listener registries are real Sets, so a subscription leak shows up as a
 *    listener count that never drops back to zero;
 *  - `disconnectFromRoom()` notifies the connection listeners `false`, mirroring
 *    the real service's socket `disconnect` handler (socketService.ts:270);
 *  - the component under test is NOT mocked and is rendered bare, exactly as
 *    d43ModalChromeContract.test.tsx renders it: the dialog chrome lives in the
 *    shared <Modal> owned by ModalSlot (D-43), so every role, accessible name and
 *    button asserted below is the real one, not a stub's approximation;
 *  - `../../utils/toast` is a pure DOM utility that appends its own role="status"
 *    root to document.body outside this tree, so mocking it drops no landmark any
 *    assertion here depends on.
 *
 * Nothing in this path is timer-driven (the modal has no retry or debounce
 * behaviour), so real timers stay in place, and "LEAVE was honoured" is asserted
 * on the mocked client's method calls — never on a wall-clock delay.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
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
      for (const listener of [...connectionListeners]) listener(value);
    },
    emitSession(session: RoomSessionView) {
      for (const listener of [...sessionListeners]) listener(session);
    },
    // W59: the modal now subscribes to the gateway's 'error' channel, which the
    // service notifies on handshake failures (socketService.ts:269/:273) and on every
    // server-side refusal (:309). Real listener Set so a subscription leak is visible
    // as a count that never returns to zero, exactly like the other two registries here.
    emitError(payload: { code: string; message?: string; details?: unknown }) {
      for (const listener of [...errorListeners]) listener(payload);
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
    onSessionState: vi.fn((cb: (session: RoomSessionView) => void) => {
      sessionListeners.add(cb);
      return () => sessionListeners.delete(cb);
    }),
    onRoomError: vi.fn((cb: (payload: { code: string; message?: string; details?: unknown }) => void) => {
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

/** The unmount notice, as opposed to the success toasts the flow also emits. */
const CLOSED_BY_UNMOUNT = /Multiplayer room closed/;

const SESSION: RoomSessionView = {
  roomId: 'room-demo-1',
  scenarioId: 'SCEN-K4-11',
  spacecraftId: 'OPSAT-A',
  instructorPresent: true,
  traineeCount: 1,
  activeFaults: ['RW2_BEARING_DEGRADATION'],
  sessionStartTime: 0,
};

let view: ReturnType<typeof render> | undefined;

function renderModal(): void {
  view = render(<MultiplayerRoomModal onClose={() => undefined} />);
}

function unmountModal(): void {
  const current = view;
  view = undefined;
  // The teardown notice fires from React's cleanup phase, which touches state —
  // act() keeps that flush synchronous and the suite warning-free.
  if (current) act(() => current.unmount());
}

function rerenderModal(): void {
  view?.rerender(<MultiplayerRoomModal onClose={() => undefined} />);
}

/**
 * The CTA handlers are async (they await the mocked client), so the click is
 * driven inside act() — that is what lets the phase transition settle without
 * any wall-clock waiting, and keeps React's scheduler warnings out of the run.
 */
async function clickButton(name: RegExp): Promise<void> {
  const button = await screen.findByRole('button', { name });
  await act(async () => {
    fireEvent.click(button);
  });
}

/** A gateway broadcast arrives outside React's scheduler, so it is applied
 *  through act() — otherwise the state update lands after the assertion. */
function emitSession(session: RoomSessionView): void {
  act(() => socketMock.emitSession(session));
}

/**
 * Drive setup -> connected -> joined. `withSession` is the ONLY difference
 * between the two shapes the audit cares about: false reproduces exactly the
 * state K4-11 describes (in the room, no session projection).
 */
async function driveToJoined(withSession: boolean): Promise<void> {
  renderModal();
  await clickButton(/^connect as trainee$/i);
  // Phase is driven by an awaited promise, so wait for it to have settled
  // before continuing — a bare click here would race the state transition.
  await screen.findByRole('button', { name: /^join room$/i });
  if (withSession) emitSession(SESSION);
  await clickButton(/^join room$/i);
  if (withSession) await screen.findByText(/scenario: SCEN-K4-11/);
}

beforeEach(() => {
  vi.clearAllMocks();
  socketMock.connectionListeners.clear();
  socketMock.sessionListeners.clear();
  socketMock.getRoomConnection.mockResolvedValue({ id: 'mock-socket' });
  socketMock.joinRoom.mockResolvedValue(undefined);
  socketMock.createRoom.mockResolvedValue({ ok: true, status: 201 });
  // The real service notifies its connection listeners from the socket
  // `disconnect` handler, so a mocked disconnect must too — otherwise a test
  // could pass on a stale `connected` flag production never shows.
  socketMock.disconnectFromRoom.mockImplementation(() => {
    socketMock.emitConnection(false);
  });
});

afterEach(() => {
  unmountModal();
  cleanup();
});

describe('MultiplayerRoomModal — K4-11: joined chrome survives a missing session broadcast', () => {
  it('renders LEAVE for a joined seat with no session, and the client honours the click', async () => {
    renderModal();
    await clickButton(/^connect as trainee$/i);
    await clickButton(/^join room$/i);

    // The audited state: phase 'joined', session null (no broadcast ever came).
    const leave = await screen.findByRole('button', { name: /leave room/i });

    // An honest placeholder, not a blank panel.
    expect(screen.getByRole('status').textContent).toMatch(/session broadcast/i);
    expect(screen.queryByText(/scenario:/)).toBeNull();
    // The rest of the joined chrome is reachable too, not just LEAVE.
    expect(screen.getByRole('button', { name: /^host physics$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^follow host$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^clear all faults$/i })).toBeTruthy();

    fireEvent.click(leave);

    // Finding the button proves nothing about the dead end; the mocked client
    // must actually have been asked to drop the seat.
    expect(socketMock.disconnectFromRoom).toHaveBeenCalledTimes(1);
    expect(twinMock.stopHosting).toHaveBeenCalledTimes(1);
    expect(twinMock.stopFollowing).toHaveBeenCalledTimes(1);
    // And the dialog returns to setup instead of vanishing into a void.
    expect(screen.getByRole('button', { name: /^connect as trainee$/i })).toBeTruthy();
  });

  it('still renders the SESSION card once the broadcast arrives, with LEAVE intact', async () => {
    await driveToJoined(true);

    expect(screen.getByText(/scenario: SCEN-K4-11/)).toBeTruthy();
    expect(screen.getByText(/spacecraft: OPSAT-A/)).toBeTruthy();
    expect(screen.getByText(/host: unclaimed/)).toBeTruthy();
    expect(screen.getByText(/active faults: RW2_BEARING_DEGRADATION/)).toBeTruthy();
    // The placeholder is gone — the card and the notice are mutually exclusive.
    expect(screen.queryByRole('status')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /leave room/i }));
    expect(socketMock.disconnectFromRoom).toHaveBeenCalledTimes(1);
  });

  it('does not emit an unmount notice after an explicit LEAVE already said it', async () => {
    await driveToJoined(false);
    fireEvent.click(await screen.findByRole('button', { name: /leave room/i }));
    expect(toastMock).not.toHaveBeenCalledWith(
      expect.stringMatching(CLOSED_BY_UNMOUNT),
      expect.anything(),
    );

    unmountModal();
    expect(toastMock).not.toHaveBeenCalledWith(
      expect.stringMatching(CLOSED_BY_UNMOUNT),
      expect.anything(),
    );
  });
});

describe('MultiplayerRoomModal — K4-45: an unmount teardown is never invisible', () => {
  it('notices the disconnect when a linked seat unmounts (the Escape path)', async () => {
    renderModal();
    await clickButton(/^connect as trainee$/i);
    await screen.findByRole('button', { name: /^join room$/i });
    expect(socketMock.getRoomConnection).toHaveBeenCalledTimes(1);

    unmountModal();

    expect(toastMock).toHaveBeenCalledWith(
      expect.stringMatching(CLOSED_BY_UNMOUNT),
      'info',
    );
    expect(toastMock).toHaveBeenCalledWith(
      expect.stringMatching(/gateway link was dropped/),
      'info',
    );
    expect(socketMock.disconnectFromRoom).toHaveBeenCalledTimes(1);
  });

  it('names HOST PHYSICS when the seat that unmounted owned the twin', async () => {
    await driveToJoined(true);
    fireEvent.click(screen.getByRole('button', { name: /^host physics$/i }));
    expect(twinMock.startHosting).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /hosting physics \(on\)/i })).toBeTruthy();

    unmountModal();

    expect(toastMock).toHaveBeenCalledWith(
      expect.stringMatching(/was HOSTING the twin: hosting stopped/),
      'info',
    );
    expect(twinMock.stopHosting).toHaveBeenCalled();
  });

  it('names FOLLOW when the seat that unmounted was mirroring the host', async () => {
    await driveToJoined(true);
    fireEvent.click(screen.getByRole('button', { name: /^follow host$/i }));

    unmountModal();

    expect(toastMock).toHaveBeenCalledWith(
      expect.stringMatching(/was FOLLOWING the host twin: follow stopped/),
      'info',
    );
    expect(twinMock.stopFollowing).toHaveBeenCalled();
  });

  it('keeps wiping the session on a never-connected unmount (D-11) but stays silent', () => {
    renderModal();
    unmountModal();

    // Quietness must not be bought with a D-11 regression: a typed
    // registration secret still must not outlive the dialog.
    expect(socketMock.disconnectFromRoom).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
  });
});

describe('MultiplayerRoomModal — pending room creation cannot outlive the dialog', () => {
  it('does not join a room or announce success when creation resolves after unmount', async () => {
    let resolveCreate: ((value: { ok: boolean; status: number }) => void) | undefined;
    socketMock.createRoom.mockReturnValue(new Promise((resolve) => { resolveCreate = resolve; }));

    renderModal();
    fireEvent.click(screen.getByRole('button', { name: /^INSTRUCTOR$/i }));
    await clickButton(/^connect as instructor$/i);
    await screen.findByRole('button', { name: /^create \+ join room$/i });
    await clickButton(/^create \+ join room$/i);

    unmountModal();
    resolveCreate?.({ ok: true, status: 201 });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(socketMock.createRoom).toHaveBeenCalledTimes(1);
    expect(socketMock.joinRoom).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining('created'), 'success');
  });

  it('re-arms async actions after a StrictMode effect cleanup/setup replay', async () => {
    let resolveConnection: (() => void) | undefined;
    socketMock.getRoomConnection.mockReturnValue(new Promise((resolve) => { resolveConnection = () => resolve({ id: 'strict-mode-socket' }); }));

    render(<StrictMode><MultiplayerRoomModal onClose={() => undefined} /></StrictMode>);
    await clickButton(/^connect as trainee$/i);
    resolveConnection?.();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(screen.getByRole('button', { name: /^join room$/i })).toBeTruthy();
    expect(toastMock).toHaveBeenCalledWith('Connected to session gateway as trainee.', 'success');
  });
});

describe('MultiplayerRoomModal — the unmount effect is not re-created per render', () => {
  it('neither disconnects nor reconnects across re-renders of a live seat', async () => {
    await driveToJoined(true);
    expect(socketMock.disconnectFromRoom).not.toHaveBeenCalled();

    for (let pass = 0; pass < 3; pass += 1) {
      rerenderModal();
      emitSession({ ...SESSION, traineeCount: pass });
    }
    rerenderModal();

    // A cleanup dependency whose identity changed each render would have run
    // teardown() (and a fresh connect) once per pass here.
    expect(socketMock.disconnectFromRoom).not.toHaveBeenCalled();
    expect(socketMock.getRoomConnection).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /leave room/i })).toBeTruthy();
  });

  it('unsubscribes both listeners on unmount so no stale emitter outlives the dialog', async () => {
    await driveToJoined(true);
    expect(socketMock.sessionListeners.size).toBe(1);
    expect(socketMock.connectionListeners.size).toBe(1);

    unmountModal();

    expect(socketMock.sessionListeners.size).toBe(0);
    expect(socketMock.connectionListeners.size).toBe(0);
  });
});

describe('MultiplayerRoomModal — dark MCC theme, contrast, focus rings, and responsive layout', () => {
  it('renders on the dark MCC palette with zero light-mode utility classes and responsive grids', async () => {
    await driveToJoined(true);
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('bg-black/70');
    const html = dialog.innerHTML;
    expect(html).not.toMatch(/\b(bg-white|bg-slate-50|bg-slate-100|bg-slate-200|rounded-2xl)\b/);
    expect(dialog.querySelector('.bg-mcc-panel')).toBeTruthy();

    const leaveBtn = screen.getByRole('button', { name: /leave room/i });
    expect(leaveBtn.className).toContain('focus-visible:ring-2');
    expect(leaveBtn.className).toContain('focus-visible:ring-mcc-accent');

    const closeBtn = screen.getByRole('button', { name: /close multiplayer training room/i });
    expect(closeBtn.className).toContain('focus-visible:ring-2');
    expect(closeBtn.className).toContain('focus-visible:ring-mcc-accent');

    const hostBtn = screen.getByRole('button', { name: /^host physics$/i });
    expect(hostBtn.parentElement?.className).toContain('grid-cols-1');
  });

  it('uses high-contrast void text on saturated CTA buttons', () => {
    renderModal();
    const connectBtn = screen.getByRole('button', { name: /^connect as trainee$/i });
    expect(connectBtn.className).toContain('bg-mcc-info');
    expect(connectBtn.className).toContain('text-mcc-void');
    expect(connectBtn.className).toContain('focus-visible:ring-mcc-accent');
  });
});

