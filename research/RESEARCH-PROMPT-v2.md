# OrbitDeck — Enhanced Deep-Research Prompt (v2)

**Prepared:** 2026-10-16 · **Prepared by:** analysis pass over the full repository
(README, ISSUES_AND_REQUIRED_FIXES, ISSUES_CATALOG_v4, PRIORITY_IMPLEMENTATION_PLAN,
COLLABORATION, FLEET_OPS, GRAND_FLEET, all 15 `docs/audits/` files, all 72
`OrbitDeckVault` notes, `research/` raw sweep, `_archive/` reports, `health.json`).

> **Reconstruction note.** The original prompt text was never delivered with the
> request. This v2 is reconstructed from the repo's own stated needs and the
> attached deep-research skill contract (`/research` → `outline.yaml` + `fields.yaml`
> → `/research-deep` → `results/*.json` → `/research-report` → `report.md`). If the
> original prompt differs, treat this as the objective it was reaching for.

---

## 0 · Ready-to-run topic string

```
OrbitDeck GIEC pre-submission evidence audit: competitor landscape delta, unverified
claims re-verification, India operator-ops benchmark, and open telemetry datasets —
primary-source only, dated fetches, nothing restated from the vault without a fresh check
```

---

## 1 · Objective

**Primary.** Produce a diligence-safe, primary-source-verified evidence base for the
items that are currently UNVERIFIED, REFUTED, or older than 60 days — so that every
quantitative claim in the GIEC submission (hard deadline **before 2026-12-25**) is either
(a) measured in-repo, (b) cited with a fetched primary source and a fetch date, or
(c) removed.

**Secondary.** Close the competitive "closing window" question: whether the narrow
C1 gap (no commercial browser-based 3D-interactive FDIR rehearsal platform marketed to
private satellite operators) still holds, and what has moved since the 2026-08-26 sweep.

**Success looks like:** a claim-by-claim register in the house verdict format
(✅ supported / 🟡 partially supported / ❌ refuted) with a fetched URL + fetch date for
every row, a diligence-safe rewrite for every corrected claim, and an explicit
"still unsubstantiated" list that must never be asserted as fact.

---

## 2 · Scope

### In scope (7 workstreams)

| # | Workstream | Why it matters | Current state in repo |
|---|---|---|---|
| R1 | **Competitor/landscape delta since 2026-08-26** | The C1 gap is time-boxed; Slingshot pivot closes it | Sweep is 51 days old; Slingshot Watch lists 5 monthly trigger points, unchecked |
| R2 | **Re-verify every number in the submission set** | Repo's own Doc Accuracy Register documents systematic prose rot | 6 external-citation conflicts unresolved (see §3) |
| R3 | **India operator-ops benchmark gap** | The "no published commercial-smallsat onboarding duration" claim is load-bearing | Evidence Base: "No published commercial-smallsat onboarding duration" — never re-confirmed |
| R4 | **Pricing anchors, current** | P4 pillar needs a defensible ceiling | OpenC3 $6.5k/$10k, Kayhan $1,900/mo, Slingshot unpublished — all Aug 2026 |
| R5 | **Public telemetry dataset status** | Twin validation basis (C5) | OPSSAT-AD "2,123 labeled fragments" is CONFIRMED in one note and UNVERIFIED in `claim_verdicts.json:28` — self-contradictory |
| R6 | **New anomaly-labeled telemetry corpora since Aug 2026** | Directly feeds the scenario-library moat (P1, 12 scenarios by Dec 2026) | Data Assets inventory is dated 2026-09-21 |
| R7 | **Slingshot monthly watch — full re-check** | Named as "the single most important competitive fact" | Last checked 2026-08-26 |

### Explicitly OUT of scope

- **Not a re-run of the Aug 2026 global sweep.** Eight dimensions, 33 agents, ~2,400
  fetches already done. Do not re-fetch settled claims (C1–C5 rewrites, Bruno et al.
  38%/1,580, IN-SPACe 113/52, the five corrected claims) unless a row in §3 says to.
- **No engineering work.** G6 TS↔C++ parity, server.ts modularization (ISS-08), formal
  DP (Priority #6), baseline timing artifacts (95 s/165 s), MATLAB Production Server,
  MQTT/Kafka ingest — these are build items with owners, not research questions.
- **No document edits.** Research is read-only against the tree. `validate_issue_catalog.py
  --facts` owns live docs; the vault is not a scratchpad.
- **No inference dressed as citation.** A source that cannot be fetched does not become
  a "reported" figure. It goes in the still-unsubstantiated register.
- **No vendor marketing copy as evidence of capability** without a product page or
  award notice naming the capability.

---

## 3 · The specific questions (each carries its repo anchor)

**R1 / R7 — competitor delta.** Slingshot Aerospace's five watch triggers (DST feature
announcements mentioning fault/anomaly-response/FDIR/training for commercial fleets;
any commercial-operator case-study logo — Planet, Spire, Maxar/SES; pricing page for a
training/rehearsal tier; MENTAT scope expanding beyond USSF toward commercial resale;
acquisition activity). Plus: Nominal Systems' current product scope (sites unreachable
via TLS at scan time — HIGH-threat row, scope unverified); whether GMV/CGI have
productised a browser-delivered operator trainer since Aug 2026; any new entrant in
browser-based satellite-ops rehearsal. Anchor: `OrbitDeckVault/30 Competitors/Slingshot Watch.md`,
`Global Competitor Matrix.md`.

