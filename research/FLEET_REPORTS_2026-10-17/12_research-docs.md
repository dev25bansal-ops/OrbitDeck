# Fleet Agent Report — research-docs (2026-10-17)

**Agent:** research-docs (round-2 fleet)
**Scope:** `research/` (all files incl. `giec-evidence-audit/` and JSONs; **not** `FLEET_REPORTS_2026-10-17/`, **not** the frozen `RESEARCH_SWEEP_2026-10-17.md`) + `docs/` (incl. `docs/audits/`, `docs/continuous-build/`).
**Method:** deterministic-signal-first. Gates were run and their exact output captured; every claim cites file:line or command output. Web re-check of the GIEC deadline was cheap (2 fetches) and is reported. No files outside scope were touched; no git add/commit/push; no ONNX/GLB regenerated.

## Edits applied (all in-scope, unambiguous, gate-covered)

1. `research/README.md` — added index entries for the 2026-10-17 sweep artifacts (`RESEARCH_SWEEP_2026-10-17.md`, `FOLDER-SWEEP-REPORT-2026-10-17-round1.md`, `FOLDER-SWEEP-REPORT-2026-10-17.md`, `ENGINEERING-ASSESSMENT-2026-10-17.md`, `FLEET_REPORTS_2026-10-17/`) and a flag for the two malformed `giec-evidence-audit/results/` JSON files. Before: line 12 ended at "…do not edit it." After: the new "2026-10-17 sweep artifacts (index)" block (see diff in §2 note).
2. `docs/audits/sim-folder-audit-2026-10-15.md` — added a cross-reference note after the PART-5 coverage line (stale "9 files" header vs "12 files" line; "140 tests" vs current 5,462). Original figures preserved.
3. `docs/audits/shared-folder-audit-2026-10-15.md` — added a cross-reference note after the "Total shared-contract tests" line (275/50 test figures are 2026-10-15 snapshots; server now collects ~73 files). Original figures preserved.
4. `docs/audits/components-3d-folder-audit-2026-10-15.md` — added a cross-reference note on the Phase-2 row (contradicts C3D-02's own CLOSED/NOT-REACHABLE conclusion). Original row preserved.
5. `docs/audits/unity-srd-viewer-audit-2026-10-16.md` — added a cross-reference note on the Phase-1 row ("Independent dual-wing articulation" overstates SRD-01's actual fallback-only fix). Original row preserved.

All four audit notes are **notes, not rewrites** (per round-1 instruction). The README index addition was an in-scope, unambiguous gap fix.

## Gates run (exact output)

| Gate | Command | Result |
|---|---|---|
| Issue-catalog self-test | `python tools/validate_issue_catalog.py --self-test` | `FACT-CHECKER SELF-TEST OK: planted stale numbers fail, fresh/link/policy/history forms pass.` |
| Issue-catalog facts | `python tools/validate_issue_catalog.py --facts` | `Doc facts OK: every scanned numeric claim matches health.json.` (`errors: []`, `passed: true`) |
| research JSON parse | `python -I .tmp-research-docs/check_research_json.py` | `TOTAL: 33 json files \| parse OK: 31 \| FAIL: 2` (2 = the read-only-provenance files, see WEB-I1) |
| health.json freshness | `node tools/generate_health.cjs --check` | exit 1: `health.json --check FAILED: no web coverage evidence in this run` (pre-existing local limitation, see WEB-I3) |
| health.json vs package.json | manual cross-check | version tables match 100% (see §6) |

The first two gates were re-run **after** the edits and stayed green. The JSON gate's 2 failures are pre-existing and in the read-only zone (flagged, not edited). The `--check` failure was present **before** any edit and is a gate-design/local-evidence condition, not something my edits caused.

---

# (2) ISSUES & REQUIRED FIXES

## WEB-I1 · Two `giec-evidence-audit/results/*.json` files are malformed (untracked provenance, read-only)
- **Description:** `ESA-ADB_licence.json` line 20 has an unquoted number (`"missions": 3 (2 benchmarked: …)` — the trailing parenthetical is outside the string, so the value is `3` followed by junk). `NITE-STAR_task_orders.json` line 8 (col 252) has **unescaped ASCII double-quotes inside the Chinese `quoted_evidence` string** (quote positions [2,18,21,250,284,298,301,631] — 8 where a single `"k":"v"` pair needs 4). Both fail strict `json.loads`.
- **Repro / deterministic signal:** `python -I .tmp-research-docs/check_research_json.py` → `FAIL research/giec-evidence-audit/results/ESA-ADB_licence.json: JSON error line 20 col 19` and `…NITE-STAR_task_orders.json: JSON error line 8 col 252`.
- **Expected:** all 33 `research/**/*.json` parse. **Actual:** 31/33.
- **Severity:** Medium · **Priority:** P2.
- **Location:** `research/giec-evidence-audit/results/ESA-ADB_licence.json:20`; `…/NITE-STAR_task_orders.json:8`.
- **Evidence:** V (observed parse run).
- **Business impact:** The audit's own FINDINGS treat these as the commercial-use gate (ESA-ADB) and the NITE-STAR negative. A malformed JSON in the provenance layer means any tooling that globs `research/**/*.json` (a license-triage scanner, a claim-verifier, a future catalog gate) will crash or silently skip these two — the two items most likely to be re-checked at submission time.
- **Why not fixed:** `research/README.md:12` declares `giec-evidence-audit/` **read-only provenance — do not edit it**, and `git ls-files research/giec-evidence-audit/` = 0 (the dir is untracked). Editing untracked provenance outside the documented correction protocol (`[CORRECTION …]` in tracked raw files) is an owner call. The correct fix (escape the inner quotes / quote the number) is unambiguous but gated by the read-only rule.
- **Effort:** <0.5 h (mechanical) once owner lifts the read-only hold. **Dependencies:** owner decision. **Timeline:** before next GIEC submission re-verification.

## WEB-I2 · GIEC 2026-12-25 deadline still unverified — **stays owner-gated** (round-1 open item, re-checked)
- **Description:** Round-1 left this open. I re-checked the web (cheap: 2 fetches).
- **Deterministic signal:** `view.startuptn.in/XRDI` returns **302 → a shared Google Doc** (`docs.google.com/document/d/1y-…`), and that Doc shows only the title "XR Innovation Challenge 26" + a "Sign in" link — **no deadlines, no Level-2 doc set, no criteria**. So the guideline page is *no longer a hard redirect wall* (progress from the 2026-10-16 audit's "requires applicant sign-in") but still **requires sign-in to read the body**. No external corroboration of "2026-12-25" exists; only the EOI deadline 2026-07-31 (passed) is confirmed.
- **Expected vs actual:** the repo's hardest deadline still has no external source. **Confirms round-1: this remains owner-gated** — it needs the applicant login at `view.startuptn.in/XRDI` (or direct StartupTN contact). No amount of public fetching settles it.
- **Severity:** Critical (gates the whole P0/P1/P2 sequencing) · **Priority:** P0 (but **not agent-actionable** — owner-only).
- **Location:** `research/giec-evidence-audit/results/StartupTN_XR_challenge.json:32-35`; `FINDINGS-2026-10-16.md:78-82,113-114`.
- **Evidence:** V (the redirect + sign-in fetch, 2026-10-17). **Business impact:** if 2026-12-25 is wrong, the entire schedule in Beyond the Brief §8 is misaligned. **Effort:** owner time to log in. **Dependencies:** applicant access. **Timeline:** blocking — resolve before further planning.

## WEB-I3 · `health.json --check` is unsatisfiable locally (no committed coverage evidence) — pre-existing, not forced green
- **Description:** `node tools/generate_health.cjs --check` exits 1 with `no web coverage evidence in this run` because neither `src/web/coverage/coverage-summary.json` nor `outputs/health/web-coverage-summary.json` exists in this tree, so `generated.web.coverage.linesPct=null`. The committed `health.json` (ts 2026-10-16) also has `coverage: {linesPct:null, branchesPct:null, source:null}` — i.e. it was last regenerated **without** running `test:coverage`. The K7-14 logic in the generator deliberately makes `--check` fail when coverage evidence is absent (so a green file can never claim a floor that was never measured).
- **Repro:** `node tools/generate_health.cjs --check` → exit 1 (exact text above).
- **Expected vs actual:** the CI health-report gate expects a committed health.json whose coverage fields are populated; the committed one has nulls, so a local `--check` cannot pass until someone runs `npm run test:coverage` (web) and regenerates.
- **Severity:** Medium · **Priority:** P2.
- **Location:** `tools/generate_health.cjs:330-343` (the `--check` early-exit); `docs/continuous-build/health.json` (`web.coverage` nulls).
- **Evidence:** V (observed run). **Note:** this is a gate-design + missing-artifact condition, **present before my edits**, and out of scope to fix (running `test:coverage` is a web-suite run, not a research/docs task, and regenerating health.json is a fleet/lead gate action). Recorded verbatim per house rules; **not forced green.**
- **Business impact:** the freshness gate is red on any clean checkout until coverage is regenerated — the same class of "gate unsatisfiable on a clean checkout" the W68 comment already documents for `e2e.lastLocalRun`. **Effort:** owner/lead ~0.5 h (run coverage + regenerate). **Dependencies:** web `test:coverage` run. **Timeline:** next health regeneration.

## WEB-I4 · `docs/audits` stale test/file counts (4 known contradictions) — cross-referenced, not rewritten
- **Description:** The audits restate measured counts that have since grown: sim-folder header "9 files, ~4,600 LOC" vs its own PART-5 "12 files"; "140 tests"/"5,407 tests" vs current 5,462; shared "275 tests/27 files"; C3D-02 Phase-2 row vs its CLOSED/NOT-REACHABLE conclusion; SRD-01 Phase-1 "independent articulation" vs the fallback-only fix.
- **Deterministic signal (current, measured):** `src/web/src/sim/` = 20 `.ts/.tsx` (8 non-test + 12 test); full web suite 5,462 tests / 318 `.test.ts/.tsx`; server 73 files collected (health.json).
- **Severity:** Low · **Priority:** P3. **Evidence:** V (measured). **Business impact:** a reader trusting an audit's in-line number gets a stale count; the live truth is `health.json`. **Action taken:** added 4 cross-reference notes (edits 2–5) pointing at the contradictions and at `health.json` as the generated source of truth. **Effort:** done. **Dependencies:** none.

---

# (3) ENHANCEMENTS & MODIFICATIONS

## WEB-E1 · Add a `research/**/*.json` parse gate to CI (mirror the raw-file correction discipline)
- **Approach:** a small CI step running the same check as `.tmp-research-docs/check_research_json.py` (strict `json.loads` over every `research/**/*.json`), failing on any parse error. The round-1 sweep hand-verified 5 JSONs; a gate makes that permanent.
- **Benefit:** the two malformed provenance files (WEB-I1) and any future broken raw file become a red CI gate instead of a silent crash in a downstream scanner.
- **Trade-off:** it will fail CI until the owner decides whether to (a) fix the two files or (b) scope the gate to tracked files only (the `giec-evidence-audit/` dir is untracked). Recommend the gate scope to **tracked** `research/**/*.json` first, then revisit the provenance dir.
- **Effort:** 1–2 h.

## WEB-E2 · Index the frozen research files so the vault and the raw dir agree
- **Approach:** the `research/README.md` now lists the sweep artifacts (done). Extend the same pattern to `OrbitDeckVault/Home.md`/`Index.md` with a one-line "raw research dir" pointer, so the curated vault doesn't silently drift from `research/`.
- **Benefit:** removes the current gap where the curated vault has no pointer to the 2026-10-17 raw sweep.
- **Trade-off:** the vault is another agent's scope (vault-competitors, slot 11); this is a *proposal*, not applied here.
- **Effort:** 0.5 h.

## WEB-E3 · Mark dated audit snapshots explicitly (anti-stale convention)
- **Approach:** adopt a one-line convention at the top of each `docs/audits/*.md`: "Counts below are measured on <date>; live numbers in `docs/continuous-build/health.json`." The 4 notes I added are the first instances.
- **Benefit:** future readers immediately know which numbers are snapshots vs live.
- **Trade-off:** touches 15 audit files (one line each) — low risk but broad; do as a coordinated pass, not piecemeal.
- **Effort:** 1 h.

---

# (4) ADVANCED FEATURES

## WEB-A1 · Machine-verifiable research-claim registry (schema-validated, gate-covered)
- **Capability:** a typed `claim_verdicts.json` (and a `giec-evidence-audit` results schema) enforced by a CI gate: every claim has `verdict`, `source_url`, `fetch_date`, `claim_status`. A gate rejects a claim missing a source or with a future fetch_date.
- **Business value:** turns the research dir from prose+JSON into a **submission-auditable claim ledger** — the exact thing a GIEC / investor diligence review needs ("every quantitative claim measured, cited, or removed" — `ENGINEERING-ASSESSMENT-2026-10-17.md:462`).
- **Techniques:** JSON Schema + a Python validator in the style of `tools/validate_issue_catalog.py`; `--facts`-style pattern checks on the claim numbers.
- **Effort:** 2–3 days.
- **Differentiation (sweep intel):** competitors (Leanspace, ATLAS/York, Constellation Space, Slingshot/SOIA, CyberRTS) sell ops platforms or dashboards; none publish a **cited, machine-checkable evidence base for their training claims**. A verifiable claim ledger is a diligence differentiator, not a product feature — it protects the C1 narrow-gap claim and the licence corrections (ESA-ADB, Moirai, TimesFM 3.0) from being quietly misstated in a pitch.

## WEB-A2 · Dataset license-triage module (auto-flag non-commercial blockers)
- **Capability:** a tool that reads `datasets/provenance.yaml` + the HF/Zenodo result JSONs and emits a per-dataset "commercial-safe / research-only / blocked" matrix, failing if a "commercial-safe" asset's source says otherwise.
- **Business value:** the Oct-2026 audit found the repo had **asserted permissive licences that do not exist** (Moirai, ESA-ADB, TimesFM 3.0). An automated triage gate prevents that class of diligence failure from recurring and is a direct submission-readiness win.
- **Techniques:** YAML ingest + licence-string classifier + the HF/Zenodo API fetches already in `giec-evidence-audit/`.
- **Effort:** 2–3 days.
- **Differentiation:** no competitor in the sweep has a public, license-audited dataset stack; this is a compliance moat for any commercial deployment.

## WEB-A3 · "Supervise the AI" operator-training module (co-pilot seat)
- **Capability:** extend ADV-03 voice co-pilot / ADV-05 federated rounds into a fault-injecting **AI-agent seat** the trainee must supervise (a co-pilot that occasionally proposes a wrong action).
- **Business value:** the sweep's demand story — P6 (ASTREA, ISS thermal LLM supervisor) + S6 (Google Suncatcher) — is that operators now field AI co-pilots and must rehearse supervising one. This is the macro tailwind for the whole product.
- **Techniques:** existing co-pilot infra + a fault-injection policy on the agent's recommendations; AAR capture of the trainee's override decisions.
- **Effort:** 2–4 weeks (concept→demo).
- **Differentiation:** Constellation Space does federated *prediction*; Slingshot/TALOS does "space training & operations" but no subsystem FDIR rehearsal. A trainee supervising a faulty AI co-pilot is unclaimed by every row in the competitor matrix.

---

# (5) NEW ADDITIONS

## WEB-N1 · Storm-scenario pack on real dated space-weather events
- **Rationale:** the sweep found three ready-made HF datasets (NOAA SWPC indices since 1957, **ESA DONKI** CME/storm catalog, CelesTrak Kp/F10.7) + Met Office SOLAR-1 operational (Jun 2026). The Drishti-class (Jul 2026) storm scenario can be built on **real dated DONKI events**, not synthetic ones (sweep §5 quick win 1).
- **Integration point:** the space-weather HUD + `src/server/src/streams/spaceWeatherParser.ts` (already a stream consumer); DONKI events as scenario triggers.
- **Effort:** 1–2 weeks (license-triage the 3 datasets first, per `datasets/LICENSE_NOTE.md`).

## WEB-N2 · LLM/agent mission-control literature anchor in docs
- **Rationale:** the sweep added the full 2025-26 LLM-operator arc (P1 JPL agentic DSN, P2 ESA-ADB deployable benchmark, P5 lineage 2404.00413→2610.01093). Folding these into the pitch/deck as "state of the art we train for" frames OrbitDeck's co-pilot/ADV features inside a citable literature.
- **Integration point:** `docs/salient-features.md` + the vault "50 Analysis"; run the 4 trained detectors against P2/P3 baselines and record deltas in `docs/audits/`.
- **Effort:** 1 week (writing + a baseline-comparison run).

## WEB-N3 · University/CubeSat outreach wedge (landing page + 10-min demo)
- **Rationale:** the HN thread (U1, 232 pts) is the first **direct** demand evidence — university failures from "lack of testing" and team turnover, and a call for a reusable baseline covering "80% of academic CubeSat use cases." Named channels: ESA Academy Hands-On Training Week 2026, USNA CubeSat Developers Workshop 2026, ISRO student hackathon.
- **Integration point:** a landing page pointing at the demo path (login → room → inject RW fault → recovery → AAR, per `ENGINEERING-ASSESSMENT-2026-10-17.md:446-448`).
- **Effort:** 1 week.

---

# (6) VERIFICATION & TESTING STRATEGY

## What I actually ran (exact pass/fail)
- `python tools/validate_issue_catalog.py --self-test` → **OK** (planted stale numbers fail, fresh forms pass).
- `python tools/validate_issue_catalog.py --facts` → **0 errors, passed** (scope: counts/sizes only, K7-08; blind to physics/ML claims and to non-LIVE docs).
- `python -I .tmp-research-docs/check_research_json.py` → **33 files, 31 parse OK, 2 FAIL** (the 2 = WEB-I1 read-only provenance). Re-run after edits: unchanged.
- `node tools/generate_health.cjs --check` → **exit 1** (no local coverage evidence; pre-existing, WEB-I3).
- Manual `health.json` vs `package.json` cross-check (below).

## health.json vs package.json / reality
- **Version tables:** `docs/technical-stack.md` matches `src/web/package.json` and `src/server/package.json` **100%** (react ^19.2.8, three ^0.185.1, onnxruntime-web ^1.29.0, @react-three/fiber ^9.7.0, drei ^10.7.8, recharts ^3.10.1, typescript ~6.0.2, vitest ^4.1.11, express ^4.19.2, express-rate-limit ^8.6.2, ioredis ^5.3.2). Note: the server uses **express**, not fastify — the doc is correct.
- **Test counts:** committed `health.json` (web 5,462 / 304 files; server 724 / 73 files) matches the on-disk vitest artifacts `outputs/health/web-vitest.json` (passed 5461, pending 1, 304 files) and `server-vitest.json` (724/73). Consistent.
- **Gaps in health.json:** `web.coverage` is null (no coverage run — WEB-I3); `e2e.lastLocalRun` is advisory (gitignored `.last-run.json`).

## Gaps by class (my scope)
- **Unit:** the research dir has no unit tests (it's evidence, not code) — correct. The only "code" here is `tools/generate_health.cjs` (tested via `--check`/`--self-test`) and `tools/validate_issue_catalog.py` (self-tested). Both green.
- **Integration:** no gate currently enforces that `research/**/*.json` parses (WEB-E1) — the round-1 sweep did it by hand.
- **Perf / security / UAC:** not applicable to research/docs prose. The one security-adjacent item is the **licence-correctness** front (Moirai/ESA-ADB/TimesFM) — covered by WEB-A2, not a runtime security test.
- **Doc-accuracy (the real gate for this scope):** `--facts` enforces that LIVE docs link to health.json rather than restate it. My audit cross-reference notes deliberately **preserve** the original numbers and *link* to health.json, so they are `--facts`-safe (audits are not LIVE_DOCS, but the convention keeps them honest).

---

# (7) BEYOND

- **Stray 0-byte file:** `research/result_2_EUROPE_country-by-country_scan` (0 bytes, Aug 26) sits next to the real `result_2_EUROPE_scan.json`. It's untracked and empty — a leftover. Low priority; owner can delete or it stays as an empty provenance stub. Flagged, not touched (git operation).
- **`giec-evidence-audit/` is untracked (`git ls-files` = 0).** The whole 23-file evidence audit — the repo's strongest submission asset — is not in git. If the tree is ever reset, the provenance is gone. This is a policy call (git operation) but worth an owner eye: the audit's own FINDINGS are the "reference standard" per `research/README.md`.
- **Fleet report numbering:** no manifest assigns report numbers; another agent already took `11_vault-competitors.md`. I took `12_`. If a manifest exists outside this repo (orchestrator-side), the slot may need reconciling — flagging so the coordinator can de-conflict.
- **Web re-check improved the GIEC picture** (redirect to a shared Doc, still sign-in-gated) — a small increment over the 2026-10-16 "hard wall" finding; worth updating `StartupTN_XR_challenge.json`'s `still_unsubstantiated` note if/when the owner lifts the read-only hold.
