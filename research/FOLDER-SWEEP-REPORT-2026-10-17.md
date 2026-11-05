# Folder Sweep Report — 2026-10-17 (round 2: unity-srd-viewer, data, datasets, src)

Scope: `unity-srd-viewer/`, `data/`, `datasets/`, `src/` (all four subfolders).
Method: 7 agents launched concurrently, one per disjoint scope, forbidden from each other's
folders, git, builds, and tests. Coordinator ran all gates sequentially afterwards and
verified every applied edit against its cited source.

**Verdict: 9 edits applied and verified · 2 prior-audit finding sets disproved · 1 blocker (disk)**

*(Round 1 of this sweep — root/docs/vault/research/tools, 10 agents, 38 accepted edits — is preserved at `FOLDER-SWEEP-REPORT-2026-10-17-round1.md`. This file now covers round 2: unity-srd-viewer, data, datasets, src.)*

---

## 1 · `unity-srd-viewer/` — Assets (337), ProjectSettings (27), Packages (2)

**Read:** 13 OrbitDeck-owned C# scripts (4,681 lines) + 53 vendored Sony plugin scripts.
`Library/` (50,935 Unity cache files) correctly excluded from scope.

**Outcome — 0 edits applied (blocked, see below).** The viewer is **not dead weight**: it is
protocol-locked via `tools/srd-protocol-check` + `tools/srd-mock-host` and CI-gated by
`.github/workflows/srd-protocol.yml` (path-triggered on `unity-srd-viewer/**`). No `src/web`
or `src/server` code imports it directly; Unity compile/SDK is manual-only by design.

**Issues found:**
- **BLOCKER — C: drive at 100% (3.5 GB free of 509 GB).** The editor tool's backup step failed
  with ENOSPC, so all 5 planned comment fixes were **not applied**. D: is at 96% (12 GB free).
  This will also degrade any build until resolved.
- Hardcoded absolute paths: `Editor/SrdBuild.cs:29` (`D:/OrbitDeck/tmp-unity/build/…`, also header :5); log strings at `Editor/GlbImport/SatelliteGlbImporter.cs:121`, `Scripts/OrbitDeck/Editor/SrdProjectSetup.cs:60`.
- `SrdSceneBuilder.cs:6-10` claims the project ships "NO scene and NO URP pipeline asset" — false; `Assets/Scenes/Main.unity` + `Assets/URP/*.asset` exist and GUID references resolve.
- `SrdSceneBuilder.cs:34` says "URP 17.0.4"; body and `Packages/manifest.json` say 17.6.
- `SrdConnection.cs:53-54` comment says reconnect caps at "5000 ms"; code caps at 30000 (`:114`). Web `socketService.ts:459-460` confirms 5000 — deliberate deviation, needs an intent decision.
- `SrdViewerBootstrap.cs:118` cites web class `OrbitMotionRig` — doesn't exist; real symbol is `orbitRadiusUnits` in `src/web/src/components/3d/earthFrameMath.ts`.
- Obsolete API: `PlayerSettings.SetScriptingBackend` (CS0618) at `SrdProjectSetup.cs:28`, `SrdSceneBuilder.cs:277`.
- Default room `"room-1"` fails server-side unless an instructor created it (`server.ts:3549-3550`).

**Verified consistent:** W104 node/material lists vs `gltfPipeline.test.ts:169-182`; tuning constants vs `tuning.ts`; `mirror_state` shape vs `server.ts:3934`; ProjectSettings Mono + activeInputHandler=2.

---

## 2 · `data/` — 1 file + 1 empty dir

**Read:** both entries. **Outcome: 0 edits needed — clean.**

`federated-global.json` is a **persisted federated-learning global model** (FedAvg
feature-normalization priors), not a satellite catalogue. Schema: `version: 5264` +
`subsystems` keyed by `adcs`/`eps`/`thermal`/`sensor_solar`, each `{featureMeans[6], featureScales[6], samples}`.
Slot order is the wire contract (`server.ts:2104`: `rw1_amps, rw2_amps, rw2_temp_C, bus_V, soc_pct, pressure_bar`).

