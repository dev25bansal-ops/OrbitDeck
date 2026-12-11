import './evidence-report.css';
import React, { useRef, useState } from 'react';
import {
  Award, Download, X, Printer, ShieldCheck
} from 'lucide-react';
import type { jsPDF } from 'jspdf';
import { AARRecord } from '../../types/satellite';
import { showToast } from '../../utils/toast';
import { twinStore } from '../../state/twinStore';
import { exportSignedAar } from '../../services/aarPersist';
import { buildTelemetryCsv } from '../../services/telemetryExport';
import { assembleEvidenceBundle, downloadEvidenceBundle } from '../../services/evidenceBundle';

interface QualificationCertificateModalProps {
  record: AARRecord;
  operatorName?: string;
  onClose: () => void;
}

// W59: the canonical hash INPUT and the real SHA-256 digest moved verbatim to the
// sibling `certificateHash.ts` — neither touches React, and their presence here made
// every edit of this modal a Fast Refresh full reload (`react/only-export-components`).
// They were also re-exported here at first, which re-triggers that rule rather than
// silencing it; `tests/unit/certificateHash.test.ts` imports from the sibling directly.
// The contract is unchanged: the canonical input comes from the SAME shared
// `@shared/aarCanonicalization` implementation the server uses, and the digest returns
// null when WebCrypto is unavailable — it never fabricates a hash.
import { buildCertificateHashInput, computeCertificateHash, sanitizePdfName } from './certificateHash';
// W59 (ISS-14): the shared basis qualifier, so this certificate and the AAR debrief
// panel cannot describe the same planning estimate differently.
import { baselineQualifier } from './aarEvaluatorObservations';
import { DialogShell } from '../layout/ModalChrome';

