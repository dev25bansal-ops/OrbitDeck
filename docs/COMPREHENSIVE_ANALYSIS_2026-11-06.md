# OrbitDeck — comprehensive analysis and recommendations
**Date:** 2026-11-06 · **Commit context:** working tree at `ee81463a` (2026-11-06) plus uncommitted session work
**Method:** every number below was measured on this tree today. Nothing is copied from an earlier catalog
without being re-checked; where a prior catalog claim no longer holds, it is listed as **fixed**, not repeated.
Section 7 lists the commands so any claim can be re-derived.

---

## 0. What this project actually is, measured

| Dimension | Measured value |
|---|---|
| Web app source | 409 TS/TSX files, **138,207 lines** (`src/web/src`) |
| Shared contract layer | 3,382 lines (`src/shared`) |
| Server source | 19 TS files, 10,833 lines — of which **`server.ts` alone is 3,851 lines (35.6 %)** |
| Deterministic C++ twin | 1,422 lines (model header 259, `verify_twin.cpp` 760) |
| Unity digital-twin viewer | 67 C# files |
| Web unit tests | **322 files / 322 passed, 5,523 assertions passed + 1 skipped (5,524), 0 failed, 349.49 s, exit 0** (`--maxWorkers=4`, 2026-11-07 after the §2.6 fix). Before the fix the same command lost a worker fork to an infinite loop and exited 1 at `321 passed (322)` |
| Server unit tests | **77 files / 849 tests passed, 1 file / 15 tests skipped, 95.77 s** |
| E2E specs | 15 (`src/web/tests/e2e`), run against the **Vite dev server only** |
| CI | 8 jobs; web job = 17 steps |
| Build | `vite build` exit 0, **18.92 s**; largest chunk `three-vendor` 1,116 kB (301 kB gzip) |
| Typecheck | `tsc -b`, `tsc --noEmit -p tsconfig.tests.json`, server `tsc --noEmit` — all exit 0 |
| Lint | oxlint on 543 files, 113 rules: **31 warnings and 6 errors, exit 1** at start of today; after the §2.1 fix, **31 warnings, 0 errors, exit 0** (`npm run lint`, the CI command) |
| Web coverage | measured **88.23 % lines / 77.48 % branches** (`src/web/coverage/coverage-summary.json`) against the CI floors `lines: 68 / branches: 58` (`vite.config.ts:167`) — the floors pass with ~20 points of headroom, so they are no longer the binding constraint |
| Health artifact | `node tools/generate_health.cjs` → **status=PASS, web=5524/322f, server=864/78f**; `--check` → "committed copy matches the measured artifacts" (exit 0). Re-measured 2026-11-07 after §2.6: the JSON now sums to 5,524 `assertionResults` across 322 files with `success: true`, of which the adoption file contributes 25. The prior 5,511 came from a run that lost a worker, so it is not a clean baseline to subtract from |

The strategic read: OrbitDeck is not a satellite simulator with a UI bolted on. It is a **claims-discipline
system** — an FDIR *rehearsal* platform whose differentiator is that it refuses to assert anything it cannot
execute. The twin parity harness, the signed mission journal, the honest-by-construction privacy labels, and
the ~322-file test corpus are all instances of one idea. Very few competitors in the operator-training space
can prove a physical model is bit-reproducible, and none of the visible ones do.

That same asset is the risk centre of gravity. A project this large, this fast, built largely by parallel
agent lanes, accumulates a specific and dangerous defect class: **prose that used to be true.** This document
finds eleven live instances of it, including three that are legally or operationally load-bearing — and two
that were in this document's own first draft (§7.1).

---

## 1. Project analysis and strategic opportunities

### 1.1 Positioning
The honest wedge is **"the console that trains the decision, and proves the model."** Three moats exist today:

1. **Bit-exact TS↔C++ model equivalence** (`verify_twin` + gate G6, 64-bit FNV-1a over 21 doubles/step,
   1,000 steps at dt 0.01). This is auditable evidence, not a marketing adjective. No known competitor in
   smallsat ops training ships an equivalence gate at all.
2. **A signed, verifiable mission journal** (`shared/missionJournal.ts`, RS256 JWS, `/.well-known/jwks.json`),
   verified client-side in `MissionTheaterModal.tsx`. That turns "we rehearsed it" into a tamper-evident
   artefact — the thing a certification body actually wants.
3. **Deterministic replay + counterfactual branching** (`sim/branchSimulator.ts`, debrief modal). Rehearsal
   with a diffable "what if the operator had waited 40 s" is pedagogically novel and hard to copy.

### 1.2 Differentiation worth investing in now
- **Evidence artefacts as the product.** Export a signed rehearsal dossier (journal chain + fault injection
  ledger + counterfactual tree + model-identity hash) that an operator's safety case can cite. This converts a
  training tool into compliance infrastructure, which is where the budget is.
- **Anchor-pilot benchmark → published metric.** `vault-snapshot/Corrected Claims v2.md:42` already commits to
  publishing the first time-to-qualified-console benchmark. Delivering it is the single highest-leverage move
  available, and it depends on §2 fixes first (the same file is publicly fetchable today — §2.4).
- **In-browser inference with honest limits.** ONNX in the client (`ort.bundle.min` 405 kB chunk) plus labels
  that say "not formal differential privacy" is a trust asset. Keep it.

### 1.3 Strategic risks to the positioning
- **Legal exposure on ESA-ADB (§2.3) blocks the GIEC/HF push** the repo's own audit identified as a hard blocker.
- **Single-instance scaling limit (ARCH-01) caps the commercial story** — multi-seat/多-team rooms cannot be
  sold as "deploy N gateways" until §2.5 is closed.
- **CI was red on master for lint at the start of today (§2.1); it is green now.** For a product whose claim
  is "we prove what we assert", a red gate on the trunk is a positioning bug, not just a build bug — and the
  fact that it sat red until someone ran `npm run lint` by hand is the same drift class as §7.

---

## 2. Issues and required fixes

Severity: Critical / High / Medium / Low. Effort is engineering time to a mergeable, tested fix.

