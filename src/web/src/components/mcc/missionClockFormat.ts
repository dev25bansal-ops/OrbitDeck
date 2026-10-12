/**
 * Mission-clock (T+) stamp formatting — the ONE implementation of the
 * `T+HH:MM:SS` layout, shared by every surface in the MCC folder.
 *
 * Before this module the folder carried four near-identical `formatTPlus`
 * exports (alarmLogic, commandConsoleLogic, groundWallMath, teletypeLog) with
 * three different output contracts and three different non-finite policies:
 *
 *   surface              hours width  negative  non-finite
 *   ─────────────────────────────────────────────────────────────
 *   alarmLogic           2            clamped   NaN (no guard) -> "T+NaN:NaN:NaN"
 *   groundWallMath       2            signed    -> "T+00:00:00" (looks valid!)
 *   commandConsoleLogic  3            clamped   NaN (no guard) -> "T+NaN:NaN:NaN"
 *   teletypeLog          3            clamped   -> "T+000:00:00"
 *
 * Because the hours width and the non-finite policy are *rendered* output, a
 * site cannot simply be repointed at one of the others without changing what
 * operators read. So the arithmetic lives here once, parameterised, and each
 * surface keeps its own thin wrapper that pins its own historical contract.
 * `hoursWidth` and `nonFinite` are explicit parameters rather than hidden
 * per-site branches, so the divergences are now visible at every call site
 * instead of being duplicated inside four bodies (K3-21).
 *
 * ── ANTI-DIVERGENCE CONVENTION (NEW-TCLK-1, lead U3 2026-10-02) ─────────────
 * A new surface that RENDERS a mission-elapsed clock must not write its own
 * arithmetic: import `CLOCK_2H` / `CLOCK_3H` or pin a `MissionClockFormat`
 * (that is what alarmLogic, commandConsoleLogic, groundWallMath and
 * teletypeLog all do). The check is one grep — every `T+` template below that is
 * not in this census is the divergence the K3-21 pass was supposed to prevent:
 *
 *   grep -rn 'T+\${' src --include=*.ts --include=*.tsx | grep -v missionClockFormat
 *
 * Re-measured 2026-10-11 (the earlier census in this comment had drifted in both
 * count and line numbers, and named two files — timelineMath's tick/clock pair
 * and launchSequence — that no longer hold a `T+${` template at all). Eleven
 * non-test sites across eight files:
 *   1. components/campaign/CampaignRunner.tsx:64       inject log line
 *   2. components/debrief/MissionDebriefModal.tsx:89   fork-window prose (seconds)
 *   3. components/debrief/MissionDebriefModal.tsx:395  chart tick (seconds)
 *   4. components/debrief/MissionDebriefModal.tsx:400  chart tooltip (seconds)
 *   5. components/scenarios/ScenarioAuthoringModal.tsx:502  flight-test alarm line
 *   6. components/theater/MissionTheaterModal.tsx:306  chart tick (seconds)
 *   7. components/theater/MissionTheaterModal.tsx:308  chart tooltip (seconds)
 *   8. services/telemetryExport.ts:44                  CSV `T+MM:SS` column
 *   9. sim/packFlightTest.ts:334                       flight-test report line
 *  10. sim/physicsEngine.ts:744                        health readout (seconds)
 *  11. state/missionClock.ts:205                       the hero `T+HHH:MM:SS` clock
 *
 * The HH:MM surfaces that ARE in contract scope are the four consumers that
 * import from this module — alarmLogic (CLOCK_2H), commandConsoleLogic (CLOCK_3H),
 * groundWallMath and teletypeLog — plus `formatTickLabel`/`formatMetClock`
 * (timelineMath.ts:588/803) and `formatMissionStamp` (voiceLoopLogic.ts:141),
 * which keep their own wrappers. Items 2–4, 6–7 and 10 render SECONDS (`T+<n> s`),
 * not an HH:MM layout, so they are out of contract scope.
 *
 * DECISION on the hours-free case (#3, #4, #6): this module does NOT grow a
 * `hoursWidth: 0`. The CSV export deliberately owns a shorter stamp, for two
 * reasons that are output, not taste:
 *   - its minutes field is TOTAL minutes (`3725 s → "T+62:05"`); the arithmetic
 *     here computes `Math.floor((s % 3600) / 60)`, which can never exceed 59, so
 *     an hoursWidth-0 preset would render `T+02:05` and silently corrupt rows.
 *   - a non-finite time clamps to `"T+00:00"` rather than to the invalid
 *     placeholder, and both behaviours are pinned as an export ARTIFACT
 *     (tests/unit/telemetryCsv.test.ts:18-22) where a width change is a data
 *     regression, not a cosmetic one.
 * The same reasoning covers #3/#4 (pre-launch total minutes). #5 is the one that
 * SHOULD be repointed at CLOCK_3H; it is left alone here because
 * state/missionClock.ts belongs to another lead's file set.
 */

