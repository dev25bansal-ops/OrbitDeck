---
tags: [wave-52, 3d, report]
agent: A6b
file: src/web/src/components/3d/RealisticSpaceEnvironment.tsx
date: 2026-09-24
---

# Wave 52 — A6b Environment Implementation Report (2026-09-24)

Scope: `src/web/src/components/3d/RealisticSpaceEnvironment.tsx` only. All four
audit items (1.9, 1.11 residual, 2.1(b), 3.4) from
`OrbitDeckVault/50 Analysis/3D Folder Audit 2026-09-23.md` implemented. No
tests edited, no npm installs, no files outside the one component touched.

## Item 1.9 — sun-glare texture hoisted out of render scope

- What: `getSunGlareTexture()` was executed inline in JSX (`map={getSunGlareTexture()}`,
  old :549). The call mutates the module `textureCache` (insert-on-miss), so the
  file's "no side effects in render" discipline was broken.
- Fix: `const sunGlare = useMemo(() => getSunGlareTexture(), []);` at
  RealisticSpaceEnvironment.tsx:298, consumed at :688 (`map={sunGlare}`).
  Memoized once per mount, same cached texture identity forever — identical
  visual result, zero render-scope mutation.

## Item 1.11 residual — console.warn when IBL silently disabled

- What: the `requestIdleCallback` failure branch (catch → `setEnvMap(null)`)
  silently turned IBL off with no diagnostic, unlike the software-rasteriser
  path.
- Fix: module-scoped once-flag `warnedIblIdleFallback` (:146, mirroring
  `warnedContextlessProbe` in gpuCapabilities.ts) and a style-matched
  `[OrbitDeck]` `console.warn` at :187-193 inside the outer catch, firing at
  most once per session. The fallback behavior (`setEnvMap(null)`, microtask
  fallback comment) is unchanged.

## Item 2.1(b) — tier-switch photo-texture flash, D-33-safe selective keep

- What: the photo-load effect previously nulled all five photo maps and
  disposed every loaded texture on every teardown, so a tier-2→1 switch
  flushed the live globe/roughness/normal/lights textures and flashed the
  procedural Earth for the duration of the 2K re-fetches.
- Fix: cross-run ownership registry `livePhotosRef` (:320) that outlives
  effect runs. The effect body now:
  1. prunes ONLY layers the new tier drops — dispose + `THREE.Cache.remove`
     + unbind state (:339-346, :329-335 keep-set construction);
  2. skips re-fetching layers already live in the registry (:357-358), so
     kept textures render uninterrupted (no flash) across both narrowing and
     widening switches;
  3. loads only what is missing, keeping the ENH-02 tier gating for clouds /
     normal / lights exactly as before (:380-412).
  A separate unmount-only effect (:420-431) performs the final teardown.
- D-33 safety decision (COMMITTED, not aborted): the selective keep is safe
  because the D-33 invariant is preserved exactly — a THREE.Cache entry is
  evicted at the same moment its texture is disposed, on every path:
  - prune: dropped-layer textures are disposed once, with their URL evicted
    in the same filter pass (:341-343);
  - final teardown: EVERY live registered texture (all runs) is disposed and
    its URL evicted on unmount (:422-429) — nothing survives unmount
    (A16-H4 leak fix intact);
  - late arrivals after cancellation still self-dispose and self-evict
    (:363-366), never registered so never double-disposed.
  The ONLY behavioral delta vs D-33: on a tier SWITCH, URLs of KEPT textures
  stay in THREE.Cache — but their textures are still alive and hold the same
  decoded Image, so no image memory is pinned beyond what the live texture
  itself needs; the entry is evicted when (and only when) that texture is
  finally dropped or the component unmounts. `THREE.Cache.enabled = true`
  remains scoped to the effect body (:348), unchanged. No ownership guard
  regression: each texture has exactly one dispose path.
  Trade-off accepted per audit: transient extra memory equal to the kept
  layers during the switch window.
- StrictMode: the unmount-only effect double-invokes cleanly (dispose-all →
  tier effect re-loads), same behavior class as the old full teardown.

## Item 3.4 (advanced) — instanced debris field, tier 2 only

- What: 3,500 static InstancedMesh tetra specks (`DEBRIS_COUNT`, :89) around
  `EARTH_GROUP_POSITION`, gated to tier 2 via the same QualityContext the
  component already reads (`useQuality()?.tier === 2`, :462 — no
  probe/override re-derivation).
- Implementation: module constants :83-104 (altitude shell 300–2,000 km →
  scene radii ≈ 37.7–47.3, above the 1.035 atmosphere shell and cloud
  sphere); deterministic mulberry32 PRNG :100-110 (bit-stable across
  re-renders/StrictMode, no Math.random in the render path); mesh built in a
  `useMemo` (:471-520) — uniform-on-sphere directions, per-instance
  scale/rotation, single draw call via one InstancedMesh, `frustumCulled =
  false` because the instanced bounds are the unit tetra only.
- Orbit-ring non-intersection: a radial clearance band
  `DEBRIS_RING_CLEARANCE_UNITS = 0.6` each side of the ring radius is
  excluded via weighted span-picking (:476-489) — the drawn annulus (ring ±
  0.2) lies strictly inside the cleared band at any inclination, with ≥0.2
  units of margin every speck side.
- Rebuild cadence: the memo keys off a quantized shell radius
  (`debrisShellR`, :466-469, 0.25-unit ≈ 44 km steps) so the slowly drifting
  orbit-static altitude does not rebuild the mesh per telemetry tick.
- Dispose: geometry + material disposed on unmount/rebuild (:523-528),
  mirroring GroundStationCones' audited disposal pattern (three re-uploads
  automatically if the same mesh survives a StrictMode remount).
- JSX: `<primitive object={debrisMesh} position={EARTH_GROUP_POSITION} />`
  at :798, mounted only when tier 2 (null otherwise).

## Verification

- `npx tsc -b` run in `src/web`: REAL-EXIT 0 (clean).
- File line count: 800 (was 657). At the 800-line absolute ceiling; the
  atmosphere shader and pre-existing comment blocks consume a large share.
  Note for the next audit: a future split (e.g., debris field into its own
  component) would bring this file back under the 400-line target.
- No unit tests pin this component's internals; proceduralTextures tests
  (getSunGlareTexture cache contract) unaffected.

## NOT done / caveats

- No runtime visual verification (no browser session available to this
  agent); the debris shader/material math and instance placement were
  verified by construction and typecheck only.
- AltitudeKm drives `orbitRingRadius`; debris exclusion recomputed
  automatically via the quantized key when the ring sweeps ≥0.25 units.
- Tier-1→tier-0→tier-2 chains behave as designed: kept layers never flash;
  re-added layers (disposed earlier) briefly fall back to procedural until
  their photo re-fetch lands (unavoidable once disposed).