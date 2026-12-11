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
import { deadlineSignal } from './httpDeadline';
import type {
  HostCommandPayload,
  MirrorStatePayload,
  MissionRole,
  RemoteEffect,
  RoomSessionView,
  RoomErrorPayload,
  ServerToClientEventMap,
  ClientToServerEventMap,
} from '@shared/roomEvents';
import { ENTITLEMENT_CODES } from '@shared/commercial';

// Same-origin as the REST client services (vite dev proxy / reverse proxy).
const ROOM_URL = ''; // socket.io connects to window.location.origin by default

/**
 * W59: deadline on every REST call this module makes.
 *
 * The socket transport has its own timeouts, but these four do not: the
 * privileged token mint is awaited by `getRoomConnection()` BEFORE `io()` is ever
 * called, so the 10 s "Room connect timed out" guard below does not cover it —
 * a hung POST /api/auth/token left the room handshake pending forever with the
 * modal spinning. `createRoom` hung the instructor's modal and `saveCheckpoint`
 * hung the S4 save button. One deadline, minted per attempt (the delete-style
 * 401 retry below and the federated 401 retry both re-issue requests, and a
 * hoisted signal would arrive already spent).
 */
const ROOM_REST_TIMEOUT_MS = 10_000;

// W59/ISS-13: the event contract now lives in @shared/roomEvents and is the
// SAME definition the gateway passes to `new Server<…>()`. These interfaces were
// previously declared HERE, so a payload could drift between client and server
// with nothing to catch it — and a misspelled event name type-checked cleanly on
// both sides. Aliasing the shared maps makes any divergence a compile error.
//
// S1 m-1 note (preserved): the gateway broadcasts its raw RoomSession
// projection (hostSocketId/traineeSocketIds present, NO hostMode boolean);
// instructorPresent/traineeCount are derived client-side in the
// session_state_update handler below.
type ServerToClientEvents = ServerToClientEventMap;
type ClientToServerEvents = ClientToServerEventMap;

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
/** Handshake-failure budget for the CURRENT connection episode. Reset on a
 *  successful `connect` and on teardown — NOT a one-shot flag for the session.
 *  The old boolean was burned by the first failure, so every later failure in
 *  the same episode fell straight through to a dead socket. */
let handshakeFailures = 0;
const MAX_HANDSHAKE_RETRIES = 3;
/** Monotonic connection generation. disconnectFromRoom() bumps it so an
 *  in-flight getRoomConnection() abandons its work instead of installing a
 *  socket after teardown. */
let connectionGeneration = 0;
/** ADV-02: the seat-identity token (cached when the room connection minted
 *  it) — journal reads must carry the SEAT's operatorId, which differs from
 *  apiAuth's default console identity when connected in a privileged role. */
let roomTokenCache: string | null = null;
/** Absolute expiry of `roomTokenCache`, from the gateway's expiresInSeconds. */
let roomTokenExpiresAtMs: number | null = null;
/** Re-mint the seat token this long before it actually expires. */
const ROOM_TOKEN_REFRESH_MARGIN_MS = 60_000;
/** Per-identity credentials handed back ONCE by POST /api/auth/register.
 *  Module memory only — deliberately NOT persisted to web storage. */
let operatorCredentials = new Map<string, string>();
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
/**
 * In-flight privileged mint latch — mirrors apiAuth's `inflightMint`.
 *
 * Without it every `createRoom()` / `getRoomConnection()` call mint fresh
 * (the old code only WROTE roomTokenCache and never read it), burning
 * tokenMintRateLimiter (10 per 10 min) and authRateLimit (20/min), which a
 * 30-student classroom behind one NAT exhausts for everyone. A coalesced
 * latch means concurrent callers share ONE mint.
 */
let roomTokenMintInflight: Promise<string | null> | null = null;