/** How a non-finite input should be rendered. */
export type NonFinitePolicy =
  /** Render as a visibly-invalid stamp; the reader can tell the clock is cold. */
  | 'invalid'
  /** Render as T+00:00:00. Hides a broken clock behind a plausible time. */
  | 'zero'
  /** Render as T+-NaN:NaN:NaN. Preserved for surfaces whose tests pin it. */
  | 'nan';

export interface MissionClockFormat {
  /** Digits in the hours field: 2 for "01", 3 for "001". */
  hoursWidth: 2 | 3;
  /**
   * Render negative elapsed time as `T-` rather than clamping to zero.
   *
   * `false` (the default for a mission-elapsed clock) clamps: a console
   * scrollback stamped "T-000:00:05" for a command that ran five seconds BEFORE
   * the recorded MET anchor is a bug report nobody can act on, so those surfaces
   * pin the event to the start of the mission. `true` is reserved for the ground
   * wall, which genuinely previews a pass that has not happened yet.
   */
  signed: boolean;
  /** What to print when the input is not finite. */
  nonFinite: NonFinitePolicy;
}

/**
 * The two-digit-hours, unsigned, `invalid` contract — used by the annunciator
 * (alarmLogic.ts:257). The ground wall is NOT here: it pins its own SIGNED
 * contract (groundWallMath.ts:253) because it previews passes that have not
 * happened yet, so only the width is shared with this preset.
 */
export const CLOCK_2H: MissionClockFormat = { hoursWidth: 2, signed: false, nonFinite: 'invalid' };

/**
 * The three-digit-hours, unsigned, `invalid` contract — used by the command
 * console (commandConsoleLogic.ts:344). The teletype is NOT here (the earlier
 * wording of this comment claimed it was, which is what led M3 astray): it pins
 * its own `nonFinite: 'zero'` policy at teletypeLog.ts:31 because the paper roll
 * prints `T+000:00:00` for a cold clock (teletypeLog.test.ts:74), not the
 * dashes this preset renders.
 */
export const CLOCK_3H: MissionClockFormat = { hoursWidth: 3, signed: false, nonFinite: 'invalid' };

/**
 * Format a mission-elapsed value in seconds as a `T+HH:MM:SS` stamp.
 *
 * Pure and total: any input (including NaN and ±Infinity) yields a string, so a
 * malformed clock can never crash a render.
 */
export function formatMissionClock(totalSeconds: number, fmt: MissionClockFormat): string {
  if (!Number.isFinite(totalSeconds)) {
    if (fmt.nonFinite === 'zero') return fmt.hoursWidth === 2 ? 'T+00:00:00' : 'T+000:00:00';
    if (fmt.nonFinite === 'nan') return 'T+NaN:NaN:NaN';
    // Width-correct placeholder: the hours field carries exactly `hoursWidth`
    // dashes, so a cold clock cannot shift a monospace stamp column. Every
    // consumer renders the stamp into fixed-width text (the console scrollback
    // wraps it in `font-mono` + `tabular-nums` at CommandConsole.tsx:569 and the
    // teletype prints it at 10 px monospace), and this module's own contract is
    // that `hoursWidth` is *rendered* output — dropping it here was the one place
    // the parameter was silently ignored. 'T+--:--:--' (2 h) and 'T+---:--:--' (3 h)
    // are both the same character count as the live stamps they replace.
    return `T+${'-'.repeat(fmt.hoursWidth)}:--:--`;
  }
  const sign = fmt.signed && totalSeconds < 0 ? 'T-' : 'T+';
  // Unsigned clocks clamp a negative elapsed time to the mission start; signed
  // clocks keep its magnitude behind the T- sign.
  const s = Math.floor(fmt.signed ? Math.abs(totalSeconds) : Math.max(0, totalSeconds));
  const hh = String(Math.floor(s / 3600)).padStart(fmt.hoursWidth, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}:${ss}`;
}

/**
 * Format mission-elapsed MILLISECONDS as a `T+HH:MM:SS` stamp. Finite-guarded
 * by contract: a non-finite input can never reach the arithmetic.
 */
export function formatMissionClockMs(tMs: number, fmt: MissionClockFormat): string {
  return formatMissionClock(Number.isFinite(tMs) ? tMs / 1000 : Number.NaN, fmt);
}
