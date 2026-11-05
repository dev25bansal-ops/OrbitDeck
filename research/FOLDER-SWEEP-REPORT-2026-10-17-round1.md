# Folder Sweep — Consolidated Agent Report

**Date:** 2026-10-17 · **Method:** 10 agents (1 probe + 9 fleet), each with a distinct non-overlapping
folder scope; coordinator verified every applied edit against its cited source before acceptance.
**Edits accepted: 38 across 14 files · 1 agent edit rejected and reverted (fabricated source) ·
gates green.**

Conflict prevention: agents were scoped to disjoint file sets (folder → one agent), forbidden
from git operations, builds, and test suites, and forbidden from editing another agent's folder.
The coordinator ran the evidence gate and type-check after the sweep, not the agents.

---

## Per-folder results

### 1. Root (README, ISSUES_*, PRIORITY_*, COLLABORATION, FLEET_OPS, GRAND_FLEET, docker, deploy, data)
**Agent: root-audit · 11 files read · 7 edits applied (1 later reverted)**

Edits accepted:
- README: `MCC_FLEET.md` → `_archive/MCC_FLEET.md` (file moved; link now resolves); same fix for
  `COMPREHENSIVE_ANALYSIS_2026-09-17.md`; POWER_EPS citation corrected (see below)
- ISSUES_AND_REQUIRED_FIXES: ISS-08 "extraction not started" → "in progress" (progress log shows
  7 modules); ISS-19 summary row aligned with its own FIXED/High/P1 entry; ISS-09 title updated
  to "142→4→1" with the residual-warning detail appended
- PRIORITY_IMPLEMENTATION_PLAN: "~3.5 hours" → "~6 hours" (table sums 5.92 h)

**Rejected and reverted:** the agent changed README's "POWER_EPS 30 of 34 (0.882)" → "29 of 33
(0.879)", citing `mlTrainedModelsMetadata.json` as its source. Coordinator verification showed
that file contains **no recall figures** — the agent's cited source did not exist as claimed. The
real source is `docs/audits/models-folder-audit-2026-10-16.md` (MOD-05: "0.882 on POWER_EPS").
The README was restored to 30 of 34 (0.882) **and the mis-citation fixed**: the per-channel
validation tables live in the audit doc, not the metadata file. **This is the discipline the
house rules exist for — one fabrication was caught because every agent claim was verified
against its cited source before acceptance.**

Reported, not edited: server-coverage claim in README is stale (a gate now exists —
`src/server/vitest.config.ts:44-49`, floors 80/72/73/78); ax.md duplicated sentence fragment;
COLLABORATION Lane 3 contradicts its own header (RK4/J2); ISS-09 lint breakdown sums to 140.

### 2. docs/ (22 files, incl. the 3 in-scope LIVE_DOCS)
**Agent: docs-audit · 22 files read · 1 edit applied**

- Gate simulation: all three LIVE_DOCS pass `--facts`; zero broken links; version tables match
  package.json/lockfiles 100%
- Edit: salient-features.md:105 removed "RK4," from the not-yet-implemented list — the twin
  source (`orbitdeck_twin_model.h:149`, `.cpp:11-12`) shows RK4 is the implemented solver
- Reported: ARCHITECTURE_REDESIGN.md test counts stale (not a LIVE_DOC — updating would restate
  health.json numbers, correctly left alone); 4 audit-internal contradictions (shared-folder
  audit test counts, sim-audit file counts, unity-srd Phase-1 claim vs SRD-01 conclusion,
  C3D-02 closed-but-scheduled); infrastructure coverage "68/58" vs server "80/72/73/78"

### 3. OrbitDeckVault/20 Concept Note + 40 Build + map-of-content + Home/Index
**Agent: vault-build · 13 files read · 10 edits applied**

- Link fixes (all verified): MCC_FLEET.md → _archive/ (×6 sites); ISSUES_AND_FIXES.md →
  ISSUES_CATALOG_v4_2026-09-17.md (target self-declares superseded; v4's own "41 active IDs"
  used, the unverifiable "(45 issues)" dropped)
- Home/Index: "grand fleet wave 8 in flight" → pointer to the GRAND_FLEET board (board says
  "Wave 8: DONE"); "48KB" → "≈53KB" (measured 53,760 bytes)
- Reported: "Comprehensive System Analysis" is wholesale-stale (absolute C1 form, refuted C3
  "8–10 weeks", archived-telemetry framing, ~6 unverifiable numbers) — needs a supersession
  banner, an owner call; FOD Rulebook 0.55 A warning vs shared constant 0.6 A (possible
  single-sourcing gap)

