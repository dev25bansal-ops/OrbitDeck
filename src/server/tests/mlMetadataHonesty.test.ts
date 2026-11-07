/**
 * ML metadata honesty — verified against the REAL shipped artifact, not a mock.
 *
 * Reading `mlTrainedModelsMetadata.json` directly is the point: a freshness gate
 * tested only on synthetic fixtures can pass while the file it must police is
 * already stale. These assertions are about what the project actually ships.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ML_METADATA_FRESHNESS_BUDGET_DAYS,
  assessMetadataFreshness,
  buildMlHonestyReport,
  distinctEvaluationDates,
  isPresentableAsCurrent,
  summarizeMetrics,
  type MlEvaluationBlock,
} from '../../models/ml/mlMetadataHonesty.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const METADATA_PATH = join(REPO_ROOT, 'src', 'web', 'src', 'data', 'mlTrainedModelsMetadata.json');

interface Catalog { subsystems: Record<string, { evaluation?: MlEvaluationBlock }> }
const catalog = JSON.parse(readFileSync(METADATA_PATH, 'utf8')) as Catalog;
const subsystems = catalog.subsystems;
/**
 * The catalog-level APIs take subsystem -> evaluation block, which is what the
 * shipped `subsystems` map nests one level deeper. Derived once here so a test
 * cannot accidentally pass the wrapper shape and read zero dates.
 */
const evaluations: Record<string, MlEvaluationBlock | undefined> = Object.fromEntries(
  Object.entries(subsystems).map(([name, cfg]) => [name, cfg.evaluation]),
);

// A fixed "now" so the assertions below are deterministic, not time-dependent:
// this test must keep asserting the same thing next year.
const NOW = Date.parse('2026-10-01T00:00:00Z');

describe('ML: the shipped metadata file was actually read', () => {
  it('exposes all four detectors', () => {
    expect(Object.keys(subsystems).sort()).toEqual([
      'ADCS', 'POWER_EPS', 'SENSOR_SOLAR', 'THERMAL',
    ]);
  });
});

describe('ML: full metric set, no cherry-picked headline', () => {
  // The core pitch-integrity assertion. The shipped ADCS model has event recall
  // 0.647 but point precision 0.0249 (398 TP vs 15,579 FP). A surface that shows
  // only recall presents a detector that false-fires on ≈ 15% of healthy samples
  // (15,579 of 104,193 — about 1 in 6–7) as a 65%-accurate instrument.
  it('ADCS surfaces the false-positive counterweight alongside its recall', () => {
    const summary = summarizeMetrics(subsystems.ADCS?.evaluation);
    const recall = summary.find((m) => m.label === 'Event-level recall');
    expect(recall?.value).toBeCloseTo(0.647, 3);
    expect(recall?.caveat, 'a headline recall must carry a caveat').toBeTruthy();
    expect(recall?.caveat).toMatch(/precision/);

    // The number that must not be hidden.
    const fp = summary.find((m) => m.label === 'False positives');
    expect(fp?.value).toBe(15579);

    const pointPrecision = summary.find((m) => m.label === 'Point-level precision');
    expect(pointPrecision?.value).toBeCloseTo(0.0249, 3);
  });

  it('every model yields a multi-metric summary, not a single number', () => {
    for (const [name, cfg] of Object.entries(subsystems)) {
      const summary = summarizeMetrics(cfg.evaluation);
      expect(summary.length, `${name} surfaced only ${summary.length} metric(s)`)
        .toBeGreaterThanOrEqual(5);
    }
  });

  it('no metric is presented without a caveat where a counterweight exists', () => {
    for (const [name, cfg] of Object.entries(subsystems)) {
      for (const m of summarizeMetrics(cfg.evaluation)) {
        expect(m.caveat, `${name}: ${m.label} has no caveat`).not.toBeNull();
      }
    }
  });

  it('an absent evaluation yields an empty summary rather than a fabricated zero', () => {
    expect(summarizeMetrics(undefined)).toEqual([]);
  });

  it('does not produce NaN or Infinity when labeledEvents is zero', () => {
    const zeroLabeled: MlEvaluationBlock = {
      eventLevel: {
        labeledEvents: 0,
        labeledEventsDetected: 0,
        recall: 0,
        precision: 0,
      },
    };
    const summary = summarizeMetrics(zeroLabeled);
    for (const m of summary) {
      expect(Number.isFinite(m.value), `metric ${m.label} has non-finite value ${m.value}`).toBe(true);
    }
    const detectedMetric = summary.find((m) => m.label === 'Labeled events detected');
    expect(detectedMetric, 'zero labeled events must not yield a 0/0 ratio').toBeUndefined();
  });
});

