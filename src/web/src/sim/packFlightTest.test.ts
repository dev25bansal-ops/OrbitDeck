/**
 * W59 regression: `flightTestScenario` must be TIME-BOUNDED.
 *
 * The bug: `config.tickSeconds` arrives from a pack's compiled config and
 * crosses the worker boundary (physics.worker.ts forwards `config` verbatim),
 * so nothing validated it. A pack carrying `tickSeconds: 0` drove
 *
 *   const totalBudget = Math.ceil(maxSim / tick)   // 600 / 0  ->  Infinity
 *   while (tickCount < totalBudget && !aborted)    // never terminates
 *
 * and nothing could break out: `t = tickCount * tick` stayed 0, so the
 * `t >= onsetTimeS` check never fired, `injected` stayed false, and the
 * progress watchdog is gated on `&& injected` — so it could never abort either.
 * The call hung forever, pinning a physics worker (or freezing the tab on the
 * main-thread fallback path).
 *
 * These tests are the guard. They are written so the FIRST assertion is the
 * one that hangs without the fix — that is the proof the fix is load-bearing,
 * not decoration. `testTimeout` bounds them, so a regression fails the suite
 * instead of wedging CI.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flightTestScenario, type FlightTestScenario } from './packFlightTest';

/** The scenario shape that used to hang: onset past the t=0 the loop can reach. */
const HANGING_SCENARIO: FlightTestScenario = {
  faultType: 'RW2_BEARING_DEGRADATION',
  intensity: 1,
  onsetTimeS: 5,
  steps: [{ id: 's1', phase: 'detect', commandSnippet: 'ADCS_ENTER_SAFE_HOLD', timeLimitS: 60 }],
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('W59: flight test terminates for any tickSeconds', () => {
  it('a ZERO tick still returns a report instead of looping forever', () => {
    // Pre-fix this never returned — `testTimeout` turns the hang into a red test.
    const report = flightTestScenario(HANGING_SCENARIO, {
      missionStartMs: Date.UTC(2026, 0, 1),
      tickSeconds: 0,
      maxSimSeconds: 600,
    });
    expect(report).toBeTruthy();
    expect(Number.isFinite(report.simulatedSeconds)).toBe(true);
  });

  it('a NEGATIVE tick still returns a report', () => {
    const report = flightTestScenario(HANGING_SCENARIO, {
      missionStartMs: Date.UTC(2026, 0, 1),
      tickSeconds: -0.5,
      maxSimSeconds: 600,
    });
    expect(Number.isFinite(report.simulatedSeconds)).toBe(true);
  });

  it('a NaN tick still returns a report', () => {
    // A hand-edited pack can carry any value; NaN makes `tickCount * tick` NaN
    // so the loop condition `tickCount < NaN` is false and it exits immediately
    // — but `simulatedSeconds` would be NaN, which the report type promises as
    // a number. Assert the report stays well-formed.
    const report = flightTestScenario(HANGING_SCENARIO, {
      missionStartMs: Date.UTC(2026, 0, 1),
      tickSeconds: Number.NaN,
      maxSimSeconds: 600,
    });
    expect(Number.isFinite(report.simulatedSeconds)).toBe(true);
  });

  it('an out-of-range tick is clamped AND reported, never silently', () => {
    const report = flightTestScenario(HANGING_SCENARIO, {
      missionStartMs: Date.UTC(2026, 0, 1),
      tickSeconds: 0,
      maxSimSeconds: 600,
    });
    // The clamp must be visible to the operator authoring the pack.
    expect(console.warn).toHaveBeenCalled();
    const text = (console.warn as ReturnType<typeof vi.spyOn>).mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
    expect(text).toMatch(/tickSeconds/i);
    expect(text).toMatch(/non-terminating|clamped/i);
    // And the run still produced a usable report.
    expect(report.verdict).toBeTruthy();
  });

  it('a healthy tick is NOT clamped and produces no clamp warning', () => {
    flightTestScenario(HANGING_SCENARIO, {
      missionStartMs: Date.UTC(2026, 0, 1),
      tickSeconds: 0.1,
      maxSimSeconds: 30,
    });
    const text = (console.warn as ReturnType<typeof vi.spyOn>).mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
    expect(text).not.toMatch(/tickSeconds/i);
  });

  it('an out-of-range maxSimSeconds cannot make the budget non-terminating', () => {
    const report = flightTestScenario(HANGING_SCENARIO, {
      missionStartMs: Date.UTC(2026, 0, 1),
      tickSeconds: 0.1,
      maxSimSeconds: 0,
    });
    expect(Number.isFinite(report.simulatedSeconds)).toBe(true);
  });

  it('is DETERMINISTIC: the same input yields an identical report', () => {
    const cfg = { missionStartMs: Date.UTC(2026, 0, 1), tickSeconds: 0.1, maxSimSeconds: 40 };
    const a = flightTestScenario(HANGING_SCENARIO, cfg);
    const b = flightTestScenario(HANGING_SCENARIO, cfg);
    expect(b).toEqual(a);
  });
});