### 4. OrbitDeckVault/50 Analysis + 90 Archive
**Agent: vault-analysis · 40 files read · 0 edits (all report-only)**

- 50 Analysis licence state is clean — Beyond the Brief §4 already carries the Oct 2026
  corrections; no other file restates a superseded licence claim
- **Two refuted claims found in 90 Archive (read-only):** `huggingface_scan.json:170,173`
  "Moirai weights… CC-BY-NC-4.0" and `opssat_datasets_scan.json:98,101` / `huggingface_scan.json:125,130`
  "ESA-ADB… CC BY 3.0 IGO, permits commercial reuse" — both refuted by the Oct 2026 audit.
  If ever cited, they must be superseded. (The archive's own gap note already flags
  "REST API returned license:null".)
- Reported: Redis contradiction (Beyond the Brief:47 "false" vs Strategic Opportunities:35
  read-through now exists); three stale "no .git anywhere" sites — all owner policy calls on
  dated snapshots, not unambiguous fixes

### 5. research/ (41 files)
**Agent: research-audit · all read · ~20 edits across 8 files, JSON-validated**

- GLOBAL_LANDSCAPE_REPORT: ~11 load-bearing corrections — downloads 11,131→12,314 + concept DOI
  10.5281/zenodo/12588358; "2,123 labeled fragments" removed (absent from the record); dead DOI
  s41597-024-03689-1 retired (only 10.1038/s41597-025-05035-3 live); CyberRTS row added;
  Nominal row rewritten to Zendir; Slingshot row updated for the SOIA rebrand; Moirai/Chronos/
  MOMENT/Lag-Llama/TimesFM licences annotated at both model lists; ESA-ADB no-licence + DMLR 2026
  citation; §3 gap statement narrowed. August content preserved with [OCT-2026 UPDATE] markers.
- claim_verdicts.json: same corrections + `update_2026_10_17` block with sources on C1
- Raw sweep JSONs (result_1, result_3, v2_result_7, v2_result_9): demonstrable errors fixed in
  place with [CORRECTION 2026-10-17] markers, originals preserved
- northamerica_scan.md: §4 Oct-2026 update appended (SOIA, CyberRTS, Zendir); Aug text preserved
- Reported: point-in-time download snapshots left as dated records; OPSSAT-AD "1,494/529/434"
  split never verified against the paper PDF; GIEC deadline still unverified

### 6. tools/ (29 files)
**Agent: tools-audit · all read · 1 edit · validators run green**

- Ran (read-only): `--self-test` OK; `--facts` 0 errors; root catalog 62/62 defs/refs; orphan
  guard fires correctly; `vacuityProbe.mjs` clean (31 files exist; flags 4 expect-less test
  bodies — a probe, not a gate)
- Edit: validate_issue_catalog.py docstring usage lines corrected (outputs/ → tools/; orphan
  description fixed); all three modes re-verified green after the edit
- Reported: one tautological test (`test_validate_issue_catalog_orphan.py:56-64` asserts its
  own expected string, never the real guard message); stale docstrings in
  `test_build_processed_nan.py`; hardcoded scratch path `D:/OrbitDeck/.tmp-srdmock` in
  srd-mock-host self-test; unverifiable "≈228 rawMirrorFrames" README claim
- generate_health.cjs/ensure_health_dir.cjs not executed (both shell to git / write files —
  sound by inspection)

### 7. src/server/ (modularization feasibility)
**Agent: server-audit · audit-only, 0 edits**

- **Premise correction:** ISS-08's "extraction not started" is out of date — `routes/telemetry.ts`
  and `routes/metrics.ts` are already extracted and mounted (server.ts:4183-4190), labelled
  "ISS-08 modularization step 2". The root agent's ISS-08 fix ("in progress") was therefore
  correct on the merits.
- Full structure map produced: 12 sections with line ranges; 6 proposed module seams in
  dependency order (auth → session-store → journal → domain modules → socket handlers → app
  assembly); hazards documented (~25 module-level mutable singletons, the ~60-key testSurface
  that every test reaches through, import-time side effects, journal↔session circular risk)
- vitest.config.ts enforces coverage: **lines 80 / branches 72 / functions 73 / statements 78**
- Test inventory: 73 test files across ~15 areas

### 8. src/web/ (app source)
**Agent: web-audit · audit-only, 0 edits**

