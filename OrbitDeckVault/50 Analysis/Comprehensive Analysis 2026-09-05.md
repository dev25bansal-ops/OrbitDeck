---
tags: [analysis, master, index]
updated: 2026-09-05
---

# Comprehensive Analysis 2026-09-05

Full-codebase analysis of OrbitDeck performed 2026-09-05: four independent deep audits (Node server, web core, 3D/ML/twin/scenarios, prior-analysis reconciliation), plus a fresh verification run of the build and test suites. This note is the entry point; the detail lives in the six linked notes below.

> **Companion doc in the repo (not in vault):** `D:\OrbitDeck\ISSUES_AND_FIXES.md` (2026-09-05, 45 tracked issues, authoritative for its own namespace). This analysis **confirms** most of it, adds ~70 findings it does not contain, and organizes everything into the six requested categories.

## Verified state (2026-09-05, run fresh)

| Check | Result |
|---|---|
| `src/web` typecheck (`tsc -b`) | exit 0 |
| `src/web` vitest | **69 passed, 2 skipped** (8 files) |
| `src/server` typecheck | clean |
| `src/server` vitest (`--no-file-parallelism`) | **31/31 passed** |
| Version control | **none** — no `.git` anywhere |
| `npm start` target | `dist/server.js` built **Aug 29** — stale vs source (Sep 3), see [[Issue Catalog 2026-09-05]] SRV-C1 |

## Headline verdict

The product demo is genuinely impressive and the verified gap ([[Global Competitor Matrix]]) is real — but three classes of problems currently cap its value: (1) **truthfulness defects** (fabricated AAR metrics, fake benchmark claims, a "verifiable" certificate with no hash), (2) **sim-physics defects** (cleared faults never recover telemetry, a satisfaction-impossible success criterion, battery power accounting that drains SOC in sunlight), and (3) **an ML feature whose detection quality is unmeasured and whose train/serve pipeline is skewed**. All three are fixable before the GIEC submission window (deadline **Dec 25 2026**). Recommended sequencing: the P0 wave in [[Issue Catalog 2026-09-05]] (≈2 weeks) before any new feature work in [[Advanced Features Roadmap 2026-09-05]].

## The six category notes

1. **[[Strategic Opportunities 2026-09-05]]** — market differentiation, competitive moats, measurable improvement targets (Category 1)
2. **[[Issue Catalog 2026-09-05]]** — full defect catalog: severity, repro, effort, dependencies, timeline (Category 2)
3. **[[Enhancement Recommendations 2026-09-05]]** — component-by-component upgrades with approaches and trade-offs (Category 3)
4. **[[Advanced Features Roadmap 2026-09-05]]** — sophisticated capabilities for differentiation (Category 4)
5. **[[New Additions 2026-09-05]]** — new modules and third-party integrations (Category 5)
6. **[[Verification & Testing Strategy 2026-09-05]]** — unit → integration → E2E → perf → security → UAT (Category 6)
7. **[[Beyond the Brief 2026-09-05]]** — what wasn't asked but matters: git/CI, GIEC submission readiness, claims integrity, data governance, accessibility (goes beyond the six categories)

## Top 10 highest-payoff actions (cross-cutting)

| # | Action | Note | Effort |
|---|---|---|---|
| 1 | Rebuild `dist/` + add dist-parity CI gate (closes an open CVSS 8.1 regression path) | Issue Catalog SRV-C1 | 1–2 h |
| 2 | Remove client-controlled `role` from `join_room` (trainee can impersonate instructor) | Issue Catalog SRV-H1 | 1 h |
| 3 | Make custom-authored scenarios inject their authored fault (BUG-01 family) | Issue Catalog FEAT-2 | 4 h |
| 4 | Implement recovery tails so cleared faults restore telemetry (scenario success criteria currently unsatisfiable) | Issue Catalog WEB-B2 | 3–4 h |
| 5 | Wire real FDIR timings into campaign AARs (AARs are currently synthetic) | Issue Catalog FEAT-6 | 3 h |
| 6 | Add labeled ML evaluation + fix train/serve normalization skew | Issue Catalog MLF-2/3 | 8–12 h |
| 7 | Fix ground-track polyline scaling + impossible latitude model | Issue Catalog FEAT-17/18 | 1.5 h |
| 8 | Implement or remove `PAYLOAD_OVERCURRENT` (silent no-op with critical alarm) | Issue Catalog FEAT-1 | 2 h |
| 9 | `git init` + `.gitignore` `.env` + strip pickle.load (SEC-02/03) | Beyond the Brief | 2 h |
| 10 | Write the GIEC submission docs (README, docs/, ax.md) — none exist | Beyond the Brief | 2–3 d |

## Links

- Build context: [[Build Plan — Technical]], [[OrbitDeck Implementation Specification]]
- Competition: [[Global Competitor Matrix]], [[Slingshot Watch]]
- Claims discipline: [[Corrected Claims v2]]
