# OrbitDeck Startup Research Sweep — 2026-10-17 (Fresh Run)

Run date: 2026-10-17. Scope: fresh open-web sweep + gap analysis vs. existing
coverage (Global Landscape Report Aug 2026, Competitor Matrix Oct 2026,
Data Assets 2026-10-16/17, Slingshot Watch 2026-10-16).

**Method / caveats (read first):**
- **WebSearch was fully down for this entire run — 6/6 queries returned zero results**
  (queries: "satellite digital twin startup funding 2026 space operations SaaS",
  "CubeSat challenge 2026 student satellite mission operations",
  "space tech startup funding round October 2026", "satellite anomaly detection
  hugging face dataset", "space tech startup funding round October 2026" (retry),
  "satellite" (control query)). All discovery therefore ran via direct fetches:
  arXiv export API, Hugging Face API, Hacker News Algolia API, Google News RSS
  feeds (same channel the Aug 2026 sweep relied on), and direct site fetches.
- **Failed fetches (logged, not silently dropped):** Kaggle dataset search pages
  (JS-rendered, zero data in two attempts); reddit.com + old.reddit.com (blocked);
  defensenews.com worker-shortage article (404 direct — headline/date verified via
  HN Algolia listing); ccsds.org/publications (no dated content); ccsds.org/news
  (404); ESAs CubeSat Hands-On Training Week 2026 direct URL (404 — item verified
  in Google News RSS); USNA CubeSat Developers Workshop 2026 direct URL (404 — item
  verified in feed); atlasspaceoperations.com / atlasspaceops.com (DNS fail —
  covered via Google News RSS). arXiv API returned 429 twice, succeeded twice.
- Consequently **negative results from this run are weak** (search engine was blind);
  positive results below were each seen in a fetched page or API response.
- Google-News-only items cite the feed query URL (appendix A) + headline + outlet +
  date; they are real RSS items fetched 2026-10-17, but the RSS redirect URLs are
  opaque, so feed URL is the citable artifact.

---

## 1. Executive Summary — what changed since existing research

1. **Two funded SaaS ops platforms + one YC entrant were missing from the Aug 2026 matrix.**
   Leanspace raised a €10M Series A (Nov 2025) for "software-defined satellite
   operations" (leanspace.io, fetched). ATLAS Space Operations was acquired by
   York Space Systems' parent (Jul 2025) and keeps expanding ground capacity
   (Rwanda antenna #2, Sep 2026). Constellation Space (YC W26) launched in Jan 2026
   doing physics+ML satellite RF-failure prediction with federated learning
   (Launch HN, 48 pts). None do FDIR rehearsal — the narrow C1 gap still holds —
   but the ops-software layer is consolidating fast, which changes who we
   integrate with vs. who we warn about.
2. **The funding window widened well beyond the India-only picture in the vault.**
   Global space-startup funding reportedly hit a record **$20.8B in Q3 2026**
   (The American Bazaar / Swarajya, Oct 14 2026, via Google News — secondary,
   REPORTED), with Reuters (Jul 16 2026) tying continued strength to a
   **SpaceX IPO** (headline as printed; unverified detail). In India: Pixxel raised
   **$100M Google-backed** (Reuters, Sep 6 2026); the **₹1,005 crore national
   space VC fund** is now "finally moving" (Apr 2026); and a **state-government
   direct-investment pattern** emerged (Tamil Nadu investing ₹25 crore in Agnikul,
   Business Standard, Mar 14 2026).
3. **The academic frontier jumped in two ways the vault's paper table (mostly
   pre-2024) doesn't capture:** (a) JPL published an **agentic-AI anomaly-detection
   case study for the Deep Space Network** (arXiv 2508.21111, 2025) and a 2026
   benchmark study on making AD **deployable** on ESA-ADB (2607.07335); (b) a
   ~1.5-year **LLM-as-spacecraft-operator lineage** is now a citable arc
   (2404.00413 KSP chase → 2408.08676 fine-tuning → 2601.04334 GRPO →
   2605.24573 AstroMind benchmark → 2610.01093 OrbitTAMP, Oct 2026). OrbitDeck's
   voice co-pilot / ADV features can now be framed inside — and later extended
   into — this literature.
