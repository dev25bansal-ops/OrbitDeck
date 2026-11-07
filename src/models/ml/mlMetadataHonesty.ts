/**
 * ML metadata honesty layer (models-folder backlog, W56).
 *
 * TWO defects this closes, both recorded before this file existed.
 *
 * ── 1. THE HEADLINE WAS CHERRY-PICKED (P1, pitch integrity) ────────────────
 * The strongest single number available per model is event-level RECALL: for
 * ADCS, `eventLevel.recall = 0.647` (11 of 17 labeled events caught), and
 * SENSOR_SOLAR reaches 0.967. Those are the figures that read as impressive, and
 * they were the ones worth quoting.
 *
 * The same metadata records point-level `precision = 0.0249` for ADCS — 398
 * true positives against 15,579 FALSE POSITIVES. The honest way to say that:
 * of the 15,977 points the detector flags, 97.5% are false alarms, and it fires
 * on 15,579 of the 104,193 healthy samples (14.95%, roughly one healthy sample
 * in 6.7). A detector with that false-alarm load is not a 65%-accurate
 * instrument; quoting recall without precision inverts its meaning. POWER_EPS is
 * the same story at a milder level (event precision 0.1165 against 1,193
 * predicted events). (Corrected 2026-10-11: this paragraph previously said
 * "fires on roughly 16 of every 17 healthy samples", which matches neither
 * rate — it was an un-measured restatement. The figures above are computed from
 * the shipped metadata's own truePositives/falsePositives/totalPoints/
 * anomalousPoints.) (Corrected 2026-10-12: "roughly one healthy sample in
 * seven" implied ≈14.3%, and the 2026-10-12 fix then divided the WRONG
 * numerator: 15,977 is every point the detector flags (398 TP + 15,579 FP), and
 * those 398 sit inside the 11,270 ANOMALOUS samples, so they are not healthy
 * samples at all. Over healthy data the fire rate is 15,579 / 104,193 = 14.95%
 * — one healthy sample in 6.7. (Corrected again 2026-11-06; the POWER_EPS half
 * of that note stands: event precision is 0.1165, not 0.117.)
 *
 * Nothing here changes a model's behaviour. It changes what may be SAID about one:
 * a single headline number can no longer be quoted without the counterweight that
 * gives it meaning.
 *
 * ── 2. NO FRESHNESS GATE ────────────────────────────────────────────────────
 * `evaluation.computedAt` exists per model but nothing compared it to anything.
 * The metadata is a static committed JSON file, so it only gets more stale, and
 * `retrainedOn` was free text that nothing aged. (Corrected 2026-11-06: the
 * sentence here used to be stronger and is now false — "no code reads it". The
 * trainer WRITES it per subsystem and at file level (`train_on_real_data.py:701`,
 * `:759-762`), its format is pinned by
 * `mlTrainedModelsMetadata.json.integrity.test.ts:89`, and the modal cites it at
 * `MLAnomalyMonitorModal.tsx:743` only to REFUSE it as per-model evidence — each
 * row uses that model's own `evaluation.computedAt` instead (K4-17). Being
 * written and format-checked is still not being compared to a clock.) A stale
 * evaluation presented next to a live inference badge reads as current.
 *
 * There is a concrete inconsistency the gate now catches: the four models were
 * evaluated at DIFFERENT times. POWER_EPS carries `computedAt
 * 2026-09-21T11:55:44Z`, THERMAL carries 2026-10-08T08:28:23Z (a later
 * retrain), ADCS carries 2026-09-05T07:51:32Z and SENSOR_SOLAR carries
 * 2026-09-05T07:56:29Z. That is FOUR distinct timestamps across THREE distinct
 * calendar days — "ADCS and SENSOR_SOLAR both carry 2026-09-05" is only true
 * at calendar-day granularity; their evaluation runs were 4 minutes 57 seconds
 * apart (07:51:32Z → 07:56:29Z).
 * A single "computed <date>" caption above the table implies one evaluation
 * run; that was never true. (Corrected 2026-10-11: this paragraph previously
 * said THERMAL carried 2026-09-05, which the retrain had already superseded.)
 * (Corrected 2026-10-12: previously "three distinct evaluation dates" — the
 * count of distinct TIMESTAMPS is four; three is only the count of distinct
 * calendar days, and ADCS/SENSOR_SOLAR's timestamps differ.)
 *
 * ── WHY A SEPARATE MODULE IN src/models ─────────────────────────────────────
 * `src/models/**` is pure data (`.joblib`, `.onnx`, two training scripts) and this
 * layer is the LOGIC that reads that data's metadata. It is kept free of any
 * import from `src/server` or `src/web` and takes `now` as an injected argument —
 * no clock, no singletons — so the freshness gate is unit-testable without a
 * running server and cannot drift from the artifact it describes.
 *
 * The metadata JSON itself lives at src/web/src/data/mlTrainedModelsMetadata.json
 * and is NOT edited here: it is a generated training artifact and its readers
 * (`mlAnomalyDetectorService.ts:1`, `MLAnomalyMonitorModal.tsx:8` and the
 * server's `routes/telemetry.ts:362`) import it directly.
 *
 * ── CONSUMER STATUS (W60, 2026-10-07; updated 2026-10-11) ──
 *
 * As of the 2026-10-11 update, `MLAnomalyMonitorModal.tsx` imports and calls
 * `distinctEvaluationDates` (the "N different dates" caption for the four
 * model evaluations) — this module has a real production caller, and that
 * function is no longer dead. The original W60 note ("NOTHING IMPORTS THIS
 * MODULE … distinctEvaluationDates … zero production callers") is now
 * outdated and was corrected during the 2026-10-11 component sweep.
 *
 * The defect this module describes was real and was found live in the UI:
 * `MLAnomalyMonitorModal.tsx` printed one model's date above a table of four
 * models evaluated on different dates (`Computed {ADCS.computedAt} …`). The
 * modal now uses this module's `distinctEvaluationDates` directly rather than
 * re-deriving the rule, so the caption logic lives in ONE place and is the one
 * this module's own tests exercise.
 *
 * The staleness half is still genuinely unused: `summarizeMetrics`,
 * `assessMetadataFreshness`, `isPresentableAsCurrent` and `buildMlHonestyReport`
 * have no production caller — only the unit test
 * (`src/server/tests/mlMetadataHonesty.test.ts`).
 *
 * Measured 2026-10-07 against the 180-day budget: ADCS and SENSOR_SOLAR were 32
 * days old and POWER_EPS 16 days, so nothing was stale and the absence of the
 * gate hid no problem — but THERMAL carried `computedAt 2026-10-08`, a date one
 * day AFTER that measurement (a retrain landed later that day; corrected
 * 2026-10-11). The point stands — a latent safeguard, not an active one — and
 * the future-dated entry is exactly the kind of caption inconsistency the
 * freshness gate exists to surface. Do not quote a single "N–M days old" range
 * here: it went stale the moment THERMAL was retrained.
 */

