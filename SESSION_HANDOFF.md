# OrbitDeck — Session Compaction Handoff

> Distilled from the Claude Desktop session "Global project topic research"
> (7,441 messages, Aug 25 – Sep 3 2026). That session can no longer run turns:
> after a 429 rate-limit on glm-5.3-flash, every request on muse-spark-1.3-contributor-free
> returned `400 invalid_request_error` (including /compact, which completed 0 turns).
> This file is the replacement for the compaction that never ran. Read it before
> continuing work in a fresh session.

## 1. What the old session accomplished (verified on disk)

### Analysis report — fully executed
- `ANALYSIS_REPORT.md` (403 lines, 8 sections) was written first: 48-item defect
  catalog (12 bugs, 8 perf, 6 security, 8 code-quality, 6 architecture, 8 tech-debt)
  plus strategic/enhancement/testing sections. Every §2 item was then fixed:
  B-01..B-12, P-01..P-08, S-01..S-06, Q-01..Q-08, A-01..A-06, T-01..T-08
  (JWT gating via TOKEN_REGISTRATION_SECRET, CORS wildcard refusal, weightDelta
  finite-validation, Kapton texture Web Worker, PMREM requestIdleCallback, Earth
  64×64 + single-shader atmosphere −23k triangles, Zustand telemetry store,
  unified RateLimiter class, spaceWeatherParser dedup, per-route ErrorBoundary,
  tuning.ts constants, backend vitest suite — the full list is in ANALYSIS_REPORT.md §8).
  This file no longer sits at the repo root: as of 2026-09-21 it lives in
  `_archive/reports/ANALYSIS_REPORT.md` (moved with the other root reports).

### Repo restructured for GIEC submission (partial)
- Old layout `apps/web` + `services/session` → new layout `src/web` + `src/server`
  (+ `src/campaigns`, `src/models`, `src/scenarios`). All import paths were fixed
  and both packages typechecked at the time. **The mandated submission docs were
  never written** — see §3 below.

### GIEC submission answers drafted (in old chat only)
Full answers to the four guideline questions exist in the old transcript:
Sony ELF-SR1 usage plan (book 2 units Oct–Dec), GIEC mentorship asks (SRD-1 SDK
onboarding, MathWorks Simulink advice, incubation track, pitch rehearsal),
Sep–Dec 2026 monthly milestone plan, Demo-day hardware needs. **These answers are
not saved to any file yet** — recover them from the old session if needed.

## 2. The bug that killed the session — root cause and fix

During path-fixing after the restructure, the campaign JSON import in
`src/web/src/components/campaign/CampaignRunner.tsx` broke. The old session
debugged for many turns (tsconfig include, @campaigns alias, resolveJsonModule,
BOM checks) and — critically — made a **temporary diagnostic edit**: it swapped
line 8 to import `../data/mlTrainedModelsMetadata.json` to test whether a
"known-working" JSON import would resolve. The relative path was wrong
(`components/campaign/` → `../data/` points at a nonexistent `components/data/`;
it needed `../../data/`), so even the known-working import "failed", which
misled the session into the wrong theory (that the file was excluded from
compilation). The session died (429 → 400) **before reverting the diagnostic edit**.

**Fix (applied 2026-09-04, this session):** restored the intended import —
the campaign JSON that had been moved into the web package during restructure:

```ts
import campaignJson from '../../data/pslv-c59.json';
```

Verified after the fix: `tsc -b` exit 0, `vite build` succeeds, and all tests
pass — server 31/31, web 69 passed + 2 skipped (100 green total).
`tsconfig.app.json` already has `resolveJsonModule: true` and `include: ["src"]`;
no config changes are needed.

Lesson for future debugging: **never leave a diagnostic edit in place across
turns; revert it in the same turn, and write diagnostic test paths correctly —
a one-level-off relative path looks identical to "the file is being excluded."**

## 3. Current verified state (as of 2026-09-04)

- **Build/tests:** `src/web` tsc -b exit 0 + vite build clean; `src/server`
  vitest 31/31 (`--no-file-parallelism` is required — parallel runs collide on port 4000);
  web vitest 69 pass + 2 skip. Entry chunk is 628 KB after the 3D-viewer lazy-split.
  As of 2026-09-21: entry chunk 308,863 B (build output), web 100 test files /
  1,730 tests, server 31 test files / 371 tests, 10 e2e specs.
