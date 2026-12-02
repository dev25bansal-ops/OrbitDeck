import React, { Suspense } from 'react';
import {
  MODAL_DEFS, closeModalDef, modalDefVisible, type ModalCtx,
} from './modalRegistry';
import { ModalSlot } from './ModalChrome';
import { closeModalId, useModalStore } from '../../state/modalStore';

/**
 * ModalLayer — thin registry renderer (architecture pass).
 *
 * This file used to be the modal stack itself: 17 hand-wired
 * {showX && <ModalSlot>} blocks, ~49 props and an 18-branch Escape chain.
 * All of that moved to state/modalStore + layout/modalRegistry; what remains
 * is the render loop and the single Escape handler.
 *
 * Preserved invariants (see modalRegistry header for the ticket history):
 *  - D03-takeover: ONE Suspense boundary per slot (per-slot inside ModalSlot).
 *    The outer boundary here stays as the safety net for non-modal content.
 *  - M-5: Escape closes the highest-priority visible overlay (lowest
 *    escapeOrder in the registry) without affecting the console.
 */
export const ModalLayer: React.FC<{ ctx: ModalCtx }> = ({ ctx }) => {
  // Subscribe to the open map; ctx identity (aarRecord et al.) re-renders us
  // through App, so visibility is always computed from fresh inputs.
  const open = useModalStore((s) => s.open);

  // W-layhooks (ITEM 1c follow-up): the `cert` flag is orphaned by a data-driven
  // close. The operator opens the certificate (open.cert = true while a record
  // is on screen), then a spacecraft/scenario swap clears aarRecord in the
  // STORE — a path that never runs closeModalDef. Both slots unmount via
  // visibility, but open.cert survives. The NEXT completed run sets a new
  // aarRecord and modalDefVisible(cert) = open && record !== null = true: the
  // new run's certificate auto-opens without the operator ever clicking "View
  // Certificate" for it.
  //
  // Scoped to a present→null TRANSITION, not "record is null": `open.cert`
  // can only be set while a record exists (the View-Certificate button renders
  // inside the AAR, which only exists with a record), so a cert flag with no
  // record is ALWAYS the residue of a cleared record — an orphan. A record that
  // is null from the start is "no run yet", not an orphan, and is left alone
  // (this keeps the M-5 "hidden higher-priority def" contract test, which
  // deliberately seeds open.cert with no record, asserting its real intent:
  // that Escape closes only the VISIBLE overlay). `open.cert` is meaningless
  // without a record (visibility needs both), so clearing it on the clear can
  // never clobber a legitimate open state. Keys on record IDENTITY (the store
  // replaces aarRecord, never mutates it), so this fires only on real
  // set/clear transitions, not on App re-renders.
  const prevRecordRef = React.useRef(ctx.aarRecord);
  React.useEffect(() => {
    const prev = prevRecordRef.current;
    prevRecordRef.current = ctx.aarRecord;
    if (prev !== null && ctx.aarRecord === null) closeModalId('cert');
  }, [ctx.aarRecord]);

  // M-5: one consistent Escape affordance for every modal. Individual modals
  // keep their explicit close buttons; Escape closes the highest-priority
  // visible overlay. The once-bound handler reads the latest ctx via a ref
  // (BUG-01 discipline: written at commit, never during render).
  const ctxRef = React.useRef(ctx);
  React.useLayoutEffect(() => { ctxRef.current = ctx; });
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // I12: single-dispatcher rule — a component that already consumed this
      // Escape (the Tools menu's handler calls preventDefault) must not have
      // its close undone AND the topmost modal closed by the same keypress.
      if (event.defaultPrevented) return;
      const live = ctxRef.current;
      const target = MODAL_DEFS
        .filter((d) => modalDefVisible(d, useModalStore.getState().open, live))
        .sort((a, b) => a.escapeOrder - b.escapeOrder)[0];
      if (target) {
        // I12 contract, second half (R-ESC-1): a consumer that ACTED on this
        // Escape marks it consumed, so later listeners (the cold-entry banner,
        // registered after App mount) can tell "nothing was open" apart from
        // "an overlay just closed" and do not double-consume one keypress.
        event.preventDefault();
        closeModalDef(target, live);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    // N11: the fallback overlay uses the mcc token (bg-mcc-void/80, the same
    // overlay AlarmHistoryModal ships), not the raw bg-slate-900/30 that
    // escaped the mcc-only palette scan.
    <Suspense fallback={<div className="fixed inset-0 z-50 flex items-center justify-center bg-mcc-void/80 text-mcc-text font-mono text-xs">Loading module…</div>}>
      {MODAL_DEFS.map((def) =>
        modalDefVisible(def, open, ctx) ? <ModalSlot key={def.id} def={def} ctx={ctx} /> : null,
      )}
    </Suspense>
  );
};

export default ModalLayer;
