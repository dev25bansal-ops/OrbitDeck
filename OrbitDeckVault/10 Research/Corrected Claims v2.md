# OrbitDeck — Corrected Claims (v2.0)

**Replaces:** Section 2.5 "Quantified Pain" and all claim citations in Concept Note v1.0 (DOC-OD-CN-001).
**Basis:** Global research sweep of 33 agents / ~2,400 primary-source fetches, Aug 25–26 2026. Every number below was verified against a fetched primary source. Verdicts: ✅ supported · 🟡 partially supported · ❌ refuted.

---

## Claim 1 — The Market Gap

### ❌ v1.0 said
> "No commercial browser-based FDIR rehearsal platform exists globally for the private satellite operator market."

### ✅ v2.0 says
> **Today, no commercially available, browser-based 3D-interactive platform for rehearsing spacecraft fault response (FDIR) is visibly marketed to private satellite operators.** Adjacent products exist — Slingshot Aerospace's Digital Space Twin sells commercial operators browser-based 3D orbital visualization and anomaly analytics (military buyers dominate its training revenue); GMV and CGI build bespoke operator-training simulators as one-off program deliverables; Nominal Systems sells engineering spacecraft simulation. None combines browser delivery + interactive 3D + subsystem fault rehearsal + multi-tenant SaaS sale to private fleets. This is a narrow and closing window — first-mover advantage applies only until an adjacent vendor pivots.

**Why changed:** Direct product-page inspection of every near-miss confirmed the narrow form survives; the absolute form does not. Slingshot's marketing language ("rehearse decisions before acting on orbit") nearly mirrors ours, they are browser SaaS with a free portal trial, and they hold $121M+ in USSF training awards ($27M Jan 2026, $69.2M MENTAT Jul 2026). GMV ships real operator trainers (Columbus Desktop Trainer, orbitSIM) but as institutional program deliverables. Nominal Systems (AU/UK, Seraphim-backed, cloud-hosted simulation) was invisible to our original landscape table.

**Diligence-safe citation set:** slingshot.space/product-dst (fetched Aug 2026); gmv.com SimCraft/OST pages; seraphim.vc/portfolio (Nominal Systems entry); SpaceNews Jul 31 2026 (NITE-STAR $981M).

---

## Claim 2 — Operator Error Rate

### ❌ v1.0 said
> "Industry benchmark (NASA/ESA incident reviews): operator error contributes to ~30% of mission-impacting anomalies."

### ✅ v2.0 says
> **In the largest published NASA incident-review analysis, human error accounted for 38% of 1,580 Incident Surprise Anomaly reports across JPL's Voyager and Magellan missions (1977–1991)** — Bruno, Welz, Sherif & Barnes, *"Analyzing Human Errors in Flight Mission Operations,"* SOAR 1992 workshop proceedings Vol. 2, published Feb 1993; NASA NTRS 19940007062. *(Reconciled 2026-09-21: "1992" = workshop year, "Feb 1993" = proceedings publication, so both year-forms describe one paper; the fetched NTRS abstract lists "Bruno, Welz, Sherif & Barnes," while earlier vault text and the verdict's own rewording used "Bruno, Welz, Barnes & Sherif" — same four authors, order variance noted.)* Modern constellation-era rates are not published; we treat this as directional evidence that operations error is a material (~one-third) contributor, and we instrument our own platform to generate current data.

**Why changed:** Three independent errors in v1.0: (1) the number is 38%, not ~30%; (2) no ESA source attributing any percentage exists — the "NASA/ESA" attribution conflates one JPL study with a nonexistent ESA counterpart; (3) scope is 1977–91 JPL ISA reports, not a current industry-wide rate. Any diligence pass would have caught this.

**How to pitch it honestly:** "A third of things that go wrong trace back to how humans responded, not how hardware failed — per NASA's own largest review. Nobody has measured this for modern smallsat constellations. Our after-action logs will be the first dataset that does." That last sentence converts a stale citation into a product feature.

---

## Claim 3 — Onboarding Duration & Rehearsal Effect

### ❌ v1.0 said
> "Onboarding a new operator currently takes 6–12 months; with rehearsal infrastructure this drops to 8–10 weeks."

### ✅ v2.0 says
> **Operator qualification timelines are long where missions are complex:** NASA targets ~1 year to basic ISS flight-controller certification and documents an 18-month full training flow (NTRS 20080046153, 20100035175); ESA/Astrium ran ATV control-team certification campaigns starting 6 months pre-launch (AIAA 2012-1275590). Commercial smallsat onboarding is unpublished — we will publish the first benchmark from our anchor pilot. **Our hypothesis, to be validated in the pilot:** structured rehearsal cuts time-to-qualified-console materially; the aviation analogue (simulator-mandatory certification) supports the mechanism.

