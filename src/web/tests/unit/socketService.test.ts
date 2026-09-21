/**
 * D16: socketService test depth.
 * Covers configureRoomRole, getRoomRole, isRoomConnected, getJoinedRoomId,
 * send* functions (no-throw when disconnected), disconnectFromRoom,
 * D-11 (seat credentials do not survive disconnectFromRoom),
 * and event subscription handlers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock socket.io-client before importing the module
vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({
    on: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
    connected: false,
    id: null,
  })),
}));

// Mock apiAuth
vi.mock('../../src/services/apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('test-token'),
  clearApiToken: vi.fn(),
}));

import {
  configureRoomRole,
  createRoom,
  getRoomRole,
  getRoomScopedApiToken,
  isRoomConnected,
  getJoinedRoomId,
  sendHostState,
  sendHostCommand,
  sendHostRelease,
  sendInjectAnomaly,
  sendClearFaults,
  sendTelecommand,
  disconnectFromRoom,
  onSessionState,
  onMirrorState,
  onHostCommand,
  onRoomError,
  onRoomConnectionChange,
} from '../../src/services/socketService';

describe('D16: role configuration', () => {
  it('getRoomRole returns null before a connection (role re-derived on connect)', () => {
    disconnectFromRoom();
    configureRoomRole('trainee');
    // Role is null until the socket connects and receives session_state_update
    expect(getRoomRole()).toBeNull();
  });

  it('configureRoomRole accepts instructor role with secret without throwing', () => {
    expect(() => configureRoomRole('instructor', 'test-secret')).not.toThrow();
  });

  it('configureRoomRole accepts observer role without throwing', () => {
    expect(() => configureRoomRole('observer')).not.toThrow();
  });
});

describe('D16: connection state', () => {
  it('isRoomConnected returns false when not connected', () => {
    disconnectFromRoom();
    expect(isRoomConnected()).toBe(false);
  });

  it('getJoinedRoomId returns null when not in a room', () => {
    disconnectFromRoom();
    expect(getJoinedRoomId()).toBeNull();
  });
});

describe('D16: send functions are safe when disconnected', () => {
  beforeEach(() => {
    disconnectFromRoom();
  });

  it('sendHostState does not throw when disconnected', () => {
    expect(() => sendHostState({ roomId: 'R1', state: {}, missionTimeSeconds: 0 } as never)).not.toThrow();
  });

  it('sendHostCommand does not throw when disconnected', () => {
    expect(() => sendHostCommand({ roomId: 'R1', commandName: 'TEST' } as never)).not.toThrow();
  });

  it('sendHostRelease does not throw when disconnected', () => {
    expect(() => sendHostRelease('R1')).not.toThrow();
  });

  it('sendInjectAnomaly does not throw when disconnected', () => {
    expect(() => sendInjectAnomaly('R1', 'RW2_DEGRADE', 0.5)).not.toThrow();
  });

  it('sendClearFaults does not throw when disconnected', () => {
    expect(() => sendClearFaults('R1')).not.toThrow();
  });

  it('sendTelecommand does not throw when disconnected', () => {
    expect(() => sendTelecommand('R1', 'SAFE_MODE')).not.toThrow();
  });
});

describe('D16: event subscriptions return unsubscribe functions', () => {
  it('onSessionState returns a cleanup function', () => {
    const unsub = onSessionState(() => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('onMirrorState returns a cleanup function', () => {
    const unsub = onMirrorState(() => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('onHostCommand returns a cleanup function', () => {
    const unsub = onHostCommand(() => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('onRoomError returns a cleanup function', () => {
    const unsub = onRoomError(() => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('onRoomConnectionChange returns a cleanup function', () => {
    const unsub = onRoomConnectionChange(() => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });
});

describe('D16: disconnectFromRoom', () => {
  it('is idempotent (safe to call multiple times)', () => {
    disconnectFromRoom();
    disconnectFromRoom();
    disconnectFromRoom();
    expect(isRoomConnected()).toBe(false);
  });

  it('clears the joined room id', () => {
    disconnectFromRoom();
    expect(getJoinedRoomId()).toBeNull();
  });
});

/**
 * D-11: the privileged registration secret and the requested role are per-session
 * seat state — a shared kiosk tab must not hand them to the next occupant.
 */
describe('D-11: disconnectFromRoom clears the seat credential', () => {
  const REGISTRATION_SECRET = 'room-registration-secret';
  const PRIVILEGED_TOKEN = 'privileged-instructor-token';
  const TRAINEE_TOKEN = 'test-token'; // apiAuth mock above

  let mintBodies: Record<string, unknown>[];
  let roomAuthorizations: string[];

  beforeEach(() => {
    mintBodies = [];
    roomAuthorizations = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: { body?: string; headers?: Record<string, string> }) => {
        if (input === '/api/auth/token') {
          mintBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return { ok: true, status: 200, json: async () => ({ token: PRIVILEGED_TOKEN }) };
        }
        if (input === '/api/rooms') {
          roomAuthorizations.push(String(init?.headers?.['Authorization'] ?? ''));
          return { ok: true, status: 201, json: async () => ({}) };
        }
        return { ok: false, status: 404, json: async () => ({ error: 'unexpected fetch' }) };
      }),
    );
  });

  afterEach(() => {
    disconnectFromRoom();
    vi.unstubAllGlobals();
  });

  it('mints with the configured role and secret while the seat holds them', async () => {
    configureRoomRole('instructor', REGISTRATION_SECRET);
    await createRoom({ roomId: 'ROOM-A' });

    expect(mintBodies).toHaveLength(1);
    expect(mintBodies[0]).toMatchObject({ role: 'instructor', registrationSecret: REGISTRATION_SECRET });
    expect(await getRoomScopedApiToken()).toBe(PRIVILEGED_TOKEN);
  });

  it('issues no privileged mint after the reset — the seat is trainee again', async () => {
    configureRoomRole('instructor', REGISTRATION_SECRET);
    await createRoom({ roomId: 'ROOM-A' });
    disconnectFromRoom();
    mintBodies = [];
    roomAuthorizations = [];

    await createRoom({ roomId: 'ROOM-B' });

    expect(mintBodies).toHaveLength(0);
    expect(roomAuthorizations).toEqual([`Bearer ${TRAINEE_TOKEN}`]);
  });

  it('a privileged role configured after the reset carries no inherited secret', async () => {
    configureRoomRole('instructor', REGISTRATION_SECRET);
    await createRoom({ roomId: 'ROOM-A' });
    disconnectFromRoom();
    mintBodies = [];

    configureRoomRole('instructor'); // next occupant picks the role, types no secret
    await createRoom({ roomId: 'ROOM-B' });

    expect(mintBodies).toHaveLength(1);
    expect(mintBodies[0]).toMatchObject({ role: 'instructor' });
    expect(mintBodies[0]).not.toHaveProperty('registrationSecret');
  });

  it('leaves no privileged token, role or room identity readable in service state', async () => {
    configureRoomRole('instructor', REGISTRATION_SECRET);
    await createRoom({ roomId: 'ROOM-A' });
    disconnectFromRoom();

    expect(await getRoomScopedApiToken()).toBe(TRAINEE_TOKEN);
    expect(getRoomRole()).toBeNull();
    expect(isRoomConnected()).toBe(false);
    expect(getJoinedRoomId()).toBeNull();
  });
});
