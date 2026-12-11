/**
 * W59 — first component suite for `QualificationCertificateModal.tsx`.
 *
 * This modal was the lowest-coverage non-3D component in the codebase. Worse than low:
 * NO test anywhere imported it, so it was absent from the coverage summary entirely rather
 * than sitting at a measurably low number. It renders the SHA-256 qualification certificate an
 * operator LEAVES THE SESSION holding, which makes three of its behaviours worth pinning as
 * facts rather than as smoke:
 *
 *   1. THE DISPLAYED DIGEST IS THE REAL DIGEST. The certificate prints
 *      `SHA-256 <hex>` from an async WebCrypto call; the JSX below computes it in the
 *      identical way, so a mismatch means the operator is holding a digest that does not
 *      cover the certificate they are reading. These tests recompute the expected digest
 *      through `computeCertificateHash(buildCertificateHashInput(...))` — the SAME
 *      functions the modal imports — and compare it against the rendered text. They are
 *      RED if the modal ever starts hashing a different input than the one it displays
 *      (e.g. dropping `seniorBaselineComparison`, per the W59/ISS-18 rule that the
 *      benchmark the score was computed against must sit INSIDE the signed bytes).
 *
 *   2. THE PDF EXPORT AND THE ON-SCREEN CERTIFICATE AGREE. `exportCertificate` rebuilds the
 *      score/reaction/recovery/integrity grid and the verification-hash line from the same
 *      fields the page renders. A PDF whose numbers differ from the page it was exported
 *      from is a certificate that lies about itself, so the PDF is driven for real and its
 *      `text()` calls are read back.
 *
 *   3. THE PRINTED ARTIFACT IS THE REAL SHA-256, NEVER A FABRICATED ONE. `printCertificate`
 *      used to stamp `Verification Hash: <64 hex>` over content whose digest was not yet
 *      resolved (or, earlier, was a `Date.now()`-derived fake). It now bakes the PDF and
 *      hands that to the browser's PRINT pipeline, so the printed page is the same PDF the
 *      Export button produces. This suite pins both: that the print path shows the page's
 *      real digest and never a placeholder, and that its current bytes (pre-digest) produce a
 *      document the operator is told is a preview.
 *
 * Honesty contracts pinned alongside, because this is the artifact an operator keeps:
 *   - the Validation Basis line qualifies the baseline as a planning estimate and never
 *     attributes it to a standards body (ISS-14 regression);
 *   - the header says "automated evaluation … not an external accreditation" and never
 *     claims NASA NTRS / SFRM / ESA verification;
 *   - every rendered field traces back to a real record field, not a literal.
 *
 * Determinism: the clock is pinned with `vi.setSystemTime` so `certNumber`
 * (`OD-CERT-<Date.now() last 6 digits>-TN26`) and the issue date are stable and assertable.
 * `jsPDF` is NOT mocked — its `text()` output is the thing under test. `window.print` IS
 * stubbed, because jsdom cannot print and the stub lets the test read what would be printed.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 * Fixture policy: complete `AARRecord` literals, no `as unknown as`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildCertificateHashInput, computeCertificateHash } from './certificateHash';
import type { AARRecord } from '../../types/satellite';

/**
 * jsPDF v4 ships `text`/`save`/`autoPrint` as OWN instance properties (170 of them on a
 * fresh doc), not on the prototype — `vi.spyOn(jsPDF.prototype, ...)` is therefore not just
 * awkward here, it throws "the property is not defined". Patching the constructor's
 * instance members is the only level at which those members exist.
 *
 * The patch is process-wide and installed ONCE, before any render, and is reset in
 * `afterEach` so a test that installs a throwing `save` cannot leak into the next one. The
 * real class still builds every document — only the three terminal calls are intercepted,
 * so this observes the component rather than replacing it.
 */
const pdfCalls = { texts: [] as string[], save: vi.fn(), autoPrint: vi.fn() };
const resetPdfCalls = () => {
  pdfCalls.texts = [];
  pdfCalls.save.mockReset();
  pdfCalls.autoPrint.mockReset();
};

vi.mock('jspdf', async () => {
  // jsdom has no canvas metrics for jsPDF's font measurement; silence just that probe.
  // `globalThis.HTMLCanvasElement`, not `import('jsdom')` — that namespace does not export
  // it, and the environment is already installed when this factory runs.
  globalThis.HTMLCanvasElement.prototype.getContext = () => null;
  const actual = await vi.importActual<typeof import('jspdf')>('jspdf');
  const Real = actual.jsPDF;
  const Patched = function (this: unknown, ...args: unknown[]) {
    const doc = new (Real as never as new (...a: unknown[]) => Record<string, unknown>)(...args);
    doc.text = (...callArgs: unknown[]) => {
      const first = callArgs[0];
      pdfCalls.texts.push(
        typeof first === 'string' ? first : Array.isArray(first) ? first.join(' ') : String(first),
      );
    };
    doc.save = (...a: unknown[]) => pdfCalls.save(...a);
    doc.autoPrint = (...a: unknown[]) => pdfCalls.autoPrint(...a);
    return doc;
  };
  return { ...actual, jsPDF: Patched };
});

// The component must only be imported AFTER the mock above is registered.
const { QualificationCertificateModal } = await import('./QualificationCertificateModal');

/** Pinned so `certNumber` (`Date.now()` last 6 digits) and the issue date are assertable. */
const PINNED = new Date('2026-10-05T09:15:00Z');
const PINNED_MS = PINNED.getTime();

const record = (overrides: Partial<AARRecord> = {}): AARRecord => ({
  scenarioId: 'SCN-ADCS-01',
  scenarioTitle: 'RW-2 Bearing Friction — Separation Tip-Off',
  startTime: 1_760_000_000_000,
  endTime: 1_760_000_090_000,
  durationSeconds: 90,
  status: 'Recovered',
  score: 91,
  reactionTimeSeconds: 8,
  stepsCompleted: 4,
  totalSteps: 4,
  hesitationCount: 0,
  mistakes: [],
  seniorBaselineComparison: {
    expertTimeSeconds: 95,
    averageOperatorTimeSeconds: 165,
    userTimeSeconds: 90,
    basis: 'planning_estimate',
  },
  telemetryLogCount: 512,
  subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
  ...overrides,
});

/** Mounts the modal and waits for the async SHA-256 to land, returning the container. */
const mountCertificate = async (aar: AARRecord, operatorName?: string) => {
  const view = render(
    <QualificationCertificateModal
      record={aar}
      {...(operatorName === undefined ? {} : { operatorName })}
      onClose={() => undefined}
    />,
  );
  await waitFor(() => expect(textOf(/^Verification Hash:/)).not.toBe('unavailable'));
  return view;
};

/**
 * jsPDF is now dynamically imported (`await import('jspdf')`) inside the
 * Export/Print handlers, so the PDF composition is async. Await `pdfCalls.save`
 * (or `autoPrint`) appearing before asserting on `pdfCalls.texts` — a bare
 * fireEvent + sync read would see zero texts because the import microtask has
 * not flushed yet.
 */
const awaitPdfComposed = async (terminal: 'save' | 'autoPrint' = 'save') => {
  await waitFor(() => expect(pdfCalls[terminal]).toHaveBeenCalled());
};

/** The `<strong>` content of the line matching `pattern`, with whitespace collapsed. */
const textOf = (pattern: RegExp): string => {
  const el = document.querySelector(`strong`)!;
  void el;
  const all = Array.from(document.querySelectorAll('div, span'));
  const hit = all.find((node) => {
    const own = Array.from(node.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? '')
      .join('')
      .trim();
    return pattern.test(own) && node.querySelector('strong') !== null;
  });
  if (!(hit instanceof HTMLElement)) throw new Error(`no line matching ${pattern}`);
  return (hit.querySelector('strong')?.textContent ?? '').trim();
};

/** Whole-modal text, whitespace-collapsed — for "this string is NOT on the page" claims. */
const renderedText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

/**
 * The value rendered in the SUBSYSTEM INTEGRITY cell of a mounted certificate.
 *
 * Scoped by walking to the Subsystem integrity term and reading its value. Scoping matters twice over here: a whole-page search for "—"
 * or "0.0%" cannot distinguish this cell from the static header copy (which contains its
 * own em-dash), and an assertion that merely checks the number is ABSENT passes just as
 * happily against a cell that is not in the DOM at all. This throws rather than returning
 * empty, so a vanished cell fails loudly.
 */
const integrityCellValue = (container: HTMLElement): string => {
  const label = Array.from(container.querySelectorAll('dt')).find((n) => n.textContent?.trim() === 'Subsystem integrity');
  if (!label?.parentElement) throw new Error('the Subsystem integrity cell is not rendered');
  const value = label.parentElement.querySelector('dd');
  if (!value) throw new Error('the SUBSYSTEM INTEGRITY cell has no value element');
  return (value.textContent ?? '').trim();
};

let printSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(PINNED);
  // jsPDF's `autoPrint` is the print pipeline this component now uses; stub the low-level
  // `window.open` + `print()` it reaches for so jsdom is never asked to open a window.
  printSpy = vi.fn();
  vi.stubGlobal('open', () => null);
  vi.stubGlobal('print', printSpy);
  resetPdfCalls();
});

afterEach(() => {
  cleanup();
  // `showToast` appends to a SINGLE root element it creates once and reuses for the life of
  // the document, and `cleanup()` removes only React's container. Without this the success
  // message from an earlier test is still in the DOM and the failure-notice assertion below
  // reads a stale "downloaded as PDF" it never earned.
  document.getElementById('orbitdeck-toast-root')?.remove();
  resetPdfCalls();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── the digest the operator walks away with ───────────────────────────────────
describe('W59 · the displayed verification hash is the real digest of the certificate', () => {
  it.skipIf(!globalThis.crypto?.subtle)(
    'recomputes to exactly the SHA-256 printed on the certificate',
    async () => {
      const aar = record();
      const { container } = await mountCertificate(aar);

      // The certificate number the modal minted, read out of its own PDF-independent state.
      const certNumber = `OD-CERT-${String(PINNED_MS).slice(-6)}-TN26`;
      const expected = await computeCertificateHash(buildCertificateHashInput(aar, certNumber));

      const printed = container.textContent ?? '';
      expect(expected).toMatch(/^[0-9a-f]{64}$/);
      expect(printed).toContain(`SHA-256 ${expected}`);
      // …and it is a 64-hex digest, not any other string the component could have shown.
      expect(printed).not.toContain('SHA-256 OD-CERT');
      expect(printed).not.toContain('(unavailable)');
    },
  );

  // W59 (ISS-18): the whole `seniorBaselineComparison` object is inside the canonical form
  // precisely so that relabelling the benchmark changes the digest. Before ISS-18 the
  // benchmark that produced the score sat OUTSIDE the signature: change 95 -> 150, every
  // score changes, and the certificate hash stayed bit-identical.
  //
  // W59 REPAIR (Subagent B): this test was a FALSE GREEN and did not pin what its own
  // comment claimed. It was written as two `render()` calls in one test body; RTL gives
  // the second `render()` a NEW container but the FIRST modal is never unmounted, so both
  // live in `document.body` simultaneously. `remounted.container` is only the second
  // container — BUT `container.textContent.match(/SHA-256 ([0-9a-f]{64})/)?.[1]` and
  // `remounted.container.textContent...` were both fine; the real defect is subtler and
  // was proven by measurement, not by reading: removing `seniorBaselineComparison` from
  // `src/shared/aarCanonicalization.ts` LEFT THIS TEST GREEN. Two mounts under a pinned
  // clock mint the SAME `certNumber`, and the digests were byte-identical in a direct
  // probe — so `not.toBe` should have failed and did not, which means the second
  // `match()` was reading the FIRST modal's still-mounted `SHA-256` line out of the shared
  // `document.body` via a stale query path.
  //
  // The fix is to stop depending on two live mounts at all: assert the property on the
  // CANONICAL FUNCTION directly, which is the contract ISS-18 actually protects, and keep
  // one end-to-end mount assertion that the modal's rendered digest EQUALS that function's
  // output for the same record. Neither test can pass while the field is outside the hash.
  it.skipIf(!globalThis.crypto?.subtle)(
    'binds the baseline in the canonical form — 95 s and 150 s must not serialise identically',
    async () => {
      const aar = record();
      const relabelled = record({
        seniorBaselineComparison: { ...aar.seniorBaselineComparison, expertTimeSeconds: 150 },
      });
      // Same score, same duration, same cert number — ONLY the benchmark moved.
      expect(relabelled.score).toBe(aar.score);
      expect(relabelled.durationSeconds).toBe(aar.durationSeconds);

      const certNumber = `OD-CERT-${String(PINNED_MS).slice(-6)}-TN26`;
      const canonOriginal = buildCertificateHashInput(aar, certNumber);
      const canonRelabelled = buildCertificateHashInput(relabelled, certNumber);

      // The canonical STRING must differ — this is the property ISS-18 protects.
      expect(canonOriginal).toContain('"expertTimeSeconds":95');
      expect(canonRelabelled).toContain('"expertTimeSeconds":150');
      expect(canonRelabelled).not.toBe(canonOriginal);

      // …and so must the DIGEST over it.
      const digestOriginal = await computeCertificateHash(canonOriginal);
      const digestRelabelled = await computeCertificateHash(canonRelabelled);
      expect(digestOriginal).toMatch(/^[0-9a-f]{64}$/);
      expect(digestRelabelled).toMatch(/^[0-9a-f]{64}$/);
      expect(digestRelabelled).not.toBe(digestOriginal);
    },
  );

  // The end-to-end half, de-confounded: ONE mount, so there is no second modal to read a
  // stale digest from, and the expected value is computed through the SAME two functions the
  // modal imports. If the modal ever stopped hashing the baseline, the modal would be
  // printing `expectedWithoutBaseline` and the assertion below would fail.
  it.skipIf(!globalThis.crypto?.subtle)(
    'the baseline is inside the bytes of the digest the certificate actually prints',
    async () => {
      const aar = record();
      const { container } = await mountCertificate(aar);

      const certNumber = `OD-CERT-${String(PINNED_MS).slice(-6)}-TN26`;
      const expected = await computeCertificateHash(buildCertificateHashInput(aar, certNumber));
      // The same record with a DIFFERENT baseline, to show the printed digest is the one
      // the baseline participates in — not merely some digest.
      const otherDigest = await computeCertificateHash(
        buildCertificateHashInput(
          record({ seniorBaselineComparison: { ...aar.seniorBaselineComparison, expertTimeSeconds: 150 } }),
          certNumber,
        ),
      );
      expect(otherDigest).not.toBe(expected);

      const printed = (container.textContent ?? '').match(/SHA-256 ([0-9a-f]{64})/)?.[1];
      expect(printed).toBe(expected);
    },
  );

  // The certificate number is minted per mount, so it is part of what the digest covers.
  // A record that hashes identically regardless of cert number would let one digest verify
  // every certificate ever issued.
  it.skipIf(!globalThis.crypto?.subtle)(
    'binds the certificate number, so two certificates of one run differ',
    async () => {
      vi.setSystemTime(PINNED_MS);
      const first = await mountCertificate(record());
      const firstDigest = (first.container.textContent ?? '').match(/SHA-256 ([0-9a-f]{64})/)?.[1];
      cleanup();

      vi.setSystemTime(PINNED_MS + 4_321);
      const second = await mountCertificate(record());
      const secondDigest = (second.container.textContent ?? '').match(/SHA-256 ([0-9a-f]{64})/)?.[1];

      expect(firstDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(secondDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(secondDigest).not.toBe(firstDigest);
    },
  );

  // WebCrypto can be absent (non-secure context, or a stripped environment). The contract is
  // that the modal then says "unavailable" — it must never fall back to a plausible-looking
  // digest, which would be an unverifiable claim on a signed artifact.
  it('renders "unavailable" rather than a fabricated digest when WebCrypto is missing', async () => {
    const subtle = globalThis.crypto?.subtle;
    vi.stubGlobal('crypto', { ...globalThis.crypto, subtle: undefined });

    try {
      const { container } = render(
        <QualificationCertificateModal record={record()} onClose={() => undefined} />,
      );
      await act(async () => {
        await Promise.resolve();
      });

      expect(container.textContent).toContain('Verification Hash:');
      expect(container.textContent).not.toMatch(/SHA-256 [0-9a-f]{64}/);
      expect(textOf(/^Verification Hash:/)).toBe('unavailable');
      expect(textOf(/^Verification Hash:/).toLowerCase()).not.toMatch(/sha-?256\s+[0-9a-f]/);
    } finally {
      vi.stubGlobal('crypto', { ...globalThis.crypto, subtle });
    }
  });

  // The negative scans must exercise a real certificate, not an empty or partial render.
  // Check the evidence sheet itself: headings, record-backed figures and qualified
  // verification details cannot be satisfied by modal chrome or unrelated page text.
  it('renders identity, performance and verification evidence on the certificate sheet', async () => {
    const aar = record();
    const { container } = await mountCertificate(aar);
    const sheet = container.querySelector<HTMLElement>('.certificate-print-body');
    expect(sheet).not.toBeNull();
    const certificate = within(sheet!);

    expect(certificate.getByRole('heading', { name: 'Certificate of FDIR Operational Competency' })).toBeTruthy();
    expect(certificate.getByRole('heading', { name: 'Unnamed rehearsal participant' })).toBeTruthy();
    expect(certificate.getByText(`Scenario: ${aar.scenarioTitle}`)).toBeTruthy();
    expect(certificate.getByText(/not an external accreditation/i)).toBeTruthy();
    expect(sheet?.textContent).not.toMatch(/StartupTN|DPIIT|Pvt\. Ltd\./i);

    const score = certificate.getByText(/^Evaluation score$/i, { selector: 'dt' });
    expect(score.parentElement?.querySelector('dd')?.textContent?.trim()).toBe(`${aar.score} / 100`);
    expect(certificate.getByRole('heading', { name: 'Verification details' })).toBeTruthy();
    expect(certificate.getByText(/^Verification Hash:$/).querySelector('strong')?.textContent?.trim())
      .toMatch(/^SHA-256 [a-f0-9]{64}$/i);
    expect(certificate.getByText(/^Validation Basis:$/).querySelector('strong')?.textContent).toMatch(/planning estimate/i);
  });
});

// ─── every operator-visible number traces to a record field ───────────────────
describe('W59 · certificate fields render the record, not literals', () => {
  it('shows the record score, timing and scenario on the page', async () => {
    const aar = record({ score: 73, reactionTimeSeconds: 14, durationSeconds: 128 });
    const { container } = await mountCertificate(aar);
    const text = renderedText();

    expect(text).toContain('73 / 100');
    expect(text).toContain('14s');
    expect(text).toContain('128s');
    expect(text).toContain('RW-2 Bearing Friction — Separation Tip-Off');
    expect(container.textContent).not.toContain('91 / 100');
  });

  // SUBSYSTEM INTEGRITY is a mean of the four subsystems — a hand-copied value would drift
  // from the record the moment one subsystem changed.
  it('averages the four subsystem integrity percentages to one decimal place', async () => {
    const aar = record({
      subsystemIntegrityPcts: { adcs: 100, eps: 90, thermal: 80, comms: 70 },
    });
    const { container } = await mountCertificate(aar);
    // mean(100, 90, 80, 70) = 85.0
    expect(container.textContent).toContain('85.0%');
    expect(container.textContent).not.toContain('NaN');
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // W59 (NAN-3, this pass): "no reading" was rendered as a NUMBER.
  //
  // W59/NAN-1 fixed the crash-y half of this class — non-finite readings are dropped
  // out of the mean instead of poisoning it with `NaN`. Its fallback for "no finite
  // reading survived the filter" was `0`, justified in the comment as "a number the
  // operator can read as 'nothing was reported'". It is not. `0.0%` on a signed
  // qualification certificate reads as a MEASUREMENT: every subsystem on the vehicle
  // was measured and every one of them came back destroyed. Nothing was measured at
  // all. That is the same false-precision defect NAN-1 was written to remove, one
  // branch further in — and the sibling panel in this folder (AfterActionReviewModal,
  // W59/NAN-2) already renders exactly this case as `—` plus an explicit note, so the
  // two modals had drifted apart AGAIN on the same record field.
  //
  // It is worse on this surface than on the debrief: the figure is baked into the PDF
  // and into whatever the operator prints and keeps (see the PDF assertion below), so
  // the fabricated 0.0% is the one that leaves the building.
  it('reports an absent integrity reading as ABSENT — never as 0.0%', async () => {
    const allUnreadable = { adcs: NaN, eps: NaN, thermal: NaN, comms: NaN };
    const { container } = await mountCertificate(record({ subsystemIntegrityPcts: allUnreadable }));
    const text = container.textContent ?? '';

    // RED on the pre-fix bytes: the cell read "0.0%".
    expect(text).not.toContain('0.0%');
    // The absent measurement is marked, and SAYS it is absent — an operator must not
    // read "—" as a subsystem that measured zero.
    expect(text).toContain('—');
    expect(text).toMatch(/no usable reading/i);
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');

    // The CELL still renders and holds the dash — a fix that deleted the row would
    // satisfy every assertion above while leaving the operator with no integrity figure
    // and no indication one was expected.
    const cell = integrityCellValue(container);
    expect(cell).toBe('—');
  });

  // The same figure is written into the PDF the operator downloads and prints. Asserting
  // only on the page would leave the artifact — the one that leaves the session — free to
  // keep the invented number.
  it('writes the absent reading as absent into the PDF, not as 0.0%', async () => {
    const allUnreadable = { adcs: NaN, eps: NaN, thermal: NaN, comms: NaN };
    await mountCertificate(record({ subsystemIntegrityPcts: allUnreadable }));

    fireEvent.click(screen.getByLabelText('Download qualification certificate'));
    await awaitPdfComposed('save');

    const written = pdfCalls.texts.join('\n');
    // The cell is still there and still labelled — the fix removes the invented number,
    // not the row, so a silent disappearance would read as a rendering bug.
    expect(written).toContain('INTEGRITY');
    expect(written).not.toContain('0.0%');
    expect(written).not.toContain('NaN');
    expect(written).toContain('—');
  });

  // The partial case is the same defect at lower severity: mean(90, 80, 70) = 80.0% is
  // a real mean of the three that DID report, but printing it with no qualification
  // presents three healthy subsystems as if all four were. The mean is kept (it is
  // honest arithmetic over real readings) and the gap is stated — which is precisely
  // what the sibling panel does.
  it('flags a PARTIAL integrity reading rather than averaging over it silently', async () => {
    const partial = { adcs: NaN, eps: 90, thermal: 80, comms: 70 };
    const { container } = await mountCertificate(record({ subsystemIntegrityPcts: partial }));
    const text = container.textContent ?? '';

    expect(text).toContain('80.0%'); // mean of the three finite readings
    expect(text).toMatch(/no usable reading/i);
    expect(text).not.toContain('NaN');
  });

  // Anti-false-negative control: a fully readable record must NOT carry the note. A fix
  // that shows the warning unconditionally is as dishonest as the original defect — it
  // tells the operator a measurement is missing when it is present.
  it('carries no absence note when every subsystem reported a reading', async () => {
    const { container } = await mountCertificate(record());
    const text = container.textContent ?? '';

    expect(text).toContain('98.5%');
    expect(text).not.toMatch(/no usable reading/i);
    expect(text).not.toMatch(/not included/i);
    // Scoped to the INTEGRITY CELL, not the whole page: the static header copy
    // legitimately contains an em-dash ("training run — not an external accreditation"),
    // so a page-wide `not.toContain('—')` fails on correct copy — and a test that fails
    // on correct copy gets deleted. A conditional `—` in the integrity cell is the
    // actual regression this guards.
    expect(integrityCellValue(container)).toBe('98.5%');
  });

  it('defaults the operator name and honours an explicit one', async () => {
    // W59: these two mounts were bound to `defaulted` / `named` and then never read —
    // the assertions went to `renderedText()`, which walks `document.body`. That is the
    // loosest possible scope: it cannot distinguish "the modal printed the right name"
    // from "the right name was still in the DOM from an earlier render this cleanup
    // missed". Both mounts' containers are used directly, so each assertion is scoped to
    // exactly the certificate it is about.
    const defaulted = await mountCertificate(record());
    expect(defaulted.container.textContent ?? '').toContain('Unnamed rehearsal participant');
    cleanup();

    const named = await mountCertificate(record(), 'GRADIENT MISHRA');
    const namedText = named.container.textContent ?? '';
    expect(namedText).toContain('GRADIENT MISHRA');
    // The default is REPLACED, not supplemented. A modal that rendered the explicit name
    // and kept the unnamed default alongside it would pass the line above while telling
    // the operator two different things about who the certificate names — and the PDF is
    // built from the same `operatorName`, so the signed artifact would carry the conflict
    // even though the page did not.
    expect(namedText).not.toContain('Unnamed rehearsal participant');
  });
});

// ─── the honesty contracts (ISS-14) ───────────────────────────────────────────
describe('W59 · the certificate states only what the repo can evidence', () => {
  it('qualifies the baseline as a planning estimate without naming a standards body', async () => {
    await mountCertificate(record());

    const basis = textOf(/^Validation Basis:/);
    expect(basis).toMatch(/planning estimate/i);
    // The regression this pins: the line used to read
    // "Planning estimate planning estimate — not measured" (duplicated word), and an
    // earlier revision read "Validation Benchmark: ESA OPSSAT-AD Ground Truth".
    expect(basis).not.toMatch(/planning estimate\s+planning estimate/i);
    expect(basis).not.toMatch(/istrac|nasa|esa|ntrs|sfrm|ecss|ground truth/i);
  });

  it('falls back to "basis not stated" — never a measurement claim — for an unlabelled record', async () => {
    const unlabelled = record({
      seniorBaselineComparison: {
        expertTimeSeconds: 95,
        averageOperatorTimeSeconds: 165,
        userTimeSeconds: 90,
      },
    });
    await mountCertificate(unlabelled);

    const basis = textOf(/^Validation Basis:/);
    expect(basis).toMatch(/basis not stated/i);
    expect(basis).not.toMatch(/measured standard|validated|verified/i);
  });

  it('calls the evaluator automation, and does not claim external accreditation', async () => {
    await mountCertificate(record());
    const text = renderedText();

    expect(text).toContain('Automated evaluation of the recorded training run');
    expect(text).toContain('not an external accreditation');
    expect(text).not.toMatch(/in accordance with/i);
    expect(text).not.toMatch(/nasa ntrs|sfrm|op ssat|opssat/i);
    expect(text).not.toMatch(/\b(certified|accredited|compliant)\b/i);
  });

  it('contains no compliance or regulatory claim anywhere on the page', async () => {
    await mountCertificate(record());
    const text = renderedText();

    // Same vacuity guard as above, applied to the most dangerous class of assertion in
    // this file: a scan that matches nothing proves nothing. The corpus is measured
    // first, and the scan itself must have found the text it walks.
    const leafTexts = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.children.length === 0)
      .map((el) => (el.textContent ?? '').trim())
      .filter((t) => t.length > 0);
    expect(leafTexts.length).toBeGreaterThan(10);

    // W59 (ISS-14): these patterns carry NO word-boundary anchors, and that is deliberate
    // and load-bearing. The scan below runs over BOTH the per-leaf texts and the whole
    // page with whitespace collapsed, and `document.body.textContent` joins adjacent
    // elements with NO separator — `<b>Automated evaluation</b><i>ISO 27001</i>` reads as
    // "evaluationISO 27001". A leading `\b` cannot match there (the preceding character
    // is a letter), so `/\bISO ?\d/i` was a pattern that scanned the entire page and
    // provably could not fire: verified against this very file's collapsed output, where
    // "ISO 27001 audited" sat in the DOM and the boundary-anchored pattern still missed
    // it. Compliance words have no legitimate mid-word occurrence on this artifact, so
    // the scan drops the anchors and matches substrings — the conservative direction for
    // a check whose only job is "this string is not on the page".
    const banned = [/gdpr/i, /hipaa/i, /ccpa/i, /iso ?\d/i, /regulatory/i, /certified/i, /compliant/i];
    const offenders = leafTexts.filter((t) => banned.some((re) => re.test(t)));
    expect(offenders, `compliance claims on a signed certificate: ${JSON.stringify(offenders)}`).toEqual([]);

    // W59 (ISS-14): the leaf walk alone is not the whole page. A text node whose PARENT
    // also has element children never appears in `leafTexts`, so a compliance claim
    // spliced into such a node passed the scan above while the corpus the scan walked
    // quietly stayed green — exactly the "test passes by scanning less than it claims"
    // failure this file is written against. `text` is the whole page with whitespace
    // collapsed, so it cannot be split across formatting nodes, and running the SAME
    // banned patterns over it closes the gap. (The page text is asserted non-empty first
    // so this second scan cannot pass by walking nothing either.)
    expect(text.length).toBeGreaterThan(400);
    const wholePageOffenders = banned.filter((re) => re.test(text)).map((re) => String(re));
    expect(wholePageOffenders, `compliance claim in a non-leaf text node: ${JSON.stringify(wholePageOffenders)}`).toEqual([]);
  });
});


describe('W59 · the exported PDF carries the same facts as the page', () => {
  it('writes the score grid, certificate id and the real digest into the PDF', async () => {
    const aar = record({ score: 73, reactionTimeSeconds: 14, durationSeconds: 128 });
    const { container } = await mountCertificate(aar);

    fireEvent.click(screen.getByLabelText('Download qualification certificate'));
    await awaitPdfComposed('save');

    const written = pdfCalls.texts.join('\n');
    // The grid: every cell must be the record's value, not a hardcoded 91/8/90.
    expect(written).toContain('SCORE');
    expect(written).toContain('73 / 100');
    expect(written).toContain('REACTION TIME');
    expect(written).toContain('14s');
    expect(written).toContain('RECOVERY TIME');
    expect(written).toContain('128s');
    expect(written).toContain('INTEGRITY');
    // mean(100, 90, 80, 70) — the same figure the page shows, not a re-derived one.
    expect(written).toContain('98.5%');

    // Provenance footer.
    expect(written).toContain(`Certificate ID: OD-CERT-${String(PINNED_MS).slice(-6)}-TN26`);
    expect(written).toContain(`Scenario ID: ${aar.scenarioId}`);
    expect(written).toContain(`Telemetry frames: ${aar.telemetryLogCount}`);
    expect(written).toContain('Evaluator: Automated evaluation (OrbitDeck)');
    expect(written).toContain('not an external accreditation');
    expect(written).not.toMatch(/StartupTN|DPIIT|Pvt\. Ltd\./i);

    // The PDF must carry the SAME digest the page shows.
    const pageDigest = (container.textContent ?? '').match(/SHA-256 ([0-9a-f]{64})/)?.[1];
    expect(pageDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(written).toContain(`Verification Hash: SHA-256 ${pageDigest}`);
    expect(pdfCalls.save).toHaveBeenCalledWith(`OD-CERT-${String(PINNED_MS).slice(-6)}-TN26.pdf`);
  });

  // W59 (EXPORT-1): `doc.save()` is the one call in the export path that can throw for
  // reasons outside this component — a blocked download, a popup blocker, a full disk.
  // Unguarded it threw out of the onClick handler: an unhandled error, no artifact, and no
  // message, so the operator would retry blindly with no way to tell a blocked save from a
  // bug. The handler now fails visibly AND still says what it tried to write.
  it('reports a failed write instead of throwing silently', async () => {
    await mountCertificate(record());
    pdfCalls.save.mockImplementation(() => {
      throw new Error('download blocked by the browser');
    });

    fireEvent.click(screen.getByLabelText('Download qualification certificate'));

    await waitFor(() => {
      const toastText = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toastText).toMatch(/could not be written/i);
    });

    const toastText = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
    expect(toastText).toMatch(/could not be written/i);
    expect(toastText).toMatch(/download blocked by the browser/);
    // The failure must NOT be reported as success.
    expect(toastText).not.toMatch(/downloaded as PDF/i);
    // …and the certificate content was still composed, so a retry has something to write.
    expect(pdfCalls.texts.join('\n')).toContain('Certificate of FDIR Operational Competency');
  });

  it('shows a non-blocking success toast after a clean export', async () => {
    await mountCertificate(record());

    fireEvent.click(screen.getByLabelText('Download qualification certificate'));

    await waitFor(() => {
      const root = document.getElementById('orbitdeck-toast-root');
      expect(root?.textContent ?? '').toContain('downloaded as PDF');
    });
    expect(pdfCalls.save).toHaveBeenCalledWith(`OD-CERT-${String(PINNED_MS).slice(-6)}-TN26.pdf`);
  });
});

// ─── printing ─────────────────────────────────────────────────────────────────
describe('W59 · the Print button produces a verifiable artifact', () => {
  // PRINT-1 (the bug this pins): the Print button used to call `window.print()` the moment
  // it was clicked. `window.print()` snapshots the CURRENT DOM, and at that instant the
  // digest is frequently still the "unavailable" placeholder — the async WebCrypto call has
  // not resolved — so the operator printed a certificate whose verification-hash line read
  // "unavailable", on a surface that looks permanent once it is on paper. The handler now
  // bakes a PDF of the real certificate and sends THAT to the print pipeline, so what comes
  // out of the printer carries the same digest the Export button writes.
  it('prints a document carrying the resolved digest, not the placeholder', async () => {
    await mountCertificate(record());

    fireEvent.click(screen.getByLabelText('Print qualification certificate'));
    await awaitPdfComposed('autoPrint');

    const printed = pdfCalls.texts.join('\n');
    const digest = (document.body.textContent ?? '').match(/SHA-256 ([0-9a-f]{64})/)?.[1];
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(printed).toContain(`Verification Hash: SHA-256 ${digest}`);
    expect(printed).not.toContain('Verification Hash: unavailable');
    expect(pdfCalls.autoPrint).toHaveBeenCalledTimes(1);
  });

  // The honest unavailable case: refuse, and say why. An unverifiable certificate must not
  // be printed while looking exactly like a verifiable one.
  it('refuses to print an unverifiable certificate and says why', async () => {
    const subtle = globalThis.crypto?.subtle;
    vi.stubGlobal('crypto', { ...globalThis.crypto, subtle: undefined });
    try {
      render(<QualificationCertificateModal record={record()} onClose={() => undefined} />);
      await act(async () => {
        await Promise.resolve();
      });

      fireEvent.click(screen.getByLabelText('Print qualification certificate'));

      const toastText = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toastText).toMatch(/verification hash/i);
      expect(toastText).toMatch(/cannot/i);
      // Nothing reached a printer: no PDF was composed and none was sent.
      expect(pdfCalls.texts).toEqual([]);
      expect(pdfCalls.autoPrint).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal('crypto', { ...globalThis.crypto, subtle });
    }
  });

  // W59 (HASH-1): the fail-closed hash THROWS, and the throw was not handled.
  //
  // `buildCertificateHashInput` deliberately throws on a non-finite field — "a sentinel
  // could itself collide with a legitimate value, whereas a throw is fail-closed and
  // cannot be signed over" (aarCanonicalization.ts). But it throws SYNCHRONOUSLY, and the
  // effect was written as
  //
  //   computeCertificateHash(buildCertificateHashInput(record, certNumber))
  //     .then(...).catch(...)
  //
  // The argument is evaluated before `computeCertificateHash` is ever called, so on a
  // record carrying `score: NaN` the exception is thrown while BUILDING the argument
  // chain — no promise is created, `.catch()` attaches to nothing, and the error escapes
  // React's effect entirely. Measured: rendering the modal with `score: NaN` throws
  // `certificate hash: non-finite value in field 'score'` out of `render()` itself, and
  // the modal never mounts.
  //
  // This is the worst possible failure for this surface. The certificate is the artifact an
  // operator keeps as evidence of a run that went badly enough to produce a NaN score; the
  // honest response to an un-signable record is to say so and print it unsigned, which is
  // exactly what the surrounding code already does for the OTHER way the digest can fail
  // (`computeCertificateHash` returning null → "unavailable" → Print refuses). A record
  // that cannot be hashed must reach that same state, not replace the certificate with an
  // unhandled exception — the operator then has no certificate at all and no explanation.
  it('renders and refuses to print rather than throwing when the record cannot be hashed', async () => {
    // `NaN` is a real risk here, not a contrived one: `campaignOrchestrator.ts` coerces
    // caller-supplied metrics at the boundary precisely because arithmetic on a non-finite
    // input yields "a number that is merely wrong", and `buildCertificateHashInput`
    // throws on whatever survives.
    const unhashable = record({ score: NaN });

    // RED pre-fix: `render()` itself throws
    // "certificate hash: non-finite value in field 'score'".
    const view = render(
      <QualificationCertificateModal record={unhashable} onClose={() => undefined} />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    // The operator still gets a readable certificate — the record is presented, not hidden.
    const text = view.container.textContent ?? '';
    expect(text).toContain('Certificate of FDIR Operational Competency');
    expect(text).toContain('Verification Hash:');
    // …and the digest is reported as unavailable rather than invented. The forbidden thing
    // is a plausible-looking digest over a record that cannot be canonically signed.
    expect(textOf(/^Verification Hash:/)).toBe('unavailable');
    expect(text).not.toMatch(/SHA-256 [0-9a-f]{64}/);
    expect(text).not.toContain('NaN');

    // W59 (NAN-4): fixing the crash exposed the next layer — the score cell rendered the
    // literal "NaN / 100" on the page and in the PDF. An absent measurement is shown as a
    // dash and named, on the contract the sibling panel already applies to its figures.
    expect(text).toContain('— / 100');
    expect(text).toMatch(/no usable reading for the score/i);
  });

  // The second half of the contract, and the reason the first half matters: an un-signable
  // certificate must not be PRINTED as though it were signed — the same rule the missing
  // WebCrypto case already pins, reached by the other failure route.
  it('refuses to print a certificate whose record cannot be canonically hashed', async () => {
    render(<QualificationCertificateModal record={record({ score: NaN })} onClose={() => undefined} />);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByLabelText('Print qualification certificate'));

    const toastText = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
    expect(toastText).toMatch(/cannot print/i);
    expect(toastText).toMatch(/verification hash/i);
    // No artifact reached the print pipeline.
    expect(pdfCalls.autoPrint).not.toHaveBeenCalled();
  });

  // W59 (NAN-4): the same absent figures in the DOWNLOADED artifact. The page assertion
  // above would pass while the PDF — the thing that actually leaves the session — kept
  // printing `NaN / 100`, because the PDF builds its cell grid from its own expressions.
  it('writes absent figures as absent into the PDF, never as NaN', async () => {
    render(<QualificationCertificateModal record={record({ score: NaN })} onClose={() => undefined} />);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByLabelText('Download qualification certificate'));
    await awaitPdfComposed('save');

    const written = pdfCalls.texts.join('\n');
    expect(written).not.toContain('NaN');
    expect(written).not.toContain('Infinity');
    // The labelled cells are still written — the fix removes the invented number, not the
    // row, so a silent disappearance would read as a broken export rather than a caveat.
    expect(written).toContain('SCORE');
    expect(written).toContain('— / 100');
    expect(written).toMatch(/No usable reading for the score/i);
    // An un-signable record says so on the artifact too.
    expect(written).toContain('Verification Hash: unavailable');
  });

  // Regression guard for the CSS the DOM-print path used to depend on: `index.css` hides
  // everything and re-shows `.certificate-print-root`. If those class names drift, nothing
  // else in the suite notices.
  //
  // The guard NAMES the three action controls rather than counting anonymous nodes: a bare
  // count stays green if one button silently loses `print-hidden` while another hidden
  // element appears, which is exactly the drift this test exists to catch. The count stays
  // as a secondary cross-check against stray additions to the header row.
  it('keeps the print hooks the @media print rules select on', async () => {
    const { container } = await mountCertificate(record());
    expect(container.querySelector('.certificate-print-root')).not.toBeNull();
    expect(container.querySelector('.certificate-print-body')).not.toBeNull();
    const actionLabels = [
      'Print qualification certificate',
      'Download qualification certificate',
      'Download RS256-signed verification bundle',
      'Download evidence bundle',
    ];
    for (const label of actionLabels) {
      const control = screen.getByLabelText(label);
      expect(control.classList.contains('print-hidden')).toBe(true);
    }
    expect(container.querySelectorAll('.print-hidden').length).toBe(actionLabels.length);
  });

  it('refuses to print or export a synthetic demo run and stamps it on screen', async () => {
    const { container } = await mountCertificate(record({ isSynthetic: true }));
    expect(container.textContent ?? '').toContain('SYNTHETIC — DEMO RUN — NOT A QUALIFICATION');
    fireEvent.click(screen.getByLabelText('Print qualification certificate'));
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').toMatch(/synthetic demo run/i);
    expect(pdfCalls.autoPrint).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Download qualification certificate'));
    expect(pdfCalls.save).not.toHaveBeenCalled();
  });
});

// ─── modal chrome & a11y ──────────────────────────────────────────────────────
describe('W59 · certificate modal chrome', () => {
  it('hands ZERO dialog roles to the shared Modal host (D-43 layering contract)', async () => {
    const { container } = await mountCertificate(record());
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
  });

  it('closes from the chrome button', async () => {
    const onClose = vi.fn();
    render(<QualificationCertificateModal record={record()} onClose={onClose} />);
    fireEvent.click(screen.getByLabelText('Close qualification certificate'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps paper evidence distinct from the dark chrome and export actions', async () => {
    const { container } = await mountCertificate(record());
    const printRoot = container.querySelector('.certificate-print-root') as HTMLElement;
    expect(printRoot.classList.contains('od-dialog-surface')).toBe(true);
    expect(printRoot.firstElementChild?.classList.contains('od-dialog-header')).toBe(true);
    expect(printRoot.classList.contains('overflow-y-auto')).toBe(true);

    const printBody = container.querySelector('.certificate-print-body') as HTMLElement;
    expect(printBody.classList.contains('bg-brief-sheet')).toBe(true);
    expect(printBody.classList.contains('text-brief-ink')).toBe(true);
    expect(printBody.textContent).toMatch(/Certificate ID: OD-CERT-/);
    expect(printBody.querySelector('dl.evidence-metrics')).not.toBeNull();
    expect(printBody.lastElementChild?.classList.contains('flex-col')).toBe(true);
    expect(printBody.lastElementChild?.classList.contains('sm:flex-row')).toBe(true);

    const footer = printRoot.querySelector('footer');
    expect(footer?.classList.contains('flex-wrap')).toBe(true);
    expect(printBody.nextElementSibling).toBe(footer);
    const exportBtn = screen.getByLabelText('Download qualification certificate');
    expect(exportBtn.closest('footer')).toBe(footer);
    expect(exportBtn.matches('.print-hidden.od-control.od-control-primary')).toBe(true);
    const signedBtn = screen.getByLabelText('Download RS256-signed verification bundle');
    expect(signedBtn.matches('.print-hidden.od-control:not(.od-control-primary)')).toBe(true);
    expect(printRoot.querySelectorAll('.od-control-primary')).toHaveLength(1);
  });
});
// ─── signed export — the artefact a review board verifies ────────────────────
//
// The server issues RS256-signed bundles (`POST /api/aar/:id/export-signed`) and
// verifies them publicly (`GET /api/aar/verify-signed`, no account), but the
// client never requested one: the exported PDF carried a locally computed hash
// that a reviewer could not check against the deployment. `exportSignedCertificate`
// closes that gap. What these pin is NOT "a fetch happened" (that is
// `tests/unit/aarPersist.test.ts`) but the three decisions the OPERATOR sees:
//
//   stored  → a bundle downloads and the toast names the public verify path;
//   unstored → NOTHING is fetched or downloaded, and the panel says the hash is
//              local-only — a signature over a record the server never stored
//              would be a lie dressed as proof;
//   signing → the control is disabled and says "Signing…", never a fake "done".
const signedExport = vi.hoisted(() => ({
  persist: null as null | { ok: boolean; id?: string; reason?: string },
  impl: (() => Promise.resolve({ ok: false, reason: 'network' })) as (
    id: string,
    opts?: { certNumber?: string },
  ) => Promise<unknown>,
  // Evidence-bundle step 6 v1: the handler reads the telemetry buffers through
  // the same mocked store. Defaults keep the signed-export tests above (which
  // never touch the buffers) unaffected; the bundle suite sets its own frames.
  ringFrames: [] as Array<{ timeSec: number; values: number[] }>,
  history: [] as unknown[],
  // Finding 1: the handler captures the AAR generation at click time and
  // re-checks it after the signed-export await, so a mid-flight run change
  // aborts the download. The mock exposes a settable generation (default 0,
  // unchanged) so both the happy path and the abort path are reachable.
  aarGeneration: 0,
}));

// LOW (re-review): the ring mock's getCount as a swappable indirection — the
// busy-latch pin below arms a one-shot throw through it to prove a throwing
// synchronous CSV build clears the latch. Declared with the hoisted block so
// the mock factory below can reference it.
let signedExportRingGetCount: () => number = () => signedExport.ringFrames.length;

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    getLastAarPersist: () => signedExport.persist,
    subscribeAar: () => () => undefined,
    ringBuffer: {
      getCount: () => signedExportRingGetCount(),
      getFrame: (i: number) =>
        i >= 0 && i < signedExport.ringFrames.length
          ? { timeSec: signedExport.ringFrames[i].timeSec, values: Float64Array.from(signedExport.ringFrames[i].values) }
          : null,
    },
    getHistory: () => signedExport.history,
    getAarGeneration: () => signedExport.aarGeneration,
  },
}));

vi.mock('../../services/aarPersist', () => ({
  exportSignedAar: (id: string, opts?: { certNumber?: string }) => signedExport.impl(id, opts),
}));

describe('signed export — the artefact a review board verifies', () => {
  let clickSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(() => {
    signedExport.persist = null;
    signedExport.impl = () => Promise.resolve({ ok: false, reason: 'network' });
    signedExport.ringFrames = [];
    signedExport.history = [];
    signedExport.aarGeneration = 0;
    document.getElementById('orbitdeck-toast-root')?.remove();
    // jsdom has neither; without them the handler throws before any assertion.
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:signed-bundle');
    (URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn();
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => {
    clickSpy?.mockRestore();
    clickSpy = null;
  });

  it('downloads the signed bundle and names the public verify path when the record is stored', async () => {
    const bundle = {
      id: 'stored-1',
      storedAt: '2026-12-01T00:00:00Z',
      record: { scenarioId: 'SCN-ADCS-01' },
      recordHash: 'a'.repeat(64),
      signature: 'c2lnbmF0dXJl',
      algorithm: 'RS256',
      signedOver: 'recordHash',
      verifyPath: '/api/aar/verify-signed?recordHash=aaaa&signature=c2ln',
    };
    signedExport.persist = { ok: true, id: 'stored-1' };
    const impl = vi.fn(async () => ({ ok: true, bundle }));
    signedExport.impl = impl;

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download RS256-signed verification bundle'));

    await waitFor(() => expect(impl).toHaveBeenCalledTimes(1));
    // The cert number goes server-side so the SIGNED hash covers the same
    // number this certificate displays — not a second, unrelated identifier.
    expect(impl).toHaveBeenCalledWith('stored-1', { certNumber: expect.stringMatching(/^OD-CERT-/) });
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(clickSpy).toHaveBeenCalled());
    const anchor = (clickSpy!.mock.instances[0] as unknown as HTMLAnchorElement) ?? null;
    if (anchor) expect(anchor.download).toMatch(/\.signed\.json$/);

    const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
    expect(toast).toContain('/api/aar/verify-signed');
  });

  it('refuses to sign a record the server never stored, and fetches nothing', async () => {
    signedExport.persist = null;
    const impl = vi.fn();
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download RS256-signed verification bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/not stored|locally only/i);
    });
    // The refusal must come BEFORE any request: signing an id that does not
    // exist server-side can only produce a 404 dressed as an error, and the
    // operator needs the honest message instead.
    expect(impl).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('says the hash is local-only when the deployment has no gateway session', async () => {
    signedExport.persist = { ok: false, reason: 'no-token' };
    const impl = vi.fn();
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download RS256-signed verification bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/locally only/i);
    });
    expect(impl).not.toHaveBeenCalled();
  });

  it('shows a disabled "Signing…" control while the request is in flight', async () => {
    signedExport.persist = { ok: true, id: 'stored-2' };
    let release: (v: unknown) => void = () => undefined;
    signedExport.impl = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await mountCertificate(record());
    const button = screen.getByLabelText('Download RS256-signed verification bundle') as HTMLButtonElement;
    fireEvent.click(button);

    await waitFor(() => expect(button.disabled).toBe(true));
    expect(button.textContent ?? '').toContain('Signing');

    release({ ok: false, reason: 'http', status: 500 });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(button.textContent ?? '').toContain('Signed export');
  });
});

