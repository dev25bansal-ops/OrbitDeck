import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import { createSceneRoot, type SceneRoot } from '../../../tests/helpers/r3fHostConfig';

let root: SceneRoot;

beforeEach(async () => { root = await createSceneRoot(); });

describe('r3fHostConfig — the seam itself', () => {
  it('hands a <group ref> a real THREE.Group and attaches its mesh child', () => {
    const ref = React.createRef<THREE.Group>();
    root.mount(
      React.createElement('group', { ref, position: [1, 2, 3] },
        React.createElement('mesh', { position: [0, 1, 0] })),
    );
    expect(ref.current).toBeInstanceOf(THREE.Group);
    expect(ref.current!.position.toArray()).toEqual([1, 2, 3]);
    expect(ref.current!.children).toHaveLength(1);
    expect(ref.current!.children[0]).toBeInstanceOf(THREE.Mesh);
    expect((ref.current!.children[0] as THREE.Mesh).position.toArray()).toEqual([0, 1, 0]);
  });

  it('copies vector props into the object rather than aliasing them', () => {
    const pos = new THREE.Vector3(1, 1, 1);
    const ref = React.createRef<THREE.Group>();
    root.mount(React.createElement('group', { ref, position: pos }));
    pos.set(9, 9, 9);
    expect(ref.current!.position.toArray()).toEqual([1, 1, 1]);
  });

  it('runs hooks inside component bodies and commits synchronously', () => {
    const seen: string[] = [];
    const Comp = ({ n }: { n: number }) => {
      const [v] = React.useState(() => n);
      seen.push(String(v));
      return React.createElement('group', null);
    };
    root.mount(React.createElement(Comp, { n: 42 }));
    expect(seen).toEqual(['42']);
  });

  it('detaches a ref on unmount, like React 19 does in the browser', () => {
    const ref = React.createRef<THREE.Group>();
    root.mount(React.createElement('group', { ref }));
    expect(ref.current).not.toBeNull();
    root.unmount();
    expect(ref.current).toBeNull();
  });

  it('builds geometry and material children of a mesh', () => {
    const ref = React.createRef<THREE.Mesh>();
    root.mount(
      React.createElement('mesh', { ref },
        React.createElement('sphereGeometry', { args: [36, 8, 8] }),
        React.createElement('meshStandardMaterial', { color: 0xff0000 })),
    );
    const mesh = ref.current!;
    expect(mesh.geometry).toBeInstanceOf(THREE.SphereGeometry);
    expect((mesh.geometry as THREE.SphereGeometry).parameters.radius).toBe(36);
    expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect((mesh.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xff0000);
  });

  it('re-renders with new props (updates are committed)', () => {
    const ref = React.createRef<THREE.Group>();
    root.mount(React.createElement('group', { ref, position: [0, 0, 0] }));
    root.update(React.createElement('group', { ref, position: [5, 0, 0] }));
    expect(ref.current!.position.x).toBe(5);
  });

  it('re-renders a FUNCTION component so a child of a host element sees new props', () => {
    // `root.update` on a host element is covered above, but a component suite
    // updates the props of a FUNCTION component nested inside one, and that path
    // additionally has to re-render the function, not just its host output.
    const seen: number[] = [];
    const Inner = ({ n }: { n: number }) => {
      seen.push(n);
      return React.createElement('group', null);
    };
    root.mount(React.createElement('group', null, React.createElement(Inner, { n: 1 })));
    root.update(React.createElement('group', null, React.createElement(Inner, { n: 2 })));
    expect(seen).toEqual([1, 2]);
  });

  it('parents the mounted tree into rootObject and detaches it again on unmount', () => {
    // `appendChildToContainer` / `removeChildFromContainer` were both no-ops, so
    // the container stayed empty across a whole mount/unmount cycle: the mounted
    // scene was unobservable at the top level and `unmount()` had no visible
    // effect on the scene graph. Both hooks are load-bearing for that.
    root.mount(React.createElement('group', null));
    expect(root.rootObject.children).toHaveLength(1);
    root.unmount();
    expect(root.rootObject.children).toHaveLength(0);
  });
});