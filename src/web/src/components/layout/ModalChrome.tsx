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
/**
 * Menu height geometry (pure — see the collision note in HeaderToolMenu).
 * The menu may use the strip from just under the trigger down to
 * `floorBottom` (the visible viewport bottom, or the replay footer's top
 * edge when it overlaps), keeping `margin` px of clearance at that floor.
 * Returns 0 when there is no room — the menu then renders collapsed
 * rather than painting under the footer.
 */
const menuAvailableHeight = (triggerBottom: number, floorBottom: number, margin = 24): number =>
  Math.max(0, floorBottom - triggerBottom - margin);

/** The replay footer's stable semantic hook (TelemetryReplayBar.tsx):
 *  `footer[aria-label="Telemetry replay"]`. Scope-limited so a dialog
 *  footer can never be mistaken for it. Read-only use — ModalChrome does
 *  not own the footer, it only coexists with it. */
const replayFooterSelector = 'footer[aria-label="Telemetry replay"]';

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
      const viewportBottom = viewport ? viewport.height + viewport.offsetTop : window.innerHeight;
      // FOOTER COLLISION (390px e2e, Mode 1 product bug): the menu's z-50
      // is scoped inside the header's stacking context (`relative z-20`,
      // MissionHeader.tsx), and the console's replay footer is `z-30`, so
      // the footer paints OVER menu rows that overflow into its strip —
      // no z-index on the menu can win that fight, and a sighted pointer
      // user hits the same dead zone. Fix: cap the menu at the footer's
      // TOP edge whenever the footer intrudes into the visible viewport;
      // the menu then scrolls internally above the footer instead of
      // hiding its last rows underneath it. The footer is a flex item of
      // the h-dvh shell at the viewport bottom and its rect already
      // accounts for visualViewport offsets, so its top is comparable to
      // the viewport-relative trigger bottom. When the footer is absent
      // (landing / adoption / wall), the viewport bottom is the floor.
      const footerTop = document.querySelector(replayFooterSelector)?.getBoundingClientRect().top;
      const floorBottom =
        footerTop !== undefined && footerTop < viewportBottom ? footerTop : viewportBottom;
      setAvailableHeight(menuAvailableHeight(bottom, floorBottom));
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
        aria-label="Tools"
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
  rulebook: 'Flight operations rulebook',
  ccsds: 'CCSDS packet visualiser',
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

/** Literal class records (not template interpolation) so Tailwind's scanner
 *  sees every variant — the same reason DIALOG_WIDTHS above is a record. */
const DIALOG_PADDING_X = { '6': 'sm:px-6', '7': 'sm:px-7' } as const;
const FOOTER_JUSTIFY = { between: 'justify-between', end: 'justify-end', start: 'justify-start' } as const;

/**
 * DialogHeader — the shared modal-body header bar.
 *
 * Encapsulates the pattern the bodies repeated by hand: a shrink-0
 * `od-dialog-header` flex bar (items-start, justify-between, gap-3) with
 * px-4 py-4 padding stepping to sm:px-6 or sm:px-7, its title block on the
 * left and the close-X (or other actions) on the right. Renders a real
 * <header> as a DIRECT child of the surface — the AAR/Qualification DOM pins
 * (`.od-dialog-surface > .od-dialog-header`, printRoot.firstElementChild)
 * depend on that shape, so there is deliberately no wrapper div.
 *
 * Only the PLAIN flex instances were migrated (aar/AfterActionReview,
 * debrief, pilot, theater — all <header>-tagged sm:px-7 evidence bars).
 * Left bespoke, deliberately: QualificationCertificateModal's header (the
 * plain bar MINUS shrink-0 — its surface scrolls as a whole, header included,
 * so shrink-0 would change print/scroll behaviour; plus print:hidden), the
 * grid headers (ai, live, ml, spaceweather — `grid-cols-[minmax(0,1fr)_auto]`,
 * no justify-between), the brief-paper headers (adoption/Fmeca,
 * commercial/Pricing — border-brief-line/bg-brief-sheet, sm:gap-6 sm:py-5,
 * public close button), and the div-tagged headers (campaign, multiplayer,
 * scenarios). Migrating those would change visible markup, which this
 * component exists to avoid.
 *
 * `paddingX` is the ONLY axis on which the plain instances differed
 * (sm:px-6 vs sm:px-7); everything else is the shared bar. `className` is an
 * escape hatch appended after the shared classes for a genuine one-off
 * (Qualification adds print:hidden).
 */
