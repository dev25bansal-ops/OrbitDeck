/**
 * W6D (2026-09-19): teletypeLog — PURE formatting + ring buffer for the MCC
 * TELETYPE (TTY) HARDCOPY LOG window. Classic all-caps housekeeping frames
 * and alarm RAISE/CLEAR deltas, like a real MCC hardcopy machine on the
 * 1200-baud loop. No React, no store imports — the component owns wiring.
 *
 * Print discipline (mirrors the twin's 1 Hz presentation history): the feed
 * is keyed on the NEWEST history frame's timeSec. 10 Hz store notifications
 * dedupe to one HK line per new frame via `ttySignature`; alarm deltas are
 * diffed against the previously printed active-id set, so a fault prints
 * exactly once when it raises and once when it clears.
 */
import type { AlarmItem } from '../../types/satellite';
import type { TelemetrySnapshot } from '../../types/replay';
import type { MissionClockFormat } from './missionClockFormat';
import { formatMissionClock } from './missionClockFormat';

/** Rolling-paper depth: 300 lines ≈ 5 min of HK at 1 Hz plus event spatter. */
export const TTY_RING_CAP = 300;

// ── mission-clock stamp ──────────────────────────────────────────────────────

/**
 * The teletype's clock contract (K3-21). Three-digit hours, unsigned, and a
 * non-finite input renders as `T+000:00:00` — deliberately NOT the shared
 * `CLOCK_3H` default of `invalid`: teletypeLog.test.ts pins that cold-clock
 * reading on the paper roll, so this surface keeps its own historical
 * contract. The arithmetic lives ONCE in ./missionClockFormat; what is left
 * here is the thin wrapper, exactly like alarmLogic.ts and groundWallMath.ts.
 */
const TELETYPE_CLOCK: MissionClockFormat = {
  hoursWidth: 3,
  signed: false,
  nonFinite: 'zero',
};

/** Seconds-since-epoch-of-mission → "T+HHH:MM:SS" (3-digit hours, floored). */
export function formatTPlus(seconds: number): string {
  return formatMissionClock(seconds, TELETYPE_CLOCK);
}

/** Fixed-decimal field with the hardcopy blank for non-finite values. */
const field = (v: number | undefined, k: number): string =>
  typeof v === 'number' && Number.isFinite(v) ? v.toFixed(k) : '----';

// ── line formatters ──────────────────────────────────────────────────────────

/**
 * Housekeeping frame from a 1 Hz history snapshot:
 *   HK  T+000:12:34  BUS 28.02V  SOC 74.8%  ALT 552.1KM  RW2 4123RPM  RX -86.2DBM
 */
export function formatHkLine(snap: TelemetrySnapshot): string {
  const st = snap.state;
  const rw2 = st.reactionWheels?.find((w) => w.id === 2);
  const rw = rw2 && Number.isFinite(rw2.speedRpm) ? String(Math.round(rw2.speedRpm)) : '----';
  return [
    'HK  ' + formatTPlus(snap.timeSec),
    '  BUS ' + field(st.battery?.busVoltageV, 2) + 'V',
    '  SOC ' + field(st.battery?.stateOfChargePct, 1) + '%',
    '  ALT ' + field(st.altitudeKm, 1) + 'KM',
    `  RW2 ${rw}RPM`,
    '  RX ' + field(st.rf?.rxSignalDbm, 1) + 'DBM',
  ].join('');
}

/**
 * Alarm hardcopy line:
 *   ALM  T+000:12:36  ADCS-RW-002 OVERCURRENT — RAISED
 * `tMs` is the mission-clock time (ms) at which the delta was detected —
 * normally the newest HK frame's timeSec × 1000.
 */
export function formatEventLine(
  alarm: AlarmItem,
  kind: 'RAISE' | 'CLEAR',
  tMs: number,
): string {
  return (
    'ALM  ' +
    formatTPlus(tMs / 1000) +
    '  ' +
    alarm.subsystem.toUpperCase() +
    '-' +
    alarm.component.toUpperCase() +
    ' ' +
    alarm.title.toUpperCase() +
    ' — ' +
    (kind === 'RAISE' ? 'RAISED' : 'CLEARED')
  );
}

// ── rolling paper ────────────────────────────────────────────────────────────

/** Bounded newest-last line buffer (the paper roll; oldest lines fall off). */
export class TeletypeRing {
  private buf: string[] = [];
  constructor(readonly cap: number = TTY_RING_CAP) {}

