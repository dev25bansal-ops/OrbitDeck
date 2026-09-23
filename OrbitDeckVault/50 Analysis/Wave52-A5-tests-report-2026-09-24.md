---
tags: [wave-52, 3d, report]
wave: 52
agent: A5
date: 2026-09-24
base-head: 52824ac
scope: tests/e2e/visual-regression.spec.ts, tests/e2e/remount-soak.spec.ts, tests/unit/proceduralTexturesParity.test.ts
---

# Wave 52 — A5 Tests Report (audit §5.1 / §5.2 / §5.3)

Three NEW test files implementing the "VERIFICATION & TESTING → Gaps" items of
`3D Folder Audit 2026-09-23.md`. No existing file was modified. Base HEAD
`52824ac`; the 3D folder is being edited concurrently by other wave agents, so
mid-wave files (e.g. `Satellite3DViewerR3F.tsx`, `proceduralTextures*.ts`) are
their work, not mine.

All design decisions below were validated EMPIRICALLY before writing, via
throwaway probe scripts (deleted afterwards) that drove the real app at
`npm run dev` with the installed Playwright Chromium (SwiftShader). Key probe
numbers: app marker visible ~4.4 s; `?quality=full` published tier 2 in ~0.1 s;
canvas attach ~0.7 s; canvas capture = 99.93 % non-black px, 43.1 % blue-
dominant (Earth limb), 11.3 % bright (limb/clouds/satellite), 4.1 % dark
(space); view-toggle unmount ≈ 2.2 s / remount ≈ 0.5 s; `performance.memory`
readable (~91 MB baseline).

---

## 1. §5.1 — `tests/e2e/visual-regression.spec.ts` (visual regression)

**Design decisions**
- Reuses the existing playwright config's `reuseExistingServer: true` dev
  server; one tier-2 screenshot only; route `/ ?perf=1&quality=full`.
- **Tier forcing:** the `quality` override (`qualityTiers.ts` readOverride)
  forces tier 2 "full" (clouds, night lights, IBL, dpr [1,2]) on ANY runner —
  including CI's SwiftShader. The spec polls `window.__orbitdeckPerfQuality`
  and asserts `{tier:2, source:'query-param'}` BEFORE capturing, so the golden
  is provably tier-2.
- **Capture path:** locator screenshot of the `<canvas>` element (not
  page.screenshot — telemetry DOM would dominate the diff). Probe-verified that
  the compositor capture carries real WebGL content even though
  `preserveDrawingBuffer` is false; note in-page buffer reads
  (`canvas.toDataURL`) return black, so the spec never relies on them.
- **Non-blank preflight guard:** before the golden comparison, the captured
  PNG is decoded IN-PAGE (data-URL round-trip — zero new npm deps) and the
  non-black fraction must be ≥ 5 % (healthy SwiftShader measured 99.9 %).
  This (a) refuses to write a golden from a blank capture and (b) turns a
  black-canvas regression into an unambiguous failure with attached pixel
  stats.
- **Loose perceptual envelope (documented INTENTIONAL in a comment):**
  `maxDiffPixelRatio: 0.25, maxDiffPixels: 100_000, threshold: 0.3`.
  Healthy SwiftShader runs drift a few % (AA bands, animated cloud/limb/
  starfield); 25 % is ~5× headroom. A fully black/blank canvas differs on
  ~>90 % of golden pixels — 3-4× beyond either cap — so blank-canvas
  regressions fail while AA variance passes.
- Attaches `canvas-pixel-stats` and `frame-budget-at-capture` for trend
  tracking, matching the perf.spec attachment style.

**What it catches:** the "silently black/degraded canvas" bug class (blank
render, context-restore blackout, grade/IBL pipeline collapse, viewer never
painting), and — via the tier assertion — regressions in tier wiring itself.

**Golden provenance:** snapshots are generated from the CURRENT GREEN HEAD
only. First green run records `3d-tier2-earth-limb-*-chromium-*.png` in the
spec's snapshot dir; `--update-snapshots` is guarded by the non-blank preflight
so a broken build can never pollute the golden.

## 2. §5.2 — `tests/e2e/remount-soak.spec.ts` (memory soak over remounts)

