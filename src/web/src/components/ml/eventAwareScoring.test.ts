/**
 * Pins for the event-aware live scoring in eventAwareScoring.ts.
 *
 * The load-bearing claim (ESA-ADB arXiv:2406.17826; Huet et al.
 * arXiv:2206.13167): alarm-spamming must not look responsive. These
 * tests construct the SAME synthetic fault run three ways — precise,
 * always-alarm, partial spam — and assert the spammers score worse on
 * the honest pair (random-baseline-normalized coverage + nominal
 * false-alarm tax), never better.
 *
 * Honest-limit pin: a partial spammer with 100% fault coverage also
 * normalizes to 1 (coverage is capped). The separation is the nominal
 * figures. If a future edit makes normalized alone separate them, this
 * file's limit test goes red and the doc comment must be revisited —
 * deliberately.
 *
 * House rule: ZERO jest-dom matchers (same gate as the monitor suite).
 */
import { describe, expect, it } from 'vitest';
import {
  chanceCoverage,
  groupAlarmEvents,
  groupContiguousEvents,
  normalizeCoverage,
  scoreAlarmHistory,
  WATCH_HISTORY_CAP,
  type AlarmSample,
} from './eventAwareScoring';
import {
  aggregateEventQualityF05,
  effectiveEventQualityF05,
} from './eventAwareScoring';

/** 100 ticks; fault active on ticks 40..49 (one true event, length 10). */
const run = (alarmed: (tick: number) => boolean): AlarmSample[] =>
  Array.from({ length: 100 }, (_, tick) => ({
    tick,
    alarmed: alarmed(tick),
    faultActive: tick >= 40 && tick <= 49,
  }));

const precise = run((t) => t >= 40 && t <= 49);
const alwaysSpam = run(() => true);
// Sparse spam: covers the fault AND fires 5 isolated nominal bursts.
const burstTicks = new Set([5, 15, 25, 60, 80]);
const sparseSpam = run((t) => (t >= 40 && t <= 49) || burstTicks.has(t));
// Dense partial spam: covers the fault AND every other nominal tick.
const denseSpam = run((t) => (t >= 40 && t <= 49) || t % 2 === 0);
const silent = run(() => false);
const lateOnly = run((t) => t >= 47 && t <= 49);
const preEventOnly = run((t) => t >= 30 && t <= 39);
const nominalOnlyNoFault = run((t) => t === 10).map((x) => ({
  ...x,
  faultActive: false,
}));

describe('event grouping', () => {
  it('groups contiguous fault runs into one true event', () => {
    expect(groupContiguousEvents(precise, (s) => s.faultActive)).toEqual([
      { startTick: 40, endTick: 49, tickCount: 10 },
    ]);
  });

  it('gap-merges alarm runs (the offline 3-point rule), splits beyond it', () => {
    // Alarm ticks {0,1,4,5,12}: the 2-tick gap (2,3) merges into one event
    // spanning 0..5; the 6-tick gap before 12 splits it off.
    const samples: AlarmSample[] = Array.from({ length: 13 }, (_, tick) => ({
      tick,
      alarmed: [0, 1, 4, 5, 12].includes(tick),
      faultActive: false,
    }));
    expect(groupAlarmEvents(samples, 3)).toEqual([
      { startTick: 0, endTick: 5, tickCount: 6 },
      { startTick: 12, endTick: 12, tickCount: 1 },
    ]);
  });

  it('does not fuse runs separated by an absent tick', () => {
    const samples: AlarmSample[] = [
      { tick: 0, alarmed: true, faultActive: true },
      // tick 1 absent (telemetry gap): next sample is tick 2
      { tick: 2, alarmed: false, faultActive: true },
    ];
    // Sample-contiguity: both faultActive samples are consecutive SAMPLES,
    // so one run spanning ticks 0..2 with 2 evaluated samples. The point
    // is tickCount counts evaluated samples, not tick-number span.
    expect(groupContiguousEvents(samples, (s) => s.faultActive)).toEqual([
      { startTick: 0, endTick: 2, tickCount: 2 },
    ]);
  });

  it('does not fuse alarm runs across a large tick-number jump (skipped ticks)', () => {
    // Alarms at ticks 0 and 100 with NO samples in between (skipped ticks,
    // not quiet ticks): sample-adjacent, but 100 ticks apart. A gap merge
    // measured in samples would fuse them into one 0..100 event.
    const samples: AlarmSample[] = [
      { tick: 0, alarmed: true, faultActive: false },
      { tick: 100, alarmed: true, faultActive: false },
    ];
    expect(groupAlarmEvents(samples, 3)).toEqual([
      { startTick: 0, endTick: 0, tickCount: 1 },
      { startTick: 100, endTick: 100, tickCount: 1 },
    ]);
  });
});