/** The shape of one model's evaluation block. Structural, so no import is needed. */
export interface MlEvaluationBlock {
  computedAt?: unknown;
  split?: unknown;
  dataset?: unknown;
  thresholdUsed?: unknown;
  pointLevel?: MlMetricBlock;
  eventLevel?: MlMetricBlock;
}

export interface MlMetricBlock {
  precision?: unknown;
  recall?: unknown;
  f1?: unknown;
  prAuc?: unknown;
  truePositives?: unknown;
  falsePositives?: unknown;
  falseNegatives?: unknown;
  labeledEvents?: unknown;
  labeledEventsDetected?: unknown;
  predictedEvents?: unknown;
  totalPoints?: unknown;
  anomalousPoints?: unknown;
}

/**
 * The default staleness budget. A model's evaluation older than this may not be
 * presented as current without an explicit staleness warning.
 *
 * 180 days is a judgement call, stated so it can be argued with: long enough that
 * a quarterly retrain cycle never trips it, short enough that a forgotten
 * evaluation surfaces within two release trains rather than a year.
 */
export const ML_METADATA_FRESHNESS_BUDGET_DAYS = 180;

/** One number, with enough context that it cannot be quoted misleadingly. */
export interface MlMetricSummary {
  label: string;
  value: number;
  /** The counterweight that must travel with this number, or null if none. */
  caveat: string | null;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

const pct = (v: number | null): string => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);

