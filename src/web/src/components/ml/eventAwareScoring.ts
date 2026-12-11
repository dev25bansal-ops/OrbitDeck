/**
 * Event-aware scoring for the live ML anomaly monitor (display layer only).
 *
 * This scorer is ADAPTED FROM the ESA-ADB competition's evaluation
 * concepts (Kotowski et al., arXiv:2406.17826) — it is NOT the organizer
 * formula, and its numbers are not comparable to ESA-ADB leaderboard
 * scores. What is borrowed is the event-based framing and the
 * philosophical break with point-wise accuracy (which rewards trivial
 * always-alarm predictors); the concrete credited quantities below are
 * OrbitDeck's own: stricter in-event detection credit (an actual alarmed
 * sample inside the true event), coverage-normalized recall instead of
 * the organizer's distance-to-nearest-alarm credit, and a tick-precision
 * F0.5 in place of the organizer's corrected F0.5 — see the per-figure
 * docs below. Huet et al. (arXiv:2206.13167) supply the affiliation
 * concept and the gaming critique that motivates chance normalization;
 * they define no F0.5. The three coupled numbers reported here:
 *
 *  1. PER-EVENT detection: detected / missed true fault events, where a
 *     true event counts as detected only when an alarm tick falls INSIDE
 *     the fault itself (alarming BEFORE the fault starts earns no
 *     automatic credit; a gap-merged alarm span that merely crosses the
 *     fault earns none either — an actual alarmed sample inside the
 *     true event is required).
 *  2. FALSE-ALARM RATE on nominal stretches (events per nominal hour):
 *     the spam tax. A spammer detects everything AND pays here.
 *  3. A RANDOM-BASELINE-NORMALIZED score (affiliation-lite): event
 *     recall rescaled between what random firing at the SAME alarm
 *     duty cycle would be expected to catch and 1. Huet et al.
 *     normalize affiliation measures against random predictions for
 *     exactly this reason; here the normalization is per-tick chance
 *     coverage, defined below.
 *
 * Definitions (explainable in one UI sentence):
 *
 *  - TICK: one evaluated (subsystem, tick) boolean — the detector's
 *    `isAnomaly` verdict, or the z-score fallback threshold comparison
 *    when the operator slider drives the decision line.
 *  - TRUE EVENT: a maximal contiguous run of ticks where the twin is
 *    in a KNOWN FAULT state for that subsystem (`faultActive`).
 *  - ALARM EVENT: a maximal run of alarm ticks, allowing a gap of up to
 *    `gapMergeTicks` TICK NUMBERS inside the run (mirrors OrbitDeck's
 *    INTERNAL offline evaluation's `predictionGapMergePoints: 3` — not an
 *    ESA-ADB organizer rule; the organizer uses contiguous runs with no
 *    gap-merge). The gap is measured in
 *    tick distance (`nextAlarmTick − lastAlarmTick − 1` non-alarm ticks),
 *    NOT in sample count: a skipped tick is unknown time, not quiet time.
 *    Unknown tick-number discontinuities (rewound/non-monotonic stamps,
 *    jumps beyond the merge gap, including absent ticks) split events
 *    conservatively — continuity may never be assumed across a gap the
 *    history does not account for.
 *  - RANDOM BASELINE: a random predictor alarming independently with
 *    probability `duty` (the observed alarm fraction) covers, in
 *    expectation, a fraction `duty` of ANY true event's ticks — for
 *    long events it hits one almost surely, which is precisely why a
 *    hit rate alone is gameable. The credit a detector earns beyond
 *    chance is therefore measured per covered true-event tick:
 *
 *        coverage = (alarm ticks inside true events) / (true-event ticks)
 *        chance   = duty                       (random firing's coverage)
 *        normalized = clamp((coverage - chance) / (1 - chance), 0, 1)
 *
 *    Random firing at any duty cycle scores ~0 in expectation.
 *    Always-alarm (duty = 1) is DEFINED as 0 — the spam ceiling cannot
 *    look responsive. Precise firing inside the fault (low duty,
 *    coverage 1) scores ~1. Only firing that concentrates on the
 *    fault beats chance. The score is null (absent, not 0) until a
 *    true event has been observed.
 *
 *    Honest limit of coverage normalization ALONE (measured, pinned):
 *    a partial spammer covering the fault 100% AND alarming on nominal
 *    ticks also normalizes to 1 — coverage is capped at 1. That is why
 *    the headline quality figure is the precision-weighted event
 *    F0.5 below, which prices every alarm tick against where it fired:
 *    no coverage-only number is ever displayed without its tax.
 *  - EVENT QUALITY (F0.5, precision-weighted): per-true-event credit
 *    with affiliation-style distance shaping (Huet et al.): an alarm
 *    inside the event earns credit proportional to how much of the
 *    event it covers (one lucky tick in a 10-tick fault earns 0.1 — NOT
 *    full credit for distance 0); an alarm outside earns proximity
 *    credit decaying linearly to 0 at distance = event length; a miss
 *    earns 0. Precision is per-tick over ALARM ticks: an alarm tick
 *    inside any true event is correct,
 *    on nominal time it is a false alarm — so nominal spam directly
 *    lowers precision and F0.5 (β=0.5 values precision over recall,
 *    the operationally right trade for an alarm panel). Recall side
 *    uses DISTANCE-SHAPED coverage: mean over true events of in-event
 *    alarm coverage, falling back to nearest-alarm-tick proximity only
 *    when no alarm lands inside, so a late detection earns partial
 *    credit instead of the binary hit a spammer can buy by firing
 *    everywhere. Random firing at duty d earns F0.5 ≈ its precision
 *    (duty-weighted) — far below a precise detector's ≈1. This is the
 *    figure the UI headlines, always beside the false-alarm tax.
 *  - FALSE ALARMS: alarm events with no actually-alarmed sample inside
 *    any true event (span overlap alone does not clear), divided by
 *    nominal (fault-free) monitor time — the spam tax. Dense random
 *    firing fuses into one giant alarm event that overlaps the fault,
 *    hiding nominal spam from the EVENT count, so the nominal alarm
 *    TICK rate is reported alongside: alarm ticks on fault-free
 *    stretches / fault-free ticks. A detector cannot satisfy both
 *    (cover the fault, stay quiet on nominal) by spamming.
 *
 * No model changes: this consumes the existing `MLInferenceResult`
 * verdicts the monitor already renders, plus ground-truth fault state
 * the caller supplies (see MLAnomalyMonitorModal).
 */

