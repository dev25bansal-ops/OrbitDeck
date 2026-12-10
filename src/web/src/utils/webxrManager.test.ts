/**
 * W59 (2026-10-05): unit suite for webxrManager — the immersive-ar entry
 * point with hit-test, the thermal DOM overlay, and APPS-42 voice commands.
 *
 * jsdom has no WebXR (navigator.xr) and no Web Speech, so enterAR exercises its
 * two documented no-op branches: "no navigator" and "navigator without xr".
 * The overlay builder is then driven directly through the DOM it produces.
 *
 * The singleton is stateful, so every test resets it via exitAR().
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webxrManager } from './webxrManager';
import type { ThermalOverlayData } from './webxrManager';

const OVERLAY_ID = 'orbitdeck-xr-overlay';

const node = (id: string, temperatureC: number, status = 'nominal'): ThermalOverlayData => ({
  id,
  name: `${id} NAME`,
  temperatureC,
  status,
});

const overlay = (): HTMLElement | null => document.getElementById(OVERLAY_ID);

describe('webxrManager — capability detection', () => {
  afterEach(() => {
    webxrManager.exitAR();
    document.body.innerHTML = '';
  });

  it('isSupported() is false when navigator has no xr', async () => {
    expect(await webxrManager.isSupported()).toBe(false);
  });

  it('isSupported() is false (never throws) when isSessionSupported rejects', async () => {
    // A rejecting probe must degrade to "unsupported", not surface an
    // unhandled rejection to the XR button's click handler.
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.reject(new Error('nope')),
    };
    await expect(webxrManager.isSupported()).resolves.toBe(false);
    delete (navigator as unknown as { xr?: unknown }).xr;
  });

  it('isSupported() is false when isSessionSupported throws SYNCHRONOUSLY', async () => {
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => {
        throw new Error('boom');
      },
    };
    await expect(webxrManager.isSupported()).resolves.toBe(false);
    delete (navigator as unknown as { xr?: unknown }).xr;
  });

  it('isSupported() is true when the device reports immersive-ar support', async () => {
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: (m: string) => Promise.resolve(m === 'immersive-ar'),
    };
    await expect(webxrManager.isSupported()).resolves.toBe(true);
    delete (navigator as unknown as { xr?: unknown }).xr;
  });

  it('isActive() is false before any session', () => {
    expect(webxrManager.isActive()).toBe(false);
  });
});

describe('webxrManager — enterAR without WebXR', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    webxrManager.exitAR();
    document.body.innerHTML = '';
    delete (navigator as unknown as { xr?: unknown }).xr;
  });

  it('resolves without throwing and stays inactive when navigator.xr is absent', async () => {
    await expect(webxrManager.enterAR([node('OBC', 28.5)])).resolves.toBeUndefined();
    expect(webxrManager.isActive()).toBe(false);
    // No overlay may be fabricated when AR never started.
    expect(overlay()).toBeNull();
  });

  it('resolves without throwing when immersive-ar is unsupported', async () => {
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(false),
      requestSession: () => Promise.reject(new Error('must not be called')),
    };
    await expect(webxrManager.enterAR([node('OBC', 28.5)])).resolves.toBeUndefined();
    expect(webxrManager.isActive()).toBe(false);
    expect(overlay()).toBeNull();
  });

  it('cleans up and stays inactive when requestSession rejects', async () => {
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () => Promise.reject(new Error('user denied')),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(webxrManager.enterAR([node('OBC', 28.5)])).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    expect(webxrManager.isActive()).toBe(false);
    // A failed session must not leave an orphan overlay behind.
    expect(overlay()).toBeNull();
    warn.mockRestore();
  });

  it('notifies the session-change callback false on a failed entry', async () => {
    const seen: boolean[] = [];
    const requestSession = vi.fn().mockRejectedValue(new Error('user denied'));
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // Only the onSessionChange slot — onCommand is left undefined.
    await webxrManager.enterAR([], undefined, (a) => seen.push(a));

    // Exercises the actual requestSession rejection/error path
    expect(requestSession).toHaveBeenCalledWith(
      'immersive-ar',
      expect.objectContaining({ requiredFeatures: ['hit-test', 'local'] }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[WebXR] enterAR failed'),
      expect.any(Error),
    );
    // No session was ever opened, so the callback must not claim "active".
    expect(seen).not.toContain(true);
    expect(seen).toEqual([]);
    expect(webxrManager.isActive()).toBe(false);
    expect(overlay()).toBeNull();
    warn.mockRestore();
  });
});

describe('webxrManager — exitAR with no session', () => {
  afterEach(() => {
    webxrManager.exitAR();
    document.body.innerHTML = '';
  });

  it('is idempotent and never throws', () => {
    expect(() => webxrManager.exitAR()).not.toThrow();
    expect(() => webxrManager.exitAR()).not.toThrow();
  });

  it('cleans up overlay and resets active state when session.end() returns undefined or throws', async () => {
    const mockSession = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      end: vi.fn().mockReturnValue(undefined), // returns undefined!
      requestReferenceSpace: vi.fn().mockResolvedValue({}),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () => Promise.resolve(mockSession),
    };
    await webxrManager.enterAR([node('OBC', 28.5)]);
    expect(webxrManager.isActive()).toBe(true);
    expect(overlay()).not.toBeNull();

    expect(() => webxrManager.exitAR()).not.toThrow();
    expect(webxrManager.isActive()).toBe(false);
    expect(overlay()).toBeNull();
  });

  it('removes any overlay element left in the DOM', () => {
    const el = document.createElement('div');
    el.id = OVERLAY_ID;
    document.body.appendChild(el);
    expect(overlay()).not.toBeNull();
    webxrManager.exitAR();
    expect(overlay()).toBeNull();
  });
});

describe('webxrManager — thermal overlay builder (via the public AR path)', () => {
  // The overlay is only built on a successful session, so drive it through a
  // minimal fake XR device. This exercises createThermalOverlay's real output
  // rather than reaching into a private method.
  const fakeSession = () => {
    const listeners: Record<string, (() => void)[]> = {};
    const endedBox = { value: false };
    return {
      ended: endedBox,
      addEventListener: (k: string, fn: () => void) => {
        (listeners[k] ??= []).push(fn);
      },
      requestReferenceSpace: () => Promise.resolve({}),
      requestHitTestSource: () => Promise.resolve({ cancel: vi.fn() }),
      requestAnimationFrame: vi.fn(), // never fires — no XR render loop in jsdom
      end: () => {
        // W59: an arrow function in an object literal has no `this` under
        // noImplicitThis, so the flag is tracked on a closed-over box instead.
        endedBox.value = true;
        for (const fn of listeners['end'] ?? []) fn();
        return Promise.resolve();
      },
    };
  };

  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    webxrManager.exitAR();
    document.body.innerHTML = '';
    delete (navigator as unknown as { xr?: unknown }).xr;
  });

  const installXr = (): void => {
    const session = fakeSession();
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () => Promise.resolve(session),
    };
  };

  it('renders one row per thermal node, using textContent (never innerHTML)', async () => {
    installXr();
    await webxrManager.enterAR([node('OBC', 28.5), node('BATT', 41.2)]);
    const ov = overlay();
    expect(ov).not.toBeNull();
    // Header + 2 rows + hint.
    expect(ov!.children.length).toBe(4);
    expect(ov!.textContent).toContain('OBC — OBC NAME');
    expect(ov!.textContent).toContain('BATT — BATT NAME');
  });

  it('renders hostile node names as inert text (D-47: no markup injection)', async () => {
    installXr();
    await webxrManager.enterAR([
      { id: '<b>x</b>', name: '<script>alert(1)</script>', temperatureC: 10, status: 'nominal' },
    ]);
    const ov = overlay()!;
    expect(ov.querySelector('b')).toBeNull();
    expect(ov.querySelector('script')).toBeNull();
    expect(ov.textContent).toContain('<script>alert(1)</script>');
  });

  it('formats the temperature to 1 dp and shows a non-nominal status', async () => {
    installXr();
    await webxrManager.enterAR([node('OBC', 28.4567, 'hot'), node('SOL', 12)]);
    const ov = overlay()!;
    expect(ov.textContent).toContain('28.5°C (hot)');
    expect(ov.textContent).toContain('12.0°C');
    // 'nominal' is the default form — the status word is not appended.
    expect(ov.textContent).not.toContain('12.0°C (nominal)');
  });

  it('renders a non-finite temperature as an em dash, not "NaN"', async () => {
    installXr();
    await webxrManager.enterAR([node('DEAD', Number.NaN)]);
    expect(overlay()!.textContent).toContain('—°C');
    expect(overlay()!.textContent).not.toContain('NaN');
  });

  it('replaces an existing overlay rather than stacking duplicates', async () => {
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    const first = overlay();
    webxrManager.exitAR();
    installXr();
    await webxrManager.enterAR([node('OBC', 21)]);
    expect(document.querySelectorAll(`#${OVERLAY_ID}`).length).toBe(1);
    expect(overlay()).not.toBe(first);
  });

  it('isActive() is true while a session is open and false after exitAR', async () => {
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    expect(webxrManager.isActive()).toBe(true);
    webxrManager.exitAR();
    expect(webxrManager.isActive()).toBe(false);
    expect(overlay()).toBeNull();
  });

  it('the session-end event tears down the overlay and the active flag', async () => {
    const session = fakeSession();
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () => Promise.resolve(session),
    };
    await webxrManager.enterAR([node('OBC', 20)]);
    expect(webxrManager.isActive()).toBe(true);
    await session.end(); // fires the 'end' listener the manager installed
    expect(webxrManager.isActive()).toBe(false);
    expect(overlay()).toBeNull();
  });

  it('ends a native session granted after the AR entry was cancelled', async () => {
    const session = fakeSession();
    let grantSession!: (value: typeof session) => void;
    const grant = new Promise<typeof session>((resolve) => { grantSession = resolve; });
    const requestSession = vi.fn(() => grant);
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession,
    };
    const onSessionChange = vi.fn();

    const entering = webxrManager.enterAR([node('OBC', 20)], undefined, onSessionChange);
    await Promise.resolve();
    expect(requestSession).toHaveBeenCalledTimes(1);
    webxrManager.exitAR();
    grantSession(session);
    await entering;

    expect(session.ended.value).toBe(true);
    expect(webxrManager.isActive()).toBe(false);
    expect(overlay()).toBeNull();
    expect(onSessionChange).not.toHaveBeenCalled();
  });

  it('cleans up immediately if the headset ends AR while hit testing is being set up', async () => {
    let grantSource!: (value: { cancel: () => void }) => void;
    const grant = new Promise<{ cancel: () => void }>((resolve) => { grantSource = resolve; });
    let hitTestRequested!: () => void;
    const hitTestPending = new Promise<void>((resolve) => { hitTestRequested = resolve; });
    const session = {
      ...fakeSession(),
      requestHitTestSource: () => { hitTestRequested(); return grant; },
    };
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () => Promise.resolve(session),
    };
    const seen: boolean[] = [];
    const entering = webxrManager.enterAR([node('OBC', 20)], undefined, (active) => seen.push(active));
    await hitTestPending;
    expect(overlay()).not.toBeNull();
    await session.end();
    const overlayAfterEnd = overlay();
    const activeAfterEnd = webxrManager.isActive();
    const cancel = vi.fn();
    grantSource({ cancel });
    await entering;

    expect(overlayAfterEnd).toBeNull();
    expect(activeAfterEnd).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(session.requestAnimationFrame).not.toHaveBeenCalled();
    expect(seen).toEqual([true, false]);
  });

  it('the onSessionChange callback tracks the real session lifecycle', async () => {
    installXr();
    const seen: boolean[] = [];
    await webxrManager.enterAR([node('OBC', 20)], undefined, (a) => seen.push(a));
    expect(seen).toEqual([true]);
    webxrManager.exitAR();
    expect(seen).toEqual([true, false]);
  });

  it('exitAR survives a session whose end() rejects', async () => {
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () =>
        Promise.resolve({ ...fakeSession(), end: () => Promise.reject(new Error('gone')) }),
    };
    await webxrManager.enterAR([node('OBC', 20)]);
    // The .catch(() => {}) on end() is the guard — cleanup must still run.
    expect(() => webxrManager.exitAR()).not.toThrow();
    expect(webxrManager.isActive()).toBe(false);
  });

  it('a failed setup after requestSession ENDS the live session instead of leaking it', async () => {
    // DEFECT: requestSession grants the immersive-AR session (camera access
    // on the headset). If requestReferenceSpace then rejects, the catch path
    // called cleanup() which nulled this.session WITHOUT session.end() — the
    // native session kept running on the headset, its 'end' listener was
    // never attached, and every later exitAR() was a no-op (session was
    // null, unreachable). The operator saw "WebXR failed" while the camera
    // stayed live and the app had no handle to it.
    const end = vi.fn(() => Promise.resolve());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () =>
        Promise.resolve({
          addEventListener: vi.fn(),
          requestReferenceSpace: () => Promise.reject(new Error('local unavailable')),
          requestHitTestSource: vi.fn(),
          requestAnimationFrame: vi.fn(),
          end,
        }),
    };
    await expect(webxrManager.enterAR([node('OBC', 20)])).resolves.toBeUndefined();
    expect(webxrManager.isActive()).toBe(false);
    expect(end, 'the native session leaked — never ended').toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a stale session-end delivered after re-entry cannot destroy the NEW session', async () => {
    // The 'end' listener installed at enterAR calls this.cleanup() on the
    // session CURRENT at the moment the event fires — not the session it is
    // attached to. exitAR() does not cancel its own end event; the platform
    // delivers it asynchronously. The UI toggle (Satellite3DViewerR3F) reads
    // isActive(), which is false right after exitAR, so the operator can
    // re-enter BEFORE the old end event lands. The stale event then destroys
    // the NEW session: isActive() flips false mid-session, the overlay
    // vanishes, and onSessionChange fires a spurious 'false'.
    //
    // end() resolves on the microtask queue, so its 'end' event fires on the
    // next await — exactly the window between exitAR and the next enterAR.
    const makeSession = () => {
      const listeners: Record<string, (() => void)[]> = {};
      return {
        addEventListener: (k: string, fn: () => void) => {
          (listeners[k] ??= []).push(fn);
        },
        requestReferenceSpace: () => Promise.resolve({}),
        requestHitTestSource: () => Promise.resolve({ cancel: vi.fn() }),
        requestAnimationFrame: vi.fn(),
        end: () => {
          const ev = () => {
            for (const fn of listeners['end'] ?? []) fn();
          };
          return Promise.resolve().then(ev);
        },
      };
    };
    let n = 0;
    (navigator as unknown as { xr?: unknown }).xr = {
      isSessionSupported: () => Promise.resolve(true),
      requestSession: () => {
        n += 1;
        return Promise.resolve(makeSession());
      },
    };
    const seen: boolean[] = [];
    await webxrManager.enterAR([node('OBC', 20)], undefined, (a) => seen.push(a));
    expect(webxrManager.isActive()).toBe(true);

    webxrManager.exitAR();
    expect(webxrManager.isActive()).toBe(false);
    // The toggle now shows "inactive" — re-enter before the old end event has
    // been delivered yet.
    await webxrManager.enterAR([node('OBC', 21)], undefined, (a) => seen.push(a));
    expect(webxrManager.isActive()).toBe(true);
    expect(seen).toEqual([true, false, true]);

    // NOW the first session's end event is delivered. It must be a no-op for
    // the second session.
    await Promise.resolve();
    await Promise.resolve();

    expect(webxrManager.isActive(), 'a stale session-end destroyed the live session').toBe(true);
    expect(overlay(), 'a stale session-end removed the live overlay').not.toBeNull();
    expect(seen, 'a stale session-end fired a spurious "inactive" for the new session').toEqual([true, false, true]);
  });
});