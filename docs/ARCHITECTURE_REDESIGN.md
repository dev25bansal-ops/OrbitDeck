# OrbitDeck — Architecture Redesign Blueprint

**Date:** 2026-09-20 · **Scope:** `src/web`, `src/server`, `src/shared`, `src/models` · **Mode:** strangler-fig refactor, behavior-preserving, validated by `tsc` + full vitest at every step.

## 1. What this product is

A browser-side **satellite digital-twin mission control**: a deterministic physics twin (worker thread, 10 Hz) feeding a Zustand-less singleton store, rendered through four surfaces — 3D twin, ground track, **MCC console** (the flagship), and video wall — plus a counterfactual "what-if" branch simulator, FDIR scenario packs (YAML → compiled → injected), a two-seat multiplayer training layer, and an Express/Socket.IO session gateway with JWT/RBAC.

The codebase is unusually self-aware (every fix carries a ticket ID). The redesign therefore **respects the original purpose** and targets the structural debt the audits surfaced, not a rewrite.

## 2. Target layering (enforced by import direction)

```
types/          ← leaf: shared shapes only (satellite, channels, replay, console)
  ↑
data/           ← static registries (groundStations, channelCatalog, coastlines)
  ↑
sim/            ← deterministic twin (physics, transport, branch, seed data)
state/          ← singleton stores + zustand (twin, telemetry, clock, modals)
services/       ← external I/O (api auth, sockets, telemetry export, feeds)
hooks/          ← store subscription adapters
components/     ← UI (layout shell · mcc feature · feature modals · ui primitives)
  ↑
App.tsx         ← composition only
```

Rules established this pass:
- **`state/`, `sim/`, `services/` never import from `components/`** (fixed: replay type, channel extractors, console identity, seat derivation).
- **`data/` is pure** — definitions + extractors co-located so they cannot drift (`channelCatalog.ts`).
- **UI primitives live in `components/ui/`** (`cn()`, `SeverityChip`, `ConsoleButton`); features compose them.
- **Modals are declared once** (`state/modalStore` + `layout/modalRegistry`); the header, the overlay stack, and the Escape chain all derive from that single registry.

## 3. Completed workstreams

### 3.1 Foundation
| Change | Files |
|---|---|
| `cn()` (clsx + tailwind-merge — deps that shipped unused) | `lib/cn.ts` |
| Shared UI primitives, adopted by the worst duplication hotspots | `ui/SeverityChip.tsx` (was 6 copies), `ui/ConsoleButton.tsx` (was 4 copies in one file) |
| `--color-mcc-crew` token; raw `cyan-*/emerald-*/blue-100` leaks in the console tab strip tokenized | `index.css`, `MccWorkspace.tsx` |
| Dead code: 0-byte hook, dead engine import, orphaned archive datasets | `hooks/useGroundTrack.ts`, `physicsEngine.ts`, `data/archive/*.json` |

### 3.2 Type & data canonicalization (drift hazards eliminated)
| Duplication | Resolution |
|---|---|
| `TelemetrySnapshot` frame type declared inside a component | → `types/replay.ts`; component re-exports; 7 import sites fixed (removed `state → components` inversion) |
| Channel plot defs (`consolePositions`) vs extractors (`ConsoleLayout`) vs a *replica* (`trendRecorder`) | → `data/channelCatalog.ts` (definition + extraction side by side); `consolePositions` re-exports; recorder + layout consume the one map; `isTelemetered()` encodes the honest NO-DATA contract |
| `StripRange/StripLimits/StripSample` in `stripMath` needed by `data/` | → `types/channels.ts` (leaf), re-exported |
| Console roster tuple/guard needed by `App` | → `types/console.ts`, re-exported |
| Ground stations: 86-line inline array in the engine duplicating the registry (+ a second hardcoded pass-duration map) | → `sim/groundStationSeed.ts` merges registry metadata + dynamics seed; engine derives; values byte-identical. Pinned by `data/geoDataIntegrity.test.ts`, NOT by `physicsGolden`/`packFlightTest` — the earlier text in this cell credited those two, and `groundStationSeed.ts:21` says the opposite in its own header (physicsGolden pins run invariants and "would NOT catch a station-coordinate edit"), while `packFlightTest.ts` contains no station reference at all |
| Look-angle law-of-cosines written 3×; `EARTH_RADIUS_KM` 5× | → `utils/orbitalGeometry.ts` (verbatim port); planner delegates; cross-check test fences the remaining passLut copy to 1e-9 |

