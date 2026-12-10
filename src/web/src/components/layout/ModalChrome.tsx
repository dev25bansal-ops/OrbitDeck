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
import { ChevronDown, Wrench, PanelsTopLeft, TriangleAlert, X } from 'lucide-react';
import { openModalId, useModalStore, type ModalId } from '../../state/modalStore';
import { Modal } from './Modal';
import { RouteErrorBoundary } from '../ErrorBoundary/RouteErrorBoundary';
import type { ModalCtx, ModalDef } from './modalRegistry';
import { closeModalDef, getModalDef, NAV_HEADER } from './modalRegistry';

/** Neutral chrome for a menu row: no per-tool hue. Colour in this console is
 *  reserved for flight severity, so a tool's identity is its icon + label. */
const MENU_ROW =
  'flex w-full min-w-0 min-h-11 items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm leading-snug ' +
  'text-mcc-dim hover:text-mcc-text hover:bg-mcc-panel2 transition-colors ' +
  'focus-visible:bg-mcc-panel2 focus-visible:text-mcc-text ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mcc-info';

/**
 * Header tool menu — one quiet trigger, then every tool as a menu row.
 *
 * Keeps each tool's accessible label and store action. Escape, outside
 * click and dialog launch close the menu; the instructor toggle stays open
 * so its changed pressed state can be reviewed.
 */
