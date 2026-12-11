/**
 * A4 (engine-clear ticket, RED-first): clearing a fault must CLEAR its alarms.
 *
 * The documented latch debt (src/components/mcc/alarmLogic.ts:282-353): alarms
 * raised by `triggerAlarmIfNotExists` (physicsEngine.ts:1723) are born
 * `cleared: false`, and pre-fix nothing on the clear path ever sets
 * `cleared = true`:
 *   - `clearFault` (:605) snapshots the health penalty, deletes the fault and
 *     schedules a recovery tail — it never touches the alarm list, so a cleared
 *     fault's alarm stays uncleared (and, because `triggerAlarmIfNotExists`
 *     de-dupes on `!a.cleared`, blocks any re-raise of the same id).
 *   - `clearAllFaults` (:648) additionally WIPES the whole list
 *     (`this.alarms = []` at :665), destroying the alarm history of every
 *     fault it clears — including faultless `addAlarm` event alarms.
 *
 * The twin-division-lead's engine patch (this suite is written against that
 * contract, BEFORE the patch exists) is:
 *   - `clearFault(fault)` sets `cleared = true` on the fault's mapped alarms
 *     (fault -> alarm-id map over the `triggerAlarmIfNotExists` ids), without
 *     touching `acknowledged` (cleared-only, never force-ack) and without
 *     removing the entries.
 *   - `clearAllFaults()` does the same for every cleared fault and no longer
 *     wipes the list.
 *   - Faultless `addAlarm` event alarms (ids `alarm_<n>_<seq>`) are NEVER
 *     auto-cleared by a fault clear — they are operator events, not fault
 *     symptoms.
 *   - Run resets are unchanged: `setSpacecraftModel` (:431) and
 *     `restoreCheckpoint` (:1943) still start from an empty alarm list.
 *
 * Expected RED/GREEN split on the pre-fix engine:
 *   - Cases 1, 2, 4, 5, 6 FAIL pre-fix (`cleared` stays false, or the list is
 *     wiped) and pass after the patch — every post-clear assertion below is
 *     written against the real post-clear state, so a green run pre-fix would
 *     mean this suite is vacuous.
 *   - Case 3 (run-reset emptiness) passes both ways: it pins behaviour the
 *     patch must NOT change.
 *
 * Determinism: pinned `missionStartMs`, `enableLiveFeeds: false`, fixed
 * `update(0.1)` ticks — no assertion depends on wall clock or live feeds,
 * matching the sibling suites (rw2DebounceWindow, healthPenaltyTruth).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';
import { SPACECRAFT_MODELS } from './spacecraftModels';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const DT = 0.1;

type Alarm = ReturnType<SatelliteDigitalTwin['getAlarms']>[number];

let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  t.silent = true;
  return t;
}

beforeEach(() => {
  twin = makeTwin();
});
afterEach(() => {
  twin.destroy();
});

/** Every alarm entry (raised or retained) carrying one of `ids`. */
function alarmsWith(ids: readonly string[]): Alarm[] {
  return twin.getAlarms().filter((a) => ids.includes(a.id));
}

/**
 * Step-5 evidence pack: ack/clear stamps on the raise clock. The raise
 * timestamp is `state.timestamp` (wall-clock epoch ms, set in update()); the
 * ack/clear stamps must read that SAME source so latency = ackAt − raisedAt
 * is meaningful, and must be omitted while the transition has not happened.
 */
