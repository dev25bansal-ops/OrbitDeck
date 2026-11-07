/**
 * M06 (2026-09-18): pollSequencer test suite.
 *
 * The core is PURE reducer-style functions taking (state, nowMs), so the
 * simulated-poll sequence, the NOGO hold/override flow, abort/reset and the
 * isAllGo rule are all covered without timers. Determinism coverage drives
 * autoRespondNext exactly at the seeded deadlines from seededConsoleDraws
 * and asserts two identical runs produce identical logs (same seed → same
 * order/timing — mulberry32 on roundId, never Math.random). Store-level
 * subscription semantics (notify only on real transitions, stable snapshot
 * identity) use the module singleton with tracked teardown. A04 additions:
 * the ABSOLUTE-deadline gate (m4 — a late observation of one console must
 * not shift the next console's deadline), the seeded-draws memo (n2) and
 * the exported isAnswered rule (n5).
 *
 * K1-17 (2026-10-28): `resetPoll` returning roundId 0 — i.e. restarting the
 * PRNG SEED — is pinned as INTENTIONAL, not as a defect: a reset rehearsal must
 * replay the identical scripted timeline. The 'resetPoll — the seed restart is
 * the replay contract' suite below goes RED if that restart is ever made
 * monotonic or non-deterministic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  abortPoll,
  autoRespondNext,
  consoleDeadlineMs,
  initialPollState,
  isAllGo,
  isAnswered,
  mulberry32,
  pollSequencer,
  resetPoll,
  respond,
  seededConsoleDraws,
  startPoll,
  type PollConsole,
  type PollSnapshot,
  type PollState,
} from './pollSequencer';

const E = 1_700_000_000_000; // fixed epoch for the whole suite

const ROSTER: PollConsole[] = [
  { id: 'flight', callsign: 'FLIGHT', role: 'Flight Director' },
  { id: 'gnc', callsign: 'GNC', role: 'Guidance & Control' },
  { id: 'eps', callsign: 'EPS', role: 'Electrical Power' },
];

/** Run the full simulated poll starting from `from` (default: a cold console),
 *  overriding any scripted NOGO to GO, and return the answer log (id=answer at
 *  the exact deadline instant). The parameter exists for the K1-17 replay test,
 *  which runs a round from a post-`resetPoll` state. */
function runSimulatedRound(from: PollState = initialPollState()): {
  roundId: number;
  log: string[];
  phase: PollState['phase'];
} {
  let s = startPoll(from, ROSTER, 'LIFTOFF', E);
  const roundId = s.roundId;
  const draws = seededConsoleDraws(roundId, ROSTER.length);
  const log: string[] = [];
  let t = E;
  let guard = 0;
  while (s.phase === 'POLLING' && guard < 50) {
    guard += 1;
    const idx = s.currentIndex;
    const c = ROSTER[idx];
    t += draws[idx].delayMs; // land exactly on the console's deadline
    const before = s;
    s = autoRespondNext(s, t);
    expect(s).not.toBe(before); // at the deadline the poll MUST advance
    const answer = s.responses[c.id];
    log.push(`${c.id}=${answer}`);
    if (answer === 'NOGO') {
      // Held: waiting longer must not self-clear the flag.
      expect(autoRespondNext(s, t + draws[idx].delayMs * 4)).toBe(s);
      s = respond(s, c.id, 'GO'); // human FLIGHT override
      log.push(`${c.id}=GO(override)`);
    }
  }
  expect(guard).toBeLessThan(50); // terminated, never spun
  return { roundId, log, phase: s.phase };
}

