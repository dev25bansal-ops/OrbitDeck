/**
 * M06 (2026-09-18): pollSequencer — GO/NO-GO status-poll rounds, the
 * flight-director "poll the consoles" ritual that precedes a sequence step
 * (liftoff, LEOP, payload switch-on). Every console answers GO / NOGO /
 * STANDBY; the round is held until any NOGO is cleared to GO/STANDBY by a
 * human override.
 *
 * Design mirrors twinStore.ts / missionClock.ts (module singleton + listener
 * Set + versioned snapshot) but never imports them:
 *  - the core is a set of PURE reducer-style functions
 *    (`startPoll/respond/autoRespondNext/abortPoll/resetPoll`), each taking
 *    the state and returning either a NEW state or the SAME object when the
 *    action is a no-op — so the store notifies subscribers only on real
 *    transitions, and every rule is unit-testable without timers;
 *  - the simulated poll (autoRespondNext) answers the CURRENT console once
 *    its ABSOLUTE deadline arrives: startedAtMs plus the cumulative seeded
 *    delays through that slot (A04 m4 — no more "last answer + delay"
 *    gating, which let the 200 ms driver-tick quantisation drift accumulate
 *    across a round). Delays and answers come from a mulberry32 PRNG seeded
 *    with the roundId — NEVER Math.random — so a given round's timeline
 *    (order + every deadline) is fixed at startPoll and replays identically
 *    regardless of when the driver happens to tick;
 *  - a NOGO flags its console and holds the round (phase stays POLLING,
 *    currentIndex parks on it); only respond() clearing it to GO/STANDBY
 *    lets the poll advance. STANDBY counts as answered.
 */

// ── types ───────────────────────────────────────────────────────────────────

export interface PollConsole {
  id: string;
  callsign: string;
  role: string;
}

export type PollResponse = 'GO' | 'NOGO' | 'STANDBY' | 'PENDING';

export type PollPhase = 'IDLE' | 'POLLING' | 'COMPLETE' | 'ABORTED';

/** Full poll state — serialisable; the pure reducers' input and output. */
export interface PollState {
  /** Round counter; also the PRNG seed for the simulated answers. */
  roundId: number;
  /** Human label shown in the header ("LIFTOFF", "LEOP", …). */
  roundLabel: string;
  consoles: PollConsole[];
  /** Console currently being polled (first unanswered/held slot);
   *  equals consoles.length once the round is complete. */
  currentIndex: number;
  /** consoleId → latest answer. */
  responses: Record<string, PollResponse>;
  phase: PollPhase;
  /** Epoch ms the round began — the anchor for every absolute deadline
   *  (see consoleDeadlineMs; A04 m4). */
  startedAtMs: number;
  /** Epoch ms of the last answer/advance (display/diagnostics only — the
   *  delay gate is ABSOLUTE from startedAtMs since A04 m4). */
  lastEventAtMs: number;
}

// ── deterministic PRNG (mulberry32; seeded per round, never Math.random) ───

/** Classic mulberry32: 32-bit state, one uniform [0,1) draw per call. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Answer probabilities for the simulated consoles. */
const NOGO_P = 0.08;
const STANDBY_P = 0.24; // cumulative band above NOGO_P
const MIN_DELAY_MS = 300;
const DELAY_SPAN_MS = 1500;

export interface SeededDraw {
  /** Simulated think-time before this console answers (ms). */
  delayMs: number;
  /** The simulated answer for this console slot. */
  answer: PollResponse;
}

/**
 * The round's simulated script: one draw pair per console, consumed in
 * console order from a mulberry32 stream seeded with `roundId`. Same
 * (roundId, count) → identical delays and answers, which is what makes
 * autoRespondNext deterministic.
 *
 * A04 n2: results are memoised per (roundId, count) — the driver calls this
 * every 200 ms and the draws are a pure function of the seed, so re-deriving
 * was wasted work. The cached array is SHARED: treat it as read-only.
 */
const DRAWS_CACHE_CAP = 64;
const drawsCache = new Map<string, SeededDraw[]>();

export function seededConsoleDraws(roundId: number, count: number): SeededDraw[] {
  const key = `${roundId}:${count}`;
  const hit = drawsCache.get(key);
  if (hit) return hit;
  const rand = mulberry32((roundId ^ 0x5f3759df) >>> 0);
  const draws: SeededDraw[] = [];
  for (let i = 0; i < count; i += 1) {
    const d = rand();
    const a = rand();
    draws.push({
      delayMs: MIN_DELAY_MS + Math.floor(d * DELAY_SPAN_MS),
      answer: a < NOGO_P ? 'NOGO' : a < STANDBY_P ? 'STANDBY' : 'GO',
    });
  }
  if (drawsCache.size >= DRAWS_CACHE_CAP) drawsCache.clear(); // bounded memory
  drawsCache.set(key, draws);
  return draws;
}

/**
 * Absolute deadline (epoch ms) for console slot `i`: the round's start plus
 * the cumulative seeded delays through i. A04 m4: gating answers on THIS
 * (not "last answer time + delay") removes the driver-quantisation drift
 * that used to compound across a round — the whole poll timeline is fixed
 * the instant startPoll runs, exactly what the deterministic-replay promise
 * always claimed.
 */
