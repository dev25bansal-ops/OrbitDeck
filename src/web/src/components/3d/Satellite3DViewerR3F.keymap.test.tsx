/**
 * The viewer's keyboard wiring, exercised as REAL DOM EVENTS.
 *
 * `viewerKeymap.test.ts` pins the grammar and `shadingAfterAction`'s rules in
 * isolation. This file pins the thing neither of those can see: that
 * `Satellite3DViewerR3F` actually BINDS a keydown listener and dispatches the
 * resolved action into the component's own state.
 *
 * That gap is not hypothetical. The keymap module and its 17-test suite landed
 * first; the `useEffect` that consumes them landed separately and late, and for
 * a period the tree carried an `import { viewerKeyAction }` with no caller —
 * oxlint reported it as an unused import and `tsc -b` was silent. A green
 * keymap suite and a dead import coexisted. Only a test that fires a real
 * `KeyboardEvent` and observes the rendered DOM can catch that, so that is what
 * this is.
 *
 * ## How the component is driven without WebGL
 * jsdom has no WebGL context and the viewer's canvas subtree needs one, so
 * `@react-three/fiber` is replaced by the maintained harness in
 * `tests/helpers/r3fHarness.ts` — the same seam `OrbitalMotionRig.frame.test.tsx`
 * uses, and the one this folder's docstrings warn against re-inlining. The
 * toolbar is ordinary React DOM, so what these tests assert (aria-pressed,
 * title text, the LVLH/ECI label) is the real rendered output.
 *
 * The camera-preset path additionally needs `controlsRef.current`, which the
 * harness does not supply; the presets are therefore asserted through their
 * OBSERVABLE side effects (`aria-pressed` / tooltip), and the two rules that
 * live purely in shading state — the ones the component previously spelled out
 * inline at three separate call sites — are asserted fully.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, act, within, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ r: null as null | import('../../../tests/helpers/r3fHarness').R3FHarness }));

vi.mock('@react-three/fiber', async () => {
  const m = await import('../../../tests/helpers/r3fHarness');
  return m.makeR3FMock((h.r = m.createR3FHarness()));
});

// @react-three/drei needs its OWN mock: the fiber harness above replaces
// `@react-three/fiber`, but drei is a separate module whose components
// (`OrbitControls` and friends) import the REAL fiber's `useFrame`, which
// throws outside a canvas. Only `OrbitControls` is imported directly by the
// viewer; the rest of the drei surface is provided as inert intrinsics so any
// transitive import still resolves.
vi.mock('@react-three/drei', () => {
  const passthrough = (name: string) => {
    const C = (props: Record<string, unknown>) =>
      React.createElement('div', { 'data-drei': name }, props.children as React.ReactNode);
    C.displayName = name;
    return C;
  };
  return {
    OrbitControls: passthrough('OrbitControls'),
    useGLTF: () => ({ scene: { traverse: () => {}, children: [], clone: () => ({ traverse: () => {}, children: [] }) }, nodes: {}, materials: {}, animations: [] }),
    useTexture: () => ({ colorSpace: 'srgb', anisotropy: 1, wrapS: 0, wrapT: 0, needsUpdate: true }),
    useProgress: () => ({ progress: 100, active: false }),
    Html: passthrough('Html'),
    Text: passthrough('Text'),
    Billboard: passthrough('Billboard'),
    Stars: passthrough('Stars'),
    Sphere: passthrough('Sphere'),
    Box: passthrough('Box'),
    Line: passthrough('Line'),
    Ring: passthrough('Ring'),
    Cylinder: passthrough('Cylinder'),
    Cone: passthrough('Cone'),
    Torus: passthrough('Torus'),
    Plane: passthrough('Plane'),
  };
});
// `useThree` from the REAL fiber module, which throws "Hooks can only be used
// within the Canvas component!" outside a canvas — and the viewer's
// @react-three/xr is NOT covered by the fiber harness: its <XR> provider calls
// `useThree` from the REAL fiber module, which throws "Hooks can only be used
// within the Canvas component!" outside a canvas — and the viewer's
// ErrorBoundary then swallows the whole toolbar in the fallback, so every
// assertion below would fail with "unable to find role button" instead of
// testing anything. XR is irrelevant to the keyboard grammar: the shortcuts
// never touch a session, and the viewer gates its own XR button behind a probe.
vi.mock('@react-three/xr', () => ({
  XR: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  createXRStore: () => ({
    getState: () => ({ session: null }),
    subscribe: () => () => {},
    enterVR: () => Promise.resolve(null),
  }),
  useXR: () => ({ session: null }),
}));

// WebXR: the viewer probes navigator.xr on mount. jsdom has none, and the
// probe's rejection path is what the component already handles — this keeps
// the mount from awaiting a real session promise.
vi.mock('../../utils/webxrManager', () => ({
  webxrManager: {
    isSupported: () => Promise.resolve(false),
    isActive: () => false,
    enterAR: () => Promise.resolve(),
    exitAR: () => {},
  },
}));

import { Satellite3DViewerR3F } from './Satellite3DViewerR3F';

/**
 * jsdom has no Canvas2D, and the viewer builds its procedural textures on
 * mount. Without a stub, `createLinearGradient` throws inside a texture
 * generator, the outer ErrorBoundary catches it, and the toolbar is replaced
 * by the "3D view stopped" fallback — so every assertion below would fail with
 * "unable to find role button" rather than testing the keyboard grammar. This
 * is the same minimal 2D stub `proceduralTextures.test.ts` installs.
 */
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = function stub(this: HTMLCanvasElement, id: string) {
    if (id !== '2d') return originalGetContext.call(this, id);
    return {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      fillRect: () => {},
      strokeRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      closePath: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      putImageData: () => {},
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      drawImage: () => {},
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      setTransform: () => {},
      createPattern: () => null,
      measureText: () => ({ width: 0 }),
      fillText: () => {},
      strokeText: () => {},
      bezierCurveTo: () => {},
      quadraticCurveTo: () => {},
      ellipse: () => {},
      rect: () => {},
      clip: () => {},
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      canvas: this,
    } as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext;
});
afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
});

