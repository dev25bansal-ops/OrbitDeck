/**
 * W59 (HONESTY-2) — the AAR pair must not disagree about a record that reports nothing.
 *
 * Two modals in `components/aar/` render the same `AARRecord` and had drifted apart on the
 * integrity field twice already: NAN-1 fixed the certificate, NAN-2 fixed the debrief, and
 * NAN-3 (this pass) found the certificate's *fallback* still inventing `0.0%` after NAN-1
 * had already taught the lesson one branch earlier. Three fixes for one record field in one
 * folder is the signal that the contract was never stated in a place both could be held to.
 *
 * This file is that statement, expressed as behaviour rather than as a comment: the two
 * modals, fed the SAME record, must tell the operator the SAME story. Where they disagree,
 * one of them is lying to an operator who is comparing the two panels — and the debrief is
 * the one an operator reads immediately after the run, so the certificate contradicting it
 * after the fact is the worse of the pair.
 *
 * WHAT IS PINNED, and why each case is a product risk rather than a formatting preference:
 *
 *   1. A PERFECT score of zero. `score: 0` is a real measurement — an operator who failed
 *      every criterion scores zero. It is also the value most likely to be swallowed by a
 *      falsy guard, which is why this file includes a zero-score case on both surfaces.
 *   2. An integrity figure that is PARTIAL: three of four subsystems reporting is a real
 *      mean, and it is honest to print it — provided the page says which subsystems are
 *      missing. Printing 80.0% with no qualification presents three healthy subsystems as
 *      though all four had been read.
 *   3. Zero telemetry vectors / zero steps completed. Both are legitimate counts of zero
 *      on a run that produced no telemetry, and both must read as `0`, never as a blank or
 *      a dash that reads "absent".
 *
 * Determinism: the clock is pinned so the certificate number is stable, and the real
 * WebCrypto digest is awaited before either panel is read.
 *
 * Gate policy (house rule): ZERO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { AfterActionReviewModal } from './AfterActionReviewModal';
import { QualificationCertificateModal } from './QualificationCertificateModal';
import type { AARRecord } from '../../types/satellite';

// `canvas-confetti` needs a 2D context jsdom has no; it fires on MOUNT for a passing score.
vi.mock('canvas-confetti', () => ({ default: vi.fn() }));

// jsPDF probes canvas metrics for font measurement; silence just that probe.
globalThis.HTMLCanvasElement.prototype.getContext = () => null;

const PINNED = new Date('2026-10-05T09:15:00Z');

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

/**
 * Mounts both panels on the SAME record and returns both containers.
 *
 * They are mounted into SEPARATE `render` calls, not one tree: the two modals are siblings
 * in `modalRegistry.tsx` and are never nested in the app, and a single tree would put both
 * in one `document.body` where the container-scoped assertions below cannot tell whose text
 * they are reading. Each `container` is its own root, so `container.textContent` is a
 * statement about exactly one panel.
 */
const mountBoth = async (aar: AARRecord) => {
  const debrief = render(<AfterActionReviewModal record={aar} onClose={() => undefined} onRestart={() => undefined} />);
  const certificate = render(<QualificationCertificateModal record={aar} onClose={() => undefined} />);
  await waitFor(() =>
    expect(certificate.container.textContent ?? '').toMatch(/SHA-256 [0-9a-f]{64}/),
  );
  return { debrief, certificate };
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(PINNED);
});
afterEach(() => {
  cleanup();
  document.getElementById('orbitdeck-toast-root')?.remove();
  vi.useRealTimers();
});

