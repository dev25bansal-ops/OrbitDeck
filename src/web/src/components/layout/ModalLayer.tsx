import React, { Suspense } from 'react';
import {
  MODAL_DEFS, closeModalDef, modalDefVisible, type ModalCtx,
} from './modalRegistry';
import { ModalSlot } from './ModalChrome';
import { useModalStore } from '../../state/modalStore';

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

  // M-5: one consistent Escape affordance for every modal. Individual modals
  // keep their explicit close buttons; Escape closes the highest-priority
  // visible overlay. The once-bound handler reads the latest ctx via a ref
  // (BUG-01 discipline: written at commit, never during render).
  const ctxRef = React.useRef(ctx);
  React.useLayoutEffect(() => { ctxRef.current = ctx; });
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const live = ctxRef.current;
      const target = MODAL_DEFS
        .filter((d) => modalDefVisible(d, useModalStore.getState().open, live))
        .sort((a, b) => a.escapeOrder - b.escapeOrder)[0];
      if (target) closeModalDef(target, live);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <Suspense fallback={<div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 text-white font-mono text-xs">Loading module…</div>}>
      {MODAL_DEFS.map((def) =>
        modalDefVisible(def, open, ctx) ? <ModalSlot key={def.id} def={def} ctx={ctx} /> : null,
      )}
    </Suspense>
  );
};

export default ModalLayer;
