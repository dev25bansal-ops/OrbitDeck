/**
 * ENH-07: multiplayer room client — the web-side half of the gateway's rooms
 * layer (the server handlers were already built and tested: rooms.test.ts,
 * socketHandlers.test.ts, gateCodes.test.ts, authNegative.test.ts).
 *
 * Responsibilities:
 *  - ONE socket.io connection per tab, authenticated at handshake with the
 *    shared cached JWT (apiAuth.getApiToken — ENH-06 proactive refresh means
 *    the token is always ≥5 min from expiry when we (re)connect).
 *  - createRoom (POST /api/rooms, instructor) + joinRoom (socket event, any
 *    role) with one-shot ack resolution (the gateway has no ack callbacks; it
 *    answers via session_state_update / error).
 *  - Typed wrappers for the mirror stream (host_state → mirror_state) and
 *    host_command intents (seat → host), matching src/shared/roomEvents.ts.
 *  - Re-auth on handshake failure: clearApiToken() + one automatic re-mint
 *    retry, so a stale cached token cannot wedge the room UI.
 *
 * Deliberately NOT here: any twin logic. Mirrors and commands are handed to
 * twinStore (see subscribeMirror/subscribeHostCommand consumers there).
 */
import { io, type Socket } from 'socket.io-client';
import { getApiToken, clearApiToken } from './apiAuth';
import type {
  HostCommandPayload,
  MirrorStatePayload,
  MissionRole,
  RemoteEffect,
  RoomSessionView,
} from '@shared/roomEvents';

// Same-origin as the REST client services (vite dev proxy / reverse proxy).
const ROOM_URL = ''; // socket.io connects to window.location.origin by default

interface RoomErrorPayload {
  code?: string;
  message?: string;
  details?: unknown;
}

/** Events the gateway emits (client listens). Shape mirrors server.ts.
 *  S1 m-1 (audit A10 m-1): the session broadcast is typed honestly — the
 *  gateway sends its raw RoomSession projection (hostSocketId/traineeSocketIds
 *  present, NO hostMode boolean); instructorPresent/traineeCount are derived
 *  client-side in the session_state_update handler below. */
interface ServerToClientEvents {
  session_state_update: (session: {
    roomId: string;
    scenarioId: string;
    spacecraftId: string;
    hostSocketId?: string;
    hostedBy?: string;
    instructorSocketId?: string;
    traineeSocketIds?: string[];
    activeFaults?: string[];
    sessionStartTime: number;
  }) => void;
  mirror_state: (payload: MirrorStatePayload) => void;
  host_command: (payload: HostCommandPayload) => void;
  anomaly_triggered: (p: { faultType: string; intensity: number; timestamp: number; injectedBy: string }) => void;
  anomaly_broadcast: (p: { faultType: string; timestamp: number }) => void;
  telecommand_executed: (p: { commandName: string; parameters?: Record<string, unknown>; timestamp: number; executedBy: string; role: MissionRole }) => void;
  error: (payload: RoomErrorPayload) => void;
}

/** Events the client emits (gateway handlers in server.ts consume these). */
interface ClientToServerEvents {
  join_room: (p: { roomId: string; spacecraftId?: string; scenarioId?: string }) => void;
  inject_anomaly: (p: { roomId: string; faultType: string; intensity?: number }) => void;
  clear_faults: (p: { roomId: string }) => void;
  telecommand_uplink: (p: { roomId: string; commandName: string; parameters?: Record<string, unknown> }) => void;
  host_state: (p: MirrorStatePayload) => void;
  host_command: (p: HostCommandIntent) => void;
  /** S1 M-3: explicit host-seat release (host toggles HOST PHYSICS off). */
  host_release: (p: { roomId: string }) => void;
}

/** What a seat sends; the gateway stamps from/role/ts from the JWT. */
export type HostCommandIntent = Omit<HostCommandPayload, 'from' | 'role' | 'ts'>;

type RoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type Listener<T> = (payload: T) => void;
export type SessionStateHandler = Listener<RoomSessionView>;
export type MirrorStateHandler = Listener<MirrorStatePayload>;
export type HostCommandHandler = Listener<HostCommandPayload>;
export type RemoteEffectHandler = Listener<RemoteEffect>;
export type ErrorHandler = Listener<RoomErrorPayload>;
export type ConnectionHandler = Listener<boolean>;

const sessionStateListeners = new Set<SessionStateHandler>();
const mirrorStateListeners = new Set<MirrorStateHandler>();
const hostCommandListeners = new Set<HostCommandHandler>();
const remoteEffectListeners = new Set<RemoteEffectHandler>();
const errorListeners = new Set<ErrorHandler>();
const connectionListeners = new Set<ConnectionHandler>();