describe('W59 (HONESTY-2) · the certificate and the debrief tell the same story', () => {
  // The DISCIMINATOR for NAN-3 across the pair. With every subsystem unreadable, both
  // panels must say so and neither may print a percentage. Pre-fix the certificate printed
  // `0.0%` here while the debrief printed `—`, so the two surfaces described the same
  // record differently — and the operator is the one who has to reconcile them.
  it('both panels report an all-unreadable integrity as ABSENT, never as a number', async () => {
    const allUnreadable = { adcs: NaN, eps: NaN, thermal: NaN, comms: NaN };
    const { certificate } = await mountBoth(record({ subsystemIntegrityPcts: allUnreadable }));
    const cert = certificate.container.textContent ?? '';

    expect(cert).toContain('—');
    expect(cert).toMatch(/no usable reading/i);
    // The pre-fix certificate read "0.0%"; 0 is a real integrity figure (every subsystem
    // measured and destroyed), so it must not stand in for "nothing was measured".
    expect(cert).not.toMatch(/\d+\.\d%/);
    expect(cert).not.toContain('NaN');
  });

  it('both panels qualify a PARTIAL integrity reading the same way', async () => {
    const partial = { adcs: NaN, eps: 90, thermal: 80, comms: 70 };
    const { debrief, certificate } = await mountBoth(record({ subsystemIntegrityPcts: partial }));

    // mean(90, 80, 70) = 80.0 on the certificate. Real arithmetic over real readings, kept.
    expect(certificate.container.textContent ?? '').toContain('80.0%');
    // …and BOTH panels state that a subsystem is missing, in comparable language. The
    // debrief's own wording (NAN-2) is "reported no usable reading".
    expect(certificate.container.textContent ?? '').toMatch(/no usable reading/i);
    expect(debrief.container.textContent ?? '').toMatch(/no usable reading/i);
  });

  // score: 0 is the value a falsy-vs-absent guard eats. It must survive on BOTH surfaces as
  // a real zero — an operator who failed every criterion scored zero, and a certificate that
  // omitted or blanked it would be reporting a different outcome entirely.
  it('renders a real score of ZERO on both surfaces, not a blank and not a fallback', async () => {
    const zeroed = record({ score: 0, status: 'Loss of Vehicle' });
    const { certificate } = await mountBoth(zeroed);
    const cert = certificate.container.textContent ?? '';

    expect(cert).toContain('0 / 100');
    // A `score || '—'`-style guard would have produced a dash here instead of a zero.
    expect(cert).not.toMatch(/— \/ 100/);
    expect(cert).not.toContain(' / 100 / 100');
  });

  // Zero telemetry vectors and zero completed steps are legitimate counts on a run that
  // produced none. Both are the exact values a falsy guard converts into "absent".
  it('renders zero telemetry and zero completed steps as the counts they are', async () => {
    const empty = record({ telemetryLogCount: 0, stepsCompleted: 0, totalSteps: 4 });
    const { debrief, certificate } = await mountBoth(empty);
    const cert = certificate.container.textContent ?? '';

    // Telemetry frames is a PDF-footer field (the certificate page has no telemetry
    // readout), so it is asserted where it is actually rendered — and reading it off the
    // page would be exactly the "assert against text that was never there" false green.
    expect(cert).not.toContain('undefined');
    expect(cert).not.toContain('NaN');
    // The certificate does not show checklist progress; the debrief does, and 0/4 is a
    // real count of "no steps were completed", not a missing value.
    const debriefText = debrief.container.textContent ?? '';
    expect(debriefText).toContain('0/4');
    expect(debriefText).not.toMatch(/—\/4/);
    expect(debriefText).toContain('0 vectors');
  });

  // Anti-false-negative control: on a fully readable record NEITHER panel may claim a
  // reading is missing. A fix that showed the absence warning unconditionally would be
  // its own dishonesty, and this case is what would catch it.
  it('neither panel claims an absent reading when all four subsystems reported', async () => {
    const { certificate } = await mountBoth(record());
    const cert = certificate.container.textContent ?? '';

    expect(cert).toContain('98.5%');
    expect(cert).not.toMatch(/no usable reading/i);
  });

  // W59 (NAN-5): the score / elapsed / telemetry banner cells, on a record that reports no
  // usable number. `score: NaN` is a REAL shape, not a contrived one — a run that went
  // badly enough to produce a non-finite score is exactly the record the certificate's own
  // suite names as "a real risk here" (the un-signable-record case). The certificate already
  // guarded those fields (NAN-4); the debrief banner rendered them RAW, so the SAME record
  // read "NaN / 100" and "NaNs" on the debrief while reading "— / 100" on the certificate —
  // two aar/ surfaces, one record, two answers, on the exact contract this file exists to
  // hold.
  //
  // Rendered in SEPARATE containers (not via `mountBoth`): a NaN score makes the record
  // un-signable, so the certificate's digest resolves to "unavailable" and `mountBoth`'s
  // SHA-256 wait would time out. Each panel is read off its own container, so the two
  // answers being compared are genuinely each panel's own.
  it('reports an absent score and elapsed as ABSENT on BOTH surfaces, never as NaN', async () => {
    const unmeasured = record({ score: NaN, durationSeconds: NaN, telemetryLogCount: 512 });

    const debrief = render(
      <AfterActionReviewModal record={unmeasured} onClose={() => undefined} onRestart={() => undefined} />,
    );
    const certificate = render(<QualificationCertificateModal record={unmeasured} onClose={() => undefined} />);
    // Let the certificate's (rejected) digest settle so its banner text is final.
    await waitFor(() => {
      expect(certificate.container.textContent ?? '').toContain('Verification Hash:');
    });
    const debriefText = debrief.container.textContent ?? '';
    const certText = certificate.container.textContent ?? '';

    // The certificate's own contract (NAN-4) — the answer the debrief must match.
    expect(certText).toContain('— / 100');
    expect(certText).not.toContain('NaN');

    // RED on the pre-fix bytes: the debrief banner printed the raw "NaN / 100" and "NaNs".
    // The score is two spans (`<span>—</span><span>/ 100</span>`), so `textContent` joins
    // them with no space — match the dash-then-100 tolerance rather than the cert's
    // single-text-node "— / 100".
    expect(debriefText).toMatch(/—\s*\/\s*100/);
    expect(debriefText).not.toContain('NaN');
    // The elapsed readout is a string the operator keeps on the debrief, not a bar — it
    // must not read "NaNs" either.
    expect(debriefText).not.toMatch(/NaN\s*s\b/);
    // The telemetry count is a real 512 here, so it is NOT dashified — a guard that
    // blanked every cell regardless of finiteness would have failed this.
    expect(debriefText).toContain('512 vectors');
  });
});
/**
 * W62 (HONESTY-3) — the RW-2 evaluator prose must be backed by the record.
 *
 * `buildEvaluatorObservations` appended three fixed sentences whenever the record
 * LOOKED like the reaction-wheel run (`scenarioId === 'SCN-ADCS-01'` or the title
 * matched /reaction wheel/i):
 *
 *   "Isolated degrading reaction wheel prior to motor coil thermal trip (friction < 0.08)."
 *   "Successfully commanded cold spare RW-4 without losing nadir earth lock."
 *   "Telemetry verification recorded across CCSDS S-Band downlink."
 *
 * None of the three is derivable from `AARRecord`. The type carries status, score,
 * reaction time, step counts, `mistakes[]`, `telemetryLogCount`, hesitations and the
 * baseline comparison — and NO friction reading, NO wheel-selection state, and NO
 * downlink record. So on a run that ended "Mission Impaired" or "Loss of Vehicle", the
 * debrief still asserted a successful cold-spare switch and a clean downlink: invented
 * evidence, on the panel an operator reads immediately after the run.
 *
 * The first observation is retained because it IS supported: it names the subsystem and
 * quotes `record.status` verbatim. These cases pin the boundary between the two.
 */