- **Flaky-test root cause:** `twinStoreHooks.stability.test.tsx`'s 10.6 s is module-graph import
  contention under parallel load (the test body is pure synchronous assertions; timeout is
  already 20 s, so a budget increase is the wrong lever — the fix is import dedup / test
  isolation). `branchSimulator.test.ts`'s "eclipse cycle" test **no longer exists** — it was
  removed in the W59 colocated reorganization; the 31.5 s figure is unverifiable (no 2026 log
  exists; the current 22-test file only tests checkpoint replay)
- Vault-snapshot digests: 5/5 SHA-256 match, byte-verified
- Inventory: components/ 257 files (24 subfolders), state/ 23, sim/ 20, services/ 25, utils/ 25,
  data/ 19; `tests/unit/` is **empty** (tests colocated in W59) yet ~30 comments still point
  there (stale references listed); one future-dated comment ("audit 2026-10-31")

### 9. src/models + campaigns + scenarios + shared
**Agent: models-audit · audit-only, 0 edits**

- Inventory: ml/ (train_on_real_data.py + converter + 4 ONNX bundles + 5 pytest files),
  twin/ (C++ reference + verify harness), campaigns/ (pslv-c59), scenarios/ (4 archival packs),
  shared/ (12 single-sourced contracts)
- **MOD-01 appears closed in CI:** ci.yml:598-643 runs `pytest src/models/ml/ -v` (59 tests,
  matching the comment); deployed-ONNX parity and dataset-absent SKIP path also gated
- pslv-c59.yaml aar_baseline: self-report caveat **present** (basis: planning_estimate, survives
  the JSON compile)
- ADCS-RW-001.yaml:114 cites the version DOI 15108715 — factually correct but deviates from the
  repo's stated concept-DOI (12588358) convention; the concept DOI is cited nowhere in scope
- Reported: campaign "must mirror library" comment vs already-reconciled archival library
  (runtime copy out of scope → unverified); datasets/LICENSE_NOTE.md:25 stale reference

### 10. outputs/ + _archive/ + data/ + root scratch
**Agent: artifacts-audit · inventory-only, 0 edits**

- Footprints: outputs/ 36 MB (1,224 files; only 3 tracked — ISSUES_CATALOG_v4,
  git-integrity-check.txt, validate_issue_catalog.py; the rest ignored); _archive/ 1.2 MB
  (32 files; **17 tracked despite .gitignore:30** — stale tracking predating the rule);
  data/ 8 KB; root scratch ~2.86 MB (11 logs, all ignored)
- Misplaced: 115 .ts + 45 .tsx source backups parked in outputs/audit-2026-09-30/backup/;
  `outputs/validate_issue_catalog.py` is tracked but arguably belongs in tools/ (a copy of the
  tools/ script that the tools agent confirmed is the live one)

---

## Verification summary

| Check | Result |
|---|---|
| Coordinator spot-verification of every agent edit against its cited source | **38/38 sound; 1 caught fabrication, reverted + source corrected** |
| `python tools/validate_issue_catalog.py --facts` | **passed, 0 errors** |
| `python tools/validate_issue_catalog.py --self-test` | **OK** (planted stale numbers fail, fresh forms pass) |
| All edited JSON re-validated (5 files) | **valid** |
| Web `tsc -b` (previous session, after the citation fix) | **exit 0** |
| `VaultViewerModal.test.tsx` | **17/17** |
| Full web suite | 5,470 pass / 2 load-timeout flakes (both pass standalone — pre-existing) |

## Open items for the owner (not agent-adjudicable)

1. **GIEC 2026-12-25 deadline** — no external corroboration; needs applicant login at
   view.startuptn.in/XRDI. Gates the entire schedule.
2. "Comprehensive System Analysis" — wholesale stale; recommend a supersession banner naming
   Round 3 rather than deletion (it is dated evidence).
3. 90 Archive's two refuted licence JSONs — supersede-if-cited policy for a read-only archive.
4. `_archive/` stale-tracked files (17 tracked despite gitignore) — policy call, git operation
   required (coordinator-gated).
5. `outputs/validate_issue_catalog.py` tracked duplicate of the tools/ script.
6. Campaign-vs-library ADCS mirror comment (runtime copy out of scope).
7. FOD Rulebook 0.55 A vs shared constant 0.6 A — single-source or intentional tier split?
8. server.ts modularization — full plan delivered by the server agent; execution is a separate
   gated work package (gates must run sequentially).