### 2.1 Critical — Rules-of-Hooks violation crashed any minimize → restore, and made the lint gate red
**Found and fixed this session.**
- **Location (pre-fix positions, as reported by oxlint):** `src/web/src/components/mcc/WindowFrame.tsx:242`
  held `if (win.minimized) return null;` *above* six hook declarations at `:303`, `:304`, `:305`, `:343`,
  `:344` and `:363`.
- **Expected:** minimizing and restoring a window keeps it mounted (the file's own comment: "kept alive in the
  taskbar by the shell") and renders normally.
- **Actual:** React threw `Rendered fewer hooks than expected. This may be caused by an accidental early
  return statement.` on the first restore of the same instance. Proven by measurement, not reasoning: a
  scratch rerender test produced exactly that message, and `npx oxlint` reported the same six sites as
  `react-hooks(rules-of-hooks)` **errors**, so `npm run lint` exited 1 — the CI step `Lint (oxlint)`
  (`.github/workflows/ci.yml:153`) fails on master.
- **Why the suite missed it:** `WindowFrame.test.tsx:206` mounted a *fresh* instance with `minimized: true`.
  A mount picks its own hook count; only a rerender on one instance can see the mismatch. 49 tests, none
  used `rerender`.
- **Fix shipped:** guard moved below every hook (now `WindowFrame.tsx:448`), permanent regression test added
  (`minimize then restore on the SAME mounted instance does not change the hook count`, at
  `WindowFrame.test.tsx:212`), and the fix proven red-on-revert: re-planting the early return yields
  `1 failed | 49 passed` with the React message verbatim.
- **Measured after:** `WindowFrame` + `WindowManagerShell.focus` = **59 passed**; oxlint **31 warnings, 0 errors,
  exit 0**.
- **Effort:** done (≈1 h including proof). **Dependencies:** none. **Timeline:** merge today.

### 2.2 High — a mission-clock stamp can print `T+NaNs` / `T+-5s` to operators
**Fixed today, and its census row deleted — which is what the row existed to trigger.**
- **Location:** `src/web/src/components/fdir/FDIRChecklistPanel.tsx:402` rendered `T+{step.completedAt}s`,
  guarded only by `!== undefined`.
- **Reproduction:** a checklist step whose `completedAt` is non-finite or negative prints `T+NaNs` / `T+-5s`.
  Expected: `T+—`, with negative elapsed time clamped to the mission start.
- **Honest scope:** the defect is **latent, not live**. The only writer of `completedAt` is the 1 s interval
  at `FDIRChecklistPanel.tsx:85-94`, which stores a non-negative integer, so the running app always showed a
  clean `T+37s`. What was missing was the policy, not the pixels — which is also why 34 component tests on
  this very file never reached it.
- **Discovery path:** this is *how* it was found — the hand-typed census in `missionClockFormat.ts` claimed
  "eleven non-test sites across eight files" and could only see the template-literal form `T+${`. A scan of
  both textual forms (`T+${` and JSX `T+{`) measured **8 template sites + 5 JSX sites** and surfaced the
  unguarded one.
- **Fix shipped:** the surface calls `formatTPlusSeconds(step.completedAt, 0)` and keeps the unit as JSX text
  (`…}s`), exactly as `MissionTheaterModal` keeps its `" s"` in the layout. The shared formatter emits no unit
  by contract, so folding one in would have changed the output of every other consumer of it.
- **Measured:** with the row deleted, the gate still bites — re-planting the raw `T+{step.completedAt}s`
  fails it with `1 failed | 5 passed` naming `components/fdir/FDIRChecklistPanel.tsx`; restoring the formatter
  returns 6/6 (file restored byte-identically, verified with `cmp`). `FDIRChecklistPanel.w59.test.tsx` =
  **34 passed**, census = **6 passed**, web `tsc -b` exit 0, `npm run build` exit 0 in **16.48 s**,
  `npm run lint` 31 warnings / 0 errors / exit 0.
- **Prose kept honest:** both `missionClockFormat.ts:42-47` and the census header described this site in the
  present tense; both now record it as the finding that expired. Neither restates a count — the census test's
  last assertion exists to fail exactly that.
- **Effort:** done (≈0.5 h including proof). **Dependencies:** none. **Timeline:** merge today.

### 2.3 High — the ESA-ADB licence was misstated in docs **and served to users as an API claim**
**Fixed today, with a gate.**
- **Assertion (docs):** `README.md:350`, `LICENSE:31`, `docs/open-source-licenses.md:69` all said
  **"ESA-ADB — CC BY 3.0 IGO."**
- **The part no prior audit priced in:** four endpoints served the same claim as data —
  `src/server/src/routes/telemetry.ts:902, 930, 955, 968` each emitted
  `license: 'CC-BY-3.0 IGO'`, and `RealDataStreamingModal.tsx:243` renders `catalog.license` directly into
  the operator UI (`:639`, `:712` print the dataset-summary equivalent). So the product told users it held a
  licence grant the dataset does not declare.
- **Contradicted by the repo itself:** `datasets/LICENSE_NOTE.md:14-15` — "**NO LICENCE DECLARED**…
  Accurate phrasing: 'publicly available research benchmark', never 'open data'. (Supersedes earlier
  'CC BY 3.0 IGO' claim — that is wrong.)"; `datasets/provenance.yaml:29-30` already carried the correct
  wording for the same record; `HF_PUSH_AUDIT_2026-11-05.md:57` records 36.4 GB (1,184 files, 1,045 zips) and
  "**NO — hard blocker**" for redistribution, and `:119` lists the correction as an action item that was never
  applied.
- **Impact:** a licence claim in LICENSE is what a licensor points to; the same claim in an API response is
  what a *customer* points to. It blocks the Hugging Face push and any commercial GIEC-style submission —
  i.e. it blocks the go-to-market in §1.2.
- **Fix shipped:** the four literals collapsed into one documented constant
  (`telemetry.ts:414-424`, `ESA_ADB_LICENSE = 'none declared — publicly available research benchmark …'`),
  the three doc sites rewritten to the LICENSE_NOTE wording, and the new gate
  `src/server/tests/esaAdbLicenseHonesty.test.ts` pins (a) the claim string appears nowhere in the route
  source *including comments*, (b) every ESA-ADB `license:` field routes through the constant, (c) the served
  and provenance wordings agree, and (d) a positive control so the forbidden-pattern regex cannot go dead.
  **Measured:** 6/6 pass; re-planting one literal turns it `2 failed | 4 passed`; file restored
  byte-identically (`cmp`) and re-verified 6/6. Existing suites unaffected:
  `liveTelemetryService.esaAdb` + `RealDataStreamingModal` = **14 passed**.
- **Remaining:** the archive copies (`_archive/ISSUES_AND_FIXES.md:175`,
  `OrbitDeckVault/50 Analysis/Beyond the Brief 2026-09-05.md:36`) still repeat CC BY 3.0 IGO; left as
  historical record, but any *new* pitch material must use the corrected wording.

### 2.4 High — business-sensitive vault documents are publicly fetchable production chunks
- **Chain:** `src/web/src/data/vault-snapshot/` = **29,253 bytes across 5 markdown files**, pulled in as lazy
  `?raw` imports (`components/vault/VaultViewerModal.tsx:26-33`), mounted by
  `components/layout/modalRegistry.tsx:112` (`React.lazy`) and rendered at `:357` behind a plain "Vault" nav
  entry with no auth/role gate. Vite emits each `?raw` dynamic import as its own `dist/assets/*.js` chunk, and
  the chunk filename is present in the entry bundle's lazy-import map — so an anonymous visitor can fetch all
  five without logging in or opening the modal.
- **What is in them:** competitive market analysis and forward commitments, e.g.
  `Corrected Claims v2.md:42` "Commercial smallsat onboarding is unpublished — **we will publish the first
  benchmark from our anchor pilot**", `:56` with per-ops-line cost bands, FTE assumptions and named ISRO /
  Pixxel / GalaxEye / Digantara / Dhruva positioning.
- **Severity:** CVSS 3.1 `AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N` = **5.3 Medium** as it stands (business content,
  no credentials or PII). It is High-impact-because-of-pattern: the same path silently escalates to
  `C:H` (7.5) the day anyone drops a metric with a customer name or a cost model into `vault-snapshot/`.
- **Recommended fix (two options, in preference order):**
  1. Serve vault documents from an authenticated endpoint and delete the `?raw` imports. 2–3 h.
  2. Keep them client-side but gate the modal behind the existing mission-role check and move them out of
     `dist` — weaker; the chunks are still on the CDN. 1 h.
- **Priority:** P1 before any public deploy/demo URL. **Dependencies:** none (auth already exists server-side).

### 2.5 High — token revocation is process-local memory; the scaling limit is undocumented in the UI
- **Location:** `src/server/src/auth.ts:210` `export const revokedTokenIds = new Map<string, number>();`
  read at `auth.ts:262`, written at `server.ts:2381`, checked again at `server.ts:2989`.
- **Expected:** logout/revocation invalidates a token everywhere, persistently.
- **Actual:** revocation is lost on restart and is invisible to any second gateway. A token revoked on
  instance A verifies on instance B.
- **Related:** `ISSUES_CATALOG_v4_2026-09-17.md:285` (ARCH-01) is still open and states it correctly —
  Redis-or-in-memory `SessionStore` selection "does not prove all state is shared." Its own citation has
  drifted, which is the same disease: the store seam now lives in
  `src/server/src/rooms/sessionStore.ts:78-97` (extracted from the `server.ts:651` the catalog names), with
  `getRedisHealth()` surfaced because "a moved `let` cannot be re-exported by value" (`:11`).
- **Severity:** `AV:N/AC:H/PR:L/UI:N/S:U/C:H/I:N/A:N` ≈ **6.5 Medium/High** *only in a multi-instance
  deployment*; single-instance it is a restart-window issue (≈5.3).
- **Effort:** shared revocation store (Redis SET with TTL) 3–4 h + a two-instance integration test 4–6 h;
  or explicitly document and enforce single-instance in the deployment guide: 1 h.
- **Priority:** P1 *before* selling multi-seat scale-out, P3 for the current single-instance posture.

### 2.6 Critical — two infinite loops in the adoption markdown renderer froze every adoption page and killed the web runner (**fixed 2026-11-07**)
- **This section previously read "the web suite cannot produce a trustworthy exit-0 on a 16-thread
  workstation" and recommended a per-fork heap. That diagnosis was wrong, and the recommendation would have
  hidden the bug.** The heap ceiling was a symptom, not a cause. Everything below is measured.
- **The original symptoms were real and are now explained:**
  - Default fan-out: 322 files, 5,495 passed / 0 failed, then `FATAL ERROR: Ineffective mark-compacts near
    heap limit … JavaScript heap out of memory` at 4,062 MB / 44.8 s, exit 1, preceded by a long run of
    `Not implemented: HTMLCanvasElement's getContext()`. **The canvas noise was a red herring.**
  - `--max-workers=2` + `--max-old-space-size=3072`: 5,511 assertions reported, 0 failed, 390.75 s, but
    `Worker forks emitted error … Worker exited unexpectedly`; summary `Test Files 321 passed (322)`, exit 1.
  - **The decisive datapoint the earlier reading missed:** diffing the completed-file lines against the
    322-file list left exactly **one** file with no result —
    `src/components/adoption/adoptionProgramme.test.tsx`. Run **alone** it died at **4,074 MB**, and
    `--maxWorkers=4` did not help. One file in isolation exhausting the heap is not fan-out.
- **Root cause A — a module-level `/g` regex shared across recursion** (`markdown.tsx:35`). `renderInline`
  recurses for bold (`:51`) and italic (`:53`). The scanner was one module-level global regex whose
  `lastIndex` the *inner* call reset to 0, so the outer `exec` loop re-matched the **same token forever** and
  `nodes` grew until V8 died. **Production impact, measured:** all **31** shipped adoption bodies contain
  `**bold**` (23 also contain italic), so **every adoption page froze the browser tab** — and the adoption
  guide is the first thing a university or mission team sees. This was never a test-only defect.
  **Fix:** construct the regex per call inside `renderInline` (`:36`); delete both `lastIndex = 0` resets.
- **Root cause B — a paragraph stop list broader than the branches that consume** (`markdownParse.ts`).
  The paragraph loop stopped on a bare fence *prefix* while the fence branch only accepted
  `/^\s*```\s*([\w-]*)\s*$/`. A four-backtick line, or ` ```c++ `, was therefore rejected by the paragraph
  loop and consumed by nobody: the outer `while (i < lines.length)` never advanced and pushed empty
  paragraphs forever. **Fix:** one set of shared **non-global** predicates (`FENCE_LINE`, `FENCE_END`,
  `HEADING_LINE`) used by *both* the consuming branch and the stop list, so any line the loop stops on is a
  line some branch advances past. Non-global is safe to share — `.test()`/`.match()` never mutate
  `lastIndex`; A's hazard is precisely the opposite case.
- **Why a behavioral test alone is not a gate here:** `vite.config.ts:148` sets `testTimeout: 20_000`, and a
  **synchronous** loop cannot be interrupted by it. The only two outcomes are "pass" or "kill the runner".
  So the fix carries the repo's existing source-contract second prong — the `?raw` + `stripComments` +
  throwing-slice idiom from `earthFrameLoopContract.test.ts` — giving two contracts that go red in **2.18 s**
  with a readable message instead of a 4 GB obituary.
- **Verification, all measured after the fix:**
  - `adoptionProgramme.test.tsx`: **14 → 25 tests, 25 passed in 2.85 s** isolated (was a 4,074 MB death);
    **1,276 ms** inside the full run. New coverage: the two source contracts; two bold spans in one paragraph
    (the sharpest regression — the scan must *continue* past the first recursion); nested emphasis; both
    italic forms; four pathological fences each parsing as one paragraph; and a gate that renders **all 31
    compiled bodies** (368 ms) asserting non-empty panes.
  - **Red-on-revert proven:** restored both modules from `HEAD`, ran the file → **2 failed, exit 1, 2.18 s**;
    restored the fixes and confirmed byte-identical with `sha256sum -c`.
  - **Full web suite — the first honest exit 0 on this box:** `npm run test:json -- --maxWorkers=4` →
    **Test Files 322 passed (322); Tests 5,523 passed | 1 skipped (5,524); 0 failed; 349.49 s; exit 0**, with
    no unhandled error and no lost fork. `outputs/health/web-vitest.json` now carries `success: true`.
    `node tools/generate_health.cjs` → `status=PASS web=5524/322f server=864/78f`; `--check` exit 0.
  - `tsc -b` exit 0, `tsc --noEmit -p tsconfig.tests.json` exit 0, oxlint **31 warnings / 0 errors, exit 0**
    (unchanged baseline). CRLF preserved on all three edited files.
  - **No `vite.config.ts` pool tuning was added, deliberately.** The earlier recommendation (a) is withdrawn:
    a per-fork heap would have capped the symptom and left both loops shipping.
- **The artifact-vs-exit-code lesson survives the fix.** `tools/generate_health.cjs` reads the **JSON
  artifact**, where `failed=0`, not the process exit code — so it reported `PASS` on a run that exited 1.
  That is still the honest shape of the gap: any statement about suite health must name which of the two it
  read. Here both now agree, which is the point.
- **A ninth claim-drift instance surfaced on the way (§7.1).** The pre-existing link test indexed `links[1]`
  and read its `href`, but the code renders an unsafe label as a `<span>` — its own comment says "never a dead
  `<a>`". That assertion was written against an older implementation and **had never executed**, because the
  bold test before it hung the worker. It is now corrected to the span contract with a positive control, so
  an empty render cannot pass. A test that never runs is the same disease as a threshold no job runs.
- **Still open, and separate:** jsdom's `getContext()` returns nothing, so canvas-dependent assertions may be
  proving only that a render did not throw. That anti-vacuity audit (§6 gap 6) is real; it was wrongly
  bundled into the heap diagnosis and is not closed by this fix.
- **Effort:** completed — fix, 11 new tests, red-on-revert proof, full-suite re-measure.
  **Priority:** was **P0 in production** (every adoption page frozen); now closed.

### 2.7 Medium — CI performs no dependency-vulnerability or secret scan
- **Measured:** `grep -rnE "npm audit|osv-scanner|snyk|gitleaks|trufflehog|detect-secrets" .github/workflows
  tools package.json` → **zero matches.** An Express + Socket.IO + ONNX + three.js server with a JWT stack and
  a key-rotation script has no automated supply-chain gate.
- **Note:** key *hygiene* itself is currently correct — `src/server/keys/` holds only `.gitignore`, `README.md`,
  `rotate-keys.sh`; no `.pem` exists anywhere on disk; `git ls-files` tracks none. The `.gitignore` explains
  that both halves are ignored deliberately. So this is a missing gate, not an active leak.
- **Effort:** `npm audit --omit=dev` + `osv-scanner` + a `gitleaks` run, three steps, ~1 h; a scheduled
  weekly audit job ~1 h more.
- **Priority:** P1 for a security-positioned product. Cheap, and it closes the one obvious hole in "we prove
  what we assert."

### 2.8 Low — a stale security comment described the old key layout as current
**Fixed today.**
- **Location:** `src/server/src/auth.ts:96-97` read: "`jwt_public.pem` **is COMMITTED** and `jwt_private.pem`
  is gitignored … so every fresh clone, CI checkout and git worktree has public-without-private."
- **Actual today:** `keys/.gitignore` ignores `jwt_private.pem`, `jwt_public.pem` **and** `jwks.json`, with a
  comment stating that ignoring both halves is the fix for exactly this failure mode; `git ls-files` tracks no
  `.pem`. The guard's logic is still right; only the prose was wrong.
- **Fixed:** the paragraph now opens "HISTORY, not current state", records the 2026-11-06 verification and
  forbids restating the layout — `keys/.gitignore` is named as the source instead.
- **Why it mattered:** a future reader concludes the repo ships a public key and will "fix" the wrong thing.
  **Optional follow-up:** pin the doc↔code agreement with a source scan inside the existing
  `rotateKeysOrdering.test.ts` / `rs256HalfPairGuard.test.ts`, the way §2.3's new gate does for licences.
  **Effort:** 1 h. **Priority:** P3.

### 2.9 Low/Medium — unauthenticated JWKS endpoint does synchronous file IO per request
- **Location:** `src/server/src/server.ts:2054-2063` — `/.well-known/jwks.json` runs `fs.existsSync` +
  `fs.readFileSync` + `JSON.parse` on every request when `keys/jwks.json` exists, with
  `catch { /* fallback */ }` swallowing the error into a silent path change.
- **Impact:** an unauthenticated disk read is a cheap amplification vector (small file, so Low severity today);
  the swallowed error is the more troubling half — a corrupt `jwks.json` silently changes the served key set
  shape with no log.
- **Fix:** read once at boot, cache, log the fallback with a reason. **Effort:** 0.5–1 h. **Priority:** P3.

### 2.10 Architectural — `server.ts` remains a 3,851-line monolith (35.6 % of server code)
Extraction of `auth.ts`, `routes/*`, `rooms/*`, `commercial/*`, `persistence.ts` is genuinely underway (19 files,
and `server.ts:218` documents what was already moved), but the trunk still owns route bodies for federation,
journal signing, space weather, metrics and socket wiring. **Effort to finish: 3–5 days** in slice-sized PRs,
each gated by the existing server suite (849 tests measured today). **Priority:** P2 — it is the tax on every
future lane, not a defect.

### 2.11 Technical debt — the twin parity gate is red with the committed golden
- **Measured:** `ctest -LE parity` → **2/2 pass**; full `ctest` → `verify_twin_parity (Failed)`; `verify_twin`
  without golden → "55 assertions passed, 0 failed"; with the committed golden → "55 assertions passed,
  1 failed / GATE VIOLATIONS DETECTED." README's table asserts **57 sites (G1 5, G2 13, G3 4, G4 3, G5 17,
  G7 13, G6 2)**, and `57 − 2 = 55` / `57 − 1 = 56` rows in it were proven to fail on revert.