export const QualificationCertificateModal: React.FC<QualificationCertificateModalProps> = ({
  record,
  operatorName = 'Unnamed rehearsal participant',
  onClose,
}) => {
  // I12 fix: Date.now in render is impure — move to lazy initializer + memoize formatted date.
  // Prefer the number minted at completion (record.certNumber), so the PDF, the stored
  // record and the signed export all hash the SAME bytes; only a legacy record without
  // one mints a display number here, exactly as before.
  const [certNumber] = useState(() => record.certNumber ?? `OD-CERT-${Date.now().toString().slice(-6)}-TN26`);
  // FEAT-4: verification hash is a real SHA-256 over the canonical record JSON. Starts as
  // null (rendered "unavailable") until the async digest resolves — never a fabricated value.
  const [verificationHash, setVerificationHash] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  // Separate busy state: the evidence bundle re-requests the signed bundle and
  // then assembles/downloads, so it must not light up (or be disabled by) the
  // signed-export control's `signing` flag.
  const [bundling, setBundling] = useState(false);
  // LOW (re-review): the busy guards above read React STATE, which only updates
  // on re-render — `exportEvidenceBundle` runs a synchronous CSV build before
  // `setBundling(true)`, so a second click landing in that window (queued
  // click, held-Enter auto-repeat, programmatic dispatch) re-enters and issues
  // a second `exportSignedAar`. This ref is the synchronous latch both export
  // handlers set at entry and clear in `finally` (the `busyStepsRef` idiom,
  // FDIRChecklistPanel); the state above stays the RENDERED busy surface.
  const exportBusyRef = useRef(false);
  const issueDate = React.useMemo(() => new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }), []);
  /**
   * W59 (NAN-3): the mean of the subsystem integrity readings, plus whether it can be
   * shown at all.
   *
   * NAN-1 previously kept this mean over the finite readings and fell back to `0` when
   * none survived, justified in a comment as "a number the operator can read as nothing
   * was reported". It is not readable that way. `0.0%` on a signed qualification
   * certificate is indistinguishable from "every subsystem on the vehicle was measured
   * and every one of them came back destroyed", which is the exact false precision this
   * folder's honesty work exists to remove — and it is worse here than on the debrief
   * panel, because this figure is baked into the PDF that the operator downloads, prints
   * and keeps.
   *
   * So the absent measurement is rendered as `—` with an explicit note saying at least
   * one subsystem reported nothing usable. It is never clamped, and never invented from
   * an absent reading. `pct === null` means "there is no honest number to print"; `partial`
   * means the mean covers a strict subset of the subsystems and the operator is told so
   * rather than left to assume all four were read.
   *
   * `record.subsystemIntegrityPcts` is required by the type and every producer in the
   * repo sets it, but it is read here exactly as the sibling AfterActionReviewModal
   * reads it — through a guard — because `Object.values(undefined)` throws and takes the
   * whole certificate with it. The two modals must not disagree about whether the field
   * is optional.
   */
  const integrity = React.useMemo(() => {
    const values = Object.values(record.subsystemIntegrityPcts ?? {});
    const finite = values.filter((value) => Number.isFinite(value));
    if (finite.length === 0) {
      return { pct: null as number | null, partial: true, count: 0, total: values.length };
    }
    return {
      pct: finite.reduce((sum, value) => sum + value, 0) / finite.length,
      partial: finite.length < values.length,
      count: finite.length,
      total: values.length,
    };
  }, [record]);

  /**
   * The integrity figure as it appears on the page AND in the PDF — one string, one
   * source, so the artifact cannot disagree with the screen about what was measured.
   */
  const integrityText = integrity.pct === null ? '—' : `${integrity.pct.toFixed(1)}%`;

  /**
   * The absence note, when there is one. `null` when every subsystem reported, so the
   * "no reading" line cannot appear on a fully readable record — a warning shown
   * unconditionally is its own kind of dishonesty.
   *
   * Both arms name the gap in the SAME words the sibling debrief panel uses
   * (AfterActionReviewModal, W59/NAN-2: "reported no usable reading"), because the two
   * modals render the same record field and an operator comparing them must not find two
   * different stories about the same measurement.
   */
  const integrityNote = integrity.partial
    ? (integrity.pct === null
        ? 'At least one subsystem reported no usable reading this session; this figure is shown as "—" and is NOT zero.'
        : `Mean of the ${integrity.count} of ${integrity.total} subsystems that reported a reading; the rest reported no usable reading this session and are not included.`)
    : null;

  /**
   * W59 (NAN-4): the score, reaction and recovery figures, as operator-readable strings.
   *
   * The three quantitative cells rendered `record.score` / `reactionTimeSeconds` /
   * `durationSeconds` directly, in the JSX and again in the PDF cell grid. On a record
   * carrying a non-finite field that printed the literal string `NaN / 100` — on the page,
   * in the downloaded PDF and on the printout, on the artifact an operator keeps as
   * evidence. This is NAN-1's exact defect on the fields NAN-1 did not reach; the integrity
   * figure was hardened three times in this folder while these three cells sat unexamined.
   *
   * `NaN / 100` is not merely ugly: on a signed record it is the one number an operator
   * cannot interpret, and it invites a reading of "the score was deliberately obscured".
   * A non-finite value is an ABSENT reading, so it is rendered `—` and flagged, on exactly
   * the contract the sibling panel already applies to its own figures (`fmtSeconds` /
   * `fmtPct` in AfterActionReviewModal).
   */
  const scoreText = Number.isFinite(record.score) ? String(record.score) : '—';
  const reactionText = Number.isFinite(record.reactionTimeSeconds) ? `${record.reactionTimeSeconds}s` : '—';
  const recoveryText = Number.isFinite(record.durationSeconds) ? `${record.durationSeconds}s` : '—';

  /**
   * Which of the three figures is missing, in the operator's terms. `null` on a fully
   * readable record — a note that appears unconditionally is its own kind of dishonesty.
   */
  const unreadableFigures: string[] = [
    Number.isFinite(record.score) ? null : 'score',
    Number.isFinite(record.reactionTimeSeconds) ? null : 'reaction time',
    Number.isFinite(record.durationSeconds) ? null : 'total recovery time',
  ].filter((name): name is string => name !== null);

  const figuresNote = unreadableFigures.length
    ? `No usable reading for the ${unreadableFigures.join(', ')} this session; shown as "—" rather than as a number.`
    : null;

  /**
   * FEAT-4 / W59 (HASH-1): resolve the certificate digest, or `null` if it cannot be computed.
   *
   * W59 (HASH-1): `buildCertificateHashInput` THROWS by deliberate fail-closed design on a
   * non-finite field ("a sentinel could itself collide with a legitimate value, whereas a
   * throw is fail-closed and cannot be signed over"). This effect used to be written as
   *
   *   computeCertificateHash(buildCertificateHashInput(record, certNumber)).then(...).catch(...)
   *
   * which is only safe if the FIRST call cannot throw — but it can, and it does so
   * SYNCHRONOUSLY: the argument is evaluated before `computeCertificateHash` is entered, so
   * no promise is ever created, `.catch()` attaches to nothing, and the exception escapes
   * React's effect. Measured on `record({ score: NaN })`: the throw came out of `render()`
   * itself and the certificate never mounted.
   *
   * The failure mode is the worst one available on this surface. A NaN score is what a run
   * that went badly produces (`campaignOrchestrator.ts` coerces caller metrics at the
   * boundary precisely because arithmetic on a non-finite input yields a number that is
   * merely wrong), and an un-signable record is exactly the case the "unavailable" state
   * and the Print refusal already exist to handle. An operator holding the certificate for
   * a failed run would get no certificate at all, and an unhandled exception instead of the
   * explanation.
   *
   * So the canonicalisation now happens INSIDE an async function, where a throw becomes a
   * rejected promise and lands in the same `setVerificationHash(null)` path as a missing
   * WebCrypto. `null` still means exactly what it always meant: no digest, never a
   * fabricated one, and Print refuses while it holds.
   */
  React.useEffect(() => {
    let cancelled = false;
    const resolveDigest = async (): Promise<string | null> => {
      // Inside the async function: a throw here REJECTS this promise rather than
      // propagating synchronously past the `.catch` below.
      const canonicalInput = buildCertificateHashInput(record, certNumber);
      return computeCertificateHash(canonicalInput);
    };
    resolveDigest()
      .then((hash) => { if (!cancelled) setVerificationHash(hash); })
      .catch(() => { if (!cancelled) setVerificationHash(null); });
    return () => { cancelled = true; };
  }, [record, certNumber]);

  // W59: the PDF is built by ONE function and reused for both exports, so "Print" and
  // "Export PDF" cannot drift into producing two different certificates. `doc.text()` is
  // the only writer, which is what makes the printed artifact testable at all.
  // jsPDF is dynamically imported on first use: it is ~400 KB and only reached from
  // the Export/Print handlers, so it lands in its own lazy chunk instead of riding
  // this modal's chunk (which previously statically imported it).
  const buildCertificatePdf = async (): Promise<jsPDF> => {
    // FEAT-4: real text-based PDF via jsPDF. Previously this downloaded an HTML blob
    // masquerading as a certificate export. All rendered values come from the record.
    const { jsPDF: JsPdfConstructor } = await import('jspdf');
    const doc = new JsPdfConstructor({ unit: 'pt', format: 'a4' });
    const centerX = doc.internal.pageSize.getWidth() / 2;
    let y = 84;
    const centeredLine = (text: string, size: number, style: 'normal' | 'bold', gap: number) => {
      doc.setFont('helvetica', style);
      doc.setFontSize(size);
      doc.text(text, centerX, y, { align: 'center' });
      y += gap;
    };

    centeredLine('ORBITDECK SIMULATOR TRAINING RECORD', 10, 'bold', 14);
    if (record.isSynthetic) {
      centeredLine('SYNTHETIC — DEMO RUN — NOT A QUALIFICATION', 14, 'bold', 22);
    }
    centeredLine('Certificate of FDIR Operational Competency', 20, 'bold', 28);
    centeredLine('Automated evaluation - not an external accreditation.', 11, 'normal', 22);
    centeredLine(sanitizePdfName(operatorName), 15, 'bold', 22);
    centeredLine('Recorded for the simulated exercise', 11, 'normal', 22);
    centeredLine(record.scenarioTitle, 13, 'bold', 30);

    const cells: Array<[string, string]> = [
      ['SCORE', `${scoreText} / 100`],
      ['REACTION TIME', reactionText],
      ['RECOVERY TIME', recoveryText],
      ['INTEGRITY', integrityText],
    ];
    const cellWidth = 120;
    const gridX = centerX - (cellWidth * 4 + 12 * 3) / 2;
    cells.forEach(([label, value], index) => {
      const x = gridX + index * (cellWidth + 12);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(label, x, y);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(14);
      doc.text(value, x, y + 20);
    });
    y += 56;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const footerLines = [
      `Certificate ID: ${certNumber}`,
      `Issued: ${issueDate}`,
      `Scenario ID: ${record.scenarioId}`,
      `Result: ${record.status}`,
      ...(record.isSynthetic ? ['SYNTHETIC — DEMO RUN — NOT A QUALIFICATION'] : []),
      `Telemetry frames: ${record.telemetryLogCount}`,
      // W59 (NAN-3): the absence note rides into the artifact too. A PDF that shows "—"
      // in the INTEGRITY cell with no explanation is the same false precision as the
      // invented 0.0% it replaced — the reader cannot tell "absent" from "not computed".
      ...(integrityNote ? [integrityNote] : []),
      // W59 (NAN-4): same for the score/reaction/recovery cells — the artifact the operator
      // keeps must carry the same "this was not measured" statement the page does.
      ...(figuresNote ? [figuresNote] : []),
      'Evaluator: Automated evaluation (OrbitDeck)',
      verificationHash ? `Verification Hash: SHA-256 ${verificationHash}` : 'Verification Hash: unavailable',
    ];
    footerLines.forEach((text) => {
      doc.text(text, centerX, y, { align: 'center' });
      y += 13;
    });

    return doc;
  };

  const exportCertificate = async () => {
    if (record.isSynthetic) {
      showToast(
        'Cannot export: this is a synthetic demo run, not a qualification record.',
        'error',
      );
      return;
    }
    // FEAT-5/W59: `doc.save()` is the one call here that can throw for reasons outside this
    // component (a blocked download, a popup blocker, a full disk). Unguarded, that threw out
    // of the onClick handler — an unhandled error, no artifact, and no message, so the
    // operator would retry blindly. Fail visibly instead.
    try {
      (await buildCertificatePdf()).save(`${certNumber}.pdf`);
      showToast(`Qualification record ${certNumber} downloaded as PDF.`, 'success');
    } catch (err) {
      showToast(
        `Certificate ${certNumber} could not be written: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  };

  /**
   * Signed export — the artefact a review board verifies.
   *
   * The server has issued RS256-signed bundles for a while
   * (`POST /api/aar/:id/export-signed`) and verified them publicly
   * (`GET /api/aar/verify-signed`, no account needed), but nothing in the
   * client ever requested one: the exported PDF carried a client-computed
   * hash printed on a page, which a reviewer could not check against the
   * deployment. This button closes that gap — and refuses in the two cases
   * where a signature would be a lie: a synthetic demo run has no stored
   * record, and a record that was never persisted has nothing to sign.
   */
  const exportSignedCertificate = async () => {
    // Finding 4 (concurrent downloads): the two export handlers share ONE busy
    // surface. `disabled` on the buttons hides most double-clicks, but a click
    // already queued before the re-render (or a programmatic dispatch) can
    // still enter — refuse synchronously before any gate or request. The ref
    // latch is load-bearing here: React state lags a synchronous re-entry by
    // one render, the ref does not.
    if (exportBusyRef.current || signing || bundling) return;
    if (record.isSynthetic) {
      showToast('Cannot sign: this is a synthetic demo run, not a qualification record.', 'error');
      return;
    }
    const persist = twinStore.getLastAarPersist();
    if (!persist || !persist.ok) {
      showToast(
        persist && persist.reason === 'no-token'
          ? 'Cannot sign: this deployment has no gateway session, so the record was never stored — the hash on this certificate is computed locally only.'
          : 'Cannot sign: the after-action record was not stored on the server, so there is nothing to sign.',
        'warning',
      );
      return;
    }
    exportBusyRef.current = true;
    setSigning(true);
    try {
      // The cert number goes to the server so the SIGNED hash covers the same
      // display number this PDF prints — the server recomputes the canonical
      // hash with it, and verify runs over exactly what is on the page.
      const result = await exportSignedAar(persist.id, { certNumber });
      if (!result.ok) {
        showToast(
          result.reason === 'no-keys'
            ? 'Cannot sign: this deployment has no RSA key pair, so it cannot issue a publicly verifiable signature.'
            : result.reason === 'not-found'
              ? 'Cannot sign: the stored record could not be found for this seat.'
              : 'The signed bundle could not be issued. Nothing was downloaded.',
          'error',
        );
        return;
      }
      const blob = new Blob([JSON.stringify(result.bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `${certNumber}.signed.json`;
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      showToast(`Signed bundle downloaded. A reviewer verifies it at GET ${result.bundle.verifyPath}`, 'success');
    } catch (err) {
      // Finding 4 (re-review): this handler used to be try/finally with NO
      // catch (its sibling `exportEvidenceBundle` already had one). A throw
      // from `exportSignedAar` itself, or from the blob/anchor download below
      // (URL.createObjectURL, link.click()), escaped as an unhandled
      // rejection — no artifact, no message, the operator none the wiser.
      // Mirror the sibling: fail VISIBLY with an error toast. The refusal
      // toasts above (`!result.ok`) are untouched; this covers only throws.
      showToast(
        `Signed bundle ${certNumber} could not be written: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    } finally {
      exportBusyRef.current = false;
      setSigning(false);
    }
  };

  /**
   * Evidence bundle (step 6 v1) — the signed bundle plus the telemetry CSV in
   * one JSON envelope (`${certNumber}.evidence.json`).
   *
   * The refusal gates are deliberately IDENTICAL to `exportSignedCertificate`
   * above — same synthetic refusal, same unpersisted-record refusal, same
   * no-keys message — because the bundle's only signed content IS that signed
   * bundle: a bundle assembled around an unsigned or absent signature would
   * look like proof it is not. The telemetry CSV rides along unsigned, and
   * the envelope's manifest says so (`signatureScope: 'signedAarOnly'`); the
   * footer note names the same scope.
   */
  const exportEvidenceBundle = async () => {
    // Finding 4: same shared busy surface as the signed export (see above) —
    // and the same synchronous ref latch, set the moment the gates pass and
    // BEFORE the synchronous CSV build below, so a re-entrant click in the
    // pre-render window cannot issue a second signed-export request.
    if (exportBusyRef.current || signing || bundling) return;
    if (record.isSynthetic) {
      showToast('Cannot sign: this is a synthetic demo run, not a qualification record.', 'error');
      return;
    }
    const persist = twinStore.getLastAarPersist();
    if (!persist || !persist.ok) {
      showToast(
        persist && persist.reason === 'no-token'
          ? 'Cannot sign: this deployment has no gateway session, so the record was never stored — the hash on this certificate is computed locally only.'
          : 'Cannot sign: the after-action record was not stored on the server, so there is nothing to sign.',
        'warning',
      );
      return;
    }
    // LOW (re-review): the busy latch must cover the synchronous CSV build
    // below WITHOUT outliving a throw from it. Previously the latch was set
    // BEFORE that build but outside any try, so a throwing `buildTelemetryCsv`
    // left `exportBusyRef` true forever — both export buttons then refused
    // every later click silently (the guard at entry returns with no toast).
    // The build now sits inside the try whose finally clears the latch, and
    // the catch toasts the failure, so a throw costs one visible error, not
    // the whole surface. The synchronous snapshot-at-click semantics are
    // unchanged: the build still runs before the first await, in the same
    // synchronous turn as the latch set (Finding 1 above).
    exportBusyRef.current = true;
    setBundling(true);
    try {
      // Finding 1 (HIGH): snapshot the telemetry CSV SYNCHRONOUSLY at click
      // time, immediately after the refusal gates and BEFORE any await. The
      // buffers are live: frames keep arriving while `exportSignedAar` is in
      // flight, the ring evicts the earliest frames once it wraps (~60 s of
      // dwell), and a modal closed mid-request leaves an orphaned
      // continuation that would otherwise download a CSV mixed from a later
      // run. Building after the await embedded post-completion frames as the
      // signed run's evidence. The context captured here (persist id + AAR
      // generation) is re-checked after the await below.
      //
      // MEDIUM (re-review): the click-time snapshot is still not bounded to
      // the SIGNED RUN — the operator dwells on this certificate after
      // completion and the ring keeps ingesting (push is unconditional,
      // twinStore ingest), so the snapshot carries every post-completion
      // dwell frame as "the signed run's evidence", rowCount contradicting
      // the record's telemetryLogCount, and past ~60 s of dwell the head of
      // the run itself is evicted. Ingest is out of this handler's reach, so
      // the bound is applied here instead: the assembler truncates rows past
      // the record's end-of-run MISSION time and stamps the bound in the
      // manifest (`telemetryCsvBound`) — see evidenceBundle.ts. The bound is
      // the record's `endMissionTimeSec`, NEVER `durationSeconds`: the CSV
      // `time` column is keyed by the mission clock (`missionTimeSeconds`),
      // while `durationSeconds` is a per-scenario WALL-clock elapsed on a
      // different clock with a different origin (the mission clock is never
      // reset by scenario selection) — bounding by duration dropped the
      // signed run's own tail, or the whole run after a prior scenario.
      const telemetryCsv = buildTelemetryCsv(twinStore.ringBuffer, twinStore.getHistory());
      const assembledAtISO = new Date().toISOString();
      const generationAtClick = twinStore.getAarGeneration();
      const persistIdAtClick = persist.id;
      const result = await exportSignedAar(persist.id, { certNumber });
      // A refusal OUTRANKS the context-change abort below: the operator must
      // always learn WHY nothing was downloaded (no-keys / not-found / http),
      // never watch a real refusal swallowed by a stale-run abort. (Was:
      // abort checked first, silent — a no-keys deployment during a context
      // change produced no toast at all.)
      if (!result.ok) {
        showToast(
          result.reason === 'no-keys'
            ? 'Cannot sign: this deployment has no RSA key pair, so it cannot issue a publicly verifiable signature.'
            : result.reason === 'not-found'
              ? 'Cannot sign: the stored record could not be found for this seat.'
              : 'The signed bundle could not be issued. Nothing was downloaded.',
          'error',
        );
        return;
      }
      // Finding 1, second half: if the run context changed while the request
      // was in flight (modal closed and a new run completed — the AAR
      // generation bumped and/or a new persist replaced this one), the signed
      // bundle and the click-time CSV no longer describe the same run. Abort
      // rather than download a mixed envelope — but VISIBLY (MEDIUM re-review:
      // this abort used to return silently while every sibling path toasted,
      // leaving the operator to conclude the button was broken). (Where the
      // store exposes no generation getter, `undefined === undefined` and this
      // check is inert — the click-time snapshot above is the load-bearing fix.)
      const persistNow = twinStore.getLastAarPersist();
      if (
        twinStore.getAarGeneration() !== generationAtClick ||
        !persistNow?.ok ||
        persistNow.id !== persistIdAtClick
      ) {
        showToast(
          'Evidence bundle not downloaded: the run changed while signing — click again.',
          'warning',
        );
        return;
      }
      const bundle = assembleEvidenceBundle({
        signedAar: result.bundle,
        telemetryCsv,
        assembledAtISO,
        // Bound to the signed run on the MISSION clock (see the MEDIUM note
        // above): rows past the end-of-run mission time are dwell frames,
        // not evidence. `record.endMissionTimeSec` is absent for campaign
        // records (the orchestrator never reads twin state, so it cannot
        // stamp a mission reading) and non-finite stamps are treated the
        // same: NO bound is applied and the manifest says so
        // (`maxTimeSec: null`) rather than substituting the wall-clock
        // `durationSeconds`, which is on the wrong clock and would amputate
        // the very run being bundled. Note the bound is upper-only: rows a
        // previous run left in the ring (scenario selection never clears
        // it) still pass — see evidenceBundle.ts.
        maxTelemetryTimeSec:
          record.endMissionTimeSec !== undefined && Number.isFinite(record.endMissionTimeSec)
            ? record.endMissionTimeSec
            : undefined,
      });
      downloadEvidenceBundle(bundle, certNumber);
      showToast(`Evidence bundle downloaded. A reviewer verifies it at GET ${result.bundle.verifyPath}`, 'success');
    } catch (err) {
      // Finding 3: mirror `exportCertificate` — a throw here (e.g. the download
      // trigger) must fail VISIBLY, not escape as an unhandled rejection with
      // the operator none the wiser. The refusal/success toasts above are
      // untouched; this only covers the path that previously had no handler.
      showToast(
        `Evidence bundle ${certNumber} could not be written: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    } finally {
      exportBusyRef.current = false;
      setBundling(false);
    }
  };

  // W59 (PRINT-1): the Print button used to call `window.print()` directly, which snapshots
  // the CURRENT DOM. The digest is an async WebCrypto call, so on a fast click — or on any
  // machine where WebCrypto is unavailable and never resolves — that snapshot printed
  // "Verification Hash: unavailable" on the one surface an operator keeps as evidence, with
  // no indication anything was missing. Build the same PDF the Export button builds (so the
  // printed page carries the real digest) and hand THAT to the print pipeline. When the
  // digest genuinely cannot be computed, refuse and say so: an unverifiable certificate must
  // not look like a certificate.
  const printCertificate = async () => {
    if (record.isSynthetic) {
      showToast(
        'Cannot print: this is a synthetic demo run, not a qualification certificate.',
        'error',
      );
      return;
    }
    if (!verificationHash) {
      showToast(
        'Cannot print: the SHA-256 verification hash is unavailable in this browser context, so this certificate cannot be verified.',
        'warning',
      );
      return;
    }
    try {
      (await buildCertificatePdf()).autoPrint();
    } catch (err) {
      showToast(
        `Certificate ${certNumber} could not be printed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  };

  return (
    <DialogShell size="md" className="certificate-print-root max-h-[92dvh] overflow-y-auto">
        <header className="od-dialog-header flex items-start justify-between gap-3 px-4 py-4 sm:px-7 print:hidden">
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <div className="evidence-kicker flex items-center gap-2"><Award className="size-4 shrink-0" aria-hidden="true" /> Training evidence</div>
            <h2 className="evidence-heading">Qualification record</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close qualification certificate" className="od-icon-button shrink-0">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="certificate-print-body evidence-paper mx-4 my-4 space-y-5 rounded-lg border border-brief-line bg-brief-sheet p-4 text-sm leading-relaxed text-brief-ink [overflow-wrap:anywhere] sm:mx-7 sm:my-6 sm:p-7">
          {/* Org Header */}
          <div className="space-y-1">
            <div className="text-[13px] font-semibold text-brief-mark">
              OrbitDeck · Simulator training record
            </div>
            <h1 className="text-xl font-semibold leading-tight sm:text-2xl">
              Certificate of FDIR Operational Competency
            </h1>
            <p className="text-sm text-brief-muted">
              {/* W59 (ISS-14): the old line read "Verified in accordance with
                  NASA NTRS 20100035175 & Space Flight Resource Management (SFRM)
                  Protocol". Nothing in this repo is verified in accordance with
                  anything, and that document is not a source of operator
                  decision-time figures — the citation lent borrowed authority to a
                  certificate that carries no such verification. The statement is now
                  the one thing that is actually true about this artifact: it is an
                  automated evaluation of the recorded run. */}
              Automated evaluation of the recorded training run — not an external accreditation.
            </p>
          </div>

          {/* Operator Name Banner */}
          <div className="space-y-1 border-y border-brief-line py-3">
            {record.isSynthetic && (
              <span role="alert" className="mb-2 inline-block rounded-md border border-amber-700 px-2 py-1 text-[13px] font-semibold text-amber-900">
                SYNTHETIC — DEMO RUN — NOT A QUALIFICATION
              </span>
            )}
            <p className="text-sm text-brief-muted">Rehearsal participant</p>
            <h2 className="text-lg font-semibold">
              {operatorName}
            </h2>
            <p className="text-sm text-brief-muted mt-0.5">
              These results apply only to this simulated exercise.
            </p>
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <p className="font-semibold text-brief-ink">Scenario: {record.scenarioTitle}</p>
              <p className="text-brief-muted">Result: <strong className="text-brief-ink">{record.status}</strong></p>
            </div>
          </div>

          <dl className="evidence-metrics">
            <div><dt>Evaluation score</dt><dd className="evidence-value text-lg">{scoreText} / 100</dd></div>
            <div><dt>Reaction time</dt><dd className="evidence-value text-lg">{reactionText}</dd></div>
            <div><dt>Total recovery</dt><dd className="evidence-value text-lg">{recoveryText}</dd></div>
            <div><dt>Subsystem integrity</dt><dd className="evidence-value text-lg">{integrityText}</dd></div>
          </dl>

          {/* W59 (NAN-3): stated explicitly, never left implicit — an operator reading
              the grid must be able to tell an absent reading from a subsystem that
              measured zero. Same wording contract as the sibling debrief panel (NAN-2),
              which had already been fixed for this exact record field. */}
          {integrityNote && (
            <p className="text-[13px] text-amber-900">{integrityNote}</p>
          )}
          {/* W59 (NAN-4): the same "this was not measured" statement for the score,
              reaction and recovery cells — see `figuresNote`. */}
          {figuresNote && (
            <p className="text-[13px] text-amber-900">{figuresNote}</p>
          )}

          {/* Verification Signatures & Digital Hashes */}
          <div className="flex flex-col justify-between gap-4 border-t border-brief-line pt-4 text-[13px] text-brief-muted sm:flex-row sm:items-end">
            <div className="min-w-0 space-y-1">
              <h3 className="text-sm font-semibold text-brief-ink">Verification details</h3>
              <div>Certificate ID: <strong className="evidence-value text-brief-ink">{certNumber}</strong></div>
              <div>Issued: <strong className="text-brief-ink">{issueDate}</strong></div>
              {/* FEAT-4: real SHA-256 over the canonical record JSON (WebCrypto); "unavailable"
                  when crypto.subtle is missing — never a fabricated hash like the old
                  "SHA256-{certNumber}" derived from a Date.now() slice. */}
              <div className="break-all">
                Verification Hash:{' '}
                <strong className="evidence-value text-brief-ink">
                  {verificationHash ? `SHA-256 ${verificationHash}` : 'unavailable'}
                </strong>
              </div>
              {/* W59 (ISS-14): this row previously read "Validation Benchmark: ESA OPSSAT-AD
                  Ground Truth" — asserting that this run was validated against ESA
                  ground truth, which nothing supports (no OPSSAT telemetry enters
                  the AAR path, and `OPSSAT_*` names elsewhere in the repo refer to a
                  separate live-streaming channel, not a benchmark for this score).
                  It now states the real provenance of the score AND the real basis of
                  its benchmark, which is the planning estimate the record carries. */}
              <div>
                Validation Basis:{' '}
                <strong className="font-semibold text-brief-ink">
                  {/* W59: `baselineQualifier` already opens with the words this line wants
                      ("planning estimate …" / "basis not stated …"), so prefixing a literal
                      "Planning estimate" duplicated the word — the line rendered "Planning
                      estimate planning estimate — not measured". `baselineQualifier` is the
                      single source of that wording (aarEvaluatorObservations.ts), and it
                      returns a parenthesised suffix meant to stand alone, so strip only the
                      outer parens here. The qualifier itself is unchanged: this certificate
                      still says, and must keep saying, that the baseline is an estimate. */}
                  {baselineQualifier(record.seniorBaselineComparison.basis).replace(/^\(|\)$/g, '')}
                </strong>
              </div>
            </div>

            <p className="max-w-40 border-s-2 border-brief-line ps-3">
              <strong className="block text-brief-ink">Automated Evaluation System</strong>
              OrbitDeck
            </p>
          </div>
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-mcc-line px-4 py-3 sm:px-7 print:hidden">
          <p className="max-w-[38ch] text-[13px] text-mcc-dim">Signed export and evidence bundle require a stored run and gateway signing keys. The bundle adds the telemetry CSV alongside the signed record; the signature covers the signed record only. The record hash is a separate browser check.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={printCertificate}
              aria-label="Print qualification certificate"
              className="print-hidden od-control"
            >
              <Printer className="size-4" aria-hidden="true" />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={exportCertificate}
              aria-label="Download qualification certificate"
              className="print-hidden od-control od-control-primary"
            >
              <Download className="size-4" aria-hidden="true" />
              <span>Export PDF</span>
            </button>
            <button
              type="button"
              onClick={exportSignedCertificate}
              disabled={signing || bundling}
              aria-label="Download RS256-signed verification bundle"
              className="print-hidden od-control"
            >
              <ShieldCheck className="size-4" aria-hidden="true" />
              <span>{signing ? 'Signing…' : 'Signed export'}</span>
            </button>
            <button
              type="button"
              onClick={exportEvidenceBundle}
              disabled={signing || bundling}
              aria-label="Download evidence bundle"
              className="print-hidden od-control"
            >
              <Download className="size-4" aria-hidden="true" />
              <span>{bundling ? 'Assembling…' : 'Download evidence bundle'}</span>
            </button>
          </div>
        </footer>
      </DialogShell>
  );
};
