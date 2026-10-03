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
 *  2. the topmost dialog of a stack owns that listener, so AAR + certificate
 *     stacking keeps working and the lower dialog stands down while covered;
 *  3. the listener is removed on unmount — no leaked document handler;
 *  4. the pure wrap decision (`tabWrapTarget`) is tested without layout, which
 *     is also the only honest way to pin the boundary/edge cases in jsdom.
 *
 * The visibility filter is injected as `() => true` through the component's
 * `visibilityFilter` prop: jsdom never lays out, so `getClientRects()` is always
 * empty and the default rect-based filter would silently zero the trap list.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal, tabWrapTarget } from './Modal';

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
});

describe('K4-12: escape recovery via the document-level capture listener', () => {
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

  it('the topmost dialog of a stack owns the recovery — lower dialogs stand down', () => {
    render(
      <div>
        <button data-testid="bg">background control</button>
        <Modal title="outer dialog" visibilityFilter={() => true}>
          <button>outer first</button>
          <Modal title="inner dialog" visibilityFilter={() => true}>
            <button>inner first</button>
          </Modal>
        </Modal>
      </div>,
    );
    escapeToBackground();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('inner first'));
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
});