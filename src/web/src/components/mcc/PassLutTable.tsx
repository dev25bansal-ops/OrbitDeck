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
  /** Wrapper sizing/placement classes. */
  className?: string;
}

const LutLine: React.FC<{ row: LutRow; showMet: boolean }> = ({ row, showMet }) => {
  const isNow = row.status === 'now';
  const isPast = row.status === 'past';
  const nextHighlight = row.nextRank !== null && !isNow;

  return (
    <div
      data-testid={`lut-row-${row.stationId}-${row.aosMs}`}
      data-status={row.status}
      className={`grid items-center gap-2 px-2 py-1 font-mono text-[10px] tabular-nums border-l-2 ${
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
      <span className="font-bold tracking-wide">{row.stationLabel}</span>
      {showMet && <span className="text-mcc-info">{row.aosTPlus}</span>}
      <span>{row.aosUtc}Z</span>
      <span className="text-right">{row.durationLabel}</span>
      <span className="text-right">{row.elevationLabel}°</span>
      <span className="text-right">
        {isNow ? (
          <span
            data-testid="lut-now-marker"
            className="inline-block w-2 h-2 rounded-full bg-mcc-nominal animate-pulse"
            aria-label="pass in progress"
          />
        ) : null}
      </span>
    </div>
  );
};

export const PassLutTable: React.FC<PassLutTableProps> = ({
  passes,
  stations,
  metEpochMs,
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
        ...(showMet ? { metEpochMs: metEpochMs as number } : {}),
      }),
    [passes, stationLabels, showMet, metEpochMs],
  );

  return (
    <div data-testid="pass-lut-table" className={`mcc-panel overflow-hidden ${className}`}>
      <div
        className="grid items-center gap-2 px-2 py-1 border-b border-mcc-line mcc-label"
        style={{
          gridTemplateColumns: showMet ? '5.5ch 9ch 9ch 5ch 5ch 3ch' : '5.5ch 9ch 5ch 5ch 3ch',
        }}
      >
        <span>Station</span>
        {showMet && <span>AOS T+</span>}
        <span>AOS UTC</span>
        <span className="text-right">Dur</span>
        <span className="text-right">Max El</span>
        <span />
      </div>

      {rows.length === 0 ? (
        <div className="px-2 py-3 font-mono text-[10px] text-mcc-dim" data-testid="lut-empty">
          NO PASSES COMPUTED
        </div>
      ) : (
        <div className="max-h-56 overflow-y-auto divide-y divide-mcc-line/40">
          {rows.map((row) => (
            <LutLine key={`${row.stationId}-${row.aosMs}`} row={row} showMet={showMet} />
          ))}
        </div>
      )}
    </div>
  );
};