async function getRoomToken(): Promise<string | null> {
  if (requestedRole === 'trainee') return getApiToken();
  if (roomTokenMintInflight) return roomTokenMintInflight;
  const pending = (async (): Promise<string | null> => {
  // Privileged role: mint a fresh token through the same endpoint apiAuth
  // uses, attaching the registration secret. A dedicated cache (module-scope)
  // avoids colliding with apiAuth's trainee-token cache/expiry bookkeeping.
  if (
    roomTokenCache !== null &&
    roomTokenExpiresAtMs !== null &&
    isWithinRoomTokenValidity(Date.now())
  ) {
    return roomTokenCache;
  }
  const operatorId = requestedRole === 'instructor' ? 'ROOM-INSTRUCTOR' : 'ROOM-OBSERVER';
  const body: Record<string, unknown> = {
    operatorId,
    role: requestedRole,
    callsign: requestedRole === 'instructor' ? 'room-instructor' : 'room-observer',
    registrationSecret: instructorSecret,
  };
  // ADV-09: the gateway requires a per-identity `credential` for a REGISTERED
  // name and rejects the shared secret for it. The credential is returned once
  // at registration, so it must be replayed here or every privileged mint
  // fails permanently after the first /api/auth/register. Omitted when we hold
  // none, which preserves the shared-secret bootstrap for unregistered names.
  const credential = operatorCredentials.get(operatorId);
  if (credential) body.credential = credential;
  const res = await fetch('/api/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: deadlineSignal(ROOM_REST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Token mint failed (HTTP ${res.status})`);
  }
  const data = (await res.json().catch(() => null)) as {
    token?: string;
    expiresInSeconds?: number;
  } | null;
  const token = data && typeof data.token === 'string' ? data.token : null;
  if (token !== null) {
    roomTokenCache = token;
    const base = Date.now();
    const lifetimeSec = data && Number.isFinite(data.expiresInSeconds) ? data.expiresInSeconds! : 90 * 60;
    roomTokenExpiresAtMs = Number.isFinite(base) ? base + lifetimeSec * 1000 : null;
    if (roomTokenExpiresAtMs === null) roomTokenCache = token;
  }
  return token;
  })();
  roomTokenMintInflight = pending;
  try {
    return await pending;
  } finally {
    if (roomTokenMintInflight === pending) roomTokenMintInflight = null;
  }
}

/** Registration secret for privileged-role minting (set by the room UI). */
let instructorSecret: string | undefined;

/**
 * W59: is `roomTokenCache` still comfortably inside its lifetime at `nowMs`?
 *
 * The cache read was a bare `Date.now() < expiresAtMs - MARGIN`. Every comparison
 * against a NaN bound is false, so a poisoned `roomTokenExpiresAtMs` read as
 * "expired" — correct by accident here. The inverse is the real hazard: a clock
 * reading of NaN makes the comparison false, so the cache is treated as still
 * valid and a privileged seat keeps handing out a token whose true lifetime
 * cannot be known. Failing CLOSED here (mint a fresh token) is the safe
 * direction for both readings and costs one mint, which the budget above bounds.
 */
function isWithinRoomTokenValidity(nowMs: number): boolean {
  if (!Number.isFinite(nowMs)) return false;
  if (roomTokenExpiresAtMs === null || !Number.isFinite(roomTokenExpiresAtMs)) return false;
  return nowMs < roomTokenExpiresAtMs - ROOM_TOKEN_REFRESH_MARGIN_MS;
}

/** Configure the seat role (and, for privileged roles, the registration
 *  secret) BEFORE getRoomConnection/joinRoom/createRoom. Both are per-session:
 *  disconnectFromRoom() resets them, so a privileged seat must re-supply the
 *  secret after any teardown. */
export function configureRoomRole(role: MissionRole, secret?: string, credential?: string): void {
  requestedRole = role;
  instructorSecret = secret;
  myRole = null; // re-derived on next connect
  if (credential) {
    const id = role === 'instructor' ? 'ROOM-INSTRUCTOR' : 'ROOM-OBSERVER';
    operatorCredentials.set(id, credential);
  }
}

