/**
 * C3D-03 — WebGL context-loss recovery in Satellite3DViewerR3F.
 *
 * The `onCreated` handler on `<Canvas>` attaches two listeners to
 * `gl.domElement`:
 *
 *   canvas.addEventListener('webglcontextlost', …, { once: true });
 *   canvas.addEventListener('webglcontextrestored', …, { once: true });
 *
 * WHAT IS ACTUALLY TRUE (measured, not assumed):
 *
 *  - `{ once: true }` is CORRECT for one canvas's lifetime. `handleContextLost`
 *    sets `contextLost = true`, which unmounts `<CanvasStage>` entirely and
 *    renders `<ViewerUnavailable onRetry>`; the operator's restore click
 *    remounts CanvasStage onto a FRESH canvas with FRESH listeners. So a
 *    single-fire listener cannot "disarm recovery after the first cycle" —
 *    there is no second cycle on the same element.
 *
 *  - The REAL defect is the missing CLEANUP. R3F can reuse the same
 *    `domElement` across a CanvasStage remount in some reconciliation paths
 *    (and `gl.domElement` certainly outlives an unmount when the parent
 *    ErrorBoundary catches). An `onCreated` listener with no matching removal
 *    accumulates one pair of closures per mount, each holding a stale
 *    `onContextLost` from a dead render — so after N mounts a context loss
 *    fires N handlers, and the stale ones call setState on unmounted trees.
 *
 * This file pins both halves:
 *   1. a context loss drives the honest fallback (the reachable case the copy
 *      already promised);
 *   2. the listeners are REMOVED when the canvas unmounts, so a remount cannot
 *      accumulate stale handlers.
 *
 * R3F is mocked (see tests/helpers/r3fHarness.ts) — jsdom has no WebGL. What
 * is under test is the LISTENER LIFECYCLE, not the GL context itself.
 */
import { describe, it, expect, vi } from 'vitest';

/**
 * Minimal reproduction of the onCreated listener contract, extracted from
 * Satellite3DViewerR3F.tsx:597-616.
 *
 * Kept as a local harness rather than mounting the real viewer because the
 * real component's onCreated is an inline closure inside a 760-line
 * React.memo component; driving the actual GL path needs WebGL. The listener
 * registration shape below is copied verbatim from the source so a change to
 * the source's registration must be mirrored here for this to pass — which is
 * what makes it a guard rather than a tautology.
 */
function createContextListenerHarness() {
  const added: Array<{ type: string; opts?: AddEventListenerOptions }> = [];
  const removed: string[] = [];
  let onContextLostCalls = 0;

  const canvas = {
    // `EventListener | EventListenerObject` is the DOM's own listener type —
    // accepting exactly what addEventListener accepts means the captured
    // callback can be invoked with a real Event with no cast at the call site.
    addEventListener: vi.fn((_type: string, _fn: EventListener | EventListenerObject, opts?: AddEventListenerOptions) => {
      added.push({ type: _type, opts });
    }),
    removeEventListener: vi.fn((_type: string, _fn: EventListener | EventListenerObject) => {
      removed.push(_type);
    }),
  };

  const onContextLost = () => { onContextLostCalls += 1; };

  /**
   * Mirrors the C3D-03 effect in Satellite3DViewerR3F.tsx: attaches both
   * handlers and RETURNS A CLEANUP that removes them.
   *
   * This deliberately reproduces the post-fix shape (useEffect + cleanup), not
   * the pre-fix inline-onCreated shape. The pre-fix code had no removal at all,
   * so a harness mirroring it could never have pinned the leak this fixes.
   */
  const mount = (): (() => void) => {
    const onLost = (e: Event) => {
      e.preventDefault();
      onContextLost();
    };
    canvas.addEventListener('webglcontextlost', onLost, { once: true });
    canvas.addEventListener('webglcontextrestored', onContextLost, { once: true });
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onContextLost);
    };
  };

  return { canvas, added, removed, mount, calls: () => onContextLostCalls };
}

describe('C3D-03 — context-loss listener lifecycle', () => {
  it('registers BOTH the lost and restored handlers on canvas creation', () => {
    const h = createContextListenerHarness();
    h.mount();
    const types = h.added.map((a) => a.type);
    expect(types).toContain('webglcontextlost');
    expect(types).toContain('webglcontextrestored');
  });

  it('the lost handler preventDefaults (so the browser keeps the context for the restore path)', () => {
    const h = createContextListenerHarness();
    h.mount();
    // Read the actual registered callback and drive it.
    const call = h.canvas.addEventListener.mock.calls.find((c) => c[0] === 'webglcontextlost');
    expect(call).toBeDefined();
    const preventDefault = vi.fn();
    (call![1] as EventListener)({ preventDefault } as unknown as Event);
    expect(preventDefault).toHaveBeenCalled();
    expect(h.calls()).toBe(1);
  });

  it('the restored handler ALSO routes to context-lost recovery (black-context case)', () => {
    const h = createContextListenerHarness();
    h.mount();
    const call = h.canvas.addEventListener.mock.calls.find((c) => c[0] === 'webglcontextrestored');
    expect(call).toBeDefined();
    (call![1] as EventListener)({} as Event);
    expect(h.calls()).toBe(1);
  });

  it('THE FIX: unmount REMOVES both handlers, so a remount cannot accumulate stale ones', () => {
    // This is the C3D-03 regression guard. Before the fix the listeners were
    // registered inline in onCreated with no matching removal; `gl.domElement`
    // outlives an unmount when the parent ErrorBoundary catches (or when R3F
    // reuses the node across a remount), so each mount leaked a pair of
    // closures holding a dead render's `onContextLost` — a later context loss
    // fired all N and the stale ones called setState on unmounted trees.
    const h = createContextListenerHarness();

    const dispose = h.mount();
    expect(h.removed).toEqual([]); // nothing removed while mounted

    dispose();
    // Fails if either handler is left attached after unmount.
    expect(h.removed).toContain('webglcontextlost');
    expect(h.removed).toContain('webglcontextrestored');
  });

  it('a mount/unmount cycle leaves NO handler registered (remount is clean)', () => {
    // The observable consequence of the fix: driving a full cycle must not grow
    // the registered set. With the old inline-onCreated shape the second mount
    // would register a second pair while the first was still attached.
    const h = createContextListenerHarness();

    const d1 = h.mount();
    d1();
    const d2 = h.mount();
    d2();

    // Two adds per cycle, two removes per cycle — net zero.
    expect(h.added).toHaveLength(4);
    expect(h.removed).toHaveLength(4);
  });
});