describe('7. step-5 stamps: acknowledgedAt/clearedAt on the raise clock', () => {
  it('a freshly raised alarm omits both stamps (omission-when-absent)', () => {
    const raised = raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    expect(raised.acknowledgedAt).toBeUndefined();
    expect(raised.clearedAt).toBeUndefined();
    // structuredClone drops undefined-valued keys — the wire shape must omit them.
    expect('acknowledgedAt' in raised).toBe(false);
    expect('clearedAt' in raised).toBe(false);
  });

  it('acknowledgeAlarm stamps acknowledgedAt from state.timestamp — ack latency derivable', () => {
    const raised = raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    // Advance the mission clock past the raise so the latency is non-zero and checkable.
    twin.update(DT);
    const ackClock = twin.getStateRef().timestamp;

    twin.acknowledgeAlarm(raised.id);

    const entry = alarmsWith(['st1_loss']).find((a) => a.id === raised.id)!;
    expect(entry.acknowledged).toBe(true);
    expect(entry.acknowledgedAt).toBe(ackClock);
    expect(entry.acknowledgedAt! - entry.timestamp).toBe(ackClock - raised.timestamp);
    expect(entry.acknowledgedAt! - entry.timestamp).toBeGreaterThanOrEqual(0);
  });

  it('a second acknowledgeAlarm keeps the FIRST stamp (first-ack wins)', () => {
    const raised = raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    twin.update(DT);
    twin.acknowledgeAlarm(raised.id);
    const first = alarmsWith(['st1_loss']).find((a) => a.id === raised.id)!.acknowledgedAt;

    twin.update(DT);
    twin.update(DT);
    twin.acknowledgeAlarm(raised.id);

    const entry = alarmsWith(['st1_loss']).find((a) => a.id === raised.id)!;
    expect(entry.acknowledgedAt).toBe(first);
  });

  it('clearFault stamps clearedAt from state.timestamp and leaves ack state untouched', () => {
    raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    const clearClock = twin.getStateRef().timestamp;

    twin.clearFault('STAR_TRACKER_LOCK_LOSS');

    const entry = alarmsWith(['st1_loss'])[0]!;
    expect(entry.cleared).toBe(true);
    expect(entry.clearedAt).toBe(clearClock);
    expect(entry.acknowledged).toBe(false);
    expect(entry.acknowledgedAt).toBeUndefined();
  });

  it('acknowledge then clear stamps BOTH, each on the raise clock', () => {
    const raised = raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    twin.update(DT);
    const ackClock = twin.getStateRef().timestamp;
    twin.acknowledgeAlarm(raised.id);
    twin.update(DT);
    const clearClock = twin.getStateRef().timestamp;

    twin.clearAllFaults();

    const entry = alarmsWith(['st1_loss']).find((a) => a.id === raised.id)!;
    expect(entry.acknowledgedAt).toBe(ackClock);
    expect(entry.clearedAt).toBe(clearClock);
    expect(entry.acknowledgedAt! - entry.timestamp).toBe(ackClock - raised.timestamp);
    expect(entry.clearedAt! - entry.timestamp).toBe(clearClock - raised.timestamp);
  });
});

/**
 * Ticks until an UNCLEARED alarm with one of `ids` is present, or `undefined`
 * within the horizon. Returns the raised entry (a clone — re-read via
 * `alarmsWith` after any mutation under test).
 */
function tickUntilRaised(ids: readonly string[], horizon: number): Alarm | undefined {
  for (let i = 0; i < horizon; i++) {
    twin.update(DT);
    const hit = twin.getAlarms().find((a) => ids.includes(a.id) && !a.cleared);
    if (hit) return hit;
  }
  return undefined;
}

/** Injects `fault` and asserts its alarm actually raised uncleared — the precondition every case stands on. */
function raiseFault(fault: string, alarmIds: readonly string[], horizon: number): Alarm {
  twin.injectFault(fault, 1.0);
  const raised = tickUntilRaised(alarmIds, horizon);
  expect(
    raised,
    `precondition: ${fault} must raise one of [${alarmIds.join(', ')}] uncleared within ${horizon} ticks of update(0.1)`,
  ).toBeDefined();
  return raised!;
}

