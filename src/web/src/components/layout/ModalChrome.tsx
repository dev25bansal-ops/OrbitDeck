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
import { Menu, X } from 'lucide-react';
import { openModalId, useModalStore, type ModalId } from '../../state/modalStore';
import { Modal } from './Modal';
import { RouteErrorBoundary } from '../ErrorBoundary/RouteErrorBoundary';
import type { ModalCtx, ModalDef } from './modalRegistry';
import { closeModalDef, getModalDef, NAV_HEADER } from './modalRegistry';

/** Neutral chrome for a menu row: no per-tool hue. Colour in this console is
 *  reserved for flight severity, so a tool's identity is its icon + label. */
const MENU_ROW =
  'w-full flex items-center gap-2.5 px-3 py-2 min-h-[34px] text-left text-[12px] ' +
  'text-mcc-dim hover:text-mcc-text hover:bg-mcc-panel2 transition-colors ' +
  'focus-visible:bg-mcc-panel2 focus-visible:text-mcc-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent';

/**
 * Header tool menu — one quiet trigger, then every tool as a menu row.
 *
 * Behaviour is identical to the old pill row (same aria-label per item, same
 * store call); only the presentation changed. Closes on Escape, outside click,
 * or selection. The toggle item (instructor) reports aria-pressed.
 */
export const HeaderToolMenu: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);

  const menuRef = React.useRef<HTMLDivElement>(null);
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

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Open tools menu"
        title="Tools — co-pilot, ML, ingest, space weather, rulebook, packets"
        className="mcc-tool-trigger flex items-center gap-1.5 px-2.5 h-8 text-[12px] font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
      >
        {open ? <X className="w-3.5 h-3.5" /> : <Menu className="w-3.5 h-3.5" />}
        <span className="hidden sm:inline">Tools</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Tools"
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-64 bg-mcc-panel border border-mcc-line-strong py-1 shadow-xl shadow-black/60"
        >
          {NAV_HEADER.map((id) => (
            <ToolMenuRow key={id} def={getModalDef(id)} onDone={() => setOpen(false)} />
          ))}
        </div>
      )}
    </div>
  );
};

const ToolMenuRow: React.FC<{ def: ModalDef; onDone: () => void }> = ({ def, onDone }) => {
  const nav = def.nav!;
  const Icon = nav.icon;
  const toggle = nav.toggle === true;
  const isOpen = useModalStore((s) => (toggle ? s.open[def.id as ModalId] === true : false));
  const onClick = () => {
    if (toggle) {
      useModalStore.getState().toggleModal(def.id as ModalId);
    } else {
      openModalId(def.id as ModalId);
      onDone();
    }
  };
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      aria-label={nav.ariaLabel}
      aria-pressed={toggle ? isOpen : undefined}
      title={nav.title}
      className={MENU_ROW}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden />
      <span className="truncate">{nav.label}</span>
      {toggle && isOpen && (
        <span className="ml-auto text-[9px] uppercase tracking-wider text-mcc-caution">on</span>
      )}
    </button>
  );
};

/**
 * Single nav button — retained for any caller that still renders one trigger
 * in place (the menu above covers the header). Neutral styling now; the
 * per-tool `nav.className` in the registry is no longer used for painting.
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