export const HeaderToolMenu: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const [availableHeight, setAvailableHeight] = React.useState<number>();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);

  const menuRef = React.useRef<HTMLDivElement>(null);
  const menuId = React.useId();
  React.useLayoutEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const bottom = triggerRef.current?.getBoundingClientRect().bottom ?? 0;
      setAvailableHeight(Math.max(0, (viewport ? viewport.height + viewport.offsetTop : window.innerHeight) - bottom - 24));
    };
    measure();
    window.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
    };
  }, [open]);
  React.useEffect(() => {
    if (!open) return;
    // Opening moves focus to the first tool (the trigger is a menu button; a
    // menu that opens with focus still on the trigger strands keyboard users).
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // I12: mark the event as handled so co-located window listeners do not
        // ALSO act on one keypress. ModalLayer's Escape dispatcher honours
        // defaultPrevented; without this, opening Tools over a modal made ONE
        // Escape close the menu AND the modal behind it. (The banner's I3
        // check, isAnyModalOpen, is a different mechanism and is unaffected.)
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      // Tab leaves the menu entirely (a menu is not a tab stop region).
      if (e.key === 'Tab') {
        triggerRef.current?.focus({ preventScroll: true });
        setOpen(false);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
      );
      if (items.length === 0) return;
      e.preventDefault();
      const current = items.indexOf(document.activeElement as HTMLElement);
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
          ? items.length - 1
          : e.key === 'ArrowDown'
          ? (current + 1) % items.length
          : (current - 1 + items.length) % items.length;
      items[next].focus();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openToolDialog = (id: ModalId) => {
    // The menu row unmounts; let Modal capture the persistent launcher instead.
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
    openModalId(id);
  };

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-label="Open tools menu"
        className="od-control min-h-11 gap-1.5 px-2.5"
      >
        <Wrench className="hidden size-4 sm:block" aria-hidden="true" />
        <span>Tools</span>
        <ChevronDown className={`size-3.5 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label="Tools"
          style={{ maxHeight: availableHeight }}
          className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-lg border border-mcc-line-strong bg-mcc-panel shadow-xl shadow-black/30 sm:w-80"
        >
          <div aria-hidden="true" className="border-b border-mcc-line px-4 py-3 text-sm font-semibold text-mcc-text">Rehearsal tools</div>
          <div role="presentation" className="grid gap-1 p-2">
            {NAV_HEADER.map((id) => (
              <ToolMenuRow key={id} def={getModalDef(id)} onOpenDialog={openToolDialog} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const TOOL_LABELS: Partial<Record<ModalId, string>> = {
  aicopilot: 'AI co-pilot',
  ml: 'ML anomaly monitor',
  realdata: 'Telemetry feeds',
  campaign: 'Campaign rehearsal',
  instructor: 'Instructor controls',
  alarmHistory: 'Alarm history',
  spaceweather: 'Space weather',
  rulebook: 'Operations rulebook',
  ccsds: 'CCSDS packet inspector',
  simulink: 'Simulink architecture',
  room: 'Training room',
  theater: 'Session replay',
  pilot: 'Pilot report',
};

const ToolMenuRow: React.FC<{ def: ModalDef; onOpenDialog: (id: ModalId) => void }> = ({ def, onOpenDialog }) => {
  const nav = def.nav!;
  const Icon = nav.icon;
  const toggle = nav.toggle === true;
  const isOpen = useModalStore((s) => (toggle ? s.open[def.id as ModalId] === true : false));
  const onClick = () => {
    if (toggle) {
      useModalStore.getState().toggleModal(def.id as ModalId);
    } else {
      onOpenDialog(def.id as ModalId);
    }
  };
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      onClick={onClick}
      aria-label={nav.ariaLabel}
      aria-pressed={toggle ? isOpen : undefined}
      title={nav.title}
      className={MENU_ROW}
    >
      <Icon className="size-4 shrink-0 text-mcc-faint" aria-hidden="true" />
      <span>{TOOL_LABELS[def.id as ModalId] ?? nav.label}</span>
      {toggle && isOpen && (
        <span className="ml-auto text-sm text-mcc-caution">On</span>
      )}
    </button>
  );
};

/**
 * DialogShell — the ONE backdrop + surface composition every modal body
 * renders. Before this, each of the 17 bodies hand-rolled
 * `<div className="od-dialog-backdrop fixed inset-0 …"><div className="od-dialog-surface …">`
 * with its own width/height classes, so the size scale lived in 17 places
 * and drifted (`max-h-[92dvh]` here, `h-[88dvh]` there). The shell owns the
 * two-div structure and the width scale; bodies keep their height/layout
 * classes via `className` and their full inner markup untouched.
 *
 * The backdrop div carries the same `od-dialog-backdrop` class the <Modal>
 * primitive matches on for press+release dismissal, so the contract is
 * unchanged. Width tokens map to the exact Tailwind widths the bodies
 * already used — this migration changes no pixels, it centralises the
 * choice so a future size change is one edit and a ratchet test
 * (dialogShellRatchet.test.ts) can forbid raw widths on surfaces again.
 */
export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';

export const DIALOG_WIDTHS: Record<DialogSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-3xl',
  lg: 'max-w-4xl',
  xl: 'max-w-5xl',
  '2xl': 'max-w-6xl',
};

export const DialogShell: React.FC<{
  /** Width token from DIALOG_WIDTHS. */
  size: DialogSize;
  /** The body's own height/layout/text classes for the surface div
   *  (e.g. 'flex max-h-[92dvh] flex-col overflow-hidden'). */
  className?: string;
  /** Extra classes for the backdrop div (most bodies need none; the
   *  brief-paper surfaces add sm:p-6 there). */
  backdropClassName?: string;
  /** Extra attributes forwarded to the backdrop div for the bodies that
   *  carry them (aria-labelledby when standalone-hosted). Class is owned
   *  by the shell — do not pass className here. */
  backdropProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
  /** Ref forwarded to the backdrop div (the standalone-hosted bodies focus
   *  it on mount). Refs cannot ride in backdropProps' object spread under
   *  React 19 types, hence the dedicated prop. */
  backdropRef?: React.Ref<HTMLDivElement>;
  /** Extra attributes forwarded to the surface div (data-testid pins in
   *  tests). Class is owned by the shell — do not pass className here. */
  surfaceProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
  children: React.ReactNode;
}> = ({ size, className, backdropClassName, backdropProps, backdropRef, surfaceProps, children }) => (
  <div
    ref={backdropRef}
    {...backdropProps}
    className={`od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4${backdropClassName ? ` ${backdropClassName}` : ''}`}
  >
    <div {...surfaceProps} className={`od-dialog-surface w-full ${DIALOG_WIDTHS[size]} min-w-0 ${className ?? ''}`.trim()}>
      {children}
    </div>
  </div>
);

export const ToolLoading: React.FC<{ title?: string }> = ({ title }) => (
  <div role="status" className="od-dialog-surface pointer-events-none fixed inset-x-4 bottom-4 z-40 flex items-center gap-3 px-4 py-3 sm:left-6 sm:right-auto sm:w-80">
    <PanelsTopLeft className="size-5 shrink-0 text-mcc-info" aria-hidden="true" />
    <div className="min-w-0">
      <p className="text-sm font-semibold">Opening rehearsal tool…</p>
      {title && <p className="mt-1 text-sm leading-snug text-mcc-dim">{title}</p>}
    </div>
  </div>
);

/**
 * ModalErrorPanel — the ONE shared error chrome for a dialog body that failed.
 *
 * Replaces three divergent fallbacks: the CCSDS fallback had no dismiss control
 * at all, the ML fallback was bare text buttons without an X, and the shell's
 * RouteErrorBoundary panel is a third shape (left as-is: migrating it is a
 * contract-test risk owned by the route-error wave; its Retry/routeName copy is
 * not touched here). This panel gives every body fallback the same contract:
 * header icon + title, a plain-language message slot, X close, Retry and Dismiss.
 * The caller supplies the behaviours; rendering through the shared <Modal> host
 * keeps trap/restore.
 */
export const ModalErrorPanel: React.FC<{
  title: string;
  message: string;
  onClose: () => void;
  onRetry?: () => void;
}> = ({ title, message, onClose, onRetry }) => (
  <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 text-[13px]">
    <div className="od-dialog-surface w-full max-w-md" role="alert">
      <div className="od-dialog-header flex items-start justify-between gap-3 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <TriangleAlert className="size-5 shrink-0 text-mcc-caution" aria-hidden="true" />
          <h2 className="min-w-0 break-words text-base font-semibold text-mcc-text">{title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="od-icon-button shrink-0">
          <X className="size-5" aria-hidden="true" />
        </button>
      </div>
      <div className="space-y-3 px-4 py-4 sm:px-5">
        <p className="max-w-prose text-sm leading-relaxed text-mcc-dim">{message}</p>
        <div className="flex flex-wrap items-center gap-2">
          {onRetry && (
            <button type="button" onClick={onRetry} className="od-control od-control-primary">
              Retry
            </button>
          )}
          <button type="button" onClick={onClose} className="od-control">
            Dismiss
          </button>
        </div>
      </div>
    </div>
  </div>
);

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
    return <Suspense fallback={<ToolLoading title={def.title} />}>{node}</Suspense>;
  }
  return (
    <Suspense fallback={<ToolLoading title={def.title} />}>
      <Modal title={def.title} onClose={close}>
        <RouteErrorBoundary routeName={def.routeName} dialogTitle={def.title} onDismiss={close}>
          {node}
        </RouteErrorBoundary>
      </Modal>
    </Suspense>
  );
};