/** One evaluated tick for one subsystem: did the detector alarm? */
export interface AlarmSample {
  /** Per-subsystem sequence number (the monitor's tick index). */
  tick: number;
  /** Detector verdict for this tick (isAnomaly / slider threshold line). */
  alarmed: boolean;
  /** Twin ground truth: is a known fault active for this subsystem now? */
  faultActive: boolean;
}

/**
 * Per-subsystem bound on the monitor's in-memory watch-session history.
 * At the 400 ms inference beat this is a rolling ~1 hour window
 * (9,000 × 0.4 s = 3,600 s): once a subsystem's history reaches the cap,
 * its oldest samples are dropped and every score is computed over the
 * LAST `WATCH_HISTORY_CAP` samples only. The modal discloses this
 * whenever truncation has occurred (defect 5) instead of letting
 * "this watch session" silently mean "the last hour".
 */
export const WATCH_HISTORY_CAP = 9000;

export interface ContiguousEvent {
  /** First tick of the run (inclusive). */
  startTick: number;
  /** Last tick of the run (inclusive). */
  endTick: number;
  /** Number of evaluated samples inside [startTick, endTick]. */
  tickCount: number;
}

function countInRange(samples: readonly AlarmSample[], lo: number, hi: number): number {
  let n = 0;
  for (const s of samples) {
    if (s.tick >= lo && s.tick <= hi) n++;
  }
  return n;
}