### 3.3 Modal architecture (the flagship)
**Before:** 17 `useState` booleans in App · 22 props to MissionHeader · 49 props to ModalLayer · 18-branch Escape chain · adding a modal = 4 file edits.
**After:**
- `state/modalStore.ts` (Zustand — already a dependency): one `ModalId` union, open/close/toggle, debrief-fork payload.
- `layout/modalRegistry.tsx`: **one entry per overlay** declaring title (a11y), routeName (error boundary), escapeOrder (preserves the historical M-5 priority exactly), variant (dialog vs docked panel), header nav metadata (verbatim classes → visually byte-identical), and `render(ctx, close)`.
- `ModalLayer` = registry render loop + one Escape handler (278 → ~55 lines).
- `MissionHeader` = 6 props; nav buttons render from `NAV_GROUP_A/B`.
- AAR stays **data-driven** (`aarRecord` presence) so the twin store can open it without importing UI.
- App shell 407 → ~270 lines; CSV export domain logic → `services/telemetryExport.ts` (tests moved with it).

### 3.4 Server hardening
| Fix | Why |
|---|---|
| JSON 404 catch-all + central error middleware | Express default HTML pages leaked into a JSON API; body-parser 413s were untyped HTML |
| `express.json({ limit: '96kb' })` scoped to `/api/scenarios/packs` | Global 16kb **413'd every valid 20–64 KB pack before validation ran** — a real functional bug |
| `MissionRole` imported from `shared/roomEvents` | Was re-declared server-side (drift hazard vs the client union) |
| `ALLOWED_SCENARIOS = Object.keys(LIBRARY_SCENARIO_FAULTS)` | Was a hardcoded 4-id copy; new library packs would have been silently rejected by rooms |
| `FEDERATED_SUBSYSTEMS` shared constant | Two routes carried duplicate inline literals |
| `liveStreams` → pino child logger | Console lines bypassed level control + the JSON pipeline |

## 4. Deferred (documented, next tranche)