/**
 * ADV-10: does this gateway error mean "the join failed"?
 *
 * The exact codes the gateway emits on the join path
 * (src/server/src/server.ts — join_room / canJoinRoom):
 *   UNAUTHENTICATED, UNAUTHORIZED (GAP-4 stale-session revalidation, which
 *   runs before the join handler), ROOM_NOT_FOUND, ROOM_HAS_INSTRUCTOR,
 *   HANDOVER_NOT_AUTHORIZED, NO_INSTRUCTOR,
 *   ROOM_FULL, JOIN_DENIED, VALIDATION_ERROR, CAPACITY
 * and NOT_IN_ROOM / FORBIDDEN / RATE_LIMITED are NOT join failures.
 *
 * DERIVED, not hand-listed: room admission codes ∪ the shared contract's
 * entitlement codes (`ENTITLEMENT_CODES` in @shared/commercial), minus the
 * explicit exclusions — so a new entitlement refusal code cannot drift in
 * unnoticed. The contract's own comment: an entitlement refusal MUST carry
 * a code the join path classifies, or the client reads it as a generic
 * non-fatal error and hangs until the join timeout.
 */
const ROOM_ADMISSION_CODES = [
  'UNAUTHENTICATED',
  'UNAUTHORIZED',
  'ROOM_NOT_FOUND',
  'ROOM_HAS_INSTRUCTOR',
  'HANDOVER_NOT_AUTHORIZED',
  'NO_INSTRUCTOR',
  'ROOM_FULL',
  'JOIN_DENIED',
  'VALIDATION_ERROR',
  'CAPACITY',
] as const;

const NOT_JOIN_FAILURE_CODES = ['NOT_IN_ROOM', 'FORBIDDEN', 'RATE_LIMITED'] as const;

export const JOIN_FAILURE_CODES: ReadonlySet<string> = new Set<string>([
  ...ROOM_ADMISSION_CODES,
  ...ENTITLEMENT_CODES,
].filter((code) => !(NOT_JOIN_FAILURE_CODES as readonly string[]).includes(code)));

export function isJoinFailure(code: string | undefined, message: string): boolean {
  if (code) return JOIN_FAILURE_CODES.has(code);
  // No structured code: fall back to anchored matches on the gateway's own
  // strings. Deliberately narrow — the old loose regex both missed real
  // failures and aborted unrelated operations.
  return /(?:trainee cap reached|room already has an instructor|no instructor|room not found|room full|already joined|invalid room)/i.test(
    message,
  );
}

/**
 * W59: fan out one event to every listener, isolating BOTH throw classes.
 *
 * THE BUG THIS FIXES
 * ──────────────────
 * `Listener<T>` is typed `(payload: T) => void`, but TypeScript's `void` return
 * type is PERMISSIVE: an `async` callback is assignable to it, and `onX(() => {
 * await … })` is idiomatic at a call site — the signature accepts it silently.
 * The old `try { l(payload) } catch` could only ever see a SYNCHRONOUS throw. An
 * `async` listener returns at its first `await` having produced a pending
 * promise, so every rejection after that point escaped this try/catch entirely
 * and became an UNHANDLED REJECTION that nothing in the console logs, reports,
 * or attributes to any listener.
 *
 * That is not hypothetical discipline-the-caller-can-fix. The `onHostCommand` /
 * `onRemoteEffect` handlers in twinStore had to be rewritten from `async` to
 * sync-plus-an-explicit-`.catch()` for exactly this reason — but that discipline
 * lives in the CALLER, and this module is what every future caller goes through.
 * The guarantee is enforced HERE instead: if a listener returns a thenable, its
 * rejection is caught and logged with the same `[socketService]` prefix a
 * synchronous throw gets.
 *
 * Why the fan-out stays SYNCHRONOUS (no `await`): `notify` runs inside
 * socket.io transport handlers and inside `connect_error`'s retry path, where
 * the rest of the handler must not be reordered behind listener I/O (the token
 * clear, the socket rebuild). The fire-and-forget rejection handler keeps every
 * listener invocation in the transport tick, so a listener that calls setState
 * still does so there.
 */