describe('defect (1): detection requires an alarm tick INSIDE the true event', () => {
  it('alarmed@0 / fault-only@50 / alarmed@100: fault is MISSED, two false events', () => {
    // The reviewer's exact scenario: the ONLY samples are alarms at tick 0
    // and tick 100 with one silent fault sample at tick 50 between them.
    // The old sample-counted gap merge fused the two alarms into ONE
    // 0..100 alarm event overlapping the fault — crediting a detection
    // with no alarm inside the fault — and hid both false alarms.
    const samples: AlarmSample[] = [
      { tick: 0, alarmed: true, faultActive: false },
      { tick: 50, alarmed: false, faultActive: true },
      { tick: 100, alarmed: true, faultActive: false },
    ];
    const s = scoreAlarmHistory(samples);
    expect(s.trueEvents).toBe(1);
    expect(s.detectedEvents).toBe(0);
    expect(s.missedEvents).toBe(1);
    expect(s.eventRecall).toBe(0);
    expect(s.trueEventCoverage).toBe(0);
    expect(s.falseAlarmEvents).toBe(2);
    expect(s.tickPrecision).toBe(0);
    expect(s.eventQualityF05).toBe(0);
  });

  it('span-crossing alarms earn no detection credit — an alarm inside is required', () => {
    // Alarms at 0 and 4 with quiet samples 1..3: the 3-tick gap merges (the
    // offline 3-point rule) into ONE span 0..4 — but detection still
    // requires an ACTUALLY alarmed sample inside the fault at tick 2, and
    // there is none. The merged span merely crosses it.
    const samples: AlarmSample[] = Array.from({ length: 5 }, (_, tick) => ({
      tick,
      alarmed: tick === 0 || tick === 4,
      faultActive: tick === 2,
    }));
    const s = scoreAlarmHistory(samples);
    expect(groupAlarmEvents(samples, 3)).toEqual([
      { startTick: 0, endTick: 4, tickCount: 5 },
    ]);
    expect(s.detectedEvents).toBe(0);
    expect(s.missedEvents).toBe(1);
    // Not cleared as a false alarm either: its alarm ticks are nominal
    // (none inside a true event), so the tax stands.
    expect(s.falseAlarmEvents).toBe(1);
    expect(s.tickPrecision).toBe(0);
  });

  it('unknown tick-number discontinuity splits alarm and true events alike', () => {
    // A rewound/non-monotonic tick stamp is a discontinuity: nothing may
    // fuse across it conservatively.
    const samples: AlarmSample[] = [
      { tick: 50, alarmed: true, faultActive: true },
      { tick: 10, alarmed: true, faultActive: true },
    ];
    expect(groupAlarmEvents(samples, 3)).toEqual([
      { startTick: 50, endTick: 50, tickCount: 1 },
      { startTick: 10, endTick: 10, tickCount: 1 },
    ]);
    expect(groupContiguousEvents(samples, (x) => x.faultActive)).toEqual([
      { startTick: 50, endTick: 50, tickCount: 1 },
      { startTick: 10, endTick: 10, tickCount: 1 },
    ]);
  });
});

