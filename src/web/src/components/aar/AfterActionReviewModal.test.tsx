/**
 * W59 — first component suite for `AfterActionReviewModal.tsx`.
 *
 * This modal had NO test anywhere in the repo, so at 20 % statements it was the least-
 * covered component under `components/` — and it is the panel an operator reads IMMEDIATELY
 * after a training run, carrying the debrief's two honesty contracts. Its sibling in this
 * folder (`QualificationCertificateModal`) is at 97 % and pins the same two concerns from
 * the other side; this file is where the DEBRIEF side of each is pinned, because the two
 * modals render the same `AARRecord` fields and had drifted apart on both.
 *
 * What is pinned, and why each is a fact rather than smoke:
 *
 *   1. THE BASELINE IS STILL QUALIFIED (W59/ISS-14). `DEFAULT_AAR_BASELINE` (95 s expert /
 *      165 s average) is a SELF-REPORTED PLANNING ESTIMATE with `basis: 'planning_estimate'`.
 *      The regression this guards is specific and real: an earlier revision rendered
 *      "Senior Flight Controller Baseline (ISTRAC standard)" — an institutional attribution
 *      that no artifact in the repo supports. The certificate suite pins the absence of a
 *      standards body on the CERTIFICATE; this file pins it on the DEBRIEF, and pins the
 *      qualifier's presence, because that is where an operator forms their impression of
 *      what the 95 s figure means.
 *
 *   2. NO UNREADABLE READING IS RENDERED AS A NUMBER (W59/NAN-2). The sibling modal fixed
 *      this class of defect for the certificate (W59/NAN-1); this panel renders the same
 *      untrusted fields side by side and had been missed. Measured before the fix: a record
 *      carrying `adcs: NaN` rendered the literal string "NaN%" in the integrity grid, and a
 *      non-finite `expertTimeSeconds` produced `width: NaN%` — an invalid CSS length, so the
 *      bar silently rendered at ZERO width while its LABEL still read "NaNs". That second
 *      one is the worse defect: an absent measurement drawn as a complete, correctly-proportioned
 *      comparison, which is exactly the false precision ISS-14 exists to remove.
 *
 *   3. EVERY CONTROL IS NAMED AND REACHABLE (W59/A11Y-2). Measured before the fix: all four
 *      buttons — including the icon-only close — had `aria-label: null`, so a screen-reader
 *      user heard "button" four times with no way to tell Close from Re-run from Certificate.
 *
 * House rules: ZERO jest-dom matchers (see AlarmHistoryModal.test.tsx); complete `AARRecord`
 * literals, no `as unknown as`; every negative claim is measured against a non-empty corpus
 * first, per the rule that a scan matching nothing must fail loudly rather than pass vacuously.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AfterActionReviewModal } from './AfterActionReviewModal';
import { SAMPLE_AAR_RECORD } from '../../data/sampleAarRecord';
import type { AARRecord } from '../../types/satellite';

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

const noop = () => undefined;

/** Whole-modal text, whitespace-collapsed — for "this string is NOT on the panel" claims. */
const renderedText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

const mountAar = (aar: AARRecord, props: Partial<{ onClose: () => void; onRestart: () => void; onOpenCertificate: () => void }> = {}) =>
  render(
    <AfterActionReviewModal
      record={aar}
      onClose={props.onClose ?? noop}
      onRestart={props.onRestart ?? noop}
      {...(props.onOpenCertificate === undefined ? {} : { onOpenCertificate: props.onOpenCertificate })}
    />,
  );

afterEach(() => {
  cleanup();
  document.getElementById('orbitdeck-toast-root')?.remove();
});

