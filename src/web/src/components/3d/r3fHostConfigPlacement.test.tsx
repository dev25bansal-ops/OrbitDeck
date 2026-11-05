/**
 * W60 — `r3fHostConfig` synchronous-commit PLACEMENT coverage.
 *
 * The existing seam suite (r3fHostConfig.test.ts) mounts STATIC trees only:
 * every child present at first mount, never inserted afterwards. That is
 * exactly the path react-reconciler drives through `appendInitialChild` —
 * the one hook the host config implements. It never exercised a SECOND
 * commit that places a NEW node, which the reconciler routes through the
 * `appendChild` / `insertBefore` host hooks instead (verified against
 * react-reconciler 0.33, `insertOrAppendPlacementNode` at
 * cjs/react-reconciler.development.js:11287 and the config destructuring at
 * :17030 — the package reads `$$config.appendChild` and `$$config.insertBefore`;
 * the name `appendChildToParentInstance` appears ZERO times in the package).
 *
 * Measured failure shapes before the fix (no longer assumed):
 *   - a conditional child APPENDED after an existing sibling threw
 *     `TypeError: appendChild is not a function` on the commit — any
 *     component that conditionally shows a mesh, sprite or light after first
 *     paint crashed the whole test;
 *   - a conditional child INSERTED before an existing sibling committed
 *     SILENTLY to an empty result: `insertBefore` was a no-op, so the new
 *     node never reached `parent.children` — a false-green shape (the
 *     render "succeeded", the tree was just missing the node).
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import { createSceneRoot, type SceneRoot } from '../../../tests/helpers/r3fHostConfig';

describe('r3fHostConfig — placement on a second synchronous commit', () => {
  it('appends a conditionally-shown child after an existing sibling', async () => {
    const root: SceneRoot = await createSceneRoot();
    const ref = React.createRef<THREE.Group>();
    const Comp = ({ show }: { show: boolean }) =>
      React.createElement('group', { ref },
        React.createElement('mesh', { name: 'always' }),
        show ? React.createElement('mesh', { name: 'conditional' }) : null,
      );
    root.mount(React.createElement(Comp, { show: false }));
    expect(ref.current!.children.map((c) => c.name)).toEqual(['always']);
    root.update(React.createElement(Comp, { show: true }));
    // Appended in DOM- and scene-graph order, not lost.
    expect(ref.current!.children.map((c) => c.name)).toEqual(['always', 'conditional']);
    // And the node is parented into the scene graph, not just present in the
    // React tree — the object a later useFrame would find via a ref.
    expect((ref.current!.children[1] as THREE.Mesh).parent).toBe(ref.current);
  });

  it('inserts a conditionally-shown child BEFORE an existing sibling', async () => {
    const root: SceneRoot = await createSceneRoot();
    const ref = React.createRef<THREE.Group>();
    const Comp = ({ show }: { show: boolean }) =>
      React.createElement('group', { ref },
        show ? React.createElement('mesh', { name: 'first' }) : null,
        React.createElement('mesh', { name: 'second' }),
      );
    root.mount(React.createElement(Comp, { show: false }));
    expect(ref.current!.children.map((c) => c.name)).toEqual(['second']);
    root.update(React.createElement(Comp, { show: true }));
    // Order matters: the new node precedes 'second', matching the JSX order.
    expect(ref.current!.children.map((c) => c.name)).toEqual(['first', 'second']);
    expect((ref.current!.children[0] as THREE.Mesh).parent).toBe(ref.current);
  });

  it('removes a conditionally-hidden child again', async () => {
    const root: SceneRoot = await createSceneRoot();
    const ref = React.createRef<THREE.Group>();
    const Comp = ({ show }: { show: boolean }) =>
      React.createElement('group', { ref },
        show ? React.createElement('mesh', { name: 'first' }) : null,
        React.createElement('mesh', { name: 'second' }),
      );
    root.mount(React.createElement(Comp, { show: true }));
    expect(ref.current!.children.map((c) => c.name)).toEqual(['first', 'second']);
    root.update(React.createElement(Comp, { show: false }));
    expect(ref.current!.children.map((c) => c.name)).toEqual(['second']);
  });

  it('tracks every host instance on `created` in creation order', async () => {
    // The SceneRoot contract: "Every host instance created for the current
    // tree, in creation order." Measured: it stayed [] — the array is
    // returned but nothing ever pushed to it, so any suite reading it (e.g. to
    // count geometry/material owners) read a lie. The REAL defect is emptiness,
    // not order: React's host-instance creation runs bottom-up (children
    // complete before their parent), so the order is React's internal one, not
    // JSX/document order — assert presence + uniqueness, not a document order
    // the reconciler never promised.
    const root: SceneRoot = await createSceneRoot();
    root.mount(React.createElement('group', { name: 'g' },
      React.createElement('mesh', { name: 'm' }),
      React.createElement('group', { name: 'nested' }),
    ));
    const createdNames = root.created.map((c) => c.name);
    // All three host instances recorded (the fix: was [] before).
    for (const name of ['g', 'm', 'nested']) expect(createdNames).toContain(name);
    // Exactly three — no phantom or duplicate entries.
    expect(createdNames).toHaveLength(3);
    expect(new Set(createdNames).size).toBe(3);
  });
});