- **Root cause (this is the interesting finding):** floating-point **environment**, not model disagreement.
  The only toolchain on this machine is 32-bit winlibs GCC 15.2.0 (`/c/c compiler/mingw32/bin`), and 32-bit
  x86 GCC keeps longs in 80-bit x87 registers — so link topology (`dllexport` blocking inlining) and libm
  change the rounded result and therefore the 64-bit hash. Two agreeing **64-bit** compilers proved ABI
  agreement, not model agreement. `-ffp-contract=off` is required because GCC fuses `a*b+c` into an FMA at
  `-O2` by default.
- **Consequence:** the golden file is only valid for the FP environment that produced it. Shipping a golden
  without recording its environment (arch, `-ffp-contract`, libm) makes G6 an un-reproducible claim — the exact
  failure mode this repo exists to prevent.
- **Recommended fix:** record an environment stamp inside the golden and make G6 compare *only* when the
  stamp matches, reporting "not-evaluated-on-this-platform" instead of "failed" otherwise; add a 64-bit CI
  matrix job (linux-x86_64 + one arm64) so parity is measured where the golden was minted.
  **Effort:** 1–2 days. **Priority:** P1 if equivalence is a marketed claim, which §1.1 says it is.
- **Resolved 2026-11-07 — owner ruling was "add the FP-environment stamp", explicitly NOT "formally descope
  G6".** `parity_golden.txt` now carries one `# env:` row per MEASURED environment under the `env-2:` key
  (`width,math,eval,contract,libc,libm`), and G6 is a tri-state lookup on the build's own key: MATCH, FAIL
  (parity mismatch *or* build drift — a registered row whose value no longer reproduces), or NOT-EVALUATED.
  Three rows are registered: msvcrt-i686 `165f6848cbd8cc06`, glibc-x86_64 and glibc-i686 both
  `00fff8b8c443fbd3`. The value line stays the TypeScript vector `d9fc6b24cd4adac0`, so the enforced verdict
  on every registered platform is **still RED by value mismatch** — the stamp made the claim reproducible,
  it did not make the engines identical, and no document says otherwise.
  Measured locally (MinGW32 GCC, Release, parity ON): `--fp-env` →
  `env-2:width=32,math=sse2,eval=0,contract=off,libc=msvcrt,libm=01d0eb0f`; `--determinism-only` → 55 passed /
  0 failed, exit 0; `<golden> --require-registered-env` → 55 passed / **1 failed**, exit **1**, verdict
  `FAIL — reproducibility PROVEN, parity NOT proven.`; `--check-golden` → 1 value line, 3 env rows, exit 0;
  `ctest -LE parity` → **5/5 pass**; `ctest -L parity` → **both parity entries FAIL, by design**.
  The `verify-compiled-twin` job runs a **64/32 matrix** in a container **pinned by digest**
  (`ubuntu:24.04@sha256:fe8156…`). The pin is part of the contract, not hygiene: the `libm` axis means a
  base-image refresh moves every key, so it must be a deliberate measure-and-register step. Every leg runs
  `--require-registered-env`, which is stronger than the "at least one leg EVALUATED" step originally
  proposed — that shape lets one registered platform carry the whole matrix. The job also asserts each leg
  really is the bitness its name claims, so the matrix cannot run one build twice.
  Both sides now pin the artifact: `--check-golden` in C++, and `src/web/tests/unit/tsCppParity.test.ts` in
  TypeScript (scheme read from `kEnvScheme` rather than restated, unique ids, parseable `cpp=`, malformed
  rows reported as defects instead of skipped, plus synthetic proofs for each attack). The CI step bodies
  are graded against **21 disarm shapes** by `src/models/twin/ci/step_battery.sh`, which extracts them from
  the workflow instead of testing a hand copy and fails outright if a mutation no-ops. Measured 2026-11-07
  in the pinned image: both honest legs green, every attack red at its named step, 0 mismatches.
  **Deviation from the recommendation above:** no arm64 leg was added. No arm64 value has been measured, and
  registering a row from a run that is being graded is the self-answering gate this repo exists to refuse.
  An arm64 row is a measure-then-register task, not a matrix entry.

