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
 * The gateway emits `RoomSessionBroadcast` (server.ts:2935 =
 * `Omit<RoomSession, 'journal'|'journalSeq'|'journalReaders'|'lastMirrorSampleAtMs'>`),
 * which carries the raw seat ids - `instructorSocketId`, `traineeSocketIds`,
 * `hostSocketId` - and no counts, no hostMode boolean. socketService's
 * `session_state_update` handler (socketService.ts:303-318) is the ONLY
 * producer of this interface: it derives the two count fields below and is
 * typed against this shape via `SessionStateHandler`.
 *
 * So `instructorPresent` / `traineeCount` are load-bearing client projections,
 * not phantom fields: MultiplayerRoomModal.tsx:306-307 renders them and
 * useSeatOccupancy.ts:81-84 builds its count-only fallback roster from them.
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