/**
 * The FULL metric set for one model — never a lone headline.
 *
 * Ordering is deliberate: the strongest number comes FIRST (event recall, the
 * operationally meaningful figure) and its counterweight is in the SAME object, so
 * a caller that renders `summary[0]` still has the caveat a few fields away.
 */
export function summarizeMetrics(evaluation: MlEvaluationBlock | undefined): MlMetricSummary[] {
  if (!evaluation) return [];
  const pt = evaluation.pointLevel ?? {};
  const ev = evaluation.eventLevel ?? {};

  const eventRecall = num(ev.recall);
  const eventPrecision = num(ev.precision);
  const detected = num(ev.labeledEventsDetected);
  const labeled = num(ev.labeledEvents);
  const predicted = num(ev.predictedEvents);
  const eventCaveat =
    eventRecall !== null
      ? `event-level precision is ${pct(eventPrecision)}` +
        (predicted !== null ? ` with ${predicted} predicted events against ${labeled ?? '?'} labeled` : '') +
        ' — recall alone overstates a detector that also raises many false alarms'
      : null;

  const pointPrecision = num(pt.precision);
  const pointRecall = num(pt.recall);
  const fp = num(pt.falsePositives);
  const pointCaveat =
    pointPrecision !== null
      ? `${pct(pointPrecision)} point-level precision against ${pct(pointRecall)} recall` +
        (fp !== null ? ` (${fp} false positives)` : '') +
        ' — low by design at a contamination-calibrated operating threshold'
      : null;

  const out: MlMetricSummary[] = [];
  if (eventRecall !== null) {
    out.push({
      label: 'Event-level recall',
      value: eventRecall,
      caveat: eventCaveat,
    });
  }
  if (detected !== null && labeled !== null && labeled > 0) {
    out.push({ label: 'Labeled events detected', value: detected / labeled, caveat: eventCaveat });
  }
  if (eventPrecision !== null) {
    out.push({ label: 'Event-level precision', value: eventPrecision, caveat: eventCaveat });
  }
  if (pointPrecision !== null) {
    out.push({ label: 'Point-level precision', value: pointPrecision, caveat: pointCaveat });
  }
  if (pointRecall !== null) {
    out.push({ label: 'Point-level recall', value: pointRecall, caveat: pointCaveat });
  }
  const f1 = num(ev.f1);
  if (f1 !== null) {
    out.push({ label: 'Event-level F1', value: f1, caveat: eventCaveat });
  }
  const prAuc = num(pt.prAuc);
  if (prAuc !== null) {
    out.push({ label: 'Point-level PR-AUC', value: prAuc, caveat: pointCaveat });
  }
  if (predicted !== null) {
    out.push({ label: 'Predicted events', value: predicted, caveat: eventCaveat });
  }
  const falsePositives = num(pt.falsePositives);
  if (falsePositives !== null) {
    out.push({ label: 'False positives', value: falsePositives, caveat: pointCaveat });
  }
  return out;
}

export type MlFreshness = 'current' | 'stale' | 'undated';

export interface MlMetadataFreshness {
  subsystem: string;
  freshness: MlFreshness;
  /** Age in whole days; null when the metadata carries no usable timestamp. */
  ageDays: number | null;
  computedAt: string | null;
  /** Operator-facing sentence. Never null — an unassessed model must still say so. */
  message: string;
}

const MS_PER_DAY = 86_400_000;

