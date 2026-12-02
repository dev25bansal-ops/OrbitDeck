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
| F2 | `deploy/nginx.conf:75,105,123,250` vs `server.ts:239-256` | **H** | P1 | **FIXED** `308dbefb` — all eight policy copies carry the server host allowlist + unsafe-inline styles; nginxCspParity.test.ts pins directive agreement (red 3/4 -> green 4/4). |
| F3 | `server.ts:2864-2889`; `persistence.ts:291-313` | **H** | P1 | **FIXED** `4928c0a7` — index-served reads under a conservative proof (withdrawn on append), `stored_at DESC, rowid DESC` tie order, per-op `aarReadRateLimiter` 120/min. Red: file-deleted perf test passed no records. |
| F4 | `ci.yml` server job vs `vitest.config.ts` coverage floors | **M** | P2 | **FIXED** `4928c0a7` — CI server job runs the suite under `--coverage`. |
| F5 | `server.ts:2349` vs `auth.ts:258-261` | **L** | P3 | **FIXED** `9335feb7` — token mint re-derives the signing key inline instead of `signMissionToken()`; sign/verify drift risk. |
| F6 | `docs/continuous-build/health.json` | **M** | P2 | **FIXED** `1e7c1bd2` (first regen `8af424ad`) — regenerated from same-day evidence each wave; `--check` passes. |
| F7 | `auth.ts:263-285` | **L** | P2 | OPEN by design — JWT revocation is in-memory; a revoked jti is valid after restart for ≤90 min. |
| F8 | `persistence.ts:147,186,248-261` | **L** | P3 | SUSPECTED — index trims to 10k while the file compacts at 32 MB; needs a measured repro. |

