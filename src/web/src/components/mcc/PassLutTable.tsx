/**
 * PassLutTable — MCC pass look-up-table strip.
 *
 * A compact console readout of upcoming ground-station passes fed from
 * utils/passLut computePasses() output. Columns: STATION | AOS (T+ MET and
 * UTC clock) | DUR | MAX EL. Rows are sorted AOS-ascending; passes already in
 * progress are highlighted with a live NOW marker, the next three upcoming
 * rows carry a nominal-green left rail, and past passes dim out.
 *
 * Presentational + snapshot-only: "now" is Date.now() at render time (no
 * internal timer — the parent re-renders on its own cadence).
 *
 * A11y: the strip exposes real table semantics — role="table" with an
 * accessible name, a header row of columnheaders, and a rowgroup of
 * role="row"/role="cell" entries. Status stays non-colour-only: the NOW row
 * carries a labelled role="img" dot, other rows carry PAST/UPCOMING as
 * sr-only text.
 *
 * INTERACTIVITY (decided): focusable, activating rows were removed. Each row
 * previously dispatched 'orbitdeck:pass-lut-row-activate' on click/Enter/Space
 * but no component in the app listened for that event — an attractive nuisance:
 * a tab stop that announced itself yet did nothing. Rather than invent a
 * consumer (no tab panel, replay transport, or map in scope claims pass seeks
 * through this table), rows are now plain role="row" elements: still readable
 * by screen readers as table rows, no longer announced as controls, no
 * keyboard activation, no dead event broadcast. If a future pass-seek feature
 * lands, rows should become real buttons (role="button"/native <button>) wired
 * to that consumer rather than reviving the listener-less CustomEvent. The
 * `onRowActivate` prop is the seam for that future.
 */
import React, { useMemo } from 'react';
import { GROUND_STATIONS, type GroundStation } from '../../data/groundStations';
import type { PassRow } from '../../utils/passLut';
import { passRowToLutRows, type LutRow } from './groundWallMath';

export interface PassLutTableProps {
  /** Raw pass rows from computePasses(); sorted here defensively. */
  passes: PassRow[];
  /** Station set for id → shortCode labels. Defaults to the M05a registry. */
  stations?: GroundStation[];
  /** Mission epoch (MET = 0) wall-clock ms; omit to hide the T+ column. */
  metEpochMs?: number;
  /**
   * Clock for the NOW marker and the past/now/future status, in epoch ms.
   * K3-35: passRowToLutRows already accepts `nowMs` and falls back to
   * Date.now(); the component never passed it, and the conversion is memoised
   * on (passes, stationLabels, showMet, metEpochMs) — time was not a
   * dependency, so a memoised `passes` identity froze the status until the
   * array was rebuilt. Supply the clock (a 1 Hz mission-cadence source) and it
   * joins the memo deps. Omit it and the Date.now() fallback is unchanged.
   */
  nowMs?: number;

  /**
   * GT-07: whether the caller had a usable ground track to compute over.
   * Distinguishes the two empty faces — "computed, empty sky" (true: the
   * planner ran over a track and found no passes in the window) from "no
   * usable track" (false: nothing to compute over — a cold or degenerate
   * frame, the same empty-track face GT-05 gives the wall). Omitted =
   * unknown, which reads as the neutral "NO PASSES COMPUTED" (the pre-GT-07
   * wording, still true when the caller does not say why).
   */
  trackAvailable?: boolean;

  /**
   * Optional pass-seek callback. When omitted (the default, and every current
   * caller), rows are non-interactive plain rows. A future owner that adds a
   * real seek consumer should pass this AND render rows as buttons; passing
   * it alone only documents the seam — rows do not dispatch CustomEvents.
   */
  onRowActivate?: (stationId: string, aosMs: number) => void;

  /** Wrapper sizing/placement classes. */
  className?: string;
}

/**
 * @deprecated Kept for the source-compat contract: rows no longer dispatch
 * this event (there is no listener anywhere in the app). Retained so any
 * external listener or test referencing the constant still resolves; new
 * code must not dispatch or listen for it — use `onRowActivate` if a real
 * seek consumer lands.
 */
const LUT_ROW_ACTIVATE_EVENT = 'orbitdeck:pass-lut-row-activate';

