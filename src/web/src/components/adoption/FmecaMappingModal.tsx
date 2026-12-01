/**
 * FmecaMappingModal — the product's strongest sales asset, at the point of
 * first contact.
 *
 * WHAT THIS IS. `docs/startup-strategy.md` §6 says the honest gap list IS the
 * sales asset: "send us your FMECA extract ... and we will tell you which lines
 * we can rehearse today and which we cannot." Until now that artefact could
 * only be produced by a person on a call. A visitor pastes their failure modes
 * here and gets the gap list immediately, against the seven fault models the
 * twin actually implements.
 *
 * THE HONESTY CONSTRAINT (the reason this is not marketing). Unmapped lines are
 * shown as prominently as mapped ones, counted in the headline, and listed with
 * an explicit "we cannot rehearse this yet" verdict. `fmecaMapping.ts` enforces
 * this in the data layer and `fmecaMapping.test.ts` pins it; this component
 * must not undo it in presentation — do not hide, sort away, or down-style the
 * unmapped block.
 *
 * COPY PROVENANCE. The fault names and one-line rationales come from
 * `fmecaMapping.ts` → `shared/faultNames.ts`; the "what this does not cover"
 * list is the same G2 gap recorded in `startup-strategy.md` §4. Nothing here
 * claims a capability the twin lacks.
 */
import React, { useMemo, useState } from 'react';
import { ClipboardCheck, X, CheckCircle2, XCircle, ArrowRight } from 'lucide-react';
import { mapFmeca, SHIPPED_FAULTS } from '../../data/fmecaMapping';

export interface FmecaMappingModalProps {
  onClose: () => void;
  /** Route to the adoption guide for the "what now" step. */
  onOpenAdoption?: () => void;
}

const PLACEHOLDER = `Paste one failure mode per line, e.g.

Reaction wheel 2 bearing friction increase
Battery cell thermal runaway
Solar array deployment hinge stuck
Propellant tank overpressure
Antenna deployment failure`;

