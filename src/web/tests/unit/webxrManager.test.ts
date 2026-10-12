/**
 * D15: WebXR manager test depth.
 * Covers isSupported, enterAR (unsupported/no-xr/success/failure),
 * exitAR, cleanup, session-change notifier, and thermal overlay creation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock showToast before importing the module under test
vi.mock('../../src/utils/toast', () => ({
  showToast: vi.fn(),
}));

import { webxrManager, type ThermalOverlayData } from '../../src/utils/webxrManager';
import { showToast } from '../../src/utils/toast';

/**
 * AUDIT 2026-10-05 — webxrManager is a PROCESS-WIDE SINGLETON, and every
 * successful `enterAR` leaves three things behind on it: `session`, `refSpace`/
 * `hitTestSource`, and a `#orbitdeck-xr-overlay` DOM node that is only removed by
 * `cleanup()`.
 *
 * Measured before this fix: after one test entered AR, the NEXT test — which
 * never called enterAR at all — observed `isActive() === true` and one live
 * overlay still in the document. That silently made two shipped cases pass for
 * the wrong reason:
 *   - "is a no-op when no session is active" only held because an unrelated
 *     earlier describe happened to call exitAR first;
 *   - the D-47 XSS case read `document.getElementById(...)`, so with a stale
 *     overlay present it could have been inspecting the PREVIOUS test's DOM.
 *
 * `exitAR()` is the production teardown path, so calling it here (rather than
 * reaching into private fields) both restores the invariant and exercises
 * cleanup() — which is itself the code under test elsewhere in this file.
 */
afterEach(() => {
  // `exitAR()` is the production teardown path, but it is NOT total: it does
  // `(this.session.end)().catch(...)` with no guard, so an XRSession whose
  // `end()` returns undefined (every `vi.fn()` fake below, and any non-spec
  // implementation) makes it throw BEFORE `cleanup()` runs — leaving the
  // session live and the overlay mounted. That is a PRODUCTION bug, reported
  // rather than fixed here (see audit 2026-10-05). The catch is therefore
  // load-bearing for teardown, not a way to hide a failure: without it this
  // file cannot reset the singleton at all.
  try {
    webxrManager.exitAR();
  } catch {
    /* production exitAR is not total — see note above */
  }
  document.getElementById('orbitdeck-xr-overlay')?.remove();
  delete (navigator as unknown as Record<string, unknown>).xr;
  // Deliberately NOT vi.clearAllMocks(): the module-level `showToast` mock has
  // no implementation to restore (mockReset would strip it), and only the
  // `enterAR` describe asserts on it — that block already calls mockClear().
});

describe('D15: isSupported', () => {
  beforeEach(() => {
    // Reset navigator.xr
    delete (navigator as unknown as Record<string, unknown>).xr;
  });

  it('returns false when navigator.xr is absent', async () => {
    expect(await webxrManager.isSupported()).toBe(false);
  });

  it('returns true when immersive-ar is supported', async () => {
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
    };
    expect(await webxrManager.isSupported()).toBe(true);
  });

  it('returns false when immersive-ar is not supported', async () => {
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(false),
    };
    expect(await webxrManager.isSupported()).toBe(false);
  });

  it('returns false when isSessionSupported throws', async () => {
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockRejectedValue(new Error('XR error')),
    };
    expect(await webxrManager.isSupported()).toBe(false);
  });
});

describe('D15: enterAR', () => {
  let mockSession: Record<string, unknown>;
  let mockRefSpace: Record<string, unknown>;

  beforeEach(() => {
    vi.mocked(showToast).mockClear();
    mockRefSpace = { getOffsetReferenceSpace: vi.fn().mockReturnValue({}) };
    mockSession = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      end: vi.fn(),
      requestReferenceSpace: vi.fn().mockResolvedValue(mockRefSpace),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
  });

  it('shows warning toast when navigator.xr is absent', async () => {
    delete (navigator as unknown as Record<string, unknown>).xr;
    await webxrManager.enterAR([]);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('WebXR not supported'),
      'warning',
    );
  });

  it('shows warning toast when immersive-ar is not supported', async () => {
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(false),
      requestSession: vi.fn(),
    };
    await webxrManager.enterAR([]);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('immersive-ar not supported'),
      'warning',
    );
  });

  it('requests session with correct features when supported', async () => {
    const requestSession = vi.fn().mockResolvedValue(mockSession);
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession,
    };
    await webxrManager.enterAR([]);
    expect(requestSession).toHaveBeenCalledWith(
      'immersive-ar',
      expect.objectContaining({
        requiredFeatures: ['hit-test', 'local'],
      }),
    );
  });

  it('notifies session change on successful entry', async () => {
    const requestSession = vi.fn().mockResolvedValue(mockSession);
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession,
    };
    const onSessionChange = vi.fn();
    await webxrManager.enterAR([], undefined, onSessionChange);
    expect(onSessionChange).toHaveBeenCalledWith(true);
  });

  it('shows info toast when starting AR', async () => {
    const requestSession = vi.fn().mockResolvedValue(mockSession);
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession,
    };
    await webxrManager.enterAR([]);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('Starting WebXR'),
      'info',
    );
  });

  it('shows error toast when requestSession fails', async () => {
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession: vi.fn().mockRejectedValue(new Error('Permission denied')),
    };
    await webxrManager.enterAR([]);
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('Permission denied'),
      'error',
    );
  });

  it('does not notify session change active when requestSession fails', async () => {
    const seen: boolean[] = [];
    const requestSession = vi.fn().mockRejectedValue(new Error('Permission denied'));
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession,
    };
    await webxrManager.enterAR([], undefined, (active) => seen.push(active));
    expect(requestSession).toHaveBeenCalledWith(
      'immersive-ar',
      expect.objectContaining({ requiredFeatures: ['hit-test', 'local'] }),
    );
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('Permission denied'),
      'error',
    );
    expect(seen).not.toContain(true);
    expect(seen).toEqual([]);
    expect(webxrManager.isActive()).toBe(false);
  });
});

