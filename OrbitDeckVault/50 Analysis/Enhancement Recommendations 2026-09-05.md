---
tags: [enhancements, architecture, refactoring]
updated: 2026-09-05
---

# Enhancement Recommendations 2026-09-05

Category 3 of the [[Comprehensive Analysis 2026-09-05]]: subsystem-by-subsystem upgrades, with implementation approach, benefit, and trade-offs. Issue IDs refer to [[Issue Catalog 2026-09-05]].

## 1. Server: from monolith to honest service (`src/server`)

**Current:** `server.ts` is a 1,354-line god file owning auth, CORS/CSP, sockets, session store, Redis/PG hooks, space-weather proxy, AI proxy, federated ML, and three telemetry backends (ARCH-02). The Redis session store never reads from Redis (SRV-H2/ARCH-03) and PG writes leak pools (SRV-H3).
**Enhancement:** split into `routes/{auth,telemetry,ml,spaceweather}.ts`, `realtime/sessionManager.ts`, `store/sessionStore.ts` (interface with two impls: memory, redis). Make the Redis impl read-through or delete the adapter claims.
- **Approach:** extract module-by-module with the existing `__test__` seam; each extraction lands with tests from [[Verification & Testing Strategy 2026-09-05]].
- **Benefit:** testable units, an honest scaling story, code review becomes feasible.
- **Trade-off:** 2–3 days with no user-visible change. Do it in P2/P3 — after P0/P1 correctness fixes, not before.
- **Do NOT build yet:** multi-instance deployment. Commit to single-instance + sticky sessions until the read-through store exists; say so on the architecture slide (honesty is a feature — see [[Strategic Opportunities 2026-09-05]] P4).

## 2. Web state: end the 10 Hz React tax

**Current:** `useSatelliteState` drives 10 Hz `setState` through the whole tree (WEB-P3), deep-clones in eager `useState` initializers (WEB-B10), double-clones alarms (WEB-B11), and constructs the twin during render (WEB-B9). A Zustand telemetry store already exists for the 3D layer — two parallel state systems.
**Enhancement:** migrate live twin state into Zustand with per-widget selectors; memoize `MissionHeader`/`ModalLayer` out of the hot path; create the twin in `useEffect`.
- **Benefit:** renders only the widgets whose slices changed; measured headroom for the "<50 ms input-to-render" G2 gate and 60 FPS on Intel Iris Xe ([[Build Plan — Technical]] budget).
- **Trade-off:** 4–8 h refactor touching most consumers; do after P0 bug fixes since tests pin current behavior. Keep the ring buffer as-is — it's genuinely well built (flat `Float64Array`, O(1) push, tested).

## 3. Physics engine: make the sim physically honest

**Current:** battery power mixes series/parallel conventions so SOC drains in sunlight (WEB-B20); cleared faults freeze degraded telemetry (C3); mission clock uses a fixed 0.1 s tick (WEB-B8); eclipse geometry is unanchored to sun position (WEB-B19); threshold constants differ across physicsEngine / saraswati tool / scenario library (WEB-B23).
**Enhancement (ordered):**
1. Pick one battery topology (4S2P string: P = I_pack × V_pack, demand from loads) — 2–3 h.
2. Recovery tails: on fault clear / spare switch, decay RW-2 current/temp/friction to nominal over ~10 s — 3–4 h. This single change makes SCN-ADCS-01 and SCN-EPS-02 winnable as taught.
3. Wall-clock dt: `dt = clamp((now - last)/1000, 0, 1)` passed to `update()` — 1–2 h.
4. Central `tuning.ts`-style threshold table shared by twin, copilot, and checklists — 1–2 h.
5. Sun-vector-derived eclipse (needs epoch + RAAN) — 4–6 h, P3 (document the simplification until then).
- **Trade-off:** (1) and (2) change telemetry numbers that current tests and scenario thresholds assert — update both together. That's a feature, not a cost: the numbers finally mean something.

## 4. Scenario system: one source of truth, actually runtime

**Current:** 4 YAMLs are hand-duplicated into TS objects (S-1/ARCH-06); campaign YAML exists in triplicate (ARCH-01); `parseYaml` can never parse (WEB-B13); authored faults are dropped (C2).
**Enhancement:** make the YAML DSL the runtime format ([[Build Plan — Technical]] designed it as "the moat's file format"): fetch + compile YAML at boot via the already-installed `yaml` package; delete the TS duplicates; single campaign file with a build step copying it into the bundle; validate `fault_type` against the twin's supported enum at compile time.
- **Benefit:** scenarios become the review-gated content pipeline the build plan intended; authored scenarios and library scenarios share one path (C2 fixed structurally).
- **Trade-off:** initial-load latency (mitigate: compile at build time to JSON); 3 h + C2's 4 h.

## 5. 3D layer: one viewer, wired effects