4. **University-CubeSat pain points are now documented, not assumed.** A 232-point
   HN thread (85 comments) around Geerling's "CubeSats as learning tools" (Sep 2025)
   contains exactly the demand signal OrbitDeck targets: failures from "lack of
   testing" and team turnover, no reusable baseline ("covers 80% of academic
   CubeSat use cases"), LibreCube "not flight-ready", command-protocol security
   fears. 2026 program expansion is real (Cal Poly 13th sat, CU Boulder launches,
   ASU, Calvin/UCSC new programs) and **ESA Academy runs a CubeSat Hands-On
   Training Week with a 2026 application call (Jun 2026)** — a named channel.
5. **Space weather got operational-grade infrastructure, which de-risks our
   "storm scenario" packs.** Met Office's SOLAR-1 model went operational
   (Jun 15 2026, "landmark moment"); NOAA shipped a new Space Weather Portal
   (Sep 2025); and three **ready-made HF datasets** (NOAA SWPC indices since 1957,
   ESA DONKI CME/event catalog, CelesTrak Kp/F10.7) now exist for training and
   scenario triggering. SpaceNews (Mar 2025) documents that **satellite operators
   explicitly want better space-weather models** — the Drishti-class (Jul 2026)
   storm scenario can be built on real dated events, not synthetic ones.

---

## 2. Per-Domain Findings

Relevance 1-10 to OrbitDeck; Priority H/M/L = act this month / quarter / backlog.

### 2.1 Competitors & market

| # | Finding | Source | Rel | Pri |
|---|---|---|---|---|
| C1 | Leanspace (UK): "The Software Platform for Satellite and Ground Segment Operations"; tools incl. C2 IOD/Pro, Pass Orchestrator, Synoptics Monitor, Test Data Manager, Ground Station M&C; partners Clearspace, Prométhée, Look Up, Infinite Orbits, Quantum Space; **€10M Series A (SpaceNews, Nov 17 2025)** | https://leanspace.io (fetched) + feed F5 (SpaceNews item) | 8 | H |
| C2 | **ATLAS Space Operations acquired by York Space Systems parent (Jul 18 2025)**; GSaaS + ground-software; second Rwanda antenna activated Sep 29 2026 (equatorial capacity doubled); US Space Force test/training program (Aug 2026); $15M raise Sep 2024 | Feed F5 (PR Newswire/Via Satellite/SpaceNews/SatNews items) | 8 | H |
| C3 | **Constellation Space (YC W26)** — "AI for satellite mission assurance": predicts RF link outages 3-5 min ahead (>90% claimed), physics sim + ML + **federated learning**, founders ex-SpaceX/Blue Origin/NASA; pain points discussed: dashboard-only ops, manual rerouting, fixed link margins, scaling | https://news.ycombinator.com/item?id=46721933 (fetched) | 9 | H |
| C4 | Quindar (already tracked) now **flying mission control for Starfish's Otter missions** (Via Satellite, Feb 6 2026) — concrete ops-contract proof, automation substitute deepening | Feed F1 (Via Satellite item) | 5 | M |
| C5 | Record **$20.8B global space-startup funding Q3 2026**, infra-weighted (The American Bazaar / Swarajya, Oct 14 2026) — REPORTED, secondary | Feed F4 (both items) | 7 | M |
| C6 | Reuters: funding "holds near record highs **as SpaceX IPO draws new investors**" (Jul 16 2026) — headline-level; if real, IPOs open a retail/ESG investor class for space SaaS | Feed F4 (Reuters item) | 6 | M |
| C7 | "Space industry lacks workers needed to rebuild satellites lost in war" (Defense News, Sep 4 2026; 44 HN pts) — workforce-gap report; direct URL 404'd, headline+date verified via HN | https://www.defensenews.com/industry/techwatch/2026-09-04/space-industry-lacks-workers-needed-to-rebuild-satellites-lost-in-war-report-says/ (via https://news.ycombinator.com, item found in HN Algolia) | 7 | M |
| C8 | GMV building the **core ground control platform for Poland's CAMILA constellation** (SatNews, Jun 15 2026) — incumbent reaching into sovereign-constellation C2 | Feed F1 (SatNews item) | 5 | L |
| C9 | Shield AI **partners with Sedara** (SpaceNews, Dec 3 2025) — AI-autonomy + sim vendor adjacency in defense; Sedara = sim/training platform, potential entrant path | Feed F5 (SpaceNews item) | 4 | L |
| C10 | deltaVision (€10.2M, Jul 2026) "cardiovascular system for spacecraft" — thermal/EPS subsystem vendor, scenario-content source, not competitor | Feed F4 (EU-Startups item) | 3 | L |

