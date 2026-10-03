/**
 * W6D (2026-09-19): teletypeLog suite — pure hardcopy formatting, ring
 * eviction, alarm-delta feed building and the 1 Hz frame dedupe signature.
 * No React, no store: fabricated TelemetrySnapshot/AlarmItem shapes are fed
 * through the exact functions the window calls.
 */
import { describe, expect, it } from 'vitest';
import type { AlarmItem, SatelliteState } from '../../types/satellite';
import type { TelemetrySnapshot } from '../../types/replay';
import {
  activeAlarmIds,
  buildFeed,
  formatEventLine,
  formatHkLine,
  formatTPlus,
  TeletypeRing,
  TTY_RING_CAP,
  ttySignature,
} from './teletypeLog';

// ── fixtures ─────────────────────────────────────────────────────────────────

function mkState(over: Record<string, unknown> = {}): SatelliteState {
  return {
    altitudeKm: 552.1,
    battery: { busVoltageV: 28.02, stateOfChargePct: 74.8 },
    reactionWheels: [
      { id: 1, speedRpm: 3900 },
      { id: 2, speedRpm: 4123.4 },
    ],
    rf: { rxSignalDbm: -86.2 },
    ...over,
  } as unknown as SatelliteState;
}

function mkFrame(timeSec: number, state: SatelliteState = mkState()): TelemetrySnapshot {
  return {
    timeSec,
    timestamp: '00:12:34',
    state,
    isAlarmActive: false,
  };
}

function mkAlarm(id: string, over: Partial<AlarmItem> = {}): AlarmItem {
  return {
    id,
    timestamp: 0,
    subsystem: 'adcs',
    component: 'RW-002',
    severity: 'critical',
    title: 'OVERCURRENT',
    message: '',
    acknowledged: false,
    cleared: false,
    ...over,
  };
}

// ── mission-clock stamp ──────────────────────────────────────────────────────

describe('formatTPlus', () => {
  it('floors seconds into T+HHH:MM:SS', () => {
    expect(formatTPlus(754)).toBe('T+000:12:34');
    expect(formatTPlus(754.9)).toBe('T+000:12:34');
  });

  it('supports three-digit hours', () => {
    expect(formatTPlus(366120)).toBe('T+101:42:00');
  });

  it('clamps negative / non-finite to zero', () => {
    expect(formatTPlus(-5)).toBe('T+000:00:00');
    expect(formatTPlus(Number.NaN)).toBe('T+000:00:00');
  });
});

// ── HK line ──────────────────────────────────────────────────────────────────

describe('formatHkLine', () => {
  it('renders all fields in classic teletype shape', () => {
    expect(formatHkLine(mkFrame(754))).toBe(
      'HK  T+000:12:34  BUS 28.02V  SOC 74.8%  ALT 552.1KM  RW2 4123RPM  RX -86.2DBM',
    );
  });

  it('rounds: bus 2dp, SOC/ALT/RX 1dp, RPM integer', () => {
    const s = mkState({
      altitudeKm: 552.149,
      battery: { busVoltageV: 28.0249, stateOfChargePct: 74.86 },
      reactionWheels: [{ id: 2, speedRpm: 4123.6 }],
      rf: { rxSignalDbm: -86.24 },
    });
    const line = formatHkLine(mkFrame(60, s));
    expect(line).toContain('BUS 28.02V');
    expect(line).toContain('SOC 74.9%');
    expect(line).toContain('ALT 552.1KM');
    expect(line).toContain('RW2 4124RPM');
    expect(line).toContain('RX -86.2DBM');
  });

  it('missing RW-2 prints the hardcopy blank, not a crash', () => {
    const s = mkState({ reactionWheels: [{ id: 1, speedRpm: 3900 }] });
    expect(formatHkLine(mkFrame(5, s))).toContain('RW2 ----RPM');
  });

  it('non-finite bus voltage prints ---- rather than NaN', () => {
    const s = mkState({ battery: { busVoltageV: Number.NaN, stateOfChargePct: 74.8 } });
    expect(formatHkLine(mkFrame(5, s))).toContain('BUS ----V');
  });
});