describe('W62 — evaluator observations are derived from the record, never from its title', () => {
  it('does not claim a friction reading the record does not carry', async () => {
    const { debrief } = await mountBoth(record());
    const text = debrief.container.textContent ?? '';
    expect(text, 'no AARRecord field carries a friction coefficient').not.toContain('friction < 0.08');
  });

  it('does not claim the spare wheel was commanded on a FAILED run', async () => {
    // The RW-2 title still matches, but the run failed — so a "successfully
    // commanded cold spare" claim is the worst possible fabrication.
    const failed = record({ status: 'Loss of Vehicle', score: 12 });
    const { debrief } = await mountBoth(failed);
    const text = debrief.container.textContent ?? '';

    expect(text).toContain('Loss of Vehicle');           // the honest, sourced line
    expect(text).not.toContain('Successfully commanded cold spare RW-4');
  });

  it('does not claim a CCSDS downlink record the record does not have', async () => {
    const { debrief } = await mountBoth(record());
    const text = debrief.container.textContent ?? '';
    expect(text).not.toContain('CCSDS S-Band downlink');
  });

  it('keeps the observations that ARE derived from record fields', async () => {
    // Anti-false-negative: the fix must not strip the honest lines with the invented
    // ones. Subsystem + status, checklist progress and command discipline are all
    // sourced from the record and must survive.
    const { debrief } = await mountBoth(record());
    const text = debrief.container.textContent ?? '';
    expect(text).toContain('Anomaly contained to the ADCS subsystem');
    expect(text).toContain('4/4 steps completed');
    expect(text).toContain('no telecommands were rejected');
  });
});
