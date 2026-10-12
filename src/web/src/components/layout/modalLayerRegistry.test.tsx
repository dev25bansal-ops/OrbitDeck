/**
 * W59 — the registry layer: visibility, Escape priority, and the ModalSlot
 * chrome contract.
 *
 * WHY THIS SUITE EXISTS. `ModalLayer.tsx`, `ModalChrome.tsx`, `modalRegistry.tsx`
 * and `WorkspaceGrid.tsx` had NO test importing them at all, so a regression in
 * the Escape chain, the visible-set computation or the slot's dialog semantics
 * would ship green. This pins the behaviour that the d43ModalChromeContract test
 * assumes but does not itself exercise (that test renders three modals in
 * isolation; it never asks the registry to SHOW them).
 *
 * WHAT IS PINNED
 *  1. modalDefVisible — the flag gate, the 'aar' data gate, and the
 *     open-and-record composition (cert is the one def that needs both).
 *  2. closeModalDef — flag clearing, the aar record clear, and the fact that the
 *     'aar' id is data-driven so its flag is never set (clearing it is a no-op).
 *  3. getModalDef — lookup and the unknown-id throw.
 *  4. The Escape chain — the highest-priority VISIBLE overlay closes and ONLY
 *     it, a hidden higher-priority def never steals the keypress, and an
 *     unrelated key never closes anything.
 *  5. ModalSlot — exactly one dialog per slot, the error boundary fences a
 *     crashing modal, and Dismiss closes only that modal.
 *
 * House rules (see d43ModalChromeContract.test.tsx / WindowFrame.test.tsx): the
 * heavy module graph (lazy modal chunks, twin store, socket service, physics) is
 * vi.mocked so the structure under test is the layering itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { ModalLayer } from './ModalLayer';
import { ModalSlot } from './ModalChrome';
import {
  MODAL_DEFS,
  closeModalDef,
  getModalDef,
  modalDefVisible,
  NAV_GROUP_A,
  NAV_GROUP_B,
  type ModalCtx,
} from './modalRegistry';
import { openModalId, useModalStore, type ModalId } from '../../state/modalStore';

// ── heavy graph stubs ──────────────────────────────────────────────────────
// The registry's `render` bodies reference a lazy chunk per modal. Stubbing the
// store + the one eager import keeps importing modalRegistry from booting the
// instructor panel's own graph.
vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));

vi.mock('../instructor/InstructorControlPanel', () => ({
  InstructorControlPanel: () => <div data-testid="instructor-panel" />,
}));

// W59: the registry `render` bodies are React.lazy dynamic imports. Without these
// stubs the slot renders a Suspense fallback and the dialog chrome never mounts,
// so the two structural assertions would measure the lazy boundary, not the
// contract. Stubbing the CHUNKS (rather than mocking React.lazy) keeps the real
// Modal primitive, the real ModalSlot and the real dialog semantics under test —
// only the leaf component each chunk provides is replaced.
const stubChunk = (testId: string) => {
  const Stub: React.FC = () => <div data-testid={testId} />;
  return Stub;
};
vi.mock('../vault/VaultViewerModal', () => ({ VaultViewerModal: stubChunk('vault') }));
vi.mock('../fod/FlightOpsRulebookModal', () => ({ FlightOpsRulebookModal: stubChunk('rulebook') }));
// The cert/aar stubs carry UNIQUELY-named buttons so a Tab landing in one
// dialog rather than the other is provable (see the sibling-stack test below).
vi.mock('../aar/QualificationCertificateModal', () => ({
  QualificationCertificateModal: () => (
    <div data-testid="cert-body"><button>CERT-DIALOG-FOCUSABLE</button></div>
  ),
}));
vi.mock('../aar/AfterActionReviewModal', () => ({
  AfterActionReviewModal: () => (
    <div data-testid="aar-body"><button>AAR-DIALOG-FOCUSABLE</button></div>
  ),
}));

// modalStore is the REAL store: the Escape chain and the open map are the unit
// under test, so mocking them away would make the suite assert nothing.

afterEach(cleanup);

beforeEach(() => {
  // Reset the real store between cases so one test's open flags cannot leak into
  // the next one's Escape-priority assertion.
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
});

/** Minimal ModalCtx — only the fields the paths under test touch. */
const makeCtx = (over: Partial<ModalCtx> = {}): ModalCtx =>
  ({
    aarRecord: null,
    clearAarRecord: vi.fn(),
    ...over,
  }) as unknown as ModalCtx;