**Current:** two shipped viewers diverging (T3D-6/7), 330 lines of dead toolbar/hotspot/camera code with duplicated inline copies (T3D-8/QL-01), X-flare effect clobbered (T3D-1), orbit ring not concentric with Earth (T3D-2), texture worker unreachable (T3D-3/PERF-03).
**Enhancement:** delete the vanilla viewer and `VITE_USE_R3F` flag; either wire the dead trio or delete it (prefer delete — the inline versions work); multiply the X-ray boost into `updatePanelEmissive`; place the rig inside the Earth group with inclination applied to position; drop the `crossOriginIsolated` gate (Worker + OffscreenCanvas suffice).
- **Benefit:** one code path to maintain; an advertised effect that actually fires; −80–150 ms first-paint jank.
- **Trade-off:** deletion needs a demo checklist re-run; ~4 h total, P1–P2.

## 6. ML layer: from artifact to evidence

**Current:** unmeasured performance (C4), unrunnable pipeline (MLF-1), channel-identity mismatch (MLF-5), fallback scaler misuse (MLF-6), univariate reality behind a multivariate claim (MLF-4).
**Enhancement:**
1. Fix paths; add `--evaluate` producing `evaluation.json` (PR-AUC/F1 per subsystem on the labeled test split) — 8–12 h.
2. Ship per-channel normalization constants in metadata; use them at inference — 2 h.
3. Record trained channel IDs in metadata; map telemetry channels by semantics — 4 h.
4. Add ONNX↔sklearn parity assertion (max abs diff < 1e-5 on 100 real rows) into CI — 1.5 h.
5. Retrain true multivariate models (stack channels per frame) only after (1)–(3) — 8 h, P3.
- **Benefit:** converts the riskiest diligence question into the strongest differentiator ([[Strategic Opportunities 2026-09-05]] P2).
- **Trade-off:** PR-AUC may come out mediocre — publish it anyway; an honest 0.7 with a plan beats a fabricated "Zero Hallucinations".

## 7. Modals: one accessible `Modal` primitive

**Current:** 13 hand-rolled overlays, none with `role="dialog"`, focus trap, or `aria-modal` (FEAT-14); Escape handling already centralized in `ModalLayer.tsx`.
**Enhancement:** extract `<Modal title onClose>` with focus trap, initial focus, restore-on-close, `aria-labelledby`; adopt across all overlays (one PR per cluster).
- **Benefit:** keyboard/screen-reader operability; consistency; removes ~13 copies of close-button styling.
- **Trade-off:** 6 h; visual QA per modal; P2.

## 8. Auth & session hardening (small diffs, enterprise credibility)

Remove client `role` from `join_room` (SRV-H1); drop JWT-in-query fallback (SRV-M5); add `trust proxy 1` + document hop count (SRV-M4); require JWT on the federated endpoint with a per-key budget (SRV-M6); add `clear_faults` instructor event and cap `activeFaults` (SRV-M9); room quota per instructor + createdAt sweep (SRV-M8).
- **Benefit:** the RBAC story on the architecture slide becomes defensible; closes the impersonation and poisoning vectors.
- **Trade-off:** ~8 h total; SRV-H1 needs a socket test update (do with TD-01 rebuild).

## 9. Observability & persistence (prerequisite for pilots)

**Current:** console.log only; memory-only sessions; AAR persist hook is a comment (ARCH-adjacent); a restart kills every room mid-mission.
**Enhancement:** pino with request IDs; `/metrics` (sessions, sockets, limiter rejections, spaceweather cache state); persist AAR records to Postgres/Supabase on completion (the hook point exists).
- **Benefit:** "we can run your pilot" becomes true; incident triage stops being stdout archaeology.
- **Trade-off:** 1–2 days; P2. Deferred multi-tenant persistence design goes in [[New Additions 2026-09-05]].

## Explicitly recommended deletions (dead weight)

`Satellite3DViewer.tsx` (vanilla) · `CameraPresets/ViewerToolbar/HotspotSystem` or their inline copies (keep one) · `sim/calibration.ts` until its math is fixed (WEB-B5/6/7) or fix it first · `webgpuPhysics.ts` unless wired (WEB-B4) · `campaignOrchestrator.parseYaml` jsyaml path (replace with `yaml` import) · `proxyToClaude`/`SARASWATI_TOOLS` in saraswatiToolUseService (dead, misleading) · unused `msw` or actually use it for NOAA-mocked tests (SRV-L14) · `jspdf` import until real PDF export (FEAT-4) · `.tmp_galaxia*.html`, `debug.log`, `orbitdeck_extracted.txt`, empty dirs (`src/models/models/`, `src/scenarios/{comms,thermal}/`, `datasets/processed/`).

## Links

[[Comprehensive Analysis 2026-09-05]] · [[Issue Catalog 2026-09-05]] · [[Advanced Features Roadmap 2026-09-05]] · [[New Additions 2026-09-05]] · [[Verification & Testing Strategy 2026-09-05]] · [[Build Plan — Technical]]
