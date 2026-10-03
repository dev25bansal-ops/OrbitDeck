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
 * true positives against 15,579 FALSE POSITIVES. A detector that fires on roughly
 * 16 of every 17 healthy samples is not a 65%-accurate instrument; quoting recall
 * without precision inverts its meaning. POWER_EPS is the same story at a milder
 * level (event precision 0.117 against 1,193 predicted events).
 *
 * Nothing here changes a model's behaviour. It changes what may be SAID about one:
 * a single headline number can no longer be quoted without the counterweight that
 * gives it meaning.
 *
 * ── 2. NO FRESHNESS GATE ────────────────────────────────────────────────────
 * `evaluation.computedAt` exists per model but nothing compared it to anything.
 * The metadata is a static committed JSON file, so it only gets more stale, and
 * `retrainedOn: "2026-09-05"` is a free-text field that no code reads. A stale
 * evaluation presented next to a live inference badge reads as current.
 *
 * There is a concrete inconsistency the gate now catches: the four models were
 * evaluated at DIFFERENT times. POWER_EPS carries `computedAt 2026-09-21T11:55:44Z`
 * while ADCS, THERMAL and SENSOR_SOLAR all carry 2026-09-05. A single
 * "computed <date>" caption above the table implies one evaluation run; that was
 * never true.
 *
 * ── WHY A SEPARATE MODULE IN src/models ─────────────────────────────────────
 * `src/models/**` is pure data (`.joblib`, `.onnx`, two training scripts) and this
 * layer is the LOGIC that reads that data's metadata. It is kept free of any
 * import from `src/server` or `src/web` and takes `now` as an injected argument —
 * no clock, no singletons — so the freshness gate is unit-testable without a
 * running server and cannot drift from the artifact it describes.
 *
 * The metadata JSON itself lives at src/web/src/data/mlTrainedModelsMetadata.json
 * and is NOT edited here: it is a generated training artifact and the consumer
 * (mlAnomalyDetectorService.ts:1) imports it directly.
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
  if (detected !== null && labeled !== null) {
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

  const ageDays = Math.floor((now - parsed) / MS_PER_DAY);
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
 * evaluated on DIFFERENT dates (POWER_EPS 2026-09-21; ADCS / THERMAL /
 * SENSOR_SOLAR 2026-09-05), so a single "computed <date>" caption above the
 * table misstates three of them. Returns the distinct dates so a caller can
 * either label each row or state the range honestly.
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