### 2.12 Performance — bundle weight concentrated in three vendors
`three-vendor` 1,116 kB raw / 301 kB gzip, `ort.bundle.min` 405 kB, `jspdf.es.min` 399 kB / 130 kB gzip,
`html2canvas` 200 kB, `LineChart` (recharts) 351 kB. `jspdf` + `html2canvas` + recharts together exceed the
entire `index` chunk (309 kB) and are only needed for export/debrief, yet sit in the static preload closure
budgets the CI `Preload-set gate` protects. **Recommendation:** dynamic-import the PDF/html2canvas path at the
button, and consider a `victory`/hand-rolled SVG chart for the debrief. **Effort:** 1–2 days. **Priority:** P2
(first-load cost on the demo machine you hand to a pilot customer).

### 2.13 E2E never exercises the real gateway
`playwright.config.ts` `webServer.command = 'npm run dev'` at `:5173` — **no server process is started**, and
`E2E_STRICT_UNMOCKED` defaults to `1` so an unmocked API call fails loudly rather than silently. That guard is
good design, and it also proves the point: nothing in the pipeline drives a browser against `server.ts`.
Rooms, journal signing verification, JWT expiry and revocation are unit-tested server-side and mocked client-side;
the seam between them is untested. **Effort:** compose job with the real server + one smoke spec, 1–2 days.
**Priority:** P1 — the highest-value new test surface in the repo.