export function consoleDeadlineMs(
  startedAtMs: number,
  draws: readonly SeededDraw[],
  i: number,
): number {
  let t = startedAtMs;
  for (let k = 0; k <= i; k += 1) t += draws[k]!.delayMs;
  return t;
}

// ── state helpers ───────────────────────────────────────────────────────────

/**
 * K1-17 (2026-10-28, DECISION: intentional, documented): the roundId a cold
 * console starts from. It is 0 so the first round of a session is roundId 1
 * (`startPoll` does roundId+1) — and because roundId doubles as the mulberry32
 * SEED (`seededConsoleDraws`), it is also the seed a reset hands back.
 *
 * `resetPoll` deliberately returns THIS value instead of a monotonic counter.
 * OrbitDeck is a rehearsal trainer: "reset the scenario and get the identical
 * scripted timeline back" is the product contract, not a defect. After a reset
 * the next round is again roundId 1, so every console's answer and every
 * ABSOLUTE deadline (`consoleDeadlineMs`) replays bit-for-bit — which is what
 * makes a reset re-run comparable, gradeable, and consistent with the
 * twin/checkpoint replay promise. A randomised or never-restarted seed would
 * make each rehearsal unreproducible and would break that story.
 *
 * Consequence for callers: roundId is a SEED, not a session-unique round
 * identity — it repeats after a reset. Do not key per-round work (dedup
 * guards, logs) off roundId alone; pair it with `startedAtMs`, which is unique
 * per round. The one consumer that does is already pinned as a known defect
 * (`components/mcc/GoNoGoPoll.test.tsx:596` BUG-2, guard at
 * `components/mcc/GoNoGoPoll.tsx:107-113`); the fix belongs in that guard,
 * not here — restoring determinism is not a bug to fix.
 */
const REPLAY_BASE_ROUND_ID = 0;

export function initialPollState(): PollState {
  return {
    roundId: REPLAY_BASE_ROUND_ID,
    roundLabel: '',
    consoles: [],
    currentIndex: 0,
    responses: {},
    phase: 'IDLE',
    startedAtMs: 0,
    lastEventAtMs: 0,
  };
}

/** True once a console's answer counts as responded (GO or STANDBY).
 *  A04 n5: exported — GoNoGoPoll's local duplicate of this rule is gone. */
export const isAnswered = (r: PollResponse | undefined): boolean =>
  r === 'GO' || r === 'STANDBY';

/** True only when EVERY console in the round has answered GO or STANDBY. */
export function isAllGo(state: PollState): boolean {
  return state.consoles.every((c) => isAnswered(state.responses[c.id]));
}

/** Index of the first console not yet answered GO/STANDBY; length if none. */
function firstOpenIndex(state: PollState): number {
  const i = state.consoles.findIndex((c) => !isAnswered(state.responses[c.id]));
  return i === -1 ? state.consoles.length : i;
}

/** Recompute the cursor and roll the phase to COMPLETE when all answered. */
function advance(state: PollState): PollState {
  const idx = firstOpenIndex(state);
  if (idx >= state.consoles.length) {
    return { ...state, currentIndex: idx, phase: 'COMPLETE' };
  }
  return { ...state, currentIndex: idx };
}

// ── pure reducer-style core ─────────────────────────────────────────────────

/**
 * Open a new round: fresh responses (all PENDING), phase POLLING, roundId+1
 * (which re-seeds the simulated script). Ignored while a round is already
 * POLLING — one round at a time; begin a new one after COMPLETE/ABORTED or
 * after resetPoll().
 */
export function startPoll(
  state: PollState,
  consoles: PollConsole[],
  roundLabel: string,
  nowMs: number,
): PollState {
  if (state.phase === 'POLLING') return state;
  const responses: Record<string, PollResponse> = {};
  for (const c of consoles) responses[c.id] = 'PENDING';
  return advance({
    roundId: state.roundId + 1,
    roundLabel,
    consoles,
    currentIndex: 0,
    responses,
    phase: 'POLLING',
    startedAtMs: nowMs,
    lastEventAtMs: nowMs,
  });
}

/**
 * Manual answer / human override. Accepted only while POLLING, for a console
 * in the current round, when the answer actually changes. Setting NOGO flags
 * and holds the round; GO/STANDBY clears the hold and advances the cursor.
 */
export function respond(
  state: PollState,
  consoleId: string,
  answer: PollResponse,
): PollState {
  if (state.phase !== 'POLLING') return state;
  if (!state.consoles.some((c) => c.id === consoleId)) return state;
  if (state.responses[consoleId] === answer) return state;
  return advance({ ...state, responses: { ...state.responses, [consoleId]: answer } });
}

/**
 * Drive one step of the simulated poll at `nowMs`: if the current console's
 * ABSOLUTE deadline (startedAtMs + cumulative seeded delays through this
 * slot — A04 m4) has arrived, record its scripted answer. A scripted NOGO
 * holds the cursor on that console — subsequent calls are no-ops until
 * respond() clears it. Returns the SAME state object when nothing happened
 * (no spurious notifications).
 */