/**
 * The freshness gate.
 *
 * Fail-closed by design: an evaluation with no parseable `computedAt` is
 * `undated`, which is NOT `current`. A model whose evaluation cannot be dated
 * must not be presented as up to date, because "we cannot tell" and "it is fine"
 * are different claims and only one of them is honest.
 *
 * `now` is injected rather than read from the clock so the gate is deterministic
 * and testable.
 *
 * FUTURE-DATED TIMESTAMPS (Corrected 2026-10-12). Before this fix, a
 * `computedAt` later than `now` produced a NEGATIVE `ageDays` and a message
 * like "THERMAL evaluation is -8 day(s) old." — a caption that is nonsense and
 * reads as current. This is not hypothetical: the shipped THERMAL model
 * carries `computedAt 2026-10-08T08:28:23Z`, and measured against the reference
 * time 2026-10-01T00:00:00Z the timestamp is 7 days and 8 hours in the future
 * of it (the pre-fix gate printed "-8 day(s) old" — the floor of a negative
 * fraction rounds toward −∞, so even that magnitude was a rounding artifact,
 * not a count of elapsed days). A future timestamp
 * usually means a retrain landed after the reference date; the evaluation
 * exists and is the newest available, so the honest verdict is `current` with
 * `ageDays` clamped to 0 and a message that NAMES the anomaly instead of
 * hiding it. The `MlFreshness` enum is deliberately unchanged — inventing a
 * fourth value would break the tests that consume it (corrected 2026-11-06: the
 * "and the web component" half of that sentence was wrong — `MLAnomalyMonitorModal`
 * imports `distinctEvaluationDates` and the block type only, never this enum),
 * and "present, not stale, timestamp inconsistent with the reference time"
 * is fully expressible with `current` plus an explicit message. No branch of
 * this function may emit a negative `ageDays`; the clamp lives in the single
 * place the age is computed.
 */
export function assessMetadataFreshness(
  subsystem: string,
  evaluation: MlEvaluationBlock | undefined,
  now: number,
  budgetDays: number = ML_METADATA_FRESHNESS_BUDGET_DAYS,
): MlMetadataFreshness {
  const raw = evaluation?.computedAt;
  const computedAt = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;

  if (computedAt === null) {
    return {
      subsystem,
      freshness: 'undated',
      ageDays: null,
      computedAt: null,
      message:
        `${subsystem} carries no evaluation timestamp — its metrics cannot be presented as ` +
        'current, because nothing establishes when they were measured.',
    };
  }

  const parsed = Date.parse(computedAt);
  if (!Number.isFinite(parsed)) {
    return {
      subsystem,
      freshness: 'undated',
      ageDays: null,
      computedAt,
      message:
        `${subsystem} has an unparseable evaluation timestamp ("${computedAt}") — treated as ` +
        'undated, not current.',
    };
  }

  // Clamped at 0: a future-dated `computedAt` is a caption inconsistency, not an
  // evaluation that is "-N days old". This is the single place the age is
  // computed, so no branch of this function can emit a negative `ageDays`.
  const ageDays = Math.max(0, Math.floor((now - parsed) / MS_PER_DAY));
  if (ageDays > budgetDays) {
    return {
      subsystem,
      freshness: 'stale',
      ageDays,
      computedAt,
      message:
        `${subsystem} evaluation is ${ageDays} days old (budget ${budgetDays}) — it must not be ` +
        'presented as current without an explicit staleness note.',
    };
  }
  if (parsed > now) {
    // Presentable but EXPLICIT: the evaluation exists and is the newest
    // available, so `current` — but the message must name the anomaly rather
    // than read as a quiet "0 day(s) old".
    const futureDays = Math.floor((parsed - now) / MS_PER_DAY);
    const futureSpan = futureDays === 0 ? 'less than 1 day' : `${futureDays} day(s)`;
    return {
      subsystem,
      freshness: 'current',
      ageDays: 0,
      computedAt,
      message:
        `${subsystem} evaluation is timestamped ${futureSpan} in the FUTURE of the ` +
        `reference time (${computedAt}) — reported as present, not stale; a future timestamp ` +
        'usually means a retrain landed after the reference date and the caption must not ' +
        'read as N days old.',
    };
  }
  return {
    subsystem,
    freshness: 'current',
    ageDays,
    computedAt,
    message: `${subsystem} evaluation is ${ageDays} day(s) old.`,
  };
}