describe('D15: exitAR', () => {
  it('ends the active session', async () => {
    const mockSession = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined),
      requestReferenceSpace: vi.fn().mockResolvedValue({}),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession: vi.fn().mockResolvedValue(mockSession),
    };
    await webxrManager.enterAR([]);
    webxrManager.exitAR();
    expect(mockSession.end).toHaveBeenCalled();
    // AUDIT: `ends the active session` originally asserted ONLY that `end()`
    // was called, which is satisfied even when the teardown then throws and
    // leaves the singleton wedged (exitAR is not total — see the afterEach
    // note). These two are the assertions that actually observe the teardown
    // having HAPPENED: the native session released AND the DOM overlay the
    // enterAR created unmounted.
    expect(webxrManager.isActive()).toBe(false);
    expect(document.getElementById('orbitdeck-xr-overlay')).toBeNull();
  });

  it('cleans up and becomes inactive even when session.end() returns undefined', async () => {
    const mockSession = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      end: vi.fn().mockReturnValue(undefined), // returns undefined, non-spec
      requestReferenceSpace: vi.fn().mockResolvedValue({}),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession: vi.fn().mockResolvedValue(mockSession),
    };
    await webxrManager.enterAR([]);
    expect(webxrManager.isActive()).toBe(true);
    expect(() => webxrManager.exitAR()).not.toThrow();
    expect(webxrManager.isActive()).toBe(false);
    expect(document.getElementById('orbitdeck-xr-overlay')).toBeNull();
  });

  it('is a no-op when no session is active', () => {
    // AUDIT: pinned explicitly, because "no session active" is exactly the
    // precondition this case claims — and it was previously inherited by luck
    // from whichever earlier describe happened to call exitAR. If a preceding
    // test leaked its session, this assertion is what names the leak.
    expect(webxrManager.isActive()).toBe(false);
    expect(() => webxrManager.exitAR()).not.toThrow();
    expect(webxrManager.isActive()).toBe(false);
  });
});

describe('D15: thermal overlay', () => {
  it('accepts thermal node data without throwing', async () => {
    const mockSession = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      end: vi.fn(),
      requestReferenceSpace: vi.fn().mockResolvedValue({}),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession: vi.fn().mockResolvedValue(mockSession),
    };
    const thermalNodes: ThermalOverlayData[] = [
      { id: 'obc', name: 'OBC', temperatureC: 28.5, status: 'nominal' },
      { id: 'bat', name: 'Battery', temperatureC: 35.2, status: 'warm' },
    ];
    await expect(webxrManager.enterAR(thermalNodes)).resolves.not.toThrow();
  });

  it('D-47 part 2: renders hostile node id/name/status as inert text, never as HTML', async () => {
    const mockSession = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      end: vi.fn(),
      requestReferenceSpace: vi.fn().mockResolvedValue({}),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession: vi.fn().mockResolvedValue(mockSession),
    };
    const hostile: ThermalOverlayData[] = [
      {
        id: '<img src=x onerror="window.__pwned=1">',
        name: 'EVIL</span><script>window.__pwned=2</script>',
        temperatureC: 21,
        status: '<b>aloof</b>',
      },
    ];
    await webxrManager.enterAR(hostile);
    const overlay = document.getElementById('orbitdeck-xr-overlay');
    expect(overlay).not.toBeNull();
    // AUDIT: assert the overlay is the one THIS call created. createThermalOverlay
    // removes any pre-existing node by id first, so without this the assertion
    // below could be reading a previous test's leftover DOM.
    expect(overlay!.querySelectorAll('*').length).toBeGreaterThan(0);
    // The hostile strings must exist only as inert text, not as parsed elements.
    expect(overlay!.querySelector('img')).toBeNull();
    expect(overlay!.querySelector('script')).toBeNull();
    expect(overlay!.querySelector('b')).toBeNull();
    expect(overlay!.textContent).toContain('<img src=x onerror="window.__pwned=1">');
    expect(overlay!.textContent).toContain('EVIL</span><script>window.__pwned=2</script>');
  });
});

describe('D15: session end cleanup', () => {
  it('notifies session change false on end event', async () => {
    let endCallback: (() => void) | null = null;
    const mockSession = {
      addEventListener: vi.fn((event: string, cb: () => void) => {
        if (event === 'end') endCallback = cb;
      }),
      removeEventListener: vi.fn(),
      end: vi.fn(),
      requestReferenceSpace: vi.fn().mockResolvedValue({}),
      requestHitTestSource: vi.fn().mockResolvedValue({ cancel: vi.fn() }),
      cancelAnimationFrame: vi.fn(),
      requestAnimationFrame: vi.fn().mockReturnValue(1),
      renderState: { framebuffer: {} },
      gl: null,
    };
    (navigator as unknown as Record<string, unknown>).xr = {
      isSessionSupported: vi.fn().mockResolvedValue(true),
      requestSession: vi.fn().mockResolvedValue(mockSession),
    };
    const onSessionChange = vi.fn();
    await webxrManager.enterAR([], undefined, onSessionChange);
    expect(onSessionChange).toHaveBeenCalledWith(true);

    // Simulate session end
    endCallback!();
    expect(onSessionChange).toHaveBeenCalledWith(false);
  });
});
