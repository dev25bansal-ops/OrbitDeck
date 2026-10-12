/**
 * W59 — `useSeatOccupancy`, the live MCC crew roster for the console tab bar.
 * The hook was at 0% coverage, and it is the most subtle file in `src/hooks/`:
 * an effect that subscribes to two socketService channels, resolves a PROMISE
 * to attach a third listener on the socket, races that promise against unmount,
 * and keeps a ref (`rawActiveRef`) that decides which of two competing sources
 * is allowed to paint. Every one of those is a place where a stale roster
 * becomes a stale seat badge an operator acts on.
 *
 * WHAT IS REAL vs. FAKED — stated up front, because this suite mocks a module:
 * `services/socketService` is mocked (it opens real sockets and is not my
 * folder; MccWorkspace.test.tsx mocks the hook itself, which leaves the hook
 * untested, and the pure derivation is already covered by
 * `components/mcc/seatOccupancy.test.ts`). What is REAL: the hook under test,
 * its effect, its cleanup, and the genuine `deriveOccupancy` it calls. The
 * mock is a controllable fake socket, which is precisely what makes the race
 * cases reachable instead of hypothetical.
 *
 * The behaviours pinned, each of which is a real defect class for this hook:
 *
 *   1. NO ROOM → every seat renders FREE. The degraded state must be honest,
 *      not a stale roster from the last room.
 *   2. THE RAW PATH WINS. Once the id-bearing `session_state_update` listener
 *      is live, the count-only fallback is suppressed — otherwise a late
 *      fallback event would overwrite a precise roster with generic stubs and
 *      every `isMe` flag would go false, un-marking the operator's own seat.
 *   3. DISCONNECT CLEARS. Losing the room empties the roster; keeping it would
 *      show the previous room's crew at this console's desks.
 *   4. THE PROMISE RACE. `getRoomConnection()` is async; if the component
 *      unmounts (or the room drops) before it resolves, the continuation must
 *      NOT attach a listener to a socket nobody will ever detach — and must not
 *      setState after unmount. Both are pinned below.
 *   5. NO SETSTATE IN A RENDER LOOP, and the memo is keyed on the real inputs.
 *
 * House style: plain assertions, no jest-dom matchers.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSeatOccupancy } from './useSeatOccupancy';
import { SEAT_ORDER, type OccupancyResult } from '../components/mcc/seatOccupancy';

/**
 * The fake socket. `getRoomConnection()` returns a promise WE control, so the
 * unmount-before-resolve race is a matter of resolving it at the right moment
 * rather than of winning a timing contest.
 */
const sock = vi.hoisted(() => ({
  id: 'SOCK-ME' as string | undefined,
  /** Raw `session_state_update` handlers currently attached. */
  rawHandlers: [] as Array<(p: unknown) => void>,
  /** Resolvers for every outstanding getRoomConnection() call. */
  pending: [] as Array<{ resolve: (s: unknown) => void; reject: (e: unknown) => void }>,
  connected: false,
}));

/** socketService's two narrow public channels, captured so we can drive them. */
const channels = vi.hoisted(() => ({
  sessionCbs: new Set<(v: unknown) => void>(),
  connCbs: new Set<(v: boolean) => void>(),
  sessionAdds: 0,
  connAdds: 0,
  sessionRemoves: 0,
  connRemoves: 0,
}));

vi.mock('../services/socketService', () => ({
  isRoomConnected: () => sock.connected,
  getRoomConnection: () =>
    new Promise((resolve, reject) => {
      sock.pending.push({ resolve, reject });
    }),
  onSessionState: (cb: (v: unknown) => void) => {
    channels.sessionAdds += 1;
    channels.sessionCbs.add(cb);
    return () => {
      channels.sessionRemoves += 1;
      channels.sessionCbs.delete(cb);
    };
  },
  onRoomConnectionChange: (cb: (v: boolean) => void) => {
    channels.connAdds += 1;
    channels.connCbs.add(cb);
    return () => {
      channels.connRemoves += 1;
      channels.connCbs.delete(cb);
    };
  },
}));

/** Everything the probe saw. */
const sink = vi.hoisted(() => ({
  renders: 0,
  results: [] as OccupancyResult[],
}));

function Probe() {
  const result = useSeatOccupancy();
  // W59: render-phase push into a module-local measurement buffer — the
  // subject of this suite is what React committed on render N. Nothing
  // renders from `sink`.
  // oxlint-disable-next-line react/immutability
  sink.renders += 1;
  // oxlint-disable-next-line react/immutability
  sink.results.push(result);
  return null;
}

