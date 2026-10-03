---
tags: [codebase-map, documentation, governance, diligence, issues]
updated: 2026-09-22
---

# Codebase Map — Doc Accuracy Register

> The repo's prose numbers are not stale by accident — they are stale **systematically**, and no gate catches it. Verified 2026-09-21 by measuring the tree against every quantitative claim in the root docs, `docs/`, and the vault.

## 1 · Why this happens

`outputs/validate_issue_catalog.py:1` states its own limit plainly: it validates "inventory, not factual claims." It checks that IDs, a `RETIRED` section and an unreconciled-inventory section exist — never whether a number is true. No CI step compares a prose figure to the artifact it describes. So each wave's summary writes a number, the next doc restates it, and nothing invalidates the old one.

The fleet ledger compounds it: [`GRAND_FLEET.md`](../../GRAND_FLEET.md) is append-only and carries **three** different "Progress" totals at `:694` (24/200), `:259` (70/200) and `:733` (62/200), none equal to a count of the actual IDs, and appearing out of order in the file.

## 2 · Measured truth, 2026-09-21

> **Snapshot.** This table is what the tree measured on 2026-09-21, kept as the
> evidence behind §3. Current numbers are in
> [`docs/continuous-build/health.json`](../../docs/continuous-build/health.json)
> — generated, never restated (Wave 40, §8). Do not copy figures from here into
> a live doc; `--facts` would catch it.

| quantity | measured | how |
|---|---|---|
| tracked files | **470** | `git ls-files` |
| readable text files | **443** | 470 minus 27 binary/lock blobs |
| readable source lines | **94,226** | `wc -l` over the 443 |
| web test files | **93** | `git ls-files 'src/web/**/*.test.ts*'` |
| web test cases | ~1,599 static declarations, ~1,624 executed with loop expansion | grep + prior run |
| web e2e specs / cases | **10 / 15** | `git ls-files`, grep `test(` |
| server test files | **29** | `git ls-files 'src/server/tests/*.test.ts'` |
| `server.ts` | **3,763 lines** | `wc -l` |
| entry chunk / `three-vendor` / `react-vendor` | 308,863 B / 968,956 B / 192,160 B | build output |
| largest ONNX / `satellite.glb` | 730,199 B / 289,656 B | `ls` |
| `ort-wasm` chunk | **27,797,172 B** | build output |
| ONNX digest parity | 4/4 match, `--check` exit 0 | `tools/sync_onnx_to_public.py --check` |

## 3 · Contradicted claims