  push(line: string): void {
    this.buf.push(line);
    if (this.buf.length > this.cap) this.buf.splice(0, this.buf.length - this.cap);
  }

  /** Oldest → newest. Read-only view; renderers join with '\n'. */
  lines(): readonly string[] {
    return this.buf;
  }

  get size(): number {
    return this.buf.length;
  }

  clear(): void {
    this.buf = [];
  }
}

// ── feed pump (pure) ─────────────────────────────────────────────────────────

/** The store shape the feed needs (structurally satisfied by TwinSnapshot). */
export interface TeletypeFeedInput {
  history: TelemetrySnapshot[];
  alarms: AlarmItem[];
}

/** Ids of currently-active (not-cleared) alarms — the diff baseline. */
export function activeAlarmIds(alarms: AlarmItem[]): Set<string> {
  return new Set(alarms.filter((a) => !a.cleared).map((a) => a.id));
}

/**
 * 1 Hz print signature: the newest history frame's mission time. Equal
 * signatures ⇒ nothing new to print — this is what turns the 10 Hz store
 * notification stream into a 1 Hz teletype.
 */
export function ttySignature(snap: Pick<TeletypeFeedInput, 'history'>): string {
  const last = snap.history[snap.history.length - 1];
  return `t${last ? last.timeSec : 'none'}`;
}

/**
 * A CLEAR whose alarm object has already rolled off the list has no record
 * left to print (K3-47). The delta used to be rendered from a fabricated
 * AlarmItem — the REAL subsystem `obc`, the id dressed up as a component and
 * the title `ALARM` — none of which the fleet ever reported, so the hardcopy
 * carried an OBC attribution an operator could not tell from a real one.
 * Nothing is invented now: the id is the only datum that survives, every
 * field the store no longer supplies prints as `----` (the same blank
 * `field()` uses for a missing reading), and NO RECORD tells the reader the
 * line was reconstructed from the id alone.
 */
const formatGhostClearLine = (id: string, tMs: number): string =>
  'ALM  ' + formatTPlus(tMs / 1000) + '  ---- ' + id.toUpperCase() + ' NO RECORD — CLEARED';

/**
 * One printout pass: the newest frame's HK line plus RAISE/CLEAR deltas of
 * the current active alarm set against `prevAlarmIds`. Empty history (no
 * frame yet) prints nothing — the window shows its honest empty state.
 */
export function buildFeed(
  snap: TeletypeFeedInput,
  prevAlarmIds: ReadonlySet<string>,
): string[] {
  const frame = snap.history[snap.history.length - 1];
  if (!frame) return [];
  const tMs = frame.timeSec * 1000;
  const active = activeAlarmIds(snap.alarms);
  const lines: string[] = [formatHkLine(frame)];
  // alarms list is newest-first (unshift); reverse for chronological print.
  const chrono = [...snap.alarms].reverse();
  for (const a of chrono) {
    if (active.has(a.id) && !prevAlarmIds.has(a.id)) lines.push(formatEventLine(a, 'RAISE', tMs));
  }
  // CLEAR deltas print in the SAME chronological order as the RAISEs above
  // (K3-46). `prevAlarmIds` is a Set whose iteration order is whatever the
  // caller last built it from — TeletypeWindow feeds back
  // `activeAlarmIds(feed.alarms)`, which preserves the store newest-first
  // array order — so iterating it printed the clears newest-first while
  // the raises a few lines above printed oldest-first: one printout running
  // backwards in its middle. Re-derive the raises' own ordering key (the
  // alarm's position in the reversed alarms array) instead of trusting the
  // Set. A clear whose alarm has already left the list has no chronological
  // position at all, so it prints last rather than being interleaved into an
  // order that is known to be correct.
  const chronoRank = new Map<string, { alarm: AlarmItem; rank: number }>();
  chrono.forEach((alarm, rank) => chronoRank.set(alarm.id, { alarm, rank }));
  const cleared = [...prevAlarmIds]
    .filter((id) => !active.has(id))
    .map((id) => ({ id, rank: chronoRank.get(id)?.rank ?? Number.MAX_SAFE_INTEGER }))
    .sort((x, y) => x.rank - y.rank || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  for (const c of cleared) {
    const alarm = chronoRank.get(c.id)?.alarm;
    lines.push(alarm ? formatEventLine(alarm, 'CLEAR', tMs) : formatGhostClearLine(c.id, tMs));
  }
  return lines;
}
