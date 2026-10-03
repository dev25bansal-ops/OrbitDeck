/**
 * M05b — MCC pass look-up-table strip.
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
 * role="row"/role="cell" entries. Each pass row is focusable (tabIndex=0)
 * with a focus-visible ring and activates on Enter/Space (preventDefault so
 * Space does not scroll), mirroring MissionTimeline's seek-glyph pattern.
 * Status stays non-colour-only: the NOW row carries a labelled role="img"
 * dot, other rows carry PAST/UPCOMING as sr-only text.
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

  /** Wrapper sizing/placement classes. */
  className?: string;
}

/**
 * Name of the CustomEvent a pass row fires when activated by pointer or
 * keyboard. The panel stays presentational and prop-driven (no selection
 * callback in PassLutTableProps), so activation is broadcast on the row's
 * DOM node and the embedding panel may listen if it needs the pass.
 */
const LUT_ROW_ACTIVATE_EVENT = 'orbitdeck:pass-lut-row-activate';

const LutLine: React.FC<{ row: LutRow; showMet: boolean }> = ({ row, showMet }) => {
  const isNow = row.status === 'now';
  const isPast = row.status === 'past';
  const nextHighlight = row.nextRank !== null && !isNow;

  // A11y: the row is operable, so it is focusable and Enter/Space must both
  // activate it — Space would otherwise scroll the strip. preventDefault is
  // the whole point, matching MissionTimeline's seek-glyph key handler.
  const activate = (e: React.SyntheticEvent): void => {
    e.currentTarget.dispatchEvent(
      new CustomEvent(LUT_ROW_ACTIVATE_EVENT, {
        bubbles: true,
        detail: { stationId: row.stationId, aosMs: row.aosMs },
      }),
    );
  };
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault();
    activate(e);
  };

  return (
    <div
      data-testid={`lut-row-${row.stationId}-${row.aosMs}`}
      data-status={row.status}
      role="row"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onClick={activate}
      className={`grid items-center gap-2 px-2 py-1 font-mono text-[10px] tabular-nums border-l-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mcc-info focus-visible:ring-inset ${
        isNow
          ? 'bg-mcc-panel2 border-l-mcc-nominal text-mcc-text'
          : isPast
            ? 'border-l-transparent text-mcc-dim opacity-45'
            : nextHighlight
              ? 'border-l-mcc-nominal text-mcc-text'
              : 'border-l-transparent text-mcc-text/80'
      }`}
      style={{
        gridTemplateColumns: showMet ? '5.5ch 9ch 9ch 5ch 5ch 3ch' : '5.5ch 9ch 5ch 5ch 3ch',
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
            className="inline-block w-2 h-2 rounded-full bg-mcc-nominal animate-pulse"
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
      className={`mcc-panel overflow-hidden ${className}`}
    >
      <div
        role="row"
        className="grid items-center gap-2 px-2 py-1 border-b border-mcc-line mcc-label"
        style={{
          gridTemplateColumns: showMet ? '5.5ch 9ch 9ch 5ch 5ch 3ch' : '5.5ch 9ch 5ch 5ch 3ch',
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
           inside the table rather than a role="row" AT would try to map. */
        <div className="px-2 py-3 font-mono text-[10px] text-mcc-dim" data-testid="lut-empty">
          NO PASSES COMPUTED
        </div>
      ) : (
        <div
          role="rowgroup"
          className="max-h-56 overflow-y-auto divide-y divide-mcc-line/40"
        >
          {rows.map((row) => (
            <LutLine key={`${row.stationId}-${row.aosMs}`} row={row} showMet={showMet} />
          ))}
        </div>
      )}
    </div>
  );
};
