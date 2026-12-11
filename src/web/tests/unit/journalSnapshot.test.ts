/**
 * Evidence pack step 3 — `snapshotMissionJournal` (services/journalSnapshot.ts).
 *
 * The persisted journal snapshot must be a LOSSLESS projection (deep copies,
 * both clocks, params) inside a hard serialized byte budget, with the trim
 * keeping every inject/clear and filling the rest with the NEWEST commands.
 * An empty journal must yield `undefined` (key omitted on the record), and
 * the projection must be deterministic — same input, same bytes.
 */
import { describe, it, expect } from 'vitest';
import { snapshotMissionJournal, JOURNAL_SNAPSHOT_MAX_BYTES } from '../../src/services/journalSnapshot';
import type { MissionEvent } from '../../src/sim/branchSimulator';

function cmd(seq: number, over: Partial<MissionEvent> = {}): MissionEvent {
  return {
    seq,
    kind: 'command',
    atMissionTimeSeconds: seq * 10,
    wallClockMs: 1_700_000_000_000 + seq * 1000,
    label: 'ADCS_SWITCH_WHEEL_SPARE',
    commandName: 'ADCS_SWITCH_WHEEL_SPARE',
    parameters: {},
    ...over,
  };
}

function inj(seq: number, over: Partial<MissionEvent> = {}): MissionEvent {
  return {
    seq,
    kind: 'inject',
    atMissionTimeSeconds: seq * 10,
    wallClockMs: 1_700_000_000_000 + seq * 1000,
    label: 'RW2_BEARING_DEGRADATION',
    faultType: 'RW2_BEARING_DEGRADATION',
    intensity: 0.8,
    injectParams: {},
    ...over,
  };
}

function clr(seq: number, over: Partial<MissionEvent> = {}): MissionEvent {
  return {
    seq,
    kind: 'clear',
    atMissionTimeSeconds: seq * 10,
    wallClockMs: 1_700_000_000_000 + seq * 1000,
    label: 'Clear all faults',
    ...over,
  };
}