**Design decisions**
- **Route toggle, not reload:** the header buttons ("Switch to ground-track
  map view" / "Switch to 3D digital twin view") unmount/remount the lazy R3F
  `<Canvas>` in place (App.tsx `viewMode`). 20 cycles ≈ 60 s + cold start —
  inside the ~90 s budget (test timeout 150 s purely for cold-start outliers).
- **Heap assertion:** `performance.memory.usedJSHeapSize` — probe-verified
  present in this Chromium runner. Noise policy: median of 3 samples 700 ms
  apart at baseline and after the cycle; growth must be < 20 MB
  (20 × 1024 × 1024). `window.__orbitdeckPerf.heapUsedMb` attached as
  cross-check (same API, never double-asserted).
- **`renderer.info` limitation (reported honestly, per task):** the app does
  NOT expose a renderer debug handle (grep-verified — only
  `window.__orbitdeckPerf` with drawCalls/triangles/heapUsedMb and
  `window.__orbitdeckPerfQuality` exist), so geometry/texture-count return-to-
  baseline is NOT observable. Compensation: every cycle asserts canvas count
  → 0 on unmount (full DOM release) and the perf probe still publishing after
  the final remount. If `performance.memory` is absent the test skips with
  that limitation stated inline.
- Per-4th-cycle heap snapshots logged and attached (`remount-soak-heap`).

**What it catches:** leak-per-mount regressions of the class A16/D-33 fixed by
hand (texture/geometry/PMREM retention, listener or rAF leak holding the
renderer alive) that manifest as monotonic heap growth across remounts, plus
structural unmount/remount breakage.

## 3. §5.3 — `tests/unit/proceduralTexturesParity.test.ts` (bit-identical parity)

**Design decisions**
- Pure-function comparison of `applyEarthGradeSync` (exported from
  `proceduralTextures.ts` by A3 — landed mid-wave, line refs 17/34) against
  `handleEarthAlbedoGrade` (exported from `proceduralTextures.worker.ts` by
  A1), on a fixed seeded 64×64 RGBA input; outputs must be byte-identical.
  `Math.random` is pinned by a mulberry32 seed (fresh state re-armed before
  EACH call) because both implementations draw the same 128×128 noise tile.
- **Dual medium:** (a) REAL rasterizer case — real Canvas2D vs real
  OffscreenCanvas — the gold-standard byte comparison; skipped in jsdom
  (capability-probed honestly). (b) SHARED fake medium (what actually runs in
  this repo's jsdom CI, which implements no 2D rasterizer): both functions run
  against ONE in-test FakeCtx implementing exactly their canvas surface
  (putImageData / createImageData / drawImage with multiply+globalAlpha /
  getImageData / clearRect). The per-pixel grade math IS production code in
  both runs; the shared medium pins call-site parity (constants, alpha 0.18,
  composite op, 2×2 tile grid, width/height plumbing). Limitations of each
  medium are documented in the file header.
- Cases: 64×64 parity (audit-mandated), a noise-seed sanity case proving
  parity is not vacuously true (different seeds ⇒ different bytes), 256×256
  parity (tile drawn 1:1 — the medium itself is interpolation-exact), and the
  real-rasterizer case (skipped in jsdom).

**What it catches:** any divergence between the workerless fallback and the
worker path — the exact "bit-identical" claim at `proceduralTextures.ts:711` /
`proceduralTextures.worker.ts:120-124` — e.g. a future edit changing alpha,
grid, or constants in one path only.

## 4. Typecheck evidence (REAL exit codes)

`cd src/web && npx tsc --noEmit -p tsconfig.tests.json`:
- Run 1: **exit 2** — one error in MY new file (typo, fixed immediately).
- Run 2: **exit 2** — zero errors in my files; the only 2 errors are in
  `src/components/3d/Satellite3DViewerR3F.tsx:754,856`
  (`Cannot find name 'xrStoreRef'`) — another wave agent's in-flight edit,
  not mine to fix.
- A5-files-only (throwaway tsconfig extending the real one, deleted after):
  **exit 0, 0 errors** — my three files typecheck clean.

Smoke evidence (my file only, NOT the full suite — gates are the lead's):
`npx vitest run tests/unit/proceduralTexturesParity.test.ts` →
**3 passed | 1 skipped** (the real-rasterizer case, expected in jsdom).

The e2e specs were NOT executed (task forbids running the Playwright suite);
their design is probe-validated as described above. The lead's gate run must
generate the visual golden on the first green invocation.

## 5. Known limitations (honest)

- Playwright capture relies on the composited frame (`preserveDrawingBuffer`
  false); in-page buffer reads are black by design — the spec never uses them;
  the in-capture non-blank preflight refuses to record/compare blankness.
- Visual envelope tolerates animation drift (~25 %); subtle small-region
  regressions inside flat areas pass — the frame-budget gate (§4 of the audit)
  remains the sensitive detector there.
- Soak observes JS heap + structural unmount only; GPU-side resource counts
  need a renderer debug handle the app does not currently expose.
- Parity's fake medium cannot observe browser-internal Canvas2D-vs-
  OffscreenCanvas rasterizer differences; the skipped real-medium case covers
  that wherever a rasterizer exists.
- The 64×64 parity case exercises the fake medium's bilinear downscale of the
  noise tile; the 256×256 case removes that variable.