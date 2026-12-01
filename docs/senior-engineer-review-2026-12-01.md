# Senior engineering review — 2026-12-01

Six area leads reviewed the tree at `98b656f4` on `spike/g2-fault-contribution`
(~100 commits ahead of master, pushed to origin this session). Every citation
below was read in source by the reviewing lead; `(V)` marks findings verified
against code, `(S)` marks inference that still needs a runtime repro. Fix
status is annotated `FIXED` (commit) or `OPEN`.

Fixed since the review began:

| ID | Area | What shipped |
|---|---|---|
| F1-P0 | server | `node:sqlite` import guarded; boot survives Node 20. Node 22 pins in Dockerfile + all CI jobs so the index exists. `75ae7823` |
| W1–W7 | wall/MCC | reduced-motion rotation + pause control, 8→12px grade word, Kp wiring, dead code, NaN altitude, indigo→token, `partial` grade roll-up. `89dc22e5` |

Primary key: **C**ritical / **H**igh / **M**ed, **P**riority P0–P3, prior item
number in the area's own catalog.

---

## 1. Issues and required fixes

### Platform / server / CI / security (`src/server/src`, CI, Docker, nginx)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| F1 | `aarIndex.ts:64-65`, `Dockerfile:36-70`, `ci.yml:33` | **C** | **P0** | **FIXED** `75ae7823` |
| F2 | `deploy/nginx.conf:75,105,123,250` vs `server.ts:239-256` | **H** | P1 | OPEN — two CSPs; the enforced nginx policy lacks `media-src` for the landing video and blocks inline `style=`. `cspMediaSrc.test.ts` only pins the server constant. |
| F3 | `server.ts:2864-2889`; `persistence.ts:291-313` | **H** | P1 | OPEN — `GET /api/aar` has no limiter and `JSON.parse`s the whole ≤32 MB `aar.jsonl` per call; `pageIndexedAars` exists but has zero call sites. CVSS 6.5. |
| F4 | `ci.yml` server job vs `vitest.config.ts` coverage floors | **M** | P2 | OPEN — server coverage gate exists but CI never runs `--coverage` for it. |
| F5 | `server.ts:2349` vs `auth.ts:258-261` | **L** | P3 | OPEN — token mint re-derives the signing key inline instead of `signMissionToken()`; sign/verify drift risk. |
| F6 | `docs/continuous-build/health.json` | **M** | P2 | OPEN — stale: `serverTsLines 3970` vs 4116, `testFilesCollected 80` vs 87, generated at `1ba6032f`. |
| F7 | `auth.ts:263-285` | **L** | P2 | OPEN by design — JWT revocation is in-memory; a revoked jti is valid after restart for ≤90 min. |
| F8 | `persistence.ts:147,186,248-261` | **L** | P3 | SUSPECTED — index trims to 10k while the file compacts at 32 MB; needs a measured repro. |