describe('defect (2): a faulted-but-silent subsystem contributes F0.5 = 0', () => {
  it('effective quality: silent-with-fault = 0; no fault = null; scored = its score', () => {
    // Silent detector on the synthetic fault run: eventQualityF05 null
    // (no alarms → precision undefined) but trueEvents 1, missed 1.
    const s = scoreAlarmHistory(silent);
    expect(s.eventQualityF05).toBeNull();
    expect(s.trueEvents).toBe(1);
    expect(effectiveEventQualityF05(s)).toBe(0);
    // No true event at all → still absent, never a manufactured 0.
    expect(
      effectiveEventQualityF05(
        scoreAlarmHistory(nominalOnlyNoFault),
      ),
    ).toBeNull();
    // Scored detector keeps its score.
    expect(effectiveEventQualityF05(scoreAlarmHistory(precise))).toBe(1);
  });

  it('headline mean counts the silent subsystem: (1 + 0) / 2 = 0.50, not 1.00', () => {
    // The reviewer's case: THERMAL perfect, ADCS missed its only fault and
    // never alarmed → ADCS eventQualityF05 null. The old headline averaged
    // only non-null values and printed THERMAL's 1.00 alone.
    const headline = aggregateEventQualityF05([
      scoreAlarmHistory(precise),
      scoreAlarmHistory(silent),
    ]);
    expect(headline).toBeCloseTo(0.5, 9);
  });

  it('headline stays absent only when NO subsystem has a true event', () => {
    const headline = aggregateEventQualityF05([
      scoreAlarmHistory(nominalOnlyNoFault),
      scoreAlarmHistory(nominalOnlyNoFault),
    ]);
    expect(headline).toBeNull();
  });
});

