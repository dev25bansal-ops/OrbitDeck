/**
 * Evidence bundle assembler (step 6 v1) — a single JSON document carrying the
 * RS256-signed AAR bundle verbatim plus the telemetry CSV verbatim, so a
 * reviewer receives both artefacts in one download.
 *
 * Envelope (schema `orbitdeck-evidence-bundle`, version 1):
 *   { schema, version, assembledAt, signedAar, telemetryCsv: { csv, rowCount },
 *     manifest: { signatureScope: 'signedAarOnly', artefacts: [...],
 *                 telemetryCsvBound: { maxTimeSec, rowsExcluded, truncated } } }
 *
 * Honesty constraints, by construction:
 *   - `signatureScope: 'signedAarOnly'` — the RS256 signature covers ONLY the
 *     signed AAR bundle inside; it does not cover the telemetry CSV or this
 *     envelope. The manifest says so rather than letting a reviewer assume the
 *     whole file is signed.
 *   - The CSV is embedded byte-for-byte as `buildTelemetryCsv` emitted it —
 *     NO metadata header is prepended, so the embedded document still satisfies
 *     the published G3 round-trip contract (telemetryExport.ts header): its
 *     first line is `TELEMETRY_CSV_HEADER` and `parseTelemetryCsv` accepts it
 *     with no special-casing.
 *   - There is deliberately NO `journalSnapshot` key yet: that artefact lands
 *     in a later step, and an envelope that names a snapshot it does not carry
 *     would overclaim. Its absence is pinned by test (`'journalSnapshot' in
 *     bundle === false`).
 *   - No zip container: a single JSON envelope needs no archive library.
 *   - `assembledAt` is INJECTED by the caller, never read from the clock here,
 *     so assembly is a pure function of its inputs and tests are deterministic.
 *   - The CSV is BOUNDED to the signed run. The telemetry buffers are live —
 *     frames keep arriving after scenario completion (the operator dwelling on
 *     the certificate), and a click-time snapshot still contains every one of
 *     them. `truncateTelemetryCsv` drops every row whose `time` exceeds the
 *     signed record's `endMissionTimeSec` — the MISSION-clock reading at
 *     completion, on the same clock the CSV `time` column is keyed by — and
 *     the manifest stamps the bound (`telemetryCsvBound`) so a reviewer can
 *     see exactly where the envelope's evidence ends and how many post-run
 *     rows were excluded. Rows are kept or dropped WHOLE: there is no
 *     interpolation across the cut, so a frame straddling the bound is either
 *     in or out and `rowsExcluded` discloses it either way. The bound is
 *     ADDITIVE (same envelope `version: 1`) — a v1 reader that ignores the
 *     manifest field still gets a well-formed envelope whose CSV has FEWER
 *     rows, never different rows.
 *   - The bound is UPPER-ONLY. Rows the buffers still hold from BEFORE the
 *     run also pass it (`time <= maxTimeSec`). Scenario selection and restart
 *     DO clear the 10 Hz ring (`handleSelectScenario` clears it via
 *     `ringBuffer.clear()`), so the previous run's frames normally cannot
 *     survive into a new run's CSV; the residual pre-run exposure is only
 *     what predates the first selection (the boot free-run before any
 *     scenario is picked) and frames arriving via the follower mirror path
 *     (`onMirrorState` ingest, which applies no scenario-change clear).
 *     `buildTelemetryCsv` picks ONE source by span
 *     (`pickTelemetryCsvSource`) — no run filter — so this assembler cannot
 *     exclude pre-run rows; the manifest stamps only the upper bound it
 *     applied (see the `truncateTelemetryCsv` doc).
 */
import { TELEMETRY_CSV_HEADER } from './telemetryExport';
import type { SignedAarBundle } from './aarPersist';

/** One manifest entry: which artefact this envelope carries, and its provenance. */
export interface EvidenceBundleArtefact {
  /** Envelope-relative location of the artefact, e.g. `signedAar`. */
  path: string;
  /** What the artefact is. */
  kind: string;
  /** Whether the RS256 signature covers this artefact. */
  signed: boolean;
}

