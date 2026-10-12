/**
 * W59 — the LIVE scene sun direction, extracted from RealisticSpaceEnvironment.tsx.
 *
 * WHY this split exists: `sceneSunState` is a module-level singleton that the environment
 * component WRITES every frame and that GuidanceVectors (and other consumers) READ. Being
 * exported from a React component module, it tripped oxlint's
 * `react(only-export-components)` rule (Vite Fast Refresh), which reported it and blocked
 * clean hot-reload of the Earth layer.
 *
 * It is pure shared state with no React in it — exactly the kind of thing that belongs in
 * its own leaf module — so it now lives here. The environment still owns the ONLY writer
 * (its useFrame); this file only owns the object's home and its seeding.
 *
 * Keeping it a SINGLETON matters: moving the object must not fork it. Both the writer
 * (RealisticSpaceEnvironment) and every reader (GuidanceVectors, ConstellationFleetView,
 * Satellite3DViewerR3F) bind this one object, so `live` still flips on the environment's
 * first frame write exactly as before. The D-32 contract comment moved VERBATIM.
 */
import * as THREE from 'three';
import { texUnitVector, solarDeclinationDeg } from '../../utils/sunGeometry';

/**
 * D-32: LIVE scene sun direction — the single source shared with the
 * guidance arrows. Written every frame by this component's useFrame (the
 * same vector that lights the globe and draws the terminator), so the
 * GuidanceVectors sun arrow can never contradict the rendered scene.
 * `live` flips true on the first frame write; before that, or when this
 * environment is not mounted, consumers derive their own fallback from
 * utils/sunGeometry (the same shared source). Seeded via the shared
 * sunGeometry helpers — no magic constant to drift.
 */
export const sceneSunState: { dir: THREE.Vector3; live: boolean } = {
  dir: new THREE.Vector3(...texUnitVector(solarDeclinationDeg(Date.now()), 0)),
  live: false,
};