/**
 * M04 (2026-09-18): unit suite for the pure master-alarm logic.
 * Covers: empty list, single critical, mixed severities, the FLASH → STEADY →
 * OFF ack/clear transition chain, timestamp/ack ordering, and the T+ epoch
 * fold — sticky within a run, released on an empty list so the next run
 * re-anchors (A04 MINOR-m3).
 */
import { describe, expect, it } from 'vitest';
import type { AlarmItem } from '../../types/satellite';
import { SatelliteDigitalTwin } from '../../sim/physicsEngine';
import {
  ackOrder,
  allAckTargets,
  computePanelState,
  formatTPlus,
  isActiveAlarm,
  lampStateFor,
  missionEpochFor,
  nextAckTarget,
  severityClass,
  severityLabel,
  severityOf,
  severityRank,
  sortForDisplay,
  tPlusSeconds,
  UNKNOWN_SEVERITY,
  UNKNOWN_SEVERITY_RANK,
} from './alarmLogic';

const BASE = 1_700_000_000_000; // fixed epoch — tests must not depend on wall clock

let seq = 0;
const makeAlarm = (over: Partial<AlarmItem> = {}): AlarmItem => ({
  id: over.id ?? `AL-${++seq}`,
  timestamp: over.timestamp ?? BASE,
  subsystem: over.subsystem ?? 'adcs',
  component: over.component ?? 'RW-2',
  severity: over.severity ?? 'warning',
  title: over.title ?? 'Test alarm',
  message: over.message ?? 'test',
  acknowledged: over.acknowledged ?? false,
  cleared: over.cleared ?? false,
});

describe('severity helpers', () => {
  it('ranks warning < critical < emergency', () => {
    expect(severityRank('warning')).toBeLessThan(severityRank('critical'));
    expect(severityRank('critical')).toBeLessThan(severityRank('emergency'));
  });

  it('maps emergency+critical to the CRITICAL lamp, warning to CAUTION', () => {
    expect(severityClass('warning')).toBe('caution');
    expect(severityClass('critical')).toBe('critical');
    expect(severityClass('emergency')).toBe('critical');
  });

  it('lampStateFor implements OFF/FLASH/STEADY', () => {
    expect(lampStateFor(0, 0)).toBe('OFF');
    expect(lampStateFor(2, 1)).toBe('FLASH');
    expect(lampStateFor(2, 0)).toBe('STEADY');
  });
});

/**
 * K3-14: severityRank defaulted to 0 while severityClass defaulted to
 * 'critical'. An out-of-union severity therefore lit the red CRITICAL lamp but
 * sorted LAST in ackOrder and could never become highestSeverity, so the board
 * flashed red with nothing in the ACK queue and no severity readout.
 */
describe('out-of-union severity (K3-14)', () => {
  const UNKNOWN = 'catastrophic' as unknown as AlarmItem['severity'];

  it('severityRank ranks an unknown severity at or above every known class', () => {
    // Unknown ties with 'emergency' (the top known class) rather than dropping
    // below 'warning'. The pre-fix rank of 0 was the defect: it sorted last.
    expect(severityRank(UNKNOWN)).toBe(UNKNOWN_SEVERITY_RANK);
    expect(severityRank(UNKNOWN)).toBeGreaterThan(severityRank('warning'));
    expect(severityRank(UNKNOWN)).toBeGreaterThan(severityRank('critical'));
  });

  it('rank and class agree: unknown is red AND ranks top', () => {
    expect(severityClass(UNKNOWN)).toBe('critical');
    // The pair that disagreed: class says critical, so rank must not be lowest.
    if (severityClass(UNKNOWN) === 'critical') {
      expect(severityRank(UNKNOWN)).toBeGreaterThan(severityRank('warning'));
    }
  });

  it('an unknown-severity alarm becomes highestSeverity, not a null readout', () => {
    const p = computePanelState([
      makeAlarm({ severity: 'warning' }),
      makeAlarm({ severity: UNKNOWN }),
    ]);
    expect(p.highestSeverity).toBe(UNKNOWN);
    expect(p.criticalActive).toBe(true);
  });

  it('an unknown-severity alarm sorts FIRST in ackOrder, not last', () => {
    const warn = makeAlarm({ severity: 'warning', id: 'W' });
    const crit = makeAlarm({ severity: 'critical', id: 'C' });
    const unk = makeAlarm({ severity: UNKNOWN, id: 'U' });
    expect(ackOrder([warn, crit, unk]).map((a) => a.id)).toEqual(['U', 'C', 'W']);
    expect(nextAckTarget([warn, crit, unk])?.id).toBe('U');
  });

  it('severityOf/severityLabel collapse unknown values to the fail-loud class', () => {
    expect(severityOf('warning')).toBe('warning');
    expect(severityOf(UNKNOWN)).toBe(UNKNOWN_SEVERITY);
    expect(severityLabel('warning')).toBe('Caution');
    expect(severityLabel('critical')).toBe('Critical');
    expect(severityLabel('emergency')).toBe('Emergency');
    // Never the literal "undefined".
    expect(severityLabel(UNKNOWN)).toBe('Emergency');
    expect(severityLabel(undefined)).toBe('Emergency');
  });
});