### Ground track / passes (`utils/passLut.ts`, `utils/mccTrack.ts`, `components/mcc`, `components/console`)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| GT-01 | `passLut.ts:167-190`, `mccTrack.ts:132-133` | **M** | P1 | **FIXED** `a6c39a6e` — pass times quantized to the 2-min sample; LOS biases late ≤120 s. |
| GT-02 | `groundTrackPolyline.ts:148-156,106-113` | **M** | P1 | **FIXED** `b9aae3b5` — red: fabricated `50.0,39.5 …` polyline rendered onto `''; NaN longitude now draws nothing. |
| GT-03 | `GroundTrackWall.tsx:196-201` + callers | **M** | P1 | **FIXED** `b9aae3b5` — both callers pass `nowMs={state.timestamp}`; terminator phase-consistent in replay. |
| GT-04 | `PassLutTable.tsx:100-102,178-180` | **L** | P2 | **FIXED** `b9aae3b5` — 8ch track; 3720 s pass renders `01:02:00`. |
| GT-05 | `mccTrack.ts:104` | **M** | P2 | **FIXED** `b9aae3b5` — 0/NaN/Infinity/−95.2 period → no track; 95.2 control unchanged. |
| GT-06 | `OrbitGroundTrackMap.tsx:250,359`; `groundStations.ts:54-199` | **L** | P2 | **FIXED** `b9aae3b5` — optional `shortCode` on the runtime type; BLR1/PBL/HQBL/BIAK with name-split fallback. |
| GT-07 | `PassLutTable.tsx:195-200` | **L** | P2 | **FIXED** `b9aae3b5` — `trackAvailable` prop: NO PASSES IN WINDOW vs NO TRACK DATA vs neutral omitted. |
| GT-08 | `mccTrack.ts:161-168` | **L** | P3 | **FIXED** `d2c76b89` — DELETED with its type/constants; grep-proven zero production consumers. |
| GT-09 | `PassLutTable.tsx:60,73` | **L** | P3 | **FIXED** `d2c76b89` — prop and event DELETED; no caller passed them. |
| GT-10 | `OrbitGroundTrackMap.tsx:220-227,264-272` | **L** | P3 | SUSPECTED — footprint rings are fixed radii, not altitude/min-elevation derived. |
| GT-11 | `PassLutTable.tsx:52-60` + callers | **L** | P2 | **FIXED** `b9aae3b5` — both callers pass `nowMs={state.timestamp}`; instant re-status. |

### MCC console ergonomics (`components/mcc`, `components/console`, `replay`, `fdir`, `state`)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| F1 | `WorkspaceGrid.tsx:116`, `App.tsx:98`, `TelemetryDashboard.tsx:301` | **H** | P1 | **FIXED** `af4f9fd1` — dashboard uplinks route through `decideUplinkRoute` with the console's ACK/reject contract; red: follower seat `true:ACK` with 0 gateway sends. |
| F2 | `TelemetryReplayBar.tsx:120-152` | **H** | P1 | **FIXED** `b4259e93` — shared isEditableOrActivatable() guards the window handler; red: Space over a focused button had defaultPrevented=true. |
| F3 | `MasterAlarmPanel.tsx:153-154,415,496-504` | **M** | P2 | **FIXED** `fcc6a86e` — "NO DOWNLINK" is keyed to countdown state while the twin (and boot fault) run independently; pre-countdown crit alarm rings while the panel says the feed is unavailable. |
| F4 | `ConsoleLayout.tsx:96-118` vs `panelSampling.ts:98-127` | **M** | P2 | **FIXED** `fcc6a86e` — two byte-equivalent sampling folds; `recordingExtractor`/`sampleAt`/`setRecordingClock` have no production caller. |
| F5 | `trendRecorder.ts:36` | **M** | P2 | **FIXED** `fcc6a86e` — loaded recordings render on strips but trend windows show simulator data. |
| F6 | `WindowManagerShell.tsx:471-478` vs `windowUiMath.ts:255-262` | **L** | P3 | **FIXED** `b4259e93` — same predicate guards WM hotkeys; red: Ctrl+Alt+W closed the window under a focused select. |
| F7 | `TelemetryReplayBar.tsx:218-331`; `TelemetryDashboard.tsx:376-576`; `FDIRChecklistPanel.tsx:391-444`; `AlarmHistoryModal.tsx:135` | **L** | P2 | **FIXED** `b4259e93` — raw palette classes replaced by the mcc token ladder; fenced by mccPaletteContract.test.ts. |
| F8 | `MasterAlarmPanel.tsx:80,87,433`; `GoNoGoPoll.tsx:254,282`; `LaunchSequencer.tsx:83-84,357` | **L** | P3 | **FIXED** `b4259e93` — motion-reduce:animate-none on all 16 animate-pulse sites; enforced by mccReactHygiene scan. |
| F9 | `CommandConsole.tsx:330-339`; `commandConsoleLogic.ts:628-639` | **L** | P3 | SUSPECTED — any room error settles the in-flight uplink as GATEWAY REJ; needs server nonce correlation. |
| F10 | `FDIRChecklistPanel.tsx:159 vs 163` | **L** | P3 | **FIXED** `b4259e93` — completedAt reads elapsedRef.current, the same clock the AAR receives; red: expected +0 to be 4. |

Documented debt (not new): alarms never clear after recovery (`alarmLogic.ts:282-296`).

### Frontend / shell / modals (`src/web/src`, `App.tsx`, `components/landing`, `components/layout`)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| I1 | `viewRouting.ts:55-57`; `ColdEntryBanner.tsx:38-47` | **H** | P1 | **FIXED** `7359819f` — unknown queries land on landing; documented contract change in viewRouting.test.ts. |
| I2 | `App.tsx:294-321`; `ColdEntryBanner.tsx:92` | **H** | P1 | **FIXED** `7359819f` — shouldShowColdEntryBanner(): first console entry from the front door; deep links never. |
| I3 | `ColdEntryBanner.tsx:104-111`; `ModalLayer.tsx:61-72` | **H** | P1 | **FIXED** `7359819f` — banner Escape ignores overlays (isAnyModalOpen); red: localStorage written with pricing open. |
| I4 | `App.tsx:319`; `modalRegistry.tsx:467-474`; `AdoptionWorkspace.tsx:162-168` | **H** | P1 | **FIXED** `7359819f` — 'pilot' carries nav metadata; PilotReportModal now has a durable Tools-menu door. |
| I5 | `LandingView.tsx:264-277`; `landingMedia.ts:28-32` | **H** | P1 | **FIXED** `7359819f` — IntersectionObserver latch gates the act-2 source; red: `expected 1 to be +0` before intersection. |
| I6 | `LandingView.tsx:82-96,248-261` | **M** | P2 | **FIXED** `7359819f` — reduced-motion act-2 label/action follow actual playing state. |
| I7 | `MissionHeader.tsx:143-152` vs `212-213` | **M** | P2 | **FIXED** `7359819f` — 1 Hz clock interval gated on matchMedia(>=1536px) with a listener. |
| I8 | `AfterActionReviewModal.tsx:155-160,269` | **M** | P2 | **FIXED** `765c22c3` — converted to the cockpit palette; forbidden-class sweep pins it (red named 16 classes). |
| I9 | `FaultRehearsalPreview.tsx:157-177` | **M** | P3 | **FIXED** `849cdadc` — `role="tablist"` without arrow-key nav or `tabpanel`. |
| I10 | `App.tsx:197-207` | **L** | P3 | **FIXED** `849cdadc` — 5 s telemetry poll never pauses on `document.hidden`. |
| I11 | `modalStore.ts:78-79` | **L** | P3 | **FIXED** `7359819f` — used, not deleted: isAnyModalOpen() is the banner I3 gate. |
| I12 | `ModalChrome.tsx:48-53`; `ModalLayer.tsx:61-72` | **L** | P3 | **FIXED** `849cdadc` — Escape with Tools open closes both the menu and the top modal. |
| I13 | `MissionHeader.tsx:280` vs `281-294` | **L** | P3 | **FIXED** `765c22c3` — Tools trigger hidden on landing; console views unchanged. |

Clean areas: `modalFocusTrap.ts`, `Modal.tsx`, `markdown.tsx`, `PilotReport.tsx`,
`PricingModal.tsx` — no defects found.

### 3D twin (`src/web/src/sim`, `src/models/twin`, `components/3d`)

| ID | Sev | Pri | Status |
|---|---|---|---|
| I1 docs fiction — customer-facing adoption docs cite TS hash `369edbd5274d6fe2`, which exists nowhere; goldens hold `d9fc6b24cd4adac0` | **H** | P1 | **FIXED** `27407bf0` — docs and agent defs cite the goldens' hash; parityHashTruth.test.ts fences every 16-hex token against the goldens. |
| I2 triple state clone per physics tick | **M** | P2 | **FIXED** `adbacefe` — one copy/tick; tsHash d9fc6b24cd4adac0 identical before/after. |
| I4 checkpoint boundary continuity | **M** | P2 | **RULED OUT at current HEAD** — a restored checkpoint continues the identical 21-double trajectory for 100 steps A/B (zero divergence), alarms/fault registry survive; the standalone defect does not reproduce. Residual: the transport failover path (TwinCheckpointSeed -> restoreCheckpoint) needs the same A/B harness before the area closes — listed under verification. |
| I5 checkpoint versioning | **M** | P2 | **FIXED** `CHECKPOINT_VERSION` stamped in exportCheckpointShell; restoreCheckpoint throws a "checkpoint version" error on mismatch. Red: version absent + 999-version restore silently accepted. |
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

## 7. Regression re-review (2026-12-02) — defects introduced by this session 19 fixes

Three read-only scouts audited the whole session diff (98b656f4..1549c4cd).
Findings below were introduced or exposed BY this session19 own fixes; each is
pinned with a red-first test. Statuses:

| ID | Area | file:line | Sev | Status |
|---|---|---|---|---|
| R-F3-H2 | server | persistence.ts listAars scan path | H | **FIXED** `187f59ef` — verified is now a provable equality (index open AND row count == parseable count); a driver-less read no longer grants a proof over nothing |
| R-F3-H1 | server | persistence.ts verified grant | H | **FIXED** `187f59ef` — partial backfill (retention cap) fails the equality; history never disappears |
| R-F3-H3 | server | aarIndex.ts pageIndexedAars | M | **FIXED** `187f59ef` — offset now counts RAW rows first, owner filter on the window (file == index) |
| R-F3-M4 | server | aarIndex.ts trimIndexToCap | M | **FIXED** `6359987d` |
| R-F3-M5 | server | persistence.ts listAars offset | M | **FIXED** `187f59ef` (same change as H3) |
| R-F3-M6 | CI | ci.yml server job | M | **FIXED** `6359987d` |
| R-F3-L7 | server | aarIndex.ts comments | L | **FIXED** `6359987d` |
| R-ESC-1 | web | ColdEntryBanner + ModalLayer | M | **FIXED** `72a018bb` — ModalLayer preventDefaults on close; banner skips on defaultPrevented |
| R-ESC-2 | web | ColdEntryBanner vs Tools menu | M | **FIXED** `72a018bb` — same check, no second mechanism |
| R-ESC-3 | web | AlarmHistoryModal capture handler | M | **FIXED** `72a018bb` — defers to the registry when another modal is visible |
| R-HK-4 | web | isEditableOrActivatable | M | **FIXED** `4060c305` |
| R-HK-5 | web | MasterAlarmPanel / VoiceIOButton | L | **FIXED** `4060c305` |
| R-TR-1 | twin | trendRecorder + recordingStore | H | **FIXED** `72f4b9b4` — playhead drives the clock; red: expected 24 to be 24.5 |
| R-TR-2 | mcc | SubsystemStrip direct CHANNEL_EXTRACTORS | M | **FIXED** `72f4b9b4` — resolves through the panel seam; memo keys on recording+clock revisions |
| R-TR-3 | twin | TwinCheckpointSeed / reconstructCheckpoint | L | **FIXED** `72f4b9b4` — both producers stamp CHECKPOINT_VERSION |

Clean negative results (scout-judged, no action): poll-vs-clock divergence is
intended; no ?room= invite links exist (I1 routes only the documented
?profile= flow, (fixed `44daaddc`: ?profile= resolves to mcc)
with ?profile=); passLut fractional ms tolerated by every consumer; no
snap.state mutation outside sim/; mint delegation loses no registry.

## 8. Fresh sweeps (2026-12-02, HEAD 4060c305) — next-tier findings

Three read-only sweeps at the post-fix HEAD. New findings only (catalogued
items excluded); each cites file:line actually opened by the sweeping lead.

### Twin / physics sweep (r-twin-sweep2)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| T2-1 failover restores state but not the mission epoch — SGP4 track teleports ~76 deg, eclipse phase flips, marker slides off its own drawn track; silent | `twinTransport.ts:684-692,846-857`; `physicsEngine.ts:250,1841-1868` | **H** | P1 | **FIXED** `2f3ff432` |
| T2-2 restoreCheckpoint synthesizes 4 catalog recovery tails but scheduleRecoveryTailForFault defines 7 (+rw4 spin-up) — a checkpoint mid-tail restores FROZEN degraded telemetry (comms tx, bus V divided by, cell-1 sub-redline forever) | `physicsEngine.ts:1869-1897` vs `662-823` | **M** | P2 | **FIXED** `b6e9cfe9` |
| T2-3 healthPenaltyForFault charges the fault TYPE max, not the paid amount — clearing a warn-only fault drops health 85→50, clearAllFaults pins the floor; recovery reads as worse than the fault | `physicsEngine.ts:585,609-638,1622-1624`; `twinStore.ts:1115-1118` | **M** | P2 | **FIXED** `b6e9cfe9` |
| T2-4 groundPassPlanner null-run diagnostic can never fire (continue at 119-122 skips the check at 123) — "no passes" vs "no data" indistinguishable exactly where the block claims to fix it | `groundPassPlanner.ts:107-131` | L | P3 | **FIXED** `c5b19a4a` |
| T2-5 battery model contradicts itself: comment declares 4S1P (series sum voltage) while current math divides across parallel strings; V x I = 61 W vs loadDemand ~105 W | `physicsEngine.ts:61-71,499-517,1598-1610` | L | P3 | **FIXED** `c5b19a4a` |
| T2-6 eclipse declination derives doy from LOCAL calendar — pinned-epoch replay differs across machines west of UTC; knifes the beta edge, SoC-inclusive hash at risk | `physicsEngine.ts:1104-1112`; `sunGeometry.ts:60-69` | L | P3 | **FIXED** `c5b19a4a` |

Clean negatives (checked, no action): eclipse sqrt/acos guards; inclination-0
pass math; timer/listener teardown; Date.now() confinement; single-copy
snapshot aliasing; Set/Map iteration determinism within a run.
Beyond: no RW saturation model exists by construction; socketService
room-seed restore has zero production consumers; SET_ATTITUDE_MODE accepts
modes the loop does not model.

### Server / CI sweep (r-server-sweep2)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| S1-1 shipped compose stack persists nothing: image resolveRepoRoot falls back to '/', getDataDir()='/data' EACCES as USER node; the /repo/data volume is never read | `persistence.ts:66-93`; `docker-compose.yml:83-91`; `Dockerfile:77-100` | **H** | P1 | **FIXED** `f39b7e00` |
| S1-2 free trainee token freezes a room's evidence journal: join/leave churn (per-socket limiter reset on disconnect, unlimited identity mints) fills MAX_JOURNAL_EVENTS; later evidence silently dropped; journalReaders grows unpruned | `server.ts:3262-3266,3353,3765,3801,406,554` | **H** | P1 | **FIXED** `f39b7e00` |
| S1-3 journal is count-bounded not byte-bounded (16 KiB x 10k = ~160 MB per room heap; GET serialises it whole, unpaginated) | `server.ts:412,554,2742-2776` | M | P2 | **FIXED** `a95b10a3` |
| S1-4 telecommand_uplink parameters unbounded (values `z.unknown()`), broadcast room-wide despite the D-20 comment claiming rejection; host_command has the correct caps | `server.ts:956-969` vs `1105-1146`, relay `3493` | M | P2 | **FIXED** `f39b7e00` |
| S1-5 anonymous disk-I/O amplification: ESA_ADB index cache 32 vs ~76 channels, 378-510 MB scan per eviction, channel attacker-chosen | `routes/telemetry.ts:469,498-589,826-835` | M | P2 | **FIXED** `82f37739` |
| S1-6 public pack listing re-validates every stored pack per request (YAML parse per pack), count unbounded | `server.ts:3063-3125` | M | P2 | **FIXED** `a95b10a3` |
| S1-7 public pack listing can emit absolute server paths via `unreadable: err.message` | `persistence.ts:656`; `server.ts:3063` | L | P3 | **FIXED** `f39b7e00` |
| S1-8 commercial audit ledger returned unpaginated with whole-file parse per request | `routes/commercial.ts:484`; `commercial/accounts.ts:912-916` | L | P3 | **FIXED** `82f37739` |

Clean negatives: all 29 route registrations auth-checked; error handler allowlists;
body-size guards present except S1-4; docker restart policies/health deps correct.
Beyond: N2YO key in URL query (SUSPECTED, low); nginx no IPv6 listener (nit);
compose redis profile has no requirepass (demo-acceptable).

### Frontend sweep (r-fe-sweep2)

| ID | file:line | Sev | Pri | Status |
|---|---|---|---|---|
| N1 FMECA door opens the STUCK section (initialSlug reads ?section= on mount; adoption URL-sync never clears it) — landed via I4 but content behind it non-deterministic | `AdoptionWorkspace.tsx:54-67,76-100,110`; `modalRegistry.tsx:212-221` | **H** | P1 | **FIXED** `f823a827` |
| N2 adoption cross-section links render as PLAIN TEXT (SAFE_HREF allows only http(s)/#//-absolute; 48 bare-slug + 10 .md targets); the test pins resolution, never that an <a> renders | `markdown.tsx:17,57-71`; `adoptionProgramme.test.tsx:51-67` | **H** | P2 | **FIXED** `f823a827` |
| N3 banner hardcodes "seven fault models, ten scenarios" while LandingView computes from imports | `ColdEntryBanner.tsx:167-170` | M | P2 | **FIXED** `f823a827` |
| N4 ?section= never cleared by App URL-sync — limits register sticks across navigation (mechanism behind N1) | `App.tsx:319-333`; `AdoptionWorkspace.tsx:76-110` | M | P2 | **FIXED** `f823a827` |
| N5 preview shows fixed "Sample AAR score: 94/100 in 44 s" cast as sample-AAR output; real sampleAarRecord differs and carries baseline/step fields the preview omits | `FaultRehearsalPreview.tsx:64,85,106,379` | M | P2 | **FIXED** `e3b3a62c` |
| N6 landing board states "RS256 verifiable" unconditionally; default deployment has no RSA pair (export answers 501) | `LandingView.tsx:345`; `auth.ts:137`; `server.ts:2933-2946` | M | P3 | **FIXED** `80f9c296` |
| N7 "Purchase: Self-serve" but no checkout UI/endpoint exists; licensing-costs.md itself says no self-service upgrade | `PricingModal.tsx:280`; `commercial.ts:483` vs `:325-329` | M | P2 | **FIXED** `e3b3a62c` |
| N8 PASS chip labelled as duration though passDurationSeconds is REMAINING time (producer decrements); colour-only link status; animate-pulse lacks motion-reduce outside mcc/ | `MissionHeader.tsx:272,277-283` | M | P2 | **FIXED** `80f9c296` |
| N9 pilot report: 3 headline tiles computed from a 50-record page presented as full history; server `total` discarded; no retry on failure | `PilotReport.tsx:194-231`; `aarHistory.ts` | M | P3 | **FIXED** `e3b3a62c` |
| N10 BEGIN COUNTDOWN hint names a FLIGHT-desk-only control with no path guidance | `ColdEntryBanner.tsx:193-195`; `MccWorkspace.tsx:308-320` | L | P3 | **FIXED** `80f9c296` |
| N11 palette outliers: PilotReportModal overlay, ModalLayer Suspense fallback, WorkspaceGrid 3D fallback (scans fence components/mcc only) | `PilotReportModal.tsx:50`; `ModalLayer.tsx:86`; `WorkspaceGrid.tsx:225,247-250` | L | P3 | **FIXED** `80f9c296` |

Beyond: ModalNavButton/OpenNavButton/ToggleNavButton dead exports (nav.className tier
dead data); landing has no test pinning the RS256 claim against key presence;
MissionHeader fleet openModalId unpinned; adoption link test asserts the wrong half.

## 9. Decision-gated items (surface, do not guess)

Two findings cannot be fixed by a code sweep because the honest fix is a DEPLOYMENT
decision. They stay OPEN by design with their options spelled out:

| ID | What | Options | Owner |
|---|---|---|---|
| F7 | JWT revocation is in-memory; a revoked jti is valid again after any restart for the rest of its 90-minute life (auth.ts:263-285)) | (a) shared store (Redis profile already in compose, or Postgres) for the revocation registry; (b) persist revocations to the data volume alongside the AAR store; (c) restrict revocation to the signed-export path and document the restart window | needs the deployment choice |
| Worker boot | 8000 ms silent grace before main-thread failover () is deliberate; the observed live flake is this machine's known 3 MB-free RAM constraint (twinTransport.ts:55) | (a) keep as is (documented); (b) tighten the grace with a boot-progress ping from the worker so a hung-but-alive worker fails over sooner | needs a decision on the failure budget |

## 10. Second-tier backlog discovered after section 9

| ID | source | finding | Sev | Status |
|---|---|---|---|---|
| T2-B1 | twin sweep beyond-the-brief (VERIFIED at 3ca3b9cc) | SET_ATTITUDE_MODE ACKs SunPointing/TargetTracking while the control loop maps every unmodeled mode to the nadir-hold default — the mode string has no modeled effect | M | IN FLIGHT (attitude fixer) |
| T2-B2 | twin sweep beyond-the-brief | socketService.restoreCheckpoint (room-seed restore, socketService.ts:872) has zero production consumers — the reconnect-replay path is dormant and untested end-to-end | L | OPEN (needs a product decision: wire or delete) |
| T2-B3 | twin sweep beyond-the-brief | no reaction-wheel saturation model exists by construction (wheel speed only driven by tails; attitude decoupled) — absence, not wrong | L | OPEN (design gap, document in README limits if kept) |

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