### Ground track / passes (`utils/passLut.ts`, `utils/mccTrack.ts`, `components/mcc`, `components/console`)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| GT-01 | `passLut.ts:167-190`, `mccTrack.ts:132-133` | **M** | P1 | OPEN — pass times quantized to the 2-min sample; LOS biases late ≤120 s. |
| GT-02 | `groundTrackPolyline.ts:148-156,106-113` | **M** | P1 | **FIXED** `b9aae3b5` — red: fabricated `50.0,39.5 …` polyline rendered onto `''; NaN longitude now draws nothing. |
| GT-03 | `GroundTrackWall.tsx:196-201` + callers | **M** | P1 | **FIXED** `b9aae3b5` — both callers pass `nowMs={state.timestamp}`; terminator phase-consistent in replay. |
| GT-04 | `PassLutTable.tsx:100-102,178-180` | **L** | P2 | **FIXED** `b9aae3b5` — 8ch track; 3720 s pass renders `01:02:00`. |
| GT-05 | `mccTrack.ts:104` | **M** | P2 | **FIXED** `b9aae3b5` — 0/NaN/Infinity/−95.2 period → no track; 95.2 control unchanged. |
| GT-06 | `OrbitGroundTrackMap.tsx:250,359`; `groundStations.ts:54-199` | **L** | P2 | **FIXED** `b9aae3b5` — optional `shortCode` on the runtime type; BLR1/PBL/HQBL/BIAK with name-split fallback. |
| GT-07 | `PassLutTable.tsx:195-200` | **L** | P2 | **FIXED** `b9aae3b5` — `trackAvailable` prop: NO PASSES IN WINDOW vs NO TRACK DATA vs neutral omitted. |
| GT-08 | `mccTrack.ts:161-168` | **L** | P3 | OPEN — `getTrackSource` has no non-test consumer; dead public API. |
| GT-09 | `PassLutTable.tsx:60,73` | **L** | P3 | OPEN — `onRowActivate` accepted, never invoked; inert seam. |
| GT-10 | `OrbitGroundTrackMap.tsx:220-227,264-272` | **L** | P3 | SUSPECTED — footprint rings are fixed radii, not altitude/min-elevation derived. |
| GT-11 | `PassLutTable.tsx:52-60` + callers | **L** | P2 | **FIXED** `b9aae3b5` — both callers pass `nowMs={state.timestamp}`; instant re-status. |

### MCC console ergonomics (`components/mcc`, `components/console`, `replay`, `fdir`, `state`)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| F1 | `WorkspaceGrid.tsx:116`, `App.tsx:98`, `TelemetryDashboard.tsx:301` | **H** | P1 | **FIXED** `af4f9fd1` — dashboard uplinks route through `decideUplinkRoute` with the console's ACK/reject contract; red: follower seat `true:ACK` with 0 gateway sends. |
| F2 | `TelemetryReplayBar.tsx:120-152` | **H** | P1 | OPEN — global Space/arrow handler swallows button activation app-wide; Space on a focused ACK toggles replay instead of firing the ACK. |
| F3 | `MasterAlarmPanel.tsx:153-154,415,496-504` | **M** | P2 | OPEN — "NO DOWNLINK" is keyed to countdown state while the twin (and boot fault) run independently; pre-countdown crit alarm rings while the panel says the feed is unavailable. |
| F4 | `ConsoleLayout.tsx:96-118` vs `panelSampling.ts:98-127` | **M** | P2 | OPEN — two byte-equivalent sampling folds; `recordingExtractor`/`sampleAt`/`setRecordingClock` have no production caller. |
| F5 | `trendRecorder.ts:36` | **M** | P2 | OPEN — loaded recordings render on strips but trend windows show simulator data. |
| F6 | `WindowManagerShell.tsx:471-478` vs `windowUiMath.ts:255-262` | **L** | P3 | OPEN — hotkey guard omits SELECT; Ctrl+Alt+W/M/G fires inside a focused `<select>`. |
| F7 | `TelemetryReplayBar.tsx:218-331`; `TelemetryDashboard.tsx:376-576`; `FDIRChecklistPanel.tsx:391-444`; `AlarmHistoryModal.tsx:135` | **L** | P2 | OPEN — residual raw palette classes alongside `mcc-*` tokens. |
| F8 | `MasterAlarmPanel.tsx:80,87,433`; `GoNoGoPoll.tsx:254,282`; `LaunchSequencer.tsx:83-84,357` | **L** | P3 | OPEN — `animate-pulse` annunciators lack `motion-reduce:animate-none`. |
| F9 | `CommandConsole.tsx:330-339`; `commandConsoleLogic.ts:628-639` | **L** | P3 | SUSPECTED — any room error settles the in-flight uplink as GATEWAY REJ; needs server nonce correlation. |
| F10 | `FDIRChecklistPanel.tsx:159 vs 163` | **L** | P3 | OPEN — completion timestamps mix render state and a ref that can differ by one commit. |

Documented debt (not new): alarms never clear after recovery (`alarmLogic.ts:282-296`).

### Frontend / shell / modals (`src/web/src`, `App.tsx`, `components/landing`, `components/layout`)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| I1 | `viewRouting.ts:55-57`; `ColdEntryBanner.tsx:38-47` | **H** | P1 | OPEN — any non-`view`/`perf` query (e.g. `?utm_source=`) resolves to `'3d'`; marketing traffic lands in the cockpit and never sees the landing page. |
| I2 | `App.tsx:294-321`; `ColdEntryBanner.tsx:92` | **H** | P1 | OPEN — banner renders only for `3d`/`groundtrack`, but bare `/` resolves to `landing`, where the banner never renders; true cold entry gets no onboarding. |
| I3 | `ColdEntryBanner.tsx:104-111`; `ModalLayer.tsx:61-72` | **H** | P1 | OPEN — banner's Escape listener dismisses permanently even when Escape was closing an open dialog. |
| I4 | `App.tsx:319`; `modalRegistry.tsx:467-474`; `AdoptionWorkspace.tsx:162-168` | **H** | P1 | OPEN — PilotReportModal's only door is the banner; with I2 it is unreachable. |
| I5 | `LandingView.tsx:264-277`; `landingMedia.ts:28-32` | **H** | P1 | IN FLIGHT `w-frontend-entry` (same-file merge with I6) — IntersectionObserver latch implemented by the uplink wave; red: `expected 1 to be +0` src before intersection. Commits with the frontend wave. |
| I6 | `LandingView.tsx:82-96,248-261` | **M** | P2 | OPEN — under reduced motion the button says "Pause" but calls `play()`. |
| I7 | `MissionHeader.tsx:143-152` vs `212-213` | **M** | P2 | OPEN — 1 Hz clock interval runs regardless of the `hidden 2xl:flex` cluster. |
| I8 | `AfterActionReviewModal.tsx:155-160,269` | **M** | P2 | OPEN — AAR modal still slate/emerald + rounded, contradicting the cockpit-palette commit (DOC-01 class). |
| I9 | `FaultRehearsalPreview.tsx:157-177` | **M** | P3 | OPEN — `role="tablist"` without arrow-key nav or `tabpanel`. |
| I10 | `App.tsx:197-207` | **L** | P3 | OPEN — 5 s telemetry poll never pauses on `document.hidden`. |
| I11 | `modalStore.ts:78-79` | **L** | P3 | OPEN — `isModalOpen` exported, zero consumers. |
| I12 | `ModalChrome.tsx:48-53`; `ModalLayer.tsx:61-72` | **L** | P3 | OPEN — Escape with Tools open closes both the menu and the top modal. |
| I13 | `MissionHeader.tsx:280` vs `281-294` | **L** | P3 | OPEN — landing renders the full flight Tools menu with no `aria-pressed` nav state. |

Clean areas: `modalFocusTrap.ts`, `Modal.tsx`, `markdown.tsx`, `PilotReport.tsx`,
`PricingModal.tsx` — no defects found.

### 3D twin (`src/web/src/sim`, `src/models/twin`, `components/3d`)

| ID | Sev | Pri | Status |
|---|---|---|---|
| I1 docs fiction — customer-facing adoption docs cite TS hash `369edbd5274d6fe2`, which exists nowhere; goldens hold `d9fc6b24cd4adac0` | **H** | P1 | OPEN — fix docs to the measured hash and CI-grep every documented hash. |
| I2 triple state clone per physics tick | **M** | P2 | OPEN — per-tick allocation in the hot loop. |
| I4 checkpoint boundary continuity | **M** | P2 | OPEN |
| I5 checkpoint versioning | **M** | P2 | OPEN |
| I7 (`tsCppParity.test.ts` cwd-dependent golden path) | **M** | P2 | **FIXED** `69b6d209` — CONFIRMED: from repo-root cwd it resolved `D:\models\twin` and the golden compare silently no-opped; now anchored on `__dirname`, guarded by a source test |
| Worker boot fallback — 8000 ms silent timeout → main-thread twin (`twinTransport.ts:55,825`) | **M** | P2 | OPEN — observed live; worker boot is flaky on this machine. |

### Wall (`components/mcc/VideoWall.tsx`, `SubsystemStrip.tsx`, `components/fleet`)

| ID | Sev | Status |
|---|---|---|
| W1 reduced-motion rotation + pause control | M | **FIXED** `89dc22e5` |
| W2 grade word 8px → 12px, labels → 11px | M | **FIXED** |
| W3 `WallGroundTrack` missing `kpReading` | M | **FIXED** |
| W4 dead `focusedStation()` + stale prose | L | **FIXED** |
| W5 unguarded `NaN` altitude | L | **FIXED** |
| W6 indigo tokens → `mcc-crew` | L | **FIXED** |
| W7 partial-nodata grade roll-up | M | **FIXED** |

---

## 2. Enhancements and modifications

- **Single CSP source**: generate nginx headers from `CSP_DIRECTIVES` at build
  time rather than maintaining two copies (server F2).
- **Single uplink service**: route every dashboard uplink through
  `decideUplinkRoute`; the console's own path already exists (MCC F1).
- **Single Escape dispatcher**: banner consults modal-registry visibility instead
  of its own window listener (frontend I3/I12).
- **`<LazyVideo>`** with IntersectionObserver for both landing clips (I5).
- **Pass-edge interpolation** in `computePasses` (GT-01) without changing step.
- **Trend recorder via `getPanelExtractor`** for recording parity (MCC F5).
- **`useViewRouting` hook**: make App's routing transitions testable (I1/I2).

## 3. Advanced features

- Deep-linkable modals (`?modal=pricing|pilot|fmeca`) — registry ids already exist.
- Cross-desk window handoff with ping + journal line (`moveWindowToDesk` exists).
- Incident playback with branch comparison (journal + `branchSimulator` exist).
- Multi-satellite wall tracks with per-sat hue and proxy footprints.
- Server-minted telecommand nonce (closes SEC-01 residual and MCC F9).
- OpenTelemetry traces + SLOs on `/metrics`; k6 nightly; CodeQL + secret scanning.
- Multi-tenant org scoping (`accountId` exists in tokens; `trimOwner` exists unused).

## 4. New additions

- `og:`/`twitter:` meta + static social image; `<meta name="color-scheme" content="dark">`.
- Shift-handover bundle (layout + journal + recording) as one artifact.
- Keyboard cheat-sheet overlay generated from `keymapFor`.
- Pass-LUT CSV/ICS export; SGP4/MODEL provenance badge using the dead `getTrackSource`.
- Loudness/visual alarm-tier policy per seat role.

## 5. Verification and testing strategy

Existing anchors that must not regress: web 351 suites / 5809 tests; server 88
suites / 912 tests; e2e `fdir.spec.ts` inject→alarm <500 ms; `mcc-keyboard`
WM journey; `groundTrackProjection.test.ts` station-meridian oracle;
`groundWallMath.test.ts` terminator/ring closure; `passLut.test.ts` degenerate rows.

Needed (each is a red-first gate for an issue above; status as of this cycle):

1. **Container boot smoke** on the image's real Node (would have caught F1-P0).
   PARTIAL — `aarIndexBootGuard.test.ts` pins driver-less degradation in a child
   process; a real `docker run` smoke still needs a Docker host.
2. **Playwright assertion on served CSP headers** from the nginx target (F2).
   PARTIAL — `nginxCspParity.test.ts` pins directive-level agreement at source;
   the served-header check needs the image built.
3. **`GET /api/aar` budget + indexed paging** negative test (F3). IN FLIGHT.
4. **CI server coverage step** (F4). IN FLIGHT.
5. **Follower-seat dashboard uplink** — mock gateway must see `sendTelecommand`
   (MCC F1). IN FLIGHT.
6. **Space-on-focused-button** activates the button, not replay (MCC F2). IN FLIGHT.
7. **Pre-countdown alarm honesty** (MCC F3).
8. **NaN-longitude track** renders nothing (GT-02). IN FLIGHT.
9. **Real ISS TLE → satellite.js cross-check** of `computeElevationDeg` ≤0.1°.
10. **App-level routing harness**: UTM entry lands on landing; banner transition;
    Escape arbitration (I1/I2/I3). IN FLIGHT.
11. **Reduced-motion act-2 label/action** test (I6). IN FLIGHT.
12. **Documented-hash grep**: every 16-hex hash cited in adoption docs must
    exist in the goldens (3D I1). **DONE** — `parityHashTruth.test.ts` (`27407bf0`).
13. **Restart-after-revoke** test (F7).

## 6. Beyond the brief

- **Two competing onboarding surfaces**: ColdEntryBanner and LandingView
  duplicate; I1/I2 are symptoms. Pick one front door (~1d decision).
- **Two antimeridian splitters** and **two horizon laws** coexist in ground-track
  code; consolidate to one of each.
- **Commit-claim drift**: `98b656f4` says every modal wears the cockpit palette;
  `AfterActionReviewModal` does not.
- **`health.json` predates ~100 commits**; any "gates green" claim traces to
  `1ba6032f`. Regenerate after F1.
- `src/models/twin/shared/` is untracked and appears in every `git status`;
  decide whether it ships or is ignored (untouched by this review).
- Repo hygiene: stale `gate_*.txt`, `d01_*.log`, `.fixfs.py` under `src/web/`.