/** Press a key on the document, wrapped in act so React flushes the update. */
function press(key: string): void {
  act(() => {
    fireEvent.keyDown(document, { key });
  });
}

/**
 * The camera-preset buttons carry `title` (tooltip), an explicit `aria-label`,
 * and an `aria-pressed` that mirrors the class-based active state — the a11y
 * wave closed that gap, so no class-reading is needed here: "Free" became the
 * accessible name "Camera: Free Orbit Preset" and `isActive` reads aria-pressed.
 */
const FREE_PRESET = { name: /Free Orbit Preset/ };
const FRAME_LVLH = { name: /LVLH/ };
const FRAME_ECI = { name: /ECI/ };

/** True when a toolbar button is rendered in its active/highlighted style. */
function isActive(el: Element): boolean {
  return el.getAttribute('aria-pressed') === 'true';
}

/** Read the aria-pressed state of a toolbar button by its accessible name. */
function pressed(name: string): boolean {
  return screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true';
}

beforeEach(() => {
  // The environment's clear-colour effect reads gl methods the harness's fake
  // gl does not declare. Same no-op stand-ins
  // `RealisticSpaceEnvironment.lvlhRoll.test.tsx` installs: the keyboard
  // grammar does not depend on them, but a mount that throws gets swallowed by
  // the ErrorBoundary and the toolbar disappears.
  const gl = h.r!.state.gl as unknown as Record<string, unknown>;
  gl.getClearColor ??= (target: { set: (r: number, g: number, b: number) => unknown }) => target.set(0, 0, 0);
  gl.setClearColor ??= () => {};
  gl.getPixelRatio ??= () => 1;
  gl.setPixelRatio ??= () => {};
  gl.getSize ??= (v: { set: (x: number, y: number) => unknown }) => v.set(1, 1);
  gl.setSize ??= () => {};
  gl.render ??= () => {};
  gl.setAnimationLoop ??= () => {};
  gl.info ??= { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 }, programs: [] };
  gl.capabilities ??= { isWebGL2: true, getMaxAnisotropy: () => 1 };
  gl.extensions ??= { get: () => null };
  gl.domElement ??= document.createElement('canvas');
  gl.outputColorSpace = 'srgb';
  gl.toneMapping = 0;
  gl.shadowMap ??= { enabled: false, type: 0 };
  gl.autoClear = true;
  gl.compile ??= () => {};
  gl.dispose ??= () => {};
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Satellite3DViewerR3F — keyboard dispatch is actually bound', () => {
  it('mounts and renders the toolbar the shortcuts act on', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    // If the toolbar is not in the DOM, every assertion below would throw
    // rather than fail — this makes the fixture itself explicit.
    expect(screen.getByRole('button', { name: 'Toggle thermal infrared shading' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Toggle CAD wireframe shading' })).toBeTruthy();
  });

  it('T toggles thermal shading on, and off again', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const name = 'Toggle thermal infrared shading';
    expect(pressed(name)).toBe(false);
    press('t');
    expect(pressed(name)).toBe(true);
    press('t');
    expect(pressed(name)).toBe(false);
  });

  it('t and T are the same shortcut (capslock must not matter)', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const name = 'Toggle thermal infrared shading';
    press('T');
    expect(pressed(name)).toBe(true);
    press('T');
    expect(pressed(name)).toBe(false);
  });

  it('W toggles wireframe, and a subsequent T replaces rather than stacks it', () => {
    // The stacking rule is the one the component used to encode inline at two
    // call sites; it is now single-sourced in shadingAfterAction. Asserting it
    // through the real DOM is what proves the component CALLS that helper.
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    press('w');
    expect(pressed('Toggle CAD wireframe shading')).toBe(true);
    press('t');
    expect(pressed('Toggle CAD wireframe shading')).toBe(false);
    expect(pressed('Toggle thermal infrared shading')).toBe(true);
  });

  it('F flips the LVLH/ECI frame label', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    // The frame button's label IS its state — LVLH by default.
    expect(screen.getByRole('button', FRAME_LVLH)).toBeTruthy();
    press('f');
    expect(screen.getByRole('button', FRAME_ECI)).toBeTruthy();
    press('f');
    expect(screen.getByRole('button', FRAME_LVLH)).toBeTruthy();
  });

  it('a digit typed into a text field is NOT claimed by the viewer', () => {
    // The whole reason the keymap checks event.target. Without the guard, `2`
    // typed into the TCC command console would yank the camera mid-procedure.
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    act(() => {
      fireEvent.keyDown(input, { key: '2' });
    });
    // The Free preset is where the camera starts; if the digit had been
    // claimed, the highlight would have moved off it.
    expect(isActive(screen.getByRole('button', FREE_PRESET))).toBe(true);
    document.body.removeChild(input);
  });

  it('Ctrl+digit is left for the browser (tab switch), not claimed', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    act(() => {
      fireEvent.keyDown(document, { key: '1', ctrlKey: true });
    });
    expect(isActive(screen.getByRole('button', FREE_PRESET))).toBe(true);
  });

  it('an unbound key does nothing and throws nothing', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    expect(() => press('q')).not.toThrow();
    expect(() => press('F5')).not.toThrow();
    expect(pressed('Toggle thermal infrared shading')).toBe(false);
  });

  it('keeps camera and display controls in discrete groups with visible pressed labels', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const camera = within(screen.getByRole('group', { name: 'Camera presets' }));
    expect(camera.getAllByRole('button')).toHaveLength(4);
    const free = camera.getByRole('button', FREE_PRESET);
    expect(free.textContent?.trim()).toBe('Free');
    expect(free.classList.contains('od-imaging-control')).toBe(true);
    expect(isActive(free)).toBe(true);

    press('w');
    const display = within(screen.getByRole('group', { name: 'Overlay and shading controls' }));
    const wire = display.getByRole('button', { name: 'Toggle CAD wireframe shading' });
    expect(wire.textContent?.trim()).toBe('Wireframe');
    expect(wire.classList.contains('od-imaging-control')).toBe(true);
    expect(isActive(wire)).toBe(true);
    expect(isActive(free)).toBe(false);
    expect(screen.getByText('CAD wireframe', { exact: true, selector: 'strong' })).toBeTruthy();
  });

  it('retains the hotspot action while grouping the readings in the bottom bar', () => {
    const onSelectComponent = vi.fn();
    render(<Satellite3DViewerR3F onSelectComponent={onSelectComponent} />);
    const pins = screen.getByRole('group', { name: 'Telemetry hotspot pins' });
    // Grouped in the footer bottom bar with the reaction wheels, not docked
    // over the canvas plate (and not inside any `.od-imaging-plate`).
    expect(pins.closest('footer')).not.toBeNull();
    expect(pins.closest('.od-imaging-plate')).toBeNull();
    const wheels = screen.getByRole('group', { name: 'Reaction wheels' });
    expect(wheels.closest('footer')).not.toBeNull();
    fireEvent.click(within(pins).getByRole('button', { name: /RW-2 hotspot/ }));
    expect(onSelectComponent).toHaveBeenCalledWith('RW-2');
    fireEvent.click(screen.getByRole('button', { name: 'Toggle telemetry hotspot pins' }));
    expect(screen.queryByRole('group', { name: 'Telemetry hotspot pins' })).toBeNull();
  });

  it('pairs guidance arrows with a labelled legend only when the layer is shown', () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const name = 'Guidance vector legend';
    expect(screen.queryByRole('list', { name })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Toggle orbital guidance vectors' });
    fireEvent.click(toggle);
    expect(isActive(toggle)).toBe(true);
    const legend = within(screen.getByRole('list', { name }));
    expect(legend.getByText('Nadir')).toBeTruthy();
    expect(legend.getByText('Body X')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole('list', { name })).toBeNull();
  });

  it('discloses shortcuts and capability reasons alongside the gated XR controls', async () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    fireEvent.click(screen.getByText('Camera keys & XR'));
    expect(screen.getByText('Nadir Earth-facing view')).toBeTruthy();
    const immersive = within(screen.getByRole('group', { name: 'Immersive viewing' }));
    await waitFor(() => expect(immersive.getAllByText('Unavailable in this browser')).toHaveLength(2));
    expect((immersive.getByRole('button', { name: 'Enter WebXR' }) as HTMLButtonElement).disabled).toBe(true);
    expect((immersive.getByRole('button', { name: 'Enter immersive VR' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers all three render-quality tiers and persists the pick', async () => {
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const select = await screen.findByLabelText('Render quality tier') as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    const options = Array.from(select.options).map((o) => o.textContent?.trim());
    expect(options).toEqual(['Safe', 'Reduced', 'Full']);

    fireEvent.change(select, { target: { value: 'reduced' } });
    // The probe only ever resolves 0 or 2 — tier 1 must now be reachable
    // from the UI, and the choice must persist for the next visit.
    expect(select.value).toBe('reduced');
    expect(window.localStorage.getItem('orbitdeck.quality')).toBe('reduced');
    expect(screen.getByText(/Render quality: Reduced/)).toBeTruthy();

    fireEvent.change(select, { target: { value: 'safe' } });
    expect(window.localStorage.getItem('orbitdeck.quality')).toBe('safe');
    expect(screen.getByText(/Render quality: Safe/)).toBeTruthy();

    fireEvent.change(select, { target: { value: 'full' } });
    expect(window.localStorage.getItem('orbitdeck.quality')).toBe('full');
    expect(screen.getByText(/Render quality: Full/)).toBeTruthy();
  });

  it('honours a persisted tier on mount (localStorage read by the probe)', async () => {
    window.localStorage.setItem('orbitdeck.quality', 'reduced');
    render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
    const select = await screen.findByLabelText('Render quality tier') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('reduced'));
    window.localStorage.removeItem('orbitdeck.quality');
  });

  // VR entry is gated to the Full quality tier (both the button and the
  // handler, defense in depth). The mock XR store resolves enterVR to null,
  // so reachability — not a live session — is the observable contract here.
  it('disables VR off the Full tier even when immersive-vr is supported, and says why', async () => {
    window.localStorage.removeItem('orbitdeck.quality');
    Object.defineProperty(navigator, 'xr', {
      value: { isSessionSupported: () => Promise.resolve(true) },
      configurable: true,
    });
    try {
      render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
      // Default jsdom probe resolves Full (hardware tier 2); drop explicitly
      // to Reduced through the real selector, so the gate under test is the
      // tier, not the probe default.
      const select = await screen.findByLabelText('Render quality tier') as HTMLSelectElement;
      await waitFor(() => expect(select.disabled).toBe(false));
      fireEvent.change(select, { target: { value: 'reduced' } });
      fireEvent.click(screen.getByText('Camera keys & XR'));
      const immersive = within(screen.getByRole('group', { name: 'Immersive viewing' }));
      const vr = immersive.getByRole('button', { name: 'Enter immersive VR' }) as HTMLButtonElement;
      await waitFor(() => expect(vr.disabled).toBe(true));
      expect(immersive.getByText('Requires Full quality tier')).toBeTruthy();
      expect(vr.title).toBe('VR requires the Full render-quality tier');
    } finally {
      delete (navigator as Navigator & { xr?: unknown }).xr;
      window.localStorage.removeItem('orbitdeck.quality');
    }
  });

  it('enables VR on the Full tier when immersive-vr is supported', async () => {
    window.localStorage.removeItem('orbitdeck.quality');
    Object.defineProperty(navigator, 'xr', {
      value: { isSessionSupported: () => Promise.resolve(true) },
      configurable: true,
    });
    try {
      render(<Satellite3DViewerR3F onSelectComponent={() => {}} />);
      const select = await screen.findByLabelText('Render quality tier') as HTMLSelectElement;
      // The tier resolves via the GPU probe after mount; wait for it before
      // asserting reachability so the enabled state is the resolved one.
      await waitFor(() => expect(select.disabled).toBe(false));
      fireEvent.click(screen.getByText('Camera keys & XR'));
      const immersive = within(screen.getByRole('group', { name: 'Immersive viewing' }));
      const vr = immersive.getByRole('button', { name: 'Enter immersive VR' }) as HTMLButtonElement;
      await waitFor(() => expect(vr.disabled).toBe(false));
      expect(immersive.getByText('Support detected')).toBeTruthy();
      expect(vr.title).toBe('View this 3D twin in immersive VR');
    } finally {
      delete (navigator as Navigator & { xr?: unknown }).xr;
      window.localStorage.removeItem('orbitdeck.quality');
    }
  });
});