### 2.14 High — the provenance job exists only to be non-blocking
- **Measured:** `.github/workflows/ci.yml` contains exactly **4 steps with `continue-on-error: true`**, and all
  four belong to the job `archival-and-provenance`: *Install Python deps for dataset gates*,
  *build_processed --check*, *verify_ml_corpus*, *check_dataset_provenance*. The job does declare
  `actions/setup-python` (so Python is real there), but every substantive step in it is non-blocking, with the
  comment "non-blocking until datasets/ is a CI asset. Each is continue-on-error so **absence** (not drift)
  does not redden every run."
- **Why that is a defect, not a compromise:** these gates exit non-zero on drift, so absence and drift are
  indistinguishable from outside — the flag added to tolerate a missing 36 GB corpus also silences every
  finding they make. `tools/check_dataset_provenance.py` checks, in its own words, that "a corpus whose
  licence is unknown is not labelled with a permissive-looking licence" (its §5). That is exactly the ESA-ADB
  defect in §2.3, caught nowhere, because the gate that would catch it cannot fail.
- **Evidence it mattered:** `datasets/provenance.yaml:29-30` carried the *correct* ESA-ADB wording the whole
  time while `README.md:350`, `LICENSE:31`, `docs/open-source-licenses.md:69` and four HTTP responses said the
  opposite. The statement was right; nothing compared it to the rest.
