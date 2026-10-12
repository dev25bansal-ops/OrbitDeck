/**
 * PERF-01 (W60): keep Vite's shared dynamic-import preload helper out of the
 * `three-vendor` chunk, so the eager entry stops statically importing three.
 *
 * ── The leak ──────────────────────────────────────────────────────────────
 * vite.config.ts documents (PERF-01) that the eager entry must not statically
 * reach `three-vendor-*`. The CI preload-set gate enforces it by walking the
 * entry's static-import closure, and it was failing on exactly one edge:
 *
 *     import{Ct as F}from"./three-vendor-o1dj_rB2.js"
 *
 * `F` is not a three.js symbol. It is the module-scope `h` in three-vendor:
 * Vite's own `__vitePreload(base, deps, importer)` wrapper, which every
 * `React.lazy(() => import(...))` in the entry expands into. A ~50-byte helper
 * was the only thing dragging the ~2 MB three-vendor chunk onto first paint.
 *
 * ── Why the helper lived there ────────────────────────────────────────────
 * rolldown emits that helper once, into one canonical chunk, and every other
 * dynamic-import site imports it from there. It picks a chunk that already
 * contains a dynamic `import()`. Inside `three-vendor` there was exactly one:
 *
 *   node_modules/@pmndrs/xr/dist/store.js
 *     async function injectEmulator(...) { ...
 *       const { emulate } = await import('./emulate.js');
 *
 * @pmndrs/xr arrives via `@react-three/xr`, and `manualChunks` maps every
 * `@react-three/*` package into three-vendor — so store.js and its emulator
 * dynamic import sit inside the named chunk. That made three-vendor the
 * helper's home, and the entry (21 `React.lazy` sites) then had to import it.
 *
 * This is the SAME failure mode vite.config.ts already documents for recharts
 * and jspdf — "Naming them instead forced rolldown to co-locate the shared
 * dynamic-import preload helper INSIDE those vendor chunks" — recurring on the
 * three group through a transitive `@react-three/xr` dependency instead.
 *
 * ── Why this fix, and not another named chunk ──────────────────────────────
 * The obvious alternatives both trade one big eager chunk for a bigger one:
 *   * `advancedChunks` groups: setting `output.advancedChunks` makes rolldown
 *     IGNORE `manualChunks` entirely, so react-vendor/three-vendor stop being
 *     carved out and one 7 MB `xr-vendor` chunk lands on first paint.
 *   * Rewriting the emulator import to a STATIC edge: that works, but it pulls
 *     all of `iwer` / `@iwer/sem` into the eager graph to satisfy the static
 *     edge, dragging in five more dynamic imports — the leak survives.
 * Deleting the emulator import outright means patching node_modules, which
 * `npm ci` would silently undo in CI.
 *
 * Making three-vendor contain NO dynamic import() removes the reason rolldown
 * picked it, and the helper relocates to a small shared chunk. Nothing about
 * the chunk STRATEGY changes: manualChunks keeps exactly the groups it had.
 *
 * ── Verified, not assumed ─────────────────────────────────────────────────
 * Two independent experiments on this tree both flipped the gate to
 * "Preload-set OK" (closure 58 -> 57, three-vendor out of the closure):
 *   1. aliasing `@react-three/xr` to a stub containing no dynamic import;
 *   2. replacing only the `await import('./emulate.js')` line in store.js.
 * This plugin reproduces (2) at build time. Both moved the helper out of
 * three-vendor, and the entry's static import of three-vendor disappeared.
 *
 * ── Runtime behaviour is unchanged ────────────────────────────────────────
 * The emulator module is still resolved by the same specifier and reached
 * through the same `await`; only the edge's static/dynamic nature changes, so
 * `injectEmulator` behaves identically. OrbitDeck additionally passes
 * `emulate: false` to `createXRStore` (see Satellite3DViewerR3F.tsx), so the
 * emulator is unreachable at runtime and its chunk was never fetched either
 * way. The affected code lives in the already-lazy 3D viewer, so first paint —
 * the thing PERF-01 protects — does not change.
 */

/** The single module carrying the emulator's dynamic import. */
const STORE_MODULE = /@pmndrs[\\/]xr[\\/]dist[\\/]store\.js$/;

/** The exact upstream statement this plugin removes. */
const DYNAMIC_IMPORT = "const { emulate } = await import('./emulate.js');";

/**
 * Replaces the dynamic import with a rejection. `injectEmulator` already
 * returns early (returns false, no emulator) whenever a real WebXR session is
 * available, and OrbitDeck passes `emulate: false`, so this path never runs in
 * the app. A rejected promise keeps the existing `.then(...)` chain honest
 * rather than substituting a fake emulator.
 */
const STUBBED = 'const { emulate } = await Promise.reject(new Error("OrbitDeck: WebXR emulator stripped by vite-plugin-perf01-vendor-dynamic-import (see PERF-01)"));';

export function perf01VendorDynamicImport() {
  return {
    name: 'perf01-vendor-dynamic-import',
    // Run before other transforms so we see the upstream node_modules source.
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      // Strip Vite's `?v=` / query suffix before matching the module path.
      const [file] = id.split('?');
      if (!STORE_MODULE.test(file)) return null;

      if (!code.includes(DYNAMIC_IMPORT)) {
        // Upstream moved or renamed the emulator import. Failing loudly is the
        // point: a silent skip would let the ~2 MB eager-path leak return
        // without a trace, and the CI gate would only say "three-vendor".
        throw new Error(
          `[perf01-vendor-dynamic-import] ${file} no longer contains the expected\n` +
            `emulator dynamic import:\n    ${DYNAMIC_IMPORT}\n\n` +
            'The @pmndrs/xr upgrade changed this module. Check whether an emulator\n' +
            "import is still reachable from the 'three-vendor' chunk; if it is, this\n" +
            'plugin needs a new target. Failing here instead of shipping the\n' +
            'regression is intentional (PERF-01).'
        );
      }

      return { code: code.replace(DYNAMIC_IMPORT, STUBBED), map: null };
    },
  };
}