function notify<T>(set: Set<Listener<T>>, payload: T): void {
  for (const l of set) {
    try {
      const result: unknown = l(payload);
      // Cheap thenable sniff: the overwhelming majority of listeners return
      // undefined, so this costs one typeof. The `.then` FUNCTION check is
      // load-bearing — a listener with an incidental return value
      // (`onX(() => arr.pop())`) hands back an ordinary object, and calling
      // `.then` on it would raise a TypeError that the surrounding catch logs as
      // a listener failure, manufacturing an error for a listener that worked.
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof (result as { then?: unknown }).then === 'function'
      ) {
        void (result as PromiseLike<unknown>).then(undefined, (err: unknown) => {
          console.error('[socketService] async listener rejected', err);
        });
      }
    } catch (err) {
      console.error('[socketService] listener threw', err);
    }
  }
}

/**
 * Retries-exhausted teardown (P1 residual).
 *
 * When the handshake budget is spent, the old code surfaced the error but
 * left the rejected socket installed: `socket` still pointed at a dead
 * transport, `connecting` held a settled promise, and `isRoomConnected()`
 * read true/false against a credential the gateway had just refused. A
 * later `getRoomConnection()` short-circuited on that dead socket or on the
 * settled latch. Tear it down (disconnect + null socket/connecting + bump
 * the generation so any in-flight connect abandons) so the next connect
 * mints from a clean state. The ERROR is surfaced by the caller.
 */
function staleTeardownOnRetriesExhausted(): void {
  const stale = socket;
  socket = null;
  connecting = null;
  connectionGeneration += 1; // abandon any in-flight connect on the dead socket
  // NOTE: handshakeFailures is deliberately NOT reset here. The budget resets
  // on a successful `connect` (bindCoreHandlers), not on teardown — resetting
  // it here would let each "spent" failure immediately re-arm the budget, so
  // a dead gateway becomes an unbounded mint loop (exactly what the budget
  // exists to prevent). The next connect after this teardown starts with the
  // spent budget, and a successful connect resets it.
  stale?.disconnect();
}