let socket: RoomSocket | null = null;
let connecting: Promise<RoomSocket> | null = null;
/** Role of the current seat's token (best-effort UI label). */
let myRole: MissionRole | null = null;
let authRetryUsed = false;
/** ADV-02: the seat-identity token (cached when the room connection minted
 *  it) — journal reads must carry the SEAT's operatorId, which differs from
 *  apiAuth's default console identity when connected in a privileged role. */
let roomTokenCache: string | null = null;
/** ADV-02: the room this seat last joined (from the gateway's session
 *  confirmations) — surfaces the Theater modal's default journal. */
let joinedRoomId: string | null = null;
/** S1 M-5: the exact join_room payload of the last successful join — replayed
 *  on transport reconnect so the seat re-establishes membership before the
 *  upper layers restore hosting/following flags. */
let lastJoinParams: { roomId: string; spacecraftId?: string; scenarioId?: string } | null = null;
/**
 * Role requested for the room token. Privileged roles (instructor/observer)
 * are minted against the TOKEN_REGISTRATION_SECRET entered in the room modal
 * (the gateway fails closed without it — S-01); trainee needs no secret.
 * Default keeps every existing getApiToken() consumer on trainee identity.
 */
let requestedRole: MissionRole = 'trainee';

/**
 * Mint (or reuse) the JWT used for the room socket handshake + REST room
 * calls. Reuses apiAuth's cached trainee token when no privileged role is
 * requested; otherwise mints a dedicated token with the role + secret.
 *
 * SEC-01: the trainee path (getApiToken) sends NO operatorId — the gateway
 * mints a server-side identity and ignores any client name, so a trainee can't
 * pose as another operator for journal/room ownership. The privileged path
 * below DOES send a stable operatorId, but it is legitimate: the gateway only
 * honors a client-supplied operatorId when the registration secret is also
 * valid, and this mint always attaches it. Room ownership (createdBy), the
 * journal reader set and the host seat all key on this operatorId, so the
 * instructor/observer seat needs a STABLE, secret-backed name across re-mints.
 */