| claim | where | status | reality |
|---|---|---|---|
| web "373/373", "last verified 2026-09-17" | `README.md:137,241` | **CONTRADICTED** | 93 files; and `COMPREHENSIVE_ANALYSIS_2026-09-17.md:2,150` says **364/36 files** for the same date — two different numbers, same day |
| web "261 unit tests expected green" | `src/web/README.md:15` | **CONTRADICTED** | `g4.txt:160` says 653/49; four committed transcripts give 530/541/541/653 |
| web "86 files" | `docs/ARCHITECTURE_REDESIGN.md:87,95` | **CONTRADICTED** | 93 on disk; `docs/continuous-build/health.json:6` says **46 files / 541 tests** — three mutually exclusive numbers, all dated ≤ 2026-09-21 |
| "46 files / 541 tests" | `health.json:6` | **CONTRADICTED** | 93 |
| server "173 passed (19 files)" | `README.md:138,242`, `installation.md:102`, `technical-stack.md:50`, `health.json:8` | **CONTRADICTED** — consistently, in four places | 29 files / 347 |
| Playwright "5/5" | `README.md:139,243`, `technical-stack.md:29`, `installation.md:105` | **CONTRADICTED** | 15 tests across 10 specs |
| Playwright "3 specs" / "3 e2e" | `src/web/README.md:18`, `FLEET_TASKS.md:14`, `GRAND_FLEET.md:224` | **CONTRADICTED** | 10 |
| "5 new e2e specs, 7/7 PASS" | `GRAND_FLEET.md:727` | **PARTLY TRUE** | the 5 files exist but hold **7 tests**; suite total is 15 |
| entry chunk "628 KB" | `README.md:251`, `SESSION_HANDOFF.md:69,102`, vault `Issue Catalog:77`, `Verification:58`, `Strategic Opportunities:49` | **STALE** | 308,863 B now; `ci.yml:172` says ~280 KB — three figures for one artifact |
| "700 KB gate" | `README.md:250` | PLAUSIBLE | real at `ci.yml:178` |
| "800 KB asset budget" | `README.md:252` | **CONTRADICTED** (doc lag) | `ci.yml:228-229` splits it: GLB ≤300 KiB, ONNX ≤800 KiB |
| "campaign-parity: runtime JSON matches canonical compiled copy" | `README.md:248-249` | **CONTRADICTED** | `ci.yml:109` compares JSON to JSON; the canonical YAML is never compiled |
| "Both secrets are mandatory; compose refuses to start without them" | `README.md:218` | **CONTRADICTED** | `docker-compose.yml:63` is `JWT_SECRET: ${JWT_SECRET:-}`; only `TOKEN_REGISTRATION_SECRET` uses `:?` |
| coverage "55 % lines, gate honestly red" | `FLEET_TASKS.md:110` | **CONTRADICTED** | thresholds are now 70/60 **and CI never runs `--coverage`**, so 0 % is measured |
| `server.ts` "3,276" / "3,316" / "~2,300 lines" | `ISSUES_CATALOG_2026-09-12.md:199`, `…v4…:254`, `FLEET_TASKS.md:43` | **CONTRADICTED** | 3,763 |
| "two `it.skip` in proceduralTextures" | `ISSUES_CATALOG_2026-09-12.md:54`, v4:73 | **UNDERSTATED** | `.vitest/json/output.json` shows **35/35 skipped, success:false** |
| "268 missing blobs, zero packfiles" | v4:10,338 | **PARTLY CONTRADICTED** | the artifact does contain exactly 268, but also 1,434 `failed to load pack entry` + 2 `failed to load pack`. And git is healthy today — 18 commits |
| "no git repository / no remote" | `SESSION_HANDOFF.md:74`, `ISSUES_AND_FIXES.md:150`, v4:313 | **CONTRADICTED** (current) | 18 commits exist |
| "ANALYSIS_REPORT.md (403 lines)" at root | `SESSION_HANDOFF.md:13` | **CONTRADICTED** (path) | moved to `_archive/reports/` |
| "4 fault scenarios in `src/scenarios/{adcs,eps,propulsion}/`" | `SESSION_HANDOFF.md:106` | **CONTRADICTED** | canonical library is `src/web/src/scenarios/library/`; the old dirs were empty |
| "web tests 86 files incl. `physicsGolden`, `packFlightTest`" | `ARCHITECTURE_REDESIGN.md:87,95` | **CONTRADICTED** | 93; and `health.json` says 46 |
| "4 ONNX models, 2.6–2.7 MB" | `ISSUES_CATALOG_2026-09-12.md:79` | **CONTRADICTED** | 614,773 / 642,322 / 676,600 / 730,199 B — i.e. 0.6–0.73 MB |
| vault: 73 issues "6 Critical · 17 High · 30 Medium · 20 Low" | `Issue Catalog 2026-09-05.md:14`, echoed `Home.md:69`, `Index.md:38`, `MOC - Analysis & Issues.md:13` | **CONTRADICTED BY ITS OWN BODY** | re-counted 2026-09-30: the body enumerates 6 Critical + 17 High + **50** Medium (SRV-M1..15, 15 WEB, 20 T3D/FEAT/MLF/TWN at `:75,:77,:79`) + **32** Low (`:85`) = **105**, not 73 — the section headings still read "Medium (30)" / "Low (20)". `Index.md:38` echoes only the bare "73 findings", not the severity split. (Anchors re-run 2026-09-30; the previous `Home.md:68` / `Index.md:29` had drifted — `Home.md:68` is the Strategic Opportunities entry and `Index.md:29` is Constellation Fleet Specifications.)
| vault: `SRV-H2` cited as canonical in 4 notes | `Issue Catalog:95`, `Enhancement Recommendations:12`, `Strategic Opportunities:35`, `Verification:64` | **UNDEFINED** | absent from the High table, which lists exactly 17 others |

## 4 · The external-citation problem

The market-evidence base has the same shape, and this vault already did one round of claims-integrity work ([[Corrected Claims v2]]) without fully reconciling it:

