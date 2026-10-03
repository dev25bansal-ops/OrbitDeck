/**
 * M09 (2026-09-18): unit suite for the pure A/G voice-loop module.
 * Covers: callout scheduling at exact tOffsets (liftoff at 0, nothing due
 * before T-600), chronological ordering, releasedIds suppressing repeats,
 * unknown-milestone skipping, the PTT state machine (IDLE→TX→IDLE, 30 s
 * auto-cutoff at the exact boundary, IDLE inertness, same-reference no-ops),
 * transcript append ordering + cap eviction, stamp formatting, and loopback
 * gain clamping. A04 audit additions: the boot grace window (m1 — stale
 * callouts silently released, boundary inclusive on the live side) and the
 * voiceSession module singleton (M3 — shared transcript/released bookkeeping,
 * once-per-run boot, versioned snapshots, cold reset).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PSLV_SEQUENCE } from './launchSequence';
import {
  CALLOUT_GRACE_WINDOW_S,
  DEFAULT_CALLSCRIPT,
  DEFAULT_LOOP_CHANNELS,
  PTT_MAX_TX_MS,
  TRANSCRIPT_CAP,
  appendTranscript,
  buildCalloutsFor,
  filterTranscript,
  formatMissionStamp,
  initialPttState,
  loopbackLevel,
  makeTranscriptEntry,
  pttReleaseTx,
  pttRequestTx,
  pttTick,
  pttTxElapsedMs,
  pttTxProgress,
  resolveCalloutTimeS,
  splitCalloutRelease,
  voiceSession,
  type PttState,
  type TranscriptEntry,
} from './voiceLoopLogic';

const EMPTY: ReadonlySet<string> = new Set<string>();
const dueIds = (tSec: number, released: ReadonlySet<string> = EMPTY): string[] =>
  buildCalloutsFor(tSec, released).map((d) => d.callout.id);

describe('DEFAULT_CALLSCRIPT wiring', () => {
  it('every callout references a real DEFAULT_PSLV_SEQUENCE milestone', () => {
    for (const c of DEFAULT_CALLSCRIPT) {
      expect(resolveCalloutTimeS(c)).not.toBeNull();
    }
  });

  it('liftoff callout resolves to exactly tOffsetS 0', () => {
    const liftoff = DEFAULT_CALLSCRIPT.find((c) => c.id === 'vo-liftoff')!;
    expect(resolveCalloutTimeS(liftoff)).toBe(0);
    expect(liftoff.text).toMatch(/Liftoff! We have liftoff/);
  });

  it('internal-power callout rides the T-60 node', () => {
    const ip = DEFAULT_CALLSCRIPT.find((c) => c.id === 'vo-internal-power')!;
    expect(resolveCalloutTimeS(ip)).toBe(-60);
    expect(ip.text).toBe('ISRO, Flight, the vehicle is on internal power.');
  });

  it('SECO, separation and TT&C acquisition are all scripted', () => {
    expect(DEFAULT_CALLSCRIPT.some((c) => /SECO/.test(c.text))).toBe(true);
    expect(DEFAULT_CALLSCRIPT.some((c) => c.milestoneId === 'sc-sep')).toBe(true);
    expect(DEFAULT_CALLSCRIPT.some((c) => c.milestoneId === 'ttc-acq')).toBe(true);
  });

  it('channels cover the three panel loops with FLIGHT on each', () => {
    expect(DEFAULT_LOOP_CHANNELS.map((c) => c.id)).toEqual([
      'ag-primary',
      'ag-backup',
      'pad-intercom',
    ]);
    for (const ch of DEFAULT_LOOP_CHANNELS) expect(ch.callsigns).toContain('FLIGHT');
    expect(DEFAULT_LOOP_CHANNELS.every((c) => c.callsigns.length > 0)).toBe(true);
  });
});

describe('buildCalloutsFor - scheduling at exact tOffsets', () => {
  it('nothing is due before the first node (T-600)', () => {
    expect(buildCalloutsFor(-601, EMPTY)).toEqual([]);
    expect(buildCalloutsFor(-1000, EMPTY)).toEqual([]);
  });

  it('the first node fires exactly at its offset', () => {
    expect(dueIds(-600.5)).toEqual([]);
    expect(dueIds(-600)).toEqual(['vo-seq-start']);
  });

  it('liftoff callout appears at tSec 0 and not at -0.5', () => {
    expect(dueIds(-0.5)).not.toContain('vo-liftoff');
    expect(dueIds(0)).toContain('vo-liftoff');
  });

  it('T-60 window: internal-power due at -60, final-go already due', () => {
    expect(dueIds(-60)).toEqual(['vo-seq-start', 'vo-final-go', 'vo-internal-power']);
  });

  it('returns chronological order regardless of script order', () => {
    const due = buildCalloutsFor(3000, EMPTY);
    const offsets = due.map((d) => d.tOffsetS);
    expect([...offsets].sort((a, b) => a - b)).toEqual(offsets);
    expect(due.length).toBe(DEFAULT_CALLSCRIPT.length);
  });

  it('releasedIds suppress repeats but not unreleased nodes', () => {
    const released = new Set(['vo-liftoff', 'vo-seq-start']);
    const due = dueIds(0, released);
    expect(due).not.toContain('vo-liftoff');
    expect(due).not.toContain('vo-seq-start');
    expect(due).toContain('vo-internal-power');
  });

  it('callouts with unknown milestone ids are skipped, not crashed', () => {
    const ghost = { ...DEFAULT_CALLSCRIPT[0]!, id: 'vo-ghost', milestoneId: 'no-such-node' };
    const due = buildCalloutsFor(3600, EMPTY, DEFAULT_PSLV_SEQUENCE, [...DEFAULT_CALLSCRIPT, ghost]);
    expect(due.map((d) => d.callout.id)).not.toContain('vo-ghost');
  });

  it('late flight: SECO, separation and TT&C all due past T+2700', () => {
    const due = dueIds(2700);
    expect(due).toContain('vo-seco');
    expect(due).toContain('vo-sc-sep');
    expect(due).toContain('vo-ttc-acq');
  });
});

describe('PTT state machine', () => {
  it('boots IDLE with no burst', () => {
    const s = initialPttState();
    expect(s.phase).toBe('IDLE');
    expect(s.startedAtMs).toBe(0);
  });

  it('IDLE → TX on request; a second request while TX is a no-op', () => {
    const tx = pttRequestTx(initialPttState(), 1000);
    expect(tx.phase).toBe('TX');
    expect(tx.startedAtMs).toBe(1000);
    expect(pttRequestTx(tx, 2000)).toBe(tx); // same reference: no re-arm
  });

  it('TX → IDLE on release; release while IDLE is a no-op', () => {
    const idle = initialPttState();
    expect(pttReleaseTx(idle)).toBe(idle);
    const tx = pttRequestTx(idle, 0);
    const back = pttReleaseTx(tx);
    expect(back.phase).toBe('IDLE');
    expect(back.startedAtMs).toBe(0);
  });

  it('auto-cutoff at exactly 30 s; tick before the cap is inert', () => {
    expect(PTT_MAX_TX_MS).toBe(30_000);
    const tx = pttRequestTx(initialPttState(), 0);
    expect(pttTick(tx, PTT_MAX_TX_MS - 1)).toBe(tx); // still live
    const cut = pttTick(tx, PTT_MAX_TX_MS); // boundary inclusive → cutoff
    expect(cut.phase).toBe('IDLE');
    expect(pttTick(tx, PTT_MAX_TX_MS + 5_000).phase).toBe('IDLE');
  });

  it('IDLE blocks the tick: no fabricated transitions', () => {
    const idle = initialPttState();
    expect(pttTick(idle, 999_999)).toBe(idle);
  });

  it('elapsed/progress: 0 while IDLE, half at 15 s, clamped at the cap', () => {
    const idle = initialPttState();
    expect(pttTxElapsedMs(idle, 5000)).toBe(0);
    expect(pttTxProgress(idle, 5000)).toBe(0);
    const tx = pttRequestTx(idle, 0);
    expect(pttTxElapsedMs(tx, 15_000)).toBe(15_000);
    expect(pttTxProgress(tx, 15_000)).toBe(0.5);
    expect(pttTxProgress(tx, PTT_MAX_TX_MS * 2)).toBe(1);
  });
});

// ── NEW-VLL-2: a non-finite PTT clock must HOLD, never fabricate ─────────

describe('PTT tick/progress — non-finite clock (NEW-VLL-2)', () => {
  const tx = pttRequestTx(initialPttState(), 0);

  it('a +Infinity tick does NOT fabricate the 30 s auto-cutoff', () => {
    // RED INPUT pre-fix: `+Infinity - 0 >= PTT_MAX_TX_MS` is TRUE, so one
    // corrupt tick cut a LIVE burst — the driver (VoiceLoop.tsx :242-248) then
    // cancelled the speech and raised "PTT AUTO-CUTOFF". The row only described
    // a benign HOLD; +Infinity is the opposite and is the real bug.
    expect(pttTick(tx, Number.POSITIVE_INFINITY)).toBe(tx);
  });

  it('a NaN / -Infinity tick holds the burst on the same reference', () => {
    // GREEN ON BOTH BYTE SETS: `NaN >= cap` and `-Infinity >= cap` are already
    // false. Pinned here as a declared HOLD contract (the row's "becomes a real
    // bug the moment the branch gains an else"), not as an accident of IEEE
    // comparison. Sensitivity is carried by the +Infinity and anchor cases.
    expect(pttTick(tx, Number.NaN)).toBe(tx);
    expect(pttTick(tx, Number.NEGATIVE_INFINITY)).toBe(tx);
  });

  it('a burst keyed on a corrupt anchor is held, not cut off on the next tick', () => {
    // RED INPUT pre-fix: startedAtMs = -Infinity gives elapsed +Infinity, so
    // EVERY finite tick returned IDLE — the burst could not be held at all.
    const negInfAnchor: PttState = { phase: 'TX', startedAtMs: Number.NEGATIVE_INFINITY };
    expect(pttTick(negInfAnchor, 5_000)).toBe(negInfAnchor);
    const nanAnchor: PttState = { phase: 'TX', startedAtMs: Number.NaN };
    expect(pttTick(nanAnchor, 5_000)).toBe(nanAnchor);
  });

  it('elapsed/progress stay finite for every non-finite clock reading', () => {
    // RED INPUT pre-fix: NaN → elapsed NaN → progress NaN, which React renders
    // as `aria-valuenow="NaN"` (VoiceLoop.tsx :521) and as an invalid CSS width
    // (:528); +Infinity → elapsed +Infinity, progress pinned at 1 (a fabricated
    // "at the limit" reading).
    for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(pttTxElapsedMs(tx, nowMs)).toBe(0);
      expect(pttTxProgress(tx, nowMs)).toBe(0);
    }
    const nanAnchor: PttState = { phase: 'TX', startedAtMs: Number.NaN };
    expect(pttTxElapsedMs(nanAnchor, 5_000)).toBe(0);
    expect(pttTxProgress(nanAnchor, 5_000)).toBe(0);
  });

  it('finite clocks are untouched: half at 15 s, cutoff at exactly 30 s', () => {
    // The guard must not soften the safety limit it sits next to.
    expect(pttTxElapsedMs(tx, 15_000)).toBe(15_000);
    expect(pttTxProgress(tx, 15_000)).toBe(0.5);
    expect(pttTick(tx, PTT_MAX_TX_MS - 1)).toBe(tx);
    expect(pttTick(tx, PTT_MAX_TX_MS).phase).toBe('IDLE');
    expect(pttTick(tx, PTT_MAX_TX_MS + 5_000).phase).toBe('IDLE');
  });
});

describe('transcript bookkeeping', () => {
  const entry = (id: string, tMs: number): TranscriptEntry =>
    makeTranscriptEntry(id, 'ag-primary', 'FLIGHT', `msg ${id}`, tMs, 'OUT');

  it('append keeps chronological order and never mutates the input', () => {
    const a = entry('a', -60_000);
    const b = entry('b', 0);
    const base = [a];
    const next = appendTranscript(base, b);
    expect(next.map((e) => e.id)).toEqual(['a', 'b']);
    expect(base).toHaveLength(1); // original untouched
  });

  it('cap evicts the OLDEST lines first', () => {
    let list: TranscriptEntry[] = [];
    for (let i = 0; i < TRANSCRIPT_CAP + 10; i++) list = appendTranscript(list, entry(`e${i}`, i * 1000));
    expect(list).toHaveLength(TRANSCRIPT_CAP);
    expect(list[0]!.id).toBe('e10'); // e0..e9 fell off the top
    expect(list[list.length - 1]!.id).toBe(`e${TRANSCRIPT_CAP + 9}`);
  });

  it('makeTranscriptEntry carries every field through', () => {
    const e = makeTranscriptEntry('x', 'pad-intercom', 'RANGE', 'copy', -1500, 'IN');
    expect(e).toEqual({ id: 'x', channel: 'pad-intercom', from: 'RANGE', text: 'copy', tMs: -1500, dir: 'IN' });
  });
});

describe('filterTranscript', () => {
  const entries: TranscriptEntry[] = [
    makeTranscriptEntry('early', 'ag-primary', 'FLIGHT', 'Vehicle on internal power.', -60_000, 'IN'),
    makeTranscriptEntry('middle', 'pad-intercom', 'RANGE', 'Range is GO for launch.', -120_000, 'IN'),
    makeTranscriptEntry('late', 'ag-primary', 'TTC', 'Telemetry nominal.', 30_000, 'IN'),
  ];

  it('returns every entry for an empty query without reordering the chronology', () => {
    const result = filterTranscript(entries, '');
    expect(result.map((item) => item.id)).toEqual(['early', 'middle', 'late']);
    expect(result).not.toBe(entries);
  });

  it('ignores surrounding query whitespace and still matches case-insensitively', () => {
    expect(filterTranscript(entries, '  nOmInAl  ').map((item) => item.id)).toEqual(['late']);
  });

  it('matches transcript text case-insensitively and preserves input order', () => {
    expect(filterTranscript(entries, 'rAnGe').map((item) => item.id)).toEqual(['middle']);
    expect(filterTranscript(entries, 'NOMINAL').map((item) => item.id)).toEqual(['late']);
  });

  it('does not mutate the source list when filtering', () => {
    filterTranscript(entries, 'vehicle');
    expect(entries.map((item) => item.id)).toEqual(['early', 'middle', 'late']);
  });
});

describe('formatMissionStamp', () => {
  it('signs around liftoff: negative is T-, zero and up is T+', () => {
    expect(formatMissionStamp(-600_000)).toBe('T-10:00');
    expect(formatMissionStamp(-15_000)).toBe('T-00:15');
    expect(formatMissionStamp(0)).toBe('T+00:00');
    expect(formatMissionStamp(90_500)).toBe('T+01:30');
    expect(formatMissionStamp(2_700_000)).toBe('T+45:00');
  });
});

describe('loopbackLevel', () => {
  it('unity gain passes the level through; 0 dB is x1', () => {
    expect(loopbackLevel(0.5, 0)).toBeCloseTo(0.5);
  });
  it('clamps input and output to [0, 1]', () => {
    expect(loopbackLevel(2, 0)).toBe(1);
    expect(loopbackLevel(-1, 0)).toBe(0);
    expect(loopbackLevel(1, 20)).toBe(1); // boost can never exceed full scale
    expect(loopbackLevel(1, -6)).toBeLessThan(1);
  });
});

// ── A04 MINOR-m1: boot grace window ────────────────────────────────────────

describe('splitCalloutRelease — grace window (A04 m1)', () => {
  it('the window is ±5 s by default', () => {
    expect(CALLOUT_GRACE_WINDOW_S).toBe(5);
  });

  it('stale callouts are silently released, recent ones stay on the live path', () => {
    // At T+0: seq-start(-600), final-go(-120), internal-power(-60),
    // ignition(-15) are all >5 s stale → silent. liftoff(0) is NOW → live.
    const { silentIds, due } = splitCalloutRelease(0, EMPTY);
    expect(silentIds).toEqual(['vo-seq-start', 'vo-final-go', 'vo-internal-power', 'vo-ignition']);
    expect(due.map((d) => d.callout.id)).toEqual(['vo-liftoff']);
  });

  it('exactly graceS old stays LIVE (boundary inclusive on the replay side)', () => {
    // ignition at -15, clock at -10 → age is exactly 5 → NOT stale.
    const { silentIds, due } = splitCalloutRelease(-10, EMPTY);
    expect(silentIds).toEqual(['vo-seq-start', 'vo-final-go', 'vo-internal-power']);
    expect(due.map((d) => d.callout.id)).toEqual(['vo-ignition']);
  });

  it('a future clock releases nothing', () => {
    expect(splitCalloutRelease(-601, EMPTY)).toEqual({ silentIds: [], due: [] });
  });

  it('already-released ids appear in neither bucket', () => {
    const released = new Set(['vo-seq-start', 'vo-final-go']);
    const { silentIds, due } = splitCalloutRelease(0, released);
    expect(silentIds).not.toContain('vo-seq-start');
    expect(silentIds).not.toContain('vo-final-go');
    // The remaining stale nodes (internal-power -60, ignition -15) go to the
    // silent bucket; only liftoff (age 0) stays live.
    expect(silentIds).toEqual(['vo-internal-power', 'vo-ignition']);
    expect(due.map((d) => d.callout.id)).toEqual(['vo-liftoff']);
  });
});

// ── A04 MAJOR-M3: voiceSession module singleton ────────────────────────────

const entry = (id: string): TranscriptEntry =>
  makeTranscriptEntry(id, 'ag-primary', 'FLIGHT', `msg ${id}`, 0, 'OUT');

describe('voiceSession store (A04 M3)', () => {
  beforeEach(() => {
    voiceSession.reset();
  });

  it('snapshot identity is stable between publishes (useSyncExternalStore-safe)', () => {
    const a = voiceSession.getSnapshot();
    voiceSession.markReleased([]); // no change → no transition
    expect(voiceSession.getSnapshot()).toBe(a);
    voiceSession.append(entry('x'));
    const b = voiceSession.getSnapshot();
    expect(b).not.toBe(a);
    expect(b.version).toBe(a.version + 1);
    expect(voiceSession.getSnapshot()).toBe(b); // identity held
  });

  it('subscribers only hear real transitions; appendMany is ONE transition', () => {
    const l = vi.fn();
    const unsub = voiceSession.subscribe(l);
    voiceSession.appendMany([entry('a'), entry('b'), entry('c')]);
    expect(l).toHaveBeenCalledTimes(1);
    expect(voiceSession.getSnapshot().transcript.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    voiceSession.markReleased(['vo-liftoff']);
    expect(l).toHaveBeenCalledTimes(2);
    voiceSession.markReleased(['vo-liftoff']); // duplicate release → inert
    expect(l).toHaveBeenCalledTimes(2);
    unsub();
    voiceSession.append(entry('d'));
    expect(l).toHaveBeenCalledTimes(2);
  });

  it('boot silently adopts stale callouts ONCE per run (m1)', () => {
    // Mount mid-countdown at T-300: seq-start (-600) is stale → silent.
    const silent = voiceSession.boot(-300);
    expect(silent).toEqual(['vo-seq-start']);
    expect(voiceSession.getSnapshot().releasedIds.has('vo-seq-start')).toBe(true);
    expect(voiceSession.getSnapshot().transcript).toHaveLength(0); // NO replay line
    // A second window mounting later never re-runs the boot pass…
    expect(voiceSession.boot(-10)).toEqual([]);
    // …and a stale-but-unreleased node inside the window stays live:
    // (final-go is -120; at T-10 it is due-but-not-silent-adopted — the
    // boot pass already ran, so the normal driver path owns it.)
    expect(voiceSession.getSnapshot().releasedIds.has('vo-final-go')).toBe(false);
  });

  it('entry ids are monotonic per run and restart on reset', () => {
    expect(voiceSession.nextEntryId()).toBe('vo-1');
    expect(voiceSession.nextEntryId()).toBe('vo-2');
    voiceSession.reset();
    expect(voiceSession.nextEntryId()).toBe('vo-1');
  });

  it('reset wipes transcript + releases + boot state (cold clock, M11 MINOR-2)', () => {
    voiceSession.boot(0);
    voiceSession.markReleased(['vo-x']);
    voiceSession.append(entry('keep'));
    const v = voiceSession.getSnapshot().version;
    voiceSession.reset();
    const snap = voiceSession.getSnapshot();
    expect(snap.version).toBe(v + 1);
    expect(snap.transcript).toHaveLength(0);
    expect(snap.releasedIds.size).toBe(0);
    // Boot is armed again for the next run.
    expect(voiceSession.boot(0)).toContain('vo-seq-start');
  });

  it('reset on an already-cold store is a no-op (no spurious transition)', () => {
    const v = voiceSession.getSnapshot().version;
    const l = vi.fn();
    const unsub = voiceSession.subscribe(l);
    voiceSession.reset();
    expect(voiceSession.getSnapshot().version).toBe(v);
    expect(l).not.toHaveBeenCalled();
    unsub();
  });

  it('the transcript cap still evicts the oldest through the store', () => {
    const many = Array.from({ length: TRANSCRIPT_CAP + 5 }, (_, i) => entry(`e${i}`));
    voiceSession.appendMany(many);
    const list = voiceSession.getSnapshot().transcript;
    expect(list).toHaveLength(TRANSCRIPT_CAP);
    expect(list[0]!.id).toBe('e5');
  });

  it('duplicate windows share one truth: releases from one suppress the other', () => {
    // Window A releases the liftoff callout…
    voiceSession.markReleased(['vo-liftoff']);
    // …window B's driver (same pure scheduler, shared set) sees nothing due.
    const due = buildCalloutsFor(0, voiceSession.getSnapshot().releasedIds, DEFAULT_PSLV_SEQUENCE, [
      DEFAULT_CALLSCRIPT.find((c) => c.id === 'vo-liftoff')!,
    ]);
    expect(due).toHaveLength(0);
  });
});

// ── NEW-VLL-1: a non-finite mission clock must HOLD, never release ───────

describe('buildCalloutsFor — non-finite mission clock (NEW-VLL-1)', () => {
  it('a NaN clock releases 0 of the 10 pending callouts', () => {
    // The input that makes the pre-fix scheduler red: tSec = NaN, reachable
    // from a corrupted liftoffAtMs (missionClock.ts:130 publishes
    // tMinusSeconds = -NaN, which is NaN and NOT null, so the driver guard
    // `tSec === null` cannot catch it). Pre-fix `tOffsetS > tSec` is false
    // for every node, so ALL unreleased callouts came back due at once.
    expect(DEFAULT_CALLSCRIPT).toHaveLength(10);
    expect(buildCalloutsFor(Number.NaN, EMPTY)).toEqual([]);
  });

  it('a +Infinity clock holds the pass instead of releasing everything', () => {
    expect(buildCalloutsFor(Number.POSITIVE_INFINITY, EMPTY)).toEqual([]);
  });

  it('a -Infinity clock holds the pass (nothing is due at minus forever)', () => {
    expect(buildCalloutsFor(Number.NEGATIVE_INFINITY, EMPTY)).toEqual([]);
  });

  it('zero and negative tSec stay legitimate mission times, never missing', () => {
    expect(dueIds(-600)).toEqual(['vo-seq-start']);
    expect(dueIds(0)).toContain('vo-liftoff');
    expect(dueIds(-60)).toEqual(['vo-seq-start', 'vo-final-go', 'vo-internal-power']);
  });

  it('a callout with a non-finite node offset is skipped, never due', () => {
    const ghostNode = { ...DEFAULT_PSLV_SEQUENCE[0]!, id: 'ghost-node', tOffsetS: Number.NaN };
    const ghost = { ...DEFAULT_CALLSCRIPT[0]!, id: 'vo-ghost', milestoneId: 'ghost-node' };
    const due = buildCalloutsFor(
      3600,
      EMPTY,
      [...DEFAULT_PSLV_SEQUENCE, ghostNode],
      [...DEFAULT_CALLSCRIPT, ghost],
    );
    expect(due.map((d) => d.callout.id)).not.toContain('vo-ghost');
    expect(due.every((d) => Number.isFinite(d.tOffsetS))).toBe(true);
  });

  it('a NaN tick burns nothing: the pending script survives the next tick', () => {
    expect(buildCalloutsFor(Number.NaN, EMPTY)).toEqual([]);
    // After the clock heals, the same callouts are still releasable.
    expect(dueIds(0)).toContain('vo-liftoff');
  });
});

describe('splitCalloutRelease + voiceSession.boot — non-finite clock (NEW-VLL-1)', () => {
  beforeEach(() => {
    voiceSession.reset();
  });

  it('a NaN boot split yields neither silent ids nor a live replay', () => {
    expect(splitCalloutRelease(Number.NaN, EMPTY)).toEqual({ silentIds: [], due: [] });
  });

  it('a NaN clock marks no callout released through the driver path', () => {
    const due = buildCalloutsFor(Number.NaN, voiceSession.getSnapshot().releasedIds);
    voiceSession.markReleased(due.map((d) => d.callout.id));
    expect(voiceSession.getSnapshot().releasedIds.size).toBe(0);
    expect(voiceSession.getSnapshot().transcript).toHaveLength(0);
  });

  it('a NaN boot tick does not consume the once-per-run boot pass', () => {
    // Pre-fix this returned [] AND set booted = true, so the run's real first
    // finite clock never got the A04 m1 stale-callout adoption: a
    // mid-mission remount replayed the stale script WITH speech.
    expect(voiceSession.boot(Number.NaN)).toEqual([]);
    expect(voiceSession.boot(-300)).toEqual(['vo-seq-start']);
    expect(voiceSession.boot(-300)).toEqual([]); // still once per run
  });
});
