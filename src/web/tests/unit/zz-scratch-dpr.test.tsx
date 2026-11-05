/**
 * SCRATCH — does R3F 9.7.0's real <Canvas> re-apply a CHANGED `dpr` prop?
 *
 * Mounts the REAL @react-three/fiber <Canvas> with a fake renderer (R3F
 * accepts any object with a `.render` method as `gl`), stubs ResizeObserver
 * (jsdom has none, and react-use-measure needs one), then changes the dpr
 * prop and records every setPixelRatio call.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import React, { useEffect, useState } from 'react';
import { render, act } from '@testing-library/react';
import { Canvas, useThree } from '@react-three/fiber';

const calls: number[] = [];

class FakeRenderer {
  domElement = document.createElement('canvas');
  shadowMap = { enabled: false, type: 0 };
  info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 }, programs: [] };
  capabilities = { isWebGL2: true, getMaxAnisotropy: () => 1, maxTextureSize: 4096, precision: 'highp' };
  xr = { enabled: false, isPresenting: false };
  outputColorSpace = 'srgb';
  toneMapping = 0;
  toneMappingExposure = 1;
  autoClear = true;
  setPixelRatio(v: number) { calls.push(v); }
  getPixelRatio() { return calls[calls.length - 1] ?? 1; }
  setSize() {}
  getSize(v: { set: (x: number, y: number) => void }) { v.set(800, 600); }
  setClearColor() {}
  getClearColor(v: { set: (r: number, g: number, b: number) => unknown }) { return v.set(0, 0, 0); }
  render() {}
  setAnimationLoop() {}
  clear() {}
  dispose() {}
  compile() {}
  getContext() { return null; }
  getDrawingBufferSize(v: { set: (x: number, y: number) => void }) { v.set(800, 600); }
}

class RO {
  constructor(cb: () => void) { this.cb = cb; }
  cb: () => void;
  observe() { this.cb(); }
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).ResizeObserver = RO;
  Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
  // jsdom's getBoundingClientRect is all zeros, so R3F's useMeasure never
  // produces a positive container size and configure() never runs.
  Element.prototype.getBoundingClientRect = function () {
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});
afterAll(() => {
  delete (globalThis as Record<string, unknown>).ResizeObserver;
});

function Probe() {
  useThree((s) => s.gl);
  return null;
}

describe('scratch: R3F dpr prop re-application', () => {
  it('records setPixelRatio calls across a dpr prop change', async () => {
    calls.length = 0;
    function Host() {
      const [dpr, setDpr] = React.useState<[number, number]>([1, 1.5]);
      return React.createElement(
        'div',
        null,
        React.createElement(
          Canvas as unknown as React.FC<Record<string, unknown>>,
          { gl: new FakeRenderer() as unknown as never, dpr, camera: { position: [0, 0, 5] } },
          React.createElement(Probe),
        ),
        React.createElement('button', { onClick: () => setDpr([1, 2]) }, 'bump'),
      );
    }
    const { container } = render(React.createElement(Host));
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    console.log('after mount, calls =', calls.slice());
    const btn = container.querySelector('button')!;
    await act(async () => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); await new Promise((r) => setTimeout(r, 100)); });
    console.log('after dpr change, calls =', calls.slice());
    expect(calls.length).toBeGreaterThan(0);
  });
});