describe('computePanelState', () => {
  it('empty list → nominal, all lamps off, no highest severity', () => {
    const p = computePanelState([]);
    expect(p.nominal).toBe(true);
    expect(p.criticalActive).toBe(false);
    expect(p.cautionActive).toBe(false);
    expect(p.unackedCritical).toBe(0);
    expect(p.unackedCaution).toBe(0);
    expect(p.masterLampState).toBe('OFF');
    expect(p.criticalLampState).toBe('OFF');
    expect(p.cautionLampState).toBe('OFF');
    expect(p.highestSeverity).toBeNull();
    expect(p.activeCount).toBe(0);
  });

  it('single unacked critical → critical lamp FLASH, not nominal', () => {
    const p = computePanelState([makeAlarm({ severity: 'critical' })]);
    expect(p.nominal).toBe(false);
    expect(p.criticalActive).toBe(true);
    expect(p.cautionActive).toBe(false);
    expect(p.unackedCritical).toBe(1);
    expect(p.criticalLampState).toBe('FLASH');
    expect(p.masterLampState).toBe('FLASH');
    expect(p.cautionLampState).toBe('OFF');
    expect(p.highestSeverity).toBe('critical');
  });

  it('mixed severities count per class and take the highest severity', () => {
    const alarms = [
      makeAlarm({ severity: 'warning' }),
      makeAlarm({ severity: 'warning', acknowledged: true }),
      makeAlarm({ severity: 'critical' }),
      makeAlarm({ severity: 'emergency' }),
      makeAlarm({ severity: 'emergency', cleared: true }), // cleared → invisible
    ];
    const p = computePanelState(alarms);
    expect(p.activeCount).toBe(4);
    expect(p.totalCount).toBe(5);
    expect(p.criticalActive).toBe(true);
    expect(p.cautionActive).toBe(true);
    expect(p.unackedCritical).toBe(2); // critical + emergency
    expect(p.unackedCaution).toBe(1); // the unacked warning
    expect(p.highestSeverity).toBe('emergency');
    expect(p.criticalLampState).toBe('FLASH');
    expect(p.cautionLampState).toBe('FLASH');
    expect(p.masterLampState).toBe('FLASH');
    expect(p.nominal).toBe(false);
  });

  it('ack transitions: FLASH → STEADY → OFF', () => {
    const a = makeAlarm({ severity: 'critical', id: 'TRANSITION' });

    // 1) raised, unacked → FLASH
    expect(computePanelState([a]).criticalLampState).toBe('FLASH');
    expect(computePanelState([a]).masterLampState).toBe('FLASH');

    // 2) acknowledged, still active → STEADY (silenced, fault persists)
    const acked = { ...a, acknowledged: true };
    const steady = computePanelState([acked]);
    expect(steady.criticalLampState).toBe('STEADY');
    expect(steady.masterLampState).toBe('STEADY');
    expect(steady.unackedCritical).toBe(0);
    expect(steady.nominal).toBe(false);

    // 3) cleared (fault recovered) → OFF / back to nominal
    const cleared = { ...acked, cleared: true };
    const off = computePanelState([cleared]);
    expect(off.criticalLampState).toBe('OFF');
    expect(off.masterLampState).toBe('OFF');
    expect(off.nominal).toBe(true);
    expect(off.highestSeverity).toBeNull();
  });

  it('master FLASH while only one class is unacked, STEADY once both acked', () => {
    const crit = makeAlarm({ severity: 'critical', acknowledged: true, id: 'M1' });
    const caut = makeAlarm({ severity: 'warning', id: 'M2' });
    const mixed = computePanelState([crit, caut]);
    expect(mixed.criticalLampState).toBe('STEADY');
    expect(mixed.cautionLampState).toBe('FLASH');
    expect(mixed.masterLampState).toBe('FLASH');

    const bothAcked = computePanelState([crit, { ...caut, acknowledged: true }]);
    expect(bothAcked.masterLampState).toBe('STEADY');
    expect(bothAcked.nominal).toBe(false);
  });
});

