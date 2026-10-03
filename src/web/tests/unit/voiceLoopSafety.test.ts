/**
 * K3 wave-3 (2026-09-30): voice-loop SAFETY (D-mcc).
 *
 * The voice loop decides what the operator's speech was heard as and what the
 * panel may do next. Two rules are pinned here: a broken clock reading must
 * never print as a plausible mission stamp, and a non-finite audio level must
 * never escape the hard [0,1] sidetone clamp. The declared vocabulary
 * (channels + call script) is frozen so no window can rewrite it in place, and
 * the store's unsubscribe really returns void.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCalloutsFor,
  DEFAULT_CALLSCRIPT,
  DEFAULT_LOOP_CHANNELS,
  formatMissionStamp,
  loopbackLevel,
  makeTranscriptEntry,
  voiceSession,
  type LoopChannel,
  type ScriptedCallout,
} from '../../src/components/mcc/voiceLoopLogic';

// ── K3-17: a non-finite mission clock must not read as a real stamp ─────────

describe('K3-17 formatMissionStamp finite guard', () => {
  it('NaN and infinities render a missing stamp, never T+NaN:NaN', () => {
    // Pre-fix bytes: Math.floor(Math.abs(NaN)/1000) is NaN, so padStart left the
    // literal 'NaN' in place and the transcript line read 'T+NaN:NaN'.
    expect(formatMissionStamp(Number.NaN)).toBe('--:--');
    expect(formatMissionStamp(Number.POSITIVE_INFINITY)).toBe('--:--');
    expect(formatMissionStamp(Number.NEGATIVE_INFINITY)).toBe('--:--');
  });

  it('a real signed stamp is byte-identical to before', () => {
    expect(formatMissionStamp(0)).toBe('T+00:00');
    expect(formatMissionStamp(1)).toBe('T+00:00');
    expect(formatMissionStamp(1_999)).toBe('T+00:01');
    expect(formatMissionStamp(90_000)).toBe('T+01:30');
    expect(formatMissionStamp(-90_000)).toBe('T-01:30');
    expect(formatMissionStamp(-600_000)).toBe('T-10:00');
    expect(formatMissionStamp(3_661_000)).toBe('T+61:01');
  });
});

// ── K3-57: loopback level honours its hard [0,1] promise ─────────────────────

describe('K3-57 loopbackLevel finite guard', () => {
  it('a non-finite tx level degrades to silence, not NaN', () => {
    // Pre-fix bytes: Math.min(1, Math.max(0, NaN)) is NaN and Math.min(1, NaN)
    // is NaN, so the level escaped the clamp it documents.
    expect(loopbackLevel(Number.NaN, 0)).toBe(0);
    expect(loopbackLevel(Number.POSITIVE_INFINITY, 0)).toBe(0);
    expect(loopbackLevel(Number.NEGATIVE_INFINITY, 0)).toBe(0);
    expect(loopbackLevel(Number.NaN, 6)).toBe(0);
  });

  it('a non-finite gain is unity, not a silent kill or a NaN level', () => {
    expect(loopbackLevel(0.5, Number.NaN)).toBe(0.5);
    expect(loopbackLevel(0.25, Number.POSITIVE_INFINITY)).toBe(0.25);
    expect(loopbackLevel(Number.NaN, Number.NaN)).toBe(0);
  });

  it('the clamp itself still holds for in-range and out-of-range levels', () => {
    expect(loopbackLevel(0, 0)).toBe(0);
    expect(loopbackLevel(1, 0)).toBe(1);
    expect(loopbackLevel(2, 0)).toBe(1);
    expect(loopbackLevel(-1, 0)).toBe(0);
    expect(loopbackLevel(1, 6)).toBe(1);
    for (const t of [0, 0.13, 0.5, 0.77, 1]) {
      for (const g of [-24, -6, 0, 6, 24]) {
        const out = loopbackLevel(t, g);
        expect(Number.isFinite(out)).toBe(true);
        expect(out).toBeGreaterThanOrEqual(0);
        expect(out).toBeLessThanOrEqual(1);
      }
    }
  });
});
// ── K3-58: the declared vocabulary is immutable shared state ────────────────

describe('K3-58 frozen loop vocabulary', () => {
  it('freezing changes nothing about the declared vocabulary itself', () => {
    expect(DEFAULT_LOOP_CHANNELS.map((c) => c.id)).toEqual([
      'ag-primary',
      'ag-backup',
      'pad-intercom',
    ]);
    for (const c of DEFAULT_LOOP_CHANNELS) {
      expect(c.callsigns).toContain('FLIGHT');
      expect(['AG', 'INTERCOM', 'UHF']).toContain(c.kind);
    }
    expect(DEFAULT_CALLSCRIPT.length).toBe(10);
    expect(new Set(DEFAULT_CALLSCRIPT.map((c) => c.id)).size).toBe(10);
    expect(DEFAULT_CALLSCRIPT.map((c) => c.id)).toContain('vo-liftoff');
  });

  it('a stray mutation cannot rewrite the channels or the call script', () => {
    const channelsBefore = JSON.stringify(DEFAULT_LOOP_CHANNELS);
    const scriptBefore = JSON.stringify(DEFAULT_CALLSCRIPT);
    // Pre-fix bytes: both were plain exported arrays, so any push/assignment
    // from a window, a console tool or a test permanently rewrote them.
    const attempt = (fn: () => void): void => {
      try {
        fn();
      } catch {
        // frozen in strict mode -- the rejection IS the guard
      }
    };
    attempt(() => {
      (DEFAULT_LOOP_CHANNELS as LoopChannel[]).push({
        id: 'smuggled',
        name: 'SMUGGLED',
        kind: 'UHF',
        callsigns: ['MALLORY'],
      });
    });
    attempt(() => {
      (DEFAULT_LOOP_CHANNELS as LoopChannel[])[0]!.name = 'HIJACKED';
    });
    attempt(() => {
      (DEFAULT_LOOP_CHANNELS as LoopChannel[])[0]!.callsigns[0] = 'MALLORY';
    });
    attempt(() => {
      (DEFAULT_CALLSCRIPT as ScriptedCallout[]).pop();
    });
    attempt(() => {
      (DEFAULT_CALLSCRIPT as ScriptedCallout[])[0]!.text = 'HIJACKED';
    });
    expect(JSON.stringify(DEFAULT_LOOP_CHANNELS)).toBe(channelsBefore);
    expect(JSON.stringify(DEFAULT_CALLSCRIPT)).toBe(scriptBefore);
    expect(Object.isFrozen(DEFAULT_LOOP_CHANNELS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_LOOP_CHANNELS[0])).toBe(true);
    expect(Object.isFrozen(DEFAULT_LOOP_CHANNELS[0]!.callsigns)).toBe(true);
    expect(Object.isFrozen(DEFAULT_CALLSCRIPT)).toBe(true);
    expect(Object.isFrozen(DEFAULT_CALLSCRIPT[0])).toBe(true);
  });

  it('the frozen script still drives the live callout path', () => {
    const due = buildCalloutsFor(0, new Set<string>());
    expect(due.map((d) => d.callout.id)).toContain('vo-liftoff');
    expect(due.map((d) => d.tOffsetS)).toEqual([...due.map((d) => d.tOffsetS)].sort((a, b) => a - b));
  });
});

// ── K3-59: the store unsubscribe is void, not a leaked boolean ──────────────

describe('K3-59 voiceSession.subscribe contract', () => {
  it('unsubscribe() returns undefined, never a truthy delete result', () => {
    voiceSession.reset();
    // Pre-fix bytes: `return () => this.listeners.delete(listener)` leaked
    // `true` out of a `() => void` signature.
    const unsubscribe = voiceSession.subscribe(() => {});
    expect(typeof unsubscribe).toBe('function');
    expect(unsubscribe()).toBeUndefined();
    // idempotent: a second call is still void, not `false`
    expect(unsubscribe()).toBeUndefined();
  });

  it('unsubscribing really detaches the listener from later publishes', () => {
    voiceSession.reset();
    let seen = 0;
    const unsubscribe = voiceSession.subscribe(() => {
      seen += 1;
    });
    voiceSession.append(makeTranscriptEntry('k3-59-a', 'ag-primary', 'FLIGHT', 'a', 0, 'OUT'));
    expect(seen).toBe(1);
    unsubscribe();
    voiceSession.append(makeTranscriptEntry('k3-59-b', 'ag-primary', 'FLIGHT', 'b', 1, 'OUT'));
    expect(seen).toBe(1);
    voiceSession.reset();
    expect(seen).toBe(1);
    expect(voiceSession.getSnapshot().transcript).toEqual([]);
  });
});