**Schema-vs-consumer: exact match, no bug.** All entries pass hydration guards
(`persistence.ts:613-629`; 6-length arrays, finite, W61-CARRY order check at `server.ts:2187-2194`).
Consumers: `persistence.ts:599-629`, `server.ts:2132-2215` + `:2302`, four test files,
`tools/build_processed.py:12,430` (audit-only).

`scenario-packs/` is a **write target, not dead weight** — server writes/list/deletes there
(`persistence.ts:302,330-331,379,427,458-468,585`); `tools/build_processed.py:371-372`: "empty
is the correct steady state". **Both paths are gitignored and untracked** (`.gitignore:21-26`,
anchored `/data/`) — correct for a learned-weights store.

---

## 3 · `datasets/` — 38.77 GB across 6 raw dirs + 8 processed artifacts

**Read:** LICENSE_NOTE.md, provenance.yaml, all raw/ and processed/ contents.
**Outcome: 6 licence edits applied and verified.**

| # | File | Was | Now (verified) |
|---|---|---|---|
| 1 | LICENSE_NOTE.md:10 | DOI `12588359` | concept DOI `12588358` |
| 2 | LICENSE_NOTE.md:13-15 | ESA-ADB "CC BY 3.0 IGO" | **no licence declared** — "publicly available research benchmark", never "open data" |
| 3 | LICENSE_NOTE.md:19-22 | Moirai "CC-BY-NC-4.0" | **research-use-only, NO licence grant at all** |
| 4 | LICENSE_NOTE.md:19-22 | TimesFM lumped as "Apache-2.0/MIT OK" | ≤2.5 Apache-2.0; **3.0 weights custom non-commercial** (commercial needs Google Cloud) |
| 5 | LICENSE_NOTE.md:24 | stale pitch link | corrected |
| 6 | provenance.yaml:22-23 | esa-adb "CC BY 3.0 IGO" | "none declared (publicly available research benchmark; do not describe as open data)" |

Items 2 and 3 were **diligence failures** — the repo asserted permissive licences that do not exist.

**Footprint:** raw/esa_adb 1,184 files / 38.19 GB · telemanom_full 432 / 360.7 MB ·
opssat_ad_full 6 / 19.5 MB · opssat_segments.csv 1 / 19.0 MB (byte-identical duplicate,
`provenance.yaml:29` marks it safe to delete) · nasa_telemanom_labeled 1 / 3.9 KB ·
telemanom_parquet 14 / 834 KB · empty `telemanom/` · processed 8 / 38.9 KB. **Total ≈ 38.77 GB.**

**New finding:** `raw/opssat_ad_full/LICENSE:1` claims **MIT (KP Labs)** while the Zenodo record
is **CC BY 4.0** — unresolved conflict, coordinator decision.

**Provenance coverage gaps:** `raw/telemanom_parquet/` (14 files) absent from provenance.yaml;
`processed/` absent (arguably derived, not source). Empty `raw/telemanom/`.

**UNVERIFIED (flagged, not guessed):** Telemanom *data* licence (code Apache-2.0 confirmed);
Granite-TTM R2 licence (removed from the "OK" assertion); OPS-SAT imagery (Kelvins CC BY-NC-SA
4.0 vs Zenodo CC BY 4.0 — unresolved, not shipped).

> **Note:** the entire `datasets/` tree is **untracked by git** (`git ls-files datasets/` is
> empty). The licence corrections above are therefore unversioned.

---

## 4 · `src/server/` — 158 files

**Read:** server.ts (4,457 lines) + all modules + 73 test files. **Outcome: 0 edits applied.**

**All three "authorized" findings from the prior audit were disproved — nothing to fix:**
- `isISOCode()` ×3 — **does not exist** anywhere in `src/server/src/`. (Case-insensitive "ISO" grep returns only `toISOString()` call sites.)
- `Server as WS` from "ws" at server.ts:42 — **no such import**; line 42 is a comment, line 18 is `import { Server } from 'socket.io'` (used at `:1276`).
- `join` in metrics.ts:7 — **`src/server/src/metrics.ts` does not exist**; the real module is `routes/metrics.ts`, whose imports contain no `join`.
- `auth: null` in the io() config — **no such key.** Handshake auth is enforced via `io.use(...)` middleware at `server.ts:3483-3512` (JWT verify, revoked-jti fail-closed, guest only when `ALLOW_GUEST=true`, hard-blocked in production at `:91-93`). No gap.

