/**
 * W5B (2026-09-19): useSeatOccupancy — live MCC crew roster for the console
 * tab bar. Feeds the pure seatOccupancy derivation from the multiplayer
 * room's membership.
 *
 * Membership sourcing (socketService is READ-ONLY — this is the "minimal
 * event-subscription" path the task anticipated):
 *  - PRIMARY: the raw `session_state_update` wire payload (typed in
 *    socketService's ServerToClientEvents) carries the gateway's per-seat
 *    socket ids: `instructorSocketId` + `traineeSocketIds[]`. We attach a
 *    listener directly on the singleton socket (via getRoomConnection, only
 *    when isRoomConnected() — never triggering a connect ourselves) and key
 *    the roster by those ids, with `myOperatorId = socket.id` so the isMe
 *    flag compares in the same id space. Honest labels only: the wire never
 *    carries display names, so seats render as INSTRUCTOR / TRAINEE-xxxx
 *    (role + short socket id), never fabricated crew names.
 *  - FALLBACK: socketService's public narrowed accessor `onSessionState`
 *    only exposes instructorPresent + traineeCount (no ids). If a session
 *    update lands before the raw listener is attached, we render the count-
 *    derived roster (correct headcount, no isMe) until the raw payload
 *    arrives. This path is transient in practice.
 *  - NO ROOM: empty roster → every seat renders FREE. Degrades honestly.
 *
 * Known wire limitation (noted, not hacked around): the gateway buckets
 * every non-instructor socket into `traineeSocketIds`, so an OBSERVER seat
 * is indistinguishable from a trainee on the wire and is seated with
 * trainee priority. Fixing that requires a server/shared/ change, which is
 * out of scope here.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getRoomConnection,
  isRoomConnected,
  onRoomConnectionChange,
  onSessionState,
} from '../services/socketService';
import {
  deriveOccupancy,
  type OccupancyResult,
  type SeatMember,
} from '../components/mcc/seatOccupancy';

/** Full wire payload of session_state_update (socketService's raw listener
 *  type — S1 m-1: typed honestly, the wire carries socket ids, no derived
 *  counts). */
interface RawSessionPayload {
  roomId: string;
  scenarioId: string;
  spacecraftId: string;
  hostSocketId?: string;
  hostedBy?: string;
  instructorSocketId?: string;
  traineeSocketIds?: string[];
  activeFaults?: string[];
  sessionStartTime: number;
}

/** Short, stable suffix for a socket id used in display labels. */
function shortId(socketId: string): string {
  return socketId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'SEAT';
}

function rosterFromRaw(payload: RawSessionPayload): SeatMember[] {
  const roster: SeatMember[] = [];
  if (payload.instructorSocketId) {
    roster.push({
      operatorId: payload.instructorSocketId,
      role: 'instructor',
      displayName: `INSTRUCTOR·${shortId(payload.instructorSocketId)}`,
    });
  }
  for (const id of payload.traineeSocketIds ?? []) {
    roster.push({ operatorId: id, role: 'trainee', displayName: `TRAINEE·${shortId(id)}` });
  }
  return roster;
}

/** Count-only fallback roster (no ids on the wire → no isMe, generic labels). */
function rosterFromCounts(payload: Parameters<Parameters<typeof onSessionState>[0]>[0]): SeatMember[] {
  const roster: SeatMember[] = [];
  if (payload.instructorPresent) {
    roster.push({ operatorId: 'seat:instructor', role: 'instructor', displayName: 'INSTRUCTOR' });
  }
  for (let i = 0; i < payload.traineeCount; i++) {
    roster.push({ operatorId: `seat:trainee:${i}`, role: 'trainee', displayName: `TRAINEE ${i + 1}` });
  }
  return roster;
}

const EMPTY_RESULT: OccupancyResult = deriveOccupancy([], null);

/** Live console-seat occupancy for the current multiplayer room. */
export function useSeatOccupancy(): OccupancyResult {
  const [members, setMembers] = useState<SeatMember[]>([]);
  const [myOperatorId, setMyOperatorId] = useState<string | null>(null);
  /** True while the id-bearing raw listener is live (suppresses the
   *  count-only fallback, which would otherwise flicker under it). */
  const rawActiveRef = useRef(false);

  useEffect(() => {
    let disposed = false;
    let detachRaw: (() => void) | null = null;

    const clearRoster = () => {
      rawActiveRef.current = false;
      detachRaw?.();
      detachRaw = null;
      setMembers([]);
      setMyOperatorId(null);
    };

    const attachRaw = () => {
      // Never call getRoomConnection() unconnected — that would MINT a
      // socket this component has no business opening.
      if (!isRoomConnected()) {
        clearRoster();
        return;
      }
      void getRoomConnection()
        .then((s) => {
          if (disposed) return;
          detachRaw?.();
          const handler = (payload: RawSessionPayload) => {
            if (disposed) return;
            rawActiveRef.current = true;
            setMembers(rosterFromRaw(payload));
            setMyOperatorId(s.id ?? null); // socket.id is string|undefined pre-connect
          };
          s.on('session_state_update', handler);
          detachRaw = () => s.off('session_state_update', handler);
        })
        .catch(() => {
          /* connect raced away — fallback listener (if any) keeps counts */
        });
    };

    // Public narrowed accessor: event-driven, latest-in-state.
    const offSession = onSessionState((view) => {
      if (rawActiveRef.current || disposed) return;
      setMembers(rosterFromCounts(view));
      setMyOperatorId(null); // ids not exposed on this path — no fake isMe
    });
    const offConnection = onRoomConnectionChange((connected) => {
      if (connected) attachRaw();
      else clearRoster();
    });

    attachRaw(); // already-connected mount (e.g. modal opened before MCC view)

    return () => {
      disposed = true;
      offSession();
      offConnection();
      detachRaw?.();
    };
  }, []);

  return useMemo(
    () => (members.length === 0 && myOperatorId === null ? EMPTY_RESULT : deriveOccupancy(members, myOperatorId)),
    [members, myOperatorId],
  );
}

export default useSeatOccupancy;