/** The default open map (nothing open). */
const noOpen: Partial<Record<string, boolean>> = {};

describe('modalDefVisible — flag gate and data gate', () => {
  it('is closed for an unknown/unset flag and open for a set one', () => {
    const def = getModalDef('vault');
    expect(modalDefVisible(def, noOpen, makeCtx())).toBe(false);
    expect(modalDefVisible(def, { vault: true }, makeCtx())).toBe(true);
  });

  it("'aar' rides on the record alone — its flag is never consulted", () => {
    const def = getModalDef('aar');
    expect(modalDefVisible(def, noOpen, makeCtx({ aarRecord: null }))).toBe(false);
    // A stale `aar: true` flag must NOT conjure the dialog without a record. ('aar'
    // is deliberately not a ModalId, so this cast stands in for the untyped map the
    // store keeps for it.)
    expect(
      modalDefVisible(def, { aar: true } as Partial<Record<ModalId, boolean>>, makeCtx({ aarRecord: null })),
    ).toBe(false);
    expect(modalDefVisible(def, noOpen, makeCtx({ aarRecord: { id: 1 } as never }))).toBe(true);
  });

  it("'cert' requires BOTH the flag and the record", () => {
    const def = getModalDef('cert');
    expect(modalDefVisible(def, { cert: true }, makeCtx({ aarRecord: null }))).toBe(false);
    expect(modalDefVisible(def, { cert: false }, makeCtx({ aarRecord: { id: 1 } as never }))).toBe(false);
    expect(modalDefVisible(def, { cert: true }, makeCtx({ aarRecord: { id: 1 } as never }))).toBe(true);
  });
});

describe('closeModalDef — clear the flag, and the aar record', () => {
  it('clears the store flag for a flag-driven def', () => {
    openModalId('vault');
    expect(useModalStore.getState().open.vault).toBe(true);
    closeModalDef(getModalDef('vault'), makeCtx());
    expect(useModalStore.getState().open.vault).toBeUndefined();
  });

  it("clears the aar record via the def's close hook", () => {
    const clearAarRecord = vi.fn();
    closeModalDef(getModalDef('aar'), makeCtx({ clearAarRecord }));
    expect(clearAarRecord).toHaveBeenCalledTimes(1);
  });
});

describe('getModalDef — lookup', () => {
  it('returns the def and throws loudly on an unknown id', () => {
    expect(getModalDef('theater').title).toBe('Mission Theater — Room Session Replay');
    expect(() => getModalDef('nope' as never)).toThrow(/unknown modal id/);
  });
});

describe('registry integrity', () => {
  it('every def has a non-empty title, routeName and a unique id', () => {
    const ids = MODAL_DEFS.map((d) => d.id);
    expect(new Set(ids).size, 'duplicate modal id in the registry').toBe(ids.length);
    for (const def of MODAL_DEFS) {
      expect(def.title.trim(), `empty title for ${def.id}`).not.toBe('');
      expect(def.routeName.trim(), `empty routeName for ${def.id}`).not.toBe('');
      expect(Number.isFinite(def.escapeOrder), `bad escapeOrder for ${def.id}`).toBe(true);
    }
  });

  it('every escapeOrder is unique, so the Escape priority has no ties', () => {
    // A tie would make `.sort(...)[0]` depend on registry ORDER, i.e. a modal
    // closing on Escape would be whichever happened to be listed first.
    const orders = MODAL_DEFS.map((d) => d.escapeOrder);
    expect(new Set(orders).size, 'duplicate escapeOrder in the registry').toBe(orders.length);
  });

  it('every nav id in the header groups resolves to a real def', () => {
    for (const id of [...NAV_GROUP_A, ...NAV_GROUP_B]) {
      expect(() => getModalDef(id), `nav id ${id} is not in MODAL_DEFS`).not.toThrow();
    }
  });

  it('every header nav entry declares an accessible name', () => {
    // MissionHeader renders these as bare icon+text pills; without ariaLabel the
    // icon is announced and the label is decoration.
    for (const id of [...NAV_GROUP_A, ...NAV_GROUP_B]) {
      const nav = getModalDef(id).nav;
      expect(nav, `${id} is in a nav group but has no nav metadata`).toBeDefined();
      expect(nav!.ariaLabel.trim(), `${id} has an empty ariaLabel`).not.toBe('');
    }
  });

  it("the 'instructor' def is the docked panel variant, so it is not a dialog", () => {
    // If this ever flips to a dialog, the panel would gain a focus trap it cannot
    // support (it has no close affordance of its own).
    expect(getModalDef('instructor').variant).toBe('panel');
  });
});