const last = (): OccupancyResult => sink.results[sink.results.length - 1]!;

/** Labels currently shown, keyed by seat id — how the tab bar renders them. */
const labels = (): Record<string, string | null> =>
  Object.fromEntries(SEAT_ORDER.map((s) => [s, last().seats[s]?.occupant ?? null]));

/** Occupied seat count — the operator's "how many people are in this room". */
const occupied = (): number => SEAT_ORDER.filter((s) => last().seats[s] !== null).length;

/** Fire the raw socket `session_state_update` to every attached handler. */
function emitRaw(payload: Record<string, unknown>): void {
  for (const h of [...sock.rawHandlers]) h(payload);
}

/** Fire socketService's narrowed count-only session channel. */
function emitSession(view: Record<string, unknown>): void {
  for (const cb of [...channels.sessionCbs]) cb(view);
}

/** Fire a room connection transition. */
function emitConnection(connected: boolean): void {
  sock.connected = connected;
  for (const cb of [...channels.connCbs]) cb(connected);
}

/** Resolve the outstanding getRoomConnection() promise with the fake socket. */
async function resolveSocket(): Promise<void> {
  const pending = sock.pending.shift();
  if (!pending) throw new Error('no outstanding getRoomConnection() to resolve');
  pending.resolve({
    id: sock.id,
    on: (event: string, handler: (p: unknown) => void) => {
      if (event === 'session_state_update') sock.rawHandlers.push(handler);
    },
    off: (event: string, handler: (p: unknown) => void) => {
      if (event === 'session_state_update') {
        const i = sock.rawHandlers.indexOf(handler);
        if (i !== -1) sock.rawHandlers.splice(i, 1);
      }
    },
  });
  // Let the await in the hook's .then() run.
  await act(async () => {});
}

/** Mount and, when connected, attach the raw listener. */
async function mount(opts: { connected?: boolean } = {}): Promise<void> {
  sock.connected = opts.connected ?? false;
  render(<Probe />);
  if (sock.connected) await resolveSocket();
}

const SESSION = {
  roomId: 'ROOM-1',
  scenarioId: 'pslv-c59',
  spacecraftId: 'PSLV-C59',
  sessionStartTime: 1_700_000_000_000,
};

beforeEach(() => {
  sink.renders = 0;
  sink.results = [];
  sock.id = 'SOCK-ME';
  sock.rawHandlers = [];
  sock.pending = [];
  sock.connected = false;
  channels.sessionCbs.clear();
  channels.connCbs.clear();
  channels.sessionAdds = 0;
  channels.connAdds = 0;
  channels.sessionRemoves = 0;
  channels.connRemoves = 0;
});

afterEach(() => {
  cleanup();
});

describe('useSeatOccupancy — no room', () => {
  it('renders every seat FREE rather than a stale or invented roster', async () => {
    await mount();
    expect(occupied()).toBe(0);
    expect(last().overflowCount).toBe(0);
    for (const s of SEAT_ORDER) expect(labels()[s], s).toBeNull();
  });

  it('does NOT call getRoomConnection when disconnected (never mint a socket)', async () => {
    // The hook's own comment: an unconnected getRoomConnection() would open a
    // socket this component has no business opening. With nobody in the room,
    // the console must be a pure observer.
    await mount({ connected: false });
    expect(sock.pending, 'getRoomConnection was called while disconnected').toHaveLength(0);
    expect(sock.rawHandlers, 'a raw listener was attached with no room').toHaveLength(0);
  });
});

describe('useSeatOccupancy — the count-only fallback channel', () => {
  it('renders an id-less roster from counts (correct headcount, no isMe)', async () => {
    await mount({ connected: false });
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 2 });
    });
    expect(occupied()).toBe(3);
    // Labels are the honest count-derived stubs: the wire carries no ids.
    expect(labels().FLIGHT).toBe('INSTRUCTOR');
    expect(labels().GNC).toBe('TRAINEE 1');
    expect(labels().EPS).toBe('TRAINEE 2');
    // No ids on this path, so NO seat can claim to be me — inventing an isMe
    // would badge a stranger's desk as this operator's. Empty seats are null
    // (no flag at all), which is the honest reading, so check only occupied
    // seats and treat a missing flag on an OCCUPIED seat as the defect.
    for (const s of SEAT_ORDER) {
      const occ = last().seats[s];
      if (occ === null) continue;
      expect(occ.isMe, `seat ${s} claimed isMe with no id on the wire`).toBe(false);
    }
  });

  it('goes back to all-FREE when the room reports no instructor and no trainees', async () => {
    await mount({ connected: false });
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 2 });
    });
    expect(occupied()).toBe(3);
    act(() => {
      emitSession({ instructorPresent: false, traineeCount: 0 });
    });
    expect(occupied()).toBe(0);
  });
});

