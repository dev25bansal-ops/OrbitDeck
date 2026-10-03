/**
 * G01 (2026-09-19): unit suite for the screen-reader annunciation logic.
 * Covers: raise batches (assertive for critical/emergency, polite for
 * caution-only), the silent first-render adoption (no replay storm), the
 * return-to-nominal, a clean-board-becomes-active edge, and the master-lamp
 * escalation leg of the state machine.
 */
import { describe, expect, it } from 'vitest';
import type { AlarmItem } from '../../types/satellite';
import { computePanelState, type AlarmPanelState } from './alarmLogic';
import { buildAnnouncement } from './alarmAnnounce';

const BASE = 1_700_000_000_000;

let seq = 0;
const makeAlarm = (over: Partial<AlarmItem> = {}): AlarmItem => ({
  id: over.id ?? `AN-${++seq}`,
  timestamp: over.timestamp ?? BASE,
  subsystem: over.subsystem ?? 'eps',
  component: over.component ?? 'BAT-1',
  severity: over.severity ?? 'warning',
  title: over.title ?? 'Test alarm',
  message: over.message ?? 'test',
  acknowledged: over.acknowledged ?? false,
  cleared: over.cleared ?? false,
});

/** A nominal AlarmPanelState to hand-tune (the FLASH-escalation edge can't be
 *  produced from a list diff alone, since FLASH requires a NEW unacked id). */
const panelState = (over: Partial<AlarmPanelState> = {}): AlarmPanelState => ({
  criticalActive: false,
  cautionActive: false,
  nominal: true,
  unackedCritical: 0,
  unackedCaution: 0,
  masterLampState: 'OFF',
  criticalLampState: 'OFF',
  cautionLampState: 'OFF',
  highestSeverity: null,
  activeCount: 0,
  totalCount: 0,
  ...over,
});

describe('buildAnnouncement — raised alarm identities', () => {
  it('a raised critical is spoken assertively with title + subsystem', () => {
    const raised = makeAlarm({ severity: 'critical', title: 'Bus undervoltage', subsystem: 'eps' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([raised]),
      newlyRaised: [raised],
    });
    expect(msg).not.toBeNull();
    expect(msg!.assertive).toBe(true);
    expect(msg!.text).toBe('Critical alarm: Bus undervoltage (EPS)');
  });

  it('a caution-only batch is polite (non-interrupting)', () => {
    const raised = makeAlarm({ severity: 'warning', title: 'Reaction wheel warm' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([raised]),
      newlyRaised: [raised],
    });
    expect(msg!.assertive).toBe(false);
    expect(msg!.text).toContain('Caution alarm: Reaction wheel warm');
  });

  it('an emergency + warning batch is assertive and lists both', () => {
    const emrg = makeAlarm({ severity: 'emergency', title: 'Tank overpressure' });
    const warn = makeAlarm({ severity: 'warning', title: 'RW temp high' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([emrg, warn]),
      newlyRaised: [emrg, warn],
    });
    expect(msg!.assertive).toBe(true);
    expect(msg!.text).toContain('Emergency alarm: Tank overpressure');
    expect(msg!.text).toContain('Caution alarm: RW temp high');
    // both phrases joined with ". "
    expect(msg!.text!).toContain('. ');
  });
});