### 2.2 University CubeSat programs & student demand

| # | Finding | Source | Rel | Pri |
|---|---|---|---|---|
| U1 | **HN thread (232 pts, 85 comments)** on CubeSats as learning tools: university failures stem from "lack of testing" and team turnover; multiple posters call for a reusable baseline covering "**80% of academic CubeSat use cases**" (power, telemetry, storage, ops, safety); LibreCube named as "not flight-ready"; command-protocol security fears (secrecy-based protocols, dangerous debug ops, key loss = unreachable spacecraft) | https://news.ycombinator.com/item?id=45249878 (fetched) + https://www.jeffgeerling.com/blog/2025/cubesats-are-fascinating-learning-tools-space (fetched) | 10 | H |
| U2 | **ESA Academy "CubeSat Hands-On Training Week 2026" — application call open** (ESA, Jun 15 2026; 2025/2024 editions also confirmed) — an existing European training channel OrbitDeck could partner with or feed | Feed F2 (ESA items; direct URL 404'd) | 9 | H |
| U3 | **USNA "CubeSat Developers Workshop 2026"** (USNA News, Apr 21 2026) — US military-academic pipeline for CubeSat developers | Feed F3 (USNA item; direct URL 404'd) | 6 | M |
| U4 | 2026 student-program expansion cluster: **Cal Poly 13th CubeSat (Apr 2 2026)**, CU Boulder CANVAS (Apr 7) + AEPEX/COSMO (Mar 30) launches, ASU "CubeSat project propels students forward" (Jul 28), **Calvin University launches program (Mar 25)**, UC Santa Cruz first student-built sat (Aug 25), Wichita State, MARMOTSat (U Victoria, Jul 7) | Feed F2 (Cal Poly/CU Boulder/ASU/Calvin/UCSC items) | 7 | M |
| U5 | **ISRO opened a free student space hackathon** (apply by Jul 1, 2026; Jun 14 2026) — India student channel, likely relevant to Tamil Nadu GTM | Feed F3 (indianpaycalculator.in item) | 7 | M |
| U6 | Nuri 5th launch: 5 microsats deployed, **one CubeSat stuck** (KeepTrack, Oct 10 2026) — live failure case usable in scenario library ("anomaly day 0" drills) | Feed F2 (KeepTrack item) | 5 | L |
| U7 | "A Guide to CubeSat Mission and Bus Design" open textbook (Hawaii OER, Apr 2026, 87 HN pts) — curriculum anchor we can align scenario content with | https://pressbooks-dev.oer.hawaii.edu/epet302/ (in HN Algolia results) | 4 | L |

### 2.3 Research papers (2025-2026, arXiv IDs verified via API fetch)

| # | Finding | Source | Rel | Pri |
|---|---|---|---|---|
| P1 | **Automating the DSN Data Systems: Adaptive Anomaly Detection through Agentic AI** (Chou, Locke, Soldan — JPL; 2025-08-28) — the marquee "agents flag and explain DSN faults" case study | https://arxiv.org/abs/2508.21111 | 9 | H |
| P2 | **Toward Deployable Satellite AD: Benchmark Study on Large-Scale ESA-ADB** (Nguyen, Rozenberg, Zhu; 2026-07-08) — directly comparable to our detector work; "deployable" framing matches our ONNX-in-browser story | https://arxiv.org/abs/2607.07335 | 9 | H |
| P3 | Structure-Aware Unsupervised AD for Spacecraft Telemetry with **Adaptive EVT Thresholding** (Alcarria, Sánchez, Sempere; 2026-09-09) — monthly retraining, label-free; candidate baseline vs our IsolationForest set | https://arxiv.org/abs/2609.10017 | 8 | M |
| P4 | Hierarchical Ensemble Pipeline for AD in ESA Satellite Telemetry (Allegrini, Pompei; 2026-04-22) — leakage-safe validation discipline worth copying into our eval metadata | https://arxiv.org/abs/2605.06681 | 7 | M |
| P5 | **LLM-as-operator lineage:** "Language Models are Spacecraft Operators" (2024-03) → fine-tuning for KSP control (2024-08) → "LLMs as Autonomous Spacecraft Operators in KSP" (2025-05) → GRPO reasoning for attitude/motion (2026-01) → **AstroMind benchmark** (2026-05) → **GUIDE: LLM-Driven Spacecraft Operations** (2026-03) → **OrbitTAMP** (2026-10-01) | https://arxiv.org/abs/2404.00413, /abs/2408.08676, /abs/2505.19896, /abs/2601.04334, /abs/2605.24573, /abs/2603.27306, /abs/2610.01093 | 9 | H |
| P6 | ASTREA: **Agentic Intelligence for Orbital Thermal Autonomy on the ISS** (2025-09) — onboard LLM supervisor precedent for "AI co-pilot you must supervise" training modules | https://arxiv.org/abs/2509.13380 | 7 | M |
| P7 | **Digital Twin Satellite Networks: A Paradigm for Resilient Operations** (Alhassan, Hu; 2026-08-13) — closed-loop LEO telemetry twin, closest academic cousin to our product framing | https://arxiv.org/abs/2608.12865 | 7 | M |
| P8 | Physics-constrained graph-based thermal networks for **spacecraft digital twins** (Sosta, Ciancarelli, Marini; 2026-05-27); Weighted Flow Matching + UKF for spacecraft DT parameter estimation (2026-05-16) — methods for improving our thermal-subsystem twin fidelity | https://arxiv.org/abs/2605.28452, https://arxiv.org/abs/2605.17146 | 6 | M |
| P9 | On-board Telemetry Monitoring in Autonomous Satellites (2026-04-09) — explainable on-board **reaction-wheel fault localization** (our ADCS-RW-001 scenario's academic cousin); Edge-device AD for spacecraft telemetry (2026-03-31) — supports our onnxruntime-web claims | https://arxiv.org/abs/2604.08424, https://arxiv.org/abs/2603.29375 | 7 | M |
| P10 | A Practical Framework for **Incremental Testing and Technology Maturation of Spacecraft Autonomy** (eess.SY, 2026-10) — fresh (this month) | https://arxiv.org/abs/2610.20433 | 5 | L |
| P11 | **Cognitive Radio for Satellite TT&C: A General Dataset Using SDR** (Nature, 2026-04-10) — TT&C dataset publication in Nature; signals academic investment in TT&C test data | Feed F6 (Nature item) | 5 | M |

### 2.4 Funding & grants (global, not just India)

| # | Finding | Source | Rel | Pri |
|---|---|---|---|---|
| G1 | **Pixxel raises $100M, Google-backed** (Reuters, Sep 6 2026; multiple outlets) — largest Indian private-EO raise; Allied Orbits fleet = rehearsal demand | Feed F4 (Reuters/TradingView items) | 9 | H |
| G2 | **India's ₹1,005 crore space VC fund "finally moving"** (MoS Jitendra Singh; Apr 2 2026) — national-level capital now available for spacetech | Feed F4 (LinkedIn item) | 8 | H |
| G3 | **Tamil Nadu state govt to invest ₹25 crore in Agnikul Cosmos** (Business Standard, Mar 14 2026); Agnikul also ₹150 cr @ $500M (Nov 2025) — **state-government direct investment is a new pattern** and TN is our home state | Feed F4 (Business Standard / The Hindu items) | 8 | H |
| G4 | **ESA BIC network active in 2026:** Switzerland 20th cohort (May 20 2026, 6 startups), **6 UK startups onboarded (Mar 10 2026)**, new BIC office in Euskadi (May 2 2026), Space Park Leicester running an ESA BIC call (Jul 11 2026) — named application channels | Feed F7 (Startupticker/INN/Capital-Riesgo/Love Business items) | 7 | H |
| G5 | Europe's **new €5B / ~$6B fund's first bet is a Finnish space startup** (Bloomberg/The Star, Aug 5-6 2026) — large-fund appetite for space deep-tech | Feed F4 (Bloomberg/The Star items) | 5 | M |
| G6 | **UK Space & Defence Gateway opened by the King (Jul 14 2026)**; UKRI "UK space tech start-ups drive productivity" (Jul 16 2026); DeepTech Catalyst named among Europe's leading hubs (Feb 27 2026) — UK route-to-market is real if EU expansion is pursued | Feed F7 (UKRI/GOV.UK items) | 4 | L |
| G7 | Space-weather market context: SOLAR-1 (Met Office) **operational Jun 15 2026** — "landmark moment for space weather forecasting"; market report 2026-2035 (Jul 2026) | Feed F8 (Met Office / Global Market Insights items) | 6 | M |
| G8 | Sanyark Space (Masters' Union student-founded) **$2M for NAV-COM satellite** (ET Education, Sep 26 2026); Satlabs Rs 9 cr (Feb 2026) — student-founder funding norm in India is ~$1-2M | Feed F3 (ET Education item), Feed F4 (Indian Startup News item) | 4 | L |

### 2.5 Standards, datasets & ecosystem tooling

| # | Finding | Source | Rel | Pri |
|---|---|---|---|---|
| S1 | CCSDS 2026 activity: **Fall 2026 meetings Oct 2026, Matera, Italy**; in-review documents incl. **131.0-P-5.1 (Space Packet)**, 211.0-P-6.2 / 211.1-P-4.2 / 211.2-P-3.2 (space radio), 235.1-R.1, 506.1-P-1.1, 520.1-P-1.1, 722.1-P-1.1, 902.11-R-1, 922.4-R-1 — no dated release announcements found (publications page has none) | https://www.ccsds.org/ (fetched 2026-10-17) | 5 | M |
| S2 | **Three new HF space-weather datasets** (see §4): NOAA SWPC indices since 1957, ESA **DONKI** CME/storm catalog, CelesTrak Kp/F10.7 — usable for scenario triggering and model training | HF API (fetched) — §4 | 8 | H |
| S3 | **PhiSat-2 Database 2025** on HF (1,147 DL) — on-board anomaly detection data from a CubeSat (maritime EO); newest public on-orbit AD corpus found this run | https://huggingface.co/datasets/sirbastiano94/anomaly-detection | 8 | H |
| S4 | LEO debris trajectory dataset (100k rows; paid 5M-row bundle advertised) — small but the only debris-trajectory set found on HF | https://huggingface.co/datasets/Synthis-Med-Labs/low-earth-orbit-debris-trajectories-100k | 4 | L |
| S5 | **Planet Labs' open satellite feed** (192 HN pts, Sep 2026) — public data release pattern by a mega-operator; distribution channel lesson | https://tech.marksblogg.com/planet-labs-open-satellite-feed.html (in HN Algolia results) | 4 | L |
| S6 | **Google Project Suncatcher** prototype AI satellite in orbit (85 HN pts, Oct 2 2026) — big-lab interest in on-orbit AI; our "operator supervising AI" angle gets macro tailwind | https://blog.google/innovation-and-ai/models-and-research/google-research/project-suncatcher-prototype/ (in HN Algolia results) | 5 | L |
| S7 | Kaggle: **unreachable for automated listing** (JS-only in 2 attempts) — Kaggle dataset front remains un-swept; needs manual pass | kaggle.com/datasets?search=satellite (fetched, no data) | — | M |

### 2.6 Social signals (HN; Reddit blocked)

| # | Finding | Source | Rel | Pri |
|---|---|---|---|---|
| T1 | HN "satellite ops" discussion clusters on: **dashboard-only operations, manual rerouting, fixed link margins, scaling pain** (Constellation thread); **verification/testing gaps and team turnover** in student teams (Geerling thread); worker shortage in industry (Defense News thread) | Three HN items above (U1, C3, C7) | 9 | H |
| T2 | No substantive HN threads found on "cubesat operations" ground software specifically (30-item Algolia pull was hardware/educational) — the ground-software ops niche is quiet on HN, loud in news feeds | HN Algolia (fetched) | 4 | L |
| T3 | Reddit (r/CubeSat) blocked for automated fetches both on www and old — **community pain-point front is single-sourced to HN; treat with care** | (fetch failure, logged) | — | M |

---

## 3. Gaps vs Existing Research

What the Aug 2026 landscape + Oct 2026 matrix **do not** contain, and this run adds:

1. **Leanspace, ATLAS/York, Constellation Space** — none in the competitor matrix.
   All three are ops-layer SaaS; none claim subsystem FDIR rehearsal, so the C1
   narrow gap statement survives, but the matrix needs three new rows (done above;
   vault update is a quick win).
2. **Global (non-India) funding & grant inventory** — vault funding is India-only.
   Added: Q3-2026 record funding, ESA BIC 2026 cohorts, UKRI/Gateway, Europe €5B
   fund, state-government (TN) investment pattern, ISRO student hackathon.
3. **New HF datasets since the 2026-10-16 license sweep** — 3 space-weather sets
   (incl. ESA DONKI event catalog) + **PhiSat-2 Database 2025** (on-orbit AD) +
   LEO debris trajectories. The 10-16 sweep was models-focused; datasets were not
   re-scanned.
4. **Kaggle remains a true blind spot** (JS wall). Flagged, not solved — needs a
   manual browser pass.
5. **LLM/agent mission-control literature** — existing paper table is pre-2024;
   this run adds the full 2025-26 arc (P1, P5, P6).
6. **Standards front was never really covered** — this run found only the CCSDS
   in-review list + Matera meeting; no new standard *releases* surfaced via
   fetchable pages (publications page carries no dates). Still a gap; CCSDS
   "Recently Released Documents" menu needs a working fetch (page didn't render
   its content).
7. **CubeSat/community demand evidence** — vault had institutional training
   programs (KARIST, DLR, Satrec) but no practitioner pain data. This run's HN
   thread (U1) is the first direct evidence set; Reddit still unmined (blocked).

---

## 4. Hugging Face / Kaggle Dataset & Model List (new this run)

Licenses marked "not confirmed" were not visible in the API listing — must be
checked on the dataset card before training use (per datasets/LICENSE_NOTE.md
triage process). Nothing below contradicts the 2026-10-16 foundation-model
license sweep (Chronos/MOMENT/Lag-Llama/TimesFM≤2.5 commercial-safe; Moirai and
TimesFM 3.0 blocked).

| Asset | Link | Downloads | License | Use for OrbitDeck |
|---|---|---|---|---|
| **juliensimon/space-weather-indices** — daily Kp/geomagnetic+solar indices **since 1957**, NOAA SWPC via CelesTrak | https://huggingface.co/datasets/juliensimon/space-weather-indices | 519 | not confirmed | Train space-weather → telemetry-effect models; back the HUD |
| **juliensimon/donki-space-weather-events** — ESA DONKI: **CMEs, geomagnetic storms, interplanetary shocks, SEP events** | https://huggingface.co/datasets/juliensimon/donki-space-weather-events | 518 | not confirmed | **Real dated storm events as scenario triggers** (Drishti-class packs) |
| **juliensimon/celestrak-space-weather** — daily Kp, Ap, F10.7, solar/geomagnetic indices used by SGP4/SDP4 + conjunction screening | https://huggingface.co/datasets/juliensimon/celestrak-space-weather | 446 | not confirmed | Propagation realism; couples with our TLE ground-track work |
| **sirbastiano94/anomaly-detection** — "**PhiSat-2 Database 2025**": on-board anomaly detection data (images/telem) for a CubeSat, 2025 challenge lineage | https://huggingface.co/datasets/sirbastiano94/anomaly-detection | 1,147 | not confirmed | Newest public on-orbit AD corpus; detector cross-validation beyond OPS-SAT/SMAP |
| **Synthis-Med-Labs/low-earth-orbit-debris-trajectories-100k** — 100k LEO fragment trajectory rows (5M-row paid bundle advertised) | https://huggingface.co/datasets/Synthis-Med-Labs/low-earth-orbit-debris-trajectories-100k | 64 | not confirmed | Conjunction-scenario realism (low priority) |
| **SM-Bello/ZeroTwin-UAV-Synthetic_Physics-Informed-Multi-UAV-Fault-Telemetry-Benchmark** — synthetic multi-vehicle **fault** telemetry benchmark, physics-informed (UAV, not satellite) | https://huggingface.co/datasets/SM-Bello/ZeroTwin-UAV-Synthetic_Physics-Informed-Multi-UAV-Fault-Telemetry-Benchmark | 70 | not confirmed | Method reference: physics-informed *synthetic fault* generation = our scenario-synthesis playbook |
| **m-lin20/satellite-instrument-roberta-NER** — RoBERTa NER over space-hardware tokens | https://huggingface.co/models/m-lin20/satellite-instrument-roberta-NER | 20 | not confirmed | Auto-tag subsystems/faults in scenario docs & incident reports |

**HF models (telemetry-AD/orbital):** the top-30 "satellite" model pull surfaced
**no new telemetry-anomaly or orbital-prediction checkpoints** — the space is still
EO segmentation/classification (mask2former/segformer variants, 20-2,159 DL).
Relevant negative: our trained ONNX detectors remain ahead of the public shelf.

**Kaggle:** not scannable (JS wall, 2 attempts) — manual pass required. Existing
vault note stands: no Kaggle assets are in the triage table.

**Already-covered (do not re-triage):** OPSSAT-AD (Zenodo 15108715), Telemanom
mirrors, GOCE/Mars Express/esa-adb sets, Chronos/TimesFM/MOMENT/Lag-Llama/Moirai —
see `OrbitDeckVault/10 Research/Data Assets.md` (2026-10-16 license sweep).

---

## 5. Actions: Quick wins / Strategic / Moonshots

### Quick wins (≤ 1 month)
1. **Storm-scenario pack on real events:** license-triage the 3 new HF
   space-weather datasets (§4), wire DONKI CME/storm events into the
   space-weather HUD as scenario triggers, and build a "Drishti-class storm"
   scenario (Jul 7 2026 loss pattern — already in vault as narrative) on real
   dated DONKI events. Evidence: S2/S3, G7, P11.
2. **Competitor-matrix update + integration map:** add Leanspace, ATLAS/York,
   Constellation Space rows to the vault matrix (findings C1-C3) and draft a
   one-page "we integrate with the ops layer, we train above it" positioning
   against Leanspace/OpenC3/Yamcs (they all sell C2, none sell rehearsal).
3. **University/CubeSat outreach wedge:** landing page + 10-minute demo targeted
   at ESA Academy Hands-On Training Week 2026, USNA CubeSat Developers Workshop
   2026, ISRO student hackathon cohort, and Dhruva's Polar Access-1 university
   teams (10 teams, 2026 — vault); lead with the U1 pain points quoted by the
   teams themselves ("80% of academic CubeSat use cases").

### Strategic (3-6 months)
4. **Literature anchor:** fold P1 (JPL agentic DSN), P2 (ESA-ADB deployable
   benchmark), P5 (LLM-operator arc) into the pitch/deck and docs as the
   "state of the art we train for"; run our 4 detectors against the P2/P3
   baselines and record deltas in `docs/audits/`.
5. **Funding route:** apply to a 2026/27 ESA BIC cohort (Switzerland 20th cohort
   shows the cadence; UK 6-startup Mar 2026 cohort; Space Park Leicester call)
   **and** track the ₹1,005-cr India space VC fund + TN state-investment pattern
   (G1-G4) for the India GTM; keep Slingshot Watch triggers current (C1-C3 make
   "move fast" more urgent).
6. **"Supervise the AI" training module (concept → demo):** use P6 (ASTREA,
   ISS thermal LLM supervisor) + S6 (Suncatcher) as the demand story: as
   operators field AI co-pilots, they must rehearse *supervising* one. Extends
   ADV-03 voice co-pilot into a fault-injecting AI-agent seat.

### Moonshots (12+ months)
7. **Certified operator curriculum** with an institutional anchor (Embry-Riddle
   — already identified in vault as channel — or ESA Academy) producing a
   recognizable "OrbitDeck-certified operator" credential.
8. **Cross-organization federated scenario sharing** — extend ADV-05 (room-scoped
   FedAvg rounds) into an honest, signed, cross-fleet scenario/telemetry-pattern
   exchange with the Constellation-Space-style federated-learning framing (C3)
   as the privacy story.
9. **Ground-stack consolidation play:** if York/ATLAS or Leanspace open APIs,
   position OrbitDeck as the certified-training add-on sold *through* them to
   their operator base (their customers are exactly our ICP).

---

## 6. Partnership & Funding Opportunities (named)

| Opportunity | Type | URL / cite |
|---|---|---|
| **ESA BIC network** (Switzerland 20th cohort May 2026; UK cohort Mar 2026; Euskadi new office; **Space Park Leicester call**, Jul 11 2026) | Grant/incubation | Feed F7 (ESA/Startupticker/INN/Capital-Riesgo/Love Business items); program page https://www.esa.int (ESA BIC, 20th anniversary Feb 2025 item in feed) |
| **UKRI / UK Space & Defence Gateway** (opened Jul 14 2026) | Grant/route-to-market | Feed F7 (UKRI Jul 16 2026 + GOV.UK blog items) |
| **India ₹1,005 crore space VC fund** (operational Apr 2026) | Equity | Feed F4 (LinkedIn item, Apr 2 2026) |
| **Tamil Nadu state investment pattern** (₹25 cr into Agnikul, Mar 2026) | Equity (home state) | Feed F4 (Business Standard item) |
| **ISRO free student space hackathon** (2026, closed Jul 1; expect repeats) | Student channel | Feed F3 (item, Jun 14 2026) |
| **ESA Academy CubeSat Hands-On Training Week 2026** | Training channel/partner | Feed F2 (ESA item, Jun 15 2026) |
| **USNA CubeSat Developers Workshop 2026** | Academic channel | Feed F3 (USNA item, Apr 21 2026) |
| **Leanspace partner ecosystem** (Qwaltec joined Jul 2025; Clearspace/Prométhée/Look Up/Quantum Space) | Integration partner | https://leanspace.io (fetched); Feed F5 (SpaceNews Qwaltec item) |
| **York Space Systems / ATLAS Space Operations** | Integration partner | Feed F5 (PR Newswire Jul 18 2025; SatNews Sep 29 2026) |
| **Constellation Space (YC W26)** — competitor *and* potential benchmark partner (federated learning overlap with ADV-05) | Watch/partner | https://news.ycombinator.com/item?id=46721933 |
| **Dhruva Space Polar Access-1** (10 university missions, 2026 — vault) | Anchor customer/channel | https://www.dhruvaspace.com (vault) |
| **Embry-Riddle Aeronautical Univ.** (space-ops degrees, no spinout — vault) | Curriculum partner | https://erau.edu/degrees/bachelor/space-operations (vault) |

---

## Appendix A — Google News RSS feed queries (all fetched 2026-10-17)

- F1: `https://news.google.com/rss/search?q=%22mission+control%22+satellite+software&hl=en-US&gl=US&ceid=US:en`
- F2: `https://news.google.com/rss/search?q=cubesat+OR+%22student+satellite%22&hl=en-US&gl=US&ceid=US:en`
- F3: `https://news.google.com/rss/search?q=%22IN-SPACe%22+grant+OR+startup+OR+space+mission&hl=en-IN&gl=IN&ceid=IN:en`
- F4: `https://news.google.com/rss/search?q=%22space+accelerator%22+OR+%22ESA+BIC%22+OR+%22SBIR+space%22+OR+%22space+startup%22+funding&hl=en-US&gl=US&ceid=US:en`
- F5: `https://news.google.com/rss/search?q=%22satellite+operations%22+software+platform+OR+startup&hl=en-US&gl=US&ceid=US:en`
- F6: `https://news.google.com/rss/search?q=CCSDS+OR+%22space+packet%22+OR+%22space+data+link%22+standard&hl=en-US&gl=US&ceid=US:en`
- F7: `https://news.google.com/rss/search?q=%22ESA+BIC%22+OR+%22Business+Incubation+Centre%22+space+2026&hl=en-US&gl=US&ceid=US:en`
- F8: `https://news.google.com/rss/search?q=%22space+weather%22+satellite+anomaly+OR+forecast+OR+API&hl=en-US&gl=US&ceid=US:en`

## Appendix B — Degradation log

- WebSearch: 6/6 empty (incl. 1-word control query) → search engine considered down; no search-result-based citations in this report.
- Kaggle (2), Reddit (2), defensenews.com direct (1), ccsds.org/news (404),
  ccsds.org/publications (no dated content), ESA Training Week direct URL (404),
  USNA workshop direct URL (404), atlasspaceoperations.com + atlasspaceops.com
  (DNS fail), leanspace.com (ECONNRESET — succeeded on leanspace.io),
  arxiv.org API (2× 429, 2× success), arxiv.org/search HTML (timeout).
- HN Algolia API and Hugging Face API: reliable, used heavily.