/**
 * True when the evaluation may be described as current with no qualification.
 *
 * The single boolean a UI should branch on before rendering a metrics badge, and
 * the assertion a test can pin.
 */
export function isPresentableAsCurrent(f: MlMetadataFreshness): boolean {
  return f.freshness === 'current';
}

/**
 * Cross-model consistency check.
 *
 * Catches the concrete defect in the shipped metadata: the four models were
 * evaluated at DIFFERENT times (POWER_EPS 2026-09-21T11:55:44Z; THERMAL
 * 2026-10-08T08:28:23Z; ADCS 2026-09-05T07:51:32Z; SENSOR_SOLAR
 * 2026-09-05T07:56:29Z), so a single "computed <date>" caption above the
 * table misstates three of them. Returns the distinct dates so a caller can
 * either label each row or state the range honestly.
 *
 * The comparison is on the FULL timestamp string, so two evaluations on the
 * same calendar day still count as distinct (ADCS and SENSOR_SOLAR were run
 * 4 minutes 57 seconds apart on 2026-09-05 and this function reports both). A caller
 * that wants calendar-day granularity must truncate the strings itself.
 * (Corrected 2026-10-12: this JSDoc previously said "POWER_EPS 2026-09-21;
 * ADCS / THERMAL / SENSOR_SOLAR 2026-09-05" — THERMAL is 2026-10-08, and
 * ADCS/SENSOR_SOLAR share only the calendar day, not the timestamp.)
 */
export function distinctEvaluationDates(
  catalog: Readonly<Record<string, MlEvaluationBlock | undefined>>,
): string[] {
  const dates = new Set<string>();
  for (const evaluation of Object.values(catalog)) {
    const raw = evaluation?.computedAt;
    if (typeof raw === 'string' && raw.trim() !== '') dates.add(raw.trim());
  }
  return [...dates].sort();
}

/**
 * The full honesty report for a model catalog — the single call a surface should
 * make instead of reading `evaluation` directly.
 */
export interface MlHonestyReport {
  metrics: Readonly<Record<string, readonly MlMetricSummary[]>>;
  freshness: Readonly<Record<string, MlMetadataFreshness>>;
  /** Non-empty when at least one model is stale or undated. */
  warnings: readonly string[];
  /** Non-empty when the models were NOT all evaluated at the same time. */
  evaluationDateSpread: readonly string[];
  /** True only when every model is presentable as current on one shared date. */
  allPresentableAsCurrent: boolean;
}

export function buildMlHonestyReport(
  catalog: Readonly<Record<string, MlEvaluationBlock | undefined>>,
  now: number,
  budgetDays: number = ML_METADATA_FRESHNESS_BUDGET_DAYS,
): MlHonestyReport {
  const metrics: Record<string, readonly MlMetricSummary[]> = {};
  const freshness: Record<string, MlMetadataFreshness> = {};
  const warnings: string[] = [];

  for (const [subsystem, evaluation] of Object.entries(catalog)) {
    metrics[subsystem] = summarizeMetrics(evaluation);
    const f = assessMetadataFreshness(subsystem, evaluation, now, budgetDays);
    freshness[subsystem] = f;
    if (f.freshness !== 'current') warnings.push(f.message);
  }

  const dates = distinctEvaluationDates(catalog);
  const spread = dates.length > 1 ? dates : [];
  if (spread.length > 0) {
    warnings.push(
      `models were evaluated on ${spread.length} different dates (${spread.join(', ')}) — ` +
        'a single shared "computed" caption would misstate them',
    );
  }

  const all = Object.values(freshness);
  return {
    metrics,
    freshness,
    warnings,
    evaluationDateSpread: spread,
    allPresentableAsCurrent:
      all.length > 0 && all.every((f) => isPresentableAsCurrent(f)) && spread.length === 0,
  };
}