describe('useSeatOccupancy — the raw id-bearing path', () => {
  it('seats by socket id and marks the local seat isMe', async () => {
    await mount({ connected: true });
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: ['SOCK-ME', 'SOCK-OTHER'] });
    });
    expect(occupied()).toBe(3);
    // The instructor pins to FLIGHT by the derivation's own rule.
    expect(labels().FLIGHT).toContain('INSTRUCTOR');
    // MY seat is flagged, and the flag is keyed on socket id in the same id
    // space the wire uses (SOCK-ME is what getRoomConnection resolves to).
    const mine = SEAT_ORDER.filter((s) => last().seats[s]?.isMe);
    expect(mine, 'no seat was flagged as this operator').toHaveLength(1);
    expect(last().seats[mine[0]!]?.operatorId).toBe('SOCK-ME');
  });

  it('labels seats from a short socket id, never a fabricated crew name', async () => {
    await mount({ connected: true });
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'abc123def456', traineeSocketIds: [] });
    });
    // The wire never carries display names, so the badge is role + short id.
    expect(labels().FLIGHT).toBe('INSTRUCTOR·ABC1');
  });

  it('SUPPRESSES the count-only fallback once the raw path is live', async () => {
    // The load-bearing ordering rule. If a late count-only event painted over
    // a precise roster, every seat would be relabelled with generic stubs AND
    // this operator's own seat would lose its isMe flag — the operator would
    // stop seeing themselves in the room they are sitting in.
    await mount({ connected: true });
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: ['SOCK-ME'] });
    });
    expect(occupied()).toBe(2);
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 5 });
    });
    // Still the raw roster — two seats, real ids, isMe intact.
    expect(occupied(), 'the fallback overwrote a live raw roster').toBe(2);
    const mine = SEAT_ORDER.filter((s) => last().seats[s]?.isMe);
    expect(mine, 'the fallback stripped the local isMe flag').toHaveLength(1);
  });

  it('tolerates a payload with no instructor and no trainee list', async () => {
    await mount({ connected: true });
    act(() => {
      emitRaw({ ...SESSION });
    });
    expect(occupied()).toBe(0);
  });
});

describe('useSeatOccupancy — connection transitions', () => {
  it('attaches the raw listener when the room connects AFTER mount', async () => {
    // The modal can be open before the MCC view ever joins a room.
    await mount({ connected: false });
    expect(sock.rawHandlers).toHaveLength(0);
    act(() => {
      emitConnection(true);
    });
    await resolveSocket();
    expect(sock.rawHandlers, 'connecting later never attached the raw listener').toHaveLength(1);
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR' });
    });
    expect(occupied()).toBe(1);
  });

  it('CLEARS the roster when the room disconnects', async () => {
    // Losing the room must not leave the previous crew sitting at this
    // console's desks.
    await mount({ connected: true });
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: ['SOCK-ME'] });
    });
    expect(occupied()).toBe(2);
    act(() => {
      emitConnection(false);
    });
    expect(occupied(), 'a dropped room kept the previous roster').toBe(0);
    for (const s of SEAT_ORDER) expect(labels()[s], s).toBeNull();
  });

  it('clears the roster when disconnecting, even with no raw roster painted', async () => {
    await mount({ connected: false });
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 3 });
    });
    expect(occupied()).toBe(4);
    act(() => {
      emitConnection(false);
    });
    expect(occupied(), 'a disconnect with no socket did not clear the count roster').toBe(0);
  });
});

