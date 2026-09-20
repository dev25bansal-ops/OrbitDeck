/**
 * D16: socketService test depth.
 * Covers configureRoomRole, getRoomRole, isRoomConnected, getJoinedRoomId,
 * send* functions (no-throw when disconnected), disconnectFromRoom,
 * and event subscription handlers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  getRoomRole,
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
