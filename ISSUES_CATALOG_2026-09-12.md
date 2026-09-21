# OrbitDeck — Comprehensive Issue Catalog (2026-09-12)

**Date:** 2026-09-12 · **Scope:** entire repo (src/web, src/server, src/shared, src/models, scenarios/campaigns, CI, infra, docs)
**Method:** fresh re-verification — typechecks + both vitest suites executed, routes/handlers counted, lint executed, dist/ measured, git state inspected. Prior catalog v3 (2026-09-09) used as input, not as truth.
**Verification baseline (this pass):**

| Gate | Result |
|---|---|
| Web typecheck `npx tsc -b` | exit 0 |
| Server typecheck `npx tsc --noEmit` | exit 0 |
| Server vitest | 16 files / 163 passed |
| Web vitest | 38 files / 354 passed |
| CI file | `.github/workflows/ci.yml` triggers master/main/develop, no continue-on-error |
| Git | branch master, 40 dirty paths, no remote |

**Severity** = business/risk impact. **Priority** P0 (now) → P3 (backlog).
## 1. Software bugs

### BUG-01 — React refs written during render (stale/tearing risk in Concurrent mode) · Medium · P1
- **Files:** `src/web/src/components/3d/SatelliteModel.tsx:95-99`, `SatelliteModelGLTF.tsx` (9 oxlint hits), `App.tsx` (5), `CampaignRunner.tsx` (5), `FDIRChecklistPanel.tsx` (5), `RealisticSpaceEnvironment.tsx` (4), `ViewerContext.tsx`, `FrameBudgetOverlay.tsx`, `Satellite3DViewerR3F.tsx`, `CCSDSPacketInspectorModal.tsx`, `TelemetryReplayBar.tsx`, `liveTelemetryService.ts`, `physicsEngine.ts` — 15× `react(refs)` of 78 total oxlint warnings (0 errors).
- **Evidence:**
```tsx
// SatelliteModel.tsx:95-99
const stateRef = useRef(state);
if (liveStateRef) stateRef.current = liveStateRef.current;
else stateRef.current = state;
```
- **Expected vs actual:** expected — ref handoff in an effect/event (stable under concurrent rendering); actual — assignment during render, so a concurrent re-render can commit a torn snapshot to the `useFrame` loop.
- **Reproduction:** (1) `cd src/web && npx oxlint` → 15× `react(refs)`; (2) runtime: open 3D viewer on a fault drill, trigger rapid successive telemetry commits; `useFrame` may read a half-updated `stateRef` for one frame (visual flicker of rotor/panel emissive, not data loss).
- **Environment:** React 19 + R3F 9, all browsers; worse under Concurrent features.
- **Severity:** Medium · **Priority:** P1 · **Effort:** 3–5 h (move assignments into `useEffect`/`useLayoutEffect` per component) · **Depends on:** none · **Timeline:** within 2 weeks (before any Concurrent-mode or React Compiler rollout — the lint also notes the compiler skips these components).

### BUG-02 — `twinStoreIsHosting` is a dead closure (never invoked) in the ML modal · Low · P2
- **File:** `src/web/src/components/ml/MLAnomalyMonitorModal.tsx:55`:
```tsx
const twinStoreIsHosting = () => twinStore.isHosting();
```
`isHosting` exists (`twinStore.ts:279`), but the wrapper is never called (oxlint flags it unused). If any federated/host-gated logic was meant to branch on hosting state here, it silently never does.
- **Expected vs actual:** expected — a boolean consumed by round-contribution gating; actual — dead code, hosting-independent behavior.
- **Reproduction:** grep `twinStoreIsHosting` → single definition, zero call sites.
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 h (call it or delete it) · **Depends on:** none · **Timeline:** next cleanup pass.

### BUG-03 — Federated-rounds test asserts vacuous arithmetic (`0 * 300`) · Low · P2
- **File:** `src/web/tests/unit/federatedRounds.test.ts:42` (oxlint `erasing-op`):
```ts
expect(r.federatedMeans.adcs![0]).toBeCloseTo((1 * 100 + 0 * 300) / 400, 12);
```
The second term is identically zero, so the test cannot distinguish "second contributor ignored" from "second contributor weighted correctly."
- **Expected vs actual:** expected — a weighted-mean assertion sensitive to both contributions; actual — passes even if the aggregation drops a contributor.
- **Reproduction:** `cd src/web && npx oxlint` → `erasing-op` at 42:62; mutate aggregation weights → test still green.
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 h (use non-zero fixtures) · **Depends on:** none · **Timeline:** with next federated change (the receipt math in SEC-01/SEC-07 deserves a real test).

### BUG-04 — Skipped texture tests reduce 3D-pipeline coverage · Low · P3
- **File:** `src/web/tests/unit/proceduralTextures.test.ts:279,314` — 2× `it.skip`.
- **Expected vs actual:** expected — full procedural-texture contract coverage; actual — two cases silently excluded (suite still reports 354 passed).
- **Reproduction:** `npx vitest run` → skips listed in output.
- **Severity:** Low · **Priority:** P3 · **Effort:** 1 h (fix or delete with reason) · **Depends on:** none · **Timeline:** backlog.

### BUG-05 — `scene.environment` mutated from render scope (React Compiler bailout) · Low · P3
- **File:** `src/web/src/components/3d/RealisticSpaceEnvironment.tsx:67,213-222` (oxlint `react(immutability)`). The mutation lives in a `useEffect` with ownership guard + cleanup (verified), so this is **not** a runtime bug today — but the Compiler refuses to optimize the component.
- **Severity:** Low · **Priority:** P3 · **Effort:** 1–2 h (move env-map ownership into a dedicated hook) · **Depends on:** none · **Timeline:** backlog / Compiler adoption.

