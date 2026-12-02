/**
 * PilotReport — the pilot's run trajectory, read back from the durable AAR
 * store.
 *
 * WHY THIS EXISTS. `docs/startup-strategy.md` §6 says the first pilot must
 * produce a per-run trend and time-to-first-passing-rehearsal, and that the
 * data already exists: every finished rehearsal now files a durable
 * `AARRecord` (`persistAar` → `POST /api/aar`), carrying `score`,
 * `durationSeconds`, `reactionTimeSeconds`, `hesitationCount`, `mistakes[]`
 * and the `seniorBaselineComparison`. Nothing rendered it back. This
 * component is the report surface — the first marketing artefact built from
 * the customer's own runs rather than a projection.
 *
 * SELF-CONTAINED, AND THAT IS DELIBERATE. The panel fetches its own history
 * (`fetchAarHistory` → `GET /api/aar`, owner-scoped) instead of reading a
 * store: a pilot report is a retrospective of stored records, not of
 * whatever happens to be in a live session's memory, and importing
 * `twinStore` would couple a report you open weeks later to the console's
 * live state machine.
 *
 * WHAT IT REFUSES TO DO. The honesty rules that govern the debrief panel
 * (`AfterActionReviewModal`) apply here with more force, because this panel
 * is shown to a customer:
 *
 *   - No placeholder numbers. The three headline figures (first stored run,
 *     best score, mean duration) are computed from the returned records, and
 *     a figure whose field no record carries is OMITTED with a line saying
 *     so — never rendered as 0, "—" or an estimate.
 *   - No empty-history claim when the store could not be read. "No stored
 *     runs yet" is only shown for a successful read that returned zero
 *     records; a missing token, an HTTP error or an unreachable store each
 *     render their own message. Turning "cannot read" into "no runs" would
 *     fabricate a customer's history in the direction that looks worst for
 *     us, and the reverse mistake (turning it into "0 runs") is the same
 *     lie.
 *   - No trend line. The panel renders a table and three figures; it draws no
 *     chart, so there is nothing that could interpolate between points the
 *     data does not have.
 *   - A PAGE IS NOT A HISTORY (N9). The panel requests `limit` records (50 by
 *     default; the server hard-caps at 100), so a store holding more runs than
 *     one page returns only its newest slice. The server's `total` is threaded
 *     through `fetchAarHistory` so the panel can tell the two apart: when
 *     `total` exceeds the returned page, a scope note says the figures cover
 *     the newest N of M stored runs. Without it the tiles would present one
 *     page as the customer's whole trajectory.
 *   - A FAILED READ CAN BE RETRIED (N9). Every failure state carries a Retry
 *     control that re-runs the read; "cannot read" is often transient (a
 *     server restart, a dropped connection) and a panel with no way to try
 *     again turns a blip into a dead end.
 *   - The baseline comparison carries its basis qualifier (`baselineQualifier`
 *     from components/aar/aarEvaluatorObservations, the same wording the
 *     debrief uses), because the expert figures are self-reported planning
 *     estimates, not measurements (W59/ISS-14).
 */
import React, { useEffect, useState } from 'react';
import { fetchAarHistory, type AarHistoryEntry, type StoredAarRecord } from '../../services/aarHistory';
import { baselineQualifier } from '../aar/aarEvaluatorObservations';

export interface PilotReportProps {
  /** How many stored records to request (server clamps to 1–100). */
  limit?: number;
}

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; entries: AarHistoryEntry[]; total: number | null }
  | { kind: 'failed'; reason: 'no-token' | 'http' | 'network'; status?: number };

const FAILURE_TEXT: Record<'no-token' | 'http' | 'network', string> = {
  'no-token': 'Not signed in — this deployment has no gateway session, so stored runs cannot be read.',
  http: 'The AAR store answered with an error — stored runs could not be read.',
  network: 'The AAR store could not be reached — stored runs could not be read.',
};

function failureMessage(reason: 'no-token' | 'http' | 'network', status?: number): string {
  if (reason === 'http' && status !== undefined) {
    return `The AAR store answered HTTP ${status} — stored runs could not be read.`;
  }
  return FAILURE_TEXT[reason];
}