- **Machine:** no runaway process today. (The earlier Claude-Desktop-crash incident
  was a `9router` npm-global Node process at ~3500% CPU — unrelated to OrbitDeck,
  gone now. Root `debug.log` has fresh crashpad "crash server did not respond"
  lines from Sep 4 — that's Claude Desktop's own crash reporter, not OrbitDeck.)
- **No git repository.** D:\OrbitDeck has no version control at all.
  *(Corrected as of 2026-09-21: git was initialized after this handoff —
  branch `master` carries 24 commits. There is still no remote configured;
  that remains TD-01 in the issues catalog.)*

## 4. Remaining work (priority order)

> *(Status check as of 2026-09-21: this section is the old session's backlog.
> Most of it landed afterwards — root `README.md`, `docs/` and `ax.md` exist;
> the scenario YAML library shipped at `src/web/src/scenarios/library/`;
> AAR jsPDF export shipped (W26); git was initialized with 24 commits.
> See `GRAND_FLEET.md` for the live work state.)*

1. **Submission docs (blocks GIEC submission, due before Dec 25 2026):**
   root `README.md`, `docs/` folder with 4 markdown files (Technical Stack,
   OSS list with links, Installation guide, Salient features with screenshots)
   and mandatory `ax.md` covering XR + MathWorks + AI integration and developer
   learnings — per `Submission Guideline_Level 2.docx`. None exist yet.
2. **§3 leftovers from the interrupted agent wave** (verify scope in
   ANALYSIS_REPORT.md §3): AAR PDF export (jsPDF — currently absent from
   AfterActionReviewModal), constellation fleet comm-link overlay (absent from
   ConstellationFleetView), physics-engine-to-Web-Worker (only the procedural
   texture worker exists; no `physics.worker.ts`).
3. **§6 leftovers:** only `tests/e2e/fdir.spec.ts` exists (4 more Playwright
   suites planned); `src/server/k6-load.js` exists but the 1000-replay
   deterministic hash runner and adversarial corpus are not built
   (only `scenarioYamlCompiler.test.ts` unit test landed).
   As of 2026-09-21 the e2e suite has grown to 10 specs in `src/web/tests/e2e/`.
4. **Cleanup:** empty duplicate nesting `src/models/models/ml/onnx/`; empty
   `src/scenarios/comms/` and `src/scenarios/thermal/`; stray root files
   (`.tmp_galaxia1/2/3.html`, `debug.log`, `orbitdeck_extracted.txt`);
   `src/web/playwright-report/` artifacts.
5. **`git init`** and an initial commit — nothing is version-controlled.
   Done as of 2026-09-21: git exists with 24 commits on `master`; only a
   remote is missing (TD-01).

## 5. Key paths

| Thing | Path |
|---|---|
| Web app | `src/web/` (Vite + React 19 + R3F; entry 628 KB at the time — 308,863 B as of 2026-09-21) |
| Backend | `src/server/` (Express + Socket.IO; server.ts exports `__test__`, listen gated by `isTest`) |
| Campaign data | `src/campaigns/pslv-c59.{yaml,json}` (canonical) + web copy `src/web/src/data/pslv-c59.json` |
| ML models | `src/models/ml/` (4 joblib + 4 onnx) and C++ twin in `src/models/twin/` |
| Scenario YAMLs | canonical library `src/web/src/scenarios/library/` (4 fault scenarios, 01–04); legacy copies remain under `src/scenarios/{adcs,eps,propulsion}/` (comms/thermal empty) |
| Reports | `_archive/reports/` (as of 2026-09-21): `ANALYSIS_REPORT.md`, `report.json`, `ORBITDECK_COMPLETE_AUDIT.md`, `STRATEGIC_ANALYSIS_2026-08-29.md`, `CODE_REVIEW_2026-08-29.md` |
| Guideline | `C:\Users\dev25\Downloads\Submission Guideline_Level 2.docx` |

Test commands:
- Web: `cd src/web && npx tsc -b && npx vitest run`
- Server: `cd src/server && npx tsc --noEmit && npx vitest run --no-file-parallelism`
