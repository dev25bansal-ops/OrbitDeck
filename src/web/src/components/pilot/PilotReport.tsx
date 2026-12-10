/**
 * PilotReport — the pilot's run trajectory, read back from the durable AAR
 * store.
 *
 * WHY THIS EXISTS. `docs/startup-strategy.md` §6 says the first pilot must
 * produce a per-run trend and time-to-first-passing-rehearsal, and that the
 * data already exists: a finished rehearsal attempts to file a durable
 * `AARRecord` (`persistAar` → `POST /api/aar`), carrying `score`,
 * `durationSeconds`, `reactionTimeSeconds`, `hesitationCount`, `mistakes[]`
 * and the `seniorBaselineComparison`. Nothing rendered it back. This
 * component is the report surface — the first marketing artefact built from
 * the customer's own runs rather than a projection.
 *
 * SELF-CONTAINED, AND THAT IS DELIBERATE. The panel fetches its own history
 * (`fetchAarHistory` → `GET /api/aar`, owner-scoped) instead of reading a
 * store: a pilot report is a retrospective of stored records, not of
 * whatever happens to be in a live session's memory. It does not import
 * the live state machine or establish a persistent browser identity.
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
 *     runs yet" is only shown when the store confirms a total of zero and
 *     the response had no entries. A missing token, an HTTP error and an
 *     unreachable store each render their own message. Turning "cannot read" into "no runs" would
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
import '../aar/evidence-report.css';
import React, { useEffect, useState } from 'react';
import { fetchAarHistory, type AarHistoryEntry, type StoredAarRecord } from '../../services/aarHistory';
import { baselineQualifier } from '../aar/aarEvaluatorObservations';

export interface PilotReportProps {
  /** How many stored records to request (server clamps to 1–100). */
  limit?: number;
}

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; entries: AarHistoryEntry[]; total: number | null; skipped: number }
  | { kind: 'failed'; reason: 'no-token' | 'http' | 'network'; status?: number };

const FAILURE_TEXT: Record<'no-token' | 'http' | 'network', string> = {
  'no-token': 'Not signed in — this deployment has no gateway session, so stored runs cannot be read.',
  http: 'The AAR store answered with an error — stored runs could not be read.',
  network: 'The AAR store could not be reached — stored runs could not be read.',
};