/** Deterministic seconds formatting: integers stay bare, fractions get one decimal. */
function formatSeconds(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** ISO timestamp as "YYYY-MM-DD HH:MM UTC" — string-derived, so timezone-proof. */
function formatStoredAt(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/**
 * Finite `score` / `durationSeconds` off a stored record, or null.
 *
 * `durationSeconds` ONLY. The server also accepts a W47 `elapsedSeconds`
 * alias, but the client that files records always writes `durationSeconds`
 * (`toPersistedAarBody`), and a reader that silently substitutes one field
 * for another would blur two different numbers. A record without the field
 * is reported as "not recorded", which is the truth.
 */
function finiteScore(record: StoredAarRecord): number | null {
  return typeof record.score === 'number' && Number.isFinite(record.score) ? record.score : null;
}

function finiteDuration(record: StoredAarRecord): number | null {
  return typeof record.durationSeconds === 'number' && Number.isFinite(record.durationSeconds)
    ? record.durationSeconds
    : null;
}

/** The duration-vs-expert cell, with the basis qualifier always attached. */
function baselineCell(record: StoredAarRecord): string {
  const duration = finiteDuration(record);
  const comparison = record.seniorBaselineComparison;
  const expert =
    comparison && typeof comparison.expertTimeSeconds === 'number' && Number.isFinite(comparison.expertTimeSeconds)
      ? comparison.expertTimeSeconds
      : null;
  if (duration === null || expert === null) return 'not recorded';
  const qualifier = baselineQualifier(comparison?.basis);
  return `${formatSeconds(duration)} s vs expert ${formatSeconds(expert)} s ${qualifier}`;
}

interface Headline {
  firstStoredRun: string | null;
  bestScore: number | null;
  meanDurationSeconds: number | null;
  missing: string[];
}

/**
 * The three headline figures, computed from the returned records only.
 *
 * Each is `null` when no record supplies the field it needs; the caller
 * omits that tile and says why. Nothing here has a default value.
 */
function computeHeadline(entries: AarHistoryEntry[]): Headline {
  const missing: string[] = [];

  let earliest = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    const at = Date.parse(entry.storedAt);
    if (Number.isFinite(at) && at < earliest) earliest = at;
  }
  const firstStoredRun = Number.isFinite(earliest)
    ? new Date(earliest).toISOString().slice(0, 10)
    : null;

  const scores = entries.map((e) => finiteScore(e.record)).filter((v): v is number => v !== null);
  const durations = entries.map((e) => finiteDuration(e.record)).filter((v): v is number => v !== null);

  const bestScore = scores.length > 0 ? Math.max(...scores) : null;
  const meanDurationSeconds =
    durations.length > 0 ? durations.reduce((sum, d) => sum + d, 0) / durations.length : null;

  if (bestScore === null) missing.push('best score (no stored run carries a score)');
  if (meanDurationSeconds === null) missing.push('mean duration (no stored run carries a duration)');

  return { firstStoredRun, bestScore, meanDurationSeconds, missing };
}

export const PilotReport: React.FC<PilotReportProps> = ({ limit = 50 }) => {
  const [view, setView] = useState<View>({ kind: 'loading' });
  // N9: bumped by the Retry control; the effect depends on it so a retry
  // re-runs the same read it failed.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setView({ kind: 'loading' });
    void fetchAarHistory(limit).then((result) => {
      // A response for an unmounted panel must not touch state.
      if (cancelled) return;
      setView(
        result.ok
          ? { kind: 'ready', entries: result.entries, total: result.total }
          : { kind: 'failed', reason: result.reason, status: result.status },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [limit, attempt]);

  return (
    <section
      data-testid="pilot-report"
      aria-label="Pilot report — stored run trajectory"
      className="border border-mcc-line bg-mcc-panel p-4 font-mono text-xs text-mcc-text"
    >
      <h2 className="text-sm font-bold tracking-widest text-mcc-text mb-1">
        PILOT REPORT — RUN TRAJECTORY
      </h2>
      <p className="text-[10px] text-mcc-dim mb-3">
        Every figure below is computed from records returned by the deployment&apos;s AAR store
        (GET /api/aar). Nothing on this panel is an estimate.
      </p>

      {view.kind === 'loading' && (
        <div data-testid="pilot-loading" className="py-6 text-center text-mcc-dim tracking-widest">
          Reading stored runs…
        </div>
      )}

      {view.kind === 'failed' && (
        // PRESENTATION BY REASON. A store that was asked and refused (http) is a
        // fault and reads as one. A missing session (no-token) and an unreachable
        // store (network) are the NORMAL conditions `aarHistory.ts` documents for a
        // readonly reader: an offline demo, a static preview, a visitor who simply
        // has not signed in. Announcing those as `role="alert"` in critical red is
        // the same misreading as calling "cannot read" a "no runs" store — it turns
        // an evaluation visitor's lack of a seat into a complaint. They still render
        // (a panel that said nothing would look broken), but quietly, and the
        // `data-reason` lets a host style or a test tell the cases apart.
        <div
          data-testid="pilot-failure"
          data-reason={view.reason}
          role={view.reason === 'http' ? 'alert' : undefined}
          className={`py-6 text-center tracking-wide space-y-1.5 ${
            view.reason === 'http' ? 'text-mcc-critical' : 'text-mcc-dim'
          }`}
        >
          <p>{failureMessage(view.reason, view.status)}</p>
          {view.reason === 'no-token' && (
            <p className="text-[11px] text-mcc-faint">
              Run a local rehearsal in the console to inspect a debrief right away, or join a server room to persist runs across sessions.
            </p>
          )}
          {/* N9: every failure is retryable — a server restart or a dropped
              connection is transient, and a panel with no way to try again
              turns a blip into a dead end. */}
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="mt-1 px-2.5 py-1 text-[11px] font-mono border border-mcc-line text-mcc-text bg-mcc-panel2 hover:bg-mcc-line transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {view.kind === 'ready' && view.entries.length === 0 && (
        <div data-testid="pilot-empty" className="py-6 text-center text-mcc-dim tracking-wide">
          No stored runs yet. Nothing has been filed to the AAR store from this session, so there
          is no trajectory to show. Finish a rehearsal through its debrief to file the first record.
        </div>
      )}

      {view.kind === 'ready' && view.entries.length > 0 && (
        <PilotTrajectory entries={view.entries} total={view.total} />
      )}
    </section>
  );
};

const PilotTrajectory: React.FC<{ entries: AarHistoryEntry[]; total: number | null }> = ({
  entries,
  total,
}) => {
  const headline = computeHeadline(entries);
  // N9: the tiles are computed over `entries`, which is ONE page of the store.
  // When the server said it holds more records than the page returned (or did
  // not say how many it holds at all), say so — one page presented as the
  // whole trajectory is a fabricated scope.
  const pageIsPartial = total !== null && total > entries.length;
  const totalUnknown = total === null;
  return (
    <>
      {(pageIsPartial || totalUnknown) && (
        <p data-testid="pilot-scope" className="text-[10px] text-mcc-caution mb-2">
          {pageIsPartial
            ? `Scope: the figures and table below cover the newest ${entries.length} of ${total} stored runs — one page, not the whole trajectory.`
            : `Scope: the figures and table below cover the ${entries.length} stored runs this page returned; the store did not report how many exist in total.`}
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-3">
        {headline.firstStoredRun !== null && (
          <div className="border border-mcc-line bg-mcc-panel2 p-2">
            <div className="text-[9px] uppercase tracking-widest text-mcc-dim">First stored run</div>
            <div data-testid="pilot-first-run" className="text-lg font-bold text-mcc-text">
              {headline.firstStoredRun}
            </div>
          </div>
        )}
        {headline.bestScore !== null && (
          <div className="border border-mcc-line bg-mcc-panel2 p-2">
            <div className="text-[9px] uppercase tracking-widest text-mcc-dim">Best score</div>
            <div data-testid="pilot-best-score" className="text-lg font-bold text-mcc-nominal">
              {formatScore(headline.bestScore)}
            </div>
          </div>
        )}
        {headline.meanDurationSeconds !== null && (
          <div className="border border-mcc-line bg-mcc-panel2 p-2">
            <div className="text-[9px] uppercase tracking-widest text-mcc-dim">Mean duration</div>
            <div data-testid="pilot-mean-duration" className="text-lg font-bold text-mcc-text">
              {formatSeconds(headline.meanDurationSeconds)} s
            </div>
          </div>
        )}
      </div>

      {headline.missing.length > 0 && (
        <p data-testid="pilot-missing" className="text-[10px] text-mcc-dim mb-3">
          Not computable from the stored runs: {headline.missing.join('; ')}.
        </p>
      )}

      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Stored run table">
        <table data-testid="pilot-table" className="w-full text-left text-[10px] border-collapse">
          <thead>
            <tr className="text-mcc-dim uppercase tracking-widest border-b border-mcc-line">
              <th scope="col" className="py-1 pr-3 font-bold">Stored</th>
              <th scope="col" className="py-1 pr-3 font-bold">Scenario</th>
              <th scope="col" className="py-1 pr-3 font-bold">Status</th>
              <th scope="col" className="py-1 pr-3 font-bold">Score</th>
              <th scope="col" className="py-1 pr-3 font-bold">Duration vs expert</th>
              <th scope="col" className="py-1 font-bold">Stored id</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const score = finiteScore(entry.record);
              return (
                <tr
                  key={entry.id}
                  data-testid={`pilot-row-${entry.id}`}
                  className="border-b border-mcc-line/50 align-top"
                >
                  <td className="py-1 pr-3 whitespace-nowrap">{formatStoredAt(entry.storedAt)}</td>
                  <td className="py-1 pr-3">{entry.record.scenarioTitle ?? 'untitled scenario'}</td>
                  <td className="py-1 pr-3">{entry.record.status ?? 'status not recorded'}</td>
                  <td className="py-1 pr-3">{score === null ? 'not recorded' : formatScore(score)}</td>
                  <td className="py-1 pr-3">{baselineCell(entry.record)}</td>
                  <td className="py-1 break-all">{entry.id}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
};

export default PilotReport;