/** The (upper) bound applied to the telemetry CSV — see the header's
 *  UPPER-ONLY disclosure: rows with `time <= maxTimeSec` survive; there is no
 *  lower bound, so pre-run rows that still satisfy it are kept too. */
export interface TelemetryCsvBound {
  /**
   * Rows with `time <= maxTimeSec` (the signed record's `endMissionTimeSec`,
   * a mission-clock reading) are kept. This is an UPPER bound only: no
   * lower-bound filter exists here, so rows from before the run that the
   * buffers still hold (pre-run frames satisfy `time <= maxTimeSec`) survive
   * as well — run-scoping is the caller's source selection (ring cleared at
   * scenario selection), not enforced by this bound. `null` when no bound was
   * applied (unbounded assembler call, or a record whose end-of-run mission
   * time is absent/non-finite — e.g. a campaign record, which carries no
   * stamp) — stated, never implied. NEVER `durationSeconds`: that is a
   * per-scenario wall-clock elapsed on a different clock (different origin
   * and rate), and bounding mission-keyed rows by it drops the signed run's
   * own tail.
   */
  maxTimeSec: number | null;
  /** Post-run rows dropped by the bound (dwell frames after completion). */
  rowsExcluded: number;
  /** Whether any row was actually dropped. */
  truncated: boolean;
}

/** The v1 evidence-bundle envelope. JSON-serialisable end to end. */
export interface EvidenceBundle {
  schema: 'orbitdeck-evidence-bundle';
  version: 1;
  assembledAt: string;
  signedAar: SignedAarBundle;
  telemetryCsv: { csv: string; rowCount: number };
  manifest: {
    signatureScope: 'signedAarOnly';
    artefacts: EvidenceBundleArtefact[];
    telemetryCsvBound: TelemetryCsvBound;
  };
  // NOTE: no `journalSnapshot` key — omitted until that step lands (see header).
}

export interface AssembleEvidenceBundleInput {
  signedAar: SignedAarBundle;
  telemetryCsv: string;
  assembledAtISO: string;
  /**
   * Bound the CSV above at the signed run's end: rows with
   * `time > maxTelemetryTimeSec` are dropped (whole rows — no interpolation
   * across the cut) and the bound is stamped in the manifest. Upper-only:
   * rows with `time <= maxTelemetryTimeSec` all survive, including any
   * pre-run rows the buffers still hold — no lower bound is applied here;
   * run-scoping is the caller's source selection, not this bound. The
   * caller passes the signed record's `endMissionTimeSec` — mission-clock
   * seconds at completion, the SAME clock the CSV `time` column is keyed by
   * (`missionTimeSeconds` at ring/history ingest). The wall-clock
   * `durationSeconds` must NEVER be passed here: the two clocks differ in
   * origin (mission clock starts at engine construction/model-swap and is
   * never reset by scenario selection; the duration counts from scenario
   * start) and in rate (physics dt vs wall time), so a duration bound
   * silently amputates the run it claims to keep.
   * OMITTED ⇒ unbounded (every row kept, `rowsExcluded: 0`) — the honest
   * default for a raw assembler call and for records that carry no stamp
   * (campaign path); the certificate modal passes the stamp when present.
   */
  maxTelemetryTimeSec?: number;
}

/**
 * Data rows in a CSV document: every line after the header line. Both buffers
 * empty ⇒ header-only ⇒ 0. Rows are counted, not parsed — skipped rows (a
 * non-finite time) never reach the document, so line count is exact.
 */
function countCsvDataRows(csv: string): number {
  const body = csv.startsWith(TELEMETRY_CSV_HEADER)
    ? csv.slice(TELEMETRY_CSV_HEADER.length)
    : csv;
  if (body === '') return 0;
  return body.split('\n').filter((line) => line !== '').length;
}