describe('snapshotMissionJournal — projection', () => {
  it('empty journal ⇒ undefined (field absent on the record)', () => {
    expect(snapshotMissionJournal([])).toBeUndefined();
  });

  it('small round-trip: both clocks, params, intensity survive; derivable labels and empty param objects drop', () => {
    const events: MissionEvent[] = [
      inj(1, { injectParams: { rampSeconds: 30, severity: 2 } }),
      cmd(2, { parameters: { wheel: 4, note: 'spare in' } }),
      clr(3),
    ];
    const snap = snapshotMissionJournal(events);
    expect(snap).toEqual({
      version: 1,
      truncated: false,
      omittedCount: 0,
      events: [
        {
          seq: 1,
          kind: 'inject',
          atMissionTimeSeconds: 10,
          wallClockMs: 1_700_000_000_000 + 1000,
          faultType: 'RW2_BEARING_DEGRADATION',
          intensity: 0.8,
          injectParams: { rampSeconds: 30, severity: 2 },
        },
        {
          seq: 2,
          kind: 'command',
          atMissionTimeSeconds: 20,
          wallClockMs: 1_700_000_000_000 + 2000,
          commandName: 'ADCS_SWITCH_WHEEL_SPARE',
          parameters: { wheel: 4, note: 'spare in' },
        },
        {
          seq: 3,
          kind: 'clear',
          atMissionTimeSeconds: 30,
          wallClockMs: 1_700_000_000_000 + 3000,
        },
      ],
    });
  });

  it('keeps a non-derivable label verbatim (actor names are evidence)', () => {
    const snap = snapshotMissionJournal([
      cmd(1, { label: 'ADCS_SWITCH_WHEEL_SPARE (operator: rivera)' }),
    ]);
    expect(snap?.events[0]?.label).toBe('ADCS_SWITCH_WHEEL_SPARE (operator: rivera)');
  });

  it('copies — never retains the live objects (shallow journal copy is not enough)', () => {
    const params: Record<string, unknown> = { wheel: 4 };
    const event = cmd(1, { parameters: params });
    const snap = snapshotMissionJournal([event]);
    params.wheel = 99;
    event.atMissionTimeSeconds = -1;
    expect(snap?.events[0]?.parameters).toEqual({ wheel: 4 });
    expect(snap?.events[0]?.atMissionTimeSeconds).toBe(10);
  });

  it('applies the server-mirror per-value caps: strings >2048 dropped, non-scalars dropped, ≤64 keys', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 80; i++) many[`k${i}`] = i;
    const snap = snapshotMissionJournal([
      cmd(1, {
        parameters: {
          big: 'x'.repeat(2049),
          ok: 'y'.repeat(2048),
          nested: { a: 1 },
          arr: [1],
          nan: Number.NaN,
          ...many,
        },
      }),
    ]);
    const params = snap?.events[0]?.parameters ?? {};
    expect('big' in params).toBe(false);
    expect(params.ok).toBe('y'.repeat(2048));
    expect('nested' in params).toBe(false);
    expect('arr' in params).toBe(false);
    expect('nan' in params).toBe(false);
    expect(Object.keys(params).length).toBeLessThanOrEqual(64);
  });

  it('sanitizes faultType/commandName/intensity server-strictly: >128-char tokens dropped (never truncated), non-finite/negative intensity dropped', () => {
    const longToken = 'F'.repeat(129);
    const snap = snapshotMissionJournal([
      inj(1, { faultType: longToken, label: longToken, intensity: Number.NaN }),
      inj(2, { intensity: -0.5 }),
      inj(3, { intensity: Number.POSITIVE_INFINITY }),
      cmd(4, { commandName: 'C'.repeat(129), label: 'C'.repeat(129) }),
      inj(5, { faultType: 'F'.repeat(128), label: 'F'.repeat(128), intensity: 0 }),
    ]);
    const [e1, e2, e3, e4, e5] = snap!.events;
    // >128 token: key omitted entirely — a truncated token would name a
    // different fault/command than the one that ran.
    expect(e1!.faultType).toBeUndefined();
    expect(e4!.commandName).toBeUndefined();
    // Non-finite / negative intensity: key omitted (never clamped — clamping
    // would fabricate a severity). NaN would otherwise 400 the whole AAR.
    expect(e1!.intensity).toBeUndefined();
    expect(e2!.intensity).toBeUndefined();
    expect(e3!.intensity).toBeUndefined();
    // Boundary: exactly 128 chars and intensity 0 survive.
    expect(e5!.faultType).toBe('F'.repeat(128));
    expect(e5!.intensity).toBe(0);
    // Events themselves always survive per-value sanitization.
    expect(snap!.events).toHaveLength(5);
  });

  it('is deterministic: same input ⇒ identical bytes, and input order is preserved in the kept set', () => {
    const events = [inj(5), cmd(6), clr(7), cmd(8)];
    const a = JSON.stringify(snapshotMissionJournal(events));
    const b = JSON.stringify(snapshotMissionJournal(events));
    expect(a).toBe(b);
    expect(snapshotMissionJournal(events)?.events.map((e) => e.seq)).toEqual([5, 6, 7, 8]);
  });
});

