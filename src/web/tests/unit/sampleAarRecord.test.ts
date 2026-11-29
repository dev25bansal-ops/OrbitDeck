/**
 * The worked-example AAR must be internally consistent and unmistakably a demo.
 *
 * WHY THIS EXISTS. `SAMPLE_AAR_RECORD` is shown to a buyer as "here is what a
 * session produces". Two failure modes would make it dishonest:
 *
 *   1. IT LOOKS LIKE A REAL RUN. The record must carry `isSynthetic: true` (the
 *      flag every AAR and certificate surface renders as "SYNTHETIC — DEMO
 *      RUN"), a `DEMO-` scenario id that cannot collide with a library scenario,
 *      and `basis: 'planning_estimate'` on its baseline so the same qualifier a
 *      real run shows is present here.
 *   2. ITS NUMBERS ARE INTERNALLY INCONSISTENT. A debrief whose step counts do
 *      not add up, or whose operator time is misreported against its own start
 *      and end, is the kind of false precision the sibling AAR suites exist to
 *      remove. A buyer who spots the discrepancy stops trusting the panel.
 *
 * It is deliberately NOT a perfect run — a 100%-everywhere demo teaches nothing
 * and reads as marketing. This test therefore does not assert a high score; it
 * asserts the record is a plausible, self-consistent Mission Impaired outcome.
 */
import { describe, expect, it } from 'vitest';
import { SAMPLE_AAR_RECORD } from '../../src/data/sampleAarRecord';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';

const rec = SAMPLE_AAR_RECORD;

describe('SAMPLE_AAR_RECORD — honest demo provenance', () => {
  it('is flagged synthetic so every render path badges it as a demo run', () => {
    expect(rec.isSynthetic).toBe(true);
  });

  it('carries a scenario id that cannot collide with a library scenario', () => {
    // Library ids are SCN-<SUBSYS>-<NN>; DEMO- is disjoint from that space.
    expect(rec.scenarioId.startsWith('DEMO-')).toBe(true);
    expect(rec.scenarioId).not.toMatch(/^SCN-/);
  });

  it('qualifies its baseline as a planning estimate, exactly as a real record does', () => {
    expect(rec.seniorBaselineComparison.basis).toBe('planning_estimate');
  });

  it('is a plausible imperfect run, not a marketing perfect score', () => {
    // A flawless demo would misrepresent what the tool measures.
    expect(rec.score).toBeGreaterThan(0);
    expect(rec.score).toBeLessThan(100);
    expect(rec.status).toBe('Mission Impaired');
    expect(rec.mistakes.length).toBeGreaterThan(0);
    expect(rec.hesitationCount).toBeGreaterThan(0);
  });
});

describe('SAMPLE_AAR_RECORD — internal consistency', () => {
  it('reports a duration that matches its own start and end timestamps', () => {
    const derived = Math.round((rec.endTime - rec.startTime) / 1000);
    expect(rec.durationSeconds).toBe(derived);
  });

  it('reports the operator time its own baseline block records', () => {
    // userTimeSeconds is what the AAR bars draw; it must equal durationSeconds
    // or the comparison chart contradicts the header.
    expect(rec.seniorBaselineComparison.userTimeSeconds).toBe(rec.durationSeconds);
  });

  it('has step counts that are possible', () => {
    expect(rec.stepsCompleted).toBeGreaterThanOrEqual(0);
    expect(rec.stepsCompleted).toBeLessThanOrEqual(rec.totalSteps);
    // Mission Impaired with a missed step: the run did not complete, which is
    // why the status is not Recovered.
    expect(rec.stepsCompleted).toBeLessThan(rec.totalSteps);
  });

  it('keeps every subsystem integrity figure a real 0–100 percentage', () => {
    for (const [k, v] of Object.entries(rec.subsystemIntegrityPcts)) {
      expect(Number.isFinite(v), `${k} must be finite`).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
  });

  it('names a fault the engine actually models, so the demo is not fiction', () => {
    // The scenario title references RW-2 bearing degradation; assert that fault
    // is in the shipped vocabulary rather than inventing one for the sample.
    expect(SUPPORTED_FAULT_TYPES).toContain('RW2_BEARING_DEGRADATION');
    expect(rec.scenarioTitle.toLowerCase()).toContain('reaction wheel');
  });
});