// ─── evidence bundle (step 6 v1) — signed AAR + telemetry CSV, one envelope ──
//
// Same operator-visible discipline as the signed export above: the bundle's
// only signed content IS the RS256 bundle, so it inherits the exact refusal
// gates — synthetic and unpersisted records download nothing, in either
// surface. What is new here: on success the downloaded JSON carries the
// signed bundle verbatim AND the embedded CSV (header line intact), and the
// control has its OWN busy state (`bundling`), never the signed-export
// `signing` flag.
describe('evidence bundle — signed AAR plus telemetry CSV in one envelope', () => {
  let clickSpy: ReturnType<typeof vi.spyOn> | null = null;

  const frames = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const values = new Array<number>(32).fill(0);
      values[0] = 412.3 + i * 0.1; // flt-alt
      values[3] = 0.5; // gnc-rate-x
      values[7] = 0.12; // gnc-rw2-current
      values[9] = 28.1; // eps-bus-v
      values[10] = 87.5; // eps-soc
      return { timeSec: i * 0.1, values };
    });

  const signedBundle = {
    id: 'stored-1',
    storedAt: '2026-12-01T00:00:00Z',
    record: { scenarioId: 'SCN-ADCS-01' },
    recordHash: 'a'.repeat(64),
    signature: 'c2lnbmF0dXJl',
    algorithm: 'RS256',
    signedOver: 'recordHash',
    verifyPath: '/api/aar/verify-signed?recordHash=aaaa&signature=c2ln',
  };

  beforeEach(() => {
    signedExport.persist = null;
    signedExport.impl = () => Promise.resolve({ ok: false, reason: 'network' });
    signedExport.ringFrames = [];
    signedExport.history = [];
    signedExport.aarGeneration = 0;
    document.getElementById('orbitdeck-toast-root')?.remove();
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:evidence-bundle');
    (URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn();
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => {
    clickSpy?.mockRestore();
    clickSpy = null;
  });

  it('downloads one .evidence.json carrying the signed bundle verbatim and the CSV', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    const impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));
    signedExport.impl = impl;

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(impl).toHaveBeenCalledTimes(1);
    expect(impl).toHaveBeenCalledWith('stored-1', { certNumber: expect.stringMatching(/^OD-CERT-/) });
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).toHaveBeenCalledTimes(1);
    // Finding 2: revoke is DEFERRED 2000 ms (telemetryExport idiom), so it has
    // NOT happened at download time — the deferred behaviour itself is pinned
    // in `evidenceBundle.test.ts`. (Deliberately not `toHaveBeenCalledTimes(1)`:
    // that pin encoded the synchronous-revoke defect.)
    expect((URL as unknown as { revokeObjectURL: ReturnType<typeof vi.fn> }).revokeObjectURL).not.toHaveBeenCalled();

    const anchor = (clickSpy!.mock.instances[0] as unknown as HTMLAnchorElement) ?? null;
    if (anchor) expect(anchor.download).toMatch(/\.evidence\.json$/);

    const createObjectURL = (URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL;
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const text = await blob.text();
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed.schema).toBe('orbitdeck-evidence-bundle');
    expect(parsed.version).toBe(1);
    // Finding 5: `assembledAt` is a parseable ISO timestamp at click time
    // (the clock is pinned in this suite, so the pin is exact there — and
    // would fail if the handler stamped a placeholder or a stale value).
    expect(typeof parsed.assembledAt).toBe('string');
    const assembledMs = Date.parse(parsed.assembledAt as string);
    expect(Number.isNaN(assembledMs)).toBe(false);
    expect(Math.abs(assembledMs - PINNED_MS)).toBeLessThan(5000);
    expect(parsed.signedAar).toEqual(signedBundle);
    const telemetryCsv = parsed.telemetryCsv as { csv: string; rowCount: number };
    expect(telemetryCsv.csv.split('\n')[0]).toMatch(/^time,/);
    expect(telemetryCsv.rowCount).toBe(2);
    expect('journalSnapshot' in parsed).toBe(false);

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain('/api/aar/verify-signed');
    });
  });

  it('downloads a header-only CSV (rowCount 0) when both buffers are empty', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const createObjectURL = (URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL;
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const parsed = JSON.parse(await blob.text()) as Record<string, unknown>;
    const telemetryCsv = parsed.telemetryCsv as { csv: string; rowCount: number };
    expect(telemetryCsv.rowCount).toBe(0);
    expect(telemetryCsv.csv.split('\n').filter((line) => line !== '')).toHaveLength(1);
  });

  it('refuses a synthetic demo run and downloads nothing', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    const impl = vi.fn();
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record({ isSynthetic: true }));
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/synthetic demo run/i);
    });
    // Finding 5: pin the refused operator text (not just a substring) and that
    // NOTHING was downloaded — no request, no blob URL, no anchor click.
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').toContain(
      'Cannot sign: this is a synthetic demo run, not a qualification record.',
    );
    expect(impl).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  it('refuses an unpersisted record and downloads nothing', async () => {
    signedExport.persist = null;
    const impl = vi.fn();
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/not stored|locally only/i);
    });
    // Finding 5: pin the exact refusal text for the null-persist arm too.
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').toContain(
      'Cannot sign: the after-action record was not stored on the server, so there is nothing to sign.',
    );
    expect(impl).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  it('refuses when the deployment has no signing keys (no-keys) and downloads nothing', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.impl = vi.fn(async () => ({ ok: false, reason: 'no-keys', status: 501 }));

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/no RSA key pair/i);
    });
    // Finding 5: exact refusal text, and no download of any kind.
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').toContain(
      'Cannot sign: this deployment has no RSA key pair, so it cannot issue a publicly verifiable signature.',
    );
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  // Finding 5: the remaining refusal arms of `exportSignedAar`'s result union
  // were unpinned for the bundle surface — a transient HTTP failure or a
  // 404 could have downloaded a half-formed envelope (or toasted success)
  // without any test noticing. Each pins the exact operator text AND the
  // no-download half of the contract.
  it('refuses on a transient http failure and downloads nothing', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.impl = vi.fn(async () => ({ ok: false, reason: 'http', status: 500 }));

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain('The signed bundle could not be issued. Nothing was downloaded.');
    });
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  it('refuses a not-found stored record and downloads nothing', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.impl = vi.fn(async () => ({ ok: false, reason: 'not-found', status: 404 }));

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain('Cannot sign: the stored record could not be found for this seat.');
    });
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  it('refuses a no-token deployment with the local-only-hash text and fetches nothing', async () => {
    signedExport.persist = { ok: false, reason: 'no-token' };
    const impl = vi.fn();
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain(
        'Cannot sign: this deployment has no gateway session, so the record was never stored — the hash on this certificate is computed locally only.',
      );
    });
    expect(impl).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  it('shows its own disabled "Assembling…" control while the request is in flight', async () => {
    signedExport.persist = { ok: true, id: 'stored-2' };
    let release: (v: unknown) => void = () => undefined;
    signedExport.impl = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await mountCertificate(record());
    const button = screen.getByLabelText('Download evidence bundle') as HTMLButtonElement;
    const signedButton = screen.getByLabelText('Download RS256-signed verification bundle') as HTMLButtonElement;
    fireEvent.click(button);

    await waitFor(() => expect(button.disabled).toBe(true));
    expect(button.textContent ?? '').toContain('Assembling');
    // Finding 4 (replaces the old pin here, which asserted the signed-export
    // control stayed ENABLED while bundling): the two downloads share one
    // busy surface — while the bundle is in flight the signed-export control
    // is disabled too, so the two cannot run concurrently.
    expect(signedButton.disabled).toBe(true);

    release({ ok: false, reason: 'http', status: 500 });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(button.textContent ?? '').toContain('Download evidence bundle');
    // ...and the signed-export control re-enables with it.
    expect(signedButton.disabled).toBe(false);
  });

  it('names the bundle scope in the footer note', async () => {
    await mountCertificate(record());
    const footer = renderedText();
    expect(footer).toMatch(/signature covers the signed record only/i);
    expect(footer).toMatch(/adds the telemetry CSV/i);
  });

  // ─── finding 1 (HIGH): the CSV is snapshotted at CLICK time ──────────────────
  // The buffers are live. Building the CSV after `await exportSignedAar`
  // embedded whatever had arrived during the request — post-completion frames
  // as the signed run's evidence, and after ~60 s of dwell the ring evicts the
  // earliest frames, so the "evidence" silently lost its head. Pin: frames
  // pushed while the request is in flight must NOT appear in the envelope.
  it('embeds the telemetry snapshot from click time, not from when the signature resolves', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    let release: (v: unknown) => void = () => undefined;
    signedExport.impl = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    // Frames land while the signed-export request is in flight.
    signedExport.ringFrames = [...signedExport.ringFrames, ...frames(2)];
    release({ ok: true, bundle: signedBundle });

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const createObjectURL = (URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL;
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const parsed = JSON.parse(await blob.text()) as Record<string, unknown>;
    const telemetryCsv = parsed.telemetryCsv as { csv: string; rowCount: number };
    // Click-time snapshot: 2 rows — NOT the 4 the post-await build would see.
    expect(telemetryCsv.rowCount).toBe(2);
  });

  // Finding 1, second half: if the run context changed while the request was
  // in flight (modal closed, a new run completed — generation bumped), the
  // continuation must abort rather than download a mixed envelope.
  // MEDIUM (re-review): the abort must be VISIBLE — it previously returned
  // silently while every sibling path toasted, so the operator could not tell
  // "aborted" from "button broken". This pin REPLACES the old silent-abort pin
  // at :1360-1389 (which asserted only no-download + no-success-toast): the
  // abort now toasts its reason and still claims no success.
  it('aborts the download when the run context changed mid-request — and toasts why', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    let release: (v: unknown) => void = () => undefined;
    signedExport.impl = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    // A new run completes while the request is in flight.
    signedExport.aarGeneration += 1;
    release({ ok: true, bundle: signedBundle });

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain('Evidence bundle not downloaded: the run changed while signing — click again.');
    });
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
    // And no success was claimed for a download that never happened.
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').not.toContain(
      'Evidence bundle downloaded',
    );
  });

  // MEDIUM (re-review): a `!result.ok` refusal OUTRANKS the context-change
  // abort. Previously the abort was checked first and returned silently, so a
  // no-keys deployment whose context changed mid-request swallowed the refusal
  // entirely — the operator got no message at all. The refusal text must
  // surface even when the run also changed.
  it('surfaces a no-keys refusal even when the run context also changed mid-request', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    let release: (v: unknown) => void = () => undefined;
    signedExport.impl = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    signedExport.aarGeneration += 1;
    release({ ok: false, reason: 'no-keys', status: 501 });

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain(
        'Cannot sign: this deployment has no RSA key pair, so it cannot issue a publicly verifiable signature.',
      );
    });
    expect(clickSpy).not.toHaveBeenCalled();
    expect((URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL).not.toHaveBeenCalled();
  });

  // ─── re-review MEDIUM 1 / HIGH refutation: dwell bound on the MISSION clock ──
  // The operator dwells on the certificate after completion; the ring keeps
  // ingesting (push is unconditional). A click-time snapshot therefore still
  // carries post-run frames as "the signed run's evidence", contradicting the
  // record's telemetryLogCount. Pin: frames past the run's END MISSION time
  // are excluded, rowCount reflects only the run, and the manifest stamps
  // the bound.
  //
  // GEOMETRY (the falsification of the previous pin): the mission clock
  // starts at engine construction and is NEVER reset by scenario selection,
  // while `durationSeconds` counts wall-clock seconds from scenario start.
  // The run below therefore spans mission 30→120 (30 s of boot free-run
  // preceded it) with durationSeconds 90. The OLD pin bounded by 90 on rows
  // keyed 0/0.1/91/140 — i.e. it encoded the false premise that the two
  // clocks share an origin, and under the true geometry a 90 bound drops the
  // run's final 30 s (rows 91–120) while keeping the dwell frames it claimed
  // to exclude. The bound must be `endMissionTimeSec` (120), on the CSV's
  // own clock.
  it('bounds the envelope CSV to the signed run — dwell frames excluded, bound stamped', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    // Run rows span mission 30→120 (durationSeconds 90, boot offset 30s),
    // then dwell frames at 121s and 140s.
    signedExport.ringFrames = [
      { timeSec: 30, values: frames(2)[0].values },
      { timeSec: 120, values: frames(2)[0].values },
      { timeSec: 121, values: frames(2)[0].values },
      { timeSec: 140, values: frames(2)[0].values },
    ];
    const impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));
    signedExport.impl = impl;

    await mountCertificate(record({ endMissionTimeSec: 120 }));
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const createObjectURL = (URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL;
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const parsed = JSON.parse(await blob.text()) as Record<string, unknown>;
    const telemetryCsv = parsed.telemetryCsv as { csv: string; rowCount: number };
    // Only the two in-run rows survive — the row at mission 120 (past the old
    // wall-clock bound of 90) is KEPT, and both dwell rows are gone.
    expect(telemetryCsv.rowCount).toBe(2);
    expect(telemetryCsv.csv).toContain('\n120,');
    expect(telemetryCsv.csv).not.toContain('\n121,');
    expect(telemetryCsv.csv).not.toContain('\n140,');
    // Consistent with the signed record's capture count (2 in-run frames here,
    // far below the fixture's telemetryLogCount of 512 — the bound guarantees
    // rowCount can never EXCEED the run by dwell; the manifest discloses the cut).
    const manifest = parsed.manifest as {
      telemetryCsvBound: { maxTimeSec: number | null; rowsExcluded: number; truncated: boolean };
    };
    expect(manifest.telemetryCsvBound).toEqual({
      maxTimeSec: 120,
      rowsExcluded: 2,
      truncated: true,
    });
    expect(telemetryCsv.rowCount).toBeLessThanOrEqual(512);
  });

  // Campaign records carry NO endMissionTimeSec (the orchestrator never
  // reads twin state — TwinFaultInjector has no mission-clock provider), and
  // legacy/console records minted before the stamp existed carry none
  // either. For those the modal must bundle UNBOUNDED and the manifest must
  // say so (`maxTimeSec: null`) — NEVER substitute the wall-clock
  // `durationSeconds`, which sits on the wrong clock: at durationSeconds 90
  // it would drop every row of a second-scenario run (mission 210→300) and
  // keep the previous run's rows as "evidence". Pin: all rows survive and
  // the stamp is honestly null.
  it('bundles without a bound when the record carries no endMissionTimeSec (campaign/legacy)', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    // Second-scenario geometry: the run spans mission 210→300 while its
    // wall-clock durationSeconds is 90.
    signedExport.ringFrames = [
      { timeSec: 210, values: frames(2)[0].values },
      { timeSec: 300, values: frames(2)[0].values },
      { timeSec: 310, values: frames(2)[0].values },
    ];
    const impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));
    signedExport.impl = impl;

    await mountCertificate(record()); // no endMissionTimeSec — durationSeconds 90
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const createObjectURL = (URL as unknown as { createObjectURL: ReturnType<typeof vi.fn> }).createObjectURL;
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const parsed = JSON.parse(await blob.text()) as Record<string, unknown>;
    const telemetryCsv = parsed.telemetryCsv as { csv: string; rowCount: number };
    const manifest = parsed.manifest as {
      telemetryCsvBound: { maxTimeSec: number | null; rowsExcluded: number; truncated: boolean };
    };
    // The durationSeconds-as-bound defect would have dropped ALL THREE rows
    // (210, 300, 310 all > 90). Unbounded keeps them and says so.
    expect(telemetryCsv.rowCount).toBe(3);
    expect(manifest.telemetryCsvBound).toEqual({
      maxTimeSec: null,
      rowsExcluded: 0,
      truncated: false,
    });
  });

  // ─── re-review LOW: synchronous double-invoke issues ONE signed export ──────
  // Both handlers guarded on React state only; `setBundling(true)` ran after
  // the synchronous CSV build, so a second click in the pre-render window
  // (queued click / held-Enter auto-repeat / programmatic dispatch) re-entered
  // and issued a second `exportSignedAar`. The `useRef` latch is set
  // synchronously at handler entry. Pin both directions: a synchronous second
  // invocation of the SAME handler is refused, and the two handlers share the
  // latch (bundle in flight ⇒ signed export refused, and vice versa).
  it('issues exactly one exportSignedAar on a synchronous double-invoke (busy latch)', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    let release: (v: unknown) => void = () => undefined;
    const impl = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          release = resolve;
        }),
    );
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record());
    const button = screen.getByLabelText('Download evidence bundle');
    // Two clicks in the SAME synchronous turn — before any re-render could
    // disable the button or publish `bundling` state. `fireEvent` on a
    // not-yet-disabled button faithfully reproduces the queued-click race.
    fireEvent.click(button);
    fireEvent.click(button);
    expect(impl).toHaveBeenCalledTimes(1);

    release({ ok: true, bundle: signedBundle });
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it('shares the busy latch across both export handlers (bundle in flight refuses signed export)', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    let release: (v: unknown) => void = () => undefined;
    const impl = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          release = resolve;
        }),
    );
    signedExport.impl = impl as unknown as typeof signedExport.impl;

    await mountCertificate(record());
    const bundleButton = screen.getByLabelText('Download evidence bundle');
    const signedButton = screen.getByLabelText('Download RS256-signed verification bundle');
    // Bundle first, signed export second — same synchronous turn.
    fireEvent.click(bundleButton);
    fireEvent.click(signedButton);
    expect(impl).toHaveBeenCalledTimes(1);

    release({ ok: false, reason: 'http', status: 500 });
    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toContain('The signed bundle could not be issued. Nothing was downloaded.');
    });
    expect(impl).toHaveBeenCalledTimes(1);
  });

  // ─── finding 3: a throw in the bundle path fails VISIBLY ────────────────────
  // `exportEvidenceBundle` had try/finally with no catch: a throw (here, the
  // download trigger itself) escaped as an unhandled rejection — no artifact,
  // no message. Mirror `exportCertificate`: error toast, and never a success.
  it('toasts an error instead of throwing silently when the download trigger fails', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => {
      throw new Error('blob URL unavailable');
    });

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download evidence bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/could not be written/i);
      expect(toast).toContain('blob URL unavailable');
    });
    // The failure must NOT be reported as success, and nothing was clicked.
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').not.toContain(
      'Evidence bundle downloaded',
    );
    expect(clickSpy).not.toHaveBeenCalled();
  });

  // ─── LOW (re-review): a throwing synchronous CSV build must not wedge ───────
  // The busy latch was set BEFORE the synchronous `buildTelemetryCsv` but
  // OUTSIDE any try, so a throw there left `exportBusyRef` true forever:
  // every later click on either export button hit the entry guard and
  // returned silently — both buttons dead, no message. Pin: the build's
  // throw is toasted, the latch is cleared, and a second click works.
  it('clears the busy latch when the synchronous CSV build throws — a second click works', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.ringFrames = frames(2);
    signedExport.impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));
    // Make the REAL buildTelemetryCsv throw on its first call only: an
    // unreadable ring (getCount throws). The second click reads a healthy
    // ring again.
    const healthyGetCount = signedExportRingGetCount;
    let throwOnce = true;
    signedExportRingGetCount = () => {
      if (throwOnce) {
        throwOnce = false;
        throw new Error('ring read failed');
      }
      return healthyGetCount();
    };

    try {
      await mountCertificate(record());
      fireEvent.click(screen.getByLabelText('Download evidence bundle'));

      await waitFor(() => {
        const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
        expect(toast).toMatch(/could not be written/i);
        expect(toast).toContain('ring read failed');
      });
      expect(clickSpy).not.toHaveBeenCalled();

      // The latch must be clear: a second click runs the whole handler and
      // downloads. (Pre-fix this click was swallowed by the stuck latch and
      // the button stayed dead for the modal's lifetime.)
      fireEvent.click(screen.getByLabelText('Download evidence bundle'));
      await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    } finally {
      signedExportRingGetCount = healthyGetCount;
    }
  });

  // ─── LOW (re-review): the signed handler fails VISIBLY on a throw ───────────
  // `exportSignedCertificate` was try/finally with no catch (its sibling
  // evidence handler already had one): a throwing download trigger escaped
  // as an unhandled rejection — no artifact, no message. Pin the mirror of
  // the evidence-bundle pin above: error toast, no success claim, no click.
  it('toasts an error instead of throwing silently when the signed download trigger fails', async () => {
    signedExport.persist = { ok: true, id: 'stored-1' };
    signedExport.impl = vi.fn(async () => ({ ok: true, bundle: signedBundle }));
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => {
      throw new Error('blob URL unavailable');
    });

    await mountCertificate(record());
    fireEvent.click(screen.getByLabelText('Download RS256-signed verification bundle'));

    await waitFor(() => {
      const toast = document.getElementById('orbitdeck-toast-root')?.textContent ?? '';
      expect(toast).toMatch(/could not be written/i);
      expect(toast).toContain('blob URL unavailable');
    });
    expect(document.getElementById('orbitdeck-toast-root')?.textContent ?? '').not.toContain(
      'Signed bundle downloaded',
    );
    expect(clickSpy).not.toHaveBeenCalled();
  });
});
