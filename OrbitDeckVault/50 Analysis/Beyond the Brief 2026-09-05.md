---
tags: [governance, submission, diligence, risks]
updated: 2026-09-05
---

# Beyond the Brief 2026-09-05

The analysis brief asked for six categories ([[Comprehensive Analysis 2026-09-05]]); this note covers what wasn't asked but materially affects the project's success. Order = urgency.

## 1 · GIEC submission readiness (hard deadline: before Dec 25 2026)

Nothing mandated by the Level-2 guideline exists yet:
- Root `README.md` (repo has none)
- `docs/` with Technical Stack, OSS list with links, Installation guide, Salient features **with screenshots** (the screenshots folder `src/web/docs/screenshots/` is an empty placeholder)
- `ax.md` covering XR + MathWorks + AI integration and developer learnings
- `index.html` still says `<title>web</title>`; web README is stock Vite
- The four guideline answers (Sony ELF-SR1 booking, mentorship asks, Sep–Dec milestones, demo-day hardware) exist **only in a dead chat transcript** — recover or re-derive them now
- CI/tool configs reference the pre-restructure layout (`apps/web`) and a "Vitest 12/12" claim that is false (TD-02) — a reviewer who reads the workflow sees fiction

**Action:** treat submission docs as a P2 feature with an owner and a review pass, not an afterthought at the deadline. Screenshots must show the *fixed* product (order the P0/P1 waves first).

## 2 · Claims-and-evidence integrity (the reputational core)

The codebase ships a cluster of fabricated technical claims — hardcoded fleet telemetry labeled "Real-Time Telemetry Matrix", "NOAA GOES-18 Live Sync" with a fixed F10.7, "Verified Against NASA KDD Benchmark", "Zero Hallucinations", "<18 ms over AWS Mumbai Direct Connect", a certificate "SHA-256" that is a timestamp slice, a fictional twin C API. Individually small; collectively, one diligent reviewer (and GIEC/incubator reviewers *are* diligent) finds them in an afternoon. This risk outweighs any single bug in [[Issue Catalog 2026-09-05]].
**Principle:** every number shown in the product must be either (a) measured at runtime, (b) cited with source, or (c) removed. Keep [[Corrected Claims v2]] as the single source of marketing-safe wording.

## 3 · Version control & repo hygiene (prerequisite for everything)

- No `.git` anywhere: no history, no rollback, no CI, no collaboration. `git init` + initial commit **this week** (with `.env` gitignored first — see C6).
- Repo-root litter: `.tmp_galaxia1/2/3.html`, `debug.log`, `orbitdeck_extracted.txt`, `.verify_verdicts.md` (absorb into the vault, then delete), 6 empty dirs, 508 KB `playwright-report/` unignored.
- **47 GB of datasets in-tree** (ESA-ADB in three forms) with two 18 MB duplicate CSVs. If git is initialized naively, this is a disaster; use `.gitignore` + LFS or external storage, keep hashes + provenance in-repo (N10).
- Duplicate model artifacts (`src/models/ml/onnx/` vs `src/web/public/models/onnx/`) with no sync check (MLF-11).

## 4 · Licensing & data governance (commercial-use blockers)

- **SEC-05:** OPS-SAT case imagery is CC BY-NC-SA on Kelvins vs CC BY on Zenodo mirrors — **do not ship it in the GIEC submission until resolved with ESA**; OPSSAT-AD telemetry (CC BY 4.0) and ESA-ADB (CC BY 3.0 IGO) are cleared.
- Avoid Moirai HF weights (CC-BY-NC) in any ML roadmap; Apache-2.0 Telemanom code is fine.
- `datasets/LICENSE_NOTE.md` is genuinely good — turn it into `provenance.yaml` and evidence attribution obligations per CC-BY-4.0 ([[New Additions 2026-09-05]] N10).
- If the Yamcs bridge (N5) is pursued: AGPL requires isolation — take counsel before wiring it into a commercial product.

## 5 · Accessibility & inclusivity (both an obligation and a market)

All 13 modals lack dialog semantics/focus traps (FEAT-14); the whole app is `select-none` (operators can't copy telemetry values — an anti-pattern in a *training* tool); mission clocks aren't `aria-live`. A shared `Modal` primitive + small shell fixes (~7 h total) open the product to government/institutional buyers where accessibility is a procurement checkbox. Also: no i18n — a Hindi/Tamil UI toggle is a differentiator for the Indian operator market and ISRO-adjacent institutions.

## 6 · Operational readiness (what "pilot-ready" means)

Single-instance, memory-only sessions, console.log logging, no health/metrics surface beyond a config-leaking `/api/health` (SRV-L5). A pilot customer needs: restart survivability (AAR persistence), log triage (pino + IDs), and a status page (N3). None are hard; all are absent. The honest scaling statement for slide decks: "single-region, single-instance today; multi-tenant read-through Redis on the roadmap" — not the current "Redis adapter enabled for horizontal scale" log line, which is false (SRV-H2).

## 7 · Process & knowledge risk

- Critical knowledge lives in dead-session transcripts (the four GIEC answers) and one head-of-line `ISSUES_AND_FIXES.md`. The vault is the right place for durable knowledge — keep migrating (this analysis set is part of that).
- `SESSION_HANDOFF.md` §1 overstates prior fix coverage ("Every §2 item was then fixed" — four were ineffective/stale-dist-shadowed). **Lesson adopted:** verify fixes by test, not by comment; the testing strategy in [[Verification & Testing Strategy 2026-09-05]] encodes this.
- Solo-founder bus factor: git + CI + the vault reduce it; a 30-minute architecture walkthrough recording (for GIEC mentors and future hires) costs nothing and de-risks a lot.

## 8 · Strategic timing summary

| Date | Milestone |
|---|---|
| Sep 7–12 | P0 wave: dist rebuild, role binding, crash guards, authored-scenario fidelity, recovery tails, git init, pickle removal, twin asserts |
| Sep 14–26 | P1: truthful AARs, ML evaluation harness, no-op removal, ESA index async, physics coherence, test rebuild |
| Sep 28–Oct 24 | P2: GIEC docs + screenshots, Docker/CI, a11y, dead-code removal, honest scaling story |
| Oct 26–Dec 18 | P3: server split, Tier-1 advanced features ([[Advanced Features Roadmap 2026-09-05]] A1–A3), pilot-material polish |
| Dec 19–24 | Frozen buffer — submission final check only |
| **Before Dec 25** | **GIEC submission** |
| Monthly | [[Slingshot Watch]] re-check; competitor matrix refresh |

## Links

[[Comprehensive Analysis 2026-09-05]] · [[Issue Catalog 2026-09-05]] · [[Strategic Opportunities 2026-09-05]] · [[Verification & Testing Strategy 2026-09-05]] · [[New Additions 2026-09-05]] · [[Corrected Claims v2]] · [[Slingshot Watch]]