**Why changed:** The 6–12 month baseline had no commercial-fleet source — all verifiable figures come from government deep-space contexts. The "8–10 weeks" outcome figure has zero support anywhere; it was an unsourced projection presented as fact. Counter-evidence exists too: DLR GSOC compresses core spacecraft-ops training into five days for basics — so the honest framing is qualification-for-anomaly-response, not basic familiarization.

**How to pitch it honestly:** Lead with the government baselines (they're impressive), state plainly that commercial numbers don't exist yet, and make generating them a deliverable of the free pilot. "The pilot produces your team's competency baseline" is a stronger close than an invented percentage.

---

## Claim 4 — India Market Size & Ops Cost

### ❌ v1.0 said
> "India will have 50+ private satellites by 2027. A 5-person 24/7 ops team costs ₹2–4 crore/year per satellite."

### ✅ v2.0 says
> **India's satellite fleet is expanding sharply and private operators are now flying:** ISRO targets 200+ Indian satellites within ~3 years (fleet-wide incl. government — ISRO Chairman V. Narayanan, BusinessLine Jun 11 2026); IN-SPACe has granted 113 authorizations to 52 non-government entities (Aug 12 2026); private constellations are operational today — Pixxel has 6 commercial Fireflies in orbit (~24 planned), GalaxEye launched Mission Drishti May 3 2026 (India's heaviest private satellite), Digantara's SCOT flies since Jan 2025, Dhruva Space operates full-stack platforms. **Ops staffing reality:** genuine 24/7 console coverage requires ~15–20 FTEs per satellite line (shift multiplication ≈4–5×), at Indian aerospace salaries averaging ~₹8–12 L fully-loaded → **₹1.2–2+ crore/year per ops line is defensible arithmetic**; no published per-satellite benchmark exists. **Reconciled band (2026-09-21):** range stated **₹2–5 crore/year per ops line** — the adversarial verdict's own arithmetic for the same 15–20 FTEs at ₹8–25 lakh/FTE (`research/claim_verdicts.json:16,18`) — and the v1.0 "₹2–4 crore/satellite × 5 people" basis remains verdict **REFUTED** (`claim_verdicts.json:19`). The ₹1.2–2 cr figure above and ₹0.6–1.5 cr in `india_deepdive.json:146` are sibling bottom-up estimates under different salary/headcount assumptions; none is a published benchmark.

**Why changed:** Both v1.0 figures failed verification. No source anywhere states "50+ private satellites by 2027"; the fleet-wide 200+ target is not private-only; the largest concrete private constellation plan found is Pixxel's ~24 — below the note's own "36" figure used elsewhere. And a literal 5-person team arithmetically cannot staff 24/7/365 (needs ~15–20 FTEs) while also costing ₹2–4 crore — the two numbers contradicted each other once salary benchmarks (PayScale: aerospace engineer avg ₹7.1L base) were applied.

**Also fix:** Replace named-company lists with the verified status snapshot (Pixxel 6 flying / GalaxEye Drishti flying / Digantara SCOT flying / Dhruva platforms TRL9) and add **Dhruva Space** everywhere customers are listed — v1.0 omitted India's most complete private platform operator.

---

## Claim 5 — OPS-SAT Validation Basis

### ❌ v1.0 said
> "We validate on ESA OPS-SAT public telemetry (anomaly-labeled, designed for this use case)."

### ✅ v2.0 says
> **OPSSAT-AD (canonical Zenodo record 10.5281/zenodo.15108715, CC-BY-4.0, 11,131 downloads per the 2026-08-26 record fetch — the 10.5281/zenodo.12588359 cited by two earlier scans is the earlier versioned record of the same dataset, not a second dataset) provides openly downloadable, labeled real telemetry acquired aboard ESA's OPS-SAT CubeSat — among very few public satellite-telemetry datasets with ground-truth anomaly annotations** (arXiv:2407.04730; *Scientific Data* DOI 10.1038/s41597-025-05035-3). It validates the *methods* — anomaly detection and FDIR logic — of our digital twin at method level. Caveats stated openly: OPS-SAT deorbited May 22 2024, so data is archived, not live; it comes from one research CubeSat; it validates components, not an end-to-end commercial-bus twin. Complementary open assets: NASA SMAP/MSL Telemanom corpora, Mars Express Power Challenge dataset, Kelvins "OPS-SAT case" competition archives.

**Why changed:** The claim survives but needed three precision fixes that cost nothing to make: mission ended May 2024 ("live telemetry" phrasing must go), the dataset is extracted/labeled features rather than raw streams, and validation scope is component-level methods, not full-twin equivalence. GitHub already shows active third-party reuse (e.g., OPSSAT-Hybrid-FDIR), which strengthens rather than weakens the story.

---

## Summary Table (paste into §2.5)