export const DialogHeader: React.FC<{
  /** Left-hand title block (kicker, heading, subtitle) — rendered as-is. */
  title: React.ReactNode;
  /** Right-hand actions (almost always the close-X button) — rendered as-is. */
  actions?: React.ReactNode;
  /** Horizontal padding step: '6' → sm:px-6 (default), '7' → sm:px-7 (evidence bodies). */
  paddingX?: '6' | '7';
  className?: string;
}> = ({ title, actions, paddingX = '6', className }) => (
  <header
    className={`od-dialog-header flex shrink-0 items-start justify-between gap-3 px-4 py-4 ${DIALOG_PADDING_X[paddingX]}${className ? ` ${className}` : ''}`}
  >
    {title}
    {actions}
  </header>
);

/**
 * DialogFooter — the shared modal-body footer bar.
 *
 * The plain instance: shrink-0, border-t border-mcc-line, flex-wrap
 * items-center justify-between, px-4 py-3 stepping to sm:px-6/sm:px-7.
 * Renders a real <footer> (the AAR/Qualification tests pin
 * `primary.closest('footer')` and the footer's sibling position), again with
 * no wrapper. `footerAlign` covers the three justify variants the pattern
 * admits: 'between' (default; note-left/actions-right), 'end', 'start'.
 *
 * Only AAR's footer carried the plain instance — migrated. Qualification's
 * footer stays bespoke (no shrink-0: its surface scrolls; print:hidden;
 * gap-3 — the bar variant would alter print behaviour). Lookalikes that also
 * stay bespoke: AI co-pilot's gateway notice (items-start, bg-mcc-panel,
 * caution text) and its <form> input footer (grid — a form, not a footer
 * bar); fleet/fod footers (in-flow content footers with pt-4, no px/py bar
 * padding, not shrink-0 dialog chrome).
 */