/**
 * True when at least one ACTUALLY-alarmed sample lies inside the true
 * event's tick range. Detection credit requires this — a gap-merged alarm
 * span that merely crosses the fault (alarms before AND after it, none
 * inside) earns none. (countInRange above is retained for compatibility;
 * grouping now counts evaluated samples incrementally instead.)
 */
function hasAlarmedSampleInside(
  samples: readonly AlarmSample[],
  evt: ContiguousEvent,
): boolean {
  return samples.some(
    (s) => s.alarmed && s.tick >= evt.startTick && s.tick <= evt.endTick,
  );
}

/**
 * Maximal contiguous runs of `predicate` samples (in sample order).
 *
 * Runs follow SAMPLE contiguity: an absent (skipped) tick between two
 * predicate samples does not break the observed run, and `tickCount`
 * counts evaluated samples in the run, never the tick-number span. A
 * rewound/non-monotonic tick stamp is an unknown discontinuity and
 * splits conservatively — continuity is never assumed across it.
 */
export function groupContiguousEvents(
  samples: readonly AlarmSample[],
  predicate: (s: AlarmSample) => boolean,
): ContiguousEvent[] {
  const events: ContiguousEvent[] = [];
  let start: number | null = null;
  let prevTick: number | null = null;
  let tickCount = 0;
  const flush = () => {
    if (start !== null && prevTick !== null) {
      events.push({ startTick: start, endTick: prevTick, tickCount });
    }
    start = null;
    prevTick = null;
    tickCount = 0;
  };
  for (const s of samples) {
    if (predicate(s)) {
      // Rewound/non-monotonic stamp: unknown discontinuity — split.
      if (start !== null && prevTick !== null && s.tick <= prevTick) flush();
      if (start === null) start = s.tick;
      prevTick = s.tick;
      tickCount++;
    } else {
      flush();
    }
  }
  flush();
  return events;
}

/**
 * Alarm events: maximal alarm runs where a gap of up to `gapMergeTicks`
 * TICK NUMBERS between consecutive alarm ticks does NOT split the run.
 * The gap is `nextAlarmTick − lastAlarmTick − 1` (non-alarm tick numbers),
 * never a sample count — skipped/absent ticks are unknown time and a
 * large tick-number jump splits the run conservatively, as does any
 * non-monotonic discontinuity. [startTick, endTick] spans first alarm
 * tick to last alarm tick; tickCount counts EVALUATED SAMPLES inside
 * that span (alarm + intervening quiet samples present in the history).
 *
 * tickCount is accumulated incrementally as samples stream by (every
 * sample after the run's first alarm tick, up to and including its last
 * alarm tick, is inside the span) — identical to a post-hoc countInRange
 * over the span on any history, at O(1) per sample instead of
 * O(events × samples). scoreAlarmHistory reruns this on the full history
 * every completed inference beat, so the quadratic rescan was a
 * main-thread stall near the watch-history cap.
 */
export function groupAlarmEvents(
  samples: readonly AlarmSample[],
  gapMergeTicks = 3,
): ContiguousEvent[] {
  const events: ContiguousEvent[] = [];
  let startTick: number | null = null;
  let lastAlarmTick: number | null = null;
  let tickCount = 0;
  // Append-only count of evaluated samples delivered so far. A flush uses
  // the DIFFERENCE between the count at the run's last alarm tick and the
  // count at its first — the expanded samples between those two points —
  // instead of rescanning the whole history per event.
  let samplesSeen = 0;
  let countAtStart = 0;
  let countAtLastAlarm = 0;
  const flush = () => {
    if (startTick !== null && lastAlarmTick !== null) {
      events.push({
        startTick,
        endTick: lastAlarmTick,
        tickCount: countAtLastAlarm - countAtStart,
      });
    }
    startTick = null;
    lastAlarmTick = null;
    tickCount = 0;
  };
  for (const s of samples) {
    samplesSeen++;
    if (startTick !== null && lastAlarmTick !== null && s.tick < startTick) {
      // Tick-number rewind/discontinuity: unknown continuity — split.
      flush();
    }
    if (s.alarmed) {
      if (
        startTick !== null &&
        lastAlarmTick !== null &&
        s.tick - lastAlarmTick - 1 > gapMergeTicks
      ) {
        // Tick-distance gap beyond the merge allowance — split. (A skipped
        // tick is unknown time, not quiet time; counting samples here
        // fused alarms 100 ticks apart into one event.)
        flush();
      }
      if (startTick === null) {
        startTick = s.tick;
        tickCount = 0;
        // This alarm sample itself is the first sample inside the span.
        countAtStart = samplesSeen - 1;
      }
      lastAlarmTick = s.tick;
      countAtLastAlarm = samplesSeen;
      tickCount++;
    } else if (startTick !== null) {
      tickCount++;
      // Tick-distance split lives on the NEXT alarm tick: quiet ticks are
      // counted only as samples inside the span, never as the gap measure.
      // A discontinuity (rewind) above already split conservatively.
    }
  }
  flush();
  return events;
}