// ── event line ───────────────────────────────────────────────────────────────

describe('formatEventLine', () => {
  it('RAISE: subsystem-component TITLE — RAISED with T+ stamp', () => {
    expect(formatEventLine(mkAlarm('a1'), 'RAISE', 756_000)).toBe(
      'ALM  T+000:12:36  ADCS-RW-002 OVERCURRENT — RAISED',
    );
  });

  it('CLEAR prints — CLEARED', () => {
    expect(formatEventLine(mkAlarm('a1'), 'CLEAR', 0)).toBe(
      'ALM  T+000:00:00  ADCS-RW-002 OVERCURRENT — CLEARED',
    );
  });

  it('upper-cases mixed-case titles', () => {
    const a = mkAlarm('a1', { subsystem: 'eps', component: 'Battery Cell #2', title: 'Thermal Runaway' });
    expect(formatEventLine(a, 'RAISE', 1000)).toContain('EPS-BATTERY CELL #2 THERMAL RUNAWAY');
  });
});

// ── ring buffer ──────────────────────────────────────────────────────────────

describe('TeletypeRing', () => {
  it('default cap is 300 and keeps newest lines (oldest evicted)', () => {
    const ring = new TeletypeRing();
    for (let i = 0; i < TTY_RING_CAP + 5; i++) ring.push(`L${i}`);
    const out = ring.lines();
    expect(out.length).toBe(TTY_RING_CAP);
    expect(out[0]).toBe('L5');
    expect(out[out.length - 1]).toBe('L304');
  });

  it('preserves push order below the cap', () => {
    const ring = new TeletypeRing();
    ring.push('A');
    ring.push('B');
    expect(Array.from(ring.lines())).toEqual(['A', 'B']);
    expect(ring.size).toBe(2);
  });

  it('honours a custom cap and clear() empties the roll', () => {
    const ring = new TeletypeRing(3);
    ['1', '2', '3', '4'].forEach((l) => ring.push(l));
    expect(Array.from(ring.lines())).toEqual(['2', '3', '4']);
    ring.clear();
    expect(ring.size).toBe(0);
  });
});

// ── feed pump ────────────────────────────────────────────────────────────────