**Actual state:** `paths.ts` is already an extracted seam (`SERVER_PKG_DIR` walk-up resolver);
routes/ and streams/ module extraction exists. **Modularization not begun** — remains an open item.

**Other findings (report-only):** 3 dead declaration-only exports (`SocketAuth` server.ts:394;
`KpHeaderRow`/`KpRow` spaceWeatherParser.ts:26-27). Zero real TODO/FIXME markers (the one grep
hit, "TRAINEE-XXXX" at server.ts:2745, is a literal guest-ID example). No hardcoded paths.
Sampled comments (SRV-M5/M7, S-02, W59/ISS-13) accurately describe their code.

---

## 5 · `src/web/` — 763 files

**Read:** all source. **Outcome: 0 agent edits** — every "authorized" finding from the prior
audit was disproved (none of the target strings exist anywhere in the tree):
`icc_thermistor.csv` · `document-controller.js` · `MCC_FLEET.md` without `_archive/` ·
`train_moment.py` · "HTC ≤15s" · `fullscreenEndProbe`. The cited paths were also wrong
(`stores/twinStore.ts` → actual `state/twinStore.ts`; `docs/simulation/` doesn't exist).

**Agent-found issues (accepted as real, N1 partly wrong):**
- **N4 CONFIRMED:** `CampaignRunner.tsx:267` comment cites `satellite.ts:285`; `AARRecord` is at `types/satellite.ts:328`. → **fixed by coordinator.**
- **N1 PARTLY WRONG:** the agent claimed `scenarios/adcs/` doesn't exist — it does (`ADCS-RW-001.yaml`, `ADCS-ST-003.yaml`). But the docstring was still stale in a different way: `CampaignRunner.tsx:33` chains the **runtime packs in `scenarios/library/*.yaml`**, not `scenarios/adcs/`, and still said "PSLV-C59 **Proba-3**" (the YAML title was corrected to "ISRO IMS-1 MicroSat" on 2026-09-21). → **both fixed by coordinator.**
- **N2/N3 (report-only):** `missionClockFormat.ts:37,46` census items cite line numbers that have drifted (`CampaignRunner.tsx:64` is now inside a comment; `physicsEngine.ts:744` → actual `sim/physicsEngine.ts:1051`).

Clean: zero TODO/FIXME/XXX/HACK in `src/web/src`; `campaignYamlParity.test.ts` and
`copy-vault-docs.mjs` references resolve; vault-snapshot digests 5/5.

**Coordinator edits applied to this folder** (settled house conventions, verified):
- `CampaignRunner.tsx:32-34` — docstring: "Proba-3" → "ISRO IMS-1 MicroSat"; `scenarios/adcs/*.yaml` → `scenarios/library/*.yaml`.
- `CampaignRunner.tsx:267` — `satellite.ts:285` → `satellite.ts:328`.
- Concept-DOI convention (`10.5281/zenodo.12588358`) applied to in-product strings: `VaultViewerModal.tsx:230`, `RealDataStreamingModal.tsx` ×3, `liveTelemetryService.ts:542`.
- `VaultViewerModal.tsx:230` — download count `11,131` (2026-08-26) → `12,314` (2026-10-16, October evidence audit). This fixed a **card-vs-source inconsistency**: `Data Assets.md:34` already carried 12,314 while the card still showed 11,131.
- `VaultViewerModal.test.tsx:342-353` — the M-11 test pinned the card to the older 11,131 and rejected ~11,000. Updated to pin 12,314 and reject both superseded figures, preserving the test's intent (card agrees with the shipped raw source).

---

## 6 · `src/models/` — twin (C++, 7 files) + ml (Python)

**Read:** both subfolders. **Outcome: 2 edits applied** (both header-comment corrections).

**Prior-audit findings disproved — none of these files exist:** `loss.py` (= push_ml.py) ·
`prefetch_ms.py` · `push_provenance.py` · `lib/experiment_tracker.py` · `ml/report_eval.py` ·
`ml/run_ml_gate.py`. The claimed "MOD-01 duplicate reporting implementations" does not exist;
**MOD-01 in this repo is the ML unit-test suite**, which is **healthy and CI-wired**
(`ci.yml:598-626`, job `ml-parity`, `python -m pytest src/models/ml/ -v`; 59 test functions
across 5 files). Recommendation recorded: close the three prior findings as INVALID.

**Inventory:** `train_on_real_data.py` (758 ln — 4 IsolationForest detectors, Telemanom + OPS-SAT,
joblib/ONNX export, MLF-1 root anchoring, K7-25 NaN guards, D-07 label validation, eval-only
mode, ONNX sync) · `convert_esaadb.py` (361 ln — ESA-ADB zip→CSV, pickle refusal C5, K7-22/K7-24
fixes) · `mlMetadataHonesty.ts` (honesty layer, 180-day freshness budget, fail-closed) ·
5 test files (1,185 ln — defect-audit regression tests, docstrings correctly describe
*historical* defects) · 4 `.joblib` + 4 `.onnx` artifacts.
`twin/`: `orbitdeck_twin_model.h` (230) + `.cpp` (344) · `verify_twin.cpp` (616) · README (236) ·
CMakeLists (83) · `parity_golden.txt` (74) + `_ts.txt` (6).

**Edits applied (comment-only, verified):**
1. `orbitdeck_twin_model.h:122` — "one 100 Hz Euler step" → mixed-integrator description (RK4 SoC ODE, Euler cell thermal, analytic orbit/attitude — contradicted `.cpp:11-13/91-94`, header:149, README:225).
2. `orbitdeck_twin_model.h:176-188` — stale W59 J2-removed note → supersession note: J2 nodal precession **is now implemented** (TWN-3 item 2, `.cpp:98-107`; SSO RAAN advances 0.9856 deg/day, added to ground-track longitude drift in Step() §1).

**C++ observations:** verify_twin's 51 CHECKs (5+11+4+3+17+9+2) match README:95-99; hand-derived
pins (2.970350 A, 71.6065 °C, 2210 RPM) arithmetic-verified. **G6 parity gate RED by design**
(TS `d9fc6b24cd4adac0` vs C++ `8834ee2acbb4375e`) — untouched as instructed. Toolchain claims
consistent (GCC 16.2.0 / clang 22.1.5 "MATCHES"). Minor: `verify_twin.cpp:185-189` slightly
overstates — the SoC pin's integrand is zero, so Euler would pin identically; wording tweak only.

---

## 7 · `src/campaigns/` + `src/scenarios/` + `src/shared/` — 22 files

**Read:** all YAML + shared contracts. **Outcome: 1 edit applied.**

**Edits applied:** `src/scenarios/adcs/ADCS-RW-001.yaml:114` — DOI `10.5281/zenodo.15108715`
→ concept DOI `10.5281/zenodo.12588358` with an explanatory comment. Convention confirmed in
`Codebase Map — Doc Accuracy Register.md:72` ("SETTLED (2026-10-16)… cite the concept DOI") and
`Data Assets.md:34`. *Note: the edit was at line 114, not ~84 as the prior audit stated.*

**Prior-audit findings disproved:**
- **PSLV-C59 contradiction — already fixed** on 2026-09-21: title is now "PSLV-C59 ISRO IMS-1
  MicroSat — 12-Hour LEOP Rehearsal" with `spacecraft: isro-ims1-01` and a correction note at
  `:4-7`. `campaign_id` keeps the legacy `proba3` token, pinned by `campaignYamlParity.test.ts`.
- **`aar_baseline` rendered as fact — resolved-in-code:** `basis: planning_estimate` rides into
  `seniorBaselineComparison` (`campaignOrchestrator.ts:1256`) and the UI labels it via
  `baselineQualifier` (`aarEvaluatorObservations.ts:50-52`; `AfterActionReviewModal.tsx:194,219`).
- **`IS1-DOCK.yaml:217` — the file does not exist** anywhere. UNVERIFIED, likely deleted.

**Two scenario trees (important distinction the prior audit missed):**
- `src/scenarios/{adcs,eps,propulsion}/` — **archival** flight-data packs; **no loader reads them** (each header says so).
- `src/web/src/scenarios/library/` — **runtime** packs (01_ADCS-RW-001, 02_EPS-BAT-002, 03_ADCS-ST-003, 04_PROP-VALVE-004) that actually load.

**Shared-contract mismatches (report-only):**
1. **ST-003 drift (documented, not silent):** archival `ADCS-ST-003.yaml:85` keeps permanently-unevaluable "Attitude errors bounded < 0.02 deg" + ">14 tracked stars"; the runtime pack replaced that criterion (body rates < 0.005°/s, ST-1 >3-star). `src/scenarios/README.md:25-30` declares the gap.
2. **PROP-004 drift:** runtime pack carries two criteria (incl. "back inside nominal envelope [14.0, 18.0] Bar"); `pslv-c59.yaml` SCN-PROP-04 keeps one — but `K7-19` comments (`yaml:65-68,121-124`) cite removals already executed. Stale comments.
3. **Campaign criteria are inert:** the orchestrator validates them as strings only (`campaignOrchestrator.ts:528-534`), never evaluates; campaign AAR omits `successAssessment` (`:1222-1264`). Documentation/parity impact only, no grading effect.

**Stray files at `src/` root:** `vitest-c08.log` (19,833 B — **gitignored**, untracked) and
`vitest_web_out.txt` (35,136 B — **NOT gitignored, tracked and committed clean**). A 35 KB
test-output dump committed to the repo; recommend deleting + ignoring.

---

## Gates run (coordinator, sequential)

| Gate | Result |
|---|---|
| web `tsc -b` | **exit 0** |
| web vitest — touched components (campaign, vault, live, liveTelemetryService) | **79/79 pass** |
| web vitest — `src/scenarios` | **124/124 pass** |
| `validate_issue_catalog.py --facts` | **"Doc facts OK: every scanned numeric claim matches health.json"** |
| full web vitest suite | **306 files / 5,472 passed, 1 skipped, 0 failed** (2m 7s) — the two previously-flaky timeout tests (`twinStoreHooks.stability`, `branchSimulator`) passed clean this run |

No server gates were required — the server agent applied **zero** edits. No C++ gate exists in
CI (Unity/C++ builds are manual by design).

---

## Coordinator decisions needed

1. **Free C: drive space (3.5 GB free, 100% used).** Blocks the 5 pending Unity comment fixes and will degrade builds. Highest-priority infrastructure item.
2. **Unity reconnect-cap intent:** keep the deliberate 30 s cap (SB-02) or mirror the web's 5 s? Then apply the 5 blocked comment fixes + `SrdBuild.cs:4` `-executeMethod` fix.
3. **`raw/opssat_ad_full/LICENSE` MIT (KP Labs) vs Zenodo CC BY 4.0** — resolve before any commercial ship.
4. **Telemanom data licence** — ship in a commercial product, or reference-only?
5. **Delete `opssat_segments.csv` duplicate** (19 MB) + empty `raw/telemanom/`; add a provenance entry for `telemanom_parquet/`.
6. **`vitest_web_out.txt`** — remove from git tracking + ignore (35 KB committed test dump).
7. **Remaining version-DOI references** (test fixtures, vault-snapshot, and out-of-scope files `LICENSE:29`, `README.md:310`, `docs/open-source-licenses.md:67`, `OrbitDeckVault/40 Build/…:45`) — batch to the concept DOI for consistency.
8. **ST-003 / PROP-004 criterion alignment** — align archival packs to the runtime packs, or leave as documented display-grade?
9. **`datasets/` untracked** — the 38.77 GB is intentionally unversioned, but `LICENSE_NOTE.md` and `provenance.yaml` (the licence evidence) should probably be tracked.

## Note on the prior sweep's audit findings

Four agents in this round **independently disproved** the specific findings reported by the
prior sweep's audit-only agents: `isISOCode` ×3, the `ws`/`join` imports, `metrics.ts`,
`auth: null`, `icc_thermistor.csv`, `document-controller.js`, `train_moment.py`, "HTC ≤15s",
`fullscreenEndProbe`, `loss.py`/`push_ml.py`, `prefetch_ms.py`, `push_provenance.py`, the MOD-01
duplicate reporting, `IS1-DOCK.yaml`, and the PSLV-C59 contradiction (already fixed 2026-09-21).
Spot-checked directly by the coordinator: zero matches. The prior sweep's *applied edits* were
verified and stand; its *reported audit findings* were not independently checked at the time and
should now be treated as unreliable where they concern `src/server`, `src/web`, and `src/models`.
The one prior finding that did reproduce — the ADCS-RW-001 DOI — is now fixed.