describe('ML: freshness gate refuses to present stale metadata as current', () => {
  it('every shipped model carries a parseable evaluation date', () => {
    const dates = distinctEvaluationDates(evaluations);
    expect(dates.length).toBeGreaterThan(0);
    for (const d of dates) expect(Number.isFinite(Date.parse(d))).toBe(true);
  });

  // The concrete inconsistency in the shipped file: the four models carry FOUR
  // distinct evaluation timestamps across three calendar days — ADCS
  // 2026-09-05T07:51:32Z, SENSOR_SOLAR 2026-09-05T07:56:29Z, POWER_EPS
  // 2026-09-21T11:55:44Z, and THERMAL 2026-10-08T08:28:23Z (a later retrain).
  // Two of them share a calendar day but not a timestamp, so "same day" would
  // still be a false caption.
  it('detects that the models were NOT all evaluated at the same time', () => {
    const dates = distinctEvaluationDates(evaluations);
    expect(dates.length, 'expected a multi-date evaluation spread').toBeGreaterThan(1);
    expect(dates).toContain('2026-09-05T07:51:32Z');
    expect(dates).toContain('2026-09-21T11:55:44Z');
  });

  it('reports the spread as a warning so no single shared caption is emitted', () => {
    const report = buildMlHonestyReport(evaluations, NOW);
    expect(report.evaluationDateSpread.length).toBeGreaterThan(0);
    expect(report.warnings.join(' ')).toMatch(/different dates/);
    expect(report.allPresentableAsCurrent).toBe(false);
  });

  it('metadata older than the budget is stale, NOT current', () => {
    const old = assessMetadataFreshness(
      'ADCS',
      { computedAt: '2020-01-01T00:00:00Z' },
      NOW,
    );
    expect(old.freshness).toBe('stale');
    expect(isPresentableAsCurrent(old)).toBe(false);
    expect(old.ageDays).toBeGreaterThan(ML_METADATA_FRESHNESS_BUDGET_DAYS);
    expect(old.message).toMatch(/must not be/);
  });

  it('metadata inside the budget is current', () => {
    const fresh = assessMetadataFreshness('ADCS', { computedAt: '2026-09-20T00:00:00Z' }, NOW);
    expect(fresh.freshness).toBe('current');
    expect(isPresentableAsCurrent(fresh)).toBe(true);
  });

  // Fail closed: "we cannot tell when it was measured" is not "it is current".
  it('a missing timestamp is undated and NOT presentable as current', () => {
    const f = assessMetadataFreshness('THERMAL', {}, NOW);
    expect(f.freshness).toBe('undated');
    expect(isPresentableAsCurrent(f)).toBe(false);
    expect(f.message).toMatch(/cannot be presented as current/);
  });

  it('an unparseable timestamp is undated, not current', () => {
    const f = assessMetadataFreshness('THERMAL', { computedAt: 'not-a-date' }, NOW);
    expect(f.freshness).toBe('undated');
    expect(isPresentableAsCurrent(f)).toBe(false);
  });

  it('a missing evaluation block is undated, not current', () => {
    const f = assessMetadataFreshness('GHOST', undefined, NOW);
    expect(f.freshness).toBe('undated');
    expect(isPresentableAsCurrent(f)).toBe(false);
  });

  it('every message is non-empty (an unassessed model must still say something)', () => {
    const report = buildMlHonestyReport(evaluations, NOW);
    for (const f of Object.values(report.freshness)) {
      expect(f.message.length).toBeGreaterThan(0);
    }
  });

  it('an empty catalog is never "all current"', () => {
    const report = buildMlHonestyReport({}, NOW);
    expect(report.allPresentableAsCurrent).toBe(false);
  });
});

