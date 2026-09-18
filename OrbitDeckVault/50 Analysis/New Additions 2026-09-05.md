---
tags: [integrations, additions, tooling]
updated: 2026-09-05
---

# New Additions 2026-09-05

Category 5 of the [[Comprehensive Analysis 2026-09-05]]: new modules, components, and third-party integrations that add tangible value. Chosen to fit the existing four-layer architecture ([[Build Plan — Technical]]) and the two-person, pre-seed reality — nothing here requires a platform team.

## Engineering infrastructure (foundations first)

### N1 · Git + GitHub Actions CI (blocks everything else)
`git init` with a proper `.gitignore` (add `src/server/.env`, `datasets/` via LFS or exclusion, `playwright-report/`, `test-results/`, dist). One workflow: typecheck both packages → vitest suites → `vite build` → **dist-parity assert** (grep `TOKEN_REGISTRATION_SECRET` in fresh dist) → `vite build` bundle-size budget.
- **Value:** the stale-dist Critical (SRV-C1) becomes structurally impossible; every fix in [[Issue Catalog 2026-09-05]] gets a paper trail. **Effort:** 0.5–1 day.

### N2 · Docker + compose
`web` (static, nginx) + `server` + Postgres + Redis, one `docker compose up` demo environment matching Mumbai prod topology. The COMPLETE_AUDIT T-13 gap.
- **Value:** reproducible demos on any machine; deployment artifact for the ISTRAC/GIEC pilot conversations. **Effort:** 1 day.

### N3 · Observability stack: pino + OpenTelemetry + Grafana Cloud free tier
Structured logs with request/session IDs, a `/metrics` endpoint, and a single Grafana dashboard (sessions, socket fanout p95, limiter rejections, spaceweather cache hit rate, ONNX inference latency).
- **Value:** pilot customers ask "how do we know it's healthy?"; also debugs the event-loop stalls (SRV-H6). **Effort:** 1–2 days.

## Product integrations

### N4 · OpenMCT (NASA Ames, Apache-2.0) — telemetry views
Embed or mirror OpenMCT's telemetry-table/plot vocabulary rather than rebuilding every chart: it defines the operator-table UX mission-control people already know. Lightweight option: adopt its telemetry API shape for the server so a future OpenMCT mount is a config change.
- **Value:** instant credibility with ops audiences; free, license-clean (note: keep ~22.x, check plugin set). **Effort:** 2–3 days for the API alignment; full embed later.

### N5 · Yamcs (Space Applications Services, AGPL) or OpenC3 COSMOS (MIT) bridge
A read-only adapter: pull real ground-system telemetry (Yamcs WebSocket/COSMOS API) into the rehearsal as the "live mission" source, so operators rehearse against *their own* telemetry streams. This is the single strongest enterprise integration hook — it converts OrbitDeck from a simulator into a rehearsal layer for existing ops.
- **License note:** Yamcs is AGPL — keep it server-side and isolated, or prefer COSMOS Core (MIT). Decide with counsel; fits [[Beyond the Brief 2026-09-05]] governance.
- **Value:** the wedge into operators already running ground software; directly answers "does it integrate with what we have?". **Effort:** 1–2 weeks. (STRATEGIC_ANALYSIS recommended this too — it remains the right call.)

### N6 · CesiumJS — real Earth for orbital context
Swap the SVG ground track for (or supplement it with) a Cesium globe: true day/night terminator, station footprints, orbit traces. Keep the SVG map as the low-GPU fallback (it needs FEAT-17/18 fixed anyway).
- **Value:** "real ephemeris on a real globe" screenshots; pairs with A7 live TLEs in [[Advanced Features Roadmap 2026-09-05]]. **Effort:** 3–4 days. Trade-off: +1 heavy dependency — lazy-load it.

