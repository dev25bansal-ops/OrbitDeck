import { describe, it, expect } from 'vitest';
import { buildEvaluatorObservations } from '../../src/components/aar/AfterActionReviewModal';
import { AARRecord } from '../../src/types/satellite';

// FEAT-3: evaluator observations must derive from the actual AARRecord (no hardcoded
// RW-2 prose for unrelated scenarios) and keep the RW-2-specific text only for RW-2.
function makeRecord(overrides: Partial<AARRecord> = {}): AARRecord {
  return {
    scenarioId: 'SCN-EPS-02',
    scenarioTitle: 'Li-Ion Battery Cell #2 Thermal Runaway Excursion',
    startTime: 0,
    endTime: 120000,
    durationSeconds: 120,
    status: 'Recovered',
    score: 84,
    reactionTimeSeconds: 12,
    stepsCompleted: 4,
    totalSteps: 4,
    hesitationCount: 0,
    mistakes: [],
    seniorBaselineComparison: {
      averageOperatorTimeSeconds: 150,
      expertTimeSeconds: 90,
      userTimeSeconds: 120,
    },
    telemetryLogCount: 640,
    subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
    ...overrides,
  };
}

describe('AAR evaluator observations (FEAT-3)', () => {
  it('derives data lines from real record fields for a non-RW2 scenario', () => {
    const observations = buildEvaluatorObservations(makeRecord());
    expect(observations.some(o => o.includes('EPS'))).toBe(true);
    expect(observations.some(o => o.includes('4/4'))).toBe(true);
    expect(observations.some(o => o.includes('12s reaction time'))).toBe(true);
  });

  it('never shows RW-2 prose for battery/other scenarios', () => {
    const observations = buildEvaluatorObservations(makeRecord());
    expect(observations.some(o => o.includes('RW-4'))).toBe(false);
    expect(observations.some(o => o.includes('reaction wheel'))).toBe(false);
  });

  it('reports no rejected telecommands when mistakes is empty', () => {
    const observations = buildEvaluatorObservations(makeRecord());
    expect(observations.some(o => o.includes('no telecommands were rejected'))).toBe(true);
  });

  it('cites the real rejection entry when mistakes is populated', () => {
    const observations = buildEvaluatorObservations(
      makeRecord({ mistakes: ['2 telecommands rejected during procedure'] })
    );
    expect(observations.some(o => o.includes('2 telecommands rejected during procedure'))).toBe(true);
  });

  it('keeps the RW-2-specific evaluator text only for the RW-2 scenario', () => {
    const observations = buildEvaluatorObservations(
      makeRecord({ scenarioId: 'SCN-ADCS-01', scenarioTitle: 'Reaction Wheel Bearing Degradation & Stalling' })
    );
    expect(observations.some(o => o.includes('cold spare RW-4'))).toBe(true);
    expect(observations.some(o => o.includes('CCSDS S-Band downlink'))).toBe(true);
  });
});
