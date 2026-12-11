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
 * - PROFILE ROSTER (G1, catalog-enumeration scoping §3-T2): this curated list
 *   is the DEFAULT roster. Under an active spacecraft profile a compact
 *   surface intersects it with the active catalog (SubsystemStrip does this):
 *   a subsystem with no declared channels is OMITTED — absence means the
 *   spacecraft has no such subsystem, not a NO DATA claim — while a present
 *   subsystem grades only its declared channels, dark ones included. The
 *   witness falls back to the first telemetered owned channel when the
 *   shipped witness is not in the catalog. The taxonomy itself never changes.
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
 * How a single reading is graded. Four states: an absence is its own state.
 */
export type ChannelGrade = 'nominal' | 'caution' | 'critical' | 'nodata';

/**
 * A roll-up adds a fifth state: `partial` — some channels dark, none critical
 * or caution. A subsystem with two of six channels reporting nominal and four
 * dark is neither NOMINAL (the dark four are unverified) nor NO DATA (two real
 * readings exist); collapsing either way would contradict this file's honesty
 * rule. `partial` names that middle state instead of letting the majority win.
 */
export type Grade = ChannelGrade | 'partial';

/**
 * Grade ONE channel from its own published limits — the same rule the operator's
 * strip already enforces, so a wall tile and a strip can never disagree about
 * the same value. Returns 'nodata' when the channel is dark or the reading is
 * absent, which is an honest state rather than a silent nominal.
 *
 * ONE-SIDED LIMITS. Several channels publish only an upper bound (`comms-tx`:
 * warnHigh 40 / redlineHigh 43) because in NOMINAL flight their failure mode is
 * an over-drive. But the G2 comms fault drives the value DOWNWARD to a 0 dBm
 * floor, and a pure upper-bound test grades a dead transmitter 'nominal' —
 * a green tile over a dead radio, which is precisely the vacuity this surface
 * exists to prevent.
 *
 * So a published bound is treated as a band edge, not as permission to ignore
 * the other direction: when a channel declares `warnHigh` but no `warnLow`, a
 * reading below the channel's own `range.min` still grades 'critical' — the
 * instrument is reporting outside the span it claims to measure. This uses the
 * channel's declared range rather than an invented threshold, so the rule stays
 * traceable to the catalog.
 */
export function gradeChannel(id: string, value: number | null | undefined): ChannelGrade {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'nodata';
  if (!isChannelTelemetered(id)) return 'nodata';
  const def = getChannel(id);
  const limits = def?.limits;
  if (!limits) return 'nominal'; // no published limits => no basis to alarm
  if (
    (limits.redlineLow !== undefined && value <= limits.redlineLow) ||
    (limits.redlineHigh !== undefined && value >= limits.redlineHigh)
  ) {
    return 'critical';
  }
  // Fault-direction guard: a one-sided upper bound does not mean "any value is
  // fine below it". Falling out of the declared measurement span is critical.
  const range = def?.range;
  if (range && Number.isFinite(range.min) && Number.isFinite(range.max)) {
    if (value < range.min || value > range.max) return 'critical';
    // Sitting on the very edge of the span is a caution, not a pass.
    const span = range.max - range.min;
    if (span > 0) {
      const edge = span * 0.04;
      if (
        (limits.warnHigh === undefined && value >= range.max - edge) ||
        (limits.warnLow === undefined && value <= range.min + edge)
      ) {
        return 'caution';
      }
    }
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
 *
 * HONESTY (W7): partial darkness is its own state. The old rule returned
 * 'nominal' whenever any channel carried a reading and none was critical or
 * caution — five nominal channels and four dark ones rolled up green, which is
 * the "absent reading is a pass" claim this file's header forbids. Now:
 *   - critical/caution win outright (they are measured defects);
 *   - every channel dark → 'nodata';
 *   - some dark, some reporting → 'partial' (unverified, not a pass);
 *   - all reporting and in limits → 'nominal'.
 * A `partial` child (a nested roll-up) is treated as partial darkness too, so
 * a strip of rows cannot hide one partial row behind nominal ones.
 */
export function worstGrade(grades: readonly Grade[]): Grade {
  if (grades.some((g) => g === 'critical')) return 'critical';
  if (grades.some((g) => g === 'caution')) return 'caution';
  if (grades.length === 0) return 'nodata';
  if (grades.every((g) => g === 'nodata')) return 'nodata';
  if (grades.some((g) => g === 'nodata' || g === 'partial')) return 'partial';
  return 'nominal';
}