async function getRoomToken(): Promise<string | null> {
  if (requestedRole === 'trainee') return getApiToken();
  // Privileged role: mint a fresh token through the same endpoint apiAuth
  // uses, attaching the registration secret. A dedicated cache (module-scope)
  // avoids colliding with apiAuth's trainee-token cache/expiry bookkeeping.
  const body = {
    operatorId: requestedRole === 'instructor' ? 'ROOM-INSTRUCTOR' : 'ROOM-OBSERVER',
    role: requestedRole,
    callsign: requestedRole === 'instructor' ? 'room-instructor' : 'room-observer',
    registrationSecret: instructorSecret,
  };
  const res = await fetch('/api/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Token mint failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { token?: string };
  if (typeof data.token === 'string') roomTokenCache = data.token;
  return typeof data.token === 'string' ? data.token : null;
}

/** Registration secret for privileged-role minting (set by the room UI). */
let instructorSecret: string | undefined;

/** Configure the seat role (and, for privileged roles, the registration
 *  secret) BEFORE getRoomConnection/joinRoom/createRoom. Both are per-session:
 *  disconnectFromRoom() resets them, so a privileged seat must re-supply the
 *  secret after any teardown. */
export function configureRoomRole(role: MissionRole, secret?: string): void {
  requestedRole = role;
  instructorSecret = secret;
  myRole = null; // re-derived on next connect
}

function notify<T>(set: Set<Listener<T>>, payload: T): void {
  for (const l of set) {
    try {
      l(payload);
    } catch (err) {
      console.error('[socketService] listener threw', err);
    }
  }
}

function bindCoreHandlers(s: RoomSocket): void {
  s.on('connect', () => {
    authRetryUsed = false;
    // S1 M-5 fix (audit A10 M-5): reconnect amputation. After a transport
    // reconnect the socket keeps a NEW server-side id — the old room seat,
    // host seat and RBAC membership are GONE. Re-join the remembered room
    // FIRST (before any hosting/following flags are restored by the upper
    // layers), so mirror streams and host_command relays have a live seat
    // again instead of erroring with NOT_IN_ROOM.
    if (lastJoinParams) {
      s.emit('join_room', lastJoinParams);
    }
    notify(connectionListeners, true);
  });
  s.on('disconnect', (reason) => {
    notify(connectionListeners, false);
    if (reason === 'io server disconnect' || reason === 'ping timeout') {
      // Server-side expiry/kick: drop the cached token so the next connect
      // mints a fresh one (auto-reconnect reuses the ORIGINAL auth payload).
      clearApiToken();
    }
  });
  s.on('connect_error', (err) => {
    // Handshake rejections (invalid/expired token) arrive here. Retry ONCE
    // with a freshly minted token, then surface the failure to listeners.
    if (!authRetryUsed) {
      authRetryUsed = true;
      clearApiToken();
      s.disconnect();
      connecting = null;
      void getRoomConnection().catch(() =>
        notify(errorListeners, { code: 'AUTH', message: `Room authentication failed: ${err.message}` })
      );
      return;
    }
    notify(errorListeners, { code: 'CONNECT', message: err.message });
  });

  s.on('session_state_update', (session) => {
    if (session?.roomId) joinedRoomId = session.roomId;
    // S1 m-1: instructorPresent/traineeCount derived client-side from the
    // raw broadcast (the gateway never sends a hostMode boolean — hosting
    // is derived from hostSocketId presence by any consumer that needs it).
    notify(sessionStateListeners, {
      roomId: session.roomId,
      scenarioId: session.scenarioId,
      spacecraftId: session.spacecraftId,
      hostedBy: session.hostedBy,
      instructorPresent: Boolean(session.instructorSocketId),
      traineeCount: session.traineeSocketIds?.length ?? 0,
      activeFaults: session.activeFaults ?? [],
      sessionStartTime: session.sessionStartTime,
    });
  });
  s.on('mirror_state', (payload) => notify(mirrorStateListeners, payload));
  s.on('host_command', (payload) => notify(hostCommandListeners, payload));
  s.on('anomaly_triggered', (p) =>
    notify(remoteEffectListeners, { type: 'anomaly', faultType: p.faultType, intensity: p.intensity, by: p.injectedBy })
  );
  // S1 m-2 fix (audit A10 m-2): anomaly_broadcast was a DEAD event — the
  // server emitted it after every RBAC inject but no client bound it, so
  // follower seats whose anomaly_triggered was missed (join timing, recovery)
  // never saw the fault. Bind it to the SAME remote-effect path so the fault
  // reaches followers (twinStore applies it idempotently — re-injecting an
  // active fault does not grow the fault list, per the gateway's own rule).
  s.on('anomaly_broadcast', (p) =>
    notify(remoteEffectListeners, { type: 'anomaly', faultType: p.faultType, intensity: 1, by: 'room' })
  );
  s.on('telecommand_executed', (p) =>
    notify(remoteEffectListeners, { type: 'command', commandName: p.commandName, parameters: p.parameters ?? {}, by: p.executedBy, role: p.role })
  );
  s.on('error', (payload) => notify(errorListeners, payload));
}

/** The singleton room connection (lazy; resolves after `connect`). */
export async function getRoomConnection(): Promise<RoomSocket> {
  if (socket?.connected) return socket;
  if (connecting) return connecting;

  connecting = (async () => {
    const token = await getRoomToken();
    if (!token) throw new Error('No room token available (gateway unreachable or auth disabled)');
    roomTokenCache = token;
    const s = io(ROOM_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
    socket = s;
    bindCoreHandlers(s);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Room connect timed out')), 10_000);
      s.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      s.once('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    myRole = requestedRole;
    return s;
  })();

  try {
    return await connecting;
  } finally {
    connecting = null;
  }
}

/** Best-effort role label for the current seat (null before first connect). */
export function getRoomRole(): MissionRole | null {
  return myRole;
}

export function isRoomConnected(): boolean {
  return Boolean(socket?.connected);
}

export function onSessionState(cb: SessionStateHandler): () => void {
  sessionStateListeners.add(cb);
  return () => sessionStateListeners.delete(cb);
}

/** ADV-02: the room this seat is joined to (null if no room yet). */
export function getJoinedRoomId(): string | null {
  return joinedRoomId;
}

/**
 * ADV-02: a REST token carrying the SEAT's identity. Journal reads are
 * membership-gated on operatorId; when this console connected to a room in a
 * privileged role the seat identity (e.g. ROOM-INSTRUCTOR) is the one the
 * gateway knows — the default apiAuth token would be denied. Falls back to
 * the default console token when no room connection has been made.
 */
export async function getRoomScopedApiToken(): Promise<string | null> {
  if (roomTokenCache) return roomTokenCache;
  return getApiToken();
}
export function onMirrorState(cb: MirrorStateHandler): () => void {
  mirrorStateListeners.add(cb);
  return () => mirrorStateListeners.delete(cb);
}
export function onHostCommand(cb: HostCommandHandler): () => void {
  hostCommandListeners.add(cb);
  return () => hostCommandListeners.delete(cb);
}
export function onRemoteEffect(cb: RemoteEffectHandler): () => void {
  remoteEffectListeners.add(cb);
  return () => remoteEffectListeners.delete(cb);
}
export function onRoomError(cb: ErrorHandler): () => void {
  errorListeners.add(cb);
  return () => errorListeners.delete(cb);
}
export function onRoomConnectionChange(cb: ConnectionHandler): () => void {
  connectionListeners.add(cb);
  return () => connectionListeners.delete(cb);
}

/** Instructor-only: mint a room via the REST API (JWT in the auth header). */
export async function createRoom(opts: {
  roomId: string;
  scenarioId?: string;
  spacecraftId?: string;
}): Promise<{ ok: boolean; status: number; error?: string }> {
  const token = await getRoomToken();
  if (!token) return { ok: false, status: 0, error: 'No gateway token — is the session service running?' };
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(opts),
    });
    if (res.ok) return { ok: true, status: res.status };
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, status: res.status, error: body.error ?? `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Join a room as the current seat. Resolves when the gateway confirms
 * membership (session_state_update) or rejects with the gateway's error
 * (JOIN_DENIED / NO_INSTRUCTOR / ROOM_FULL / VALIDATION_ERROR / CAPACITY).
 */
export async function joinRoom(roomId: string, spacecraftId?: string, scenarioId?: string): Promise<void> {
  const s = await getRoomConnection();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Join timed out (gateway did not confirm membership)'));
    }, 8000);
    // S1 m-5 fix (audit A10 m-5): the ack must carry THIS seat's confirmation
    // (the gateway broadcasts session_state_update to the whole room on every
    // membership change — a broadcast triggered by ANOTHER seat joining the
    // same room used to resolve our join falsely). The gateway echoes the
    // joiner's own id in instructorSocketId/traineeSocketIds; our socket.id
    // appearing there proves OUR seat was processed.
    const onSession = (session: Parameters<ServerToClientEvents['session_state_update']>[0]) => {
      if (session.roomId !== roomId) return;
      const myId: string = s.id ?? '';
      const mine = session.instructorSocketId === myId || (session.traineeSocketIds ?? []).includes(myId);
      if (!mine) return;
      lastJoinParams = { roomId, spacecraftId, scenarioId };
      cleanup();
      resolve();
    };
    // S1 m-5: scoped to join-related failures only — an unrelated error (a
    // rate-limit warning from another surface) must not fail this join.
    const onError = (err: RoomErrorPayload) => {
      const msg = err.message ?? err.code ?? '';
      if (typeof msg === 'string' && /room|join|instructor|capacity|seat|valid/i.test(msg)) {
        cleanup();
        reject(new Error(msg));
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      s.off('session_state_update', onSession);
      s.off('error', onError);
    };
    s.on('session_state_update', onSession);
    s.on('error', onError);
    s.emit('join_room', { roomId, spacecraftId, scenarioId });
  });
}

/** Host relay: stream the store's latest snapshot (called ~10 Hz while hosting). */
export function sendHostState(payload: MirrorStatePayload): void {
  socket?.emit('host_state', payload);
}

/** Seat relay: propose a twin command to the room's hosting console. */
export function sendHostCommand(cmd: HostCommandIntent): void {
  socket?.emit('host_command', cmd);
}

/** S1 M-3: explicit host-seat release (host toggles HOST PHYSICS off) —
 *  frees the seat for another claimant without waiting for a disconnect. */
export function sendHostRelease(roomId: string): void {
  socket?.emit('host_release', { roomId });
}

/** RBAC path (instructor seat): server-gated anomaly injection. */
export function sendInjectAnomaly(roomId: string, faultType: string, intensity?: number): void {
  socket?.emit('inject_anomaly', { roomId, faultType, intensity });
}

/** RBAC path (instructor seat): server-gated faults clear. */
export function sendClearFaults(roomId: string): void {
  socket?.emit('clear_faults', { roomId });
}

/** RBAC path: telecommand uplink (trainee whitelist enforced server-side). */
export function sendTelecommand(roomId: string, commandName: string, parameters?: Record<string, unknown>): void {
  socket?.emit('telecommand_uplink', { roomId, commandName, parameters });
}

/** Leave the room and tear the socket down (modal close / unmount), clearing
 *  every per-session field so nothing the seat earned survives it. */
export function disconnectFromRoom(): void {
  socket?.disconnect();
  socket = null;
  myRole = null;
  joinedRoomId = null;
  lastJoinParams = null;
  roomTokenCache = null;
  // D-11: on a shared kiosk tab the registration secret and privileged role must
  // not outlive the session that supplied them — they mint instructor tokens.
  requestedRole = 'trainee';
  instructorSecret = undefined;
  authRetryUsed = false;
}
