/**
 * K4-12 (audit 2026-09-30, shard K4) — the Modal focus trap only engaged while
 * focus was already inside the dialog: the Tab cycling lived on the container's
 * own onKeyDown (:67 handlersite), which can never fire for a Tab pressed while
 * focus sits on the page background.
 *
 * Pinned here:
 *  1. an escaped focus (clicked background / reset to <body>) is pulled back
 *     into the dialog by a document-level capture listener on the next Tab —
 *     forward into FIRST, Shift+Tab into LAST;
 *  2. the visually-topmost dialog of a stack (the LAST in DOM order — which
 *     decides paint order for equal z-50 overlays) owns that listener, so AAR +
 *     certificate stacking keeps working and the lower dialog stands down while
 *     covered. DOM order, not mount order: a lazily mounted earlier sibling
 *     may resolve last and still paint UNDER the later sibling.
 *  3. the listener is removed on unmount — no leaked document handler;
 *  4. the pure wrap decision (`tabWrapTarget`) is tested without layout, which
 *     is also the only honest way to pin the boundary/edge cases in jsdom.
 *
 * The visibility filter is injected as `() => true` through the component's
 * `visibilityFilter` prop: jsdom never lays out, so `getClientRects()` is always
 * empty and the default rect-based filter would silently zero the trap list.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from './Modal';
import { queryFocusable, tabWrapTarget } from './modalFocusTrap';

afterEach(cleanup);

function mountSingle() {
  return render(
    <div>
      <button data-testid="bg">background control</button>
      <Modal title="Test dialog" visibilityFilter={() => true}>
        <button>first inside</button>
        <button>second inside</button>
      </Modal>
    </div>,
  );
}

function escapeToBackground() {
  const bg = screen.getByTestId('bg');
  bg.focus();
  expect(document.activeElement).toBe(bg);
}

describe('tabWrapTarget (pure decision)', () => {
  function nodes(count: number) {
    const container = document.createElement('div');
    const buttons = Array.from({ length: count }, () => {
      const b = document.createElement('button');
      container.appendChild(b);
      return b;
    });
    return { container, buttons };
  }

  it('returns null when there is nothing focusable — the trap must not fight', () => {
    const { container } = nodes(0);
    expect(tabWrapTarget(container, [], null, false)).toBeNull();
  });

  it('pulls null/outside/container focus to FIRST forward, LAST on Shift+Tab', () => {
    const { container, buttons } = nodes(3);
    const outside = document.createElement('button');
    for (const active of [null, outside, container]) {
      expect(tabWrapTarget(container, buttons, active, false)).toBe(buttons[0]);
      expect(tabWrapTarget(container, buttons, active, true)).toBe(buttons[2]);
    }
  });

  it('wraps forward from LAST and backward from FIRST', () => {
    const { container, buttons } = nodes(3);
    expect(tabWrapTarget(container, buttons, buttons[2], false)).toBe(buttons[0]);
    expect(tabWrapTarget(container, buttons, buttons[0], true)).toBe(buttons[2]);
  });

  it('does nothing mid-list and on a non-edge Shift+Tab', () => {
    const { container, buttons } = nodes(3);
    expect(tabWrapTarget(container, buttons, buttons[1], false)).toBeNull();
    expect(tabWrapTarget(container, buttons, buttons[2], true)).toBeNull();
  });

  it('excludes elements with tabindex="-1" from focusables so the trap wraps on true tab targets', () => {
    const container = document.createElement('div');
    const btn1 = document.createElement('button');
    btn1.textContent = 'first';
    const btn2 = document.createElement('button');
    btn2.setAttribute('tabindex', '-1');
    btn2.textContent = 'aux';
    container.appendChild(btn1);
    container.appendChild(btn2);
    const focusables = queryFocusable(container, () => true);
    expect(focusables).toEqual([btn1]);
  });
});

describe('K4-12: escape recovery via the document-level capture listener', () => {
  it('wraps forward to first even when trailing elements have tabindex="-1"', () => {
    render(
      <div>
        <Modal title="Trapped dialog with aux" visibilityFilter={() => true}>
          <button>first inside aux</button>
          <button>second inside aux</button>
          <button tabIndex={-1}>auxiliary inside</button>
        </Modal>
      </div>,
    );
    const first = screen.getByText('first inside aux');
    const second = screen.getByText('second inside aux');
    second.focus();
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });
  it('pulls an escaped forward Tab back into FIRST inside the dialog', () => {
    mountSingle();
    escapeToBackground();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('first inside'));
  });

  it('pulls an escaped Shift+Tab back into LAST inside the dialog', () => {
    mountSingle();
    escapeToBackground();
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText('second inside'));
  });

  it('the LATER-in-DOM dialog of a sibling stack owns the recovery, the earlier one stands down', () => {
    // PRODUCTION SHAPE, not a nested one. Every dialog in the app is a SIBLING
    // <ModalSlot> from MODAL_DEFS.map and renders its own fixed z-50 overlay, so
    // paint order == DOM order: the later sibling paints over the earlier one and
    // owns the escape recovery. This case mounts both at once, where mount order
    // happens to equal DOM order; the "mounted first but later in DOM" divergence
    // (the real cert+aar chunk-load order) is pinned by the next test.
    //
    // An earlier version of this case nested a Modal inside a Modal and asserted
    // the inner one won. That premise is fiction: React runs child effects before
    // parent effects, so a NESTED inner dialog mounts FIRST, which made the test
    // agree with a `unshift` stack that INVERTS the real sibling order, so it
    // passed while production focused the buried dialog. The registry structure
    // itself is pinned in modalLayerRegistry.test.tsx; this case pins the
    // primitive's own sibling-stack contract.
    render(
      <div>
        <button data-testid="bg">background control</button>
        <Modal title="earlier dialog" visibilityFilter={() => true}>
          <button>earlier first</button>
        </Modal>
        <Modal title="later dialog" visibilityFilter={() => true}>
          <button>later first</button>
        </Modal>
      </div>,
    );
    escapeToBackground();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('later first'));
  });

  it('removes the document listener on unmount (cleanup pin)', () => {
    // The background control lives on <body> directly so it survives the
    // unmount of the render tree it would otherwise belong to.
    const bg = document.createElement('button');
    bg.textContent = 'body-level background';
    document.body.appendChild(bg);
    const { unmount } = mountSingle();
    unmount();
    bg.focus();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(bg); // no listener left to redirect
    bg.remove();
  });

  it('crowns the LATER-in-DOM dialog as topmost even when it mounted FIRST (lazy chunk order)', () => {
    // This synthetic pair intentionally differs from production paint order —
    // cert is index 0 (earlier sibling, painted UNDER), aar is index 1 (later
    // sibling, painted OVER). But MOUNT order follows chunk-load order, and the
    // two DIVERGE: aar's chunk loads at scenario completion, so aar's <Modal>
    // mounts FIRST; cert's chunk loads only when the operator clicks "View
    // Certificate", so cert's <Modal> mounts SECOND. The visually topmost dialog
    // is aar (last in DOM) — the trap must crown aar, never the buried cert, even
    // though cert mounted last. A mount-order ("last mounted == topmost") model
    // inverts this and routes the escaped Tab into the hidden certificate.
    function Host({ certOpen, aarOpen }: { certOpen: boolean; aarOpen: boolean }) {
      return (
        <div>
          <button data-testid="bg">background control</button>
          {/* In this fixture the cert slot comes BEFORE the report slot. */}
          {certOpen && (
            <Modal title="certificate" visibilityFilter={() => true}>
              <button>CERT-FOCUSABLE</button>
            </Modal>
          )}
          {aarOpen && (
            <Modal title="aar" visibilityFilter={() => true}>
              <button>AAR-FOCUSABLE</button>
            </Modal>
          )}
        </div>
      );
    }

    // aar's chunk is already loaded (scenario just completed): aar mounts first.
    const { rerender } = render(<Host certOpen={false} aarOpen />);
    // The operator opens the certificate: cert's chunk loads, its <Modal> mounts SECOND.
    rerender(<Host certOpen aarOpen />);

    const bg = screen.getByTestId('bg');
    bg.focus();
    expect(document.activeElement).toBe(bg);

    fireEvent.keyDown(document.body, { key: 'Tab' });

    const aarButton = screen.getByText('AAR-FOCUSABLE');
    const certButton = screen.getByText('CERT-FOCUSABLE');
    // Recovered into the VISIBLE (aar, later-in-DOM) dialog — not the buried cert.
    expect(document.activeElement, 'Tab must land in the visible AAR dialog').toBe(aarButton);
    expect(document.activeElement, 'Tab must NOT land in the buried certificate dialog').not.toBe(certButton);
  });
});