- **OPSSAT-AD DOI** — `15108715` in `Data Assets`, `Global Landscape Report:91`, `Corrected Claims v2:70` and `src/scenarios/adcs/ADCS-RW-001.yaml:84`; `12588359` in `huggingface_scan.json` and `xr_audit.json`. Two DOIs presented as one dataset.
- **The same paper's journal DOI** appears as `s41597-025-05035-3`, `s41597-024-03237-0` and `s41597-024-03689-1` across three files.
- **"2,123 labeled fragments"** is stated CONFIRMED at `Global Landscape Report:91` while `claim_verdicts.json:28` says the figure "could not be re-verified … treat that count as UNVERIFIED". The synthesis contradicts its own adversarial verdict file.
- **Downloads** 8.5K (`apac_scan.json`, `v2_result_3.json:25`) vs 11,131 (`claim_verdicts.json:32`).
- **Ops cost** four ranges for one corrected number: ₹1.2–2 crore, ₹0.6–1.5 crore, ₹2–5 crore, and "overstated ~2-4×" — while `claim_verdicts.json:19` still returns `verdict: "refuted"` for the 15-20-FTE basis.
- **Drishti / Shakuntala** — `Constellation Fleet Specifications.md:16,18` lists both "In-Orbit"; `Global Landscape Report:136` records Drishti having lost contact 2026-07-07 and Shakuntala reaching end-of-life. The ops-parameter note was never reconciled with the sweep it cites.
- **Bruno et al.** appears as 1992 and 1993, with two different author orders.
- **`campaigns/pslv-c59.yaml` `aar_baseline`** — 95 s expert / 165 s average is a self-report with no measurement artifact in the repo, yet it is echoed as fact in `docs/salient-features.md:41` and rendered to users at `CampaignRunner.tsx:127`. Also `pslv-c59.json:3-5` says "PSLV-C59 **Proba-3**" (an ESA formation mission) with `"spacecraft": "isro-ims1-01"`.

## 5 · Supersession chain — which doc wins

- **Fleet state:** `README.md:135-136` names `GRAND_FLEET.md` live and `MCC_FLEET.md` archive; `FLEET_TASKS.md:3-5` self-supersedes to `GRAND_FLEET.md`; `FLEET_OPS.md:51` points state at `GRAND_FLEET.md`. **Violation:** `MOC - Mission Control Product.md:21` still calls `MCC_FLEET.md` authoritative for MCC work-package status — one wave stale.
- **Issues:** `ISSUES_AND_FIXES.md` (v3) → `ISSUES_CATALOG_2026-09-12.md` → `ISSUES_CATALOG_v4_2026-09-17.md`. v4 `:4` claims to cover "all 41 original IDs" but `:349` then declares the BUG-07…12 / SEC-11…19 / PERF-13 / QL-06…07 inventory "unreconciled — not confirmed issues."
- **Orphan duplicate:** `outputs/ISSUES_CATALOG_v4_2026-09-17.md` is a near-copy whose only difference is the deletion of the three §7 headings `tools/validate_issue_catalog.py` requires — `### Unreconciled inventory (no evidence in the available records)`, `### RETIRED` and `### Closed behavioral fixes and prior-pass remediations`. The guard is `ORPHAN_COPY` (`tools/validate_issue_catalog.py:63`) tested at `:166-172` and `:188-193`, which append the error "Orphan copy, NOT the authoritative catalog: this file is an unstaged near-copy of the root catalog and its section 7 is missing the required … headings" and prints "This copy is missing required section-7 headings; do not validate or edit it as truth." `DEFAULT` is **not** next to itself — `:61` sets `DEFAULT = ROOT_CATALOG`, which `:60` resolves to the repository root, so a bare run validates the root catalog (this is what §7 records). Root is authoritative. `/outputs/` is gitignored (`.gitignore:55`), so neither the evidence nor this citation is version-controlled. (Line anchors as of 2026-09-30.)
- **Architecture:** `Build Plan — Technical.md:84-95` and the v2.0-Enterprise audit both describe an `apps/web` + `services/*` layout that does not exist; `OrbitDeck Implementation Specification.md:15-16` is the correction layer: "Repo root is `src/`, not `apps/`." The same note carries a `> [!warning]` staleness callout — one of only two callouts in the vault — hard-coding "corrected 2026-09-21", so it stales itself by design.
- **Dead ledger:** `.claude/audit_findings.json` has 43 findings, all `isReal: true`, all paths under `apps/web/…` — a directory that no longer exists. Four of them are the same class of defect the fleet rediscovered 24 waves later (10 Hz effect churn, fake-AAR scoring, hardcoded fleet claims). The findings were lost because the ledger is orphaned.

## 6 · Fix that would actually hold

Three steps, in order of value:

1. **Generate the numbers, don't restate them.** One CI step writes `docs/continuous-build/health.json` from a real run — test counts with `--reporter=json`, the entry-chunk bytes from `dist/`, coverage from `--coverage` — and docs are only allowed to link it, not quote it. → **DONE Wave 40, see §8.**
2. **Make the vault's numeric claims checkable.** Extend `validate_issue_catalog.py` from inventory to facts: for each `NN tests` / `KB` / `lines` pattern, compare against `health.json` and fail on mismatch. This is the only change that stops the rot recurring rather than cleaning it once. → **DONE Wave 40, see §8.**
3. **Reconcile or retire the research conflicts in §4** in one pass, per the pattern [[Corrected Claims v2]] already established, and give `Constellation Fleet Specifications` an explicit "as-of" so orbit status cannot silently go stale. → DONE in Wave 37 (§7).

