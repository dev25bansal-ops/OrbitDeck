/**
 * A11 MINOR-8: scoring.ts is the single pure home of the two FDIR AAR scoring
 * models. These tests pin BOTH formulas against the legacy inline expressions
 * (campaignOrchestrator's pre-fix line and twinStore.handleScenarioComplete's
 * still-inline copy) so the twinStore residual divergence cannot drift silently
 * while that file is frozen: if the store wave changes one side, a test fails here.
 */
import { describe, expect, it } from 'vitest';
import { computeFdirScore, type FdirScoreInput } from '../../src/scenarios/scoring';

// Legacy expressions, copied verbatim from the pre-refactor call sites.
const legacyCampaign = (elapsed: number, expert: number, hesitations: number) =>
  Math.max(0, Math.min(100, 100 - (elapsed - expert) * 0.5 - hesitations * 5));
const legacyConsole = (elapsed: number, expert: number, totalSteps: number, stepsDone: number, rejected: number, health: number) =>
  Math.round(
    Math.max(
      0,
      Math.min(
        100,
        100 -
          Math.max(0, 0.5 * (elapsed - expert)) -
          5 * Math.max(0, totalSteps - stepsDone) -
          10 * rejected +
          (health / 100) * 15,
      ),
    ),
  );

describe("scoring.ts — 'campaign' model (CampaignOrchestrator)", () => {
  const cases: Array<[number, number, number]> = [
    [95, 95, 0],      // exactly at expert baseline
    [195, 95, 2],     // slow + hesitations
    [45, 95, 0],      // faster than expert → raw > 100 → saturates (time term NOT floored)
    [495, 95, 0],     // far over → floors at 0
    [120.5, 95, 1],   // fractional, NOT rounded
  ];
  for (const [elapsed, expert, hesitations] of cases) {
    it(`matches the legacy formula for elapsed=${elapsed} expert=${expert} hesitations=${hesitations}`, () => {
      const input: FdirScoreInput = { elapsedSeconds: elapsed, expertSeconds: expert, hesitationCount: hesitations };
      expect(computeFdirScore('campaign', input)).toBe(legacyCampaign(elapsed, expert, hesitations));
    });
  }

  it('ignores console-only inputs (missed steps / rejections / health)', () => {
    const base = computeFdirScore('campaign', { elapsedSeconds: 120, expertSeconds: 95, hesitationCount: 1 });
    const polluted = computeFdirScore('campaign', {
      elapsedSeconds: 120, expertSeconds: 95, hesitationCount: 1,
      missedSteps: 4, rejectedCommands: 3, globalHealth: 10,
    });
    expect(polluted).toBe(base);
  });

  it('defaults hesitationCount to 0 when omitted', () => {
    expect(computeFdirScore('campaign', { elapsedSeconds: 105, expertSeconds: 95 })).toBe(95);
  });
});

describe("scoring.ts — 'console' model (twinStore residual divergence pin)", () => {
  const cases: Array<[number, number, number, number, number, number]> = [
    // [elapsed, expert, totalSteps, stepsDone, rejected, health]
    [95, 95, 4, 4, 0, 100],   // perfect run + full health bonus → saturates at 100
    [195, 95, 4, 3, 2, 80],   // slow + missed step + rejections
    [45, 95, 3, 3, 0, 60],    // faster than expert → time penalty floored at 0 (asymmetry vs campaign)
    [120, 95, 5, 2, 1, 62],   // fractional intermediate → exercises Math.round
    [999, 95, 5, 0, 9, 0],    // catastrophic → floors at 0
  ];
  for (const [elapsed, expert, totalSteps, stepsDone, rejected, health] of cases) {
    it(`matches twinStore's inline formula for elapsed=${elapsed} steps=${stepsDone}/${totalSteps} rejected=${rejected} health=${health}`, () => {
      const input: FdirScoreInput = {
        elapsedSeconds: elapsed,
        expertSeconds: expert,
        missedSteps: totalSteps - stepsDone,
        rejectedCommands: rejected,
        globalHealth: health,
      };
      expect(computeFdirScore('console', input)).toBe(legacyConsole(elapsed, expert, totalSteps, stepsDone, rejected, health));
    });
  }

  it('rounds to an integer (console contract: AARRecord renders score as whole points)', () => {
    const score = computeFdirScore('console', {
      elapsedSeconds: 120, expertSeconds: 95, missedSteps: 0, rejectedCommands: 0, globalHealth: 60,
    });
    expect(Number.isInteger(score)).toBe(true);
    // 100 − 12.5 + 9 = 96.5 → Math.round → 97
    expect(score).toBe(97);
  });

  it('ignores campaign-only inputs (hesitationCount)', () => {
    const base = computeFdirScore('console', { elapsedSeconds: 120, expertSeconds: 95, missedSteps: 1, rejectedCommands: 0, globalHealth: 100 });
    const polluted = computeFdirScore('console', { elapsedSeconds: 120, expertSeconds: 95, missedSteps: 1, rejectedCommands: 0, globalHealth: 100, hesitationCount: 7 });
    expect(polluted).toBe(base);
  });
});