describe('spam vs precise on the same synthetic fault run', () => {
  it('precise detector: 1 detected, normalized 1, F0.5 1, zero nominal tax', () => {
    const s = scoreAlarmHistory(precise);
    expect(s.trueEvents).toBe(1);
    expect(s.detectedEvents).toBe(1);
    expect(s.missedEvents).toBe(0);
    expect(s.eventRecall).toBe(1);
    expect(s.trueEventCoverage).toBe(1);
    expect(s.dutyCycle).toBeCloseTo(0.1, 9);
    expect(s.normalizedScore).toBe(1);
    expect(s.tickPrecision).toBe(1);
    expect(s.affiliationRecall).toBe(1);
    expect(s.eventQualityF05).toBe(1);
    expect(s.falseAlarmEvents).toBe(0);
    expect(s.nominalAlarmRate).toBe(0);
    expect(s.falseAlarmsPerHour).toBe(0);
    expect(s.meanLeadTicks).toBe(0);
  });

  it('always-alarm spammer: detects 1/1 but normalized 0, F0.5 ~0.12, nominal rate 1', () => {
    const s = scoreAlarmHistory(alwaysSpam);
    expect(s.detectedEvents).toBe(1);
    expect(s.eventRecall).toBe(1);
    expect(s.dutyCycle).toBe(1);
    // The anti-gaming pins: perfect hit rate, zero credit beyond chance,
    // and the precision-weighted headline collapses (tickP = 10/100).
    expect(s.normalizedScore).toBe(0);
    expect(s.tickPrecision).toBeCloseTo(0.1, 9);
    expect(s.eventQualityF05 as number).toBeLessThan(0.2);
    expect(s.nominalAlarmRate).toBe(1);
    // One fused alarm event overlapping the fault: event-count tax is 0,
    // which is exactly why nominalAlarmRate + tickPrecision exist.
    expect(s.falseAlarmEvents).toBe(0);
  });

  it('sparse spammer: normalized 1 (honest limit) but F0.5 and false events tax it', () => {
    const s = scoreAlarmHistory(sparseSpam);
    expect(s.detectedEvents).toBe(1);
    expect(s.falseAlarmEvents).toBe(5);
    expect(s.nominalAlarmRate).toBeCloseTo(5 / 90, 9);
    // 5 false events over 90 nominal ticks * 0.4s = 36s = 0.01h -> 500/hr.
    expect(s.falseAlarmsPerHour).toBeCloseTo(500, 6);
    // tickP = 10/15 alarm ticks inside the fault -> F0.5 ≈ 0.714 < precise 1.
    expect(s.tickPrecision).toBeCloseTo(10 / 15, 9);
    expect(s.eventQualityF05 as number).toBeLessThan(0.8);
    expect(s.eventQualityF05 as number).toBeGreaterThan(0.6);
    // Score the precise detector strictly better on the tax pair.
    const p = scoreAlarmHistory(precise);
    expect(s.falseAlarmsPerHour as number).toBeGreaterThan(p.falseAlarmsPerHour as number);
    expect(s.nominalAlarmRate as number).toBeGreaterThan(p.nominalAlarmRate as number);
    expect(p.eventQualityF05 as number).toBeGreaterThan(s.eventQualityF05 as number);
  });

  it('dense spammer: fused event hides the count tax, nominal rate exposes it', () => {
    const s = scoreAlarmHistory(denseSpam);
    expect(s.detectedEvents).toBe(1);
    expect(s.nominalAlarmRate).toBeGreaterThan(0.4);
    expect(s.nominalAlarmRate as number).toBeGreaterThan(
      scoreAlarmHistory(precise).nominalAlarmRate as number,
    );
  });

  it('spammers never outscore the precise detector on F0.5 (pairwise gate)', () => {
    const p = scoreAlarmHistory(precise);
    expect(p.eventQualityF05).toBe(1);
    for (const spam of [alwaysSpam, sparseSpam, denseSpam]) {
      const s = scoreAlarmHistory(spam);
      expect(s.eventQualityF05 as number).toBeLessThan(p.eventQualityF05 as number);
      expect(s.nominalAlarmRate).not.toBe(0);
    }
    // Random firing (seeded PRNG, duty ~0.1) must not approach precise:
    // every draw stays ≤0.3 (measured ≤0.24 across seeds in the sanity run).
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let trial = 0; trial < 4; trial++) {
      const noisy = run(() => rand() < 0.1);
      const s = scoreAlarmHistory(noisy);
      expect((s.eventQualityF05 ?? 0) as number).toBeLessThanOrEqual(0.3);
    }
    // One lucky tick inside the fault: recall credit is coverage 1/10,
    // so F0.5 ≈ 0.36 — luck is priced, not rewarded with a perfect score.
    const lucky = scoreAlarmHistory(run((t) => t === 44));
    expect(lucky.tickPrecision).toBe(1);
    expect(lucky.affiliationRecall).toBeCloseTo(0.1, 9);
    expect(lucky.eventQualityF05 as number).toBeLessThan(0.5);
    expect(lucky.eventQualityF05 as number).toBeGreaterThan(0.3);
  });

  it('silent detector: missed event, zero coverage, zero normalized, F0.5 absent', () => {
    const s = scoreAlarmHistory(silent);
    expect(s.detectedEvents).toBe(0);
    expect(s.missedEvents).toBe(1);
    expect(s.eventRecall).toBe(0);
    expect(s.trueEventCoverage).toBe(0);
    expect(s.normalizedScore).toBe(0);
    expect(s.tickPrecision).toBeNull();
    expect(s.affiliationRecall).toBe(0);
    expect(s.eventQualityF05).toBeNull();
    expect(s.meanLeadTicks).toBeNull();
  });

  it('late-only detector: detected, partial coverage, positive lead, F0.5 < 1', () => {
    const s = scoreAlarmHistory(lateOnly);
    expect(s.detectedEvents).toBe(1);
    expect(s.trueEventCoverage).toBeCloseTo(0.3, 9);
    expect(s.meanLeadTicks).toBe(7);
    expect(s.normalizedScore as number).toBeLessThan(1);
    expect(s.normalizedScore as number).toBeGreaterThan(0);
    // Precision perfect, distance-shaped recall = coverage 0.3 -> F0.5 ≈ 0.68.
    expect(s.tickPrecision).toBe(1);
    expect(s.affiliationRecall).toBeCloseTo(0.3, 9);
    expect(s.eventQualityF05 as number).toBeLessThan(1);
    expect(s.eventQualityF05 as number).toBeGreaterThan(0.6);
  });

  it('pre-event-only alarming earns NO detection credit and F0.5 0', () => {
    const s = scoreAlarmHistory(preEventOnly);
    expect(s.detectedEvents).toBe(0);
    expect(s.missedEvents).toBe(1);
    expect(s.trueEventCoverage).toBe(0);
    expect(s.meanLeadTicks).toBeNull();
    // ...and the pre-event burst is a false alarm event on nominal time.
    expect(s.falseAlarmEvents).toBe(1);
    expect(s.tickPrecision).toBe(0);
    expect(s.eventQualityF05).toBe(0);
  });

  it('no true event yet: recall/coverage/normalized are ABSENT (null), not 0', () => {
    const nominalOnly = run((t) => t === 10);
    const s = scoreAlarmHistory(nominalOnly.map((x) => ({ ...x, faultActive: false })));
    expect(s.trueEvents).toBe(0);
    expect(s.eventRecall).toBeNull();
    expect(s.trueEventCoverage).toBeNull();
    expect(s.normalizedScore).toBeNull();
    expect(s.falseAlarmEvents).toBe(1);
  });

  it('multiple true events: detected/missed split per event', () => {
    const samples: AlarmSample[] = Array.from({ length: 60 }, (_, tick) => ({
      tick,
      alarmed: tick >= 10 && tick <= 14, // covers first fault only
      faultActive: (tick >= 10 && tick <= 14) || (tick >= 40 && tick <= 44),
    }));
    const s = scoreAlarmHistory(samples);
    expect(s.trueEvents).toBe(2);
    expect(s.detectedEvents).toBe(1);
    expect(s.missedEvents).toBe(1);
    expect(s.eventRecall).toBe(0.5);
  });
});