function bindCoreHandlers(s: RoomSocket): void {
  s.on('connect', () => {
    handshakeFailures = 0;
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
      // roomTokenCache clear on server disconnect — the privileged room token
      // is a credential too; a kick must not leave a live seat token readable
      // in service state for the next connect to reuse.
      roomTokenCache = null;
      roomTokenExpiresAtMs = null;
    }
  });
  s.on('connect_error', (err) => {
    // Handshake rejections (invalid/expired token) arrive here. The old code
    // retried ONCE per SESSION with a boolean that was burned by the first
    // failure: after a tab slept past the 90-minute expiry, the very first
    // reconnect failure consumed the budget and every subsequent
    // auto-reconnect reused the SAME dead `auth` payload, so the room stayed
    // dead until a manual disconnect. Retry a bounded number of times per
    // episode, and always REBUILD the socket with a freshly minted token.
    if (handshakeFailures < MAX_HANDSHAKE_RETRIES) {
      handshakeFailures += 1;
      clearApiToken();
      roomTokenCache = null;
      roomTokenExpiresAtMs = null;
      const stale = socket;
      socket = null;
      connecting = null;
      connectionGeneration += 1; // abandon any other in-flight connect
      stale?.disconnect();
      void getRoomConnection().catch(() => {
        notify(errorListeners, { code: 'AUTH', message: `Room authentication failed: ${err.message}` });
      });
      return;
    }
    // Retries exhausted: disconnect so the seat does not sit on a dead socket
    // presenting a rejected credential forever, and surface the failure.
    staleTeardownOnRetriesExhausted();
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
  // W59: `anomaly_broadcast` is DELIBERATELY NOT BOUND.
  //
  // It was bound here by an "S1 m-2" fix whose stated goal was recovery: a
  // follower seat that missed `anomaly_triggered` would still see the fault.
  // That goal is already met by a different event — `session_state_update`
  // carries the session's `activeFaults` array (the server's `roomSessionBroadcast`
  // spreads the whole session minus the journal, server.ts:3418-3421) and is
  // re-emitted on join (server.ts:3524), so a seat that joins late or recovers
  // is handed the authoritative fault list, not a stream of past events.
  //
  // Binding it here did not add recovery, it added DOUBLE DELIVERY. The gateway
  // emits BOTH events for one injection, in that order, to the same room
  // (server.ts:3570 and :3573), so every fault reached `twinStore` twice:
  //
  //  - host seat: `injectFault` ran twice — a second `transport.injectFault`
  //    post, and the second call carried the hardcoded `intensity: 1` below,
  //    silently DISCARDING the instructor's chosen intensity;
  //  - follower seat: `journalEvent('inject', …)` ran twice, and `journalEvent`
  //    (twinStore.ts:639) unconditionally does `seq: ++this.missionEventSeq`,
  //    so every injection left a PHANTOM DUPLICATE row in the mission journal —
  //    the evidence chain the AAR and the qualification certificate read.
  //
  // The original justification claimed "twinStore applies it idempotently".
  // That is true of the GATEWAY's `session.activeFaults` array (which dedupes on
  // `includes`), and does not describe the client store, where neither
  // `injectFault` nor `journalEvent` dedupes. The event itself is also a poorer
  // source: by contract it carries no `intensity` and no operator
  // (src/shared/roomEvents.ts:202), so it could only ever deliver a fault with
  // fabricated detail.
  //
  // Pinned by tests/unit/socketService.test.ts (and src/services/socketService.test.ts:355-390),
  // which assert that one injection delivers exactly one remote effect rather than
  // duplicate rows, so a future re-binding that re-adds dedupe upstream still has to
  // keep that count at one.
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
    // Generation guard: if disconnectFromRoom() (or a newer connect attempt)
    // ran while we awaited the mint, this work is abandoned. Without it a
    // teardown during a slow mint still installed a privileged socket.
    const generation = connectionGeneration;
    const token = await getRoomToken();
    if (generation !== connectionGeneration) {
      throw new Error('Room connection aborted (torn down during sign-in)');
    }
    if (!token) throw new Error('No room token available (gateway unreachable or auth disabled)');
    roomTokenCache = token;
    const s = io(ROOM_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
    if (generation !== connectionGeneration) {
      // Lost the race while io() ran — do not install this socket.
      s.disconnect();
      throw new Error('Room connection aborted (torn down during sign-in)');
    }
    socket = s;
    bindCoreHandlers(s);
    installWakeListeners();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        s.off('connect', onConnect);
        s.off('connect_error', onConnectError);
      };
      const onConnect = () => {
        cleanup();
        resolve();
      };
      const onConnectError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const timer = setTimeout(() => {
        cleanup();
        // Rejecting alone leaves Socket.IO trying in the background. Retire
        // this attempt before a manual retry can install a second socket.
        if (socket === s) {
          socket = null;
          s.removeAllListeners();
          s.disconnect();
        }
        reject(new Error('Room connect timed out'));
      }, 10_000);
      s.on('connect', onConnect);
      s.on('connect_error', onConnectError);
    });
    if (generation !== connectionGeneration) {
      s.disconnect();
      throw new Error('Room connection aborted (torn down during sign-in)');
    }
    myRole = requestedRole;
    return s;
  })();

  // W59: only clear the latch if THIS attempt still owns it.
  //
  // The unconditional `connecting = null` used to live here, and it erased work
  // this attempt did not start. The ordering makes that reachable on an ordinary
  // expired-token handshake: `bindCoreHandlers(s)` above installs the persistent
  // `connect_error` handler BEFORE the handshake rejection listener below, so
  // on a handshake failure the persistent handler fires FIRST — it nulls
  // `connecting`, bumps the generation, and kicks off a rebuild whose promise it
  // assigns to `connecting` (P_B). The handshake listener then rejects this attempt
  // (P_A), whose `finally` ran unconditionally and set `connecting = null`,
  // orphaning the in-flight P_B.
  //
  // P_B then runs with no latch: a later `getRoomConnection()` sees
  // `socket === null && connecting === null`, starts P_C, and because both
  // snapshotted the same `connectionGeneration` the generation guard passes for
  // both — so both execute `socket = s`. The first socket is never disconnected:
  // it stays connected with live handlers and the seat receives duplicate
  // `session_state_update` / `mirror_state` / `host_command` until teardown.
  //
  // Comparing identity is what distinguishes "my attempt finished" from "a newer
  // attempt has taken the latch", which a boolean flag cannot express here.
  const mine = connecting;
  try {
    return await mine;
  } finally {
    if (connecting === mine) connecting = null;
  }
}