describe('snapshotMissionJournal — byte-budget trim (12,288 default)', () => {
  it('5000-event journal: serialized ≤ 12,288, truncated, every inject/clear present, newest commands kept, omittedCount exact', () => {
    const events: MissionEvent[] = [];
    const injectClearSeqs: number[] = [];
    for (let seq = 1; seq <= 5000; seq++) {
      if (seq === 1000) {
        events.push(inj(seq));
      } else if (seq === 2500) {
        events.push(clr(seq));
      } else if (seq === 4000) {
        events.push(inj(seq));
      } else {
        events.push(cmd(seq));
      }
      if (seq === 1000 || seq === 2500 || seq === 4000) injectClearSeqs.push(seq);
    }

    const snap = snapshotMissionJournal(events);
    expect(snap).toBeDefined();
    expect(snap!.version).toBe(1);
    expect(snap!.truncated).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(snap)).length).toBeLessThanOrEqual(
      JOURNAL_SNAPSHOT_MAX_BYTES,
    );

    const keptSeqs = snap!.events.map((e) => e.seq);
    // ALL inject/clear present, in full.
    for (const seq of injectClearSeqs) expect(keptSeqs).toContain(seq);
    // Newest command (seq 5000) kept; oldest command (seq 1) trimmed away.
    expect(keptSeqs).toContain(5000);
    expect(keptSeqs).not.toContain(1);
    // Chronological order preserved.
    expect(keptSeqs).toEqual([...keptSeqs].sort((a, b) => a - b));
    // omittedCount counts exactly the excluded-by-trim events.
    expect(snap!.omittedCount).toBe(5000 - snap!.events.length);
    expect(snap!.omittedCount).toBeGreaterThan(0);
  });

  it('inject/clear alone over budget: oldest inject/clear drop (counted), budget still hard-bounded', () => {
    const events: MissionEvent[] = [];
    for (let seq = 1; seq <= 400; seq++) {
      // Each inject carries 64 cap-legal keys (the per-object cap) so their
      // combined size busts 12,288 alone. A fat STRING in injectParams would
      // not work: the projector drops non-number/boolean values there.
      const injectParams: Record<string, number> = {};
      for (let k = 0; k < 64; k++) injectParams[`padKey${seq}_${k}`] = k;
      events.push(inj(seq, { injectParams }));
    }
    const snap = snapshotMissionJournal(events);
    expect(snap!.truncated).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(snap)).length).toBeLessThanOrEqual(
      JOURNAL_SNAPSHOT_MAX_BYTES,
    );
    // Newest inject/clear kept; the oldest dropped and counted.
    expect(snap!.events.map((e) => e.seq)).toContain(400);
    expect(snap!.events.map((e) => e.seq)).not.toContain(1);
    expect(snap!.omittedCount).toBe(400 - snap!.events.length);
  });

  it('UTF-8 byte budget: an all-é payload that would "fit" in UTF-16 units is trimmed in bytes', () => {
    // 'é' is 1 UTF-16 code unit but 2 UTF-8 bytes. A String.length budget
    // would wave this payload through; the server's 16 kb byte limit would
    // then 400 the whole AAR. 300 commands × ~3.9 KB of é ≈ 1.17M UTF-16
    // units — far over either way — so keep the payload near the boundary:
    // 40 commands × 600 é ≈ 24k UTF-16 units (over), but the discriminator is
    // the byte assertion below plus a mid-size case.
    const events: MissionEvent[] = [];
    for (let seq = 1; seq <= 40; seq++) {
      events.push(cmd(seq, { parameters: { note: 'é'.repeat(600) } }));
    }
    const snap = snapshotMissionJournal(events);
    expect(snap!.truncated).toBe(true);
    const bytes = new TextEncoder().encode(JSON.stringify(snap)).length;
    expect(bytes).toBeLessThanOrEqual(JOURNAL_SNAPSHOT_MAX_BYTES);
    // The kept set must fit in BYTES — a UTF-16-length budget would have kept
    // roughly twice as many events and busted the byte limit.
    expect(snap!.events.length).toBeLessThan(40);
    expect(snap!.omittedCount).toBe(40 - snap!.events.length);
    // Boundary discriminator: 8 commands × 700 é ≈ 5.6k UTF-16 units of
    // string content (≈11.2k bytes) + overhead — fits in UTF-16 units under
    // 12,288 but NOT in bytes once serialized with the rest, unless trimmed.
    const near: MissionEvent[] = [];
    for (let seq = 1; seq <= 8; seq++) {
      near.push(cmd(seq, { parameters: { note: 'é'.repeat(700) } }));
    }
    const nearSnap = snapshotMissionJournal(near);
    const nearBytes = new TextEncoder().encode(JSON.stringify(nearSnap)).length;
    expect(nearBytes).toBeLessThanOrEqual(JOURNAL_SNAPSHOT_MAX_BYTES);
    // If the full set fits in bytes it is un-truncated; otherwise the trim
    // must have run — either way the BYTE length is the invariant.
    if (nearSnap!.truncated) {
      expect(nearSnap!.omittedCount).toBeGreaterThan(0);
    }
  });

  it('honours a caller-supplied maxBytes', () => {
    const events = Array.from({ length: 50 }, (_, i) => cmd(i + 1));
    const snap = snapshotMissionJournal(events, { maxBytes: 1024 });
    expect(new TextEncoder().encode(JSON.stringify(snap)).length).toBeLessThanOrEqual(1024);
    expect(snap!.truncated).toBe(true);
    expect(snap!.events.map((e) => e.seq)).toContain(50); // newest kept
  });
});
