/**
 * ENH-07: typed contract for the multiplayer room layer (web ⇄ session gateway).
 *
 * The gateway relays two families of events:
 *
 *  1. Mirror stream (host → room). The HOSTING console owns the physics twin
 *     (ENH-03's worker/transport); every other seat receives its snapshots and
 *     renders them through the SAME store render path as local telemetry
 *     (ENH-01 slices). This is the single-writer rule: exactly one console per
 *     room applies physics, so scenario timers never double-fire.
 *
 *  2. Host commands (seat → room). A remote seat (e.g. the instructor at a
 *     second console) sends inject/clear/command intents; the HOST applies them
 *     against its twin. The RBAC-gated server events (inject_anomaly,
 *     telecommand_uplink, clear_faults) ALSO land on the host as
 *     remote-effect events — the host is the one process that turns any of
 *     them into twin mutations.
 *
 * Server-side events are zod-validated in server.ts; this module is the shared
 * TYPE layer so client and server cannot drift (ENH-10 lesson, applied to the
 * socket surface).
 */

/** The three gateway roles (matches the JWT `role` claim). */
export type MissionRole = 'instructor' | 'trainee' | 'observer';

/** Event names the gateway accepts FROM clients. */
export type ClientToServerEvent =
  | 'join_room'
  | 'inject_anomaly'
  | 'clear_faults'
  | 'telecommand_uplink'
  /** ENH-07 host relay: 10 Hz physics snapshot from the hosting console. */
  | 'host_state'
  /** ENH-07 host relay: a seat-proposed twin command (membership-gated). */
  | 'host_command'
  /** S1 M-3: explicit host-seat release (host toggles HOST PHYSICS off). */
  | 'host_release';

/** Event names the gateway pushes TO clients. */
export type ServerToClientEvent =
  | 'session_state_update'
  | 'anomaly_triggered'
  | 'anomaly_broadcast'
  | 'telecommand_executed'
  | 'error'
  /** ENH-07: mirrored physics snapshot (sent to every seat EXCEPT the host). */
  | 'mirror_state'
  /** ENH-07: a twin command proposed by another seat (host applies it). */
  | 'host_command';

/** Snapshot pushed by the hosting console at the store's snapshot cadence (~10 Hz). */
export interface MirrorStatePayload {
  /** SatelliteState (structure-validated server-side as a plain object). */
  state: unknown;
  /** AlarmItem[]. */
  alarms: unknown;
  missionTimeSeconds: number;
  /** operatorId of the hosting console. */
  from: string;
  /** Gateway receive timestamp (drives the client's mirror-freshness badge). */
  ts: number;
}

/** The twin-mutating intents a seat can propose to the host. */
export type HostCommandKind = 'inject' | 'clear' | 'command';

export interface HostCommandPayload {
  kind: HostCommandKind;
  /** `inject`: fault name (server validates charset; host normalizes vocabulary). */
  faultType?: string;
  /** `inject`: 0–2. */
  intensity?: number;
  /** `command`: uplink command name (server validates charset). */
  commandName?: string;
  /** `command`: parameters object. */
  parameters?: Record<string, unknown>;
  from: string;
  role: MissionRole;
  ts: number;
}

/** Server-emitted effects the host must apply locally (RBAC path + host relay). */
export type RemoteEffect =
  | { type: 'anomaly'; faultType: string; intensity: number; by: string }
  | { type: 'command'; commandName: string; parameters: Record<string, unknown>; by: string; role: MissionRole };

/**
 * The CLIENT-ENRICHED room view the seats render (headcount, active faults,
 * room config). K6R-13: this is NOT the gateway's wire shape.
 *
 * The gateway emits `RoomSessionBroadcast` (server.ts =
 * `Omit<RoomSession, 'journal'|'journalSeq'|'journalReaders'|'lastMirrorSampleAtMs'>`,
 * re-verified at server.ts:3549 on 2026-10-13),
 * which carries the raw seat ids - `instructorSocketId`, `traineeSocketIds`,
 * `hostSocketId` - and no counts, no hostMode boolean. socketService's
 * `session_state_update` handler (socketService.ts, re-verified at :361-376 on
 * 2026-10-13) is the ONLY
 * producer of this interface: it derives the two count fields below and is
 * typed against this shape via `SessionStateHandler`.
 *
 * So `instructorPresent` / `traineeCount` are load-bearing client projections,
 * not phantom fields: MultiplayerRoomModal.tsx (re-verified at :506-507 on
 * 2026-10-13) renders them and
 * useSeatOccupancy.ts (re-verified at :79-88 on 2026-10-13) builds its count-only
 * fallback roster from them.
 * Dropping them from this interface would break those readers; adding them to
 * the gateway broadcast would be dead data the handler immediately overwrites.
 */
export interface RoomSessionView {
  roomId: string;
  scenarioId: string;
  spacecraftId: string;
  /**
   * S1 m-1 (audit A10 m-1): honest contract. The gateway's broadcast carries
   * NO hostMode boolean — the server derives hosting from `hostSocketId`
   * presence. The client derives "this seat is hosting" from its own
   * twinStore, and "someone else hosts" from `hostedBy`. This field is
   * kept OPTIONAL purely as a pass-through of the raw broadcast (never
   * populated by the gateway); new code must NOT read it.
   * @deprecated use hostedBy / local twinStore.isHosting() instead
   */
  hostMode?: boolean;
  hostedBy?: string;
  instructorPresent: boolean;
  traineeCount: number;
  activeFaults: string[];
  sessionStartTime: number;
}

