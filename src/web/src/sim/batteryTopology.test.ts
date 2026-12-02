/**
 * T2-5 (2026-12-02 review) — the battery model must not contradict itself.
 *
 * The old header declared a "4S1P Li-ion pack (cells in SERIES; totalVoltageV
 * is the series cell sum)" while the section-4 math divides the 28 V-bus
 * current across the four cells as PARALLEL strings — so the pack telemetry
 * (V_cell-sum × I_bus = 61.5 W measured) disagreed with the engine's own
 * demand accounting (busVoltageV × I_bus = 105 W) for any consumer computing
 * pack power the obvious way. The resolution taken here: describe the model
 * that is actually implemented (four parallel cell strings; the display
 * pack-voltage is a near-constant cell-voltage sum, NOT a series stack) and
 * pin that description to the division the engine performs. The arithmetic
 * is unchanged — deliberately — so the parity golden and the load-shed
 * numbers (75 W / 28.12 V = 2.667 A) cannot move.
 *
 * These are source-contract assertions in the repo's established idiom
 * (earthFrameLoopContract.test.ts): the defect IS the comment, and a rendered
 * test can observe only its consequence. Positive anchors are asserted before
 * every negative so a moved anchor fails loudly instead of passing vacuously.
 */
import { describe, it, expect } from 'vitest';
import engineSrc from './physicsEngine.ts?raw';
import { SatelliteDigitalTwin } from './physicsEngine';

const read = (text: string): string => {
  if (text.length < 10_000) {
    throw new Error(`source scan broken: physicsEngine.ts read only ${text.length} bytes`);
  }
  return text;
};

const SRC = read(engineSrc);

/** The CLAIMS the fix removed — never the disclaimers ("NOT a series stack")
 *  that replaced them. Matching on claim shapes (4S1P, "series cell sum",
 *  "cells in SERIES") keeps an honest "parallel strings, not series" sentence
 *  legal while failing any reinstatement of the contradiction. */
const FORBIDDEN_TOPOLOGY = /\b4S1P\b|series cell[- ]sum|cells in SERIES/i;

describe('T2-5 — the battery power model is ONE coherent topology (comment matches math)', () => {
  it('the constant-block comment describes PARALLEL cell strings, not a 4S1P series pack', () => {
    // Positive anchors: the topology block still exists where it lives.
    const start = SRC.indexOf('WEB-B20: battery power-balance constants');
    expect(start).toBeGreaterThan(0);
    const end = SRC.indexOf('ORBITDECK_BASE_LOAD_W');
    expect(end).toBeGreaterThan(start);
    const block = SRC.slice(start, end);
    expect(block.length).toBeGreaterThan(200); // anchor found, non-trivial slice
    expect(block).toMatch(/parallel/i);
    expect(block).not.toMatch(/\b4S1P\b/);
    expect(block).not.toMatch(/cells in SERIES/i);
  });

  it('the section-4 accounting comment describes PARALLEL cell strings, not a 4S1P series pack', () => {
    const start = SRC.indexOf('4. Battery State Update');
    expect(start).toBeGreaterThan(0); // positive anchor
    const block = SRC.slice(start, Math.min(SRC.length, start + 2600));
    expect(block.length).toBeGreaterThan(1_000);
    expect(block).toMatch(/parallel/i);
    expect(block).not.toMatch(/\b4S1P\b/);
    expect(block).not.toMatch(/series cell[- ]sum/i);
  });

  it('the battery seed comment explains the display pack voltage is a CELL sum, not a series stack', () => {
    const start = SRC.indexOf('per-cell draws are bus-demand shares');
    expect(start).toBeGreaterThan(0); // positive anchor
    const block = SRC.slice(start, Math.min(SRC.length, start + 900));
    expect(block.length).toBeGreaterThan(200);
    expect(block).toMatch(/parallel/i);
  });

  it('no comment in the engine still names a 4S1P / series-stack topology', () => {
    // Positive control: the phrase this guard forbids CAN be matched — prove
    // the regex is not vacuous before asserting the file has none.
    expect(FORBIDDEN_TOPOLOGY.test('a 4S1P pack, cells in SERIES')).toBe(true);
    expect(SRC).not.toMatch(FORBIDDEN_TOPOLOGY);
  });

  it('measured: bus voltage × bus current equals the load demand the engine paid', () => {
    const twin = new SatelliteDigitalTwin(undefined, {
      missionStartMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      enableLiveFeeds: false,
    });
    try {
      twin.update(0.1); // one nominal tick: sunlit, no faults, no shedding
      const b = twin.getStateRef().battery;
      // The 28 V-bus equation is the ONE power identity the engine guarantees:
      // bus voltage × bus current = load demand (105 W base, no faults).
      expect(b.busVoltageV * b.totalCurrentAmps).toBeCloseTo(105, 0);
      // The pack telemetry product is a display artifact, NOT the power: the
      // cell-voltage sum (≈16.48 V) times the bus current is ≈61.5 W — the
      // exact 61-vs-105 discrepancy the review measured. Pinned so nobody
      // ever mistakes this product for a power balance again.
      expect(b.totalVoltageV * b.totalCurrentAmps).toBeCloseTo(61.5, 0);
      // Parallel-string sharing: 105 W / 28.12 V / 4 strings ≈ 0.93 A — far
      // from the 105 / 16.48 ≈ 6.4 A a series-stack reading would require.
      expect(b.totalCurrentAmps).toBeLessThan(4.0);
    } finally {
      twin.destroy();
    }
  });

  it('measured: in eclipse the bus product equals the deficit netPowerWatts reports', () => {
    const twin = new SatelliteDigitalTwin(undefined, {
      missionStartMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      enableLiveFeeds: false,
    });
    try {
      // Forced-eclipse approach (same knobs as physicsEngine.test.ts WEB-B20):
      // inclination 0 puts |beta| below the shadow radius for any run date, and
      // half a period puts the sub-satellite point at midnight.
      const ref = twin.getStateRef();
      ref.inclinationDeg = 0;
      ref.missionTimeSeconds = 0.5 * ref.orbitalPeriodMin * 60;
      twin.update(0.1);
      expect(twin.getStateRef().inEclipse).toBe(true);
      const b = twin.getStateRef().battery;
      // No solar input: net = −demand, and the bus product must equal |net|.
      expect(b.busVoltageV * b.totalCurrentAmps).toBeCloseTo(-b.netPowerWatts, 0);
      expect(b.netPowerWatts).toBeCloseTo(-105, 0);
    } finally {
      twin.destroy();
    }
  });

  it('measured: each cell carries 1/N of the bus current (parallel sharing, N active strings)', () => {
    const twin = new SatelliteDigitalTwin(undefined, {
      missionStartMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      enableLiveFeeds: false,
    });
    try {
      twin.update(0.1);
      const b = twin.getStateRef().battery;
      const share = b.totalCurrentAmps / b.cells.length;
      for (const c of b.cells) {
        expect(c.currentDrawAmps).toBeCloseTo(share, 2);
      }
    } finally {
      twin.destroy();
    }
  });

  it('the code enforces the division: per-cell share = bus current / active strings', () => {
    // Positive anchor on the actual statement, then the shape: the division
    // must be by the ACTIVE-string count — a hardcoded /4 would break when a
    // cell is isolated, and a series model would not divide at all.
    const stmt = 'const perCellShareAmps = activeCells.length > 0 ? busCurrentAmps / activeCells.length : 0;';
    expect(SRC).toContain(stmt);
  });
});