describe('buildAnnouncement — transitions', () => {
  it('first render adopts silently (prevPanel null, no new ids)', () => {
    const msg = buildAnnouncement({
      prevPanel: null,
      nextPanel: computePanelState([makeAlarm()]),
      newlyRaised: [],
    });
    expect(msg).toBeNull();
  });

  it('nominal → nominal is silent (no chatter on telemetry ticks)', () => {
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([]),
      newlyRaised: [],
    });
    expect(msg).toBeNull();
  });

  it('return-to-nominal is spoken politely', () => {
    const msg = buildAnnouncement({
      prevPanel: computePanelState([makeAlarm({ severity: 'critical' })]),
      nextPanel: computePanelState([]),
      newlyRaised: [],
    });
    expect(msg!.assertive).toBe(false);
    expect(msg!.text).toBe('All systems nominal.');
  });

  it('a clean board that becomes active without a new id is spoken assertively', () => {
    const active = computePanelState([makeAlarm({ severity: 'critical', title: 'X' })]);
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: active,
      newlyRaised: [], // identity already seen (hydration) — still call it out
    });
    expect(msg!.assertive).toBe(true);
    expect(msg!.text).toBe('Critical: alerts active on the board.');
  });

  it('master-lamp escalation to FLASH within a non-nominal board is assertive', () => {
    const prev = panelState({ nominal: false, activeCount: 1, totalCount: 1, masterLampState: 'STEADY' });
    const next = panelState({
      nominal: false,
      activeCount: 1,
      totalCount: 1,
      unackedCritical: 1,
      criticalActive: true,
      criticalLampState: 'FLASH',
      masterLampState: 'FLASH',
      highestSeverity: 'critical',
    });
    const msg = buildAnnouncement({ prevPanel: prev, nextPanel: next, newlyRaised: [] });
    expect(msg!.assertive).toBe(true);
    expect(msg!.text).toBe('Master alarm: unacknowledged alert.');
  });

  it('no new ids and no transition stays silent', () => {
    const nonNominal = computePanelState([makeAlarm({ severity: 'critical', acknowledged: true })]);
    const msg = buildAnnouncement({ prevPanel: nonNominal, nextPanel: nonNominal, newlyRaised: [] });
    expect(msg).toBeNull();
  });
});
/**
 * K3-15 / K3R-14: the announcement label was a bare `Record<AlarmItem['severity'],
 * string>` lookup. Any severity outside the union produced the literal spoken
 * text "undefined alarm: …" — a screen reader announcing the word "undefined"
 * at exactly the moment an operator most needs a clear statement. Neither the
 * announce path nor its test had ever been handed an out-of-union value.
 */
describe('buildAnnouncement — out-of-union severity (K3-15)', () => {
  const UNKNOWN = 'catastrophic' as unknown as AlarmItem['severity'];

  it('never speaks the literal text "undefined"', () => {
    const raised = makeAlarm({ severity: UNKNOWN, title: 'Bus undervoltage', subsystem: 'eps' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([raised]),
      newlyRaised: [raised],
    });
    expect(msg).not.toBeNull();
    expect(msg!.text).not.toContain('undefined');
    expect(msg!.text).toBe('Emergency alarm: Bus undervoltage (EPS)');
  });

  it('treats an out-of-union severity as assertive, matching the red lamp', () => {
    const raised = makeAlarm({ severity: UNKNOWN, title: 'Bus undervoltage' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([raised]),
      newlyRaised: [raised],
    });
    expect(msg!.assertive).toBe(true);
  });

  it('a warning severity stays polite — the non-finite path did not leak', () => {
    const warn = makeAlarm({ severity: 'warning', title: 'RW temp high' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([warn]),
      newlyRaised: [warn],
    });
    expect(msg!.assertive).toBe(false);
    expect(msg!.text).toBe('Caution alarm: RW temp high (EPS)');
  });

  it('a mixed batch with one out-of-union value is assertive and labels both', () => {
    const unk = makeAlarm({ severity: UNKNOWN, title: 'Tank overpressure' });
    const warn = makeAlarm({ severity: 'warning', title: 'RW temp high' });
    const msg = buildAnnouncement({
      prevPanel: computePanelState([]),
      nextPanel: computePanelState([unk, warn]),
      newlyRaised: [unk, warn],
    });
    expect(msg!.assertive).toBe(true);
    expect(msg!.text).not.toContain('undefined');
    expect(msg!.text).toContain('Emergency alarm: Tank overpressure');
    expect(msg!.text).toContain('Caution alarm: RW temp high');
  });
});