describe('seededConsoleDraws — deterministic script', () => {
  it('same (roundId, count) → identical delays and answers', () => {
    expect(seededConsoleDraws(7, 4)).toEqual(seededConsoleDraws(7, 4));
    expect(seededConsoleDraws(7, 4).length).toBe(4);
  });

  it('delays stay in the seeded band; answers are GO/NOGO/STANDBY', () => {
    for (const d of seededConsoleDraws(1, 200)) {
      expect(d.delayMs).toBeGreaterThanOrEqual(300);
      expect(d.delayMs).toBeLessThan(1800);
      expect(['GO', 'NOGO', 'STANDBY']).toContain(d.answer);
    }
  });

  it('different roundIds produce different scripts (seed actually varies)', () => {
    const a = JSON.stringify(seededConsoleDraws(1, 10));
    const b = JSON.stringify(seededConsoleDraws(2, 10));
    expect(a).not.toBe(b);
  });

  it('mulberry32 is a pure uniform generator', () => {
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    for (let i = 0; i < 5; i += 1) {
      const v = r1();
      expect(v).toBe(r2());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('poll core — simulated round (pure, no timers)', () => {
  it('start → autoRespondNext is deterministic: same seed → same order/timing', () => {
    const a = runSimulatedRound();
    const b = runSimulatedRound();
    expect(a).toEqual(b); // identical log, roundId and terminal phase
    expect(a.roundId).toBe(1); // fresh initial state → first round
    expect(a.phase).toBe('COMPLETE');
  });

  it('startPoll pre-arms PENDING for every console and opens the round', () => {
    const s = startPoll(initialPollState(), ROSTER, 'LEOP', E);
    expect(s.phase).toBe('POLLING');
    expect(s.roundLabel).toBe('LEOP');
    expect(s.currentIndex).toBe(0);
    expect(Object.values(s.responses)).toEqual(['PENDING', 'PENDING', 'PENDING']);
    // before the first console's delay elapses, nothing happens (same object)
    const delay0 = seededConsoleDraws(s.roundId, ROSTER.length)[0].delayMs;
    expect(autoRespondNext(s, E + delay0 - 1)).toBe(s);
  });

  it('startPoll is ignored mid-round (one round at a time)', () => {
    const s = startPoll(initialPollState(), ROSTER, 'A', E);
    expect(startPoll(s, ROSTER, 'B', E + 1)).toBe(s);
  });

  it('autoRespondNext outside a POLLING round is a no-op', () => {
    const idle = initialPollState();
    expect(autoRespondNext(idle, E + 999_999)).toBe(idle);
    const aborted = abortPoll(startPoll(idle, ROSTER, 'X', E));
    expect(autoRespondNext(aborted, E + 999_999)).toBe(aborted);
  });

  it('NOGO blocks completion; override to GO completes the round', () => {
    let s = startPoll(initialPollState(), ROSTER, 'LIFTOFF', E);
    s = respond(s, 'flight', 'GO');
    expect(s.currentIndex).toBe(1);
    s = respond(s, 'gnc', 'NOGO');
    expect(s.phase).toBe('POLLING'); // held, not completed
    expect(s.currentIndex).toBe(1); // cursor parked on the NOGO console
    expect(isAllGo(s)).toBe(false);
    // the sim cannot clear its own hold, no matter how long we wait
    expect(autoRespondNext(s, E + 100_000_000)).toBe(s);
    // STANDBY also clears the hold and lets the poll roll on
    s = respond(s, 'gnc', 'STANDBY');
    expect(s.currentIndex).toBe(2);
    expect(s.phase).toBe('POLLING');
    s = respond(s, 'eps', 'GO');
    expect(s.phase).toBe('COMPLETE');
    expect(s.currentIndex).toBe(3);
    expect(isAllGo(s)).toBe(true);
  });

  it('manual GO on the current console advances the sim cursor', () => {
    let s = startPoll(initialPollState(), ROSTER, 'X', E);
    s = respond(s, 'flight', 'STANDBY'); // STANDBY counts as answered
    expect(s.currentIndex).toBe(1);
    // re-answering identically is a no-op (same object → no notification)
    expect(respond(s, 'flight', 'STANDBY')).toBe(s);
  });

  it('respond guards: unknown console and non-POLLING phases are no-ops', () => {
    let s = startPoll(initialPollState(), ROSTER, 'X', E);
    expect(respond(s, 'nobody', 'GO')).toBe(s);
    s = abortPoll(s);
    expect(respond(s, 'flight', 'GO')).toBe(s);
    const idle = initialPollState();
    expect(respond(idle, 'flight', 'GO')).toBe(idle);
  });
});

describe('abort / reset / isAllGo rules', () => {
  it('abort halts the round (answers kept); reset returns to a cold IDLE', () => {
    let s = startPoll(initialPollState(), ROSTER, 'X', E);
    s = respond(s, 'flight', 'GO');
    const ab = abortPoll(s);
    expect(ab.phase).toBe('ABORTED');
    expect(ab.responses.flight).toBe('GO'); // display keeps the record
    expect(autoRespondNext(ab, E + 99_999)).toBe(ab);
    expect(abortPoll(ab)).toBe(ab); // idempotent
    const rs = resetPoll(ab);
    expect(rs.phase).toBe('IDLE');
    expect(rs.consoles).toHaveLength(0);
    expect(Object.keys(rs.responses)).toHaveLength(0);
    expect(rs.roundId).toBe(0);
    expect(resetPoll(rs)).toBe(rs); // already cold → no-op
  });

  it('a new round after COMPLETE/ABORTED re-seeds via roundId+1', () => {
    let s = startPoll(initialPollState(), ROSTER, 'A', E);
    s = respond(s, 'flight', 'GO');
    s = respond(s, 'gnc', 'GO');
    s = respond(s, 'eps', 'GO');
    expect(s.phase).toBe('COMPLETE');
    const again = startPoll(s, ROSTER, 'B', E + 10);
    expect(again.roundId).toBe(2);
    expect(again.phase).toBe('POLLING');
    expect(Object.values(again.responses)).toEqual(['PENDING', 'PENDING', 'PENDING']);
  });

  it('isAllGo is true only when every console answers GO or STANDBY', () => {
    let s = startPoll(initialPollState(), ROSTER, 'X', E);
    expect(isAllGo(s)).toBe(false); // all PENDING
    s = respond(s, 'flight', 'GO');
    s = respond(s, 'gnc', 'GO');
    expect(isAllGo(s)).toBe(false); // eps still PENDING
    s = respond(s, 'eps', 'NOGO');
    expect(isAllGo(s)).toBe(false); // NOGO is not a go
    s = respond(s, 'eps', 'STANDBY');
    expect(isAllGo(s)).toBe(true); // GO/STANDBY mix qualifies
    expect(s.phase).toBe('COMPLETE');
  });

  it('empty roster completes immediately (vacuous all-go)', () => {
    const s = startPoll(initialPollState(), [], 'EMPTY', E);
    expect(s.phase).toBe('COMPLETE');
    expect(isAllGo(s)).toBe(true);
  });
});

// ── K1-17: resetPoll restarting the SEED is INTENTIONAL — replay is the contract
//
// roundId is the mulberry32 seed, so a reset that returns it to the cold-boot
// value makes the NEXT round replay the identical scripted timeline (same
// answers, same absolute deadlines). For a rehearsal trainer that is the
// product contract: reset and re-run must be byte-reproducible. These tests go
// RED the moment anyone makes the reset seed monotonic or non-deterministic.

describe('resetPoll — the seed restart is the replay contract (K1-17)', () => {
  /** A cold console reached through a real round + RESET, as the store does it. */
  const coldAfterReset = (): PollState =>
    resetPoll(abortPoll(startPoll(initialPollState(), ROSTER, 'LIFTOFF', E)));

  it('reset hands the seed back to the cold-boot value', () => {
    expect(coldAfterReset().roundId).toBe(initialPollState().roundId);
  });

  it('a round opened after a reset replays the pre-reset script EXACTLY', () => {
    const first = runSimulatedRound(); // cold boot → roundId 1
    const second = runSimulatedRound(coldAfterReset()); // reset → roundId 1 again
    expect(second.roundId).toBe(first.roundId);
    expect(second.log).toEqual(first.log); // same answers, same deadline order
    expect(second.phase).toBe(first.phase);
    expect(seededConsoleDraws(second.roundId, ROSTER.length)).toEqual(
      seededConsoleDraws(first.roundId, ROSTER.length),
    );
  });

  it('that replay equality is the seed restart, not a coincidence (non-vacuity)', () => {
    // If reset instead let the counter run on, the post-reset round would draw
    // from a DIFFERENT seed. Pin that the counter-continued script really does
    // diverge, so the equality asserted above carries information.
    const first = runSimulatedRound(); // roundId 1
    const continued = runSimulatedRound({ ...initialPollState(), roundId: 1 }); // roundId 2
    expect(continued.roundId).not.toBe(first.roundId);
    expect(continued.log).not.toEqual(first.log);
  });

  it('the replayed script equals the PINNED round-1 literals, before and after reset', () => {
    // Literals only, never re-derived from seededConsoleDraws: the relative
    // equality above cannot see a RANDOMISED seed (the (roundId, count) memo
    // would hand both runs the same random script inside one process), but a
    // perturbed seed — randomised, clock-derived, or just shifted — moves these
    // numbers. Same table components/mcc/GoNoGoPoll.test.tsx pins independently.
    const delays = [1458, 804, 1068];
    const answers = ['GO', 'GO', 'NOGO'];
    const log = ['flight=GO', 'gnc=GO', 'eps=NOGO', 'eps=GO(override)'];

    const draws = seededConsoleDraws(1, ROSTER.length);
    expect(draws.map((d) => d.delayMs)).toEqual(delays);
    expect(draws.map((d) => d.answer)).toEqual(answers);
    // A cold-boot round and the round after a reset both replay it exactly.
    expect(runSimulatedRound().log).toEqual(log);
    expect(runSimulatedRound(coldAfterReset()).log).toEqual(log);
  });
});

// ── A04 additions: absolute deadlines, draws memo, isAnswered ──────────────

/** First roundId whose 3-console script contains no NOGO hold. */
function cleanRoundId(count: number): number {
  for (let rid = 1; rid < 1000; rid += 1) {
    if (!seededConsoleDraws(rid, count).some((d) => d.answer === 'NOGO')) return rid;
  }
  throw new Error('no clean round found');
}

describe('consoleDeadlineMs — absolute timeline (A04 m4)', () => {
  it('slot i deadline = start + cumulative seeded delays through i', () => {
    const draws = seededConsoleDraws(11, 4);
    expect(consoleDeadlineMs(E, draws, 0)).toBe(E + draws[0]!.delayMs);
    expect(consoleDeadlineMs(E, draws, 1)).toBe(E + draws[0]!.delayMs + draws[1]!.delayMs);
    expect(consoleDeadlineMs(E, draws, 3)).toBe(
      E + draws.reduce((sum, d) => sum + d.delayMs, 0),
    );
  });

  it('deadlines are strictly increasing (every delay >= 300 ms)', () => {
    const draws = seededConsoleDraws(12, 10);
    for (let i = 1; i < draws.length; i += 1) {
      expect(consoleDeadlineMs(E, draws, i)).toBeGreaterThan(consoleDeadlineMs(E, draws, i - 1));
    }
  });

  it('a LATE observation of console i does not shift console i+1', () => {
    const rid = cleanRoundId(ROSTER.length);
    const draws = seededConsoleDraws(rid, ROSTER.length);
    let s = startPoll({ ...initialPollState(), roundId: rid - 1 }, ROSTER, 'X', E);
    expect(s.roundId).toBe(rid);
    // Miss console 0 by a full second (janky tab / throttled background).
    s = autoRespondNext(s, E + draws[0]!.delayMs + 1000);
    expect(s.responses[ROSTER[0]!.id]).not.toBe('PENDING');
    // Console 1 is gated on its ABSOLUTE deadline, not on when console 0
    // was observed: one ms short still holds, the deadline instant answers.
    const dl1 = consoleDeadlineMs(E, draws, 1);
    expect(autoRespondNext(s, dl1 - 1)).toBe(s);
    const s2 = autoRespondNext(s, dl1);
    expect(s2).not.toBe(s); // the old per-event gate would still be waiting
    expect(s2.responses[ROSTER[1]!.id]).toBe(draws[1]!.answer);
  });

  it('a fixed 200 ms driver answers every console inside [deadline, deadline+tick)', () => {
    const rid = cleanRoundId(ROSTER.length);
    const draws = seededConsoleDraws(rid, ROSTER.length);
    let s = startPoll({ ...initialPollState(), roundId: rid - 1 }, ROSTER, 'X', E);
    const TICK = 200;
    const answeredAt = new Map<string, number>();
    let t = E;
    let guard = 0;
    while (s.phase === 'POLLING' && guard < 1000) {
      guard += 1;
      t += TICK;
      const before = s;
      s = autoRespondNext(s, t);
      if (s === before) continue;
      const changed = ROSTER.filter((c) => s.responses[c.id] !== before.responses[c.id]);
      expect(changed).toHaveLength(1); // one console per call
      answeredAt.set(changed[0]!.id, t);
    }
    expect(s.phase).toBe('COMPLETE');
    s.consoles.forEach((c, i) => {
      const deadline = consoleDeadlineMs(E, draws, i);
      const at = answeredAt.get(c.id);
      expect(at).toBeTypeOf('number');
      expect(at!).toBeGreaterThanOrEqual(deadline);
      // No drift: observation lateness is bounded by ONE tick, forever —
      // the old scheme let each tick's miss compound into later deadlines.
      expect(at!).toBeLessThan(deadline + TICK);
      expect(s.responses[c.id]).toBe(draws[i]!.answer);
    });
  });
});

describe('isAnswered export + seeded-draws memo (A04 n5/n2)', () => {
  it('GO/STANDBY answer; PENDING/NOGO/undefined do not', () => {
    expect(isAnswered('GO')).toBe(true);
    expect(isAnswered('STANDBY')).toBe(true);
    expect(isAnswered('NOGO')).toBe(false);
    expect(isAnswered('PENDING')).toBe(false);
    expect(isAnswered(undefined)).toBe(false);
  });

  it('seededConsoleDraws is memoised per (roundId, count) — shared array', () => {
    expect(seededConsoleDraws(9, 3)).toBe(seededConsoleDraws(9, 3));
    expect(seededConsoleDraws(9, 4)).not.toBe(seededConsoleDraws(9, 3));
    expect(seededConsoleDraws(9, 4)).toEqual(seededConsoleDraws(9, 4));
  });
});

describe('autoRespondCatchUp — one call covers a jumped clock', () => {
  // Why this exists: a single autoRespondNext answers AT MOST one console, so
  // a driver that only fires once per commit leaves the board frozen on
  // PENDING when the wall clock jumps past two or more deadlines
  // (background-tab throttle, a long main-thread stall, laptop sleep). The
  // GoNoGoPoll driver used to be exactly such a chained setTimeout.
  //
  // roundId is NOT assumed to be 1 here (this suite shares one module
  // singleton with the describes around it); every draw table is taken from
  // the round the store actually opened.
  beforeEach(() => {
    pollSequencer.resetPoll();
  });
  afterEach(() => {
    pollSequencer.resetPoll();
  });

  /** Open a round over `roster` at E and return its own seeded draw table. */
  const openRound = (roster: PollConsole[]): ReturnType<typeof seededConsoleDraws> => {
    pollSequencer.startPoll(roster, 'X', E);
    const s = pollSequencer.getSnapshot();
    expect(s.phase).toBe('POLLING');
    return seededConsoleDraws(s.roundId, roster.length);
  };

  it('one call answers every console already past its deadline, publishing once', () => {
    const ROSTER_2 = ROSTER.slice(0, 2); // round 1 pins both slots as GO
    const notify = vi.fn();
    const unsub = pollSequencer.subscribe(notify);
    try {
      const draws = openRound(ROSTER_2);
      const afterStart = notify.mock.calls.length;

      pollSequencer.autoRespondCatchUp(consoleDeadlineMs(E, draws, 1));

      const s = pollSequencer.getSnapshot();
      expect(s.responses.flight).toBe(draws[0]!.answer);
      expect(s.responses.gnc).toBe(draws[1]!.answer);
      expect(s.phase).toBe('COMPLETE');
      // ONE transition, not one per answered console: catch-up is a batch.
      expect(notify.mock.calls.length).toBe(afterStart + 1);
    } finally {
      unsub();
    }
  });

  it('stops at a scripted NOGO hold instead of running past it', () => {
    const draws = openRound(ROSTER);
    expect(draws[2]!.answer).toBe('NOGO'); // the round is pinned on a hold
    pollSequencer.autoRespondCatchUp(E + 10_000_000);
    const s = pollSequencer.getSnapshot();
    expect(s.responses.flight).toBe(draws[0]!.answer);
    expect(s.responses.gnc).toBe(draws[1]!.answer);
    expect(s.responses.eps).toBe('NOGO'); // the scripted hold, still held
    expect(s.phase).toBe('POLLING');
    expect(s.currentIndex).toBe(2);
    // Idempotent: the hold makes the next pass a no-op, so no extra publish.
    const v = s.version;
    pollSequencer.autoRespondCatchUp(E + 20_000_000);
    expect(pollSequencer.getSnapshot().version).toBe(v);
  });

  it('agrees with stepping autoRespondNext — catch-up changes no answer', () => {
    // Four clocks that bracket the script: nothing due, exactly one slot due,
    // the last slot due, and far past the end (where a NOGO hold is the only
    // thing that should still be outstanding).
    const clocks: Array<[string, (d: ReturnType<typeof seededConsoleDraws>) => number]> = [
      ['before any deadline', () => E - 1],
      ['exactly at slot 0', (d) => consoleDeadlineMs(E, d, 0)],
      ['exactly at the last slot', (d) => consoleDeadlineMs(E, d, ROSTER.length - 1)],
      ['far past the round', () => E + 10_000_000],
    ];
    for (const [name, pick] of clocks) {
      const draws = openRound(ROSTER);
      const at = pick(draws);
      pollSequencer.autoRespondCatchUp(at);
      const jumped = pollSequencer.getSnapshot();

      pollSequencer.resetPoll();
      expect(draws).toEqual(openRound(ROSTER)); // same seed → same script
      for (let i = 0; i < ROSTER.length; i += 1) pollSequencer.autoRespondNext(at);
      const stepped = pollSequencer.getSnapshot();

      expect(stepped.responses, name).toEqual(jumped.responses);
      expect(stepped.phase, name).toBe(jumped.phase);
      expect(stepped.currentIndex, name).toBe(jumped.currentIndex);
      expect(stepped.lastEventAtMs, name).toBe(jumped.lastEventAtMs);
      pollSequencer.resetPoll();
    }
  });

  it('is a no-op outside a POLLING round (IDLE and ABORTED)', () => {
    const before = pollSequencer.getSnapshot();
    pollSequencer.autoRespondCatchUp(E + 99_999_999); // IDLE
    expect(pollSequencer.getSnapshot()).toBe(before);
    openRound(ROSTER);
    pollSequencer.abortPoll();
    const aborted = pollSequencer.getSnapshot();
    pollSequencer.autoRespondCatchUp(E + 99_999_999);
    expect(pollSequencer.getSnapshot()).toBe(aborted);
  });
});

describe('pollSequencer store (singleton)', () => {
  const subs: Array<() => void> = [];
  const sub = (l: (s: PollSnapshot) => void): (() => void) => {
    const unsub = pollSequencer.subscribe(l);
    subs.push(unsub);
    return unsub;
  };

  beforeEach(() => {
    pollSequencer.resetPoll();
  });

  afterEach(() => {
    subs.splice(0).forEach((u) => u());
    pollSequencer.resetPoll();
  });

  it('subscribe fires on transitions only — no-op actions never notify', () => {
    const l = vi.fn();
    sub(l);
    // W59: `v0` (the pre-transition snapshot version) was captured but never
    // asserted against — the test's real contract is the notify COUNT below.
    pollSequencer.autoRespondNext(E); // IDLE → no-op
    pollSequencer.abortPoll(); // IDLE → no-op
    pollSequencer.respond('flight', 'GO'); // no round → no-op
    expect(l).not.toHaveBeenCalled();

    pollSequencer.startPoll(ROSTER, 'X', E);
    expect(l).toHaveBeenCalledTimes(1);

    pollSequencer.autoRespondNext(E); // before any deadline → no-op
    expect(l).toHaveBeenCalledTimes(1);

    const delay0 = seededConsoleDraws(pollSequencer.getSnapshot().roundId, ROSTER.length)[0].delayMs;
    pollSequencer.autoRespondNext(E + delay0); // exactly at the deadline → transition
    expect(l).toHaveBeenCalledTimes(2);

    pollSequencer.abortPoll();
    expect(l).toHaveBeenCalledTimes(3);
    pollSequencer.abortPoll(); // already ABORTED → no-op
    expect(l).toHaveBeenCalledTimes(3);

    const v3 = pollSequencer.getSnapshot().version;
    pollSequencer.resetPoll();
    expect(pollSequencer.getSnapshot().version).toBe(v3 + 1);
    expect(pollSequencer.getSnapshot().phase).toBe('IDLE');
  });

  it('D-29: the same listener function subscribed twice keeps independent feeds', () => {
    const shared = vi.fn();
    const unsubA = sub(shared);
    const unsubB = sub(shared);

    pollSequencer.startPoll(ROSTER, 'X', E);
    expect(shared).toHaveBeenCalledTimes(2); // both subscriptions see the edge

    unsubA(); // A leaves; B's feed must survive
    pollSequencer.abortPoll();
    expect(shared).toHaveBeenCalledTimes(3);

    unsubB();
    unsubB(); // idempotent teardown
    pollSequencer.startPoll(ROSTER, 'Y', E);
    expect(shared).toHaveBeenCalledTimes(3);
  });

  it('snapshot identity is stable between commits (useSyncExternalStore-safe)', () => {
    const a = pollSequencer.getSnapshot();
    pollSequencer.autoRespondNext(E + 5_000); // no-op
    expect(pollSequencer.getSnapshot()).toBe(a);
    pollSequencer.startPoll(ROSTER, 'X', E);
    const b = pollSequencer.getSnapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expect(pollSequencer.getSnapshot()).toBe(b); // identity held
  });

  it('store isAllGo reflects the live round', () => {
    pollSequencer.startPoll(ROSTER, 'X', E);
    expect(pollSequencer.isAllGo()).toBe(false);
    pollSequencer.respond('flight', 'GO');
    pollSequencer.respond('gnc', 'STANDBY');
    pollSequencer.respond('eps', 'GO');
    expect(pollSequencer.isAllGo()).toBe(true);
    expect(pollSequencer.getSnapshot().phase).toBe('COMPLETE');
  });
});