describe('ack ordering', () => {
  it('empty list has no ack target', () => {
    expect(nextAckTarget([])).toBeNull();
    expect(ackOrder([])).toEqual([]);
    expect(allAckTargets([])).toEqual([]);
  });

  it('picks highest severity first, oldest within a severity', () => {
    const oldWarn = makeAlarm({ severity: 'warning', timestamp: BASE });
    const oldCrit = makeAlarm({ severity: 'critical', timestamp: BASE + 1000 });
    const newerCrit = makeAlarm({ severity: 'critical', timestamp: BASE + 5000 });
    const emerg = makeAlarm({ severity: 'emergency', timestamp: BASE + 9000 });
    const acked = makeAlarm({ severity: 'emergency', timestamp: BASE + 100, acknowledged: true });
    const cleared = makeAlarm({ severity: 'emergency', timestamp: BASE + 200, cleared: true });

    const order = ackOrder([oldWarn, oldCrit, newerCrit, emerg, acked, cleared]);
    expect(order.map((a) => a.id)).toEqual([emerg.id, oldCrit.id, newerCrit.id, oldWarn.id]);
    expect(nextAckTarget([oldWarn, oldCrit, newerCrit, emerg, acked, cleared])?.id).toBe(emerg.id);
    expect(allAckTargets([oldWarn, newerCrit])).toEqual([newerCrit.id, oldWarn.id]);
  });
});

describe('display ordering + T+ clock', () => {
  it('sortForDisplay is newest-first and hides cleared alarms', () => {
    const a1 = makeAlarm({ timestamp: BASE });
    const a2 = makeAlarm({ timestamp: BASE + 2000 });
    const a3 = makeAlarm({ timestamp: BASE + 1000, cleared: true });
    const shown = sortForDisplay([a1, a2, a3]);
    expect(shown.map((a) => a.id)).toEqual([a2.id, a1.id]);
  });

  it('tPlusSeconds clamps at zero and rounds', () => {
    expect(tPlusSeconds(BASE + 45_000, BASE)).toBe(45);
    expect(tPlusSeconds(BASE - 10_000, BASE)).toBe(0);
  });

  it('formatTPlus renders T+HH:MM:SS', () => {
    expect(formatTPlus(0)).toBe('T+00:00:00');
    expect(formatTPlus(75)).toBe('T+00:01:15');
    expect(formatTPlus(3_723)).toBe('T+01:02:03');
  });

  it('formatTPlus renders a visibly-invalid stamp for a non-finite clock', () => {
    // Pre-fix this was the literal "T+NaN:NaN:NaN" — a fabricated time.
    expect(formatTPlus(Number.NaN)).toBe('T+--:--:--');
    expect(formatTPlus(Number.POSITIVE_INFINITY)).toBe('T+--:--:--');
    expect(formatTPlus(Number.NEGATIVE_INFINITY)).toBe('T+--:--:--');
    expect(formatTPlus(Number.NaN)).not.toContain('NaN');
  });

  it('missionEpochFor anchors at the earliest alarm and stays sticky', () => {
    const a1 = makeAlarm({ timestamp: BASE + 5000 });
    const a2 = makeAlarm({ timestamp: BASE + 1000 });
    expect(missionEpochFor([a1, a2], null)).toBe(BASE + 1000);
    // old alarm clears away — epoch must NOT drift forward while alarms remain
    expect(missionEpochFor([a1], BASE + 1000)).toBe(BASE + 1000);
    expect(missionEpochFor([], null)).toBeNull();
  });

  it('an emptied alarm list RELEASES the epoch (A04 m3 re-anchor)', () => {
    // Stale stickiness across runs made a fresh mission inherit T+ from the
    // previous one; once the list drains, the next first alarm re-anchors.
    expect(missionEpochFor([], BASE + 1000)).toBeNull();
    const fresh = makeAlarm({ timestamp: BASE + 90_000 });
    expect(missionEpochFor([fresh], null)).toBe(BASE + 90_000);
    // …and within a live run the sticky fold still holds:
    expect(missionEpochFor([fresh], BASE + 90_000)).toBe(BASE + 90_000);
  });
});

/**
 * A04 MAJOR-M6 (2026-12-10): ENGINE-TICKET LANDED — LIVE TRANSITION.
 *
 * Was a PINNED characterization of the latch (the engine never set
 * `cleared`, so an acked alarm held STEADY forever). A4 has now landed the
 * engine half in sim/physicsEngine.ts: clearFault/clearAllFaults set
 * `cleared = true` (only — never `acknowledged`) on the fault's mapped
 * alarms via FAULT_ALARM_IDS, retaining the entries; faultless addAlarm
 * events never auto-clear. This block is rewritten to assert the LIVE
 * transition through the real engine — strictly stronger than the pin it
 * replaces (the synthetic cleared=true case below is retained as the pure
 * panel-contract half; the live half drives a real twin).
 */