### BUG-06 — Campaign pause/resume sub-second inject ordering (carried, unverified this pass) · Low · P3
- **File (per v3):** `src/web/src/scenarios/campaignOrchestrator.ts` (443 lines). Not re-audited line-by-line this pass; no test failure implicates it (campaign tests green).
- **Severity:** Low · **Priority:** P3 · **Effort:** 1–2 h · **Depends on:** none · **Timeline:** post-submission; document as known-benign for single-user demos.

**Bugs explicitly checked and NOT found:** no `eval`/`new Function`, no `dangerouslySetInnerHTML`, no `child_process`, no empty `catch {}` (0 matches), no TODO/FIXME/HACK markers (0 matches), no path traversal (channel sanitized, pack IDs reject `..`).

## 2. Performance bottlenecks

Measured this pass: `dist/assets` top files — 26.5 MB ORT WASM, 973 KB three-vendor, 600 KB pdf, 2× ORT bundles (405 KB + 403 KB), 395 KB charts; entry `index-C0zjp2lT.js` 257 KB statically imports charts/pdf/physics/three-vendor (verified via grep of the built file); 39 `modulepreload` links; `public/` 6.0 MB.

### PERF-01 — React.lazy defeated: ~2.4 MB eagerly preloaded (charts/pdf/three-vendor reachable from entry) · High · P1
- **Evidence:** `src/web/dist/index.html` (39 modulepreload links incl. `charts-`, `three-vendor-`, `pdf-`); `dist/assets/index-C0zjp2lT.js` statically imports `./charts-`, `./pdf-`, `./physicsEngine-` (verified via grep of the built file).
- **Impact:** ~680 KB gzip on the critical path before first paint; ~1–2.5 s extra TTI on 10 Mbps/venue Wi-Fi; 300–600 ms JS parse/compile on mid-tier laptops.
- **Severity:** High · **Priority:** P1 · **Effort:** 1–2 days (lazy chart subtree / lightweight sparkline; move pdf+three bindings out of entry; CI gate on preload set, not just chunk size) · **Depends on:** none · **Timeline:** before Dec demo freeze.

### PERF-02 — 26.5 MB ONNX WASM + duplicate ORT bundles ship with the app · High · P1
- **Evidence:** `dist/assets/ort-wasm-simd-threaded.jsep-*.wasm` 27,797,172 B; two `ort.bundle.min-*.js` (405,410 + 402,954 B); 4 ONNX models in `public/models/onnx/` (2.6–2.7 MB). Cause: main-thread `await import('onnxruntime-web')` + worker bundle can't share chunks.
- **Impact:** 27.3 MB on first ML-modal open (~8–12 s @ 25 Mbps + 1–3 s WASM compile + ~100 MB heap) — 74% of dist/ for one modal. Main-thread fallback path (`mlAnomalyDetectorService.ts`) also risks UI jank.
- **Severity:** High · **Priority:** P1 · **Effort:** 1–3 days (worker-only inference, drop main-thread WASM fallback to z-score; brotli for .wasm; batch 3 subsystem vectors into 1 RPC) · **Depends on:** none · **Timeline:** before Dec demo freeze.

### PERF-03 — Unbounded three.js GPU disposal gap (materials/geometries/textures/PMREM never disposed) · High · P1
- **Evidence:** only 2 `dispose()` calls in the 3D folder (`proceduralTextures.ts:1425-1426`); scene/material clones on wireframe toggle with `wireframe` in memo deps; Earth texture cleanup sets only `cancelled = true` (`RealisticSpaceEnvironment.tsx:139-141`); PMREM render target retained (`proceduralTextures.ts:1420-1427` + `envCache` never evicted).
- **Impact:** each wireframe toggle ≈ 20–120 ms hitch + leaked GPU programs; each 3D mount/unmount leaks ~50 geometries/materials + up to ~111 MB VRAM (5× 2048² + mipmaps); 5–10 view switches → GPU OOM/context loss on integrated/mobile GPUs.
- **Severity:** High · **Priority:** P1 · **Effort:** 1 day (remove `wireframe` from memo deps + imperative mutate; dispose-on-unmount traversal; retain/dispose PMREM RT) · **Depends on:** none · **Timeline:** within 2 weeks (demo-day crash risk).

### PERF-04 — `fs.readSync` loop in per-request ESA-ADB line reader blocks the event loop · High · P1
- **File:** `src/server/src/server.ts:3022-3047` (`readEsaAdbLines`: `openSync` + N× `readSync` + `Buffer.concat` 1 MB/iter + `closeSync`), called per request at `:3123`. (Index build is async; the reader is not.)
- **Impact:** up to ~5–25 MiB sync reads ≈ 5–250 ms event-loop block per request + 1–25 MB garbage; serializes Socket.IO traffic incl. the 10 Hz mirror relay.
- **Severity:** High · **Priority:** P1 · **Effort:** 0.5–1 day (async `fd.read`, in-place scan, hoisted buffer) · **Depends on:** ARCH-01 (file lives in the CSV-serving seam to extract) · **Timeline:** within 2 weeks.