describe('FEAT-14: focus restore on close', () => {
  it('returns focus to the invoking element when the dialog unmounts', () => {
    // The real flow: a header button holds focus, the dialog mounts (stealing it
    // to its own boundary), then unmounts and must hand it back — otherwise the
    // keyboard user is dumped on <body> and must Tab the whole console again.
    function Host({ withDialog }: { withDialog: boolean }) {
      return (
        <div>
          <button data-testid="opener">open the dialog</button>
          {withDialog && (
            <Modal title="the dialog" visibilityFilter={() => true}>
              <button>inside</button>
            </Modal>
          )}
        </div>
      );
    }
    const { rerender } = render(<Host withDialog={false} />);
    const opener = screen.getByTestId('opener');
    opener.focus();
    expect(document.activeElement).toBe(opener);

    // Open: the dialog autofocuses its own boundary, taking focus.
    rerender(<Host withDialog />);
    expect(document.activeElement).not.toBe(opener);

    // Close: focus returns to the element that held it before the mount.
    rerender(<Host withDialog={false} />);
    expect(document.activeElement).toBe(opener);
  });

  it('does NOT throw or focus a detached node when the invoker was removed first', () => {
    // Operator scenario: a modal auto-closes (scenario completes, alarm clears)
    // while the button that opened it has already been unmounted by a re-render.
    // The isConnected guard is what stops `.focus()` on a detached element
    // (which is a silent no-op in jsdom but a no-op that also leaves focus on
    // <body> in a real browser). Without the guard this must not crash.
    const detached = document.createElement('button');
    detached.textContent = 'will be removed';
    document.body.appendChild(detached);
    detached.focus();
    expect(document.activeElement).toBe(detached);

    const { unmount } = render(
      <Modal title="closing dialog" visibilityFilter={() => true}>
        <button>inside</button>
      </Modal>,
    );
    // The invoker vanishes while the dialog is open.
    detached.remove();
    expect(detached.isConnected).toBe(false);

    expect(() => unmount()).not.toThrow();
    // Focus must not be sitting on the detached node.
    expect(document.activeElement).not.toBe(detached);
  });

  it('a stacked close restores focus to the DIALOG BEHIND, not past it to the page', () => {
    // A stacked pair (sibling overlays, fixture order cert
    // first / aar painted on top). Each <Modal> captures the element that held
    // focus at ITS OWN mount, so the restore order is per-mount: closing the
    // topmost (aar) must return focus to the buried cert's content — cert's
    // trap still owns the tree, and its own previouslyFocused (the page)
    // applies only when CERT closes. A "restore to whatever is focused now /
    // always to the outermost opener" model would dump the operator on <body>
    // while a visible dialog still owns the screen.
    function Host({ aarOpen }: { aarOpen: boolean }) {
      return (
        <div>
          {/* Test order: cert first, aar second. */}
          <Modal title="certificate" visibilityFilter={() => true}>
            <button>CERT-CLOSE</button>
          </Modal>
          {aarOpen && (
            <Modal title="aar" visibilityFilter={() => true}>
              <button>AAR-CLOSE</button>
            </Modal>
          )}
        </div>
      );
    }
    const { rerender } = render(<Host aarOpen={false} />);
    const certClose = screen.getByText('CERT-CLOSE');
    certClose.focus();
    expect(document.activeElement).toBe(certClose);

    // aar's chunk resolves at scenario completion, on top of the open cert.
    rerender(<Host aarOpen />);
    const aarClose = screen.getByText('AAR-CLOSE');
    // aar's mount stole focus to its own boundary...
    expect(document.activeElement).not.toBe(aarClose);
    expect(document.activeElement).not.toBe(certClose);

    // Close the aar: focus must come back to the element that held it BEFORE
    // aar mounted — inside the buried cert, not on the page.
    rerender(<Host aarOpen={false} />);
    expect(document.activeElement, 'closing the top dialog must restore the buried dialog, not the page').toBe(
      certClose,
    );
  });

  it('a DOUBLE unmount of the stacked cert+aar pair restores focus to the original opener', () => {
    // Production shape, exactly: aar's chunk loads at scenario completion, so aar
    // mounts FIRST while the operator's focus sits on a page element (the
    // "header opener"). The operator then clicks "View Certificate" INSIDE aar,
    // so cert's chunk loads and cert mounts SECOND — capturing that View
    // Certificate button as its previouslyFocused. A spacecraft swap / record
    // clear then unmounts BOTH dialogs in ONE commit (the W64 aarRecord → null).
    //
    // The keyboard user must land back on the original opener. The hazard (the
    // one the audit flags): cert's previouslyFocused is the View-Cert button,
    // which lives INSIDE aar's now-unmounted subtree — so by the time cert's
    // cleanup runs (after the mutation phase has removed both subtrees) that
    // target is detached and the isConnected guard at Modal.tsx skips it. If
    // cert's skipped restore is the LAST one to run, focus strands on <body>.
    function Host({ mode }: { mode: 'none' | 'aar' | 'both' }) {
      return (
        <div>
          <button data-testid="opener">header opener</button>
          {/* aar first — its chunk loaded at scenario completion. */}
          {(mode === 'aar' || mode === 'both') && (
            <Modal title="aar" visibilityFilter={() => true}>
              <button data-testid="view-cert">View Certificate</button>
              <button>AAR-CLOSE</button>
            </Modal>
          )}
          {/* cert second — loads only when the operator clicks View Certificate. */}
          {mode === 'both' && (
            <Modal title="certificate" visibilityFilter={() => true}>
              <button>CERT-CLOSE</button>
            </Modal>
          )}
        </div>
      );
    }
    const { rerender } = render(<Host mode="none" />);
    const opener = screen.getByTestId('opener');
    opener.focus();
    expect(document.activeElement).toBe(opener);

    // aar auto-opens (scenario complete): mounts, captures the opener, steals focus.
    rerender(<Host mode="aar" />);
    const viewCert = screen.getByTestId('view-cert');
    // The operator tabs to "View Certificate" inside aar.
    viewCert.focus();
    expect(document.activeElement).toBe(viewCert);

    // cert loads on the click: mounts, captures the View-Cert button, steals focus.
    rerender(<Host mode="both" />);
    expect(document.activeElement, 'cert should hold focus after it mounts').toBe(screen.getByText('CERT-CLOSE').closest('[role="dialog"]'));

    // The swap lands: record cleared → BOTH dialogs unmount in one commit.
    rerender(<Host mode="none" />);

    // The keyboard user is back on the element that held focus before aar opened —
    // not stranded on <body> or inside a dialog that no longer exists.
    expect(
      document.activeElement,
      'a double unmount stranded focus off the original opener',
    ).toBe(opener);
  });
});