describe('A04 MAJOR-M6 engine clear ticket (pinned characterization)', () => {
  it('a cleared alarm drives STEADY → OFF, NOMINAL and epoch release with NO module change', () => {
    const a = makeAlarm({ severity: 'critical', id: 'M6-CLEARED', timestamp: BASE + 4000 });
    const ackedSteady = { ...a, acknowledged: true };
    expect(computePanelState([ackedSteady]).criticalLampState).toBe('STEADY');

    // The engine-side ticket, simulated at the AlarmItem boundary: clearFault
    // writes `cleared = true` (and nothing else) on the fault's alarms.
    const cleared = { ...ackedSteady, cleared: true };
    const off = computePanelState([cleared]);
    expect(off.criticalLampState).toBe('OFF');
    expect(off.masterLampState).toBe('OFF');
    expect(off.nominal).toBe(true);
    expect(off.activeCount).toBe(0);
    expect(isActiveAlarm(cleared)).toBe(false);
    expect(nextAckTarget([cleared])).toBeNull();
    // Natural drain (retained-but-cleared, NOT a list wipe) still releases the
    // epoch on the NEXT empty snapshot — missionEpochFor keys on list length.
    expect(missionEpochFor([], BASE + 4000)).toBeNull();
  });

  it('LIVE: a real engine fault raises, and clearFault drives the panel STEADY → OFF (no synthetic cleared flag)', () => {
    // Real engine path: inject → tick until the FDIR arm raises → ACK (STEADY)
    // → clearFault → the engine itself sets cleared=true and the panel goes OFF.
    const twin = new SatelliteDigitalTwin(undefined, {
      missionStartMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      enableLiveFeeds: false,
    });
    twin.silent = true;
    try {
      twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0);
      let raised: AlarmItem | undefined;
      for (let i = 0; i < 200 && !raised; i++) {
        twin.update(0.1);
        raised = twin.getAlarms().find((al) => al.id === 'st1_loss' && !al.cleared);
      }
      expect(raised, 'st1_loss must raise within 200 ticks').toBeDefined();
      expect(raised!.cleared).toBe(false);
      expect(computePanelState([raised!]).criticalLampState).toBe('FLASH');

      twin.acknowledgeAlarm('st1_loss');
      const acked = twin.getAlarms().find((al) => al.id === 'st1_loss')!;
      expect(acked.acknowledged).toBe(true);
      expect(computePanelState([acked]).criticalLampState).toBe('STEADY');

      twin.clearFault('STAR_TRACKER_LOCK_LOSS');
      const afterClear = twin.getAlarms().find((al) => al.id === 'st1_loss')!;
      // Retained (not wiped), cleared by the ENGINE, ack state preserved.
      expect(afterClear).toBeDefined();
      expect(afterClear.cleared).toBe(true);
      expect(afterClear.acknowledged).toBe(true);
      const off = computePanelState([afterClear]);
      expect(off.criticalLampState).toBe('OFF');
      expect(off.masterLampState).toBe('OFF');
      expect(off.nominal).toBe(true);
      expect(off.activeCount).toBe(0);
      expect(isActiveAlarm(afterClear)).toBe(false);
      expect(nextAckTarget([afterClear])).toBeNull();

      // Command-handler path: re-raise, then clear via the ADCS_RESET_STAR_TRACKER
      // command handler (which calls clearFault internally).
      twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0);
      let reraised: AlarmItem | undefined;
      for (let i = 0; i < 200 && !reraised; i++) {
        twin.update(0.1);
        reraised = twin.getAlarms().find((al) => al.id === 'st1_loss' && !al.cleared);
      }
      expect(reraised, 're-raise must create a fresh uncleared entry').toBeDefined();
      twin.acknowledgeAlarm('st1_loss');
      const steadyAgain = computePanelState(twin.getAlarms());
      expect(steadyAgain.criticalLampState).toBe('STEADY');
      const cmd = twin.executeCommand('ADCS_RESET_STAR_TRACKER', { trackerId: 1 });
      expect(cmd.success).toBe(true);
      const clearedAll = twin.getAlarms().filter((al) => al.id === 'st1_loss');
      expect(clearedAll.length).toBe(2);
      expect(clearedAll.every((al) => al.cleared)).toBe(true);
      expect(computePanelState(twin.getAlarms()).criticalLampState).toBe('OFF');
    } finally {
      twin.destroy();
    }
  });
});