## 7 · Wave 37 outcome (2026-09-21)

7 members verified every §3 claim against the tree and corrected them in place (README + health.json + src/web/README + salient-features, FLEET_TASKS/FLEET_OPS/SESSION_HANDOFF/ISSUES_AND_FIXES, both issue catalogs + the validator, ARCHITECTURE_REDESIGN/installation/technical-stack, the three market-research notes, Constellation Fleet Specifications, and the §5 supersession chain). High points:

- **The validator now protects the chain:** `validate_issue_catalog.py` DEFAULT resolves to the ROOT catalog (not next to itself), names the `outputs/` orphan explicitly, prints missing sections, and the root catalog was repaired (a 15-row unreconciled-inventory definitions table, no invented findings) so it exits 0.
- **The campaign stopped asserting a wrong identity:** `pslv-c59` title/description no longer claim Proba-3 formation flying; `aar_baseline` carries `basis: planning_estimate` through all three copies (parity intact), `DEFAULT_AAR_BASELINE` carries the same marker, and `CampaignRunner` renders "`(planning estimate)`".
- **§4 research conflicts** reconciled per the Corrected Claims v2 table style (one canonical DOI each, verdicts quoted, ambiguity stated where evidence conflicts).
- **GRAND_FLEET's three `Progress: NN/200` totals** are now marked HISTORICAL per-wave snapshots with a header reconciliation note; the live count lives in the per-wave Gates log.
- **Stale-snapshot hazard:** the vault-snapshot copies of the corrected notes refresh via the prebuild copy (D-18 digest gate), which now also protects them from silently diverging.

Still open by design at that time: §6 step 1+2 (a CI step that GENERATES health.json from a real run, and fact-checking prose numbers against it) — the durable fix that stops this register from refilling; lead-owned CI territory, queued for the next lead wave. **Delivered by Wave 40; see §8.**

Related: [[MOC - Analysis & Issues]], [[Codebase Map — Testing And Gates]] §3, [[Codebase Map — Governance And Fleet]].

## 8 · Wave 40 outcome (2026-09-22) — steps 1–2 built, and the register's own number caught rotting

§6 steps 1 and 2 are live. Steps 1–2 together are worth more than either: a
generated file nobody checks is just a machine-written stale claim, and a checker
with nothing machine-readable to check against has to fall back on prose.

- **Step 1 — generation.** `docs/continuous-build/health.json` is now `schema: 2`
  and written by `node tools/generate_health.cjs`, which reads only run artifacts:
  the vitest JSON reports (`npm run test:json`, both packages), the v8
  `coverage-summary.json`, `dist/assets` sizes, `git ls-files`, e2e spec and
  `test()` counts, server.ts lines, and the largest GLB/ONNX under
  `src/web/public/models`. Its header carries `generatedBy` + `policy` + `ts` +
  `gitCommit`, and says *NEVER edit by hand*. `--check` re-measures and compares
  field-by-field so freshness survives the provenance churn; `--dist-only` and
  `--stdout` let CI stage partial evidence.
- **Step 2 — fact-checking.** `python tools/validate_issue_catalog.py --facts`
  scans the five live docs (`README.md`, `src/web/README.md`,
  `docs/installation.md`, `docs/technical-stack.md`, `docs/salient-features.md`)
  and fails on (a) any measurable number that disagrees with `health.json` or
  cannot be resolved, and (b) a missing/foreign-schema `health.json`. Links are
  free; budget language (a policy word in the ≤24 chars *before* the number —
  `budget`, `limit`, `≤`, `threshold`, `max`…) is a rule, not a measurement, and
  is skipped; prose meaning a past run opts out explicitly with `health:history`.
  **No date-based exemption**, because "verified 2026-09-21" is exactly the
  phrasing that rotted here. Historical ledgers (`GRAND_FLEET`, `FLEET_TASKS`,
  `SESSION_HANDOFF`, the ISSUES catalogs) stay out of scope on purpose — they
  record what was true when written, and rewriting them would destroy the audit
  trail §2 exists to provide.
- **Sensitivity, proven before trust.** `--self-test` runs 24 assertions — 19
  doc lines and 5 driven through the real `check_facts` entry point — and asserts
  that planted stale web/server/e2e/asset/line counts all **fail** while fresh
  quotes, bare links, budget leads, `283 KiB` measured beside `≤ 300 KiB` policy,
  fence contents, and `health:history` all pass. A gate blind to its own target
  class is this repo's founding failure mode, so the checker is held to the same
  rule as the docs.
