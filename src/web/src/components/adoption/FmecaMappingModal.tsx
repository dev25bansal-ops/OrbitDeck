/** A local first pass for pilot scoping. Keep unmatched lines visible alongside
 * the candidates: the mapper does not verify spacecraft coverage. */
import React, { useRef, useState } from 'react';
import { ClipboardCheck, X, ListChecks, CircleAlert, ArrowRight, Download, LockKeyhole } from 'lucide-react';
import { formatFmecaCoverageNotes, mapFmeca, SHIPPED_FAULTS, type FmecaReport } from '../../data/fmecaMapping';

export interface FmecaMappingModalProps {
  onClose: () => void;
  /** Route to the adoption guide for the "what now" step. */
  onOpenAdoption?: () => void;
}

const SAMPLE_LINES = [
  'POWER_RAIL_FAILURE',
  'Dropout on the downlink',
  'Solar array deployment hinge stuck',
].join('\n');

function downloadCoverageNotes(report: FmecaReport): void {
  const blob = new Blob([formatFmecaCoverageNotes(report)], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'orbitdeck-pilot-coverage.txt';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Let the browser start the download before releasing the Blob.
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const FmecaMappingModal: React.FC<FmecaMappingModalProps> = ({ onClose, onOpenAdoption }) => {
  const [raw, setRaw] = useState('');
  const [report, setReport] = useState<FmecaReport | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hasInput = raw.trim() !== '';

  const mappedRows = report?.matches.filter((m) => m.mapped) ?? [];
  const unmappedRows = report?.matches.filter((m) => !m.mapped) ?? [];

  return (
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
      <div className="od-dialog-surface od-public flex max-h-[min(54rem,calc(100dvh-2rem))] w-full max-w-5xl flex-col overflow-hidden border-brief-line bg-brief-paper text-brief-ink [color-scheme:light]">
        <header className="od-dialog-header flex shrink-0 items-start justify-between gap-3 border-brief-line bg-brief-sheet px-4 py-4 sm:gap-6 sm:px-6 sm:py-5">
          <div className="min-w-0">
            <p className="mb-1 flex items-center gap-2 text-sm font-semibold text-brief-mark">
              <ClipboardCheck className="size-4 shrink-0" aria-hidden="true" /> Pilot scoping
            </p>
            <h2 className="font-display text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">Map your FMECA</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-brief-muted sm:text-base">
              Compare your failure modes with OrbitDeck’s fault models to scope a pilot.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close FMECA mapping" className="od-public-button size-11 shrink-0 p-0">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] lg:gap-6">
            <section className="min-w-0 rounded-lg border border-brief-line bg-brief-sheet p-4 sm:p-5">
              <label htmlFor="fmeca-input" className="block text-lg font-semibold">
                Your failure modes <span className="text-sm font-normal text-brief-muted">— one per line</span>
              </label>
              <textarea
                ref={inputRef}
                id="fmeca-input"
                aria-describedby="fmeca-input-privacy"
                value={raw}
                onChange={(e) => {
                  setRaw(e.target.value);
                  setReport(null);
                }}
                autoComplete="off"
                spellCheck={false}
                rows={5}
                placeholder={"One failure mode per line, for example:\nPOWER_RAIL_FAILURE\nDropout on the downlink"}
                className="mt-3 block min-h-28 w-full min-w-0 resize-y rounded-md border border-brief-line bg-brief-paper p-3 font-mono text-base leading-relaxed text-brief-ink"
              />
              <p id="fmeca-input-privacy" className="mt-3 flex items-start gap-2 text-sm leading-relaxed text-brief-muted">
                <LockKeyhole className="mt-0.5 size-4 shrink-0 text-brief-mark" aria-hidden="true" />
                <span>Mapping stays in this tab. OrbitDeck does not upload or save what you enter. Downloaded notes include your input; redact it before sharing.</span>
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setReport(mapFmeca(raw.split('\n')))}
                  disabled={!hasInput}
                  className="od-public-button od-public-primary"
                >
                  Map my FMECA <ArrowRight className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRaw(SAMPLE_LINES);
                    setReport(null);
                    inputRef.current?.focus();
                  }}
                  className="od-public-button"
                >
                  Load sample lines
                </button>
                {report && (
                  <button
                    type="button"
                    onClick={() => {
                      setRaw('');
                      setReport(null);
                      inputRef.current?.focus();
                    }}
                    className="min-h-11 rounded px-2 text-sm font-semibold text-brief-mark underline underline-offset-4 hover:text-brief-ink"
                  >
                    Clear and start over
                  </button>
                )}
              </div>
            </section>

            <p role="status" className="sr-only">
              {report ? `Coverage review. Candidate matches: ${report.mapped}. No match found: ${report.unmapped}.` : ''}
            </p>
            {report && (
              <section aria-labelledby="fmeca-coverage-heading" className="min-w-0 rounded-lg border border-brief-line bg-brief-sheet p-4 sm:p-5 lg:col-span-2" data-testid="fmeca-results">
                <h3 id="fmeca-coverage-heading" className="font-display text-xl font-semibold tracking-tight sm:text-2xl">Coverage review</h3>
                <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-brief-muted sm:text-base">
                  These matches are starting points, not verified coverage. An exact match means
                  OrbitDeck recognizes the fault name, not that the model reproduces your spacecraft.
                  Confirm every match in a scenario.
                </p>
                <dl className="mt-4 grid grid-cols-3 divide-x divide-brief-line rounded-lg border border-brief-line bg-brief-tint">
                  {([
                    ['Lines given', report.total],
                    ['Candidate matches', report.mapped],
                    ['No match found', report.unmapped],
                  ] as const).map(([label, count]) => (
                    <div key={label} className="flex min-w-0 flex-col gap-1 px-2.5 py-3 sm:px-4">
                      <dt className="text-sm leading-snug text-brief-muted">{label}</dt>
                      <dd className="order-first font-display text-2xl font-semibold tabular-nums sm:text-3xl">{count}</dd>
                    </div>
                  ))}
                </dl>

                <div className="mt-5 grid min-w-0 gap-4 md:grid-cols-2">
                  <section className="min-w-0 rounded-lg border border-brief-line">
                    <h4 className="flex items-start gap-2 p-3 text-base font-semibold sm:px-4">
                      <ListChecks className="mt-0.5 size-4 shrink-0 text-brief-mark" aria-hidden="true" />
                      Models to check in a scenario
                    </h4>
                    {mappedRows.length > 0 ? (
                      <ul className="divide-y divide-brief-line border-t border-brief-line">
                        {mappedRows.map((m, i) => (
                          <li key={`m-${i}`} className="space-y-1.5 p-3 text-sm leading-relaxed [overflow-wrap:anywhere] sm:px-4">
                            <p className="font-semibold">{m.line}</p>
                            <p><code className="rounded bg-brief-tint px-1.5 py-0.5 font-mono text-[13px] text-brief-mark">{m.fault}</code></p>
                            <p className="text-brief-muted">
                              {m.matchedBy === 'exact' ? 'Exact vocabulary match' : 'Suggested from wording — confirm in the scenario'}
                              {m.rationale ? ` · ${m.rationale}` : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="border-t border-brief-line p-3 text-sm leading-relaxed text-brief-muted sm:px-4">No candidate models for these lines.</p>
                    )}
                  </section>

                  <section className="min-w-0 rounded-lg border border-brief-line">
                    <h4 className="flex items-start gap-2 p-3 text-base font-semibold sm:px-4">
                      <CircleAlert className="mt-0.5 size-4 shrink-0 text-brief-ink" aria-hidden="true" />
                      Lines to review in pilot scoping
                    </h4>
                    {unmappedRows.length > 0 ? (
                      <ul className="divide-y divide-brief-line border-t border-brief-line">
                        {unmappedRows.map((m, i) => (
                          <li key={`u-${i}`} className="space-y-1.5 p-3 text-sm leading-relaxed [overflow-wrap:anywhere] sm:px-4">
                            <p className="font-semibold">{m.line}</p>
                            <p className="text-brief-muted">No matching fault model found for this line. Try different wording or add a synonym.</p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="border-t border-brief-line p-3 text-sm leading-relaxed text-brief-muted sm:px-4">No unmatched lines in this review.</p>
                    )}
                  </section>
                </div>

                <div className="mt-5 border-t border-brief-line pt-4">
                  <h4 className="text-base font-semibold">Next steps</h4>
                  <p className="mt-1 text-sm leading-relaxed text-brief-muted">Use the adoption guide to check model fit and scope any gaps.</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    <button type="button" onClick={() => downloadCoverageNotes(report)} className="od-public-button od-public-primary">
                      <Download className="size-4" aria-hidden="true" /> Download coverage notes
                    </button>
                    {onOpenAdoption && (
                      <button type="button" onClick={onOpenAdoption} className="od-public-button">
                        Open the adoption guide <ArrowRight className="size-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}

            <aside className="min-w-0 self-start lg:col-start-2 lg:row-start-1 rounded-lg border border-brief-line bg-brief-tint p-4 sm:p-5">
              <h3 className="text-base font-semibold">Fault models in the twin</h3>
              <p className="mt-1 text-sm leading-relaxed text-brief-muted">The {SHIPPED_FAULTS.length} fault models the twin implements today.</p>
              <ul className="mt-3 flex flex-wrap gap-1.5 lg:flex-col lg:items-start">
                {SHIPPED_FAULTS.map((f) => (
                  <li key={f} className="min-w-0 max-w-full rounded-md border border-brief-line bg-brief-sheet px-2 py-1 font-mono text-[13px] leading-snug text-brief-ink [overflow-wrap:anywhere]">
                    {f}
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FmecaMappingModal;