/**
 * W59/ISS-13: the payload-typed socket contract, single-sourced.
 *
 * Until now this file declared only NAME unions (`ClientToServerEvent` is a
 * union of string literals). The server imported just `MissionRole` and built
 * `new Server(server, …)` with NO type arguments, so every `socket.on('…')` and
 * `io.to(…).emit('…')` was an untyped string. The client kept its own
 * payload-typed interfaces inline in `socketService.ts`.
 *
 * The result: a misspelled event name compiled cleanly on BOTH sides and failed
 * silently at runtime, and the two payload definitions could drift with nothing
 * to catch it.
 *
 * These two maps are the contract. The server passes them to `new Server<…>` so
 * every emit/on is checked; the client passes them to `Socket<…>` so every
 * listener and emit is checked against the same definition. A name that is not
 * a key here is now a compile error on both sides.
 */
export interface RoomErrorPayload {
  code: string;
  /**
   * Human-readable text. OPTIONAL because the gateway's validation-error
   * emissions carry only `{ code, details }` (a zod flatten) — the code is the
   * stable contract and the details are the diagnostic. Typing `message` as
   * required surfaced ~25 pre-existing call sites that legitimately omit it.
   */
  message?: string;
  details?: unknown;
}

/** Events the gateway pushes TO seats, with their payloads. */
/**
 * The wire shape the gateway broadcasts for a room: the full session MINUS the
 * fields that are server-internal and must never leave the process.
 *
 * Declared structurally here rather than derived from the server's `RoomSession`
 * (which is `Omit<…>`-ed into a `RoomSessionBroadcast` alias in server.ts)
 * because `RoomSession` is a server-side type that carries journal internals.
 * A structural type keeps the shared package free of server types while still
 * describing the wire contract precisely — `journal`, `journalSeq`,
 * `journalReaders` and `lastMirrorSampleAtMs` are omitted ON PURPOSE: the
 * journal is served by the membership-gated GET /api/rooms/:id/journal route,
 * not broadcast to every seat.
 */
export type RoomSessionBroadcast = {
  roomId: string;
  scenarioId: string;
  spacecraftId: string;
  createdBy: string;
  sessionStartTime: number;
  createdAt: number;
  traineeSocketIds: string[];
  instructorSocketId?: string;
  hostSocketId?: string;
  hostedBy?: string;
  activeFaults: string[];
  /**
   * K6R-13 honesty note (2026-10-13): the server's `RoomSession` has since
   * grown further wire fields that ride this broadcast (e.g. `instructorOperatorId`,
   * `handover`) WITHOUT being listed above — the catch-all below is what keeps
   * the structural copy from rejecting them. No client reader consumes them
   * today (verified: the session_state_update handler derives its projection
   * from the listed fields only). This is NOT a promise that the field list
   * above is exhaustive; it is a promise about the NAMED fields' shapes.
   */
  [k: string]: unknown;
};

export interface ServerToClientEventMap {
  // NOTE: this is the WIRE shape the gateway broadcasts, NOT `RoomSessionView`.
  // `RoomSessionView` is the client's richer local projection — it adds
  // `instructorPresent` / `traineeCount`, which the client DERIVES from the
  // broadcast (S1 m-1) rather than receiving. Typing this as RoomSessionView
  // was wrong: it made the server's legitimate broadcast look like it was
  // missing fields it was never supposed to send.
  session_state_update: (session: RoomSessionBroadcast) => void;
  mirror_state: (payload: MirrorStatePayload) => void;
  host_command: (payload: HostCommandPayload) => void;
  anomaly_triggered: (p: {
    faultType: string;
    intensity: number;
    timestamp: number;
    injectedBy: string;
  }) => void;
  anomaly_broadcast: (p: { faultType: string; timestamp: number }) => void;
  telecommand_executed: (p: {
    commandName: string;
    parameters?: Record<string, unknown>;
    timestamp: number;
    executedBy: string;
    role: MissionRole;
  }) => void;
  error: (payload: RoomErrorPayload) => void;
}

/** What a seat sends; the gateway stamps from/role/ts from the JWT. */
export type HostCommandIntentShape = Omit<HostCommandPayload, 'from' | 'role' | 'ts'>;

/** Events a seat emits TO the gateway, with their payloads. */
export interface ClientToServerEventMap {
  join_room: (p: { roomId: string; spacecraftId?: string; scenarioId?: string }) => void;
  inject_anomaly: (p: { roomId: string; faultType: string; intensity?: number }) => void;
  clear_faults: (p: { roomId: string }) => void;
  telecommand_uplink: (p: {
    roomId: string;
    commandName: string;
    parameters?: Record<string, unknown>;
  }) => void;
  host_state: (p: MirrorStatePayload) => void;
  host_command: (p: HostCommandIntentShape) => void;
  /** S1 M-3: explicit host-seat release (host toggles HOST PHYSICS off). */
  host_release: (p: { roomId: string }) => void;
}

/**
 * Compile-time proof that the NAME unions above still agree with the payload
 * maps. A key added to one and not the other fails here rather than at a call
 * site three files away — this is what keeps the legacy unions and the typed
 * maps from drifting apart.
 */
type _NamesAgree =
  Exclude<ServerToClientEvent, keyof ServerToClientEventMap> extends never
    ? Exclude<keyof ServerToClientEventMap, ServerToClientEvent> extends never
      ? true
      : never
    : never;
type _ClientNamesAgree =
  Exclude<ClientToServerEvent, keyof ClientToServerEventMap> extends never
    ? Exclude<keyof ClientToServerEventMap, ClientToServerEvent> extends never
      ? true
      : never
    : never;
export const ROOM_EVENT_NAMES_AGREE: [_NamesAgree, _ClientNamesAgree] = [true, true];