export function autoRespondNext(state: PollState, nowMs: number): PollState {
  if (state.phase !== 'POLLING') return state;
  const i = state.currentIndex;
  if (i >= state.consoles.length) return state;
  const held = state.consoles[i];
  // The cursor parks on a NOGO'd console; the sim never clears its own hold.
  if (state.responses[held.id] !== 'PENDING') return state;
  const draws = seededConsoleDraws(state.roundId, state.consoles.length);
  const draw = draws[i];
  if (nowMs < consoleDeadlineMs(state.startedAtMs, draws, i)) return state;
  return advance({
    ...state,
    responses: { ...state.responses, [held.id]: draw.answer },
    lastEventAtMs: nowMs,
  });
}

/** FLIGHT kills the round: phase ABORTED, answers kept for the display. */
export function abortPoll(state: PollState): PollState {
  if (state.phase !== 'POLLING') return state;
  return { ...state, phase: 'ABORTED' };
}

/**
 * Back to a cold console: IDLE, no round, empty responses — and roundId back
 * to `REPLAY_BASE_ROUND_ID`. That seed restart is DELIBERATE (K1-17): a reset
 * rehearsal must replay the identical scripted timeline, so the next round is
 * again roundId 1 with the same answers and the same absolute deadlines.
 * See the constant's doc comment for the caller-facing consequence.
 */
export function resetPoll(state: PollState): PollState {
  if (state.phase === 'IDLE') return state;
  return initialPollState();
}

// ── store (module singleton; twinStore's listener/version pattern) ─────────

export interface PollSnapshot extends PollState {
  /** Monotonic counter bumped on every published transition. */
  version: number;
}

type Listener = (snap: PollSnapshot) => void;

/**
 * D-29 (missionClock's shape): each subscription owns a unique token instead
 * of being stored as a raw function reference. Two components subscribing the
 * SAME callback used to collapse into one Set entry, so the first unsubscribe
 * silently killed the other consumer's feed.
 */
interface Subscription {
  readonly fn: Listener;
}

class PollSequencerStore {
  private state: PollState = initialPollState();
  private snap: PollSnapshot = { version: 1, ...this.state };
  private listeners = new Set<Subscription>();

  // ── subscription core ─────────────────────────────────────────────────────
  subscribe = (listener: Listener): (() => void) => {
    const sub: Subscription = { fn: listener };
    this.listeners.add(sub);
    let active = true;
    return () => {
      if (!active) return; // idempotent unsubscribe
      active = false;
      this.listeners.delete(sub);
    };
  };

  getSnapshot = (): PollSnapshot => this.snap;

  // ── actions (delegate to the pure core; notify only on real changes) ─────
  startPoll = (
    consoles: PollConsole[],
    roundLabel = 'SEQUENCE',
    nowMs: number = Date.now(),
  ): void => {
    this.apply(startPoll(this.state, consoles, roundLabel, nowMs));
  };

  respond = (consoleId: string, answer: PollResponse): void => {
    this.apply(respond(this.state, consoleId, answer));
  };

  autoRespondNext = (nowMs: number = Date.now()): void => {
    this.apply(autoRespondNext(this.state, nowMs));
  };

  /**
   * Advance every scripted slot whose ABSOLUTE deadline has already arrived,
   * then publish once. A single `autoRespondNext` step answers at most one
   * console, so a clock that jumped forward past several deadlines (background
   * tab throttle, a long main-thread stall, laptop sleep) would otherwise need
   * one React commit per remaining answer to re-arm the driver — leaving the
   * board stuck on PENDING while the round's own timeline has moved on.
   * Deadlines are absolute, so catching up changes no answer and no timestamp.
   * The loop is bounded by the roster: each pass either answers a console or
   * the reducer returns the same state, which also stops it at a NOGO hold and
   * at COMPLETE.
   */
  autoRespondCatchUp = (nowMs: number = Date.now()): void => {
    let next = this.state;
    for (let guard = 0; guard <= next.consoles.length; guard += 1) {
      const step = autoRespondNext(next, nowMs);
      if (step === next) break;
      next = step;
    }
    this.apply(next);
  };

  abortPoll = (): void => {
    this.apply(abortPoll(this.state));
  };

  resetPoll = (): void => {
    this.apply(resetPoll(this.state));
  };

  /** Convenience for imperative readers (event handlers, callbacks). */
  isAllGo = (): boolean => isAllGo(this.state);

  private apply(next: PollState): void {
    if (next === this.state) return; // no-op reducer → no transition
    this.state = next;
    this.snap = { version: this.snap.version + 1, ...next };
    // D-50: per-subscriber error isolation (see windowManager.notify).
    for (const s of [...this.listeners]) {
      try {
        s.fn(this.snap);
      } catch (err) {
        console.error('[pollSequencer] subscriber failed', err);
      }
    }
  }
}

export const pollSequencer = new PollSequencerStore();
export type { PollSequencerStore };