/** Best-effort role label for the current seat (null before first connect). */
export function getRoomRole(): MissionRole | null {
  return myRole;
}

export function isRoomConnected(): boolean {
  return Boolean(socket?.connected);
}

/**
 * Sleep/wake recovery. A backgrounded tab loses its room connection, and on
 * wake socket.io reconnects with the ORIGINAL `auth` payload — a token that may
 * have expired hours earlier. The old code had no visibility listener at all
 * (grep: 0 hits), so a 2-hour rehearsal could end with a silently dead room.
 *
 * On wake we re-mint and rebuild. The `connect` handler replays
 * `lastJoinParams`, so the seat re-establishes its room membership.
 */
let wakeListenersInstalled = false;

/**
 * W56: a budget on wake-triggered re-authentication.
 *
 * `onWake` is wired to BOTH `visibilitychange` and `online`, and those two are
 * routinely fired for the same recovery — a tab restored from the background with
 * the interface up, or a machine that drops and restores its NIC. Each call tore
 * down the socket, cleared the token cache and minted a fresh room token. A single
 * user-visible recovery could therefore mint several tokens, and a flapping link
 * (or a machine whose `online` event repeats) could do so unboundedly: each cycle
 * is an authenticated POST against the gateway. That is an amplification the client
 * controls, so it is budgeted here.
 *
 * The budget is a sliding window rather than a lifetime cap, because the whole
 * point of the wake path is to keep working across a long rehearsal — a hard
 * lifetime cap would leave a reconnecting seat permanently unable to recover.
 *
 * The decision is a PURE function so it can be pinned directly: `onWake` is a
 * module-private closure that is only reachable through real DOM events, and a
 * budget that can only be tested by dispatching `visibilitychange` twice is a budget
 * nobody verifies. `WAKE_REAUTH_MIN_INTERVAL_MS` is exported for the same reason.
 */
export const WAKE_REAUTH_MIN_INTERVAL_MS = 30_000;

/** Last accepted wake re-auth (epoch ms). Module-private state, not exported. */
let lastWakeReauthAtMs = -Infinity;

/**
 * Whether a wake observed at `nowMs` is allowed to re-authenticate.
 *
 * Pure: it takes the clock and the last accepted wake as arguments so the sliding
 * window is testable without faking global time or dispatching DOM events.
 * Callers must only apply the answer (assign `lastWakeReauthAtMs`) when it is true.
 */
export function shouldReauthOnWake(
  nowMs: number,
  lastWakeReauthMs: number,
  minIntervalMs: number = WAKE_REAUTH_MIN_INTERVAL_MS,
): boolean {
  if (!Number.isFinite(nowMs)) return false;
  if (!Number.isFinite(lastWakeReauthMs)) return true; // first wake ever
  return nowMs - lastWakeReauthMs >= minIntervalMs;
}