| # | v1.0 claim | Status | v2.0 replacement |
|---|---|---|---|
| C1 | No commercial browser FDIR platform exists globally | 🟡 absolute form fails | Narrow form + name adjacent players + "closing window" |
| C2 | Operator error ~30% (NASA/ESA reviews) | 🟡 wrong number, wrong attribution | 38%, Bruno et al., SOAR 1992 procs. (published Feb 1993), NTRS 19940007062, scoped honestly |
| C3 | 6–12 mo onboarding → 8–10 wks | 🟡 baseline unverified, projection unsourced | Gov baselines cited; commercial number = pilot deliverable |
| C4 | 50+ private sats by 2027; ₹2–4 cr/team | ❌ both refuted | Verified anchors (200+ fleet target, 113 IN-SPACe authorizations, flying constellations); range stated ₹2–5 cr/ops-line (bottom-up arithmetic only — the ₹2–4 cr/satellite basis stays REFUTED, claim_verdicts.json:19) |
| C5 | OPS-SAT public telemetry for validation | 🟡 needs precision | OPSSAT-AD DOI, CC-BY-4.0, method-level validation, archived-not-live |

## New Numbers That Strengthen the Pitch

These were verified during the sweep and belong in the concept note:

1. **$981M** — USSF NITE-STAR training-infrastructure IDIQ (Jul 31 2026, 15 primes incl. Rocket Lab, Boeing, Lockheed). Proof governments pay at scale for exactly this category.
2. **$69.2M** — Slingshot's MENTAT AI mission-rehearsal award (Jul 2026). Proof the category is hot AND proof of the competitive clock.
3. **113 authorizations / 52 entities** — IN-SPACe cumulative count (Aug 12 2026). India demand-side proof.
4. **₹200M+ (~$200M)** — Indian spacetech funding in 2025 after the 2024 dip. Ecosystem momentum.
5. **11,131 downloads** — OPSSAT-AD dataset (Zenodo record fetch 2026-08-26, `research/claim_verdicts.json:32`; an earlier APAC scan read 8.5K on 2026-08-25 — both are dated snapshots). Third-party proof the validation basis is taken seriously.

---

## Summary of Corrections — Round 2 (reconciliation with [[Codebase Map — Doc Accuracy Register]] §4, 2026-09-21)

claim / reality / evidence. Where repo evidence is ambiguous, that is stated instead of adjudicated.

| claim (as previously written here) | reality | evidence |
|---|---|---|
| OPSSAT-AD = "Zenodo 15108715" | Canonical record **10.5281/zenodo.15108715**; the **10.5281/zenodo.12588359** cited by two earlier scans is the earlier versioned record of the *same* dataset ("published June 29, 2024 … newer version exists") — one dataset, two version DOIs | `src/scenarios/adcs/ADCS-RW-001.yaml:84`; `research/claim_verdicts.json:32` (direct 15108715 API fetch: pub 2024-06-24, CC-BY-4.0, 11,131 downloads); `90 Archive/huggingface_scan.json:129–133`; `90 Archive/xr_audit.json:176,181` |
| No journal DOI cited here (three variants exist across vault files) | Canonical: **10.1038/s41597-025-05035-3** — the only variant two independent dated checks agree on (2026-08-25/26). Alternates, one source each: s41597-024-03237-0 (`groundsegment_scan.json:180`), s41597-024-03689-1 (`claim_verdicts.json:29`, self-flagged "behind an idp.nature.com redirect wall … unconfirmed"). 2026-09-21 external cross-check: 05035-3 resolves via doi.org; 03237-0 → 404 | `90 Archive/xr_audit.json:176,181`; `90 Archive/huggingface_scan.json:133`; `90 Archive/groundsegment_scan.json:180`; `research/claim_verdicts.json:29` |
| "~11,000 downloads" | **11,131** (record fetch 2026-08-26) with **8.5K** (APAC scan 2026-08-25) as the earlier snapshot — state both with sources, use 11,131 as current | `research/claim_verdicts.json:32`; `90 Archive/apac_scan.json:25` |
| "₹1.2–2+ crore/year per ops line is defensible arithmetic" | Range stated: **₹2–5 crore/year per ops line** (the adversarial verdict's own arithmetic: 15–20 FTEs × ₹8–25 lakh/FTE). The v1.0 "₹2–4 crore/satellite × 5 people" basis is verdict **refuted** — the 15–20-FTE figure survives only inside the verdict's recommended rewording. ₹1.2–2 cr (here) and ₹0.6–1.5 cr (`india_deepdive.json:146`) are sibling bottom-up estimates; no published benchmark exists | `research/claim_verdicts.json:16,18,19`; `research/v2_result_2.json:146` |
| "Bruno, Welz, Barnes & Sherif … SOAR 1992" / short-cite "Bruno et al. 1993" | One publication, two date forms: **SOAR 1992 workshop proceedings Vol. 2, published Feb 1993** (NTRS 19940007062). Author order per the fetched NTRS abstract: **Bruno, Welz, Sherif & Barnes** — earlier vault text and the verdict's own rewording used "Barnes & Sherif"; same four authors, variance noted | `research/claim_verdicts.json:52` (direct NTRS API fetch, 2026-08-26) |