/** Tick-number ranges overlap (inclusive both ends). */
export function rangesOverlap(a: ContiguousEvent, b: ContiguousEvent): boolean {
  return a.startTick <= b.endTick && b.startTick <= a.endTick;
}

/**
 * Which ML-monitor subsystems a twin fault type directly perturbs.
 * Ground truth for the live event-aware panel: a fault counts as a
 * true event ONLY for the subsystems its telemetry actually moves —
 * crediting e.g. a propulsion fault to the thermal detector would
 * invent a detection it could never earn. Mapping follows the fault
 * arms in sim/physicsEngine.ts:
 *  - RW2_BEARING_DEGRADATION drives RW-2 current/temp/speed (ADCS
 *    vector) and heats the RW box (THERMAL vector's RW_BOX node).
 *  - BATTERY_CELL2_THERMAL_RUNAWAY drives cell-2 voltage/temp + bus
 *    (POWER_EPS vector) and the BAT thermal node.
 *  - POWER_RAIL_FAILURE collapses bus voltage (POWER_EPS vector).
 *  - STAR_TRACKER_LOCK_LOSS / PROPULSION_OVERPRESSURE /
 *    COMMS_LINK_LOSS / SENSOR_RAIL_DROPOUT move none of the three
 *    monitored vectors directly → no subsystem credit.
 * Unknown fault types map to none (conservative: no invented truth).
 */
export const FAULT_SUBSYSTEMS: Readonly<Record<string, readonly string[]>> = {
  RW2_BEARING_DEGRADATION: ['ADCS', 'THERMAL'],
  BATTERY_CELL2_THERMAL_RUNAWAY: ['POWER_EPS', 'THERMAL'],
  POWER_RAIL_FAILURE: ['POWER_EPS'],
};

/** True when any active fault directly perturbs `subsystem`'s vector. */
export function faultCoversSubsystem(
  activeFaultTypes: readonly string[],
  subsystem: string,
): boolean {
  return activeFaultTypes.some((t) => (FAULT_SUBSYSTEMS[t] ?? []).includes(subsystem));
}

/**
 * Aggregate event-aware scores across subsystems for one headline
 * normalized figure. A subsystem contributes only when it has observed
 * a true event (normalizedScore !== null); the random-baseline
 * normalization is per-subsystem duty, so pooling coverages across
 * subsystems with different duties would mix chances. Returns null
 * (absent) when no subsystem has seen a true event yet — the headline
 * must never default to a reassuring number.
 */
export function aggregateNormalizedScore(
  scores: readonly { normalizedScore: number | null }[],
): number | null {
  const present = scores
    .map((s) => s.normalizedScore)
    .filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => a + b, 0) / present.length;
}

