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
> **In the largest published NASA incident-review analysis, human error accounted for 38% of 1,580 Incident Surprise Anomaly reports across JPL's Voyager and Magellan missions (1977–1991)** — Bruno, Welz, Barnes & Sherif, *"Analyzing Human Errors in Flight Mission Operations,"* SOAR 1992; NASA NTRS 19940007062. Modern constellation-era rates are not published; we treat this as directional evidence that operations error is a material (~one-third) contributor, and we instrument our own platform to generate current data.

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
> **India's satellite fleet is expanding sharply and private operators are now flying:** ISRO targets 200+ Indian satellites within ~3 years (fleet-wide incl. government — ISRO Chairman V. Narayanan, BusinessLine Jun 11 2026); IN-SPACe has granted 113 authorizations to 52 non-government entities (Aug 12 2026); private constellations are operational today — Pixxel has 6 commercial Fireflies in orbit (~24 planned), GalaxEye launched Mission Drishti May 3 2026 (India's heaviest private satellite), Digantara's SCOT flies since Jan 2025, Dhruva Space operates full-stack platforms. **Ops staffing reality:** genuine 24/7 console coverage requires ~15–20 FTEs per satellite line (shift multiplication ≈4–5×), at Indian aerospace salaries averaging ~₹8–12 L fully-loaded → **₹1.2–2+ crore/year per ops line is defensible arithmetic**; no published per-satellite benchmark exists.

**Why changed:** Both v1.0 figures failed verification. No source anywhere states "50+ private satellites by 2027"; the fleet-wide 200+ target is not private-only; the largest concrete private constellation plan found is Pixxel's ~24 — below the note's own "36" figure used elsewhere. And a literal 5-person team arithmetically cannot staff 24/7/365 (needs ~15–20 FTEs) while also costing ₹2–4 crore — the two numbers contradicted each other once salary benchmarks (PayScale: aerospace engineer avg ₹7.1L base) were applied.

**Also fix:** Replace named-company lists with the verified status snapshot (Pixxel 6 flying / GalaxEye Drishti flying / Digantara SCOT flying / Dhruva platforms TRL9) and add **Dhruva Space** everywhere customers are listed — v1.0 omitted India's most complete private platform operator.

---

## Claim 5 — OPS-SAT Validation Basis

### ❌ v1.0 said
> "We validate on ESA OPS-SAT public telemetry (anomaly-labeled, designed for this use case)."

### ✅ v2.0 says
> **OPSSAT-AD (Zenodo DOI 10.5281/zenodo.15108715, CC-BY-4.0, ~11k downloads) provides openly downloadable, labeled real telemetry acquired aboard ESA's OPS-SAT CubeSat — among very few public satellite-telemetry datasets with ground-truth anomaly annotations** (arXiv:2407.04730). It validates the *methods* — anomaly detection and FDIR logic — of our digital twin at method level. Caveats stated openly: OPS-SAT deorbited May 22 2024, so data is archived, not live; it comes from one research CubeSat; it validates components, not an end-to-end commercial-bus twin. Complementary open assets: NASA SMAP/MSL Telemanom corpora, Mars Express Power Challenge dataset, Kelvins "OPS-SAT case" competition archives.

**Why changed:** The claim survives but needed three precision fixes that cost nothing to make: mission ended May 2024 ("live telemetry" phrasing must go), the dataset is extracted/labeled features rather than raw streams, and validation scope is component-level methods, not full-twin equivalence. GitHub already shows active third-party reuse (e.g., OPSSAT-Hybrid-FDIR), which strengthens rather than weakens the story.

---

## Summary Table (paste into §2.5)

| # | v1.0 claim | Status | v2.0 replacement |
|---|---|---|---|
| C1 | No commercial browser FDIR platform exists globally | 🟡 absolute form fails | Narrow form + name adjacent players + "closing window" |
| C2 | Operator error ~30% (NASA/ESA reviews) | 🟡 wrong number, wrong attribution | 38%, Bruno et al. 1993, NTRS 19940007062, scoped honestly |
| C3 | 6–12 mo onboarding → 8–10 wks | 🟡 baseline unverified, projection unsourced | Gov baselines cited; commercial number = pilot deliverable |
| C4 | 50+ private sats by 2027; ₹2–4 cr/team | ❌ both refuted | Verified anchors (200+ fleet target, 113 IN-SPACe authorizations, flying constellations); ₹1.2–2 cr/ops-line arithmetic |
| C5 | OPS-SAT public telemetry for validation | 🟡 needs precision | OPSSAT-AD DOI, CC-BY-4.0, method-level validation, archived-not-live |

## New Numbers That Strengthen the Pitch

These were verified during the sweep and belong in the concept note:

1. **$981M** — USSF NITE-STAR training-infrastructure IDIQ (Jul 31 2026, 15 primes incl. Rocket Lab, Boeing, Lockheed). Proof governments pay at scale for exactly this category.
2. **$69.2M** — Slingshot's MENTAT AI mission-rehearsal award (Jul 2026). Proof the category is hot AND proof of the competitive clock.
3. **113 authorizations / 52 entities** — IN-SPACe cumulative count (Aug 12 2026). India demand-side proof.
4. **₹200M+ (~$200M)** — Indian spacetech funding in 2025 after the 2024 dip. Ecosystem momentum.
5. **~11,000 downloads** — OPSSAT-AD dataset. Third-party proof the validation basis is taken seriously.