describe('ML: the honesty layer describes the artifact it polices', () => {
  /**
   * The module header quotes four ADCS numbers as prose. Two of the three
   * corrections to that paragraph were made by hand, and the last one
   * (2026-10-12) introduced a NEW error while fixing the old one: it divided
   * 15,977 — every flagged point, TP+FP — by the healthy-sample count, when the
   * 398 true positives are not healthy samples at all. Recomputing the sentence
   * from the shipped JSON is what stops a "correction" from being the next bug.
   *
   * This is deliberately a TEXT match: a rewording must re-derive the numbers,
   * which is exactly the friction that was missing before.
   */
  const HONESTY_SRC = readFileSync(
    join(REPO_ROOT, 'src', 'models', 'ml', 'mlMetadataHonesty.ts'),
    'utf8',
  ).replace(/\r\n/g, '\n'); // the prose wraps mid-sentence; CRLF would break the match

  const adcs = subsystems.ADCS?.evaluation?.pointLevel as unknown as
    | Record<'truePositives' | 'falsePositives' | 'totalPoints' | 'anomalousPoints', number>
    | undefined;

  it('the ADCS prose figures equal the shipped point-level counts', () => {
    expect(adcs, 'ADCS pointLevel block vanished').toBeTruthy();
    const flagged = adcs!.truePositives + adcs!.falsePositives;   // 398 + 15,579
    const healthy = adcs!.totalPoints - adcs!.anomalousPoints;    // 115,463 - 11,270
    const fireRate = (adcs!.falsePositives / healthy) * 100;      // 14.95 %

    // Anti-vacuity: the derived quantities are the ones the prose claims, and
    // the numerator the OLD note used is a DIFFERENT number (this is the trap).
    expect(flagged).toBe(15977);
    expect(healthy).toBe(104193);
    expect(flagged).not.toBe(adcs!.falsePositives);

    expect(HONESTY_SRC).toContain(
      `of the ${flagged.toLocaleString('en-US')} points the detector flags, ` +
        `${((adcs!.falsePositives / flagged) * 100).toFixed(1)}% are false alarms`,
    );
    expect(HONESTY_SRC).toContain(
      `on ${adcs!.falsePositives.toLocaleString('en-US')} of the ` +
        `${healthy.toLocaleString('en-US')} healthy samples (${fireRate.toFixed(2)}%`,
    );
    expect(HONESTY_SRC).toContain(
      `one healthy sample\n * in ${(100 / fireRate).toFixed(1)})`,
    );
  });

  it('header consumer claims match the real import list', () => {
    // Both claims in the header were wrong once: "no code reads retrainedOn"
    // (the modal reads it) and "the web component that consumes MlFreshness"
    // (nothing in src/web imports the enum). The enum claim is re-checked here
    // against the actual import list rather than against a remembered sentence.
    const modal = readFileSync(
      join(REPO_ROOT, 'src', 'web', 'src', 'components', 'ml', 'MLAnomalyMonitorModal.tsx'),
      'utf8',
    );
    const imported = /from '\.\.\/\.\.\/\.\.\/\.\.\/models\/ml\/mlMetadataHonesty';/.test(modal)
      ? modal.slice(0, modal.indexOf("from '../../../../models/ml/mlMetadataHonesty';"))
      : '';
    expect(imported).toContain('distinctEvaluationDates');
    expect(imported).not.toContain('MlFreshness');
    expect(imported).not.toContain('assessMetadataFreshness');
    // The header keeps the old false claim quoted in its own correction note
    // (repo convention), so the check is the positive one: it must name the
    // three places that actually touch `retrainedOn`.
    expect(HONESTY_SRC).toContain('train_on_real_data.py:701');
    expect(HONESTY_SRC).toContain('MLAnomalyMonitorModal.tsx:743');
    expect(HONESTY_SRC).toContain('mlTrainedModelsMetadata.json.integrity.test.ts:89');
    // …and describes the modal's use correctly: line 743 REJECTS retrainedOn as
    // per-model evidence (K4-17), so claiming the modal "reads" it would be a
    // new overclaim in the file whose job is to prevent overclaims.
    expect(HONESTY_SRC).toContain('only to REFUSE it as per-model evidence');
  });
});