1. **`twinStore` decomposition (755 lines):** extract `scenarioService` (packs/selection), `roomService` (host/follow/RBAC), `aarScoring` — each subscribes to the store rather than living in it.
2. **`physicsEngine` subsystem split:** orbital / EPS / ADCS-faults / propulsion updaters + a command router; move `pollLiveExternalFeeds` (fetch inside the sim!) out to a service the transport layer injects.
3. **One store factory:** `createStore<T>()` (subscribe/getSnapshot/version) to end the four bespoke singleton variants (`missionClock`, `pollSequencer`, `windowManager`, `twinStore`) — or consolidate on Zustand, already a dependency.
4. **Finish the token migration:** ~600 `slate-*` lines remain in the 15 legacy modals; `ModalShell` + per-modal adoption retires the second design tier.
5. **Replay-frame type rename:** telemetryStore's identically-named `TelemetrySnapshot` → `LiveTelemetrySnapshot`.
6. **Campaign single-source:** YAML canonical, JSON copies generated at build (parity test stays until then).
7. **Server monolith routing split:** `server.ts` (3,892 lines — measured 2026-09-21) → `routes/{auth,rooms,telemetry,ml,streams}.ts` + shared zod error envelope; zod schemas for the two hand-rolled federated validators; `host_state` payload size bound.
8. **Dev keypair hygiene:** `keys/jwt_private.pem` auto-load path deserves an explicit `ALLOW_DEV_KEYS` gate (prod currently aborts on fallback secret — good — but the README's "copy this file to prod" instruction contradicts it).

## 5. Validation gates

- `tsc -p tsconfig.app.json --noEmit` — web
- `npx vitest run` — web (100 test files as of 2026-09-21, incl. physicsGolden determinism, packFlightTest, all MCC suites; 1,730 tests per the GRAND_FLEET Wave 36 gates log)
- `npx tsc --noEmit` + `npx vitest run` — server (31 files as of 2026-09-21; 371 tests per the GRAND_FLEET Wave 35 gates log)
- `vite build` — bundle integrity
- Live smoke at http://localhost:5173/?view=mcc

## 6. 3D-twin audit pass (2026-09-21)

Full two-track audit of `components/3d/**`, the sim/transport layer and the
viewer HUD. Fixed in this pass (all gates re-run green: tsc 0,
100/100 web test files, build ✓):

**Crash class**
- `GroundStationCones`: tier-0 `return null` sat ABOVE four hooks — a probe
  resolving tier 0 (`?quality=safe`, software GL) re-rendered the instance
  with fewer hooks → React threw and the ErrorBoundary killed the whole
  twin. Hook order now unconditional; guard below.

**Dead-feature class (silent no-ops that looked alive)**
- `showVectors` was accepted by the GLTF path and dropped → guidance-vector
  toggle did nothing on the shipped GLB. Extracted the arrows + body axes
  into shared `GuidanceVectors.tsx`; both model paths mount it.
- FLIR wiring looked up thermal nodes `'BATTERY'`/`'PROPULSION'` that the
  engine never seeds → battery/propulsion tints never fired. Ids corrected
  (`BAT`), a real `PROPULSION` node added, and `ThermalNodeState.id`
  narrowed to a compile-checked union so the class of typo is gone.
- Thermal nodes were static seeds — FLIR could not show a fault heating
  hardware. Nodes now relax (τ=20 s) from their sources: BAT←max cell,
  RW_BOX←max active RW, PROPULSION←chamber, TX←lock state.
- ST-2 pulse borrowed ST-1's phase accumulator (frozen blink) — own ref now.
- GLTF Suspense fallback mounted the FULL procedural model on first paint —
  now `null` (one blank frame beats double heavy work).

**Frozen-twin class (the "digital twin" never moved)**
- `ratesDegS` was never integrated into the Euler angles → HUD compass and
  model rotation frozen at seed. Added small-angle integration (wrap ±180)
  + mode-aware first-order control loop (point-hold / detumble / SafeHold
  slow-tumble / Manual) + orbital disturbance — visible ±~1° breathing,
  fault excursions still owned by the fault branches (all rate-damping
  tests pass unchanged).
- `sunAngleDeg` write-once → wings never tracked, panel power constant.
  Now single-axis-tracking geometry: cos θ = √(1 − sin²β·sin²u).
- `carrierLock` write-once → beacon never blinked, dish sway ran forever,
  ttc-lock strip flat. Now derived from the pass model; rx/snr follow
  slant range (link-budget honesty, catalog ranges respected).

**Severity/honesty class**
- Battery WARNING branch raised a CRITICAL alarm; propulsion 21-bar stage
  stamped status `critical` under a WARNING alarm. Both aligned to the
  canonical THRESHOLDS vocabulary (one test pinned the bug itself —
  updated with a comment).
- Viewer pins fabricated `24.1 °C`/`21.8 °C` for missing data → honest
  nulls + NO DATA chips; BAT/RW-1 colours now follow the engine's status
  (the local `>45 °C` red line contradicted the 35/55 flight rules).
- Bus badge thresholds read from the channel catalog (was local 80/50 vs
  catalog 70/40); "1 ALARMS" pluralisation.

**Perf/lifecycle class**
- `twinTransport` mutation paths emitted deep `structuredClone(getState())`
  per click → sanctioned cheap `getStateForRender()` (parity with ticker).
- Worker posted a pre-cloned alarm list → postMessage cloned it twice per
  tick. Live refs now; single clone.
- Follow-cam double-`controls.update()` (damping ran 2× + 1-frame lag) →
  lerp at priority −2, drei owns the tick.
- GLTF unmount disposed geometries SHARED with drei's loader cache →
  materials-only disposal (remount re-upload hitch + cross-viewer blanking
  gone).
- PMREM env cache keyed by a constant string but bound to the creating
  renderer → per-renderer WeakMap (stale-context reflections fixed).
- Earth normal map (329 KB) fetched even when the tier never binds it →
  gated; `THREE.Cache` enabled (2.5 MB photo Earth re-fetch per view
  switch gone); atmosphere uniforms hoisted + eclipse sun-factor (no more
  cyan halo on the night side); no-op atmosphere rotation deleted; radius
  literals → `SCENE_EARTH_RADIUS`; orbit-phase accumulator bounded mod 2π.
- Canvas: `alpha:false, stencil:false`, pre-probe dpr [1,1.5]; honest
  `webglcontextlost` listener → fallback with Restore button (the boundary
  copy promised this case; nothing listened).

**A11y/theme class**
- Icon dock: aria-label + aria-pressed on all five toggles; spacecraft
  select named; ErrorBoundary fallbacks tokenised onto the MCC dark theme
  (were light cards on a dark console); standby RW pill contrast 2.8:1 →
  AA; deleted dead `App.css`; tab glow rgba literal → accent token.

Deferred (documented, not regressed): WebXR real render-layer binding,
GLB per-part picking (needs node-name contract work), HUD light→mcc token
migration for the remaining preset/frame buttons, mobile 44px targets.
