# Fleet Agent Report — vault-competitors (2026-10-17)

**Scope:** `OrbitDeckVault/30 Competitors/` + `OrbitDeckVault/20 Concept Note/` ONLY.
**Agent:** vault-competitors (round-2 fleet).
**House rule compliance:** worked only inside scope; no git ops; no ONNX/GLB regeneration; every
claim cites file:line or a fetched source / exact command output.

## 0. Source-of-truth & method

- Research source of truth: `research/RESEARCH_SWEEP_2026-10-17.md` (read in full).
- The sweep itself was run with WebSearch fully down (6/6 empty); discovery ran via direct fetches.
  **I re-verified all three new-competitor claims with my own direct fetches today (2026-10-17)**
  rather than trusting the sweep's fetches, per the "cite only what the sweep verified" rule:
  - `https://leanspace.io` — fetched directly.
  - `https://news.ycombinator.com/item?id=46721933` — fetched directly.
  - Google News RSS `q="ATLAS Space Operations"` — fetched directly (the ATLAS site itself DNS-fails
    in both the sweep's and my runs; feed is the citable artifact, per sweep Appendix B).
- **No code gates in this scope** (30 Competitors/ + 20 Concept Note/ are Markdown-only; no
  test/build targets). Gate logs present in `research/FLEET_REPORTS_2026-10-17/`
  (`_gate_oxlint.log`, `_gate_tsc.log`, `_gate_vitest.log`) are the repo-wide fleet gates, not
  scope gates; recorded verbatim in §6.

### Independent re-fetch results (deterministic signals, 2026-10-17)

**Leanspace** (leanspace.io, fetched): product list = C2 IOD, C2 Pro, Pass Orchestrator, Synoptics
Monitor, Ground Station M&C, EO Image Acquisition Planner, In-Orbit Servising Planner, Test Data
Manager, Custom development. **No** product for operator training / fault rehearsal / FDIR procedure
practice / simulator scenarios / AAR. Marketing: "The Software Platform for Satellite and Ground
Segment Operations", "multi-mission, cloud-native and modular software infrastructure". Funding:
"€10 million Series A round" dated "November 17, 2025". Partners: Clearspace, Prométhée Earth
Intelligence, Look Up, Infinite Orbits, Quantum Space.
→ Sweep C1 confirmed. Note: a **second** Leanspace headline exists in the feed — "Leanspace secures
€10.5 Million… Next-Gen Satellite Constellation Operations" (SpaceNews, **17 Sep 2024**). This is a
distinct, earlier raise (~€10.5M, 2024) from the €10M Series A (Nov 2025). Not a contradiction; the
matrix should not conflate them.

**Constellation Space** (HN item 46721933, fetched): "predicts satellite link failures before they
happen" for RF links via high-rate data + physics-based models + **federated learning**. Founders
Kamran, Raaid, Laith, Omeed; cite SpaceX, Blue Origin, NASA, Starlink, New Glenn, deep-space comms.
Stated performance: **3–5 minutes out, >90% accuracy**. **48 points** (sweep says "48 pts" in C3;
sweep §1 exec-summary line 40 says "48 pts" — matches; the task text's "46721933" is the item id).
Pain-point themes: "watch dashboards", "manually reroute traffic", "link margin", "fast fading",
"dependable telemetry".
→ Sweep C3 confirmed. **Precision correction:** Constellation is a *predictive-AI* entrant, not a C2
vendor and not a rehearsal product — see issue COMP-I2.

**ATLAS Space Operations** (Google News RSS `q="ATLAS Space Operations"`, fetched): 
- Acquisition: "York Space Systems Parent Company to Acquire ATLAS Space Operations…" (PR Newswire,
  **18 Jul 2025**); corroborated by SpaceNews, Via Satellite, Defense News, GovCon Wire (Golden Dome
  angle), all 18–24 Jul 2025.
- Rwanda antenna #2: "York Space Systems and ATLAS Space Operations Activate New Antenna in Mwulire,
  Rwanda, Doubling Contact Capacity" (Yahoo Finance, **29 Sep 2026**); "…Second Antenna at Rwanda
  Teleport to Double Equatorial Contact Capacity" (SatNews, 29 Sep 2026); The New Times (30 Sep 2026).
- Also: US Space Force Test/Training Program selection (The Defense Post, 25 Aug 2026); $15M raise
  (Sep 2024).
→ Sweep C2 confirmed (acquisition date Jul 18 2025 = "Jul 2025" in sweep; antenna Sep 29 2026 =
"Sep 2026" in sweep). All consistent.

## 1. Scope summary

Two Markdown-only sub-folders. `30 Competitors/` = 2 files (Global Competitor Matrix.md, Slingshot
Watch.md). `20 Concept Note/` = 1 file (Concept Note v1 Extracts.md). No code, no build, no test
targets. The round-1 sweep (`FOLDER-SWEEP-REPORT-2026-10-17-round1.md`, §3 "vault-build") already
touched 20 Concept Note link hygiene (MCC_FLEET.md → _archive/, ISSUES_AND_FIXES.md → ISSUES_CATALOG
v4) and recorded "Comprehensive System Analysis" as wholesale-stale (owner call). Those are DONE —
not re-reported.

## 2. ISSUES & REQUIRED FIXES

### COMP-I1 — Three funded ops-layer players missing from the competitor matrix
- **Description:** The Global Competitor Matrix (Oct 2026) predates the 2026-10-17 sweep's discovery
  of Leanspace, ATLAS/York, and Constellation Space. The matrix (read at
  `OrbitDeckVault/30 Competitors/Global Competitor Matrix.md`) has 13 rows; none of the three appears.
  The sweep's own gap list (RESEARCH_SWEEP §3 item 1) and Quick win #2 both call for adding the three
  rows + a "we integrate with the ops layer, we train above it" positioning.
- **Repro / deterministic signal:** direct fetches of leanspace.io, HN 46721933, and the ATLAS Google
  News RSS (all 2026-10-17, results in §0) confirm all three exist, are funded/active, and sell
  ops-layer software; none sells rehearsal.
- **Expected:** matrix has 16 rows (13 + 3 new). **Actual:** 13 rows; the three are absent.
- **Severity:** Medium. **Priority:** P1. **Location:**
  `OrbitDeckVault/30 Competitors/Global Competitor Matrix.md` (table, lines 14–28 in the pre-edit
  file; the three rows belong after the Kratos/Quindar/Reliant cluster).
- **Evidence:** V (observed fetches) + S (sweep C1/C2/C3). Grade: V.
- **Business impact:** a diligence pass or investor comparing the matrix to the live market will find
  the three most recent funded ops-software entrants missing. This weakens the "we did our homework"
  signal on the single most important competitive artifact, and leaves the "they all sell C2"
  shorthand un-corrected (see COMP-I2).
- **Effort:** ~0.5 day (three rows + one positioning paragraph). **Dependencies:** none (data is
  fetched). **Timeline:** this week.
- **Disposition (per task):** matrix rewrite is owned by **E6** — I analyze and recommend only.
  I added a clearly-marked **`⏳ PENDING E6`** recommendation block at the top of the matrix file
  (single inserted block, trivial) carrying the three rows' content + the re-stated gap claim, so
  E6 can lift it in and delete the block. This is within my edit allowance.

### COMP-I2 — The "they all sell C2, none sell rehearsal" shorthand is imprecise for Constellation
- **Description:** The Quick win #2 phrasing (RESEARCH_SWEEP §5) "they all sell C2, none sell
  rehearsal" is used as the restatement vehicle. But Constellation Space does **not** sell C2 — it is
  a *predictive RF link-failure analytics* product (HN 46721933: "predicts satellite link failures",
  3–5 min ahead, >90%, federated learning). Leanspace and ATLAS/York *do* sell C2 / ground M&C.
  Grouping all three under "sell C2" overstates Constellation and under-describes its actual
  category (predictive AI / federated learning), which is the most relevant new threat because of
  its ADV-05 federated-learning overlap.
- **Repro / deterministic signal:** HN 46721933 fetch (above) — no C2 product, no command-and-control,
  no pass orchestration; product is a prediction model. 
- **Expected:** restatement distinguishes C2/ground players (Leanspace, ATLAS/York, Quindar, Kratos,
  OpenC3) from the predictive-analytics entrant (Constellation). **Actual:** shorthand lumps all three.
- **Severity:** Low. **Priority:** P2. **Location:** the restatement text I added to the
  PENDING E6 block (and, when E6 lands it, to the "defensible gap statement" section).
- **Evidence:** V (fetch). Grade: V.
- **Business impact:** low — a wording precision issue, but Constellation is the closest AI-ops
  entrant and the one with a potential benchmark-partner angle; mislabeling its category muddies the
  watch/partner recommendation (sweep §6 lists it as "competitor *and* potential benchmark partner").
- **Effort:** ~0.1 day (wording). **Dependencies:** none. **Timeline:** with COMP-I1 (E6).
- **Disposition:** addressed in the PENDING E6 block and in the Concept Note re-check; restated
  precisely there: "they sell ops-layer C2 and/or predictive analytics — none sell rehearsal."

### COMP-I3 — Concept Note pitch line sits in a now-non-empty category (delivery differentiator still holds)
- **Description:** The Concept Note pitch (Concept Note v1 Extracts.md, "The flight simulator for
  satellite operators — built in your browser, no VR headset required") asserts a category claim.
  As of the 2026-10-16/17 GIEC audit (already reflected in [[Corrected Claims v2]] C1 and the matrix),
  the category "browser-based satellite-ops training" is **no longer empty**: CyberRTS First Orbit
  (4,000+ users) and Slingshot TALOS ("space training & operations"). The Concept Note extract file
  itself does not carry this caveat — its "What v1.0 got wrong" list is correct on the *v1.0-specific*
  errors but does not flag that the *current* pitch-line category claim has narrowed.
- **Repro / deterministic signal:** [[Corrected Claims v2]] C1 (2026-10-17 revision) and the matrix
  gap statement both restate the narrow form; the Concept Note extract (pre-edit) had no pointer to
  the narrowed positioning for the two new non-adjacent players (CyberRTS, and now the three funded
  ops-layer players).
- **Expected:** a reader of the Concept Note extract is told the pitch must land on the C1 narrow form
  and that the browser/no-VR delivery differentiator still holds. **Actual:** pre-edit, the extract
  did not say this for the 2026-10-17 player set.
- **Severity:** Low. **Priority:** P2. **Location:**
  `OrbitDeckVault/20 Concept Note/Concept Note v1 Extracts.md` (Identity + "What v1.0 got wrong").
- **Evidence:** S (Corrected Claims v2 C1, matrix gap statement) + V (my fetches confirm the three
  new players are not browser-3D-interactive training platforms). Grade: V/S.
- **Business impact:** low–medium — the Concept Note is the StartupTN submission (DOC-OD-CN-001); a
  stale category claim on the pitch line is exactly the kind of thing a diligence pass catches.
- **Effort:** ~0.1 day. **Dependencies:** none. **Timeline:** done (see edits).
- **Disposition:** I added a dated **"Positioning re-check (2026-10-17, vault-competitors)"** section
  to the extract, consistent with the file's existing dated-annotation pattern, stating (a) the
  category claim must land on the C1 narrow form, (b) the browser/no-VR delivery differentiator still
  holds against the three new players, (c) the §12 moat is strengthened.

## 3. ENHANCEMENTS & MODIFICATIONS

### COMP-E1 — Add a "category" column to the matrix (ops-C2 / ground / predictive-AI / training / engineering-sim)
- **Approach:** add a narrow "Category" column so the three new rows (and Quindar, Kratos, Constellation)
  are legible at a glance as *ops-layer* vs *training* vs *engineering-sim*. The existing "Rehearsal
  capability" column is a long prose cell; a categorical tag makes the C1 gap visually obvious.
- **Benefit:** a reader (or investor) sees in one scan that every row is either C2/ground,
  predictive-AI, or non-rehearsal training — and that no row is "subsystem FDIR rehearsal." Strengthens
  the "we train above the ops layer" story.
- **Trade-off:** E6 owns the matrix edit; adding a column is a larger structural change than the
  three-row insert. Recommend E6 do it in the same pass as COMP-I1.
- **Effort:** ~0.5 day (within E6's matrix work package).

### COMP-E2 — Convert the matrix "Threat" column from emoji-dots to a 2-axis (category × capability) flag
- **Approach:** the current 🔴/🟡/ conflate "how close to our category" with "how funded/active."
  A funded ops-layer player (Leanspace, 🟡) is a *different* kind of threat (consolidation /
  integration-partner) than a funded training player (Slingshot, 🔴). Two orthogonal flags —
  "category distance" and "consolidation/exit risk" — would be clearer.
- **Benefit:** separates "who could pivot into rehearsal" (Slingshot) from "who consolidates the
  layer we integrate with" (Leanspace/ATLAS/Quindar) from "who is a benchmark partner" (Constellation).
- **Trade-off:** more reading load; the current single axis is simpler. Low priority.
- **Effort:** ~0.5 day.

### COMP-E3 — Add a "re-verified 2026-10-17" dated negative to the Concept Note landscape
- **Approach:** the Concept Note's §3.1 landscape was already corrected in [[Corrected Claims v2]].
  Add a one-line dated note in the extract pointing to the three new players and the C1 narrow form,
  so the Concept Note and the matrix never drift apart again.
- **Benefit:** single source of truth for positioning; future sweeps can diff the Concept Note against
  the matrix quickly.
- **Trade-off:** minor redundancy with the matrix PENDING E6 block (intentional — Concept Note is the
  external-facing artifact, matrix is the internal one).
- **Effort:** ~0.2 day. **Status:** partially done (I added the re-check section); the "point to the
  three players by name" is in that section.

## 4. ADVANCED FEATURES (using sweep competitor intel)

### COMP-A1 — "Supervise the AI" rehearsal seat (fault-injecting AI-agent seat)
- **Capability:** a training module where the operator's job is to *supervise* an AI co-pilot that
  occasionally mis-diagnoses or proposes a wrong recovery — the operator must catch it. Extends the
  existing ADV-03 voice co-pilot into a fault-injecting AI-agent seat.
- **Business value:** the sweep's P6 (ASTREA, ISS thermal LLM supervisor) + S6 (Google Suncatcher,
  on-orbit AI) establish that operators are fielding AI co-pilots and *must rehearse supervising one*.
  This is a demand story none of the three new players addresses (Leanspace/ATLAS sell C2,
  Constellation sells a *prediction* model — none trains a human to override/correct an AI).
- **Required techniques:** extend the scenario DSL (YAML) with an "AI-agent persona" that emits
  plausible-but-wrong FDIR suggestions; the scoring rubric grades the operator's override/accept
  decisions; reuse the existing AAR logging.
- **Effort:** 2–4 weeks (scenario content + a co-pilot suggestion generator). 
- **Differentiation vs competitors:** unique — no row in the matrix (incl. the three new players)
  sells "rehearse supervising an AI." Constellation's federated model is the *closest* concept but it
  automates the decision; OrbitDeck trains the human who is *left holding the console*.

### COMP-A2 — Federated scenario/telemetry-pattern sharing (ADV-05 → cross-fleet)
- **Capability:** extend ADV-05 (room-scoped FedAvg rounds) into a signed, cross-organization
  scenario/telemetry-pattern exchange, with the Constellation-Space-style federated-learning framing
  as the *privacy* story.
- **Business value:** sweep §5 moonshot #8. Constellation (the new AI entrant) has already normalized
  "federated learning for satellite RF" in the market (HN 46721933). OrbitDeck can take that same
  privacy framing and apply it to *training data* (scenario patterns, telemetry baselines) rather than
  to *prediction* — a genuinely different use, and a natural benchmark-partner conversation with
  Constellation (sweep §6 lists it as "competitor *and* potential benchmark partner").
- **Required techniques:** signed model/pattern shards, a room-scoped aggregation server (already the
  ADV-05 substrate), no raw telemetry leaves the tenant.
- **Effort:** 2–3 months (moonshot, 12+ mo timeline per sweep).
- **Differentiation:** Constellation federates *prediction*; OrbitDeck federates *training*. Neither
  Leanspace nor ATLAS offers any federated capability.

### COMP-A3 — Ops-layer integration add-on (sell *through* Leanspace/ATLAS/Quindar/Kratos/OpenC3)
- **Capability:** position OrbitDeck as the certified-training add-on sold *through* the consolidating
  ops-layer vendors to *their* operator base (their customers are exactly our ICP).
- **Business value:** sweep §5 moonshot #9 + §6 (Leanspace partner ecosystem, York/ATLAS listed as
  integration partners). The ops layer is consolidating fast (Leanspace €10M, ATLAS→York, Quindar
  $18M); a single integration can reach many operators. This turns the three "missing" players from
  threats into distribution channels.
- **Required techniques:** an SDK/embed of the browser 3D rehearsal console into their C2/ground UI;
  pass-orchestrator → scenario-trigger hooks (Leanspace Pass Orchestrator / ATLAS contact schedules
  map directly to "when to run a rehearsal").
- **Effort:** 1–2 months for a first integration (depends on partner API).
- **Differentiation:** no competitor sells this — the C2 vendors don't sell rehearsal; they'd *buy*
  it as an upsell. Constellation is a benchmark partner, not a distribution channel.

## 5. NEW ADDITIONS

### COMP-N1 — One-page "we integrate with the ops layer, we train above it" positioning sheet
- **Rationale:** sweep Quick win #2 explicitly asks for this. The three new players make "who do we
  integrate with vs. who do we warn about" a live question. A single page naming each of Leanspace /
  ATLAS-York / Quindar / Kratos / OpenC3 (integrate-with) vs. Slingshot / CyberRTS / Nominal
  (warn-about / closest-competitor) vs. Constellation (benchmark-partner) is the missing artifact.
- **Integration point in THIS architecture:** lives in `OrbitDeckVault/30 Competitors/` as a new
  sibling to the matrix (e.g. `Ops-Layer Integration Map.md`), cross-linked from the matrix and the
  Concept Note. Pure documentation; no code.
- **Effort:** ~0.5 day. **Owner suggestion:** E6 (owns the matrix) or a docs pass; out of my edit
  scope to *create* (I can only edit the two files in 30 Competitors/ and the one in 20 Concept Note/
  — a *new* file in 30 Competitors/ is additive and arguably in-scope, but to avoid conflict with E6's
  matrix rewrite I recommend it rather than create it).

### COMP-N2 — A "Constellation Space watch" sub-section in Slingshot Watch (or a sibling file)
- **Rationale:** Slingshot Watch is the "single most important competitive fact" file. Constellation
  is now the most important *new* fact (closest AI-ops entrant, federated-learning overlap). It
  deserves the same monthly-trigger discipline Slingshot gets.
- **Integration point:** `OrbitDeckVault/30 Competitors/` — either a new `Constellation Watch.md`
  sibling or a sub-section appended to Slingshot Watch. Recommend a sibling to keep Slingshot's
  "one most important fact" focus clean.
- **Effort:** ~0.3 day. **Owner suggestion:** E6 or a round-3 pass (new-file creation, to avoid
  conflicting with E6's matrix work).

## 6. VERIFICATION & TESTING STRATEGY

- **Scope reality:** 30 Competitors/ + 20 Concept Note/ are Markdown-only. There are **no unit /
  integration / perf / security / UAC test targets** in scope, and no code gates apply to these
  files. I did not run a build or test suite for this scope (none exists here).
- **What I actually ran:** three direct web fetches (leanspace.io, HN 46721933, Google News RSS
  `q="ATLAS Space Operations"`) — all succeeded; results are the deterministic signals in §0.
  Pass/fail: 3/3 fetches returned the expected content; 0 failures. (The sweep's own degradation log
  records ATLAS site DNS-fail and leanspace.com ECONNRESET — I used leanspace.io and the News RSS,
  both of which worked.)
- **Coverage gaps for the scope (documentation quality, not code):**
  - **Accuracy:** the matrix and Concept Note are only as good as the last fetch. There is no
    automated "stale-competitor-row" detector. Recommend a lightweight monthly re-fetch of the
    three new players' sites (like Slingshot's 5 triggers) — this is the main verification gap.
  - **Consistency:** the "they all sell C2" shorthand appears in both the sweep and (pre-fix) the
    matrix context; COMP-I2 fixes it. A grep-level consistency check for the C1 gap statement across
    matrix / Corrected Claims v2 / Concept Note would catch drift — recommend adding that to the
    round-3 sweep.
  - **Citation provenance:** every row in the matrix cites a fetch date; the three new rows (in the
    PENDING E6 block) cite 2026-10-17 fetches, consistent with the file's convention.
- **Repo-wide fleet gates (recorded verbatim, NOT scope gates):** `research/FLEET_REPORTS_2026-10-17/`
  contains `_gate_oxlint.log` (1 warning, `opssatDoiConvention.test.ts:50` no-unused-expressions,
  EXIT:0), `_gate_tsc.log` (EXIT:0), `_gate_vitest.log` (1 failure:
  `twinStoreHooks.stability.test.tsx` "HARNESS SELF-CHECK… UNSTABLE", 9 tests | 1 failed — the
  round-1 sweep already attributed this to import-contention flake, pre-existing). These are outside
  my scope; I did not modify any code that feeds them.

## 7. BEYOND (outside categories 2–6)

- **Leanspace has TWO 2024/2025 raises in the feed** (€10.5M "secures" Sep 2024 + €10M Series A
  Nov 2025). The matrix should not conflate them; the sweep cites only the Nov 2025 Series A.
  Minor, but a diligence pass reading the feed will see both.
- **ATLAS acquisition is explicitly tied to "Golden Dome"** (GovCon Wire, 21 Jul 2025) — a missile-
  defense framing. This is relevant to OrbitDeck's "defense C2 is adjacent, not our category"
  argument and could strengthen the matrix's "why they are not competing" reasoning for ATLAS.
- **Constellation's 48-point HN score is low traction** — the product is real (federated RF
  prediction) but not yet a market force. The threat is *directional* (normalizes federated learning
  for satellite RF) more than *immediate*. Worth stating plainly in the E6 row to avoid over-weighting.
- **The round-1 sweep's "vault-build" agent already flagged "Comprehensive System Analysis" as
  wholesale-stale** (owner call, FOLDER-SWEEP round-1 §3). That file is in 50 Analysis / 40 Build,
  *outside* my scope — flagging here only so the owner knows it intersects with the Concept Note
  positioning work (the stale analysis restates the absolute C1 form that C1 now refutes).
- **WebSearch being down degrades future sweeps.** The sweep's negative results are weak (search
  engine blind). For competitor monitoring specifically, the positive-signal path (direct site fetch +
  Google News RSS) worked well and should become the standing method; search-engine reliance should
  be dropped for this front.