function failureMessage(reason: 'no-token' | 'http' | 'network', status?: number): string {
  if (reason === 'http' && status !== undefined) {
    return `Stored runs could not be loaded (server returned ${status}). Check the connection and retry.`;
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

/** The expert reference, separate from the recorded run duration. */
function baselineCell(record: StoredAarRecord): string {
  const comparison = record.seniorBaselineComparison;
  const expert =
    comparison && typeof comparison.expertTimeSeconds === 'number' && Number.isFinite(comparison.expertTimeSeconds)
      ? comparison.expertTimeSeconds
      : null;
  if (expert === null) return 'not recorded';
  return `${formatSeconds(expert)} s ${baselineQualifier(comparison?.basis)}`;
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
          ? { kind: 'ready', entries: result.entries, total: result.total, skipped: result.skipped }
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
      className="min-w-0 space-y-5 text-sm text-mcc-text"
    >
      <header className="space-y-1">
        <h3 className="evidence-section-title">Source and scope</h3>
        <p className="max-w-[70ch] text-mcc-dim">
          Run figures come from the deployment&apos;s AAR store (<code className="font-mono text-[13px]">GET /api/aar</code>).
          Expert references are shown separately with their basis.
        </p>
      </header>

      {view.kind === 'loading' && (
        <div data-testid="pilot-loading" className="evidence-note text-mcc-dim">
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
          className={`evidence-note space-y-2 ${
            view.reason === 'http' ? 'text-mcc-critical' : 'text-mcc-dim'
          }`}
        >
          <p>{failureMessage(view.reason, view.status)}</p>
          {view.reason === 'no-token' && (
            <p className="text-[13px] text-mcc-dim">
              You can still inspect a local debrief. To compare stored runs here, use the same console tab with a reachable gateway.
            </p>
          )}
          {/* N9: every failure is retryable — a server restart or a dropped
              connection is transient, and a panel with no way to try again
              turns a blip into a dead end. */}
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="od-control mt-1"
          >
            Retry
          </button>
        </div>
      )}

      {view.kind === 'ready' && view.entries.length === 0 && (
        view.total === 0 && view.skipped === 0 ? (
          <div data-testid="pilot-empty" className="evidence-note text-mcc-dim">
            No stored runs yet for this gateway identity. Finish a rehearsal and check its debrief
            for a stored run ID.
          </div>
        ) : (
          <div data-testid="pilot-unreadable" className="evidence-note text-mcc-caution">
            No readable stored runs were returned. This response does not confirm an empty history.
          </div>
        )
      )}

      {view.kind === 'ready' && view.entries.length > 0 && (
        <PilotTrajectory entries={view.entries} total={view.total} skipped={view.skipped} />
      )}
    </section>
  );
};

const PilotTrajectory: React.FC<{ entries: AarHistoryEntry[]; total: number | null; skipped: number }> = ({
  entries,
  total,
  skipped,
}) => {
  const headline = computeHeadline(entries);
  // Figures cover only the readable rows in one response. If any were skipped,
  // the surviving rows are not necessarily the newest runs.
  let scope: string | null = null;
  if (total === null) {
    scope = `${entries.length} stored runs from this page; the store did not report how many exist in total.`;
  } else if (total > entries.length) {
    scope = `${skipped === 0 ? 'the newest ' : ''}${entries.length} of ${total} stored runs — one page, not the whole trajectory.`;
  } else if (skipped > 0) {
    scope = `${entries.length} readable stored runs from this page.`;
  }
  return (
    <>
      {scope !== null && (
        <p data-testid="pilot-scope" className="evidence-note text-[13px] text-mcc-caution">
          Scope: the figures and table below cover {scope}
          {skipped > 0 && (skipped === 1 ? ' 1 unreadable entry was omitted.' : ` ${skipped} unreadable entries were omitted.`)}
        </p>
      )}
      <dl className="evidence-metrics">
        {headline.firstStoredRun !== null && (
          <div>
            <dt>First stored run</dt>
            <dd data-testid="pilot-first-run" className="evidence-value text-lg text-mcc-text">
              {headline.firstStoredRun}
            </dd>
          </div>
        )}
        {headline.bestScore !== null && (
          <div>
            <dt>Best score</dt>
            <dd data-testid="pilot-best-score" className="evidence-value text-lg text-mcc-text">
              {formatScore(headline.bestScore)}
            </dd>
          </div>
        )}
        {headline.meanDurationSeconds !== null && (
          <div>
            <dt>Mean duration</dt>
            <dd data-testid="pilot-mean-duration" className="evidence-value text-lg text-mcc-text">
              {formatSeconds(headline.meanDurationSeconds)} s
            </dd>
          </div>
        )}
      </dl>

      {headline.missing.length > 0 && (
        <p data-testid="pilot-missing" className="evidence-note text-[13px] text-mcc-dim">
          Not computable from the stored runs: {headline.missing.join('; ')}.
        </p>
      )}

      <section className="evidence-section space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h4 className="evidence-section-title">Run records</h4>
          <p className="text-[13px] text-mcc-dim md:hidden">Scroll across for references and IDs.</p>
        </div>
        <div className="max-w-full overflow-x-auto rounded-lg border border-mcc-line" tabIndex={0} role="region" aria-label="Stored run table">
          <table data-testid="pilot-table" className="w-full min-w-[42rem] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-mcc-line bg-mcc-panel2 text-mcc-dim">
                <th scope="col" className="px-3 py-2.5 font-semibold">Stored</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Scenario</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Status</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Score</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Duration</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Expert reference</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Stored id</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const score = finiteScore(entry.record);
                const duration = finiteDuration(entry.record);
                return (
                  <tr
                    key={entry.id}
                    data-testid={`pilot-row-${entry.id}`}
                    className="border-b border-mcc-line align-top last:border-b-0"
                  >
                    <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">{formatStoredAt(entry.storedAt)}</td>
                    <td className="px-3 py-2.5">{entry.record.scenarioTitle ?? 'untitled scenario'}</td>
                    <td className="px-3 py-2.5">{entry.record.status ?? 'status not recorded'}</td>
                    <td className="px-3 py-2.5">{score === null ? 'not recorded' : formatScore(score)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">{duration === null ? 'not recorded' : `${formatSeconds(duration)} s`}</td>
                    <td className="px-3 py-2.5">{baselineCell(entry.record)}</td>
                    <td className="max-w-[9rem] break-all px-3 py-2.5 font-mono text-xs text-mcc-dim">{entry.id}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
};

export default PilotReport;