### PERF-05 — App tree re-renders ~2–4 Hz on version-keyed signature; hot components unmemoized · Medium · P2
- **Evidence:** `useSatelliteState.ts:112-132` (`live:v${version}` bumps every 10 Hz tick); `App.tsx:84-108` fans state into header/grid/replay/modals; `WorkspaceGrid`, `TelemetryDashboard` (450 lines, ~150 DOM nodes + recharts), `FDIRChecklistPanel`, `MissionHeader`, `ModalLayer` unmemoized; only 6 `React.memo` sites (all in 3d/).
- **Impact:** ~600–900 DOM nodes reconciled 2–4×/s; recharts rebuild 4–12 ms each → 8–48 ms/s sustained + jank spikes during alarms (compounds PERF-06).
- **Severity:** Medium · **Priority:** P2 · **Effort:** 1 day (content-based signature; `React.memo` hot components; memoize `<LineChart>` on history identity) · **Depends on:** none · **Timeline:** before Dec freeze.

### PERF-06 — Dashboard samples at alarm rate + `Intl` per sample · Medium · P2
- **File:** `src/web/src/components/console/TelemetryDashboard.tsx:56-85` (`shouldSample = hasAlarm || secondChanged`; `toLocaleTimeString` + 8× `toFixed`/`parseFloat` per sample; `setHistory` → second render pass).
- **Impact:** during any fault drill, 2–4 chart rebuilds/s instead of 1/s (8–48 ms/s + ~200 SVG writes each).
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.5 day (throttle on mission time only; hoisted `Intl.DateTimeFormat`) · **Depends on:** PERF-05 (same render path) · **Timeline:** with PERF-05.

### PERF-07 — Per-frame allocations in `useFrame` (thermal colors, finds, closures) · Medium · P2
- **Evidence:** `getThermalColor` allocates `THREE.Color` + 6-entry STOPS (12×/frame, computed twice per material); up to ~13 `Array.find` + helper closures per frame (`SatelliteModel.tsx`); fresh `uniforms`/`Vector2` objects per environment render.
- **Impact:** ~6,700 short-lived objects/s in thermal mode → minor GC every 2–4 s (0.5–2 ms frame spikes on a 16.7 ms budget).
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.5 day (hoisted STOPS/scratch color/LUT; index-by-id; module-scope helpers) · **Depends on:** none · **Timeline:** with PERF-05.

### PERF-08 — 10 Hz full-state mirror relay, uncompressed, undelta'd · Medium · P2
- **Evidence:** `twinStore.ts:256-267` (every commit → `sendHostState`); `socketService.ts:352-354` (no throttle); `server.ts:2303` (rebroadcast); no `perMessageDeflate`/compression (0 hits); `hostStateRateLimiter` cap 90/10 s permits exactly 10 Hz (no smoothing).
- **Impact:** ~6–9 KB JSON × 10/s ≈ 75 KB/s per host; 5-seat room ≈ 300 KB/s egress ≈ 900 MB/hour/room; server re-serializes per recipient.
- **Severity:** Medium · **Priority:** P2 · **Effort:** 1–2 days (4–5 Hz + compact tuple/delta + `perMessageDeflate`) · **Depends on:** none · **Timeline:** before multi-room demos.

### PERF-09 — 47 meshes / 50 materials / 50 geometries, no instancing; canvas never idles · Medium · P3
- **Evidence:** `SatelliteModel.tsx` (47 `<mesh>`, 50 geometries/materials; 4× identical RW housings, 6 struts, tripod legs uninstanced); two 64×64 Earth spheres + atmosphere shell + 1500-pt animated `Stars` + transparent cloud overdraw; `dpr [1,2]` + MSAA; `castShadow` set but `shadows` off on Canvas; no `frameloop="demand"`.
- **Impact:** ~55–65 draw calls/frame; ~28–35 k tris; ~5.76 M px/frame @ DPR2; ~15–30% GPU + fans when idle; 30–45 fps cap on integrated GPUs.
- **Severity:** Medium · **Priority:** P3 · **Effort:** 2–3 days (merge/instance statics; tier-gate clouds; dpr ≤1.5; demand frameloop) · **Depends on:** none · **Timeline:** post-submission perf wave.

### PERF-10 — ~3 M-iteration synchronous texture generation on first 3D mount · Medium · P3
- **Evidence:** 10 `getImageData`/`createImageData` sites in `proceduralTextures.ts` (1961 lines); 6 textures in one `useMemo` (`SatelliteModel.tsx:181-189`) + 4–5 in environment memos + inline `getSunGlareTexture()` in JSX.
- **Impact:** ~180–450 ms uninterruptible main-thread block on first 3D paint.
- **Severity:** Medium · **Priority:** P3 · **Effort:** 1–2 days (OffscreenCanvas worker — plumbing exists — or pre-baked KTX2/WebP) · **Depends on:** none · **Timeline:** post-submission.

### PERF-11 — 5× 2048² Earth textures (~111 MB VRAM, anisotropy 8), 583 KB dead assets · Low · P3
- **Evidence:** `RealisticSpaceEnvironment.tsx:76-142` (5 loads, `anisotropy = 8`); `public/textures/earth/` (earth_atmos 513 KB, clouds_2048 1 MB, lights 410 KB, normal 337 KB, roughness 317 KB); `earth_specular_2048.jpg` (223 KB) + `earth_clouds_1024.png` (360 KB) unreferenced anywhere in src (verified 0 hits).
- **Impact:** ~111 MB VRAM; 30–80 ms upload stall; +583 KB shipped dead weight.
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5 day (delete 2 dead files; 1024² on low tiers; KTX2 later) · **Depends on:** none · **Timeline:** backlog.