## Edits applied (before/after)

**Edit 1 — `OrbitDeckVault/30 Competitors/Global Competitor Matrix.md`** (in-scope, trivial single
inserted block at top, clearly marked PENDING E6):
- *Before:* header paragraph ("Condensed from [[Global Landscape Report]]…") immediately followed by
  the `| Vendor | Product | … |` table header.
- *After:* header paragraph, then a `> ⏳ PENDING E6 — three funded ops-layer players missing from
  this matrix` blockquote carrying (a) the three players' row content (Leanspace / ATLAS-York /
  Constellation Space) with products, funding, delivery, threat grade, and 2026-10-17 fetch citations;
  (b) the re-verified gap claim and the precise restatement of the "they all sell C2" shorthand
  (COMP-I2 fix). E6 lifts the rows in and deletes the block.

**Edit 2 — `OrbitDeckVault/20 Concept Note/Concept Note v1 Extracts.md`** (in-scope):
- *Before:* file ended with the "## What v1.0 got wrong (see [[Corrected Claims v2]])" list (4 bullets).
- *After:* same list, plus a new dated section "## Positioning re-check (2026-10-17, vault-competitors)"
  stating: (1) the pitch category claim no longer sits in an empty category (CyberRTS/Slingshot) and
  must land on the C1 narrow form, re-verified against the three new funded players; (2) the
  browser/no-VR delivery differentiator still holds against all three; (3) the §12 moat is
  strengthened, Constellation is a watch/benchmark-partner not a rehearsal competitor.

Both edits are additive, in-scope, and do not touch any code or any file outside the two assigned
folders. No git operations performed.
