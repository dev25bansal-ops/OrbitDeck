/**
 * SUBSYSTEM TAXONOMY — the one place that decides how telemetry is grouped.
 *
 * WHY THIS EXISTS. The same five subsystems were being re-declared wherever a
 * view needed them: TelemetryDashboard hardcoded its tab list, the VideoWall
 * showed no subsystem state at all, the MCC console grouped strips by position,
 * and the 3D view named components by hand. Four views, four private opinions
 * about what "EPS" means — so a change to one never reached the others, and a
 * trainee had to learn a different grouping per screen.
 *
 * This is the single answer. A view chooses HOW MUCH to show (a strip, a tile,
 * a tab) but not WHICH channels constitute a subsystem.
 *
 * DESIGN NOTES
 * - Ordered: the list order IS the display order everywhere, so the wall and
 *   the console cannot disagree about which subsystem comes first.
 * - `witnessChannel` is the ONE channel that stands for the subsystem in a
 *   compact surface (a wall tile). It must be a channel whose value moves when
 *   the subsystem degrades — the same non-vacuity rule the fault models use.
 *   A subsystem can only be summarised by a channel that can actually fail.
 * - Channels are listed by the ids `channelCatalog.ts` publishes. A profile may
 *   re-label or darken a channel, but the id is the stable key, so grouping
 *   survives a customer's `?profile=` override.
 */
import { getChannel, isChannelTelemetered } from './channelResolver';

export interface SubsystemDef {
  readonly id: string;
  readonly label: string;
  /** One channel that represents the subsystem on a compact surface. */
  readonly witnessChannel: string;
  /** Every channel this subsystem owns, in display order. */
  readonly channels: readonly string[];
}

export const SUBSYSTEMS: readonly SubsystemDef[] = [
  {
    id: 'adcs',
    label: 'ADCS Attitude',
    witnessChannel: 'gnc-rw2-current',
    channels: ['gnc-rw2-current', 'gnc-st1-lock', 'gnc-roll', 'gnc-pitch', 'gnc-yaw', 'gnc-rate-x'],
  },
  {
    id: 'eps',
    label: 'EPS Power',
    witnessChannel: 'eps-bus-v',
    channels: ['eps-bus-v', 'eps-soc', 'eps-batt-t', 'eps-batt-t2', 'eps-net-p', 'eps-load-i'],
  },
  {
    id: 'thermal',
    label: 'Thermal Nodes',
    witnessChannel: 'sci-bay-temp',
    channels: ['sci-bay-temp'],
  },
  {
    id: 'comms',
    label: 'RF Telemetry',
    witnessChannel: 'comms-tx',
    channels: ['comms-tx', 'ttc-snr', 'ttc-lock', 'comms-ber', 'ttc-dl-rate'],
  },
  {
    id: 'propulsion',
    label: 'Propulsion RCS',
    witnessChannel: 'flt-alt',
    channels: ['flt-alt'],
  },
];

/** Look up a subsystem by id. */
export function getSubsystem(id: string): SubsystemDef | undefined {
  return SUBSYSTEMS.find((s) => s.id === id);
}

/**
 * Grade ONE channel from its own published limits — the same rule the operator's
 * strip already enforces, so a wall tile and a strip can never disagree about
 * the same value. Returns 'nodata' when the channel is dark or the reading is
 * absent, which is an honest state rather than a silent nominal.
 */
export type Grade = 'nominal' | 'caution' | 'critical' | 'nodata';

export function gradeChannel(id: string, value: number | null | undefined): Grade {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'nodata';
  if (!isChannelTelemetered(id)) return 'nodata';
  const limits = getChannel(id)?.limits;
  if (!limits) return 'nominal'; // no published limits => no basis to alarm
  if (
    (limits.redlineLow !== undefined && value <= limits.redlineLow) ||
    (limits.redlineHigh !== undefined && value >= limits.redlineHigh)
  ) {
    return 'critical';
  }
  if (
    (limits.warnLow !== undefined && value <= limits.warnLow) ||
    (limits.warnHigh !== undefined && value >= limits.warnHigh)
  ) {
    return 'caution';
  }
  return 'nominal';
}

/**
 * A subsystem is only as healthy as its WORST channel. Deliberately not an
 * average: an average lets one critical channel hide behind four nominal ones,
 * which is exactly the failure this surface exists to catch.
 */
export function worstGrade(grades: readonly Grade[]): Grade {
  if (grades.some((g) => g === 'critical')) return 'critical';
  if (grades.some((g) => g === 'caution')) return 'caution';
  if (grades.every((g) => g === 'nodata')) return 'nodata';
  return 'nominal';
}