- **The measurement found three bugs in the checker itself.** Beyond the
  fixtures, `--facts` was run against the README *as it stood before this wave*
  — a doc known to be wrong — and it reported **10 findings: 9 stale numbers plus
  1 unverifiable**, every one correctly attributed. Getting to that required
  three fixes the fixtures alone never would have surfaced:
  1. **Subject attribution was position-blind.** Whole-line search matched
     `server`/`playwright`/`glb`/`onnx` anywhere on the line, so a line naming two
     assets (`… satellite.glb 283 KiB; largest ONNX … 713 KiB`) resolved both
     numbers to ONNX, and a server file count on a wrapped bullet resolved to the
     web suite. Now each claim binds to the subject named *closest before it*
     (`_nearest`), which reports the true field instead of firing a confident
     wrong error — a gate that cries wolf on correct numbers is trained to be
     ignored, which is this repo's other founding failure mode.
  2. **A year in the lead read as a budget.** `POLICY_LEAD` included `\b\d{4}\b`,
     so `the 628 KB figure from 2026-09-04` skipped the policy check and vanished:
     the stalest claim in the doc was invisible because it sat near a date.
     Dropped from the pattern (live docs and the full suite stayed green, so it
     protected nothing), and a fixture now pins both halves of it: the same
     sentence with the *correct* chunk size passes, the `628 KB` one fails.
  3. **The fixtures tested the function, not the wiring.** They called
     `check_line(pre=…)` directly, so the wrap-back fix was green while
     `check_facts` still never passed a `pre`. The 5 integration cases write temp
     docs and drive the entry point; the first one failed on arrival and caught a
     second design error (excluding `- ` lines as context, which is precisely
     where a multi-line bullet keeps its subject).
- **CI.** `.github/workflows/ci.yml`: both test jobs emit JSON, the web job
  stages its coverage summary and dist sizes, all four artifacts upload, and the
  new `health-report` job (`needs: [server, web]`) runs `--check`, the catalog
  inventory, `--self-test`, and `--facts`. There is still no git remote, so the
  fleet convention carries the weight today: **a wave that changes a measured
  quantity re-runs `test:json` (both), build, `generate_health.cjs`, and the
  validator trio before committing.**
- **First catch, before it shipped:** the pre-wave README claimed web **1,730
  tests / 100 files**, server **371 / 31**, E2E **15 tests**, and a **628 KB**
  largest chunk. The tree measures web **1,733 / 101**, server **381 / 32**, E2E
  **21** `test()` declarations, largest chunk **301.6 KB**. Nothing had been
  wrong with the docs' arithmetic — the suites grew and the build shrank, and no
  mechanism invalidated the old numbers. That is the entire class of bug §6 was
  written to end, and it is now a failing exit code instead of a wave.

Residual, deliberately not hidden: the checker matches *patterns*, not meaning.
A claim phrased in words it doesn't recognise (a duration, a percentage outside
the coverage fields, a per-file count in a doc it doesn't scan) passes silently.
The mitigation is the link-only policy, which keeps live docs from restating
numbers in the first place, plus the rule that a new measurable claim class means
a new `CLAIM_PATTERNS` entry **and** a `--self-test` fixture proving it can fail.

## 9 · Wave 47 sweep (2026-09-22) — clean

After the Defect Register closed out (Wave 46), the unscanned-doc frontier was swept by hand so the machine's blind spots could not hide rot: `README.md` carries only policy numbers (the 700 KB bundle budget, the 95 s/165 s AAR baselines), `GRAND_FLEET.md`'s only counts are per-wave historical gates entries with the `Progress: NN/200` lines already declared historical by the Wave 37 reconciliation note, and every vault count claim is dated per-wave gates prose rather than present state — including the old warning here that "GRAND_FLEET.md and the README still carry older totals", which had already been redirected to `health.json`. Verdict: **no live numeric claim outside the `LIVE_DOCS` scan disagrees with the tree**, so the current blind spot is exactly the one D-55 left on the record — `health.json` records e2e declarations but not e2e status. **Wave 48 closed that locally:** `health.json` (schema 3) now records `e2e.lastLocalRun` — status, failed count and timestamp, read from Playwright's own `test-results/.last-run.json` — so the most recent e2e measurement is visible in the health file itself; a future `web-e2e` CI job only has to upload that same file.

Related: [[Codebase Map — Defect Register]], [[Codebase Map — Testing And Gates]] §3 §6.