- **Fix — split the gate instead of deleting the flag:** (a) a *shape* check that always runs and blocks —
  YAML parses, required fields present, no permissive label on an unknown licence, doc-vs-YAML licence-string
  agreement; (b) a *corpus* check that may skip loudly when `datasets/raw` is absent, reported as **skipped**
  rather than silently green. Then remove all four `continue-on-error` flags and let (a) fail the job.
  **Effort:** 1–2 days including the Python refactor. **Priority:** P1 — the highest-leverage CI change here,
  because it converts a whole class of silent drift into a red build.
- **Interim mitigation shipped today:** `src/server/tests/esaAdbLicenseHonesty.test.ts` runs inside the
  blocking server job, so the ESA-ADB case is now enforced by a gate that can actually fail.

---

## 3. Enhancements and modifications (existing components)

| Component | Change | Benefit | Trade-off | Effort |
|---|---|---|---|---|
| `missionClockFormat.ts` | Route all stamp sites through `CLOCK_3H` / `formatTPlusSeconds`; keep the census test as the gate | one policy for non-finite and width; JSX prose can no longer drift | 2 files are other lanes' ownership | 2–3 h |
| `physicsEngine.ts` ↔ `verify_twin.cpp` | Golden file carries an FP-environment stamp; G6 reports not-evaluated vs failed; 64-bit CI matrix | parity claim becomes reproducible rather than platform-luck | needs a 64-bit runner in CI | 1–2 d |
| Server numeric integrator | RK4 replacing Euler; eclipse entry/exit; ADCS torque ODE; thermal ODE (each a self-contained `verify_twin` assertion) | closes the fidelity gap to the TS authority | must not drift ahead of TS — keep TS authoritative | 4–8 h each |
| `server.ts` | Continue route extraction behind the existing 849-test suite | review-ability; lane contention drops | churn risk; do it in slice PRs | 3–5 d |
| `revokedTokenIds` | Redis SET + TTL, falling back to memory with a loud "single-instance mode" log line | revocation survives restart and scale-out | adds a Redis dependency for dev | 3–4 h |
| Playwright | Add a real-server project; keep mock-only specs as the fast lane | tests the seam, not the mock | CI time +10 min; flake surface | 1–2 d |
| Bundle | Lazy-load export stack; split recharts out of the entry closure | smaller first load on pilot hardware | two-step UX on export | 1–2 d |
| `vault-snapshot` | Authenticated fetch; drop `?raw` | closes §2.4 and keeps the modal working | needs a small server endpoint | 2–3 h |

---

## 4. Advanced features (cutting-edge, unmet need)

1. **Rehearsal dossier as a signed artefact.** Bundle journal chain + fault ledger + counterfactual tree +
   twin-hash into one verifiable document with an external-notary anchor. *Unmet need:* operator certification
   has no portable evidence format today. Highest commercial leverage in the list. (1–2 weeks.)
2. **Human-performance model of the operator, not the satellite.** Per-command latency distributions,
   alarm-response ordering, and confirmation-bias signature per console, from the existing telemetry.
   The repo already measures inject→alarm budgets in e2e — extend the same instrumentation to the human side.
   (2 weeks; needs pilot data — do not ship before the anchor pilot.)
3. **Counterfactual search over histories.** `branchSimulator` handles hand-chosen branches; an automated
   "which single earlier decision most changed the outcome" search (local branch sweep + effect ranking) turns
   debrief from narrative into attribution. (1 week.)