**R2 — the six unresolved external-citation conflicts** (from
`Codebase Map — Doc Accuracy Register` §4; resolve each, don't re-litigate):
1. OPSSAT-AD DOI: `15108715` vs `12588359` — one dataset, two versioned records?
2. Benchmark paper journal DOI: three variants across files (`05035-3`, `03237-0`, `03689-1`).
3. "2,123 labeled fragments" — CONFIRMED in one note, UNVERIFIED in `claim_verdicts.json:28`.
4. OPSSAT-AD downloads: 8.5K vs 11,131 — current figure?
5. India ops cost: four ranges in circulation (₹1.2–2 cr, ₹0.6–1.5 cr, ₹2–5 cr, "overstated ~2-4×").
6. Bruno et al. author order + 1992/1993 date forms.

**R3 — the benchmark that doesn't exist.** Verify that no published
commercial-smallsat operator-onboarding duration exists (government baselines are
documented: NASA ISS SFRM ~1 yr / 18 months, ESA/Astrium ATV 6 months pre-launch,
DLR GSOC 5 days for basics). If one has appeared since Aug 2026 — it changes the pitch.
Anchor: `OrbitDeckVault/10 Research/Evidence Base.md`.

**R4 — pricing, current.** Per-seat/per-class/per-year figures for OpenC3 COSMOS
training classes, Kayhan Satcat Pro, and any published Slingshot or GMV training price.
Anchor: `Strategic Opportunities 2026-09-05.md` §P4 pricing anchor.

**R5/R6 — datasets.** OPSSAT-AD current canonical record, version, licence, download
count, and whether the labeled-fragment count is now verifiable. Any public
anomaly-labeled spacecraft telemetry corpus added to Zenodo/Hugging Face since
2026-08-26 (the inventory lists `appleparan/telemanom`, `THUgewu/SMAP`,
`NCass/esa-adb-mission1`, `patrickfleith/GOCE-satellite-telemtry`,
`juliensimon/esa-mars-express-observations`, `alerterra/satellite_anomaly`,
`Daemons-Q/qsh-satellite-telemanom-esa`). Also: licence risk on foundation-model
weights — **corrected 2026-10-16: Moirai is not CC-BY-NC but research-use-only with no
licence grant at all (1.1 and 2.0 alike) — a commercial-use blocker with nothing to buy.
Chronos (Apache-2.0), MOMENT (MIT) and Lag-Llama (Apache-2.0) are commercial-safe;
TimesFM 3.0 self-hosted weights are non-commercial (custom licence) — commercial use
requires Google Cloud services. ESA-ADB declares no licence on either Zenodo version.**
Anchor: `OrbitDeckVault/10 Research/Data Assets.md`; evidence in
`research/giec-evidence-audit/results/Foundation_models_licence_sweep.json`,
`Moirai_licence.json`, `Moirai_2.0_licence.json`, `ESA-ADB_licence.json`.

---

## 4 · Method and evidence rules (house style — non-negotiable)

1. **Primary source fetched, or it isn't a finding.** Every verdict row carries the
   fetched URL and the fetch date. Secondary confirmation is labelled `REPORTED`.
2. **Adversarial self-check.** Each confirmed claim gets a second, independent fetch.
   Where two dated checks disagree, state both and name which is newer — the pattern
   `research/claim_verdicts.json` already establishes.
3. **Verdict vocabulary:** `CONFIRMED` (primary source fetched) · `REPORTED`
   (headline/secondary) · `UNVERIFIED` (could not be substantiated — dropped where
   material) · plus the claim register's ✅ / 🟡 / ❌.
4. **Diligence-safe rewrite** for every 🟡 and ❌ row: a replacement sentence a
   reviewer cannot falsify, in the `Corrected Claims v2` format (claim as written →
   reality → evidence → rewrite).
5. **Nothing restated from the vault without a fresh fetch.** Vault text is treated as
   a hypothesis, not evidence. This is the same discipline the Codebase Map applied to
   the code and the Doc Accuracy Register applied to the prose.
6. **Nothing invented.** If a figure is ambiguous in the source, say so. Unreconciled
   items are listed as inventory gaps, not as findings.

---

## 5 · Expected output artifacts

```
research/giec-evidence-audit/
├── outline.yaml                    # items + execution config (supplied, ready)
├── fields.yaml                     # field definitions (supplied, ready)
├── results/<item>.json             # one per research item, schema per fields.yaml
├── claim-register.md               # claim-by-claim verdicts, house format
├── diligence-rewrites.md           # replacement wording for every corrected claim
├── still-unsubstantiated.md        # the never-assert register
└── report.md                       # final synthesis, generated by /research-report
```

Every `results/*.json` must carry, per row: `verdict`, `source_url`, `fetch_date`,
`quoted_evidence`, and an `uncertain` array listing every field that could not be
substantiated. Rows without a fetched URL are not rows.

**Definition of done:** every claim in the GIEC submission set is ✅ / 🟡 / ❌ with a
dated primary source; every 🟡 and ❌ has a diligence-safe rewrite; the
still-unsubstantiated register is non-empty and honest; and no number in the output
contradicts `docs/continuous-build/health.json` or another row without both being shown.

---

## 6 · Constraints

- Read-only against the repository tree. No edits to `README.md`, `docs/`, the vault,
  `GRAND_FLEET.md`, or any issue catalog.
- No new dependencies, no git operations, no commits. Research output only.
- `datasets/` is 47 GB in-tree and not committed — inspect manifests and metadata, not
  binary data.
- Where the repo's own docs disagree with each other, report the disagreement; do not
  adjudicate it by preference.
- Licence risk is a first-class finding: anything that blocks commercial distribution
  (CC-BY-NC, AGPL, CC-BY-NC-SA) is reported with its commercial-use consequence.