export const DialogFooter: React.FC<{
  footerAlign?: 'between' | 'end' | 'start';
  /** '6' → sm:px-6 (default), '7' → sm:px-7. */
  paddingX?: '6' | '7';
  /** Flex gap utility, literal-recorded (default gap-3). AAR's bar used
   *  gap-2 — passing it via className instead would leave BOTH gap-2 and
   *  gap-3 on the element, where stylesheet order, not class order, picks
   *  the winner. A typed prop keeps exactly one gap class in the DOM. */
  gap?: 'gap-2' | 'gap-3';
  className?: string;
  children: React.ReactNode;
}> = ({ footerAlign = 'between', paddingX = '6', gap = 'gap-3', className, children }) => (
  <footer
    className={`shrink-0 flex flex-wrap items-center ${FOOTER_JUSTIFY[footerAlign]} ${gap} border-t border-mcc-line px-4 py-3 ${DIALOG_PADDING_X[paddingX]}${className ? ` ${className}` : ''}`}
  >
    {children}
  </footer>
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
 * RouteErrorBoundary panel is a third shape (since migrated onto this panel —
 * its Retry/routeName copy and slot needs are the route-error wave's contract,
 * pinned by errorBoundary.test.tsx). This panel gives every body fallback the
 * same contract: header icon + title, a plain-language message slot, X close,
 * Retry and Dismiss. The caller supplies the behaviours; rendering through the
 * shared <Modal> host keeps trap/restore.
 *
 * Slot contract (the five gaps the RouteErrorBoundary migration exposed):
 *  - `children` renders inside the body area BELOW the message and ABOVE the
 *    action row (the boundary's technical-details disclosure lives there).
 *    `role="alert"` stays exactly once, on the surface; children must not
 *    introduce a second alert.
 *  - `surfaceProps` forwards extra attributes onto the role="alert" surface
 *    (mirrors DialogShell's typing), so a caller can carry its stable
 *    machine marker (e.g. `data-route-error`) on the alert element itself.
 *  - `retryLabel` renames the primary button (default 'Retry').
 *  - `variant='brief'` paints the light-paper treatment for brief-family
 *    surfaces (/landing, /adopt): brief-sheet/paper tokens, brief-line
 *    border, brief-ink text, brief-mark primary. Buttons keep the family
 *    rule in index.css: brief primary = .od-public-button.od-public-primary.
 *  - `size='xl'` maps to max-w-xl (the boundary's dialog-mode width);
 *    default 'md' (max-w-md) preserves the dialog-body fallbacks.
 *  - Presentation decision: the panel ALWAYS centres itself in a
 *    full-viewport backdrop, including for non-dialog route sections. The
 *    pre-migration boundary rendered an inline m-4 card there; restoring it
 *    would need a placement axis on this panel, and a section-wide failure
 *    is not partially readable behind a small card anyway — the centred
 *    panel is the deliberate current presentation, pinned by tests.
 *    Dialog-mode overflow scrolling (the old max-h/overflow-y-auto surface)
 *    is likewise left to the host <Modal> trap surface.
 *
 * Visibility: the backdrop is the shared .od-dialog-backdrop (dark scrim) in
 * both variants — a brief error panel still floats over the page with a
 * scrim; only the surface paints paper.
 */
export type ModalErrorPanelVariant = 'console' | 'brief';
export type ModalErrorPanelSize = 'md' | 'xl';

/** Literal records so Tailwind's scanner sees every variant class. */
const ERROR_PANEL_WIDTHS: Record<ModalErrorPanelSize, string> = {
  md: 'max-w-md',
  xl: 'max-w-xl',
};

export const ModalErrorPanel: React.FC<{
  title: string;
  message: string;
  onClose: () => void;
  onRetry?: () => void;
  /** Primary-button label. Default 'Retry'. */
  retryLabel?: string;
  /** 'console' (default) = dark instrument panel; 'brief' = light paper. */
  variant?: ModalErrorPanelVariant;
  /** 'md' (default) = max-w-md; 'xl' = max-w-xl. */
  size?: ModalErrorPanelSize;
  /** Extra attributes forwarded to the role="alert" surface div. Class and
   *  role are owned by the panel — do not pass them here. */
  surfaceProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
  /** Extra body content rendered below the message, above the actions. */
  children?: React.ReactNode;
}> = ({
  title,
  message,
  onClose,
  onRetry,
  retryLabel = 'Retry',
  variant = 'console',
  size = 'md',
  surfaceProps,
  children,
}) => {
  const brief = variant === 'brief';
  return (
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 text-[13px]">
      <div
        {...surfaceProps}
        role="alert"
        className={
          brief
            ? `od-public w-full ${ERROR_PANEL_WIDTHS[size]} rounded-[10px] border border-brief-line bg-brief-sheet text-brief-ink shadow-[0_12px_48px_rgb(3_10_17_/_0.38)]`
            : `od-dialog-surface w-full ${ERROR_PANEL_WIDTHS[size]}`
        }
      >
        <div
          className={
            brief
              ? 'flex items-start justify-between gap-3 border-b border-brief-line px-4 py-3 sm:px-5'
              : 'od-dialog-header flex items-start justify-between gap-3 px-4 py-3 sm:px-5'
          }
        >
          <div className="flex min-w-0 items-center gap-3">
            <TriangleAlert
              className={`size-5 shrink-0 ${brief ? 'text-brief-mark' : 'text-mcc-caution'}`}
              aria-hidden="true"
            />
            <h2
              className={`min-w-0 break-words text-base font-semibold ${brief ? 'text-brief-ink' : 'text-mcc-text'}`}
            >
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className={
              brief
                ? 'od-public-button shrink-0 !min-h-11 !px-2.5'
                : 'od-icon-button shrink-0'
            }
          >
            {brief ? (
              <X className="size-5 text-brief-muted" aria-hidden="true" />
            ) : (
              <X className="size-5" aria-hidden="true" />
            )}
          </button>
        </div>
        <div className="space-y-3 px-4 py-4 sm:px-5">
          <p className={`max-w-prose text-sm leading-relaxed ${brief ? 'text-brief-muted' : 'text-mcc-dim'}`}>
            {message}
          </p>
          {children}
          <div className="flex flex-wrap items-center gap-2">
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className={brief ? 'od-public-button od-public-primary' : 'od-control od-control-primary'}
              >
                {retryLabel}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className={brief ? 'od-public-button' : 'od-control'}
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>
    </div>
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