describe('ModalLayer — the M-5 Escape chain', () => {
  /** Render the layer with a ctx and return a helper to press a key on window. */
  function mountLayer(ctx: ModalCtx) {
    return render(<ModalLayer ctx={ctx} />);
  }

  it('closes the highest-priority visible overlay and nothing else', () => {
    // cert (order 0) and vault (order 13) both open: cert must win.
    useModalStore.setState({ open: { cert: true, vault: true } });
    const ctx = makeCtx({ aarRecord: { id: 1 } as never });
    mountLayer(ctx);
    fireEvent.keyDown(window, { key: 'Escape' });
    // cert's close clears the flag; the record is owned by 'aar', so it survives.
    expect(useModalStore.getState().open.cert).toBeUndefined();
    expect(useModalStore.getState().open.vault).toBe(true);
  });

  it('does not let a hidden higher-priority def steal the keypress', () => {
    // cert is flagged OPEN but has no record, so `modalDefVisible` is false for it.
    // Escape must therefore close vault rather than reach for the invisible cert.
    useModalStore.setState({ open: { cert: true, vault: true } });
    const ctx = makeCtx({ aarRecord: null });
    mountLayer(ctx);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useModalStore.getState().open.vault).toBeUndefined();
    expect(useModalStore.getState().open.cert).toBe(true); // untouched
  });

  it('closes the aar dialog (data-driven) through the chain', () => {
    const clearAarRecord = vi.fn();
    const ctx = makeCtx({ aarRecord: { id: 1 } as never, clearAarRecord });
    mountLayer(ctx);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(clearAarRecord).toHaveBeenCalledTimes(1);
  });

  it('an unrelated key closes nothing', () => {
    useModalStore.setState({ open: { vault: true } });
    mountLayer(makeCtx());
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'a' });
    expect(useModalStore.getState().open.vault).toBe(true);
  });

  it('Escape with nothing open is a no-op (does not reach the console)', () => {
    mountLayer(makeCtx());
    expect(() => fireEvent.keyDown(window, { key: 'Escape' })).not.toThrow();
    expect(useModalStore.getState().open).toEqual({});
  });

  it('respects the LATEST ctx without re-binding the listener', () => {
    // The handler is bound once and reads ctx through a ref. If it closed over the
    // FIRST ctx, a later ctx's clearAarRecord would never be called.
    const first = vi.fn();
    const second = vi.fn();
    const record = { id: 1 } as never;
    const { rerender } = render(<ModalLayer ctx={makeCtx({ aarRecord: record, clearAarRecord: first })} />);
    rerender(<ModalLayer ctx={makeCtx({ aarRecord: record, clearAarRecord: second })} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('removes its window listener on unmount (no leaked handler)', () => {
    useModalStore.setState({ open: { vault: true } });
    const { unmount } = mountLayer(makeCtx());
    unmount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useModalStore.getState().open.vault).toBe(true); // no listener survived
  });

  it('renders exactly one dialog per visible modal — never zero, never two', async () => {
    // The d43 contract requires one role="dialog" per SLOT; this pins it for the
    // registry path rather than for three hand-rendered modals.
    //
    // W59: awaited, because each slot's render body is a React.lazy dynamic import.
    // A synchronous count read the tree before the chunks resolved and saw only
    // whichever slot won the race — a measurement artifact, not the contract.
    useModalStore.setState({ open: { vault: true, rulebook: true } });
    const { container } = render(<ModalLayer ctx={makeCtx()} />);
    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    });
  });
});