// ─── the honesty contract the debrief panel exists to preserve (ISS-14) ─────────
describe('W59 · the baseline is qualified, and attributed to nothing', () => {
  it('qualifies the baseline as a planning estimate on the block AND on both rows', () => {
    mountAar(record());
    const text = renderedText();

    // The block-level statement covers the whole comparison…
    expect(text).toMatch(/planning estimate/i);
    // …and each of the two baseline rows carries its own qualifier, so a reader who
    // looks at a single row in isolation still sees that 95 s is not a measurement.
    expect(text).toMatch(/Senior Flight Controller Baseline \(planning estimate/i);
    expect(text).toMatch(/Average Operator \(planning estimate/i);

    // The regression this pins: the row used to read
    // "Senior Flight Controller Baseline (ISTRAC standard)" — an institutional
    // attribution no artifact in this repo supports.
    expect(text).not.toMatch(/istrac|nasa|esa|ntrs|sfrm|ecss|ground truth/i);
    expect(text).not.toMatch(/in accordance with/i);
  });

  it('says the figures are not a measured standard, in the operator\'s own words', () => {
    mountAar(record());
    const text = renderedText();
    expect(text).toContain('not a measured standard');
    // Measured first: a negative claim over an empty panel proves nothing.
    expect(text.length).toBeGreaterThan(300);
  });

  it('falls back to "basis not stated" — never a measurement claim — for an unlabelled record', () => {
    mountAar(
      record({
        seniorBaselineComparison: {
          expertTimeSeconds: 95,
          averageOperatorTimeSeconds: 165,
          userTimeSeconds: 90,
        },
      }),
    );
    const text = renderedText();
    expect(text).toMatch(/basis not stated/i);
    // The qualifier became UNSTATED, not wrong: the panel must still refuse to call the
    // figures measured. Scoped to the basis wording rather than the whole page, because
    // the block-level sentence "…not a measured standard." is correct on this record too
    // and its presence is the point.
    expect(text).not.toMatch(/planning estimate/i);
    expect(text).toContain('not a measured standard');
  });

  it('contains no compliance or regulatory claim anywhere on the panel', () => {
    mountAar(record());
    // Whole-page corpus, measured before any negative claim about it. Not a leaf walk:
    // `document.body.textContent` is used because a text node whose parent also has
    // element children never appears in a leaf-only scan, and a claim spliced there
    // would pass a narrower check (the ISS-14 hole proven in the certificate suite).
    const text = renderedText();
    expect(text.length).toBeGreaterThan(300);

    // No word boundaries: `textContent` joins adjacent elements with NO separator, so
    // `<b>Automated evaluation</b><i>ISO 27001</i>` reads "evaluationISO 27001" and a
    // leading `\b` cannot match there — the pattern would scan the whole panel and
    // provably never fire.
    const banned = [/gdpr/i, /hipaa/i, /ccpa/i, /iso ?\d/i, /regulatory/i, /certified/i, /compliant/i];
    const offenders = banned.filter((re) => re.test(text)).map(String);
    expect(offenders, `compliance claim on the debrief panel: ${JSON.stringify(offenders)}`).toEqual([]);
  });
});

// ─── untrusted record fields never render as a number (NAN-2) ────────────────────
describe('W59 · an unreadable subsystem reading is reported as absent, not invented', () => {
  it('never renders NaN% or Infinity% from a non-finite integrity reading', () => {
    mountAar(record({ subsystemIntegrityPcts: { adcs: NaN, eps: 96, thermal: 98, comms: 100 } }));
    const text = renderedText();

    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
    // The absent reading is marked, and SAYS it is absent — an operator must not read
    // "—" as a subsystem that measured zero.
    expect(text).toContain('—');
    expect(text).toMatch(/no usable reading/i);
  });

  it('shows a dash for EVERY non-finite reading, not just the first', () => {
    mountAar(record({ subsystemIntegrityPcts: { adcs: NaN, eps: Infinity, thermal: -Infinity, comms: 100 } }));
    const text = renderedText();
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
    // Three bad readings, one survivor — the grid must not average or clamp any of them.
    expect((text.match(/—/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it('gives a non-finite baseline an EMPTY bar, never an invalid CSS width', () => {
    mountAar(
      record({
        seniorBaselineComparison: {
          expertTimeSeconds: NaN,
          averageOperatorTimeSeconds: 165,
          userTimeSeconds: 90,
          basis: 'planning_estimate',
        },
      }),
    );

    // W59 (NAN-2): how this is detected matters, and the obvious assertion is WRONG.
    // `width: NaN%` is not a valid CSS length, and React/jsdom DROP the whole style
    // declaration rather than emitting it — verified against the pre-fix code, where a
    // query for inline widths returned only the two GOOD bars ("50%", "91.67%") and the
    // broken one was simply ABSENT. So a scan asserting "every inline width parses as a
    // percentage" passes on exactly the code it was written to catch: the missing bar is
    // invisible to it.
    //
    // The assertion is therefore on the bar that must EXIST. Each of the three benchmark
    // bars carries a colour, and the senior-baseline bar is the info-token one; a dropped
    // declaration removes it from the DOM altogether.
    //
    // PALETTE PIN UPDATE (I8): this bar used to be located by `bg-sky-500`. The modal now
    // wears the cockpit tokens, so the senior-baseline bar is `bg-mcc-info` (sky → mcc-info
    // on the token ladder). Same structural pin — the class changed, the contract did not.
    // Scoped to `.h-full` because the footer CTA also carries `bg-mcc-info`; only the bar
    // FILL carries h-full, so the length-1 contract still names exactly one element.
    const skyBars = Array.from(document.querySelectorAll<HTMLElement>('.h-full.bg-mcc-info'));
    // Measured first: a query matching nothing is exactly how this defect hides.
    expect(skyBars.length, 'the senior-baseline bar is missing from the DOM entirely').toBe(1);

    // …and the bar that IS there carries a real, finite width — the empty track, never
    // an invented proportion.
    const width = skyBars[0].style.width;
    expect(width, 'bar width is not a valid CSS length').toMatch(/^\d+(\.\d+)?%$/);
    expect(width).not.toContain('NaN');
    expect(Number.parseFloat(width)).toBe(0);

    // The label agrees with the empty bar rather than claiming a number.
    expect(document.body.textContent ?? '').toContain('—');
  });

  it('keeps the readable readings readable — the fix drops bad values, it does not blank the panel', () => {
    mountAar(record({ subsystemIntegrityPcts: { adcs: NaN, eps: 96, thermal: 98, comms: 100 } }));
    const text = renderedText();
    // EPS/THERMAL/COMMS were perfectly good readings and must still be shown. A "fix" that
    // dropped the whole grid on one bad value would pass every assertion above.
    expect(text).toContain('96%');
    expect(text).toContain('98%');
    expect(text).toContain('100%');
  });
});

// ─── every control is named (A11Y-2) ─────────────────────────────────────────────
describe('W59 · every control on the debrief panel is named and reachable', () => {
  it('names all four controls, including the icon-only close', () => {
    mountAar(record());
    // A screen reader announcing "button" four times with no distinction is the defect
    // being pinned; the corpus is measured first so an empty panel cannot pass this.
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBe(4);

    const names = buttons.map((b) => b.getAttribute('aria-label') ?? (b.textContent ?? '').trim());
    for (const name of names) expect(name.length, 'an unnamed control on the debrief panel').toBeGreaterThan(0);

    // The close button carries NO visible text — an icon-only control is exactly the one
    // that needs the explicit label, and the one that had none.
    const close = screen.getByRole('button', { name: 'Close after-action review' });
    expect(close.getAttribute('aria-label')).toBe('Close after-action review');
    expect((close.textContent ?? '').trim()).toBe('');
  });

  it('routes each control to its own handler', () => {
    const onClose = vi.fn();
    const onRestart = vi.fn();
    mountAar(record(), { onClose, onRestart });

    act(() => { screen.getByRole('button', { name: 'Close after-action review' }).click(); });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => { screen.getByRole('button', { name: 'Re-run Scenario' }).click(); });
    expect(onRestart).toHaveBeenCalledTimes(1);

    act(() => { screen.getByRole('button', { name: 'Return to Console' }).click(); });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('hands ZERO dialog roles to the shared Modal host (D-43 layering contract)', () => {
    const { container } = mountAar(record());
    // The slot in `modalRegistry.tsx` wraps this in the shared <Modal>, which owns
    // role="dialog" / aria-modal / the focus trap. A second dialog role here would be two
    // competing dialogs with the same name.
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
  });
});

// ─── I8: the cockpit palette, pinned ────────────────────────────────────────────
//
// The defect this suite is named for: commit 98b656f4 converted twelve modals to
// the MCC token palette and this panel was missed. It still rendered a slate/emerald
// light-island shell (`bg-slate-900`, `rounded-xl`, `bg-emerald-500` bars) directly
// over the #070c15 console, so the debrief an operator reads right after a run looked
// like a different product from the rulebook/CCSDS/co-pilot modals beside it, and its
// status colours bypassed the severity ladder (see mccPaletteContract.test.ts).
//
// Asserted at the CLASS level for the reason mccPaletteContract documents: jsdom
// resolves class strings, not colours, so a rendered colour assertion cannot tell
// `text-slate-400` from `text-mcc-dim`. The reference implementations are
// FlightOpsRulebookModal / CCSDSPacketInspectorModal, whose suites pin the same way.
describe('I8 · the debrief wears the cockpit palette, exactly like the converted modals', () => {
  it('forbids the light-island palette and the pre-conversion shell classes', () => {
    const { container } = mountAar(record());
    const html = container.innerHTML;

    // Non-vacuity measured FIRST: the sweep below must scan a rendered modal, not an
    // empty container (a scan matching nothing passes every absence check).
    expect(html.length).toBeGreaterThan(2000);

    const forbidden = [
      'bg-white',
      'bg-slate-',
      'text-slate-',
      'border-slate-',
      'bg-emerald-',
      'text-emerald-',
      'bg-sky-',
      'text-sky-',
      'bg-rose-',
      'text-rose-',
      'bg-amber-',
      'text-amber-',
      'bg-indigo-',
      'text-indigo-',
      'rounded-2xl',
      'rounded-xl',
      'rounded-full',
      'rounded-lg',
      'hover:bg-white',
    ];
    const offenders = forbidden.filter((cls) => html.includes(cls));
    expect(
      offenders,
      `light-island classes survived in the debrief modal: ${JSON.stringify(offenders)}`,
    ).toEqual([]);
  });

  it('uses shared dark chrome, a distinct reading area, and one primary action', () => {
    const { container } = mountAar(record());
    const shell = container.querySelector('.fixed.inset-0.z-50.od-dialog-backdrop');
    expect(shell).not.toBeNull();
    expect(shell!.querySelector('.od-dialog-surface > .od-dialog-header')).not.toBeNull();
    expect(shell!.querySelector('.evidence-body .evidence-metrics')).not.toBeNull();
    const primary = screen.getByRole('button', { name: 'View Official Certificate' });
    expect(primary.closest('footer')).not.toBeNull();
    expect(container.querySelectorAll('.od-control-primary')).toHaveLength(1);
    expect(primary.classList.contains('od-control-primary')).toBe(true);
  });

  it('styles status from the record rather than interpreting every result as nominal', () => {
    const mounted = mountAar(record({ isSynthetic: true }));
    expect(screen.getByText('SYNTHETIC — DEMO RUN').classList.contains('text-mcc-caution')).toBe(true);
    expect(screen.getByText('Status: Recovered').classList.contains('text-mcc-nominal')).toBe(true);
    mounted.unmount();
    mountAar(record({ status: 'Loss of Vehicle' }));
    expect(screen.getByText('Status: Loss of Vehicle').classList.contains('text-mcc-critical')).toBe(true);
  });

  it('keeps all four keyboard controls on the shared focus styling', () => {
    mountAar(record());
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      expect(button.matches('.od-control, .od-icon-button')).toBe(true);
      expect(button.tabIndex).toBe(0);
      expect(button.className).not.toContain('outline-none');
    }
  });
});

// ─── the certificate hand-off ───────────────────────────────────────────────────
describe('W59 · the certificate button opens the viewer, or says plainly that it cannot', () => {
  it('calls onOpenCertificate when the registry supplied one', () => {
    const onOpenCertificate = vi.fn();
    mountAar(record(), { onOpenCertificate });
    act(() => { screen.getByRole('button', { name: /View Official Certificate/i }).click(); });
    expect(onOpenCertificate).toHaveBeenCalledTimes(1);
  });

  it('does NOT claim a certificate was produced when the viewer is unavailable', () => {
    // No `onOpenCertificate` — the fallback branch. It writes nothing, encrypts nothing
    // and arms nothing; an older string claimed "encrypted and ready for certification",
    // describing a pipeline this branch never ran (a false-success claim, not a rewording).
    mountAar(record());
    act(() => { fireEvent.click(screen.getByRole('button', { name: /View Official Certificate/i })); });

    const toast = document.getElementById('orbitdeck-toast-root');
    const message = (toast?.textContent ?? '').toLowerCase();
    expect(message).not.toContain('encrypted');
    expect(message).not.toContain('ready for certification');
    expect(message).toMatch(/could not be opened|no certificate is available/i);
  });
});

// ─── numbers that reach the operator trace to the record ────────────────────────
describe('W59 · every operator-visible number traces to a record field', () => {
  it('renders the score, status, elapsed time and checklist progress from the record', () => {
    mountAar(record({ score: 73, status: 'Recovered', durationSeconds: 128, stepsCompleted: 3, totalSteps: 5 }));
    const text = renderedText();
    expect(text).toContain('73');
    expect(text).toContain('128s');
    expect(text).toContain('3/5');
    expect(text).toContain('Recovered');
    // Nothing carried over from the default fixture.
    expect(text).not.toContain('91');
  });

  it('builds the evaluator observations from the record, not from a fixed script', () => {
    mountAar(record({ scenarioId: 'SCN-EPS-07', mistakes: ['Bus undervoltage command rejected'] }));
    const text = renderedText();
    // The identify line names the subsystem parsed from the scenario id…
    expect(text).toContain('EPS subsystem');
    // …and the command-discipline line reports the REAL rejection rather than the
    // zero-rejections sentence that used to be shown for every scenario.
    expect(text).toContain('Bus undervoltage command rejected');
    expect(text).not.toContain('no telecommands were rejected');
  });

  it('distinguishes a recovered run from an impaired run in the report summary', () => {
    const checkOutcome = (aar: AARRecord, tone: string) => {
      const mounted = mountAar(aar);
      const summary = within(screen.getByRole('region', { name: 'Run outcome' }));
      const score = summary.getByText('Operator Readiness Score', { selector: 'dt' });
      const scoreText = score.parentElement?.querySelector('dd')?.textContent?.trim();
      expect(scoreText).toBe(`${aar.score} / 100`);
      expect(summary.getByText(`Status: ${aar.status}`).classList.contains(tone)).toBe(true);
      return mounted;
    };

    checkOutcome(record({ score: 91, status: 'Recovered' }), 'text-mcc-nominal').unmount();
    checkOutcome(record({ score: 40, status: 'Mission Impaired' }), 'text-mcc-caution');
  });
});
// ─── durability of THIS run ──────────────────────────────────────────────────
//
// The AAR used to live only in `twinStore` and vanish on reload: the durable
// server store, the certificate verify and the signed export all shipped, and
// none of them ever received a record from this client. `handleScenarioComplete`
// now persists the record and stores the outcome, which this panel reads.
//
// The claim under test is NOT "a POST happened" (that is `aarPersist.test.ts`).
// It is that the panel tells the operator the TRUTH about durability: a stored
// run shows the id a reviewer can look up; a run with no gateway says so plainly
// rather than implying it was saved; and the in-flight state says "saving", never
// a fabricated "saved". `twinStore` is mocked at the boundary so the panel's
// render is what is asserted, independent of the network layer.
describe('durability — the panel reports what actually happened to the record', () => {
  const withPersist = (persist: unknown): void => {
    vi.doMock('../../state/twinStore', () => ({
      twinStore: {
        getLastAarPersist: () => persist,
        subscribeAar: () => () => undefined,
      },
    }));
  };

  it('shows the stored id when the record was written', async () => {
    withPersist({ ok: true, id: '835ad16b-aaaa-bbbb-cccc-1234567890ab', storedAt: '2026-11-30T04:00:00Z' });
    vi.resetModules();
    const { AfterActionReviewModal: Fresh } = await import('./AfterActionReviewModal');
    render(
      <Fresh record={record()} onClose={noop} onRestart={noop} />,
    );
    const text = renderedText();
    expect(text).toContain('Stored run');
    // The short id is what a reviewer cites; the full uuid is not shown.
    expect(text).toContain('835ad16b');
    vi.doUnmock('../../state/twinStore');
  });

  it.each([
    { persist: null, control: 'Saving record…' },
    { persist: { ok: true, id: '835ad16b-aaaa-bbbb-cccc-1234567890ab', storedAt: '2026-11-30T04:00:00Z' }, control: 'Stored run:' },
  ])('shows $control for a real record but never for the worked example', async ({ persist, control }) => {
    withPersist(persist);
    try {
      vi.resetModules();
      const { AfterActionReviewModal: Fresh } = await import('./AfterActionReviewModal');
      const ordinary = record({ score: 71 });
      const { rerender } = render(<Fresh record={ordinary} onClose={noop} onRestart={noop} />);
      expect(renderedText()).toContain(control);
      expect(renderedText()).not.toContain('Display only');

      rerender(<Fresh record={SAMPLE_AAR_RECORD} onClose={noop} onRestart={noop} />);
      const text = renderedText();
      expect(text).toContain(SAMPLE_AAR_RECORD.scenarioTitle);
      expect(text).toContain('SYNTHETIC — DEMO RUN');
      expect(text).not.toMatch(/Saving record|Stored run:|835ad16b/);
      expect(text).toContain('Display only — not stored');
    } finally {
      vi.doUnmock('../../state/twinStore');
    }
  });

  it('says plainly that a run with no gateway was NOT stored', async () => {
    withPersist({ ok: false, reason: 'no-token' });
    vi.resetModules();
    const { AfterActionReviewModal: Fresh } = await import('./AfterActionReviewModal');
    render(<Fresh record={record()} onClose={noop} onRestart={noop} />);
    const text = renderedText();
    expect(text).toContain('Not stored');
    // Crucially it must NOT claim the run was stored.
    expect(text).not.toContain('Stored run');
    vi.doUnmock('../../state/twinStore');
  });

  it('renders the in-flight state as "saving", never as a fabricated "saved"', async () => {
    withPersist(null);
    vi.resetModules();
    const { AfterActionReviewModal: Fresh } = await import('./AfterActionReviewModal');
    render(<Fresh record={record()} onClose={noop} onRestart={noop} />);
    const text = renderedText();
    expect(text).toContain('Saving');
    expect(text).not.toContain('Stored run');
    vi.doUnmock('../../state/twinStore');
  });
});