/**
 * Bound a telemetry CSV document to `time <= maxTimeSec`, dropping whole rows
 * past the bound and counting them. The header line is always kept verbatim;
 * rows are kept byte-for-byte (never re-serialised), so the surviving document
 * still satisfies the G3 round-trip contract — a truncated document is the
 * untruncated one with a tail removed. This is an UPPER bound only: rows
 * from before the run (the boot free-run before the first scenario
 * selection, or frames arriving via the follower mirror path) pass
 * `time <= maxTimeSec` and survive — scenario selection and restart clear
 * the ring (`handleSelectScenario`, `ringBuffer.clear()`), so a selected
 * run's CSV normally carries none of the previous run's frames. Excluding
 * the residual pre-run rows needs run-scoped source selection upstream,
 * which `buildTelemetryCsv` does not do. A row
 * whose `time` cell does not parse as a finite number cannot be placed
 * against the bound and is dropped (and counted): `buildTelemetryCsv` never
 * emits such a row, so this is defensive. With no finite bound the document
 * passes through unchanged.
 */
export function truncateTelemetryCsv(
  csv: string,
  maxTimeSec: number | undefined,
): { csv: string; rowsExcluded: number } {
  if (maxTimeSec === undefined || !Number.isFinite(maxTimeSec)) {
    return { csv, rowsExcluded: 0 };
  }
  const lines = csv.split('\n');
  // buildTelemetryCsv ends every row (and the header) with '\n', so the split
  // ends in a trailing '' — preserve the document's exact line terminator by
  // rejoining the survivors the same way.
  const kept: string[] = [];
  let rowsExcluded = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0) {
      kept.push(line); // header, always verbatim
      continue;
    }
    if (line === '') continue; // trailing terminator artefact, not a row
    const comma = line.indexOf(',');
    const timeSec = Number(comma === -1 ? line : line.slice(0, comma));
    if (Number.isFinite(timeSec) && timeSec <= maxTimeSec) {
      kept.push(line);
    } else {
      rowsExcluded += 1;
    }
  }
  let bounded = kept.join('\n');
  if (csv.endsWith('\n') && !bounded.endsWith('\n')) bounded += '\n';
  return { csv: bounded, rowsExcluded };
}

/** Pure assembler: same inputs ⇒ same bundle. No clock, no DOM, no I/O. */
export function assembleEvidenceBundle(input: AssembleEvidenceBundleInput): EvidenceBundle {
  const { signedAar, telemetryCsv, assembledAtISO, maxTelemetryTimeSec } = input;
  const bounded = truncateTelemetryCsv(telemetryCsv, maxTelemetryTimeSec);
  return {
    schema: 'orbitdeck-evidence-bundle',
    version: 1,
    assembledAt: assembledAtISO,
    signedAar,
    telemetryCsv: {
      csv: bounded.csv,
      rowCount: countCsvDataRows(bounded.csv),
    },
    manifest: {
      signatureScope: 'signedAarOnly',
      artefacts: [
        { path: 'signedAar', kind: 'signed-aar-bundle', signed: true },
        { path: 'telemetryCsv.csv', kind: 'telemetry-csv', signed: false },
      ],
      telemetryCsvBound: {
        // `null`, never Infinity: JSON.stringify(Infinity) is `null` anyway,
        // and an honest unbounded stamp says so in the type, not by accident.
        maxTimeSec:
          maxTelemetryTimeSec !== undefined && Number.isFinite(maxTelemetryTimeSec)
            ? maxTelemetryTimeSec
            : null,
        rowsExcluded: bounded.rowsExcluded,
        truncated: bounded.rowsExcluded > 0,
      },
    },
  };
}

/**
 * Trigger the browser download of the assembled bundle as
 * `${certNumber}.evidence.json`. Follows the codebase blob-download idiom
 * (`telemetryExport.ts`): build the blob, hand the URL to a transient anchor,
 * and revoke DEFERRED by 2000 ms. Revoking synchronously after `click()` races
 * browsers that start the actual download asynchronously — the download is
 * silently cancelled while the caller has already toasted success. The defer
 * lets the browser pick the URL up first on every engine.
 */
export function downloadEvidenceBundle(bundle: EvidenceBundle, certNumber: string): void {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${certNumber}.evidence.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