describe('useSeatOccupancy — the async races', () => {
  it('does not attach a pending socket lookup after disconnect, and reconnects cleanly', async () => {
    await mount({ connected: false });
    act(() => {
      emitConnection(true);
    });
    expect(sock.pending, 'the new connection starts one deferred lookup').toHaveLength(1);

    act(() => {
      emitConnection(false);
      emitSession({ instructorPresent: true, traineeCount: 1 });
    });
    expect(occupied(), 'the count-only channel remains available after disconnect').toBe(2);

    // Resolve the socket obtained by the previous connection. It is stale now
    // and must not install a listener or suppress the fallback roster.
    await resolveSocket();
    expect(sock.rawHandlers, 'a stale connection attached its raw listener').toHaveLength(0);
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 2 });
    });
    expect(occupied(), 'the stale raw listener suppressed a current count update').toBe(3);

    // A fresh connection must still be able to establish its own raw listener.
    act(() => {
      emitConnection(true);
    });
    await resolveSocket();
    expect(sock.rawHandlers, 'the new connection did not attach a listener').toHaveLength(1);
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: ['SOCK-ME'] });
    });
    expect(occupied()).toBe(2);
  });

  it('does not setState or attach a listener when the socket resolves AFTER unmount', async () => {
    // The hook's `disposed` flag guards this. Without it: getRoomConnection()
    // resolves into a dead component, a listener is attached to a socket that
    // will never be detached (a leak that outlives the tree), and the first
    // payload calls setState on an unmounted hook.
    sock.connected = true;
    const { unmount } = render(<Probe />);
    expect(sock.pending, 'expected an outstanding connection promise').toHaveLength(1);
    const rendersBeforeUnmount = sink.renders;
    unmount();
    await resolveSocket(); // the continuation runs against a dead component
    expect(sock.rawHandlers, 'a listener was attached after unmount — it can never be detached').toHaveLength(0);
    expect(sink.renders, 'setState fired after unmount').toBe(rendersBeforeUnmount);
  });

  it('detaches a listener attached before unmount (no leak across seat changes)', async () => {
    await mount({ connected: true });
    expect(sock.rawHandlers).toHaveLength(1);
    cleanup();
    expect(sock.rawHandlers, 'the raw listener outlived the component').toHaveLength(0);
  });

  it('survives a getRoomConnection() rejection and still shows the count roster', async () => {
    // The .catch() branch is a real path: the connection can race away between
    // the isRoomConnected() check and the promise settling.
    sock.connected = true;
    render(<Probe />);
    const pending = sock.pending.shift()!;
    await act(async () => {
      pending.reject(new Error('connect raced away'));
    });
    // Degraded but honest: the fallback channel still feeds counts.
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 1 });
    });
    expect(occupied()).toBe(2);
  });

  it('does not re-attach the raw listener on every render (one attach per connect)', async () => {
    await mount({ connected: true });
    expect(sock.rawHandlers).toHaveLength(1);
    // Several publishes, each of which re-renders the hook.
    for (let i = 0; i < 3; i += 1) {
      act(() => {
        emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: [`T${i}`] });
      });
    }
    expect(sink.renders).toBeGreaterThan(1);
    expect(sock.rawHandlers, 'a re-render attached a duplicate listener').toHaveLength(1);
  });
});

describe('useSeatOccupancy — subscription lifecycle', () => {
  it('subscribes to both channels on mount and unsubscribes on unmount', async () => {
    const { unmount } = render(<Probe />);
    expect(channels.sessionAdds).toBe(1);
    expect(channels.connAdds).toBe(1);
    unmount();
    expect(channels.sessionRemoves, 'the session-state listener leaked').toBe(1);
    expect(channels.connRemoves, 'the connection listener leaked').toBe(1);
    expect(channels.sessionCbs.size).toBe(0);
    expect(channels.connCbs.size).toBe(0);
  });

  it('an unmounted component ignores a late session event', async () => {
    await mount({ connected: false });
    const rendersBefore = sink.renders;
    cleanup();
    // The listener set is empty, so this delivers to nobody; the assertion is
    // that nothing re-rendered rather than that the hook survived.
    act(() => {
      emitSession({ instructorPresent: true, traineeCount: 4 });
    });
    expect(sink.renders, 'an unmounted hook re-rendered on a late event').toBe(rendersBefore);
  });

  it('returns the SAME result object when an unchanged roster is republished', async () => {
    await mount({ connected: true });
    act(() => {
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: [] });
    });
    const before = last();
    expect(before.seats.FLIGHT, 'the fixture must establish an occupied seat').toMatchObject({
      operatorId: 'SOCK-INSTR',
      occupant: 'INSTRUCTOR·SOCK',
    });
    const rendersBeforeDuplicate = sink.renders;

    act(() => {
      // Repeated identical payloads must preserve members identity, so the hook
      // returns its memoized result and consumers do not re-render.
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: [] });
      emitRaw({ ...SESSION, instructorSocketId: 'SOCK-INSTR', traineeSocketIds: [] });
    });

    expect(last(), 'an identical roster minted a fresh result object').toBe(before);
    expect(sink.renders, 'identical rosters caused an unnecessary render').toBe(rendersBeforeDuplicate);
    expect(occupied()).toBe(1);
  });
});