describe('buildFeed', () => {
  it('empty history prints nothing (honest AWAITING FIRST FRAME state)', () => {
    expect(buildFeed({ history: [], alarms: [mkAlarm('a1')] }, new Set())).toEqual([]);
  });

  it('quiet frame → exactly one HK line', () => {
    const lines = buildFeed({ history: [mkFrame(754)], alarms: [] }, new Set());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^HK  T\+000:12:34/);
  });

  it('detects RAISE vs prev ids and stamps it with the frame time', () => {
    const lines = buildFeed({ history: [mkFrame(754)], alarms: [mkAlarm('adcs_rw2')] }, new Set());
    expect(lines[1]).toBe('ALM  T+000:12:34  ADCS-RW-002 OVERCURRENT — RAISED');
  });

  it('detects CLEAR for a prev id that is now cleared', () => {
    const cleared = mkAlarm('adcs_rw2', { cleared: true });
    const lines = buildFeed(
      { history: [mkFrame(100)], alarms: [cleared] },
      new Set(['adcs_rw2']),
    );
    expect(lines[1]).toBe('ALM  T+000:01:40  ADCS-RW-002 OVERCURRENT — CLEARED');
  });

  it('CLEAR of a fully-removed alarm still prints via its id ghost', () => {
    const lines = buildFeed({ history: [mkFrame(100)], alarms: [] }, new Set(['gone_42']));
    expect(lines[1]).toContain('— CLEARED');
    expect(lines[1]).toContain('GONE_42');
  });

  it('unchanged alarm set produces no event lines', () => {
    const a = mkAlarm('adcs_rw2');
    const lines = buildFeed({ history: [mkFrame(100)], alarms: [a] }, new Set(['adcs_rw2']));
    expect(lines).toHaveLength(1);
  });

  it('mixes HK + multiple raises in chronological (oldest-first) order', () => {
    const older = mkAlarm('a_old', { component: 'ST-1', title: 'LOCK LOST' });
    const newer = mkAlarm('a_new', { component: 'RW-002', title: 'OVERCURRENT' });
    // alarms list is newest-first (unshift) in the real store:
    const lines = buildFeed(
      { history: [mkFrame(100)], alarms: [newer, older] },
      new Set(),
    );
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('ST-1 LOCK LOST — RAISED');
    expect(lines[2]).toContain('RW-002 OVERCURRENT — RAISED');
  });

  it('K3-46: RAISE and CLEAR deltas share ONE chronological order', () => {
    // Production path (TeletypeWindow): prevIdsRef.current = activeAlarmIds(feed.alarms),
    // and the store keeps `alarms` NEWEST-FIRST (unshift). Iterating that Set directly
    // printed the CLEARs newest-first while the RAISEs a few lines above printed
    // oldest-first, so one printout ran backwards in its middle. `prev` below is built
    // the way production builds it, so this goes RED if the CLEAR loop iterates the
    // Set again instead of re-deriving the raises' chronological order.
    const clearEarly = mkAlarm('c_early', { component: 'ST-1', title: 'CLEAR EARLY' });
    const clearLate = mkAlarm('c_late', { component: 'ST-2', title: 'CLEAR LATE' });
    const raiseEarly = mkAlarm('r_early', { component: 'RW-001', title: 'RAISE EARLY' });
    const raiseLate = mkAlarm('r_late', { component: 'RW-002', title: 'RAISE LATE' });
    // Previous pass: the two that are clearing now, both active, newest-first.
    const prev = activeAlarmIds([clearLate, clearEarly]);
    // This pass: both now cleared, plus two fresh raises — store order newest-first.
    const alarms = [
      raiseLate,
      raiseEarly,
      mkAlarm('c_late', { component: 'ST-2', title: 'CLEAR LATE', cleared: true }),
      mkAlarm('c_early', { component: 'ST-1', title: 'CLEAR EARLY', cleared: true }),
    ];

    const lines = buildFeed({ history: [mkFrame(100)], alarms }, prev);

    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain('RW-001 RAISE EARLY — RAISED');
    expect(lines[2]).toContain('RW-002 RAISE LATE — RAISED');
    expect(lines[3]).toContain('ST-1 CLEAR EARLY — CLEARED');
    expect(lines[4]).toContain('ST-2 CLEAR LATE — CLEARED');
  });
});

// ── dedupe signature ─────────────────────────────────────────────────────────

describe('ttySignature / activeAlarmIds', () => {
  it('same newest frame ts → equal signature (10 Hz notifications dedupe to 1 Hz)', () => {
    const s1 = { history: [mkFrame(754)] };
    const s2 = { history: [mkFrame(700), mkFrame(754)] }; // same newest frame
    expect(ttySignature(s1)).toBe(ttySignature(s2));
  });

  it('new frame ts → different signature', () => {
    expect(ttySignature({ history: [mkFrame(754)] })).not.toBe(
      ttySignature({ history: [mkFrame(755)] }),
    );
  });

  it('empty history has its own signature', () => {
    expect(ttySignature({ history: [] })).toBe('tnone');
  });

  it('activeAlarmIds ignores cleared alarms', () => {
    const ids = activeAlarmIds([
      mkAlarm('a'),
      mkAlarm('b', { cleared: true }),
      mkAlarm('c'),
    ]);
    expect([...ids].sort()).toEqual(['a', 'c']);
  });
});
