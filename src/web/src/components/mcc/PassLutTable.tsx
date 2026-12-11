/**
 * PassLutTable — MCC pass look-up-table strip.
 *
 * A compact console readout of upcoming ground-station passes fed from
 * utils/passLut computePasses() output. Columns: STATION | AOS (T+ MET and
 * UTC clock) | DUR | MAX EL. Rows are sorted AOS-ascending; passes already in
 * progress carry a steady Now marker, upcoming rows can be highlighted,
 * and past passes use supporting text contrast.
 *
 * Presentational + snapshot-only: "now" is Date.now() at render time (no
 * internal timer — the parent re-renders on its own cadence).
 *
 * A11y: the strip exposes real table semantics — role="table" with an
 * accessible name, a header row of columnheaders, and a rowgroup of
 * role="row"/role="cell" entries. Status is always visible as text, and the
 * Now row's marker keeps its explicit accessible name.
 *
 * INTERACTIVITY (decided, GT-09): focusable, activating rows were removed.
 * Each row previously dispatched 'orbitdeck:pass-lut-row-activate' on
 * click/Enter/Space but no component in the app listened for that event — an
 * attractive nuisance: a tab stop that announced itself yet did nothing.
 * Rather than invent a consumer (no tab panel, replay transport, or map in
 * scope claims pass seeks through this table), rows are now plain role="row"
 * elements: still readable by screen readers as table rows, no longer
 * announced as controls, no keyboard activation, no dead event broadcast.
 * GT-09 also deleted the never-invoked `onRowActivate` prop and the orphaned
 * event-name constant — a prop nobody passes and an event nobody dispatches
 * or listens for are lies in the type surface. If a future pass-seek feature
 * lands, add the callback AND render rows as real buttons (role="button"/
 * native <button>) wired to that consumer in the same change.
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

  /** Wrapper sizing/placement classes. */
  className?: string;
}

// Rem-based tracks keep sans headings aligned with mono values. The duration
// track fits HH:MM:SS; even extended station codes can wrap without clipping.
// NO fixed min-width: a `min-w-[27rem]` floor forced horizontal scroll inside
// narrow tiles and hid Peak elev./Status behind the scroll. The grid now
// fills the tile; the AOS UTC column hides below sm (its value is the least
// load-bearing of the six) so Duration/Peak elev./Status always fit.
const passTracks = (showMet: boolean): string =>
  showMet
    ? 'minmax(3rem,1fr) 5rem 4.25rem 3.75rem 3.25rem 3.5rem'
    : 'minmax(3rem,1fr) 4.25rem 3.75rem 3.25rem 3.5rem';
const passGrid = (showMet: boolean): string =>
  `grid items-center gap-x-2 border-l-2 px-3`;

const LutLine: React.FC<{ row: LutRow; showMet: boolean }> = ({ row, showMet }) => {
  const isNow = row.status === 'now';
  const isPast = row.status === 'past';
  const nextHighlight = row.nextRank !== null && !isNow;

  return (
    <div
      data-testid={`lut-row-${row.stationId}-${row.aosMs}`}
      data-status={row.status}
      role="row"
      className={`${passGrid(showMet)} py-2 font-mono text-xs tabular-nums ${
        isNow
          ? 'border-l-mcc-nominal bg-mcc-panel2 text-mcc-text'
          : isPast
            ? 'border-l-transparent text-mcc-dim'
            : nextHighlight
              ? 'border-l-mcc-nominal text-mcc-text'
              : 'border-l-transparent text-mcc-text'
      }`}
      style={{ gridTemplateColumns: passTracks(showMet) }}
    >
      <span role="cell" className="min-w-0 wrap-anywhere font-semibold">
        {row.stationLabel}
      </span>
      {showMet && (
        <span role="cell" className="text-mcc-info">
          {row.aosTPlus}
        </span>
      )}
      <span role="cell" className="hidden sm:block">{row.aosUtc}Z</span>
      <span role="cell" className="text-right">
        {row.durationLabel}
      </span>
      <span role="cell" className="text-right">
        {row.elevationLabel}°
      </span>
      <span role="cell" className="text-right font-sans text-xs">
        {isNow ? (
          <span
            data-testid="lut-now-marker"
            role="img"
            className="inline-flex items-center gap-1.5 font-semibold text-mcc-nominal"
            aria-label="pass in progress"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-current" />
            Now
          </span>
        ) : (
          <span className="text-mcc-dim">{isPast ? 'Past' : 'Upcoming'}</span>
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
      className={`mcc-panel min-w-0 max-w-full max-h-64 overflow-x-auto overflow-y-auto scroll-pt-8 ${className}`}
    >
      <div
        role="row"
        className={`${passGrid(showMet)} sticky top-0 z-10 border-l-transparent border-b border-mcc-line bg-mcc-panel2 py-2 text-xs font-semibold text-mcc-dim`}
        style={{ gridTemplateColumns: passTracks(showMet) }}
      >
        <span role="columnheader">Station</span>
        {showMet && <span role="columnheader">AOS T+</span>}
        <span role="columnheader" className="hidden sm:block">AOS UTC</span>
        <span role="columnheader" className="text-right">
          Duration
        </span>
        <span role="columnheader" className="text-right">
          Peak elev.
        </span>
        <span role="columnheader" className="text-right">Status</span>
      </div>

      {rows.length === 0 ? (
        <div className="px-3 py-3">
          <p className="text-[13px] font-semibold text-mcc-text" data-testid="lut-empty">
            {trackAvailable === undefined
              ? 'No passes computed'
              : trackAvailable
                ? 'No passes in window'
                : 'No track data'}
          </p>
          <p className="mt-0.5 text-xs text-mcc-dim">
            {trackAvailable === undefined
              ? 'No prediction is available.'
              : trackAvailable
                ? 'No station has a predicted contact in this window.'
                : 'Pass predictions need a ground track.'}
          </p>
        </div>
      ) : (
        <div role="rowgroup" className="divide-y divide-mcc-line">
          {rows.map((row) => (
            <LutLine key={`${row.stationId}-${row.aosMs}`} row={row} showMet={showMet} />
          ))}
        </div>
      )}
    </div>
  );
};
