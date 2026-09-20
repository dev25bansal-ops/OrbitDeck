/**
 * ModalChrome — the two render components of the modal architecture.
 *
 * Split out of modalRegistry.tsx (architecture pass): the registry file
 * exports ONLY data (defs, helpers, nav order), while this file exports
 * ONLY components. Vite fast-refresh requires component-only modules for
 * precise HMR boundaries (oxlint react(only-export-components)), and the
 * split also documents the layering: registry = declarative truth,
 * chrome = how that truth paints.
 */
import React, { Suspense } from 'react';
import { openModalId, useModalStore, type ModalId } from '../../state/modalStore';
import { Modal } from './Modal';
import { RouteErrorBoundary } from '../ErrorBoundary/RouteErrorBoundary';
import type { ModalCtx, ModalDef } from './modalRegistry';
import { closeModalDef } from './modalRegistry';

/**
 * Header trigger button — reads its metadata from the registry. Toggle
 * variants (instructor) subscribe to their open flag for aria-pressed.
 */
export const ModalNavButton: React.FC<{ def: ModalDef }> = ({ def }) =>
  def.nav?.toggle ? <ToggleNavButton def={def} /> : <OpenNavButton def={def} />;

const OpenNavButton: React.FC<{ def: ModalDef }> = ({ def }) => {
  const nav = def.nav!;
  const Icon = nav.icon;
  return (
    <button
      onClick={() => openModalId(def.id as ModalId)}
      aria-label={nav.ariaLabel}
      className={`${nav.className} whitespace-nowrap shrink-0`}
      title={nav.title}
    >
      <Icon className={`w-3.5 h-3.5 ${nav.iconClass ?? ''}`} />
      <span>{nav.label}</span>
    </button>
  );
};

const ToggleNavButton: React.FC<{ def: ModalDef }> = ({ def }) => {
  const nav = def.nav!;
  const Icon = nav.icon;
  const open = useModalStore((s) => s.open[def.id as ModalId] === true);
  return (
    <button
      onClick={() => useModalStore.getState().toggleModal(def.id as ModalId)}
      aria-label={nav.ariaLabel}
      aria-pressed={open}
      className={`${open && nav.activeClassName ? nav.activeClassName : nav.className} whitespace-nowrap shrink-0`}
      title={nav.title}
    >
      <Icon className="w-3.5 h-3.5" />
      <span>{nav.label}</span>
    </button>
  );
};

/**
 * One dialog slot: Suspense (D03-takeover: per-slot boundary so a chunk
 * load never unmounts sibling modals) → Modal semantics (FEAT-14: role,
 * aria-modal, focus trap/restore) → RouteErrorBoundary (A02 MAJOR-3: a
 * crash isolates to this dialog; Dismiss closes it) → the registry render.
 */
export const ModalSlot: React.FC<{ def: ModalDef; ctx: ModalCtx }> = ({ def, ctx }) => {
  const close = React.useCallback(() => closeModalDef(def, ctx), [def, ctx]);
  const node = def.render(ctx, close);
  if (node === null) return null;
  if (def.variant === 'panel') {
    // Docked side panel (instructor): intentionally NOT a dialog overlay.
    return <Suspense fallback={null}>{node}</Suspense>;
  }
  return (
    <Suspense fallback={null}>
      <Modal title={def.title}>
        <RouteErrorBoundary routeName={def.routeName} onDismiss={close}>
          {node}
        </RouteErrorBoundary>
      </Modal>
    </Suspense>
  );
};