/**
 * The fault -> alarm-id map the lead's patch must honour: one entry per fault
 * arm that calls `triggerAlarmIfNotExists` in update() (physicsEngine.ts
 * :1349/:1384 RW-2 warn+critical, :1420/:1428 cell-2 warn+critical,
 * :1445 ST-1, :1475 propulsion, :1516 comms, :1542 bus, :1584 sensor).
 * Horizons are sized from each arm's ramp at intensity 1.0 (e.g. cell-2 warn
 * at temp > 35 C needs ~16.5 s = ~165 ticks; propulsion warn at > 21 bar
 * needs ~23.3 s = ~234 ticks; sensor dropout at < -5 C needs ~22 s).
 */
const CLEAR_FAULT_CASES = [
  { fault: 'STAR_TRACKER_LOCK_LOSS', alarmIds: ['st1_loss'], horizon: 200 },
  { fault: 'POWER_RAIL_FAILURE', alarmIds: ['eps_bus_undervoltage'], horizon: 200 },
  { fault: 'COMMS_LINK_LOSS', alarmIds: ['comms_link_critical'], horizon: 200 },
  { fault: 'RW2_BEARING_DEGRADATION', alarmIds: ['adcs_rw2_warn', 'adcs_rw2_critical'], horizon: 400 },
  { fault: 'BATTERY_CELL2_THERMAL_RUNAWAY', alarmIds: ['bat_cell2_warn', 'bat_cell2_critical'], horizon: 200 },
  { fault: 'PROPULSION_OVERPRESSURE', alarmIds: ['prop_overpressure_warn'], horizon: 300 },
  { fault: 'SENSOR_RAIL_DROPOUT', alarmIds: ['eps_sensor_rail_dropout'], horizon: 300 },
] as const;

describe('1. clearFault route: the fault\'s alarm is cleared (not acked, not removed)', () => {
  it.each(CLEAR_FAULT_CASES)(
    'clearFault($fault) sets cleared=true on $alarmIds and leaves acknowledged=false',
    ({ fault, alarmIds, horizon }) => {
      const raised = raiseFault(fault, alarmIds, horizon);
      expect(raised.cleared, 'precondition: a freshly raised alarm starts uncleared').toBe(false);
      expect(raised.acknowledged, 'precondition: a freshly raised alarm starts unacknowledged').toBe(false);

      twin.clearFault(fault);

      const entries = alarmsWith(alarmIds);
      expect(
        entries.length,
        `${fault} cleared, but no ${alarmIds.join('/')} alarm remains in getAlarms() — cleared must RETAIN the entry, not remove it`,
      ).toBeGreaterThanOrEqual(1);
      for (const entry of entries) {
        // RED pre-fix: clearFault never writes `cleared`, so this stays false.
        expect(entry.cleared, `clearFault('${fault}') must set cleared=true on ${entry.id}`).toBe(true);
        expect(
          entry.acknowledged,
          `clearFault('${fault}') must clear-only, never force-acknowledge ${entry.id}`,
        ).toBe(false);
      }
    },
  );
});

describe('2. clearAllFaults retention: mapped alarms stay, cleared — never wiped', () => {
  it('clearAllFaults retains two mapped alarms as cleared entries', () => {
    raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    raiseFault('POWER_RAIL_FAILURE', ['eps_bus_undervoltage'], 200);

    twin.clearAllFaults();

    // RED pre-fix: clearAllFaults wipes `this.alarms = []` (:665), so both
    // lookups come back empty.
    const st = alarmsWith(['st1_loss']);
    expect(st, 'st1_loss must survive clearAllFaults as a retained cleared entry').toHaveLength(1);
    expect(st[0]!.cleared).toBe(true);
    expect(st[0]!.acknowledged).toBe(false);

    const bus = alarmsWith(['eps_bus_undervoltage']);
    expect(bus, 'eps_bus_undervoltage must survive clearAllFaults as a retained cleared entry').toHaveLength(1);
    expect(bus[0]!.cleared).toBe(true);
    expect(bus[0]!.acknowledged).toBe(false);
  });

  it('clearAllFaults retains an RW-2 alarm as cleared (known-good raising fault)', () => {
    raiseFault('RW2_BEARING_DEGRADATION', ['adcs_rw2_warn', 'adcs_rw2_critical'], 400);

    twin.clearAllFaults();

    const entries = alarmsWith(['adcs_rw2_warn', 'adcs_rw2_critical']);
    expect(entries.length, 'the RW-2 alarm must be retained after clearAllFaults, not wiped').toBeGreaterThanOrEqual(1);
    for (const entry of entries) {
      expect(entry.cleared, `clearAllFaults must set cleared=true on ${entry.id}`).toBe(true);
      expect(entry.acknowledged, `clearAllFaults must not force-acknowledge ${entry.id}`).toBe(false);
    }
  });
});