### N7 · AuthN/Z + billing for the pilot funnel
Clerk or Supabase Auth for operator/instructor identity (replaces the hand-rolled JWT issuance for *user* identity; keep the server JWT for socket sessions), Postgres persistence for AAR records and scenario progress (the persist hook point already exists), Razorpad/Razorpay for INR pilot invoicing (Stripe if USD-first).
- **Value:** unlocks real pilot onboarding, tenancy, and the "first paying customer in 12 months" commitment. **Effort:** 1 week total. Trade-off: vendor lock-in — keep the boundary behind one `authService` module.

### N8 · jsPDF done properly (real certificate export)
Either use the already-installed jsPDF to render the qualification certificate with a **real** SHA-256 over the AAR record (WebCrypto `crypto.subtle.digest`) and a QR linking to a verification endpoint, or remove the fake hash line (FEAT-4).
- **Value:** the verifiable-credential differentiator ([[Strategic Opportunities 2026-09-05]] P5) for ~1 day of work.

### N9 · Storybook (optional, cheap)
For the modal library created in [[Enhancement Recommendations 2026-09-05]] §7 — component-level visual QA and a living style guide for the GIEC "salient features" screenshots.
- **Effort:** 0.5 day setup; use only if the modal refactor lands.

## Data & content additions

### N10 · `processed/` dataset pipeline + provenance manifest
Populate the empty `datasets/processed/` with the actual derived artifacts (Telemanom features, OPSSAT-AD splits, evaluation outputs), a `provenance.yaml` (source, license, DOI, fetch date per asset), and deduplicate the 18 MB segments CSV + archive the unused 47 GB ESA-ADB forms (DAT-1, TD-05, SEC-05 note).
- **Value:** diligence-ready data governance; smaller repo; license audit takes minutes. **Effort:** 1 day + a data-deletion decision.

### N11 · Scenario package format + 8 new scenario files
JSON Schema for the scenario DSL (compile-time validation replacing the drifting hand-guards, S-2), plus the Tier-1 library from [[Advanced Features Roadmap 2026-09-05]] A1. Add the missing COMMS/THERMAL scenarios (S-6) so the authoring subsystem dropdown stops lying.

### N12 · FOD rulebook completeness
`FlightOpsRulebookModal` has zero THERMAL rules (FEAT-11) and suggests commands the twin rejects (BUG-04): add THERMAL/COMMS rule sets and a command-validity lint that cross-checks rulebook commands against the twin's implemented telecommand set in CI.

## Smaller high-value add-ons

| Addition | Value | Effort |
|---|---|---|
| `axe-core` + Playwright a11y assertions on all modals | accessibility proof, catches FEAT-14 regressions | 0.5 d |
| `@vitest/coverage-v8` (thresholds are configured but the provider isn't installed — `test:coverage` fails today) | make coverage real | 0.25 h |
| StrykerJS mutation testing on physicsEngine + campaignOrchestrator | kills tautological tests (TD-01) | 1 d |
| `msw` (already installed, unused) to mock NOAA/CelesTrak in server tests | removes live-network test flakiness (SRV-M3) | 0.5 d |
| Renovate/Dependabot + `npm audit` gate | supply-chain hygiene (L-14, SEC-06) | 0.5 d |
| `standard-version`/changesets + CHANGELOG | demo-day credibility; release notes for GIEC | 0.5 d |
| `index.html` real title/description/favicon metadata (today: `<title>web</title>`) | first impression; SEO/OG for the demo link | 0.2 h |

## Sequencing

1. **Now (P0–P1):** N1, N8, N12 (validity lint), `@vitest/coverage-v8`, msw — small, unblock trust.
2. **Sep 28–Oct 24 (P2):** N2, N3, N7, N10, N11 — pilot-readiness.
3. **Post-GIEC:** N4, N5, N6, Storybook, mutation testing at scale, Renovate.

## Links

[[Comprehensive Analysis 2026-09-05]] · [[Issue Catalog 2026-09-05]] · [[Enhancement Recommendations 2026-09-05]] · [[Advanced Features Roadmap 2026-09-05]] · [[Verification & Testing Strategy 2026-09-05]] · [[Beyond the Brief 2026-09-05]] · [[Build Plan — Technical]]
