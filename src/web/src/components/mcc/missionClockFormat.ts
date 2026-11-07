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
 * arithmetic: import `CLOCK_2H` / `CLOCK_3H` for an HH:MM layout, import
 * `formatTPlusSeconds` for a seconds stamp, or pin a `MissionClockFormat`
 * (that is what alarmLogic, commandConsoleLogic, groundWallMath and teletypeLog
 * all do).
 *
 * THE CENSUS IS A GATE, NOT A COMMENT: `tests/unit/missionClockCensus.test.ts`
 * re-runs the scan on every web test run and fails when an uncensused file
 * sprouts a mission-clock stamp, when a censused file grows a site, when a
 * censured file's stated rationale is deleted, or when a count is restated here.
 * It exists because the hand-typed census that used to live in this comment was
 * wrong in every re-measurement it recorded — line numbers pointing at prose, a
 * named file containing no stamp at all, and a "non-test" claim its own grep
 * could not have produced, having no test-file exclusion. Do not put a number in
 * this comment: the test is the only place that may state one, and it states it
 * by measuring.
 *
 * The gate also widened the pattern. The comment scanned for `T+${` — the
 * template-literal form — while a `.tsx` surface can stamp with a literal `T+`
 * followed by a JSX expression brace, which the old grep could not see. The
 * widening paid for itself immediately: it exposed a raw, unguarded JSX stamp of
 * exactly the kind the convention forbids, since repointed at
 * `formatTPlusSeconds` so its census entry expired.
 *
 * The two largest offenders were the debrief and theater chart tick/tooltip
 * stamps: byte-identical private `fmtTPlusSec` copies in both files, each
 * carrying a comment asserting the same clamp/placeholder policy. NEW-TCLK-2
 * folded them into `formatTPlusSeconds` below, which is precisely what this
 * convention asks for and what it had failed to enforce for itself.
 *
 * The HH:MM surfaces that ARE in contract scope are the four consumers that
 * import from this module — alarmLogic (CLOCK_2H), commandConsoleLogic (CLOCK_3H),
 * groundWallMath and teletypeLog — plus `formatTickLabel`/`formatMetClock`
 * (timelineMath.ts:588/803) and `formatMissionStamp` (voiceLoopLogic.ts:141),
 * which keep their own wrappers. The remaining `T+<n>` surfaces render SECONDS,
 * not an HH:MM layout, so they are out of contract scope.
 *
 * DECISION on the hours-free case: this module does NOT grow a
 * `hoursWidth: 0`. The CSV export (`services/telemetryExport.ts`) deliberately
 * owns a shorter stamp, for two reasons that are output, not taste:
 *   - its minutes field is TOTAL minutes (`3725 s → "T+62:05"`); the arithmetic
 *     here computes `Math.floor((s % 3600) / 60)`, which can never exceed 59, so
 *     an hoursWidth-0 preset would render `T+02:05` and silently corrupt rows.
 *   - a non-finite time clamps to `"T+00:00"` rather than to the invalid
 *     placeholder, and both behaviours are pinned as an export ARTIFACT
 *     (tests/unit/telemetryCsv.test.ts:18-22) where a width change is a data
 *     regression, not a cosmetic one.
 * The one census entry that SHOULD be repointed at CLOCK_3H is the hero clock in
 * `state/missionClock.ts`; it is left alone here because that file belongs to
 * another lead's file set.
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
 * NEW-TCLK-2 — the `T+<n>` seconds stamp (chart ticks, tooltips).
 *
 * Byte-identical to the two private `fmtTPlusSec` copies it replaces in
 * `MissionDebriefModal.tsx` and `MissionTheaterModal.tsx`, both of which carried
 * a comment asserting the same policy: an unsigned clamp (a fork frame cannot be
 * before T+0) and a visibly-invalid placeholder instead of `T+NaN` / `T+-5`.
 * Two identical bodies in two files is the divergence this module's convention
 * exists to prevent, so the shared one is here and the copies are gone.
 *
 * `digits` stays a parameter rather than a second preset: the tick prints whole
 * seconds and the tooltip one decimal, and that difference is the two
 * formatters' historical contract (pinned by the chart-integrity tests).
 */
export function formatTPlusSeconds(seconds: number, digits: number): string {
  return Number.isFinite(seconds) ? `T+${Math.max(0, seconds).toFixed(digits)}` : 'T+—';
}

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