/**
 * The F0.5 a subsystem contributes to the headline mean.
 *
 * A subsystem that observed a true event but never alarmed has
 * `eventQualityF05 === null` (tick precision is undefined with zero
 * alarm ticks) — silence is RECORDED via coverage/recall, not scored
 * there. Excluding that null from the headline mean (the old behavior)
 * let a faulted-but-silent subsystem vanish: THERMAL's perfect 1.00
 * became the headline while ADCS missed its only fault. A subsystem
 * with `trueEvents > 0` and no alarms contributes **0** — it detected
 * nothing. Null is kept ONLY when no true event exists at all (nothing
 * to credit, nothing to penalize).
 */
export function effectiveEventQualityF05(
  score: Pick<EventAwareScore, 'eventQualityF05' | 'trueEvents'> | null | undefined,
): number | null {
  if (!score || score.trueEvents === 0) return null;
  return score.eventQualityF05 ?? 0;
}

/**
 * Headline event quality: the mean of `effectiveEventQualityF05` across
 * subsystems — every subsystem that saw a true event counts, including
 * a silent one at 0. Null (absent) only when NO subsystem has observed
 * a true event yet.
 */
export function aggregateEventQualityF05(
  scores: readonly (Pick<EventAwareScore, 'eventQualityF05' | 'trueEvents'> | null | undefined)[],
): number | null {
  const present = scores
    .map((s) => effectiveEventQualityF05(s))
    .filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => a + b, 0) / present.length;
}

export interface EventAwareScore {
  /** Evaluated ticks for this subsystem so far. */
  samples: number;
  /** Fraction of ticks the detector alarmed (its duty cycle). */
  dutyCycle: number;
  /** True fault events observed (contiguous faultActive runs). */
  trueEvents: number;
  /** True events detected per the strict rule: an alarm event must overlap AND an actually alarmed sample must lie inside (span overlap alone never counts). */
  detectedEvents: number;
  /** True events not detected per the strict rule (trueEvents − detectedEvents). */
  missedEvents: number;
  /** detected/trueEvents, or null when no true event has occurred yet. */
  eventRecall: number | null;
  /**
   * Alarm events with no actually-alarmed sample inside any true event (span overlap alone does not clear) (nominal-stretch spam). An
   * alarm event counts here unless an ACTUALLY alarmed sample of it lies
   * inside a true event — a gap-merged span merely crossing a fault does
   * not clear its nominal alarm ticks.
   */
  falseAlarmEvents: number;
  /** Nominal (fault-free) evaluated ticks — the false-alarm denominator. */
  nominalSamples: number;
  /** False alarm events per nominal hour (tickPeriodSec per tick). */
  falseAlarmsPerHour: number | null;
  /**
   * Alarm ticks on fault-free stretches / fault-free ticks. Catches
   * dense spam that gap-merging fuses into a single alarm event
   * overlapping the fault (event count alone would hide it).
   */
  nominalAlarmRate: number | null;
  /** Alarm ticks inside true events / true-event ticks; null if none. */
  trueEventCoverage: number | null;
  /**
   * Coverage rescaled between chance (random firing at the same duty
   * cycle, expected coverage = duty) and perfect: 0 = no better than
   * random firing, 1 = every fault tick covered at minimal duty.
   * Null with no true events. Always-alarm is defined as 0.
   */
  normalizedScore: number | null;
  /**
   * Per-tick precision over alarm ticks: fraction of alarm ticks that
   * fell inside a true event. Null when the detector never alarmed
   * (absent, not 0 — silence is scored via coverage/recall).
   */
  tickPrecision: number | null;
  /**
   * Distance-shaped recall: mean over true events of in-event coverage
   * credit, falling back to nearest-alarm proximity only when no alarm
   * lands inside (affiliation-style):
   * an alarm tick inside the event → credit proportional to event
   * COVERAGE inside it (one lucky tick in a 10-tick fault earns 0.1,
   * not 1 — otherwise random firing lucks into full recall); outside
   * at distance d → credit falls linearly to 0 at d = event length.
   * Null with no true events. Firing everywhere still earns recall 1
   * but pays the full precision tax in F0.5.
   */
  affiliationRecall: number | null;
  /**
   * Precision-weighted event quality: F0.5 of tickPrecision and
   * affiliationRecall. THE headline figure — nominal spam buys recall
   * at the price of precision and loses here. Null with no true events
   * or no alarms (absent, never defaulted); for the HEADLINE mean use
   * `effectiveEventQualityF05`, which maps a faulted-but-silent
   * subsystem (trueEvents > 0, never alarmed) to 0 instead of letting
   * its null drop it from the average.
   */
  eventQualityF05: number | null;
  /** Mean ticks from true-event start to first in-event alarm tick. */
  meanLeadTicks: number | null;
}