describe('3. run-reset emptiness (engine-side): passes before AND after the clear fix', () => {
  it('setSpacecraftModel empties the alarm list', () => {
    raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    twin.clearFault('STAR_TRACKER_LOCK_LOSS');
    expect(alarmsWith(['st1_loss']).length, 'precondition: an alarm is present before the reset').toBeGreaterThanOrEqual(1);

    twin.setSpacecraftModel(SPACECRAFT_MODELS[1]!);

    expect(twin.getAlarms(), 'a model swap is a run reset: no alarm may survive it').toEqual([]);
    expect(twin.getStateRef().activeAlarmsCount).toBe(0);
  });

  it('restoreCheckpoint into a fresh twin starts with an empty alarm list', () => {
    raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    twin.clearFault('STAR_TRACKER_LOCK_LOSS');
    expect(alarmsWith(['st1_loss']).length, 'precondition: an alarm is present before the checkpoint').toBeGreaterThanOrEqual(1);

    const fresh = makeTwin();
    try {
      fresh.restoreCheckpoint(twin.exportCheckpoint());
      // restoreCheckpoint starts from an empty list (:1961); the checkpoint
      // payload carries no alarm list — callers feed it back via setAlarms.
      expect(fresh.getAlarms(), 'a restored twin starts with no alarms (run-reset semantics)').toEqual([]);
    } finally {
      fresh.destroy();
    }
  });
});

describe('4. re-raise after clear: a new uncleared entry appears alongside the retained cleared one', () => {
  it('STAR_TRACKER_LOCK_LOSS re-raises st1_loss after clearFault', () => {
    raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);

    twin.clearFault('STAR_TRACKER_LOCK_LOSS');
    const afterClear = alarmsWith(['st1_loss']);
    expect(afterClear, 'exactly one retained entry after the clear').toHaveLength(1);
    // RED pre-fix: stays false here, and because triggerAlarmIfNotExists
    // de-dupes on `!a.cleared`, the re-inject below then raises NOTHING.
    expect(afterClear[0]!.cleared, 'the cleared entry must carry cleared=true').toBe(true);
    expect(afterClear[0]!.acknowledged).toBe(false);

    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0);
    const reraise = tickUntilRaised(['st1_loss'], 200);
    expect(reraise, 're-injecting the fault must raise a NEW uncleared st1_loss entry').toBeDefined();

    const all = alarmsWith(['st1_loss']);
    expect(all, 'the retained cleared entry and the new uncleared entry coexist').toHaveLength(2);
    expect(all.filter((a) => a.cleared), 'exactly one cleared (retained) entry').toHaveLength(1);
    expect(all.filter((a) => !a.cleared), 'exactly one uncleared (re-raised) entry').toHaveLength(1);
  });
});