### PERF-12 — Sync manifest/catalog reads per request (`readFileSync`+`JSON.parse`, `statSync`) · Low · P3
- **File:** `server.ts:2881-2887` (no cache), `:2651`, `:2497`, `:2835`.
- **Impact:** ~0.2–1.1 ms block per catalog request; 10–50 µs per OPS-SAT request.
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5 day (mtime-keyed cache; `fs.promises.stat`) · **Depends on:** ARCH-01 · **Timeline:** with ARCH-01.

## 3. Security vulnerabilities

Posture: JWT verifies pin `algorithms: [JWT_ALGO]`, zod on bodies, `timingSafeEqual` on secrets, 16 KB body cap, helmet CSP, production CORS wildcard refusal. No `eval`, no `child_process`, no committed private key (`jwt_private.pem` on disk but gitignored + untracked — verified). The surviving issues are **authorization-model** flaws, plus one dependency vuln and one dev-env exposure.

### SEC-01 — Caller-asserted `operatorId` enables identity spoofing (journal/federated/room ownership) · High · P0
- **Files:** `src/server/src/server.ts:882` (schema: `operatorId` optional, regex-bounded), `:1599-1623` (mint; only instructor/observer roles gated by secret; trainee needs no secret), `:1704` + `:1408` + `:1459` (journal/federated authorization keyed on `claims.operatorId`).
- **Attack:** `POST /api/auth/token {"operatorId":"ROOM-INSTRUCTOR","role":"trainee"}` (no secret) → Bearer → `GET /api/rooms/room-demo-1/journal` (full mission evidence), `POST /api/ml/federated/closeRound/room-demo-1` (close another instructor's round). Client bakes predictable IDs (`socketService.ts:111-116`, `MultiplayerRoomModal.tsx:56`).
- **CVSS 3.1:** AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:L/A:N → **8.1 High**.
- **Severity:** High · **Priority:** P0 · **Effort:** 1–2 days (server-mint `operatorId` or reject client-supplied ID without registration secret; membership as (roomId, socketId) fact) · **Depends on:** none · **Timeline:** immediately (before any external/shared-network demo).

### SEC-02 — `host_command` relay has no gateway role check; host applies with no role check · High · P0
- **Files:** `src/server/src/server.ts` `host_command` handler (verified: handler body contains `role` only in emitted payload/journal fields, no `role === 'instructor'` gate); `src/web/src/state/twinStore.ts:196-205` (applies inject/clear/command unconditionally).
- **Attack:** self-minted trainee token → `join_room` → `emit('host_command',{kind:'command',commandName:'ADCS_SWITCH_WHEEL_SPARE'})` → gateway relays → host executes — the exact command the server whitelist withholds from trainees (`server.ts:876-879`).
- **CVSS 3.1:** AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:H/A:N → **7.5 High**.
- **Severity:** High · **Priority:** P0 · **Effort:** 0.5–1 day (gateway: inject/clear + non-`TRAINEE_ALLOWED_CMDS` ⇒ instructor-only; host: verify `cmd.role`) · **Depends on:** SEC-01 (identity) · **Timeline:** immediately, with SEC-01.

### SEC-03 — Missing room-membership check on `telecommand_uplink` / `inject_anomaly` / `clear_faults` · Medium · P1
- **Files:** `server.ts:2207-2244`, `:2134-2174`, `:2179-2205` resolve room from payload; never consult `socketRoomMap` (unlike `host_state`/`host_command` at `:2265`/`:2365`).
- **Attack:** socket that never joined emits `telecommand_uplink {roomId:'room-demo-1',...}` → fanned out as `telecommand_executed` attributed to attacker + journaled as legitimate evidence.
- **CVSS 3.1:** AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:N → **5.3 Medium**.
- **Severity:** Medium · **Priority:** P1 · **Effort:** 0.5 day (`socketRoomMap.get(socket.id) === payload.roomId` else FORBIDDEN, all three handlers) · **Depends on:** SEC-01 · **Timeline:** within 2 weeks.

### SEC-04 — Host seat claimable by any member (mirror spoofing / session MITM) · Medium · P1
- **File:** `server.ts:2286-2298` (first mirror claims `hostSocketId`/`hostedBy`; no role check), `:2303` (claimant's state rebroadcast as authoritative).
- **Attack:** seated trainee emits `host_state` → becomes `hostedBy`; followers ingest fabricated telemetry; attacker receives subsequent `host_command` intents.
- **CVSS 3.1:** AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:H/A:N → **6.5 Medium**.
- **Severity:** Medium · **Priority:** P1 · **Effort:** 0.5 day (instructor-only claim; no re-claim while host socket connected) · **Depends on:** SEC-01 · **Timeline:** within 2 weeks.

### SEC-05 — `qs` / `body-parser` / `express` moderate vuln via `qs` (DoS) · Medium · P1
- **Evidence:** `npm --prefix src/server audit --omit=dev` → 3 moderate: `qs 2.2.5-6.15.3` via `body-parser 1.20.5-1.20.6` via `express 4.22.2` (installed express 4.22.2, satisfying `^4.19.2`).
- **Impact:** crafted query strings → excessive memory/CPU (DoS) on the gateway.
- **CVSS:** upstream GHSA rates qs-DoS Moderate (~5.3–6.9 depending on vector).
- **Severity:** Medium · **Priority:** P1 · **Effort:** 0.5 h (`npm audit fix` / bump express+qs, re-run tests) · **Depends on:** none · **Timeline:** this week.

### SEC-06 — Working-tree `src/server/.env` ships `ALLOW_GUEST=true` (unauthenticated sockets) · Medium · P1
- **Evidence:** `ALLOW_GUEST=true` verified in `src/server/.env`; guest path mints `role:'trainee'` with no token (`server.ts:1978-1987`). File is gitignored + untracked (good — dev-exposure, not committed secret), Dockerfile/compose default to `false`.
- **Impact:** anyone reaching this checkout's server gets a trainee socket with no credential — amplifies SEC-01–SEC-04 on this box.
- **CVSS 3.1:** scoped to this deployment → **5.3 Medium**.
- **Severity:** Medium · **Priority:** P1 · **Effort:** 0.25 h (set `false`; add boot guard refusing `ALLOW_GUEST=true` in production; rotate dev `TOKEN_REGISTRATION_SECRET`) · **Depends on:** none · **Timeline:** today.

### SEC-07 — AAR store: no per-operator ownership; duplicate `id` shadows records · Medium · P2
- **Files:** `server.ts:1755-1788` (`GET /api/aar` uses claims only for 401, never filters), `persistence.ts:142-148` (newest-first scan → re-POSTed `id` wins; `/verify` then attests the forgery).
- **Impact:** any minted token enumerates all operators' scores/mistakes; forged qualification data verifies as `matchesClientHash: true`.
- **CVSS 3.1:** AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:L/A:N → **6.5 Medium**.
- **Severity:** Medium · **Priority:** P2 · **Effort:** 1 day (server-minted IDs; owner-scoped reads; reject duplicate IDs) · **Depends on:** SEC-01 · **Timeline:** before any qualification use.

### SEC-08 — Three rate-limiter maps never pruned (unbounded growth; also availability) · Medium · P2
- **Files:** `server.ts:304-320` (8 limiters); `:322-329` prunes only 5 — `clearRateLimiter`, `hostStateRateLimiter`, `hostCommandRateLimiter` absent; `maxKeys` enforced only inside `prune()`.
- **Impact:** 1 permanent entry per socket connection (~0.5–1 MB/hour at 1k conn/h, forever); each 60 s prune tick gets slower; self-mintable tokens make this anonymous → slow OOM on long-lived gateways.
- **CVSS 3.1:** AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H → **7.5**, discounted for slow rate → **6.5 Medium** (High on long-lived installs).
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.5 h (add 3 prunes + disconnect resets; enforce `maxKeys` in `hit()`) · **Depends on:** none · **Timeline:** this week.

### SEC-09 — JWT without `iss`/`aud`/`maxAge`; no revocation · Low · P3
- **File:** `server.ts:1546-1556`, `:1989` (verify pins algorithm only; payload is operatorId/role/callsign).
- **Impact:** cross-environment token acceptance on shared secrets; 90-min token cannot be invalidated.
- **CVSS 3.1:** ~**4.2 Low** · **Effort:** 0.5 day · **Depends on:** SEC-01 · **Timeline:** backlog.

### SEC-10 — `Math.random()` for operator IDs + "DP noise"; placeholder-secret guard misses set-but-placeholder · Low · P3
- **Files:** `server.ts:1616` (`FC-TRAINEE-XXXX` from `Math.random`); `federatedLearningService.ts:98-104` (Box-Muller over `Math.random` advertised near "DP σ=1e-4"); `server.ts:147-150` (production guard fires only when unset; shipped `.env` placeholder `change-me-…` would pass).
- **Impact:** predictable identities (feeds SEC-01); removable "privacy" noise (reword claim); placeholder-secret deploy boots forgeable.
- **CVSS:** ~**3.7 Low** (conditional 7.4 if placeholder deployed) · **Effort:** 0.5 day (`randomUUID`; `getRandomValues`; reject placeholders + len ≥ 32) · **Depends on:** none · **Timeline:** backlog.

**Checked, no finding:** YAML uses safe `yaml.parse` (no `js-yaml load`); no `eval`/`new Function`; no `dangerouslySetInnerHTML`; no `child_process`; no `postMessage` to foreign origins (worker-only); JWTs in module memory only (`apiAuth.ts`, `socketService.ts`), localStorage holds only render-tier + federated client id; path traversal sanitized; ReDoS-negative (anchored linear regexes); no prototype-pollution sink (no lodash merge); body capped 16 KB; no timing-unsafe compare (uses `timingSafeEqual`).

## 4. Code quality issues

### QL-01 — `server.ts` god file: 3,892 lines mixing ~34 routes + 7 socket handlers + crypto + CSV/ESA-ADB IO + federated aggregation + journaling + metrics · Medium · P2
- **Evidence:** `wc -l` 3,892 (measured 2026-09-21; was 2,382 at v3 and 3,276 at the 2026-09-12 pass — growth continues); 34 `app.get/post/put/delete/patch`; 7 `socket.on` (join/disconnect/host_state/host_command/inject/clear/telecommand); sync fs (`readSync/openSync/readFileSync/statSync` at :106,:109,:1522,:1589,:2497,:2651,:2835,:2885,:3022,:3029); rate-limiter + prune block (:304-329); JWT/mint/verify (:1546-1623,:1989).
- **Consequence:** every server change collides in one file; PERF-04/SEC-08/SEC-09 all live here partly because the seams are inline.
- **Severity:** Medium · **Priority:** P2 · **Effort:** 1–2 days (extract CSV/ESA-ADB serving ~300 lines, TLE/space-weather ~250, AAR routes, socket handlers; keep behavior identical, tests green) · **Depends on:** none (do after SEC-01–SEC-04 so auth fixes land once) · **Timeline:** post-submission (do not destabilize before Dec 25).

### QL-02 — 78 lint warnings, 0 errors: unused vars/imports + mixed component/util files · Low · P2
- **Evidence:** `cd src/web && npx oxlint` → 78 warnings: 18× `only-export-components` (constants/contexts in component files, e.g. `App.tsx:46,55`), 15× `refs-during-render` (= BUG-01), ~20× `no-unused-vars` (`SpacecraftModel`, `SatelliteState`, `twinStore`, `PlannerStation`, `TICK_MS`, `PERIOD_SEC`, `NOISE_TOLERANCE`, `bandStyles`, `rowBand`, …).
- **Consequence:** noise hides real warnings; dead imports suggest dead features.
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 day (delete/fix; split constants out of component files) · **Depends on:** none · **Timeline:** next cleanup pass.

### QL-03 — Test-probe + audit-JSON residue committed to the tree (5 untracked paths) · Low · P2
- **Evidence (untracked):** `src/web/tests/unit/__adv06_audit_probe2.test.ts`, `__adv06_audit_probe5.test.ts` (headers say "temporary — deleted after run"), `src/web/.audit-web.json`, `.audit-web2.json`, `src/server/.audit-server.json`. The probe tests still run in the suite (38 files) and could mask real regressions with PROBE_ console output.
- **Consequence:** suite counts inflated; future runs inherit scaffolding as "coverage."
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 h (delete 5 paths; re-run suites) · **Depends on:** TD-01 (commit hygiene) · **Timeline:** today.

### QL-04 — Empty reference dirs + stale `report.json`-class residue · Low · P3
- **Evidence:** `src/scenarios/comms/`, `src/scenarios/thermal/` exist, both empty (verified); `src/web/src/data/archive/` + `vault-snapshot/` duplicate vault docs into the web tree (prebuild script `copy-vault-docs.mjs` — works, but snapshots drift from `OrbitDeckVault/`).
- **Consequence:** onboarding confusion; snapshot drift risk (same class as the campaign-JSON drift, which is currently clean — verified IDENTICAL).
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5 h (`.gitkeep` + README note, or delete; document snapshot refresh) · **Depends on:** none · **Timeline:** backlog.

### QL-05 — `as any` footprint small but concentrated in state-setting paths · Low · P3
- **Evidence:** 8 sites: `SimulinkModelViewerModal.tsx:59`, `ScenarioAuthoringModal.tsx:342`, `VaultViewerModal.tsx:70` (`setX(... as any)`), `mlAnomalyDetectorService.ts:308`, `audioManager.ts:29` (webkit prefix — legitimate), `webxrManager.ts:62,136` (`@ts-ignore` for lib.dom gaps — legitimate).
- **Consequence:** tab/difficulty/doc-id state setters accept anything; a wrong id type fails silently at runtime.
- **Severity:** Low · **Priority:** P3 · **Effort:** 1 h (type the tab/difficulty/doc unions) · **Depends on:** none · **Timeline:** backlog.

**Checked, healthy:** zero empty catches, zero TODO/FIXME/HACK markers, 2 intentional skips only, 0 lint errors, both typechecks green, no non-null-assertion abuse (~1 match repo-wide).

## 5. Architectural problems

### ARCH-01 — All server state is process-local; multi-instance is unsafe (documented, still true) · Medium · P3
- **Evidence:** `activeSessions`, room maps, federated store, all caches in-memory (`server.ts`); `persistence.ts` persists only AAR JSONL (promise-queue appends, no locking — single-process safe only); Redis is read-through session cache only (`redisReadThrough.ts`); `@socket.io/redis-adapter` installed but room/federated state not on it; `docker-compose.yml` honestly warns sessions are ephemeral.
- **Consequence:** a second server instance splits rooms invisibly; journal/federated receipts diverge; `data/aar.jsonl` corrupts under multi-writer.
- **Severity:** Medium · **Priority:** P3 · **Effort:** 3–5 days (write-through sessions/rooms to Redis; federated global to Redis hashes; enable Redis adapter) · **Depends on:** QL-01 (extract state modules first) · **Timeline:** post-submission.

### ARCH-02 — Two physics implementations (JS engine vs C++ twin) with no drift guard · Medium · P3
- **Evidence:** `src/models/twin/` (`orbitdeck_twin_model.{h,cpp}`, `verify_twin.cpp`, `CMakeLists.txt`) vs `src/web/src/sim/physicsEngine.ts` (1,291 lines, the actual runtime — `TWIN_RUNTIME=js-fallback` in dev `.env`); no test asserts JS↔C++ parity; CI does not build/run the C++ harness (server/web/ml-parity jobs only).
- **Consequence:** the "33-assertion verified" C++ twin and the shipped JS twin can diverge silently; diligence claim rests on the wrong artifact.
- **Severity:** Medium · **Priority:** P3 · **Effort:** 2–3 days (golden-vector parity test JS↔C++ + CI CMake job) or explicitly descope C++ to reference-only · **Depends on:** none · **Timeline:** post-submission (decide before Dec: test it or stop citing it).

### ARCH-03 — `TWIN_RUNTIME=js-fallback` bakes the fallback as the default · Low · P3
- **Evidence:** `src/server/.env`: `TWIN_RUNTIME=js-fallback`; no runtime code path in `src/web` references a non-JS twin (0 wasm/emscripten/cpp imports in web src).
- **Consequence:** the "C++ twin library" is build-plan set dressing until wired; every perf claim about the twin concerns the JS engine.
- **Severity:** Low · **Priority:** P3 · **Effort:** decision (0.5 h to document as reference-only) · **Depends on:** ARCH-02 · **Timeline:** with ARCH-02.

### ARCH-04 — Campaign JSON duplication currently clean but still hand-synced · Low · P3
- **Evidence:** `cmp` → `src/campaigns/pslv-c59.json` IDENTICAL to `src/web/src/data/pslv-c59.json` today; CI has a byte-parity gate (verified in `ci.yml`).
- **Consequence:** none today; the gate must stay (same class as BUG-06-era corpus contradictions).
- **Severity:** Low · **Priority:** P3 · **Effort:** 0 (keep gate) · **Depends on:** none · **Timeline:** —.

## 6. Technical debt

### TD-01 — No git remote: everything exists on one disk · Critical · P0
- **Evidence:** `git remote -v` → empty (verified); branch `master`; 40 dirty paths (17 modified + 23 untracked, listed in §8 evidence).
- **Impact:** single-disk single-point-of-failure for ~15+ commits of verified work; no CI runs on push (CI triggers `master` correctly — the gap is purely the missing remote).
- **Severity:** Critical · **Priority:** P0 · **Effort:** 0.25 h (`git remote add origin <private-repo> && git push -u origin master`) · **Depends on:** nothing · **Timeline:** today — needs owner's remote URL + credentials.

### TD-02 — 40 uncommitted paths (feature slices + probes + audit JSON) · High · P0
- **Evidence:** `git status --short` (verified): modified — `.gitignore`, `README.md`, `server.ts`, `App.tsx`, `MissionHeader.tsx`, `ModalLayer.tsx`, `MLAnomalyMonitorModal.tsx`, `MultiplayerRoomModal.tsx`, `TelemetryReplayBar.tsx`, `ScenarioAuthoringModal.tsx`, `federatedLearningService.ts`, `saraswatiToolUseService.ts`, `socketService.ts`, `physics.worker.ts`, `physicsEngine.ts`, `twinStore.ts`, `audioManager.ts`; untracked — `ADVANCED_FEATURES_2026-09-10.md`, 3 server tests, 3 shared modules, `VoiceIOButton.tsx`, `debrief/`, `theater/`, `voiceIOService.ts`, `branchSimulator.ts`, `packFlightTest.ts`, 7 web tests (incl. 2 probes).
- **Impact:** ADV-01/02/03/05/06/07-era work + ENH-07 unreviewed and unpushed; probes/audit JSON mixed into the product slice.
- **Severity:** High · **Priority:** P0 · **Effort:** 0.5–1 h (commit in slices: shared contracts → server → web → tests; delete QL-03 residue first; then push) · **Depends on:** QL-03 (drop probes/audit JSON first), TD-01 (push after) · **Timeline:** today.

### TD-03 — README test-count drift (354/163 vs 346/163) + unverified C++/E2E claims · Low · P2
- **Evidence:** `README.md:204-205` claims web "346 passed (36 files)" / server "163 passed (16 files)"; measured today: web **354 passed (38 files)**, server 163 (16 files). C++ "33 assertions" and E2E "2 specs" not executed this pass (specs exist: `fdir.spec.ts`, `perf.spec.ts`).
- **Impact:** diligence-facing drift; same class that cost credibility in v2/v3.
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 h (sync counts; execute or qualify C++/E2E claims) · **Depends on:** TD-02 (counts shift when probes are removed) · **Timeline:** with TD-02.

### TD-04 — `.gitignore` itself is dirty (unreviewed ignore-rule change) · Low · P2
- **Evidence:** `M .gitignore` in dirty list; root `.gitignore:31` already covers "audit outputs" (which would have caught QL-03 if committed properly).
- **Impact:** ignore rules changed without review — could be hiding (or exposing) build/test artifacts.
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.25 h (review diff, keep) · **Depends on:** TD-02 · **Timeline:** with TD-02.

## 7. Consolidated priority register

| ID | Issue | Sev | Pri | Effort | Depends on | Timeline |
|---|---|---|---|---|---|---|
| TD-01 | No git remote — single-disk SPOF | Critical | P0 | 0.25 h | — | today |
| TD-02 | 40 uncommitted paths | High | P0 | 0.5–1 h | QL-03 | today |
| SEC-01 | Caller-asserted operatorId (CVSS 8.1) | High | P0 | 1–2 d | — | immediately |
| SEC-02 | host_command RBAC bypass (CVSS 7.5) | High | P0 | 0.5–1 d | SEC-01 | immediately |
| BUG-01 | Refs written during render (15 sites) | Medium | P1 | 3–5 h | — | 2 weeks |
| PERF-01 | 2.4 MB eagerly preloaded | High | P1 | 1–2 d | — | pre-freeze |
| PERF-02 | 26.5 MB ORT WASM + dup bundle | High | P1 | 1–3 d | — | pre-freeze |
| PERF-03 | Three.js disposal gap (GPU leak) | High | P1 | 1 d | — | 2 weeks |
| PERF-04 | Sync ESA-ADB reads block loop | High | P1 | 0.5–1 d | ARCH-01* | 2 weeks |
| SEC-03 | Missing room-membership checks | Medium | P1 | 0.5 d | SEC-01 | 2 weeks |
| SEC-04 | Host seat claimable by any member | Medium | P1 | 0.5 d | SEC-01 | 2 weeks |
| SEC-05 | qs/body-parser/express DoS (moderate) | Medium | P1 | 0.5 h | — | this week |
| SEC-06 | ALLOW_GUEST=true in dev .env | Medium | P1 | 0.25 h | — | today |
| BUG-02 | Dead hosting closure in ML modal | Low | P2 | 0.5 h | — | cleanup |
| BUG-03 | Vacuous federated test arithmetic | Low | P2 | 0.5 h | — | w/ federated |
| PERF-05 | App tree 2–4 Hz re-renders | Medium | P2 | 1 d | — | pre-freeze |
| PERF-06 | Dashboard alarm-rate sampling | Medium | P2 | 0.5 d | PERF-05 | w/ PERF-05 |
| PERF-07 | Per-frame allocations | Medium | P2 | 0.5 d | — | w/ PERF-05 |
| PERF-08 | 10 Hz uncompressed mirror relay | Medium | P2 | 1–2 d | — | pre-multiroom |
| SEC-07 | AAR no ownership; id shadowing | Medium | P2 | 1 d | SEC-01 | pre-qual use |
| SEC-08 | 3 limiter maps never pruned | Medium | P2 | 0.5 h | — | this week |
| QL-01 | server.ts 3,892-line god file (measured 2026-09-21) | Medium | P2 | 1–2 d | post SEC-01–04 | post-sub |
| QL-02 | 78 lint warnings | Low | P2 | 0.5 d | — | cleanup |
| QL-03 | Probe + audit-JSON residue | Low | P2 | 0.5 h | — | today |
| TD-03 | README count drift | Low | P2 | 0.5 h | TD-02 | w/ TD-02 |
| TD-04 | Dirty .gitignore | Low | P2 | 0.25 h | TD-02 | w/ TD-02 |
| BUG-04 | 2 skipped texture tests | Low | P3 | 1 h | — | backlog |
| BUG-05 | scene.environment Compiler bailout | Low | P3 | 1–2 h | — | backlog |
| BUG-06 | Campaign pause/resume ordering | Low | P3 | 1–2 h | — | post-sub |
| PERF-09 | 47 meshes, no instancing; never idles | Medium | P3 | 2–3 d | — | post-sub |
| PERF-10 | 3 M-iter sync texture gen | Medium | P3 | 1–2 d | — | post-sub |
| PERF-11 | 5×2048² Earth + 583 KB dead | Low | P3 | 0.5 d | — | backlog |
| PERF-12 | Sync manifest/stat per request | Low | P3 | 0.5 d | ARCH-01* | w/ ARCH-01 |
| QL-04 | Empty dirs + vault snapshot drift | Low | P3 | 0.5 h | — | backlog |
| QL-05 | `as any` in state setters | Low | P3 | 1 h | — | backlog |
| SEC-09 | JWT iss/aud/revocation | Low | P3 | 0.5 d | SEC-01 | backlog |
| SEC-10 | Math.random IDs/DP; placeholder guard | Low | P3 | 0.5 d | — | backlog |
| ARCH-01 | Process-local state | Medium | P3 | 3–5 d | QL-01 | post-sub |
| ARCH-02 | JS↔C++ twin drift, no parity | Medium | P3 | 2–3 d | — | post-sub |
| ARCH-03 | js-fallback default | Low | P3 | decision | ARCH-02 | w/ ARCH-02 |
| ARCH-04 | Campaign JSON (clean, keep gate) | Low | P3 | 0 | — | — |

\* PERF-04/PERF-12 touch the CSV-serving seam inside server.ts; do the minimal fix now, full extraction with QL-01/ARCH-01 post-submission.

## 8. Recommended timeline (to Dec 25 2026)

- **Today (~1 h):** SEC-06 (`ALLOW_GUEST=false`) → QL-03 (delete 2 probes + 3 audit JSONs; re-run suites) → TD-02 (commit in slices) → TD-01 (remote + push) → TD-03/TD-04 with the commit.
- **This week (~3–4 d):** SEC-01 + SEC-02 (auth model) → SEC-03 + SEC-04 (membership/host) → SEC-05 (`npm audit fix`) + SEC-08 (prune) → PERF-03 (disposal) + PERF-04 (async reader).
- **Pre-freeze (~1 week):** PERF-01 + PERF-02 (bundle/WASM) → PERF-05 + PERF-06 + PERF-07 (render path) → BUG-01 (refs) → PERF-08 (mirror) if multi-room demos planned.
- **Post-submission:** QL-01 → ARCH-01; ARCH-02/ARCH-03 decision; PERF-09/PERF-10; P3 backlog (BUG-04/05/06, PERF-11/12, QL-04/05, SEC-09/10).

**Dependency chain:** QL-03 → TD-02 → TD-01 → (CI runs for real) → SEC-01 → SEC-02/03/04/07 → QL-01 → ARCH-01; PERF-05 → PERF-06; TD-02 → TD-03 (counts).

*Prior catalog v3 items not carried forward were re-verified fixed (server typecheck exit 0, CI master trigger present, campaign parity IDENTICAL, GLB 290 KB ≤ 800 KB, dist-parity/campaign/asset gates in CI, no committed secrets) or explicitly retired (BUG-18/19, SEC-04/05-v3, QL-05/06/07-v3, TD-04/05/07-v3, ARCH-05/06-v3, PERF-03-v3).*