describe('backdrop dismissal (modal-chrome pass)', () => {
  it('closes only when press AND release land on the painted backdrop root', () => {
    const onClose = vi.fn();
    const { container } = render(
      <Modal title="Backdrop dialog" onClose={onClose} visibilityFilter={() => true}>
        <div className="od-dialog-backdrop fixed inset-0 z-50">
          <div className="od-dialog-surface">
            <button>inside surface</button>
          </div>
        </div>
      </Modal>,
    );
    const backdrop = container.querySelector('.od-dialog-backdrop') as HTMLElement;
    const surface = screen.getByText('inside surface');
    expect(backdrop).not.toBeNull();
    // Press inside the surface, release on the backdrop: not a click — no close.
    fireEvent.mouseDown(surface);
    fireEvent.mouseUp(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    // Press on the backdrop, release inside the surface: cancelled drag — no close.
    fireEvent.mouseDown(backdrop);
    fireEvent.mouseUp(surface);
    expect(onClose).not.toHaveBeenCalled();
    // Press + release both on the backdrop root: a true backdrop click — closes.
    fireEvent.mouseDown(backdrop);
    fireEvent.mouseUp(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves the dialog mounted and untouched without an onClose callback', () => {
    const { container } = render(
      <Modal title="No close dialog" visibilityFilter={() => true}>
        <div className="od-dialog-backdrop fixed inset-0 z-50">
          <button>inside</button>
        </div>
      </Modal>,
    );
    const backdrop = container.querySelector('.od-dialog-backdrop') as HTMLElement;
    // A close attempt against a callback-less dialog must be inert, not merely
    // non-throwing: the dialog stays mounted with its content intact.
    expect(() => {
      fireEvent.mouseDown(backdrop);
      fireEvent.mouseUp(backdrop);
    }).not.toThrow();
    expect(screen.getByRole('dialog')).not.toBeNull();
    expect(screen.getByText('inside')).not.toBeNull();
  });
});

describe('scroll-lock (dialog-semantics rollout)', () => {
  it('locks body scroll while a dialog is mounted and restores it on close', () => {
    document.body.style.overflow = 'auto';
    const { unmount } = render(
      <Modal title="locking dialog" visibilityFilter={() => true}>
        <button>inside</button>
      </Modal>,
    );
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe('auto');
    document.body.style.overflow = '';
  });

  it('keeps the lock until the LAST of stacked dialogs closes (refcounted)', () => {
    function Host({ top }: { top: boolean }) {
      return (
        <div>
          <Modal title="certificate" visibilityFilter={() => true}>
            <button>CERT</button>
          </Modal>
          {top && (
            <Modal title="aar" visibilityFilter={() => true}>
              <button>AAR</button>
            </Modal>
          )}
        </div>
      );
    }
    document.body.style.overflow = 'auto';
    const { rerender, unmount } = render(<Host top={false} />);
    expect(document.body.style.overflow).toBe('hidden');
    rerender(<Host top />);
    rerender(<Host top={false} />);
    // The buried certificate is still open — the page must stay locked.
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe('auto');
    document.body.style.overflow = '';
  });
});