function installWakeListeners(): void {
  if (wakeListenersInstalled || typeof document === 'undefined') return;
  wakeListenersInstalled = true;
  const onWake = () => {
    // Only act when the tab is actually visible again, and only if this seat
    // believes it is in a room.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (!lastJoinParams) return;
    if (!shouldReauthOnWake(Date.now(), lastWakeReauthAtMs)) return;
    clearApiToken();
    roomTokenCache = null;
    roomTokenExpiresAtMs = null;
    const stale = socket;
    socket = null;
    connecting = null;
    connectionGeneration += 1;
    stale?.disconnect();
    void getRoomConnection()
      .then(() => {
        // Stamp ONLY on success: a failed re-auth must not consume the wake
        // budget, or the next wake is refused for a full window while the
        // seat is still dead. Stamping here (not before the attempt) means a
        // flapping link that keeps failing re-auths at most once per window.
        lastWakeReauthAtMs = Date.now();
      })
      .catch(() => {
        /* surfaced through the normal connection listeners */
      });
  };
  document.addEventListener('visibilitychange', onWake);
  if (typeof window !== 'undefined') window.addEventListener('online', onWake);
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
  // Route through the expiry-tracked path rather than returning the raw cache:
  // this token feeds journal reads AND every federated call, and there is no
  // clearApiToken-on-401 anywhere on those paths, so an instructor seat 401'd
  // permanently after 90 minutes.
  if (requestedRole === 'trainee') return getApiToken();
  return getRoomToken();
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
  const doFetch = (bearer: string) =>
    fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify(opts),
      signal: deadlineSignal(ROOM_REST_TIMEOUT_MS),
    });
  try {
    let res = await doFetch(token);
    if (res.status === 401) {
      // Stale/rejected credential, not a plan refusal: drop both caches and
      // re-mint exactly once, same as commercialService.gatedFetch. A second
      // failure is surfaced as the refusal it is.
      clearApiToken();
      roomTokenCache = null;
      roomTokenExpiresAtMs = null;
      const fresh = await getRoomToken();
      if (fresh && fresh !== token) res = await doFetch(fresh);
      else if (fresh === token) {
        // The cache still hands back the same (rejected) credential — do not
        // loop; fall through to the refusal below.
      }
    }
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
    // joinRoom settle on disconnect (P1 residual): if the transport drops
    // mid-join, the join must settle (reject) rather than hang until the 8 s
    // timeout — a dead seat holding a pending join promise blocked the room
    // modal from recovering on exactly the path that needed it.
    let settled = false;
    const onDisconnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Join failed: room connection disconnected before membership was confirmed'));
    };
    const settleResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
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
      settleResolve();
    };
    // S1 m-5: scoped to join-related failures only — an unrelated error (a
    // rate-limit warning from another surface) must not fail this join.
    const onError = (err: RoomErrorPayload) => {
      const msg = err.message ?? err.code ?? '';
      // ADV-10: the old regex `/room|join|instructor|capacity|seat|valid/i`
      // both MISSED and FALSELY matched real gateway errors:
      //  - missed  ROOM_FULL ('Trainee cap reached (16)' — no matched substring)
      //  - missed  UNAUTHENTICATED ('Socket missing JWT payload')
      //  - falsely matched FORBIDDEN ('Only instructor role may inject
      //    anomalies') and NOT_IN_ROOM, so an instructor's OWN inject was
      //    reported as a join failure.
      // Prefer the structured `code`; fall back to an anchored message match.
      if (isJoinFailure(err.code, msg)) {
        settleReject(new Error(msg));
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      s.off('session_state_update', onSession);
      s.off('error', onError);
      s.off('disconnect', onDisconnect);
    };
    s.on('session_state_update', onSession);
    s.on('error', onError);
    s.on('disconnect', onDisconnect);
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

// ── S4 (W56+1): checkpoint persistence REST API ────────────────────────────

// W59: SaveCheckpointPayload / RestoreCheckpointResponse were declared-only shapes
// with no local binding — saveCheckpoint() / restoreCheckpoint() build their request
// and response objects inline. Dead interfaces in a hot module just add parse cost,
// so they are removed rather than exported-for-hypothetical-future-use.

/** POST /api/checkpoints/:roomId/save — persist instructor checkpoint to server. */
export async function saveCheckpoint(roomId: string, checkpoint: unknown): Promise<void> {
  // W59: the ROOM-SCOPED token, not the default console token. Checkpoint writes
  // are room-scoped and RBAC-gated, and this module's own ADV-02 note (:600-605)
  // states the rule: the gateway knows this seat by the identity minted at
  // `join_room`, so a default `apiAuth` token is denied for an instructor seat.
  // `createRoom` already uses this accessor; these two were the outliers.
  const token = await getRoomScopedApiToken();
  if (!token) throw new Error('Not signed in — missing session token');
  const headers = new Headers({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
  const res = await fetch(`/api/checkpoints/${encodeURIComponent(roomId)}/save`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ checkpoint }),
    signal: deadlineSignal(ROOM_REST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => 'Unknown error saving checkpoint');
    throw new Error(`Failed to save checkpoint: ${msg}`);
  }
}

/** GET /api/checkpoints/:roomId/latest — restore most recent checkpoint for room. */
export async function restoreCheckpoint(roomId: string): Promise<{ ok: true; seed: unknown } | { ok: false; message: string }> {
  // Room-scoped token — see saveCheckpoint above. Both functions are the ONLY two
  // room-scoped REST callers that were still using the console-wide identity.
  const token = await getRoomScopedApiToken();
  if (!token) return { ok: false, message: 'Not signed in' };
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  const res = await fetch(`/api/checkpoints/${encodeURIComponent(roomId)}/latest`, {
    headers,
    signal: deadlineSignal(ROOM_REST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => 'Unknown error restoring checkpoint');
    return { ok: false, message: `Failed to restore checkpoint: ${msg}` };
  }
  const data = (await res.json().catch(() => null)) as {
    ok: boolean;
    seed?: unknown;
    message?: string;
  } | null;
  if (!data) return { ok: false, message: 'Checkpoint response was not valid JSON' };
  return data.ok ? { ok: true, seed: data.seed! } : { ok: false, message: data.message || 'Checkpoint not found' };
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
  // disconnectFromRoom clearApiToken (P2 residual): the seat's trainee token is
  // also per-session state. Leaving it cached meant the NEXT occupant of a
  // shared kiosk tab inherited the previous seat's identity until it expired —
  // the same D-11 hazard as the privileged secret below it. Drop it here.
  clearApiToken();
  // Invalidate any in-flight getRoomConnection(). The old teardown reset six
  // fields but NOT `connecting`, and getRoomConnection awaits getRoomToken()
  // BEFORE assigning `socket`. So: operator clicks CONNECT (slow mint), closes
  // the modal — `socket?.disconnect()` is a no-op on null, the D-11 wipe clears
  // the secret — then the suspended body resumes, io()s with the ALREADY-MINTED
  // INSTRUCTOR token and connects. That was both a D-11 bypass and a credential
  // leak past teardown.
  connectionGeneration += 1;
  connecting = null;
  myRole = null;
  joinedRoomId = null;
  lastJoinParams = null;
  roomTokenCache = null;
  roomTokenExpiresAtMs = null;
  // D-11: on a shared kiosk tab the registration secret, the per-identity
  // credential and the privileged role must not outlive the session that
  // supplied them — they mint instructor tokens.
  requestedRole = 'trainee';
  instructorSecret = undefined;
  operatorCredentials.clear();
  handshakeFailures = 0;
}
