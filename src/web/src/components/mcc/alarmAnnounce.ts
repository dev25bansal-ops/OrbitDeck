/**
 * G01 (2026-09-19): screen-reader annunciation for the master alarm panel —
 * PURE logic module.
 *
 * The alarm LIST is a polite live log (role="log"); that is right for REVIEW.
 * But a raised CRITICAL/EMERGENCY and the return-to-nominal transition must be
 * SPOKEN the moment they happen — the flashing lamp and the aural bell are
 * invisible/inaudible to assistive tech. This module derives WHAT to say and
 * HOW assertively (role="alert" = assertive, role="status" = polite) from the
 * pure AlarmPanelState machine in alarmLogic. No React, no DOM, no store
 * imports (type-only), so it is trivially unit-testable.
 */
import type { AlarmItem } from '../../types/satellite';
import type { AlarmPanelState } from './alarmLogic';
import { severityLabel, severityOf } from './alarmLogic';

export interface AlarmAnnouncement {
  /** Text to emplace into the visually-hidden live region. */
  text: string;
  /** true → role="alert" (assertive, interrupts); false → role="status" (polite). */
  assertive: boolean;
}

export interface AlarmAnnouncementInput {
  /** Panel state from the previous commit (null on the very first render). */
  prevPanel: AlarmPanelState | null;
  /** Panel state for the current commit. */
  nextPanel: AlarmPanelState;
  /**
   * Active, unacknowledged alarms whose identity the caller has NOT yet spoken
   * (the caller owns identity-diffing via a seen-set, so this module stays pure).
   */
  newlyRaised: AlarmItem[];
}

/**
 * One phrase per alarm: "Critical alarm: Bus undervoltage (EPS)".
 *
 * The severity label resolves through alarmLogic's shared `severityLabel`, which
 * validates the raw value first. The local SEVERITY_LABEL table this replaced was
 * indexed by a bare Record lookup, so any severity outside the union produced the
 * literal spoken text "undefined alarm: Bus undervoltage (EPS)" — a screen reader
 * announcing the word "undefined" at exactly the moment an operator most needs a
 * clear statement. Unknown severities now announce as 'Emergency', matching the
 * fail-loud default the annunciator lamps already use (K3-15).
 */
function describeRaised(raised: AlarmItem[]): string {
  return raised
    .map((a) => `${severityLabel(a.severity)} alarm: ${a.title} (${a.subsystem.toUpperCase()})`)
    .join('. ');
}

/** A raise batch is assertive iff any of its alarms is red (critical/emergency). */
function raisedIsAssertive(raised: AlarmItem[]): boolean {
  return raised.some((a) => severityOf(a.severity) !== 'warning');
}

/**
 * Decide the live-region announcement for a commit, priority-ordered:
 *   1. Newly raised alarm identities (the only assertive case in normal ops).
 *   2. Return to nominal (spoken politely).
 *   3. A clean board that becomes active without a NEW id (hydration/edge) — assertive.
 *   4. Master-lamp escalation to FLASH within an already non-nominal board — assertive.
 *   5. Otherwise silence (null): no replay storm, no chatter on every telemetry tick.
 */
export function buildAnnouncement(input: AlarmAnnouncementInput): AlarmAnnouncement | null {
  const { prevPanel, nextPanel, newlyRaised } = input;

  if (newlyRaised.length > 0) {
    return { text: describeRaised(newlyRaised), assertive: raisedIsAssertive(newlyRaised) };
  }

  // First render: prevPanel is null and there are no new identities to speak —
  // the list + tones already describe the board. Adopt silently, no replay storm.
  if (prevPanel === null) return null;

  if (!prevPanel.nominal && nextPanel.nominal) {
    return { text: 'All systems nominal.', assertive: false };
  }

  if (prevPanel.nominal && nextPanel.activeCount > 0) {
    const sev = nextPanel.highestSeverity === 'warning' ? 'Caution' : 'Critical';
    return { text: `${sev}: alerts active on the board.`, assertive: true };
  }

  if (prevPanel.masterLampState !== 'FLASH' && nextPanel.masterLampState === 'FLASH') {
    return { text: 'Master alarm: unacknowledged alert.', assertive: true };
  }

  return null;
}