export const FmecaMappingModal: React.FC<FmecaMappingModalProps> = ({ onClose, onOpenAdoption }) => {
  const [raw, setRaw] = useState('');
  // The report is only produced on demand — pasting does not immediately judge,
  // so a visitor can finish editing before being told their lines are unmapped.
  const [submitted, setSubmitted] = useState(false);

  const report = useMemo(() => mapFmeca(raw.split('\n')), [raw]);

  const mappedRows = report.matches.filter((m) => m.mapped);
  const unmappedRows = report.matches.filter((m) => !m.mapped);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel border border-mcc-line-strong max-w-4xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-mcc-panel2 px-6 py-4 border-b border-mcc-line flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-mcc-info/15 border border-mcc-info/40 text-mcc-info">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-mcc-text tracking-widest">MAP YOUR FMECA</h2>
              <p className="text-[11px] text-mcc-dim mt-0.5 leading-snug">
                Paste your failure modes. We tell you which ones OrbitDeck can rehearse today
                and which it cannot — before you talk to anyone.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close FMECA mapping"
            className="text-mcc-dim hover:text-mcc-text p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          {/* Input */}
          <div>
            <label htmlFor="fmeca-input" className="block text-[11px] font-bold text-mcc-text mb-1.5">
              YOUR FAILURE MODES — one per line
            </label>
            <textarea
              id="fmeca-input"
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
                setSubmitted(false);
              }}
              placeholder={PLACEHOLDER}
              spellCheck={false}
              className="w-full h-40 p-3 mcc-inset font-mono text-xs text-mcc-text placeholder:text-mcc-faint focus:outline-none focus:ring-2 focus:ring-mcc-accent focus:border-mcc-accent resize-y"
            />
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSubmitted(true)}
                disabled={raw.trim() === ''}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-mcc-info text-mcc-void text-[11px] font-bold hover:bg-white disabled:bg-mcc-panel2 disabled:text-mcc-faint disabled:border disabled:border-mcc-line disabled:cursor-not-allowed transition"
              >
                Map my FMECA <ArrowRight className="w-3.5 h-3.5" />
              </button>
              {submitted && (
                <button
                  type="button"
                  onClick={() => {
                    setRaw('');
                    setSubmitted(false);
                  }}
                  className="text-[11px] text-mcc-dim hover:text-mcc-text underline"
                >
                  Clear and start over
                </button>
              )}
            </div>
          </div>

          {/* Results — only after the deliberate "Map" press. */}
          {submitted && raw.trim() !== '' && (
            <div className="space-y-4" data-testid="fmeca-results">
              {/* Headline: mapped AND unmapped, side by side, equal weight. */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="border border-mcc-line bg-mcc-panel2 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-mcc-dim">Lines given</div>
                  <div className="text-2xl font-bold text-mcc-text tabular-nums">{report.total}</div>
                </div>
                <div className="border border-mcc-nominal/40 bg-mcc-nominal/10 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-mcc-nominal">Rehearsable today</div>
                  <div className="text-2xl font-bold text-mcc-nominal tabular-nums">{report.mapped}</div>
                </div>
                <div className="border border-mcc-caution/40 bg-mcc-caution/10 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-mcc-caution">Not yet covered</div>
                  <div className="text-2xl font-bold text-mcc-caution tabular-nums">{report.unmapped}</div>
                </div>
              </div>

              {/* Mapped */}
              {mappedRows.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-bold text-mcc-text mb-1.5 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-mcc-nominal" />
                    WHAT WE CAN REHEARSE
                  </h3>
                  <ul className="space-y-1.5">
                    {mappedRows.map((m, i) => (
                      <li key={`m-${i}`} className="border border-mcc-nominal/30 bg-mcc-nominal/5 px-3 py-1.5">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="text-mcc-text">{m.line}</span>
                          <span className="shrink-0 text-[10px] font-bold text-mcc-nominal">{m.fault}</span>
                        </div>
                        <div className="text-[10px] text-mcc-dim mt-0.5">
                          {m.matchedBy === 'exact' ? 'Exact vocabulary match' : 'Suggested from wording — confirm in the scenario'}
                          {m.rationale ? ` · ${m.rationale}` : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Unmapped — deliberately equal weight, NOT hidden. */}
              {unmappedRows.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-bold text-mcc-text mb-1.5 flex items-center gap-1.5">
                    <XCircle className="w-3.5 h-3.5 text-mcc-caution" />
                    WHAT WE CANNOT REHEARSE YET
                  </h3>
                  <ul className="space-y-1.5">
                    {unmappedRows.map((m, i) => (
                      <li key={`u-${i}`} className="border border-mcc-caution/30 bg-mcc-caution/5 px-3 py-1.5">
                        <div className="text-mcc-text">{m.line}</div>
                        <div className="text-[10px] text-mcc-dim mt-0.5">
                          No engine model for this failure mode today. This is the honest gap list —
                          it is what a pilot would scope with you, not something we hide.
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* What now */}
              <div className="border border-mcc-line bg-mcc-panel2 px-3 py-2.5 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wide text-mcc-dim">What now</div>
                <p className="text-[11px] text-mcc-text leading-snug">
                  If most of your lines are covered, the next step is the 90-day adoption plan and a
                  runtime spacecraft profile so the console reads your channels. If most are not, the
                  gap list above is the right first conversation — it is the scoping document a pilot
                  would produce anyway.
                </p>
                {onOpenAdoption && (
                  <button
                    type="button"
                    onClick={onOpenAdoption}
                    className="inline-flex items-center gap-1.5 text-[11px] font-bold text-mcc-info hover:underline"
                  >
                    Open the adoption guide <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* The vocabulary legend — always visible, so a visitor can see the
              full supported set even before they type anything. */}
          <div className="border border-mcc-line mcc-inset px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-mcc-dim mb-1">
              The seven fault models the twin implements today
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SHIPPED_FAULTS.map((f) => (
                <span key={f} className="px-1.5 py-0.5 bg-mcc-panel2 border border-mcc-line text-[10px] text-mcc-text">
                  {f}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FmecaMappingModal;