const LutLine: React.FC<{ row: LutRow; showMet: boolean }> = ({ row, showMet }) => {
  const isNow = row.status === 'now';
  const isPast = row.status === 'past';
  const nextHighlight = row.nextRank !== null && !isNow;

  return (
    <div
      data-testid={`lut-row-${row.stationId}-${row.aosMs}`}
      data-status={row.status}
      role="row"
      className={`grid min-w-[35ch] items-center gap-2 px-2 py-1 font-mono text-[10px] tabular-nums border-l-2 ${
        isNow
          ? 'bg-mcc-panel2 border-l-mcc-nominal text-mcc-text'
          : isPast
            ? 'border-l-transparent text-mcc-dim opacity-45'
            : nextHighlight
              ? 'border-l-mcc-nominal text-mcc-text'
              : 'border-l-transparent text-mcc-text/80'
      }`}
      style={{
        // minmax(0,1fr) for the station column: a fixed 5.5ch could not
        // shrink, so on a narrow wall tile the row overflowed its cell and
        // the station code was clipped. The time columns stay fixed because
        // they are fixed-width by nature. GT-04: Dur is 8ch, not 5ch —
        // formatDurationHms emits MM:SS below an hour but HH:MM:SS (8 chars)
        // for a pass >= 1 h, which a 5ch track clipped.
        gridTemplateColumns: showMet
          ? 'minmax(0,1fr) 9ch 9ch 8ch 5ch 3ch'
          : 'minmax(0,1fr) 9ch 8ch 5ch 3ch',
      }}
    >
      <span role="cell" className="font-bold tracking-wide">
        {row.stationLabel}
      </span>
      {showMet && (
        <span role="cell" className="text-mcc-info">
          {row.aosTPlus}
        </span>
      )}
      <span role="cell">{row.aosUtc}Z</span>
      <span role="cell" className="text-right">
        {row.durationLabel}
      </span>
      <span role="cell" className="text-right">
        {row.elevationLabel}°
      </span>
      <span role="cell" className="text-right">
        {/* A11y: status must not be colour-only, and an aria-label on a
            role-less span is dropped by AT — so the NOW dot carries a real
            role and the other rows carry the status word as text. */}
        {isNow ? (
          <span
            data-testid="lut-now-marker"
            role="img"
            className="inline-block w-2 h-2 rounded-full bg-mcc-nominal animate-pulse motion-reduce:animate-none"
            aria-label="pass in progress"
          />
        ) : (
          <span className="sr-only">{isPast ? 'PAST' : 'UPCOMING'}</span>
        )}
      </span>
    </div>
  );
};

export const PassLutTable: React.FC<PassLutTableProps> = ({
  passes,
  stations,
  metEpochMs,
  nowMs,
  trackAvailable,
  className = '',
}) => {
  const stationLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const st of stations ?? GROUND_STATIONS) map[st.id] = st.shortCode;
    return map;
  }, [stations]);

  const showMet = metEpochMs !== undefined && Number.isFinite(metEpochMs);

  const rows = useMemo(
    () =>
      passRowToLutRows(passes, {
        stationLabels,
        ...(nowMs !== undefined && Number.isFinite(nowMs) ? { nowMs: nowMs as number } : {}),
        ...(showMet ? { metEpochMs: metEpochMs as number } : {}),
      }),
    [passes, stationLabels, showMet, metEpochMs, nowMs],
  );

  return (
    <div
      data-testid="pass-lut-table"
      role="table"
      aria-label="Ground station pass look-up table"
      className={`mcc-panel overflow-x-auto ${className}`}
    >
      <div
        role="row"
        className="grid min-w-[35ch] items-center gap-2 px-2 py-1 border-b border-mcc-line mcc-label"
        style={{
          // minmax(0,1fr) for the station column: a fixed 5.5ch could not
        // shrink, so on a narrow wall tile the row overflowed its cell and
        // the station code was clipped. The time columns stay fixed because
        // they are fixed-width by nature. GT-04: Dur is 8ch (HH:MM:SS).
        gridTemplateColumns: showMet
          ? 'minmax(0,1fr) 9ch 9ch 8ch 5ch 3ch'
          : 'minmax(0,1fr) 9ch 8ch 5ch 3ch',
        }}
      >
        <span role="columnheader">Station</span>
        {showMet && <span role="columnheader">AOS T+</span>}
        <span role="columnheader">AOS UTC</span>
        <span role="columnheader" className="text-right">
          Dur
        </span>
        <span role="columnheader" className="text-right">
          Max El
        </span>
        <span role="columnheader" />
      </div>

      {rows.length === 0 ? (
        /* Not a data row — no cells — so it stays a plain labelled block
           inside the table rather than a role="row" AT would try to map.
           GT-07: the two empty facts read differently. A caller that had a
           usable track computed an EMPTY SKY over it; a caller with no
           usable track (cold/degenerate frame — the GT-05 empty-track face)
           has nothing to compute over at all. The third wording is for a
           caller that did not say which (the pre-GT-07 neutral text). */
        <div className="px-2 py-3 font-mono text-[10px] text-mcc-dim" data-testid="lut-empty">
          {trackAvailable === undefined
            ? 'NO PASSES COMPUTED'
            : trackAvailable
              ? 'NO PASSES IN WINDOW'
              : 'NO TRACK DATA'}
        </div>
      ) : (
        <div
          role="rowgroup"
          className="min-w-[35ch] max-h-56 overflow-y-auto divide-y divide-mcc-line/40"
        >
          {rows.map((row) => (
            <LutLine key={`${row.stationId}-${row.aosMs}`} row={row} showMet={showMet} />
          ))}
        </div>
      )}
    </div>
  );
};