/** F-beta with beta=0.5 (precision weighted over recall). */
export function f05Score(precision: number, recall: number): number {
  const p = Math.min(1, Math.max(0, precision));
  const r = Math.min(1, Math.max(0, recall));
  if (p <= 0 || r <= 0) return 0;
  const beta2 = 0.25;
  return ((1 + beta2) * p * r) / (beta2 * p + r);
}

/**
 * Chance coverage of random firing at duty `duty` is `duty` itself
 * (each true-event tick is alarmed w.p. duty, independently of the
 * fault). Exported for tests / UI copy.
 */
export function chanceCoverage(duty: number): number {
  return Math.min(1, Math.max(0, duty));
}

/** Coverage rescaled between chance and perfect; duty 1 defined as 0. */
export function normalizeCoverage(coverage: number, duty: number): number {
  if (duty >= 1) return 0;
  const chance = chanceCoverage(duty);
  return Math.min(1, Math.max(0, (coverage - chance) / (1 - chance)));
}

/**
 * Score one subsystem's tick history event-wise.
 *
 * `tickPeriodSec` is the monitor's inference cadence (400 ms); the
 * nominal stretch duration is `nominalSamples * tickPeriodSec`.
 */
export function scoreAlarmHistory(
  samples: readonly AlarmSample[],
  opts: { gapMergeTicks?: number; tickPeriodSec?: number } = {},
): EventAwareScore {
  const gapMergeTicks = opts.gapMergeTicks ?? 3;
  const tickPeriodSec = opts.tickPeriodSec ?? 0.4;

  const alarmedCount = samples.reduce((n, s) => n + (s.alarmed ? 1 : 0), 0);
  const dutyCycle = samples.length > 0 ? alarmedCount / samples.length : 0;

  const trueEvts = groupContiguousEvents(samples, (s) => s.faultActive);
  const alarmEvts = groupAlarmEvents(samples, gapMergeTicks);

  let detected = 0;
  const leadTicks: number[] = [];
  let coveredTrueTicks = 0;
  let trueTicks = 0;
  for (const t of trueEvts) {
    trueTicks += t.tickCount;
    // Detection = an alarm EVENT overlapping the fault AND an ACTUALLY
    // alarmed sample inside it. Span overlap alone credits a gap-merged
    // event that merely crosses the fault (alarms either side, none
    // inside) — tick0 alarmed / tick50 fault / tick100 alarmed read as one
    // detected event under overlap-only. An alarmed sample inside the
    // true event is the only honest credit.
    const detectedByOverlap = alarmEvts.some((a) => rangesOverlap(a, t));
    if (detectedByOverlap && hasAlarmedSampleInside(samples, t)) detected++;
    for (const s of samples) {
      if (s.tick < t.startTick) continue;
      if (s.tick > t.endTick) break;
      if (s.faultActive && s.alarmed) coveredTrueTicks++;
    }
    // Lead: first alarm tick at/after the true start (in-event only —
    // pre-event alarming earns no credit and fakes no negative lead).
    for (const s of samples) {
      if (s.tick < t.startTick) continue;
      if (s.tick > t.endTick) break;
      if (s.alarmed) {
        leadTicks.push(s.tick - t.startTick);
        break;
      }
    }
  }

  const falseAlarmEvents = alarmEvts.filter((a) => {
    // Cleared only when the merged span actually contains an alarmed
    // sample inside a true event. A span merely crossing a fault (alarms
    // either side, none inside) keeps its nominal alarm ticks taxed.
    const hasAlarmedTickInsideTrue = samples.some(
      (s) =>
        s.alarmed &&
        s.tick >= a.startTick &&
        s.tick <= a.endTick &&
        trueEvts.some((t) => s.tick >= t.startTick && s.tick <= t.endTick),
    );
    return !hasAlarmedTickInsideTrue;
  }).length;
  const nominalSamples = samples.reduce((n, s) => n + (s.faultActive ? 0 : 1), 0);
  const nominalAlarmTicks = samples.reduce(
    (n, s) => n + (!s.faultActive && s.alarmed ? 1 : 0),
    0,
  );
  const nominalAlarmRate = nominalSamples > 0 ? nominalAlarmTicks / nominalSamples : null;
  const nominalHours = (nominalSamples * tickPeriodSec) / 3600;
  const falseAlarmsPerHour =
    nominalSamples > 0 && nominalHours > 0 ? falseAlarmEvents / nominalHours : null;

  const eventRecall = trueEvts.length > 0 ? detected / trueEvts.length : null;
  const trueEventCoverage = trueTicks > 0 ? coveredTrueTicks / trueTicks : null;
  const normalizedScore =
    trueEventCoverage === null ? null : normalizeCoverage(trueEventCoverage, dutyCycle);

  // ── Precision-weighted event quality (F0.5) ─────────────────────────────
  // tickPrecision: alarm ticks inside any true event / all alarm ticks.
  // affiliationRecall: per true event (ADAPTED — not the organizer's
  // distance-to-nearest-alarm credit): inside credit = fraction of the
  // event's ticks alarmed, else outside proximity credit
  // max(0, 1 − d/tickCount); no alarm at all → 0.
  const inTrueAt = (tick: number): boolean =>
    trueEvts.some((t) => tick >= t.startTick && tick <= t.endTick);
  const tickPrecision =
    alarmedCount > 0
      ? samples.reduce((n, s) => n + (s.alarmed && inTrueAt(s.tick) ? 1 : 0), 0) / alarmedCount
      : null;
  let affiliationRecall: number | null = null;
  if (trueEvts.length > 0) {
    let creditSum = 0;
    for (const t of trueEvts) {
      // Inside credit = fraction of the event's ticks alarmed (coverage
      // of THIS event). One lucky tick in a long fault earns 1/L, not 1.
      let insideAlarms = 0;
      let nearestOutside = Number.POSITIVE_INFINITY;
      for (const s of samples) {
        if (!s.alarmed) continue;
        if (s.tick >= t.startTick && s.tick <= t.endTick) insideAlarms++;
        else {
          const d = s.tick < t.startTick ? t.startTick - s.tick : s.tick - t.endTick;
          if (d < nearestOutside) nearestOutside = d;
        }
      }
      const insideCredit = t.tickCount > 0 ? insideAlarms / t.tickCount : 0;
      const outsideCredit =
        insideAlarms === 0 && Number.isFinite(nearestOutside)
          ? Math.max(0, 1 - nearestOutside / Math.max(1, t.tickCount))
          : 0;
      creditSum += Math.max(insideCredit, outsideCredit);
    }
    affiliationRecall = creditSum / trueEvts.length;
  }
  const eventQualityF05 =
    tickPrecision === null || affiliationRecall === null
      ? null
      : f05Score(tickPrecision, affiliationRecall);

  return {
    samples: samples.length,
    dutyCycle,
    trueEvents: trueEvts.length,
    detectedEvents: detected,
    missedEvents: trueEvts.length - detected,
    eventRecall,
    falseAlarmEvents,
    nominalSamples,
    falseAlarmsPerHour,
    nominalAlarmRate,
    trueEventCoverage,
    normalizedScore,
    tickPrecision,
    affiliationRecall,
    eventQualityF05,
    meanLeadTicks:
      leadTicks.length > 0 ? leadTicks.reduce((a, b) => a + b, 0) / leadTicks.length : null,
  };
}