4. **Deterministic cross-platform physics certification.** Extend the G6 idea into a published conformance
   profile: any implementation that reproduces the vector set under the stated FP environment is certified.
   Cheap, unique, and it is the kind of thing that becomes an industry footnote. (2 weeks.)
5. **Federated evaluation that is actually private.** Today the label says "privacy noise σ=1e-4, not formal
   differential privacy" — honest, but the capability is absent. If federated weight sharing is to be marketed,
   clipping + an explicit ε budget is the honest path (WEB-B15's remaining half). (1 week.)

---

## 5. New additions (features/modules/integrations)

- **CISA-style dependency dashboard + `npm audit` gate** (§2.7) — closes the posture gap in a day.
- **Licence-hygiene gate:** scan docs for dataset-name × licence-string pairs and fail on contradictions —
  **started today** as `src/server/tests/esaAdbLicenseHonesty.test.ts` (covers the route source, the constant,
  and `datasets/provenance.yaml` agreement); still to extend across `README.md`, `LICENSE`,
  `docs/open-source-licenses.md` and the remaining three datasets. (1 day for the general form.)
- **Deployment-scope declaration:** a single machine-checked statement of the single-instance limit, surfaced
  in `/api/health` and the README so ARCH-01 cannot be over-sold by accident. (2 h.)
- **Real NOAA/SWPC failure drill in CI:** the four space-weather staleness defects were fixed as Lane 4; keep a
  scheduled test that fakes a dead feed and asserts the HUD badge actually flips. (0.5 day.)
- **Twin conformance page** (public, static): the assertion table, the FP environment, and the exact hash
  recipe. Trust asset for the claim in §1.1. (1 day.)
- **Operator-facing a11y parity for window chrome:** `WindowFrame` already documents keyboard parity for
  move/resize; extend the same to flyout/split — cheap and it is what makes a console usable under gloves/
  fatigue, which is the product's own scenario. (1 day.)

---

## 6. Verification and testing strategy

**Levels that already exist and work:** unit (5,496 passed web / 849 passed server measured), coverage floors
(web lines 88.23 / branches 77.48 against floors 68/58, measured for the first time today; server lines 83.10 /
statements 81.15 / functions 80.85 / branches 73.28 against floors 80/72/73/78 — the server
branches margin is **1.28 points**, so a modest untested branch will legitimately redden the gate; the fix is a
test, not a lower number), build/bundle/asset budgets (17 web CI steps), twin determinism (`ctest -LE parity`
5/5), doc↔code drift gates (`twinCitationDrift`, `missionClockCensus`), e2e (15 specs, unmocked-call guard).

**Not in that list, deliberately:** `ctest -L parity` is **0/2 by design** since §2.11 landed — both parity
entries compare the C++ vector against the TypeScript value line and the two do not match on any measured
platform. It is a red gate that runs, not a green level that exists. Calling it "2/2" (as this document did
before 2026-11-07) was the claim drift §7.1 is about.

**Gaps, in priority order:**
1. **Integration at the browser↔gateway seam** (§2.13) — the only level with zero coverage of a real socket.
2. **Two-instance consistency test** (§2.5) — ARCH-01's acceptance criterion is already written; nobody runs it.
3. **Performance regression gates with numbers, not adjectives** — pin p50/p95 on `/api/spaceweather`, socket
   event latency under 100 rooms, and sim tick cost at 100 Hz, in CI with budgets. `k6ServerHardening.test.ts`
   exists; extend rather than start over. (3 days.)
4. **Security tests with expectations, not absence** — authz matrix per role × route (partial coverage exists),
   token-revocation-after-restart, JWKS shape stability, and a secret-scan on the *repo*, not just CI config. (2 days.)
5. **UAT harness** — a scripted 30-minute operator rehearsal with pass/fail per console decision. This is what
   an anchor pilot actually needs, and it does not exist. (1 week.)
6. **Anti-vacuity audit of canvas-dependent suites** (§2.6, still open) — jsdom's `getContext()` stub returns
   nothing; any three.js assertion under jsdom may be proving only that a render did not throw. This was
   wrongly bundled into the heap diagnosis and is **not** closed by the §2.6 loop fix. (1 day to enumerate.)
7. **A test that never executes is not a gate** — the §2.6 link assertion indexed `links[1]` against a
   `<span>` implementation and had never run, because an earlier test in the same file hung the worker. It
   only surfaced as a `TypeError` once the hang was fixed. Enumerate assertions downstream of any hang-prone
   test: a truncated file hides everything after the hang. (Half a day.)

**The governing principle, extended by this session's work:** a gate that cannot fail is not a gate; a
threshold no job runs is not a gate (the server floors sat unevaluated for weeks until CI called
`test:coverage`); a census in prose is not a gate.

---

## 7. Beyond the categories

**7.1 The real product risk is claim drift, and it is measurable.** This session found eight live instances of
prose contradicting code: the assertion-count table, the `--determinism-only` "only green build" instruction,
the "server has no coverage gate" sentence, the CI comment citing thresholds of 70/60 that the file sets at
68/58, the "96 pre-existing warnings" lint comment against a measured 31, the ARCH-01 /
`ARCHITECTURE_REDESIGN:50` parity attribution, the ESA-ADB licence (§2.3), and the FRESH-CLONE-1 key claim
(§2.8). **All eight are corrected as of this session** — and each was re-measured after correction rather than
assumed. Two observations generalize:
the drift is not random — it clusters where a fix moved code and left the sentence behind (route extraction
moved the Redis selection from `server.ts:651` to `rooms/sessionStore.ts:78`, and the catalog citation moved
with nobody noticing); and the worst instance was not prose at all but a *string served over HTTP* (§2.3),
which is the argument for treating claims as production surface. There is also a stale all-green gate table in
`SESSION_HANDOFF.md` ("web vitest 4,957 passed / 0 failed", "oxlint 0 warnings, 0 errors") against today's
measured 5,511 assertions and 31 warnings — plus 6 *errors* at the start of the day, which §2.1 closed, so the
handoff's "0 errors" cell is now accidentally right while its "0 warnings" cell is still wrong. Nobody re-ran
it, so it kept asserting. The strategic point: for a project whose differentiator is
evidence, **documentation is a production surface** and should get production discipline — schema, tests,
review, CI.

**7.2 "Fixed" is a claim too.** Several prior-catalog findings verified as genuinely closed today: WEB-B13
(`campaignOrchestrator.ts:7` imports a real YAML package; `:827` documents the dead `globalThis.jsyaml` path),
ARCH-07 (the WebGPU module is deleted — `physicsEngine.ts:9`), WEB-B15 (privacy is now labelled
"not formal differential privacy" at all four UI sites), PERF-04/PERF-01 (ESA-ADB IO is async —
`routes/telemetry.ts:476-482` explains the approach, `:620` implements it). Report them as closed so no lane
re-fixes them.

**7.3 The toolchain is a variable in your correctness claims.** 32-bit x87 vs 64-bit SSE2 decided the outcome
of a parity gate (§2.11). Any future claim about bit-exactness must name the platform or it is not a claim.

**7.4 Process risk worth naming:** parallel agent lanes with file-ownership boundaries produce excellent
local discipline and systematic cross-boundary staleness — every "DONE" annotation in `COLLABORATION.md` was
written against a different tree than the one now on disk. Cross-lane contracts need machine checks, not
status prose.

---

## 8. Sequencing

| Order | Item | Why first | Effort |
|---|---|---|---|
| 1 | §2.1 hook-order crash + red lint gate | **done today** — 6 errors → 0, `npm run lint` exit 0 | done |
| 2 | §2.3 ESA-ADB licence (docs **and** four API responses) | **done today** — constant + 6-test honesty gate, red-on-revert proven | done |
| 3 | §2.8 FRESH-CLONE-1 comment | **done today** — prose now matches `keys/.gitignore` | done |
| 4 | §2.14 split the dataset gates, delete the 4 `continue-on-error` flags | stops the whole class of silent drift from recurring | 1–2 d |
| 5 | §2.7 audit + secret scan | cheapest posture win | 2 h |
| 6 | §2.4 vault chunk exposure | must precede a public demo URL | 2–3 h |
| 7 | §2.11 twin golden environment + 64-bit matrix | **done 2026-11-07** — 3 registered FP rows, value line stays TS, per-leg `--require-registered-env`, 64/32 matrix, 21-shape red-proof battery | done |
| 8 | §2.13 real-server e2e seam | largest untested surface | 1–2 d |
| 9 | §2.6 heap ceiling / anti-vacuity canvas audit | restores trust in "green" | 2–4 h |
| 10 | §2.2 clock-stamp call site | **done today** — `formatTPlusSeconds` adopted, census row deleted, gate proved red-on-revert | done |
| 11 | §2.9 JWKS read cache | small, cheap | 1 h |
| 12 | §2.5 revocation store + §2.10 monolith | unblocks scale-out story | 4–6 d |
| 13 | §4.1 signed rehearsal dossier | highest commercial leverage | 1–2 wk |

## 9. Reproducing the numbers in this document

```bash
# sizes
find src/web/src \( -name '*.ts' -o -name '*.tsx' \) | wc -l          # 409
find src/web/src \( -name '*.ts' -o -name '*.tsx' \) -exec cat {} + | wc -l   # 138207
wc -l src/server/src/server.ts                                        # 3851
du -sb src/web/src/data/vault-snapshot                                # 29253
# gates
cd src/web && npx tsc -b && npx tsc --noEmit -p tsconfig.tests.json && npm run lint   # exit 0 / exit 0 / 31 warnings, 0 errors
cd src/web && npm run test:json        # 322 files; heap-exhausted on a 16-thread box — see §2.6
cd src/web && npm run test:coverage    # floors lines 68 / branches 58; measured 88.23 / 77.48
cd src/web && npx vitest run --max-workers=2 tests/unit/missionClockCensus.test.ts \
  src/components/fdir/FDIRChecklistPanel.w59.test.tsx      # 6 + 34 = 40 passed (§2.2)
cd src/server && npm run test:json     # 77 files / 849 tests / 95.77 s
cd src/server && npm run test:coverage # lines 83.10 / statements 81.15 / functions 80.85 / branches 73.28
cd src/server && npx vitest run tests/esaAdbLicenseHonesty.test.ts   # 6 passed (§2.3)
cd src/web && npm run build            # exit 0; built in 18.92s on the first run, 16.48s after §2.2
node tools/generate_health.cjs && node tools/generate_health.cjs --check   # PASS + "matches the measured artifacts"
# twin (§2.11) — the parity legs are RED BY DESIGN; do not "fix" them to green
cd src/models/twin && cmake -S . -B build && cmake --build build --config Release
ctest --test-dir build -LE parity      # 5/5 pass (determinism, fp-env key, artifact, 2 arg guards)
ctest --test-dir build -L parity       # 0/2 — verify_twin_parity AND verify_twin_parity_strict FAIL
./build/verify_twin --fp-env           # this build's env-2: key, e.g. env-2:width=32,math=sse2,...
./build/verify_twin --determinism-only # 55 assertions passed, 0 failed, exit 0
./build/verify_twin --check-golden parity_golden.txt          # 1 value line, 3 env rows, exit 0
./build/verify_twin parity_golden.txt --require-registered-env # 55 passed, 1 failed, exit 1
# the CI job's own bodies, graded against 21 disarm shapes (needs Docker; NOT a CI job):
node src/models/twin/ci/extract_steps.cjs /tmp/od-steps
docker run --rm -v "$PWD/src/models/twin:/twin:ro" -v "$PWD/src/models/twin/ci:/ci:ro" \
  -v /tmp/od-steps:/steps:ro \
  ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852 \
  bash -c 'STEPS_DIR=/steps TWIN_DIR=/twin bash /ci/step_battery.sh'
#   → 2 honest legs green, 21 attacks red at the named step, 0 mismatches
#   (Git-Bash: export MSYS_NO_PATHCONV=1 and pass `cygpath -w` paths to -v)
# scan for the two CI gaps
grep -rnE "npm audit|osv-scanner|snyk|gitleaks|trufflehog|detect-secrets" .github/workflows || echo none
```