describe('defect (4): skipped beats — fusion is a DELIBERATE, pinned contract', () => {
  it('two fault samples 100 tick numbers apart without a quiet sample stay ONE true event (compensated by disclosure)', () => {
    // A skipped/skipped-batch tick records NO sample for that subsystem, so
    // the two faultActive samples below are consecutive SAMPLES with no
    // quiet sample between them. groupContiguousEvents follows sample
    // contiguity (a242 restored it; the sample-order pin above keeps
    // tickCount = evaluated samples, not the tick span), so they fuse into
    // ONE true event of tickCount 2 — the compression. That fusion is
    // accepted deliberately and compensated by the modal's rendered
    // disclosure (clock = completed inference beats; a withheld/skipped
    // tick compresses the clock). If this fusion ever stops being intended,
    // this pin goes red and the disclosure must be revisited.
    const samples: AlarmSample[] = [
      { tick: 0, alarmed: false, faultActive: true },
      { tick: 100, alarmed: false, faultActive: true },
    ];
    expect(groupContiguousEvents(samples, (s) => s.faultActive)).toEqual([
      { startTick: 0, endTick: 100, tickCount: 2 },
    ]);
    const s = scoreAlarmHistory(samples);
    // One (missed) true event — the two observations are not counted as two
    // separate faults, and the silent fault is still taxed as 0 in F0.5
    // semantics via missedEvents/coverage.
    expect(s.trueEvents).toBe(1);
    expect(s.missedEvents).toBe(1);
    expect(s.trueEventCoverage).toBe(0);
  });

  it('an intervening QUIET sample still splits what a skipped tick fuses', () => {
    // The fusion above is bounded: an observed quiet tick between fault
    // samples proves the fault cleared, so the runs stay separate. The
    // disclosure therefore overstates precision only across ticks that
    // recorded no sample at all — never across observed quiet time.
    const samples: AlarmSample[] = [
      { tick: 0, alarmed: false, faultActive: true },
      { tick: 50, alarmed: false, faultActive: false },
      { tick: 100, alarmed: false, faultActive: true },
    ];
    expect(groupContiguousEvents(samples, (s) => s.faultActive)).toEqual([
      { startTick: 0, endTick: 0, tickCount: 1 },
      { startTick: 100, endTick: 100, tickCount: 1 },
    ]);
    expect(scoreAlarmHistory(samples).trueEvents).toBe(2);
  });
});

describe('normalization units', () => {
  it('random firing at any duty normalizes to ~0; precise coverage to 1', () => {
    expect(chanceCoverage(0.3)).toBe(0.3);
    expect(normalizeCoverage(0.3, 0.3)).toBe(0);
    expect(normalizeCoverage(0.9, 0.9)).toBe(0);
    expect(normalizeCoverage(1, 0.1)).toBeCloseTo(1, 9);
    expect(normalizeCoverage(1, 1)).toBe(0); // always-alarm ceiling
    expect(normalizeCoverage(0, 0)).toBe(0);
  });

  it('empty history scores absent, not perfect', () => {
    const s = scoreAlarmHistory([]);
    expect(s.samples).toBe(0);
    expect(s.eventRecall).toBeNull();
    expect(s.normalizedScore).toBeNull();
    expect(s.nominalAlarmRate).toBeNull();
    expect(s.falseAlarmsPerHour).toBeNull();
  });

  it('watch-history cap is exactly 9,000 samples — the disclosed rolling window', () => {
    // (5) The modal discloses "last 9,000 samples of this watch session" by
    // formatting this constant; pinning the production VALUE here is what
    // makes that copy true. 9,000 beats × 400 ms ≈ 1 hour.
    expect(WATCH_HISTORY_CAP).toBe(9000);
  });
});