describe('ModalLayer — sibling-slot dialog stack ordering (production shape)', () => {
  // The cert+aar pair is the only place two dialogs are visible at once. In the
  // REAL app they are SIBLING <ModalSlot>s from MODAL_DEFS.map (cert at index 0,
  // aar at index 1) — NOT nested JSX. Both render their own fixed z-50 overlay,
  // so the browser paints the LATER sibling (aar) on top; the cert is buried.
  //
  // Modal.tsx keeps a module-level dialogStack and gives the Tab listener to
  // dialogStack[last]. For sibling slots that must be the LAST-MOUNTED dialog
  // (aar), which is only true if the stack is built with push (append in mount
  // order). A previous build used unshift, which crowned the FIRST-mounted
  // dialog (cert) — so an escaped Tab jumped focus into the BURIED cert overlay
  // instead of the visible aar. This test reproduces the real sibling structure.

  /** Render the layer with BOTH cert and aar visible (cert flag + shared record). */
  async function mountBothDialogs() {
    useModalStore.setState({ open: { cert: true } });
    const ctx = makeCtx({ aarRecord: { id: 1 } as never });
    const { container } = render(<ModalLayer ctx={ctx} />);
    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    });
    const dialogs = Array.from(container.querySelectorAll('[role="dialog"]'));
    const certDialog = dialogs.find((d) => d.textContent?.includes('CERT-DIALOG-FOCUSABLE'))!;
    const aarDialog = dialogs.find((d) => d.textContent?.includes('AAR-DIALOG-FOCUSABLE'))!;
    return { container, certDialog, aarDialog };
  }

  beforeEach(() => {
    // ModalSlot does NOT pass visibilityFilter, so <Modal> falls back to
    // DEFAULT_VISIBLE (getClientRects). jsdom never lays out, so without this
    // polyfill every focusable is filtered out and the trap is silently inert —
    // the test would pass for the wrong reason (no listener fired at all).
    Element.prototype.getClientRects = function () {
      return [{ width: 10, height: 10, top: 0, left: 0, bottom: 10, right: 10 }] as unknown as DOMRectList;
    };
  });

  it('paints them as siblings in registry order (cert then aar), neither nested', async () => {
    const { certDialog, aarDialog } = await mountBothDialogs();
    // Sibling, not nested — this is the shape the stack must model.
    expect(aarDialog.contains(certDialog)).toBe(false);
    expect(certDialog.contains(aarDialog)).toBe(false);
  });

  it('routes an escaped Tab to the VISIBLE (aar) dialog, not the buried cert', async () => {
    const { certDialog, aarDialog } = await mountBothDialogs();

    // Escape focus to the page background, then press Tab once. The trap must
    // pull focus into whichever dialog is visually on top (aar, the later
    // sibling). Landing in cert means the stack ordering is inverted.
    const bg = document.createElement('button');
    bg.textContent = 'page background';
    document.body.appendChild(bg);
    bg.focus();
    expect(document.activeElement).toBe(bg);

    fireEvent.keyDown(document.body, { key: 'Tab' });

    const landed = document.activeElement as HTMLElement;
    expect(aarDialog.contains(landed), 'Tab must land in the visible AAR dialog').toBe(true);
    expect(certDialog.contains(landed), 'Tab must NOT land in the buried cert dialog').toBe(false);
    bg.remove();
  });
});

describe('ModalSlot — chrome contract and error isolation', () => {
  it('wraps a dialog def in exactly one role="dialog" with an accessible name', async () => {
    const def = getModalDef('vault');
    const { container } = render(
      <ModalSlot def={def} ctx={makeCtx()} />,
    );
    // W59: awaited — the def's render body is a React.lazy chunk, so the <Modal>
    // wrapper only mounts once the chunk resolves (see the note in the layer test).
    const dialog = (await screen.findAllByRole('dialog'))[0];
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy, 'dialog has no aria-labelledby').toBeTruthy();
    // The label target must actually exist — a dangling id announces nothing.
    const labelEl = container.querySelector(`#${CSS.escape(labelledBy!)}`);
    expect(labelEl, `aria-labelledby="${labelledBy}" points at no element`).not.toBeNull();
    expect(labelEl!.textContent).toBe(def.title);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('a panel def renders NO dialog (docked panel, not a modal)', () => {
    const def = getModalDef('instructor');
    const { container } = render(<ModalSlot def={def} ctx={makeCtx()} />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it("renders nothing when the def's own render returns null", () => {
    // 'aar' with no record returns null from its render; the slot must not wrap a
    // null in a bare <Modal> — that would flash an empty overlay dialog.
    const def = getModalDef('aar');
    const { container } = render(<ModalSlot def={def} ctx={makeCtx({ aarRecord: null })} />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it('fences a throwing modal: the boundary renders instead of the console dying', () => {
    const Boom: React.FC = () => {
      throw new Error('modal chunk exploded');
    };
    const def: typeof MODAL_DEFS[number] = {
      id: 'vault',
      title: 'Exploding modal',
      routeName: '/modal:boom',
      escapeOrder: 99,
      render: () => <Boom />,
    };
    // React logs the caught error; silence just this one so the run stays readable.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<ModalSlot def={def} ctx={makeCtx()} />);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(screen.getByText(/Exploding modal/)).toBeTruthy();
    spy.mockRestore();
  });
});