describe('5. command-handler path: ADCS_SWITCH_WHEEL_SPARE clears the RW-2 alarm', () => {
  it('executeCommand(\'ADCS_SWITCH_WHEEL_SPARE\') sets cleared=true on the rw2 alarm(s)', () => {
    raiseFault('RW2_BEARING_DEGRADATION', ['adcs_rw2_warn', 'adcs_rw2_critical'], 400);

    const r = twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    expect(r.success, 'precondition: the spare-switch command is accepted').toBe(true);

    const entries = alarmsWith(['adcs_rw2_warn', 'adcs_rw2_critical']);
    expect(entries.length, 'the rw2 alarm must be retained after the command, not removed').toBeGreaterThanOrEqual(1);
    for (const entry of entries) {
      // RED pre-fix: the command's internal clearFault('RW2_BEARING_DEGRADATION')
      // (:924) never writes `cleared`, so the alarm the operator just fixed
      // keeps annunciating forever.
      expect(entry.cleared, `ADCS_SWITCH_WHEEL_SPARE must clear ${entry.id} (via clearFault)`).toBe(true);
      expect(entry.acknowledged, `the command must not force-acknowledge ${entry.id}`).toBe(false);
    }
  });
});

describe('6. faultless policy: addAlarm event alarms NEVER auto-clear on a fault clear', () => {
  it('the RW-2/RW-4 spare-switch event alarms stay uncleared through clearFault-path and clearAllFaults', () => {
    raiseFault('RW2_BEARING_DEGRADATION', ['adcs_rw2_warn', 'adcs_rw2_critical'], 400);

    const r = twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    expect(r.success, 'precondition: the spare-switch command is accepted').toBe(true);

    // The two faultless event alarms from addAlarm (:932-933): generated ids,
    // operator-event titles. They belong to no fault, so no fault clear may
    // ever mark them cleared (or wipe them).
    const events = twin.getAlarms().filter(
      (a) => a.title.startsWith('RW-2 Deselected') || a.title.startsWith('RW-4 Commanded Active'),
    );
    expect(events, 'precondition: the spare switch announces both transitions as event alarms').toHaveLength(2);
    for (const e of events) {
      expect(e.id, 'event alarms carry generated alarm_<n>_<seq> ids, not fault-mapped ids').toMatch(/^alarm_\d+_\d+$/);
      expect(e.cleared, `${e.id} (${e.title}) must start uncleared`).toBe(false);
      expect(e.acknowledged).toBe(false);
    }
    const eventIds = events.map((e) => e.id);

    // The mapped rw2 alarm IS cleared by the command's clearFault...
    for (const entry of alarmsWith(['adcs_rw2_warn', 'adcs_rw2_critical'])) {
      expect(entry.cleared, `ADCS_SWITCH_WHEEL_SPARE must clear ${entry.id}`).toBe(true);
    }
    // ...while the faultless events are untouched by that same clear.
    for (const id of eventIds) {
      const e = twin.getAlarms().find((a) => a.id === id)!;
      expect(e.cleared, `faultless event alarm ${id} must NOT auto-clear when RW2 clears`).toBe(false);
    }

    // Raise an unrelated fault and clear EVERYTHING: mapped alarms clear and
    // are retained; the faultless events still survive, still uncleared.
    raiseFault('STAR_TRACKER_LOCK_LOSS', ['st1_loss'], 200);
    twin.clearAllFaults();

    for (const id of eventIds) {
      const e = twin.getAlarms().find((a) => a.id === id);
      // RED pre-fix: clearAllFaults wipes the list, so the events are gone.
      expect(e, `faultless event alarm ${id} must survive clearAllFaults (retained, uncleared)`).toBeDefined();
      expect(e!.cleared, `faultless event alarm ${id} must NEVER auto-clear on a fault clear`).toBe(false);
      expect(e!.acknowledged).toBe(false);
    }
    const st = alarmsWith(['st1_loss']);
    expect(st, 'the mapped st1_loss alarm is retained by clearAllFaults').toHaveLength(1);
    expect(st[0]!.cleared, 'clearAllFaults clears the mapped st1_loss alarm').toBe(true);
    const rw2Entries = alarmsWith(['adcs_rw2_warn', 'adcs_rw2_critical']);
    expect(rw2Entries.length, 'the mapped rw2 alarm is retained by clearAllFaults').toBeGreaterThanOrEqual(1);
    for (const entry of rw2Entries) {
      expect(entry.cleared, `clearAllFaults keeps ${entry.id} cleared`).toBe(true);
    }
  });
});
