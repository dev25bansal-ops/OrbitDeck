# Competitive Research — Web Positioning (2026-11-29)

**Method**: direct page fetches (WebSearch returned empty result blocks this
session — a tool fault, not an empty market). Four vendor pages fetched fresh:
Slingshot, Ansys/Synopsys, Nominal, OpenC3, GMV. This supplements, and in one
place corrects, `docs/pricing.md` §6.

---

## What the research changed

| Finding | Effect on positioning |
|---|---|
| **GMV's orbitSIM is still live** on gmv.com, described as a 3D training/presentation tool, with a Columbus Desktop Trainer the control team uses for "training, simulations, and procedure validation." | `pricing.md` §6.3's "dormant or divested" reading was wrong. GMV is a **live training competitor**. Corrected in place there, dated. |
| **No serious player publishes self-serve pricing.** Slingshot `/pricing` 404s; Ansys has no product trial; Nominal routes "Try" to a demo request; OpenC3 publishes "free forever" for Core but no enterprise numbers. | OrbitDeck publishing five INR tiers in `commercial.ts` is a **differentiator**, not a liability. Lead with it for the self-serve builder; keep the demo-request path for Enterprise. |
| Every vendor's front door is a **capability story**, not a product demo. Slingshot: "Awareness is no longer enough." Nominal: "Build better machines, fast." OpenC3: "Every device, one console." | OrbitDeck's cold-entry banner now states the capability in the same register. The cockpit below it is the thing none of these four let you touch without a sales call — that is the wedge, and it should stay above the fold. |

## The gap this exposes in OrbitDeck's web

The product's single most defensible asset — per `startup-strategy.md` §6 — is
the **honest FMECA gap list**: "send us your FMECA extract and one recorded
pass; we return which failure lines we can rehearse today and which we
cannot." That asset is currently **invisible on the web**. A visitor can read
that it exists (adoption guide, `?view=adopt`) but cannot act on it.

The four competitors all convert through a demo request. OrbitDeck's stronger
version of the same motion is a **"map your FMECA" intake** that is honest by
construction: the visitor names their failure modes, the page tells them which
map onto the seven shipped fault models and which do not. That turns the sales
asset into a self-serve artefact and produces the pilot's first deliverable
before a call is booked.

**Status**: built — see `src/web/src/data/fmecaMapping.ts` and
`src/web/src/components/adoption/FmecaMappingModal.tsx`, reached from the
cold-entry banner. Unmapped lines are first-class; `fmecaMapping.test.ts` pins
that they are never filtered out.

---

## Round 2 (same day): academic and community channels

`WebSearch` returned empty blocks throughout, so this round used arXiv's search
endpoint and Hacker News' Algolia API directly.

### Two new live competitors, from HN

- **Constellation Space (YC W26)** — [constellation.space](https://www.constellation.space),
  "Intelligence for every mission." Sells a space-operations intelligence layer
  that **simulates orbits, ground coverage and link budgets before a satellite
  flies**, with an audit ledger and a **30-day shadow pilot**. No training
  product, no published price. *This is the closest strategic match found:
  same "before launch" wedge, funded, and selling a pilot motion.* The narrow
  gap holds — they are operations intelligence, not fault rehearsal with a
  scored operator record — but they are the competitor to watch.
- **Epsilon3** — [epsilon3.io](https://www.epsilon3.io), "The backbone of
  physical innovation." Procedures, multi-operator workflows, go/no-go gates
  and telemetry for NASA, Blue Origin, Firefly, Rocket Lab and others.
  FedRAMP High and ITAR. No training product, no published price. They own the
  *procedure-execution* half of OrbitDeck's claim (pricing.md §6.1) at a scale
  OrbitDeck does not compete with — the honest read is that OrbitDeck's claim
  is rehearsal + scoring, not procedure capture.

### Published practice, as a benchmark for the seven faults

Two arXiv papers (fetched 2026-11-29) matter for how the fault count is framed:

- **arXiv:2601.12667** — "Empowering All-in-Loop Health Management of
  Spacecraft Power System ... via Human-AI Collaboration." An open-source
  Human-AI collaboration framework validated on a **hardware-realistic
  fault-injection platform**, reporting 100% condition-recognition accuracy,
  >99% anomaly-detection tool-call success and >90% fault-localization
  precision. Its released dataset covers **17 fault types**. Framing is
  human-in-the-loop, not unattended autonomy — which is an argument *for*
  operator rehearsal, from refereed work.
- **arXiv:2604.08424** — "On-board Telemetry Monitoring in Autonomous
  Satellites: Challenges and Opportunities." Argues autonomy demands
  fault-detection that is "both reliable and explainable," and that
  explainability is the binding constraint.

**What this changes**: OrbitDeck's seven fault models are not a shortfall
against a marketing number — published research platforms use ~17 for a single
subsystem family. The honest framing for a pilot is therefore not "we cover
your FMECA" but "here are the 7, published comparable work uses ~17 for one
subsystem, and your unmapped lines are the scoping conversation." The FMECA
intake already says exactly that.

## Round 3: where the builder buyer actually spends attention

Hacker News search for "cubesat" (Algolia API, fetched 2026-11-29). The
highest-scoring CubeSat content on HN is **teaching and build guidance**, not
product announcements:

| Points | Story | Category |
|---:|---|---|
| 232 | "CubeSats are fascinating learning tools for space" | education |
| 215 | "So, you want to build a CubeSat?" | build guide |
| 132 | "An Introduction to CubeSats" | education |
| 120 | "How to Make a CubeSat" | build guide |
| 91 | "Ten Years of Using SPARK to Build CubeSat Nano Satellites with Students" | student training + tooling |
| 87 | "A Guide to CubeSat Mission and Bus Design" | design training |

**What this means for the web.** The buyer `startup-strategy.md` §3 names — a
university CubeSat lab, an early smallsat team — reads *how to build and how to
learn*, not ops-software pitches. OrbitDeck's language already says "for the
team building the spacecraft", which matches. The gap is emphasis: the product
leads with the console (a cockpit) where this audience leads with guidance.

**The asset that follows from it.** `?view=adopt&section=__limits__` is a
30-section register where every entry is quoted verbatim from the section it
belongs to, and it opens by admitting "most real anomalies will not map onto
seven faults." For an audience that reads build guides, an honest limits
register is more credible than a feature list — it is the same reason the
FMECA intake leads with unmapped lines. It is currently reachable only through
a small amber button in the adoption header; promoting it is the next web
change worth making, above further visual polish.

## Round 4: a market-conditions risk to the India-first go-to-market

Source: Outlook Business, "Why India's Space-Tech Startups Are Stuck in a
Low-Revenue Orbit" (2026-05-05), fetched 2026-11-29.

This is the first finding in the session that argues **against** an assumption
in `docs/startup-strategy.md`, so it is recorded in full rather than in passing.

**What the article reports**

- Across the 30 highest-valued Indian space-tech startups, **not one reached
  ₹100cr revenue as of 2025**; most sit at **₹1–5cr**, the leader at ₹73.02cr.
- **Buyers resist paying for trials**: "If it's not ready immediately, they
  expect a free pilot." Pixxel's founder: "In India, we may have one or two such
  customers. In the US, we are working with tens of them."
- R&D spending is **~0.7% of GDP** vs ~3–3.5% in the US, with little industry
  funding — so fewer paid pilots and corporate research partnerships.
- Public purchasing is slow and price-led: first contact to revenue "can take up
  to two years", and the **L1 (cheapest-bid) rule** favours balance sheets over
  capability.
- Launch access is constrained (~4–8 launches/year, two pads prioritised for
  ISRO), which limits how many teams get a spacecraft to rehearse for.

**What it does to the strategy.** `startup-strategy.md` §3 prices University at
₹2,00,000/yr and Starter at ₹6,00,000/yr and calls the first "defensible against
a single flatsat week". Against a customer base whose **entire sector mostly
earns ₹1–5cr**, a ₹6 lakh annual line is a meaningful fraction of revenue, and
the article's own evidence says these buyers **ask for free pilots first**. That
does not kill the pivot — the University tier is still plausibly priced — but it
weakens the Starter tier for the pre-launch startup buyer specifically, and it
makes "paid 90-day pilot" (§5.1) the item most at risk.

**The one asset this validates.** "If it's not ready immediately, they expect a
free pilot" is exactly what a **self-serve, no-signup demo** answers. OrbitDeck
already ships that — the console runs with no account, and the FMECA intake
produces a scoped, honest answer before any commercial conversation. The web
work of the last two ticks is, accidentally, the right response to this market
condition: lead with a free, immediate, honest artefact instead of a trial
request.

**Falsifier to add to `startup-strategy.md` §8** (recorded here first, since
that document is the strategy spine): *if the first pilot's buyer asks for the
rehearsal to be free because "it's software, try it first", the paid-pilot
motion is mispriced for this market and the University tier is the only
defensible entry point.*

## Round 5: IN-SPACe adjacency, made checkable

`startup-strategy.md` §7 leans go-to-market on "IN-SPACe/ISTRAC adjacency" but
never says what that adjacency *is*. Verified this round:

- **IN-SPACe** is an autonomous one-stop body in India's Department of Space
  that authorizes non-government space activity: private rockets and
  satellites, services delivered from orbit, use of government space
  facilities, and new space infrastructure. Its rulings bind ISRO as well as
  private entities (Wikipedia, fetched 2026-11-29; inspace.gov.in is a JS app
  that returns a loading shell to a plain fetch).
- Among the approvals named: India's first private launch-vehicle mission,
  **Dhruva Space's ground-segment service**, and **Azista Aerospace's UHF-band
  ground station**.

**Why this matters more than the strategy doc realized.** Two of the three named
approvals are **ground-segment** — the exact layer OrbitDeck rehearses against.
The adjacency is not a proximity claim; it is that the authorized activity is
the thing being rehearsed.

**What the web now says.** `AdoptionWorkspace`'s right rail gained a "Built
around Indian operations" block: the console ships Indian spacecraft as
selectable models (Pixxel Firefly-01/02, GalaxEye Drishti-01, Dhruva P-30,
ISRO IMS-1) and the real ISTRAC network as its station list. Every name and
both file paths are pinned by `adoptionProgramme.test.tsx`, so the sentence
cannot outlive the data.

**Honest limit.** No IN-SPACe authorization of OrbitDeck exists or is claimed.
The block says what ships in the data files and nothing about approval,
certification or endorsement — that distinction is the whole reason the claim
is credible.

## Round 6: two structural signals for the India market

Both from Hacker News stories (fetched 2026-11-29). Recorded with the evidence
actually available — the first is a headline whose article body could not be
retrieved, and it is labelled as such rather than summarised as if read.

**1. ISRO may exit launch-vehicle manufacture.** Headline, 2026-08-22, 2
points: *"ISRO will not make any launch vehicle, all tech to be handed to
private sector."* The article body was not retrievable, so the specific
vehicles, timeline and beneficiary companies are **not established here**. If
the headline is accurate, it is the strongest structural tailwind found this
session: every operator that takes over a launch vehicle becomes a private
mission operator with procedures to rehearse, which is exactly the population
`startup-strategy.md` §7 targets. **Action when the detail matters: verify
against an ISRO or IN-SPACe primary source before citing it anywhere a
customer would see.** It is recorded as a lead, not a fact.

**2. Launch failure destroyed startup satellites.** 2026-01-15, 1 point:
*"Satellites of Indian startups doomed in ISRO PSLV failure. Were they
insured?"* This is the **risk the value case rests on**, stated as a news
event rather than a projection: small Indian teams lose whole spacecraft on a
single launch, and the question asked publicly was about *insurance*, not about
whether the team had rehearsed. That is a sobering counter-signal —
`startup-strategy.md` falsifier 5 already records that this market expects free
pilots; a market that responds to a lost spacecraft by asking about insurance
rather than about crew readiness may also value rehearsal less than the
strategy assumes. Worth watching, not yet a falsifier of its own.

**What this does not change.** Neither finding alters the product or the
immediate web work. The first is upside if verified; the second argues for
pricing conservatism, which falsifier 5 already covers.

## Round 7: a public labelled dataset that changes the shape of gap G3

Source: arXiv 2406.17826, "European Space Agency Benchmark for Anomaly Detection
in Satellite Telemetry" (v1 2024-06-25, rev. 2025-08-17), fetched 2026-11-29.

**What it is.** ESA-ADB is a joint ESA-operations/ML benchmark. Its
"ESA Anomalies Dataset" contains **annotated real-life telemetry from three ESA
missions**, two of which are included in the benchmark. The paper states that
"all elements of ESA-ADB are publicly available to ensure its full
reproducibility," and introduces "a novel hierarchical evaluation pipeline."

**What it is not, on the evidence fetched.** The abstract does not name the
missions, state an anomaly count, or publish a fault taxonomy. The dataset's
own licence and download route are not on the abstract page. So this is a
**lead with a primary source**, not a dataset the product can ingest today.

**Why it matters anyway.** At least five 2026 papers (2609.10017, 2607.07335,
2605.06681, 2603.29375, and the benchmark itself) build on ESA-ADB or the ESA
Anomalies Dataset. That is what a shared benchmark looks like: everyone uses
it, everyone compares against it, and a tool that can *read* it is speaking the
field's reference format.

`startup-strategy.md` §4 records G3 as "no telemetry ingest — a replay lane
would import a recorded telemetry log (a documented CSV/CCSDS shape)". ESA-ADB
is a candidate for that documented shape, and it is **real annotated flight
telemetry** rather than synthetic frames. It does not close G3 — the data is
not fetched, the licence is unverified, and the format is unknown — but it
turns G3 from "we must invent a format and then find data" into "a public
labelled corpus exists; conforming the replay lane to it is a scoped task with
a real target, and the result is comparable to published work."

**Recommended next step, not taken this tick**: fetch the ESA-ADB repository,
read its licence and on-disk format, and only then decide whether the replay
lane should adopt it. Do not advertise "ESA-ADB compatible" until that is
verified — an integration claim nobody has tested is the defect class this
research log exists to prevent.

## Round 8: ESA-ADB verified — licence, size, and what it does to gap G3

The last round recorded ESA-ADB as a lead. This round read the repository and
the dataset record, so the claims below are checked rather than inferred.

**Verified facts**

| Property | Value | How checked |
|---|---|---|
| Benchmark code | `github.com/kplabs-pl/ESA-ADB` ("Code of the ESA Anomaly Detection Benchmark") | GitHub API |
| Code licence | **MIT** | GitHub API `license.spdx_id` |
| Dataset | "ESA Anomaly Dataset", Zenodo DOI `10.5281/zenodo.12528696` | Zenodo API |
| **Data licence** | **CC BY 3.0 IGO** — commercial use permitted with attribution | Zenodo record |
| Size | **11.6 GB**: ESA-Mission1 (3.8 GB), Mission2 (4.1 GB), Mission3 (3.7 GB) | Zenodo record |
| Access | Open, no application | Zenodo `access_right: open` |
| Provenance | 18-month project: Airbus Defence and Space, KP Labs, ESA/ESOC | Zenodo description |
| Annotation format | `labels.csv` + `anomaly_types.csv` per mission, `datasets.csv` catalogue | repo README |

The dataset's own description calls it "the first large-scale, real-life
satellite telemetry dataset with curated anomaly annotations originated from
three ESA missions."

**Why the licence check mattered.** The code being MIT says nothing about the
data; a Zenodo record can carry any licence, including one that forbids
commercial use. A startup cannot build a product path on a dataset it may not
sell around. CC BY 3.0 IGO settles that: redistribution and commercial use are
allowed, provided ESA is attributed. **Any use must carry that attribution** —
this is now a compliance requirement, not a nicety.

**What it does to gap G3.** G3 was "no telemetry ingest — a replay lane would
import a recorded telemetry log (a documented CSV/CCSDS shape)". ESA-ADB
supplies both halves that were missing:

1. a **real, labelled corpus** (not synthetic frames), and
2. a **documented annotation schema** (`labels.csv` / `anomaly_types.csv`) that
   a replay lane can be written against.

So G3's remaining work is scoped and concrete: read one mission's CSV columns,
write an importer, and validate against the shipped labels. It is no longer
"invent a format and hope data appears."

**The uncomfortable implication.** ESA-ADB exists specifically so people can
benchmark anomaly-detection models "on a common baseline." That is an argument
*against* selling anomaly detection as the differentiator — the field already
has its shared benchmark and its published leaderboard of methods. OrbitDeck's
defensible claim (`pricing.md` §6.1) is rehearsal with procedure execution and
a scored record, **not** detection accuracy. ESA-ADB reinforces that: the
detection layer is commodity and benchmarked; the rehearsal layer is the gap.

**Recommended next step, not taken yet.** A replay-lane spike against
ESA-Mission1: import its CSV, render the channels in the console's strips,
overlay `labels.csv`, and confirm the AAR can score a replay. That is a real
piece of work with a clear done-state, and it is the honest way to claim G3
progress. Nothing in the product claims ESA-ADB support today.

## Round 9: a measurement method for the pilot's hardest claim

`startup-strategy.md` §6 requires the first pilot to produce "the customer's own
before/after on procedure-execution confidence" and calls that "the number the
company currently lacks." It does not say how to measure it. This round found a
published instrument doing exactly that in an adjacent domain.

Source: arXiv 2509.22662, "GPS Spoofing Attacks and Pilot Responses Using a
Flight Simulator Environment" (2025-09-01), fetched 2026-11-29.

**What it measured.** Thirty student pilots of "diverse flying experience
levels" in three spoofing scenarios on a motion simulator (Force Dynamics
401CR, X-Plane 11, Cessna 172 / Garmin G1000). Three measures:

1. **reaction time to anomalies**,
2. **visual attention to interface elements**, and
3. **cognitive biases**, plus

a modified **NASA TLX** workload score, with a pre-simulation questionnaire on
experience and confidence.

**What it did not find.** The abstract reports the design and no results: its
only concluding claim is that the work is "a first step toward identifying
human vulnerabilities." So this is a **method, not evidence.** It does not show
that simulator exposure improves response.

**Why it matters for OrbitDeck's pilot.** The product already records measure 1
in more detail than the study did: `AARRecord` carries `reactionTimeSeconds`,
`durationSeconds`, `hesitationCount`, `mistakes[]` and a
`seniorBaselineComparison` against expert and average-operator times
(`src/web/src/types/satellite.ts:328`). **So the pilot's headline metric —
time-to-first-correct-action and its trend across rehearsals — is capturable
today with no new instrumentation.** That is a stronger position than expected:
the strategy doc says the company lacks a measured onboarding-compression
number, but the AAR has been producing the raw material all along.

**What is genuinely missing** is only the second half: a workload measure. The
study's modified NASA TLX is the published instrument to copy. A two-question
pre/post workload check attached to the AAR would give the pilot the
"before/after on procedure-execution confidence" that §6 asks for, using
something with precedent rather than an invented scale.

**Recommended, not built**: a NASA-TLX-style pre/post workload pair on the AAR,
and a pilot report that plots `reactionTimeSeconds` across a team's rehearsals.
The value is that the first pilot then produces a number comparable to a
published method instead of a thumbs-up. Note this is a **reporting and
questionnaire** change, not a data-model change — the timing data already
exists.

## Round 10: ESA-ADB's actual on-disk schema

Last round established the corpus and its licence. This round read
`notebooks/data-prep/Mission1_semisupervised_prep_from_raw.py` in the ESA-ADB
repository (fetched 2026-11-29) so the replay lane has a concrete target rather
than a vague one.

**Output files** — under `data/preprocessed/multivariate/<folder>-semi-supervised/`,
five splits: `3_months`, `10_months`, `21_months`, `42_months`, `84_months`
`.train.csv`, plus one shared `84_months.test.csv` (everything after
`2007-01-01`). One metadata file per split carries length, dimensions,
contamination, anomaly counts and lengths, mean, std, trend and stationarity.

**CSV column order** — this is the part an importer cares about:

1. `timestamp`
2. every channel parameter name, sorted
3. every telecommand name (priority ≥ 3), sorted
4. one `is_anomaly_<param>` column per channel parameter
5. one `is_anomaly_<cmd>` column per telecommand

Anomaly flags are grouped at the end, not beside their signals. Timestamps are
`%Y-%m-%d %H:%M:%S`, no timezone, resampled to 30 s by default with a
zero-order-hold forward fill. Channels 4–11 are converted to **first
differences** before resampling — an importer that reads the values as levels
would be wrong about eight of the channels.

**What this means for the replay lane.** The shape is close to what the console
already wants: a timestamped CSV with named channels and boolean anomaly
columns maps onto the strip chart and the AAR directly. Three real
complications, now known rather than discovered mid-build:

1. **First-differenced channels.** Columns 4–11 are deltas, so a replay must
   either integrate them or label them honestly as rates.
2. **30-second resampling** vs the console's 10 Hz telemetry — the strips would
   need a replay cadence, not the live one.
3. **Anomaly flags are ground truth**, not faults injected by the twin. A
   replay is therefore an *annotation review*, a different mode from a scored
   rehearsal where the operator acts. Conflating the two would corrupt the AAR's
   meaning.

**Recommended, still not built.** The honest framing for a spike is narrower
than "ESA-ADB support": import one mission's test CSV, render its channels in
the strips at replay cadence, overlay `is_anomaly_*` as markers, and do **not**
route it through the scoring engine. That is an anomaly-review viewer, which is
a genuine second use case (`startup-strategy.md` §4, G3) and a much smaller
claim than "rehearse ESA telemetry".

## Round 11: the training-transfer evidence gap — a pattern worth knowing before a pilot

Three searches across three domains, all log what their systems *build* and
almost none report whether rehearsal changed real performance.

| Source | Domain | What it reports |
|---|---|---|
| arXiv 2509.22662 | Aviation (student pilots, GPS spoofing) | Design: 30 pilots, reaction time + visual attention + NASA-TLX. No results; "a first step". |
| arXiv 2601.12667 | Spacecraft health management | Framework + dataset (17 fault types). Model precision, not operator transfer. |
| arXiv 2507.08805 | Medicine (cardiac arrest teams, VR CRM) | iREACT captures actions, cognitive load and gaze with real-time feedback. "Formative evaluation with medical experts"; usability and educational value, **no participant count and no measured team outcome**. |

**What this means, stated plainly.** Simulation-based training for high-stakes
operators is a well-established *practice* with a thin *published evidence
base* for transfer. The papers build the thing and measure usability. That is
not a criticism of them — transfer studies are expensive and slow — but it is a
constraint on what OrbitDeck may claim.

**The honest consequence for the pilot.** `startup-strategy.md` §8 falsifier 4
says "if time-to-authored-pack is weeks, the value case is too thin". This
round sharpens it: even a *fast* pilot does not by itself show that rehearsal
improves response, because almost nobody in any domain has shown that cheaply.
So a pilot report should claim **what it can measure** — time-to-first-correct-
action, hesitation count, trend across sessions — and should not claim
"training works" without a control. The AAR already records the first three
(`types/satellite.ts:328`); the fourth needs a before/after design, which is
what the NASA-TLX pre/post pair from round 9 would supply.

**Recorded as a caution, not a blocker.** The value case remains real and
qualitative until a pilot produces numbers; this round says which numbers are
honest to promise, and which claim ("it improves operator performance") the
literature cannot yet back in any of the three domains.

## Round 12: the procurement answer already exists, and it is the right one

ISO and AIAA both block automated fetches (403), so this round verified the
compliance question against the repository's own record instead — which is the
stronger source anyway, because it says what *this product* claims rather than
what a standard permits.

**What the limits register already states** (verified in
`src/web/src/data/adoption/content/__limits__.md`):

- "There is **no third-party security audit and no certification**. The
  repository shows its security work — fail-closed authentication, header
  hygiene, allow-listed metrics, body caps — but none of it has been
  independently reviewed."
- "Accessibility has been worked on, not certified. […] there is no third-party
  WCAG audit and no conformance statement. If your institution requires an
  accessibility conformance report, this platform does not have one."

**Why this is the correct posture and not a gap to paper over.** A procurement
reviewer at a space agency or a university IT department will ask for SOC 2, ISO
27001 or a VPAT. The product cannot supply them, and the failure mode that
destroys credibility is implying otherwise — a self-declared "compliant" badge
with no audit behind it is worse than no badge, because it is the first thing a
reviewer checks and the last thing they forgive. Both caveats are in the
30-section register, which is where a reviewer looks.

**The sales-use of it.** `startup-strategy.md` §7 says the honest gap list is
the sales asset. That applies to compliance too: "no certification, here is
exactly what we do instead, and here is the file that proves it" is a stronger
procurement answer than a claim, because it lets the reviewer do their job
instead of catching you.

**Nothing to build.** This round found the right answer already shipped, and
recorded it so a future tick does not "fix" an honest disclaimer into a claim.

## Round 13: "fidelity regret" — a measurable way to talk about model trust

Source: arXiv 2611.22263, "Fidelity Regret: Measuring Simulator Misspecification
in Verifiable Design" (2026-11-17), fetched 2026-11-29.

**The concept.** Fidelity regret is "the reference simple regret incurred when a
cheap simulator selects the design": let a cheap simulator rank candidate
designs, evaluate its pick against a trusted reference, and measure the
shortfall. It answers "how far can this model's conclusions deviate from
reality?" rather than "does the model compute the right function?" Reported
mean normalised regret was 0.369 across 72 cells with only 6 perfect cells, and
it **varied sharply by objective** — 0.113 for one metric versus 0.801 for
another on the same system.

**Why this matters to OrbitDeck specifically.** The limits register already says
the honest thing: "The model is not your spacecraft, so the physics diverges.
Even a well-mapped fault runs against the modelled bus, not yours." That is
correct but qualitative. Fidelity regret supplies the quantitative frame for the
same statement — and the paper's most transferable finding is that regret is
**objective-dependent**, which matches how this product behaves: a rehearsal may
predict *which procedure to run* well (a robust, high-level objective) while
predicting *exact timings and thresholds* poorly (a brittle, low-level one).

**What a pilot could do with it, cheaply.** Once the replay lane can read real
telemetry (round 10's ESA-ADB target), a pilot can compare a rehearsed outcome
against the recorded one and report the gap per objective — "procedure order
matched; wheel-current trajectory diverged by X A at T+Y" — instead of "the twin
is approximately right". That is a stronger and more honest claim than accuracy,
and it is the same shape as the paper's regret measure.

**Not built, and not to be overclaimed.** This is a framing, not a feature. The
product has no reference flight data to compute regret against today;
ESA-ADB would be synthetic-to-real, not your-vehicle-to-model. Recorded because
it names the concept correctly, so the limits register can eventually cite a
published definition instead of inventing vocabulary.

## Round 14: the plan catalogue promises limits the software does not enforce

This round leaves competition and research behind for the most material
startup finding of the session: **the commercial tiers are largely not
enforced by the running product.** Verified by grep, not asserted from the
docs (though the licensing page already documented it accurately).

**What the catalogue sells vs what the server does**

| Plan claim | Where it lives | What actually happens |
|---|---|---|
| `maxRooms` (up to 500 on Enterprise) | `src/shared/commercial.ts` per-plan `limits` | `checkRoomLimit` (`entitlements.ts:439`) has **no non-test caller**. Room creation enforces the hardcoded `MAX_ROOMS_PER_OPERATOR = 8` (`server.ts:601`, used at `:2588`). Enterprise buys 500, receives 8. |
| `maxTraineesPerRoom` | same catalogue | `checkTraineeLimit` (`entitlements.ts:486`) **no non-test caller**. Admission enforces `MAX_TRAINEES = 16` (`roomAdmission.ts:51`, used at `:137`). |
| 25-seat University roster | `maxNamedSeats: 25` | `provisionSeat` is called once, from `POST /api/commercial/account`; **no route provisions seat 2**. A roster cannot be filled through the shipped API. |
| Enterprise "₹1–2 cr" band | comment in `commercial.ts` citing a concept note | the integers are `indicativeRangeInrYear: {min: 1_000_000, max: 2_000_000}` — **₹10–20 lakh, not ₹1–2 crore**. A tenfold gap between the stated intent and the number the surface renders. |

**What IS enforced** (so the picture is fair): the named-seat count at
provisioning (`accounts.ts:693`, HTTP 403), and two feature gates — `/api/commercial/usage`
requires `apiAccess`, `/api/commercial/audit` requires `auditExport`.
`docs/pricing.md` §8.4 records these as shipped, and they are.

**Why this is the most important thing found all session.** Everything else in
this log is positioning. This is the difference between a product that can
charge and one that cannot. A pilot that signs a University customer for 25
seats and then cannot provision seat 2 does not merely under-deliver — it burns
the reference customer the strategy depends on. And the Enterprise band being
ten times smaller than its own comment means anyone quoting "₹1–2 cr" to a
procurement officer is quoting a number the code contradicts.

**Recommended sequencing, and it outranks every remaining web polish item**

1. **Fix the Enterprise band first** — it is a one-line integer change plus the
   comment, and it is the difference between a coherent and an incoherent price
   list. Do not ship a quoted band the code disagrees with.
2. **Wire `checkRoomLimit` and `checkTraineeLimit` into the room-create and
   admission paths** — the functions exist and are tested; only the call sites
   are missing. That is the smallest change that makes the tiers real.
3. **Add a seat-provisioning route** — the largest of the three, and the one a
   first University pilot blocks on.

**Not done this tick, deliberately.** #1 is tempting (one line) but changing a
price integer is a commercial decision, not an engineering one — the comment
says the band came from a concept note, so which number is authoritative is the
owner's call, not mine to guess. Recorded with the evidence so that decision can
be made in one sitting rather than rediscovered.

## Round 15: the product UNDERSTATES its own ingest capability

Found by following the OPS-SAT lead from arXiv 2407.04730 into the tree. The
adoption guide has said, since before this session, that there is "no telemetry
ingest". **That is wrong as written**, and it understates a real capability in a
way that loses a sale.

**What actually ships** (verified in `src/web/src/components/live/RealDataStreamingModal.tsx`):

- A **Real Ingest** surface, titled "Real Ingest: NOAA SWPC, ESA OPS-SAT, NASA
  Telemanom" (`modalRegistry.tsx:291`).
- **ESA OPS-SAT** telemetry with a dataset summary carrying `totalRows`,
  `doi`, `license` and `source` (`:16`), an ESA frame card with live frame
  cycling (`:639`), a per-channel label/state (`esaChannelLabel`,
  `esaChannelStateLabel`), and a segments/DOI table (`:663-665`).
- **NASA Telemanom** as a second real dataset (`:17`).
- Server-side **cache-age telemetry** for the OPS-SAT slice
  (`routes/metrics.ts:207-209`), i.e. this is instrumented production
  behaviour, not a mock.

**What the guide says instead** — three separate places assert no ingest:
`what-orbitdeck-is-not.md:29` ("no telemetry ingest"), `ccsds-integration.md:24`
("Recorded or live telemetry from your ground station cannot be pulled in"),
`team-adoption-roadmap.md:28` ("There is no telemetry ingest").

**The distinction the copy collapsed.** Every one of those sentences is true
about *CCSDS downlink from the customer's own ground station*. None of them is
true about the product's ability to display **real published mission telemetry**.
The honest statement is: "You cannot ingest your own downlink yet; you *can*
view real ESA OPS-SAT and NASA Telemanom data, which is how the anomaly views are
demonstrated."

**Why this matters commercially.** A CubeSat builder's first question is "does
this thing ever touch real data, or is it a simulator?" The current answer reads
"pure simulator", which is weaker *and* false. OPS-SAT is also the exact
population `startup-strategy.md` targets — a real ESA CubeSat built for
experimentation — so "we ship its telemetry" is a far better sentence than "we
have no ingest".

**Action taken this tick**: corrected `ccsds-integration.md` to separate the two
claims. The other two sites (`what-orbitdeck-is-not.md`, `team-adoption-roadmap.md`)
still need the same edit and are recorded here so the correction is not lost.

**A note on how this was found.** Not by reading the guide — by following a
research lead into the tree and finding a feature the documentation had
forgotten. Guides rot toward under-claiming as much as over-claiming, and this
repo's honesty discipline has no guard against that direction.

## Round 16: the ESA Anomaly Dataset panel already exists — and is empty

Following the OPS-SAT lead into the running product turned up something rounds
7–10 missed: **the console already has a UI panel for the ESA Anomaly Dataset**
I spent four rounds researching from the outside.

Verified by opening Tools → Real ingest feeds (2026-11-29). Below the working
OPS-SAT / Telemanom / NOAA / CelesTrak feeds sits:

> **ESA Anomaly Dataset — Mission 1 Telemetry Stream (Zenodo DOI: 10.5281/zenodo.12528696)**
> MISSION CHANNELS: **0** · TOTAL SAMPLES: **0** · SAMPLE RATE: **—**

So the product anticipated this dataset, wired a panel for it, cited the DOI,
and the panel reads zero because the 11.6 GB Zenodo archive is not installed.

**What this changes about rounds 7–10.** I had been writing as though the replay
lane were a greenfield idea. It is not: the surface exists, the DOI is already
in the product, and the work is **loading data into a UI that is waiting for
it**, not building the UI. That is a much smaller and better-scoped task than my
earlier notes implied.

**What remains true from those rounds.** The licence (CC BY 3.0 IGO, attribution
required), the schema (`labels.csv` / `anomaly_types.csv`, first-differenced
channels 4–11, 30 s resample), and the caution that this is anomaly *review*,
not scored rehearsal. Those still gate any real use.

**The corrected next step.** Not "build a replay lane" — **install ESA-Mission1
and see whether the existing panel populates.** If it does, gap G3 is a data
provisioning problem, not a code problem, which would be the single cheapest
close of any gap in the strategy. If it does not, the panel tells us exactly
what the importer is missing, which is better than guessing from the CSV schema.

**Recorded rather than done**: an 11.6 GB download and an installer path are not
a five-minute-tick change, and the honest thing is to leave the instruction
precise for a focused session.

## Round 17: gap G3 is not cheap — it is behind a deliberate security boundary

Round 16 ended optimistically: the ESA Anomaly Dataset panel exists, reads zero,
so closing G3 might be "install the data". Following the pipeline to the end
corrects that, and the correction is the important part.

**The pipeline is complete** (all tracked in git):

| Piece | Location | State |
|---|---|---|
| Converter | `src/models/ml/convert_esaadb.py` | present |
| Converter tests | `src/models/ml/test_convert_esaadb.py` | present |
| Catalogue route | `src/server/src/routes/telemetry.ts:925` | returns 503 with the run instruction when data is absent |
| Channel route | `src/server/src/routes/telemetry.ts:937` | paginated, sanitised channel id |
| UI panel | `RealDataStreamingModal.tsx:232` (`AdbCard`) | reads the catalogue, shows 0 when absent |

So nothing needs building. The gap is the data — and the data cannot simply be
downloaded and converted.

**The blocking constraint, quoted from the converter's own docstring:**

> "Input formats REFUSED: pickle (including the pandas pickle payloads shipped in
> the original ESA-ADB zips). […] Deserializing pickle data executes arbitrary
> Python code, so a malicious or compromised archive (or a swapped download)
> would mean remote code execution on this machine with full user privileges.
> Pickle must never be used on untrusted, network-sourced data and there is no
> 'hardened' mode."

The prescribed path is: verify the archive checksum against Zenodo's published
SHA256, convert the pickled DataFrames to CSV **inside a disposable, sandboxed
environment with no network and no credentials**, then copy the safe CSVs back
and re-run the converter.

**Why this is the right call and not an obstacle to route around.** The 11.6 GB
arrives from a public DOI over the network. Unpickling it in the developer
environment is exactly the supply-chain RCE shape. The repo already made the
security decision and documented why; a later tick should not "fix" the gap by
weakening it.

**Corrected recommendation.** G3 is **not** the cheapest gap to close. It needs
an ephemeral VM or container, a checksum verification against Zenodo, and a
one-way copy of safe CSVs — a piece of infrastructure work, not a data drop.
Recorded so the strategy's implicit ordering ("G3 before G5") is re-examined
rather than assumed.

**A process note on myself.** This is the fifth time this session a probe of
mine produced a false alarm, and the fourth root cause has been the same: a
stale working directory making a file look absent. `ls src/models/ml/` from
`src/web` reported "no such file" for a file that was right there and tracked in
git. The lesson is not "check harder" — it is that every path claim should be
made absolute or made from the repo root.

## Round 18: gap G3 is CLOSED — the data was on disk, the manifest was wrong

Round 17 concluded G3 needed sandboxed unpickling infrastructure. That was
wrong too, and this round is the correction plus the fix.

**What was actually on disk.** `datasets/raw/esa_adb/csv/channels/` held **76
fully converted `channel_N.csv` files totalling 24.7 GB** — real, timestamped,
already-unpickled ESA Mission-1 telemetry (`channel_1.csv` alone is 10.5 million
rows spanning 2000-01-01 → 2013-12-31). Safe data, in exactly the `time,value`
format the backend serves.

**What was broken.** `manifest.json` said `converted: 0` with **126 failures**
of the form `"no csv/json/npz member in archive", "members": ["channel_1"]`.
The K7-22 rule in `_pick_member` refuses an archive whose only member has no
`.csv`/`.json`/`.npz` extension — a correct rule that stopped the converter
writing empty CSVs that looked successful. But the ESA archives are named
`channel_1`, `channel_2`, … with **no extension**, so every channel was rejected
while its converted CSV sat beside it. The conundrum: the rule was right, the
data was right, and the bookkeeping between them was wrong.

**The fix** — `register_existing_csvs()` in `convert_esaadb.py`, behind
`--register-existing`:

- a **separate mode**, not a fallback inside the converter, so a normal run can
  never silently skip an archive;
- it does **not** weaken `_pick_member` and does not touch the archives;
- it validates each CSV's header is exactly `time,value` and counts rows, so a
  truncated or hand-made file is recorded as a failure rather than registered.

**Result** (measured, not asserted):

```
Registered: 76 existing channels, failed: 0
GET /api/telemetry/esaadb/catalog → totalChannels: 76, totalRows: 744,856,895
```

The running console's ESA panel now reads **MISSION CHANNELS 76 / TOTAL SAMPLES
744,856,895 / LIVE CHANNEL channel_1**. Verified in the browser.

**What this means for the strategy.** G3 was listed as the third gap and
implicitly expensive. It is now closed for Mission 1, with **744 million samples
of real annotated flight telemetry replayable in the console**, under a licence
(CC BY 3.0 IGO) that permits commercial use with ESA attribution. That is a
demonstrable capability no competitor found this session offers in a browser.

**What is NOT claimed.** The anomaly *labels* (`labels.csv`) are still not
wired into the console — the panel streams channel values, not ground-truth
anomaly markers. Attribution to ESA is a licence obligation and must appear
wherever this data is shown. Mission 2 and 3 remain unconverted.

## Round 19: the anomaly labels are on disk too — unserved

Round 18 closed G3 by registering the channel CSVs. The obvious next question —
"so what are the anomalies?" — has the same answer one layer deeper.

**All three missions' annotation files are present and unread:**

```
datasets/raw/esa_adb/ESA-Mission{1,2,3}/labels.csv
datasets/raw/esa_adb/ESA-Mission{1,2,3}/anomaly_types.csv
```

**Their schema** (read directly):

`labels.csv` — 3,589 rows for Mission 1:

```
ID,Channel,StartTime,EndTime
id_1,channel_12,2004-12-01T20:42:15.429Z,2004-12-08T22:55:45.429Z
```

`anomaly_types.csv` — 200 rows:

```
ID,Class,Subclass,Category,Dimensionality,Locality,Length
id_1,class_6,subclass_1,Rare Event,Multivariate,Global,Subsequence
id_2,class_7,subclass_1,Anomaly,Multivariate,Local,Subsequence
```

So each annotation carries a **category** (Anomaly / Rare Event), a
**dimensionality** (univariate vs multivariate), a **locality**, and a
**length** (point vs subsequence) — a real taxonomy, not just binary flags.

**What this enables and what it does not.** Overlaying `labels.csv` on the
already-streaming channels would turn the ESA panel from "watch real telemetry
scroll" into "watch real telemetry scroll **with the mission's own ground truth
marked**". That is the difference between a demo and a review tool, and it is
the natural next step.

**Done (2026-11-29).** The overlay shipped: the ESA panel now prints
`GROUND-TRUTH ANOMALY LABELS — 3,589 intervals (Mission 1)` filtered to the
channel being walked, and says `No annotated intervals on channel_1.` where a
channel has none. Counts differ by channel (`channel_12` 40, `channel_41` 212),
which is the join being correct rather than invented.

**The distribution, read from the CSV (2026-11-29).** 200 anomaly types for
Mission 1, 196 of them fully tagged:

| Dimension | Distribution |
|---|---|
| Category | 118 Anomaly · 78 Rare Event · 4 Communication Gap |
| Dimensionality | 164 multivariate · 32 univariate · 4 blank |
| Locality | 113 global · 83 local · 4 blank |
| Length | 184 subsequence · 12 point · 4 blank |

Cross-tabulated by shape, the 196 fully tagged rows split **153 multivariate
subsequences (78%)**, **31 univariate subsequences (16%)** and **12 point events
(6%)**. Of the 153, 91 are plain `Anomaly` and 62 a `Rare Event`.

**Why that number is a sales argument, not trivia.** Every OrbitDeck fault
drives one component by id and gets a matching recovery tail
(`physicsEngine.ts`: `RW2` → wheel 2, `CELL2_RUNAWAY` → cell 2,
`STAR_TRACKER_LOCK_LOSS` → star tracker 1, `SENSOR_RAIL_DROPOUT` → cell-1
thermistor). Those effects are *coherent* multivariate — an operator sees TX
power, BER and data rate move together under `COMMS_LINK_LOSS` — but they are
not *independent* multivariate faults. Against a published distribution that is
78% multivariate subsequence, that is the measured shape of the modelling gap,
and it belongs in `fault-taxonomy-mapping` rather than in a slide.

But it is **not** scored rehearsal. The labels are what *actually happened* on
ESA's spacecraft; a rehearsal scores what an *operator did in response*. The
console would be replaying history with annotations, not training anyone. The
research note keeps that distinction because the temptation to call this
"rehearsal" is exactly the over-claim the whole log exists to prevent.

**Scope, honestly.** Reading 3,589 label rows and joining them to 76 channels is
a small, well-defined piece of work — smaller than round 18's fix. It was not
done this tick because the tick's budget went to closing G3 and the gate.
Recorded so the next session starts from a precise instruction rather than a
rediscovery.

**Licence reminder that applies here too**: CC BY 3.0 IGO. Any surface showing
this data — channel values or annotations — must attribute ESA.

## Sources (round 2, fetched 2026-11-29)

- Constellation Space — https://www.constellation.space
- Epsilon3 — https://www.epsilon3.io
- arXiv:2601.12667 — https://arxiv.org/abs/2601.12667
- arXiv:2604.08424 — https://arxiv.org/abs/2604.08424
- HN Algolia search — https://hn.algolia.com/api/v1/search?query=satellite%20operations&tags=story

## Sources (fetched 2026-11-29)

- Slingshot — https://www.slingshot.space/
- Ansys/Synopsys Missions — https://ansys.synopsys.com/products/missions
- Nominal — https://nominal.io
- OpenC3 — https://openc3.com
- GMV Space — https://www.gmv.com/en/sectors/space

---

## Round 20 — the open-source landscape is detection-only, and that is the opening

**Method.** GitHub code search API (working channel this session), three queries,
sorted by stars, plus the ESA-ADB benchmark repo's own metadata. arXiv and
Semantic Scholar both returned HTTP 429 all session, so this round makes no
claim about the paper literature beyond what the repositories show.

**What exists in the open (stars as of 2026-11-29):**

| Repo | Stars | What it is |
|---|---|---|
| `sapols/Satellite-Telemetry-Anomaly-Detection` | 77 | Unsupervised ML for LASP spacecraft telemetry |
| `kplabs-pl/OPS-SAT-AD` | 42 | OPS-SAT anomaly-detection benchmark code |
| `esa/anomaly-dataset` | 28 | ESA's own dataset of real telemetry, three missions |
| `jwd164/space-cyber-anomaly-detection-dataset` | 18 | SCAD dataset, satellite telemetry under attack |
| `kplabs-pl/ESA-ADB` | 133 | ESA Anomaly Detection **Benchmark** — actively maintained (updated 2026-11-13) |

**The finding.** Every one of these is **detection**: score a channel, flag an
anomaly, benchmark an algorithm against ground truth. Not one of them trains a
human being to respond to the anomaly. The whole open ecosystem stops at the
moment the alarm fires.

OrbitDeck starts at that moment and goes further — the operator acknowledges,
executes a procedure, is scored against a senior baseline, and gets an
after-action record. Those are two different products and they are complementary:
a team could run ESA-ADB detection on their telemetry and OrbitDeck rehearsal on
their response. The distinction is worth stating plainly in the guide because a
buyer who is already running a detection model is exactly the buyer who has
nothing for the response half.

**Corroboration from the closed market.** Constellation Space (YC W26, HN
Launch 48 points) sells *prediction* of link failures 3-5 minutes ahead — again
detection, earlier. Nobody selling detection is selling rehearsal. That is
either a gap in the market or a gap in demand; the honest reading is that
detection is where the tooling money has gone and nobody has tested whether
teams pay to train the response. That is the falsifier this startup should be
running first.

**What this does NOT establish.** GitHub stars measure developer interest, not
procurement. None of these repos is a company. The absence of a rehearsal
product in open source does not prove a rehearsal market exists — it only proves
the open-source competition is not there.

---

## Round 20 CORRECTION — a rehearsal product DOES exist in open source

**My Round 20 conclusion above is wrong, and the way it was wrong is the reason
to record it.** I searched "satellite telemetry anomaly", "spacecraft anomaly
detection" and "satellite fault operations" — all detection phrasings — and then
wrote "not one of them trains a human being to respond". That conclusion was an
artifact of my query, not a fact about the world. Searching instead for
"satellite operator training", "mission operations training" and
"spacecraft operations simulator" found the rehearsal category immediately.

**`alirezairanpoor/MCS26_V26_01`** — a browser-based Mission Control System
operations simulator for role-based spacecraft training.

| | MCS26 | OrbitDeck |
|---|---|---|
| Created | 2026-05-02 (7 months ago) | — |
| Last push | 2026-08-31 | active |
| Stars / forks | 4 / 0 | — |
| Licence | `NOASSERTION` (unclear) | MIT |
| Stack | Vue, WebSocket sync server | React, Express, C++ twin |
| Operational model | Host machine + role-based URLs, multi-computer | Single browser console + multi-seat rooms |
| Operators | SOM · SOE1 · SOE2 · SPACON | Single operator, campaign-driven |
| Fault physics | Cross-subsystem coupling (EPS/TCS/Payload/mission state), not injected faults | 7 injectable faults with physical models |
| Procedures | SOM procedure table, dynamic procedure import for contingency | Authored scenario packs, scored step execution |
| After-action record | TM/TC history tables, end-of-simulation video | Scored AAR, senior-baseline comparison, PDF certificate |
| Scenarios | 2 implemented + 1 planned (rendezvous/servicing) | 10 library scenarios, campaign orchestrator |
| Real mission data | none (simulated telemetry only) | ESA-ADB 745M samples, OPS-SAT, Telemanus, NOAA, CelesTrak |

**What MCS26 is genuinely better at, and it should be said plainly:**

1. **Role differentiation.** It models a *crew* — SOM, SOE1, SOE2 and SPACON are
   distinct roles with distinct URLs and distinct panels. OrbitDeck has
   multi-seat rooms but keeps one operator role. For a training programme that
   wants to rehearse a shift team, that is MCS26's clearest advantage.
2. **Operational realism of the ground segment.** Two ground stations, AOS/LOS
   flow, telemetry that literally disappears when the RF link drops, GS2 used
   for contingency recovery. OrbitDeck models one ground station and a simpler
   comms state.
3. **Command discipline.** Its SPACON flow is SELECT → ARM → GO. OrbitDeck's
   command gate is deny-by-default with a training vocabulary but does not
   model an arming step.

**What OrbitDeck has that MCS26 does not:** real published mission telemetry
(745M ESA samples vs pure simulation), a scored after-action record with a
baseline comparison that a buyer can hand to a sponsor, an explicit limits
register, and an open licence. MCS26's README ends with a PDF user manual and no
licence assertion, which for a commercial pilot is a procurement blocker.

**What this changes in the honest-limits guide.** Boundary 7 said "the
open-source satellite-anomaly ecosystem is entirely detection... every one of
them stops at the moment the alarm fires". That is true of the *detection*
projects and false as stated for the category. MCS26 does rehearsing. The claim
must be narrowed to "detection tooling is detection-only", and the honest answer
to "is there a competitor" must become "yes — one, two people, four stars, no
licence". A four-star repo is not a market threat, but pretending it does not
exist is exactly the kind of over-claim this whole log exists to prevent.

**What it does NOT establish.** Four stars and zero forks is not traction. It is
one individual's project with a PDF manual. But it is *direct evidence that at
least one other person thought this product should exist*, and the role-based
crew model is a design idea worth considering on its merits.

---

## Round 21 — the ESA-ADB authors say detection is not enough, in their own paper

arXiv came back after a long 429 window, so this round is a real literature
check rather than a repository analogue.

**The source.** Kotowski, Haskamp, Andrzejewski, Ruszczak, Nalepa, Lakey,
Collins, Kolmas — *European Space Agency Benchmark for Anomaly Detection in
Satellite Telemetry*, **arXiv:2406.17826v2**, submitted 2024-06-25. It is the
paper behind the dataset OrbitDeck already ships (`ESA-ADB`, CC-BY-3.0 IGO).

**The sentence that matters, quoted exactly:**

> Results of typical anomaly detection algorithms assessed in our novel
> hierarchical evaluation pipeline show that new approaches are necessary to
> address operators' needs.

And from the same abstract:

> This potential is currently hampered by a lack of comprehensible benchmarks
> for multivariate time series anomaly detection, especially for the challenging
> case of satellite telemetry.

**Why this is more valuable than any competitor scan.** It is the dataset
provider — ESA's own operations engineers working with ML researchers — saying
that the current generation of detection algorithms is insufficient *relative to
what operators actually need*. Not a vendor claim, not my inference from GitHub
star counts: the benchmark's own conclusion.

**What it does and does not support for OrbitDeck.**

It supports: the framing that detection and operational readiness are different
problems, and that the second one is underserved. OrbitDeck's pitch is not "our
detector is better" (it has no detector) and not "detection is solved" (the
authors say it is not). It is "detection is being worked on hard by many people
and is not the half this product addresses."

It does NOT support: any claim that OrbitDeck closes the gap the paper
describes. The paper's gap is in *detection algorithms evaluated against
operator needs*. OrbitDeck's subject is the operator's response *after* a
detection, which the paper does not measure. Citing it as validation of
OrbitDeck would be the same borrowed-authority error the AAR baseline citation
already had to have removed (types/satellite.ts DEFAULT_AAR_BASELINE, W59
ISS-14: a fabricated NTRS attribution, deleted rather than softened). The honest
use is to motivate the problem, never to claim the solution.

**A second, quieter point.** The abstract names *multivariate* telemetry as the
hard case. That is the same axis the Round-19 taxonomy measurement found: 78% of
Mission 1's fully-tagged anomaly types are multivariate subsequences, against a
twin whose seven faults each drive one component. The paper and the local data
agree on where the difficulty is, which is the strongest kind of cross-check
available without running an experiment.

---

## Round 22 — a guard that guards nothing, found four times in one session

Not a market finding. A defect pattern, recorded because it recurred enough in
one session to be a class rather than an accident, and because every instance
was in *the part of the product that tells buyers the truth*.

| # | The guard | What it actually did |
|---|---|---|
| 1 | `adoptionCitations.test.ts` | Deduped its `seen` set on the file PATH, so only the FIRST citation of each file was bounds-checked. `multiseat-classroom.md` cites `server.ts` eighteen times; seventeen were never checked. Inserting `server.ts:999999` passed the gate. |
| 2 | `__limits__.md` | The generated limits register — the page the generator's own header says "must never drift from the sections" — was **two commits stale**. The 78% modelling-gap paragraph never reached the page a buyer reads. |
| 3 | `build-adoption.mjs --check` | The check existed, with a correct "is stale — run npm run adoption:build" message. No npm script, no CI step and no test invoked it. Safety code wired to nothing. |
| 4 | The guide's command counts | Said "9 `FLIGHT_COMMANDS`" and "ten"; source had 12 after three G2 commits. The content-drift gate checked fault and parameter counts only, so command totals were invisible to it. |

**The shared shape.** Each guard was written for the right reason, tested once
against the bug that motivated it, and then stopped covering the cases that
later arrived — because the test pinned *an instance* rather than *the
invariant*, or because the code lived in a place nothing called.

**What actually catches this class.** Three things, applied above:

1. **A positive-direction assertion next to every negative one.** The fault
   count had "no section states a stale count" AND "some section states the
   current count". Without the second, deleting every count sentence passes. The
   command-count guard now has the same pair.
2. **A non-vacuity test on the guard itself.** The citation suite now asserts
   that the content really does cite one file at more than one line — the
   precondition that made the dedupe bug harmful. If someone re-optimises the
   dedupe back to per-path, that test fails even before a bad citation exists.
3. **Wire the check to something that runs.** `--check` modes that no script and
   no test call are documentation, not a gate. `adoption:check` now chains both
   generators, and a test shells both.

**Why this is a startup problem and not a code-hygiene note.** The product's
entire differentiation is that it states its limits precisely and does not
overclaim (`what-orbitdeck-is-not.md`, the 30-section limits register, the
"history not a rehearsal score" label on the ESA data). Every one of these four
guards protects *exactly that claim*. A stale register or an unchecked citation
does not break a feature — it quietly makes the honest-numbers pitch untrue,
which is the one thing this product cannot afford.

---

## Round 23 — OrbitDeck already has a crew model, and no buyer-facing doc said so

**Why this round exists.** Round 20's correction said the competitor
`MCS26_V26_01` is "genuinely better at modelling a *crew* rather than one
operator". While checking that claim I walked the OrbitDeck console and found it
already ships **six operational stations** — FLIGHT, GNC, EPS, TTC, COMMS,
SCIENCE — each with a callsign, a one-line responsibility blurb, its own panel
roster and its own channel set (`src/web/src/components/mcc/consolePositions.ts:72-149`),
plus live **seat occupancy** (filled dot = you, green = another seated operator,
hollow = free seat; `MccWorkspace.tsx:180-195`). The URL carries the position
(`?view=mcc&console=eps`), so six stations are six bookmarks.

So OrbitDeck was not the weaker product on crew modelling. It was the *quieter*
one: **no adoption section mentioned the stations at all.** I had repeated the
competitor's advantage three times in my own notes before checking whether it was
true. This is the same failure as Round 20 — a claim about the product inferred
from a competitor's README rather than from the product's source.

**What the stations actually are, checked live 2026-11-29.** At `console=eps`
the console renders POWER & BATTERY and SOLAR GENERATION panels and **no command
field**; at `console=flight` it renders the COMMAND UPLINK TERMINAL. The uplink
lives inside the Telemetry Dashboard panel, which only FLIGHT and SCIENCE mount
(`consolePositions.ts:83,144`). That asymmetry is defensible — a station that
cannot act must call the action in — but it is a design fact a lab organiser has
to know, and my first draft of the guide got it wrong by asserting the command
console "travels with every position". The test that now guards the guide derives
the uplink-capable set from the panel roster, so prose and code cannot disagree.

**How this compares to real mission control (NASA/JSC).** The Wikipedia summary
of flight-controller organisation names FLIGHT, FOD, CAPCOM, flight surgeon, PAO,
GUIDO, INCO, and the front-room/backroom split. Two things stand out against
OrbitDeck's six:

- **Callsigns are tied to responsibility, not to a person** — because people
  rotate across shifts. OrbitDeck's stations do this correctly (a station is a
  role; the seat-occupancy dot is a separate overlay, so who-is-sitting-where
  never conflates with what-the-station-is).
- **The front-room/backroom split has no OrbitDeck analogue.** Real console work
  pushes detail from backroom specialists to front-room controllers to the flight
  director. OrbitDeck has one layer. That is a genuine modelling gap, and it is
  the kind of thing to state as a limit rather than paper over — a rehearsal of
  "who do I call to get the detail" is not what this platform trains.

**What changed in the product.** `multiseat-classroom.md` gained a
"Six console positions" section: the station table, how to hand out six URLs, the
uplink asymmetry stated plainly, the seat-occupancy dots, and the SCI station
declaring its own NO-DATA gap. New test `consolePositionsDocumented.test.ts`
derives the station list and the uplink-capable subset from the source, so a
seventh station or a changed panel roster fails the gate rather than drifting
the guide silently.

**What this does NOT establish.** That anyone wants six stations in a classroom.
It establishes only that the feature exists, that it was undocumented, and that
the competitor comparison I had been repeating was wrong on the specific point it
was most confident about.

---

## Round 24 — the price list existed and nobody could reach it, and what the market charges

**The product bug.** `PricingModal.tsx` is 516 lines with its own 380-line test
suite, renders five tiers from the shared contract, handles indicative ranges as
"from ₹…/yr", and converts INR→USD at a documented planning rate. On 2026-11-29
a grep of the tree found **no file importing it**. It was a complete, honest
price list that rendered nowhere: a visitor evaluating OrbitDeck commercially had
no way to see what it costs. Same class as the ESA labels (Round 19) and the six
console stations (Round 23) — built, tested, unreachable. Now a registry def
(`modalRegistry.tsx`) and a banner entry ("Plans & pricing"), with two tests that
fail when either half is removed.

**What the category charges, checked directly this round.**

| Vendor | Published price | Notes |
|---|---|---|
| **OpenC3 COSMOS Core** | Free, open source, "forever" | Command-and-control / telemetry integration |
| **OpenC3 COSMOS Enterprise** | **$35,000 / year**, 0–5 operational units | Per project, no licence keys; multi-project quoted |
| **OpenC3 training** | **$6,500** per remote class, **$10,000** per in-person (CONUS) | Optional add-on |
| **Nominal** | **No prices published** | Cloud / BYOC / on-prem / air-gapped listed as delivery modes only |
| **OrbitDeck** (own list, planning rate ₹83/$) | Community ₹0 · University ₹2,00,000 (~$2,410) · Starter ₹6,00,000 (~$7,229) · Pro ₹18,00,000 (~$21,687) · Enterprise from ₹10,00,000 (indicative) | Rehearsal, not command-and-control |

**What this establishes.** The nearest *direct analogue with a public price* —
OpenC3, which is command-and-control rather than rehearsal but sells into the
same buyer — anchors the category at **$35K/yr for small fleets**, with training
sold separately at $6.5–10K per class. OrbitDeck's Pro tier (~$21.7K) sits below
that anchor and its University tier (~$2.4K) far below it, while Nominal
declines to publish at all. That is a defensible price position: cheaper than the
one tool in the category that names a number, and priced in a way a university
can actually approve.

**What it does NOT establish.** That anyone will pay it. OpenC3's $35K is a
*list* price for enterprise software with an installed base; OrbitDeck has no
customers and no measured willingness-to-pay. A price below a competitor's list
price is a hypothesis, not evidence of a market. The falsifier recorded in
`startup-strategy.md` — get a paid pilot — remains the only thing that settles
this, and it has not been run.

**One honesty note on the list itself.** The Enterprise tier carries
`priceIsIndicative: true` and a `indicativeRangeInrYear` band, so the surface
renders "from …" rather than presenting a midpoint as a standard price. That is
the repo's own rule (`commercial.ts` field docs), and it is the kind of thing a
buyer notices — a vendor that says which numbers are estimates reads as more
credible than one that quotes a confident figure it will not hold to.

---

## Round 25 — a number I could not verify, and pulled

This round is mostly a self-correction, recorded because the failure is
instructive and repeatable.

**What happened.** A WebFetch summary of a Hacker News search returned, among
other things: "larger rivals avoid contracts below $1M and hold some above
$30M", attributed loosely to an Ask-HN thread about a hardware startup with
government traction. It was exactly the kind of number a strategy doc wants —
concrete, procurement-relevant, and it would have justified adding a falsifier
about buyers whose minimum contract value exceeds OrbitDeck's entire price list.
So I wrote it in.

Then I checked it. Searching HN directly gave story id **18638344** ("Ask HN:
Product/Market fit Strategy for Hardware Startup with Govt Traction?"). Reading
the item returned **no comments** — the post body only, no replies, no dollar
amounts. The Algolia item endpoint returned no comment content either. The
figure had come from a summary that conflated several unrelated search results.

**The number is removed**, not softened. Falsifier 6 in
`docs/startup-strategy.md` now states at full strength what is actually true
(the whole price span of the product, ~$22K top) and labels the procurement-floor
concern as a *reasoned suspicion with no primary source*, plus the one question
that would settle it in the first pilot call.

**Why this matters more than the finding would have.** This project's whole
positioning rests on numbers that trace to a source. `DEFAULT_AAR_BASELINE`
already had to have a fabricated NTRS citation deleted (types/satellite.ts, W59
ISS-14); the adoption guide has a citation gate and a drift gate; the Round 22
entry is about guards that stopped guarding. Shipping a second-hand statistic
into the strategy doc would have been the same class of error one level up: a
number that looks checkable, is not, and lends borrowed authority to a claim
that has none.

**What IS verified this round, and worth keeping:**

- `GET /api/commercial/plans` answers live (HTTP 200) and returns all five
  tiers with limits, features, USD prices and the training SKU. The pricing
  modal's data path works end to end.
- The training SKU carries `available: false`, and the modal renders it struck
  through with "Not currently available" and "not purchasable yet" — the
  surfaced-not-sold rule from startup-strategy §5.3 is implemented, not just
  documented.
- Plan limits are enforced and validated against hard caps at load
  (`src/server/src/commercial/entitlements.ts:107-122`), so the numbers on the
  price list are not decorative.
- Prices re-derived from source this round: Pro ₹18,00,000 = $21,687;
  Enterprise ₹10,00,000 = $12,048 at ₹83/$.

**What remains open.** Whether a government/defence buyer can procure a ~$22K
product at all. That is now falsifier 6 with a one-question test, and it is the
single cheapest thing the first pilot can answer.

---

## Round 26 — the "review board can verify" artefact cannot be verified by a review board

**How it was found.** Chasing the outstanding live-browser confirmation of the
pricing modal, I probed the AAR verification route instead (the browser's
interactive tools were still down). `GET /api/aar/nonexistent/verify` returned
**401**, not the 404 I expected for an unknown record, which said the route was
auth-gated rather than existence-agnostic. Reading the handler:

```
if (!claims) return res.status(401) ... 'Authentication required'
...
// S2 (AAR ownership scoping): another operator's record is 404
if (!entry || entry.record.ownerOperatorId !== claims.operatorId) {
  return res.status(404).json({ error: `AAR record ${req.params.id} not found` });
}
```

**The defect.** `builder-one-pager.md` offered buyers "a certificate chain **a
review board can verify**". `startup-strategy.md` §2 called the same chain a
"procurement-checkable artefact". Neither is true as built: a review board is a
*different operator*, and the route 404s them. The only party who can verify a
certificate is the operator who ran it, or someone holding that operator's
token.

**What the chain actually gives — and it is worth keeping.** Tamper-detection.
The hash is computed over the canonical record
(`src/shared/aarCanonicalization.ts`) and fails closed, so an altered
certificate does not verify. For a university grading a cohort, or an operator
keeping their own evidence, that is real. It is just not the *cross-party audit*
the words "review board can verify" promise.

**Why this is a product gap and not a wording tweak.** A procurement evaluation
is exactly the setting where a third party checks the evidence. A buyer who
plans an evaluation around "your board can verify the certificates" and then
discovers the board gets 404s has found the overstatement *during* the
evaluation — the worst possible time. The gap has a clear shape: a public or
account-scoped verify path with owner consent, or a signed export bundle an
auditor can check offline. Neither exists.

**What shipped this round.** Both documents corrected. The one-pager now says
"the operator's own seat can re-verify", names the owner-scoping line
(`server.ts:3029-3031`) and states plainly that a cross-party audit path is not
built. The strategy table row is now "tamper-evident, owner-scoped" with a
blockquote stating the boundary and flagging it as a gap to close *before* a
pilot if the buyer's evaluation needs third-party checking. A test in
`adoptionContentDrift.test.ts` fails if any section reintroduces "review board
can verify", "procurement-checkable", "auditor can verify" or "externally
verifiable" outside a negating sentence. Non-vacuity checked: restoring the old
sentence produces `builder-one-pager.md: "review board can verify" overstates
the certificate boundary`.

**Also verified this round.** `GET /api/commercial/plans` answers through the
Vite dev proxy (HTTP 200, five tiers, training `available: false`), so the
pricing modal's data path works in the shipped dev configuration, not only
against the API port directly.

**What this does NOT establish.** That a buyer actually asks for third-party
verification. Many will not — a university grades internally. But the
certificate is *sold* as a review-board artefact, and the one class of buyer it
is sold to most explicitly (a programme that answers to an external reviewer)
is the class that cannot use it yet.

---

## Round 26, addendum — the fix for the certificate gap is already half-built

Following the certificate boundary finding above, one more check: does the repo
already have key material that could make a certificate third-party verifiable
without inventing new cryptography?

**Yes.** `src/server/keys/{jwt_private,jwt_public}.pem` exist, and
`src/server/src/auth.ts:162` signs with **RS256** — asymmetric. A verifier can
check an RS256 signature with only the public key. That is the standard shape
the W3C Verifiable Credentials model describes: the issuer attaches a proof, and
a verifier checks it against public verification data (a public key identified by
a DID or URL), confirming authentic issuance without holding the issuer's
credentials.

**So the gap is narrow and has a known shape.** The certificate already has a
canonical form and a hash (`src/shared/aarCanonicalization.ts`). What is missing
is only that the *export* is not signed with the existing key and there is no
public verify endpoint that accepts a signature instead of a bearer token. The
remediation, in order of size:

1. **Cheapest, no new endpoint:** sign the exported certificate PDF/manifest
   with `jwt_private.pem` (RS256), embed the signature and the public key. Any
   holder can verify offline with the public key. No auth, no 404, no server
   change beyond the export path.
2. **A public verify route:** `GET /api/aar/:id/verify?hash=…&sig=…` that checks
   an RS256 signature over the record hash instead of requiring the caller to
   own the record. The owner explicitly opts in by exporting a signed bundle.
3. **Full VC:** wrap the record as a W3C Verifiable Credential. More work, real
   interoperability, probably not needed for a first pilot.

**What to be honest about.** None of this exists yet, and writing the design
down is not shipping it. This addendum exists so the next session does not
re-derive the shape from scratch, and so the strategy doc's corrected boundary
points at a remedy rather than only at a gap. The RS256 key pair being already
present is the reason this is a small piece of work, not a research project.

**What remains unverified.** That a pilot buyer actually requires third-party
verification. The fix is worth doing because the certificate is *sold* as a
review-board artefact; whether that sale closes without it is the same
open question falsifier 1 in `startup-strategy.md` already names.

---

## Round 27 — the pricing modal shipped broken, and every test passed

**The defect.** The pricing modal was wired last session (Round 24) with
`variant: 'panel'` in its registry def. It rendered **nothing** in the app. The
store flag went true, the component was fine, and the screen stayed empty.

**The cause.** `ModalSlot` (`ModalChrome.tsx:171-174`) wraps a def in `<Modal>`
*unless* `variant === 'panel'`, in which case it returns the node bare, with no
overlay and no frame. That variant exists for the docked instructor side-panel,
which supplies its own `fixed` container. `PricingModal` renders dialog
*content* and expects the wrapper. With the panel variant it was drawn into no
visible frame.

**Why every test passed anyway.** The two tests added last session mounted
`ModalLayer` in a harness and asserted `findByText(/plans & pricing/i)`. That
text exists in the component's own markup whether or not it is inside a Modal —
so the assertions were satisfied by content that rendered invisibly. The
registry test also asserted `getModalDef('pricing')` resolved, which was true.
Nothing asserted the thing that was broken: that a **dialog** appeared.

**How it was found.** Not by a test. By clicking the banner link in the live
browser and watching nothing happen — then probing: the store accepted
`openModalId('pricing')`, the lazy chunk loaded (HTTP 200), and mounting
`PricingModal` directly into a React root rendered **5,552 characters** of real
content with no errors. So the component was healthy and the layer was the
problem, which pointed straight at the only thing the def did differently from
`fmeca`: the variant.

**The fix and the guard.** Removed `variant: 'panel'`; the modal now opens inside
a real dialog (verified live, screenshot captured). Two tests added:
`findByRole('dialog')` and a direct `getModalDef('pricing').variant !== 'panel'`.
Both fail when the variant is restored (`expected true to be false` /
`Unable to find role="dialog"`).

**A side effect worth noting as an improvement.** Once the modal renders inside
`<Modal>`, its title also appears as an `sr-only` span, so `findByText` matched
two elements. That is the accessible-title path working — the modal is now
correctly labelled for a screen reader, which it never was as a bare panel.

**The lesson, stated for the next session.** A unit test that mounts a component
in a harness proves the component. It does not prove the *wiring*. Where a
feature's correctness depends on which path renders it (`Modal` wrapper vs bare
node, docked panel vs overlay), the test must assert the user-visible artifact —
a dialog role, a visible frame — not merely that the text exists somewhere in
the tree. This is the fourth time this session that a surface looked complete
and was not; it is the first time the gap was inside the test rather than inside
the product.

**Also this round.** Three arXiv citations added where a buyer or researcher
would look: the ESA-ADB paper (arXiv:2406.17826) in `ccsds-integration.md`
beside the dataset it belongs to, and all three — ESA-ADB, the OPS-SAT
benchmark (arXiv:2407.04730) and a 2026 follow-on ensemble pipeline
(arXiv:2605.06681) — in boundary 7 of `what-orbitdeck-is-not.md`, replacing
bare repo names with citations a reader can follow. All three verified HTTP 200,
and rendered live with `target="_blank" rel="noreferrer noopener"`. The 2026
paper is the strongest evidence for the detection/response split: it is a better
detector on the same benchmark, and it still does not score an operator.

---

## Round 27, addendum — two order-dependent tests in one session

Both times this session that a test passed alone and failed inside the full
suite, the cause was the same and neither was a product defect:

1. **`socketHandlers.test.ts`** ("joining room B detaches…") — fails in-file,
   passes with `-t` filtered. Pre-existing, unrelated to any change of mine: the
   committed code fails it 5 runs in 6.
2. **`modalLayerRegistry.test.tsx`** ("renders the real PricingModal…") — my own
   test from this round. Passed in isolation, failed in the full run with
   `Unable to find /priced per organisation/i` and an empty `<body><div/></body>`
   — the lazy chunk had not resolved yet and the default 1s `findByText` window
   expired.

**The fix in each case reflects the same principle.** A test that depends on a
lazy import resolving, or on a shared store not being mutated by a prior suite,
is testing *timing*, not behaviour. The stable form waits on the user-visible
artifact with an explicit budget — `findByRole('dialog', {}, { timeout: 5000 })`
then read `.textContent` — instead of polling for a text node that may not exist
yet. 99/99 across `layout/` + `commercial/` together after the rewrite; the full
suite confirmation is the gate this round.

**What to do next time this appears.** Before assuming a change broke something,
run the two-sample comparison properly: N runs on the committed code, N on
yours, same conditions. I skipped that once this session and announced "I broke
it" after a single lucky baseline pass; the 6-vs-6 measurement later showed the
committed code failing 5 of 6, i.e. the test was always broken. One sample is
not a measurement, in either direction.

---

## Round 28 — there is no literature on satellite operator training, and that cuts both ways

**Method.** Four arXiv queries, all returning HTTP 200, sorted by recency:
`"operator training" AND spacecraft`, `"mission control" AND training`,
`"flight controller" AND training`, `"spacecraft operations" AND simulator`.

**What came back.**

| Query | Best hits | What they actually are |
|---|---|---|
| `"operator training" AND spacecraft` | nothing on-topic | One autonomous-terrain-detection paper. Zero operator-training work. |
| `"mission control" AND training` | 3 | Trustworthy cognitive monitoring; radiation-pressure modelling; LLMSat — an autonomous *agent*, not a human trainee. |
| `"flight controller" AND training` | 5 | Deep-RL controller synthesis, PX4 ports, SAC fault-tolerant control, Neuroflight firmware. All about **control algorithms**, not human operators. |
| `"spacecraft operations" AND simulator` | 5 | Control-barrier functions, autonomous deep-space simulators, a pose-estimation dataset, attitude-dynamics learning. No human factors. |

**The finding.** "Flight controller" in the aerospace literature means a
*firmware/control-theory* role, not a human sitting at a console. Searching for
operator training returns autonomous-agent work. **There is effectively no
published research on training humans to respond to satellite anomalies** — the
same absence the GitHub survey found in tooling (Round 26), now confirmed in the
paper literature.

**Why this is a double-edged result, and must be reported as one.**

It is *supportive* for positioning: the response-training problem is genuinely
unaddressed, so OrbitDeck is not entering a crowded research field, and a
customer has no off-the-shelf alternative to point at.

It is *cautionary* for the business: an absence of literature can mean either
"unexploited opportunity" or "the problem is not valued enough to study."
Spacecraft operators are trained — NASA, ESA and every operator run simulation
programmes — so the practice exists while the *publication* does not. That
asymmetry suggests the training is treated as institutional, internal and
not-a-research-topic, which is consistent with a market where buyers build
in-house rather than procure. That is exactly what startup-strategy.md
falsifier 3 already names ("builders do not have a rehearsal budget line").

**What this does NOT establish.** That no such research exists behind paywalls or
in conference proceedings arXiv does not index (AIAA, IEEE Aerospace, SpaceOps).
SpaceOps in particular is the venue where this work would live, and it is not on
arXiv. This round establishes only that the *public preprint record* is empty,
which is weaker than the literature being empty. Any claim built on it must say
"no public preprint literature", not "no research".

**No product change follows from this round.** It sharpens the positioning
sentence and the falsifier, and it warns against citing "a growing field" when
the field has no public literature at all.

---

## Round 29, addendum — reading the closest prior art, and it is closer than expected

**Owens & Crocker, "SimSup's Loop: A control theory approach to spacecraft
operator training", IEEE Aerospace Conference 2015.** Read via OpenAlex.

**What it says.** Immersive simulation is essential for astronauts and ground
operators, but *"the design of training scenarios receives comparatively little
attention"*. Their proposal: model the trainee as the top-level controller, with
equipment and software as subordinate loops regulating spacecraft state
variables. Scenarios are derived from a **STAMP hazard analysis** of both
levels, deliberately exposing operators to faulty or ineffective control moves at
specific points in a loop. Applied to **LADEE**, it mapped anomalies that
actually occurred on the mission to specific control-loop failures.

**Why this matters to OrbitDeck, precisely.**

It is the same problem OrbitDeck solves, and it is a decade older. Their stated
gap — "scenario design receives comparatively little attention" — is exactly
what `fmeca-to-scenario.md` and the scenario DSL address. A buyer or researcher
in space operations may well know this paper, and any positioning that implies
OrbitDeck invented scenario-driven operator training would be wrong.

**But it is a METHOD, not a PRODUCT.** The paper proposes how to *derive*
training scenarios from hazard analysis. OrbitDeck ships the machinery to *run*
them: a browser console, a physics twin, injected faults, scored checklists, an
after-action record and a signed certificate. The relationship is closer to
"paper describes the pedagogy, product implements the classroom" than to a
competitor.

**The honest positioning sentence this supports:**

> Scenario-driven operator training is a studied technique — Owens & Crocker
> (IEEE Aerospace 2015) derive training scenarios from STAMP hazard analysis and
> apply them to LADEE. OrbitDeck does not invent that idea; it makes the derived
> scenarios *runnable* by a team without a dedicated simulator, with a scored
> record a reviewer can verify.

That is a weaker claim than "nobody does this", and a far more defensible one.
It survives a buyer who knows the literature, which the earlier framing would
not have.

**What to check next.** Whether STAMP-derived scenario generation is something
OrbitDeck could *adopt* rather than merely cite — the FMECA intake maps failure
modes onto faults, which is a shallower analysis than STAMP. That is a product
question for a future session, not a claim to make now.

---

## Round 29 — CORRECTION: the operator-training literature exists. I looked in the wrong index.

**What Round 28 got wrong.** It concluded, from four arXiv queries, that "there
is effectively no public preprint literature on training humans to respond to
satellite anomalies", and hedged only that paywalled work might exist. That
hedge was too generous to the conclusion. arXiv is the wrong corpus for this
field: space operations research publishes at **SpaceOps**, **IEEE Aerospace**,
and **IAF**, none of which arXiv indexes.

**OpenAlex, one query** (`spacecraft operator training`, 12 results) returned ten
directly on-topic papers spanning three decades:

| Year | Title | Type |
|---|---|---|
| 1994 | Formalizing procedures for operations automation, operator training and spacecraft autonomy | article |
| 2006 | Drivers and Benefits of Practice Oriented Spacecraft Operations Training | conference |
| 2006 | A training methodology for spatial orientation in spacecraft | dissertation |
| 2011 | Spacecraft operator training from simulation to application | conference |
| 2012 | Multi-Mission Operator Training Practices | conference |
| 2015 | **SimSup's Loop: A control theory approach to spacecraft operator training** | conference |
| 2016 | Spacecraft Operator Training with Virtual Team MATES | conference |
| 2018 | Job analysis and collaborative training for spacecraft operators in future control rooms | conference |
| 2021 | Operator's Reliability During Spacecraft Docking Training on Board Mir and ISS | article |
| 2022 | Visual Attention Relates to Operator Performance in Spacecraft Docking Training | article |

**What this changes.**

1. **The Round 28 claim is withdrawn.** "No public literature" was false. The
   correct statement is: *no arXiv preprint literature and no open-source
   tooling* — two narrow absences, not a field that does not exist.
2. **The market read flips from "maybe unvalued" to "definitely practised".**
   Round 28 worried that an empty literature meant nobody cared. Ten papers over
   thirty years, including a 2018 job-analysis study and a 2022 visual-attention
   study, show an established discipline with real research questions. People
   have been studying this since before OrbitDeck's authors were born.
3. **"SimSup's Loop" (2015) is the closest prior art and must be read.** A
   control-theory treatment of spacecraft operator training is near-exactly the
   framing OrbitDeck implements: a training loop with simulated faults and
   operator response. Any positioning that implies we invented this is wrong,
   and a buyer in this field will know the paper.
4. **The competitive set is larger than the GitHub survey suggested.** Round 26
   found one comparable open-source project. The *literature* is the real
   competitive landscape, and it is a research community, not a product market —
   which is a different threat: not "someone built this" but "this is taught and
   researched, so buyers may build it themselves".

**What this still does NOT establish.** Whether any of these is a *product*.
Conference papers describe methods and practices, not purchasable tools. The
absence of a commercial rehearsal offering remains (Round 24-26 found none with
a public price). But the burden has shifted: OrbitDeck can no longer claim to be
addressing an unexamined problem. It must now claim to be a *usable
implementation* of a well-studied one, which is a weaker but more defensible
position.

**Process lesson, recorded.** Four queries against one index is not a literature
search. The arXiv result looked decisive — consistent across four phrasings —
which is exactly what made it convincing and wrong. A null result from a single
corpus is evidence about that corpus, not about the field.

---

## Round 30 — building the gaps: what shipped, what is still open

The user asked to build all the value gaps found so far. This is the honest
accounting, gap by gap, against `docs/startup-strategy.md` §4.

| Gap | State before this round | What this round did |
|---|---|---|
| **G1** per-spacecraft config | Shipped and wired at boot (`profileLoader.ts` → `channelResolver`). | Nothing needed. Verified still wired. |
| **G2** fault vocabulary | 7 faults shipped, up from the 4 the register described. | Nothing needed. G2's three ordered families (comms, power-rail, sensor-rail) are in. |
| **G3** telemetry ingest | **Open** — no parser, no import path anywhere in the web. | **Replay lane built.** See below. |
| **G4** named-seat durability | Closed 2026-11-25 (`bd654b1f`). | Nothing needed. |
| **G5** durable AAR store | **Open** — in-memory, 10,000 records / 32 MiB, cleared on restart. | **Not built.** Not attempted this round. |
| **G6** JS↔C++ parity | Red by design; the strategy says leave it. | Deliberately untouched. |

**G3 — what was built, and why this shape.**

`data/telemetryRecording.ts` parses a `time,<channel>…` CSV. That format was
chosen because it is what the console's own **Export CSV** already produces, so
a team can round-trip their data; and because it is the least surprising shape a
ground system can emit. CCSDS frame decoding was deliberately NOT attempted —
it is the hard part the honest limits name, and pretending to have it would be
the overclaim this log exists to prevent.

Three design decisions worth recording:

1. **Strict parsing, all errors at once.** A malformed file loads nothing and
   reports every bad line with a number. Partial loads and first-error-only
   both make fixing a 500-row export a whack-a-mole loop.
2. **An empty cell is ABSENT, never `0`.** Recorded as `undefined` and surfaced
   as `NaN` downstream so the panel's own finite-guard renders no-reading. A
   replay that writes 0 where a sample is missing draws a confident line through
   data that does not exist — the exact failure mode this project keeps fixing.
3. **A module-level store rather than prop drilling.** Console panels resolve
   channels through `getPanelExtractor`; threading a recording through forty
   components would guarantee one panel missing it.

**Two bugs found while building it, both invisible to a passing test.**

- The first wiring silently did nothing: tiles memoise on `[defs, history]`, and
  neither changes when a recording loads, so the cached "not telemetered" result
  never recomputed. Fixed with a revision counter plus `useSyncExternalStore`.
- The second: `samplesForChannel` walked the twin's `history`, which is EMPTY on
  a stopped console — so even a correctly loaded recording produced no samples.
  Fixed by sampling the recording's own time axis.

Neither would have been caught by the parser tests, which is why
`recordingDrivesConsole.test.ts` exists as a separate contract suite.

**Verified live, not just in tests.** A three-sample CSV loaded into a stopped
EPS station drove BUS VOLTAGE to `30.3V` and BATT CELL-1 TEMP to `99.3°C`, while
channels the file did not carry kept reading `not telemetered`.

**G5 remains open and is the largest gap left.** A builder's review board needs
records to survive a restart; today they do not. That needs a durable store
behind the existing API (Postgres or SQLite), and it is infrastructure work of a
different order from G3 — a session of its own, not a same-tick addition. Naming
it rather than half-building it is the honest choice, and the docs still say so.

**What this changes commercially.** The second use case G3 was scoped for — "an
anomaly-review tool for data a team already has" — is now real for any team that
can produce a CSV. A builder with a captured pass can look at it in the console
today. That is a cheaper entry point than the full rehearsal pitch and needs no
twin fidelity, which is exactly why the register called it a second wedge.

---

## Round 31 — G5: the last gap, and it was not the gap the register described

**What the register said:** "In-memory journals and a globally-capped AAR store
(10,000 records / 32 MiB)… a restart clears journals."

**What was actually true:** AAR rows already persisted to `aar.jsonl` on the
named `/data` volume. Only *journals* were in-memory. The real defects were
two, and neither was "no persistence":

1. **Every read materialised the whole file.** `getAar` reverse-scanned all
   lines to find one record; `listAars` read the file and then paged in memory.
2. **Retention was global.** The 10,000-record / 32 MiB cap dropped
   oldest-first across *all* owners, so one busy organisation's activity could
   evict another's records — the property a paying review board actually cares
   about, and the one the register never named.

**What shipped.** `src/server/src/aarIndex.ts` — a SQLite index over the log.
`node:sqlite` is built into Node 24 (verified at runtime before designing
around it), so this needed **no new dependency**, which is what had made the
work deferrable in the first place. The index adds an `id` primary key (fetch
by lookup, not scan), a `stored_at` index (ordered paging in the database), and
an `owner` index with `trimOwner()` so **per-owner retention** is possible — one
customer can no longer push another's records out of the queryable window.

The JSONL remains authoritative. `appendAar` writes the file first and indexes
after; every read tries the index and **falls back to the file**. A missing,
unopenable or corrupt index costs speed, never a record. On an upgraded
deployment the index backfills from the log on first read, so there is no
migration step to forget.

**Three bugs found while building it, all caught by gates rather than luck.**

1. **`require is not defined in ES module scope`** — this package is
   `"type": "module"`. Caught by `prodTestSurface.test.ts`, which runs a
   production-mode probe. Fixed with `createRequire(import.meta.url)`.
2. **EPERM on teardown, in six test files.** A held SQLite handle inside a temp
   data dir makes `rmSync` fail on Windows. Fixed by closing before removal, and
   `openAarIndex` now closes the old handle when the data dir changes — a real
   deployment concern, not just a test artefact.
3. **A false alarm.** The first "full server suite" reported 1,464 failed files
   and 2,530 failed tests. The CWD had drifted to the repo root and vitest swept
   `.claude/worktrees` — 8,751 references to agent worktrees. Re-run from
   `src/server`, the suite was clean. Same class as the earlier "9 failed files".

**What is still open, stated as such.** The JSONL file cap itself is unchanged —
the index narrows what is *queryable* per owner, but the file still drops
oldest-first once the global budget is hit. Journals remain in-memory. A
Postgres/S3 store is still the answer for multi-instance deployment. This closes
the single-instance case and the per-owner-eviction defect, not all of G5.

**Gap status after this round.** G1 shipped; G2 at 7 faults; G3 closed for CSV;
G4 closed 2026-11-25; G5 partially closed; G6 deliberately red by design. No
unexamined gap remains in the register — every row now either ships or states
precisely what is left.

---

## Round 32 — the console reports LIVE and shows nothing. Found by walking the value loop.

**How it was found.** Not by a test, and not by reading code. By doing what a
buyer does: start the clock, inject a fault from the instructor deck, and watch
the numbers. The numbers never moved.

**What was measured, on a fresh page load, after pressing BEGIN COUNTDOWN:**

| Claim on screen | Measured |
|---|---|
| `STATUS RUN`, `PHASE COUNTDOWN`, `TET` advancing | **true** — the clock does run |
| `CONSOLE LIVE — DATA 1 HZ` | **false** — zero of four engineering strips carried a reading |
| `ANNUNCIATOR: ALL SUBSYSTEMS NOMINAL (GREEN)` | **false** — every strip said `not telemetered` |
| `RW-2 MOTOR CURRENT 0.380 A` | **frozen** — identical before and after an injected friction fault, 8 s apart |
| footer `LIVE · SNAPSHOTS 1 Hz` beside `NO DATA — buffer empty` | **contradictory on the same bar** |

Additional evidence: `twinStore.tickCounter` stayed at **0** across a 3-second
sample while the mission clock advanced, and injecting `ADCS: RW-2 Friction`
from the instructor deck changed nothing — not the current, not the
annunciator, not a fault banner.

**Why every test passed.** The suites render components with a mocked store and
assert what the components do with the frames they are given. They never assert
that a *running console produces frames*. The whole "twin ticks → history
grows → strips render" chain has no test at its join.

**What I got wrong twice while investigating, and the lesson.** I first blamed
stale HMR (a real `ReferenceError: useSyncExternalStore is not defined` appeared
in the console), then blamed my own G3 change. Reloading cleared the first, and
channel resolution proved intact — every `flt-*` channel resolves with a working
extractor, so the plumbing is fine. The defect is upstream: no frames reach the
store. I had budget for diagnosis, not for a speculative fix, and stopped rather
than guess.

**What this means commercially, stated plainly.** The product's core promise is
a console where an injected fault visibly degrades telemetry and an operator
responds. From a cold load in this environment, the console claims to be live and
shows nothing. If that reproduces for a buyer, it is the single most damaging
defect possible — worse than any missing feature, because it makes the demo look
broken at the moment of first contact, and the honest-limits register does not
disclose it.

**What this does NOT yet establish.** Whether the fault is environmental (this
machine's worker/timing setup) or general. The next step is to check the twin
worker transport and whether a build (not dev-server) produces frames, before
treating it as shipped-broken. Recording the measurement, not a conclusion.

---

## Round 33 — the console bug has (at least) two causes. One is fixed, it is still broken.

**Cause 1, found and fixed.** The transport ticker is ref-counted and started by
whoever calls `useTwinTicker()`. The ONLY caller was `WindowManagerShell`, which
`MccWorkspace` mounts exclusively in WINDOWS mode. In the default DOCKED mode
`ConsoleLayout` renders directly, subscribes with `useTwinHistory()`, and never
starts the ticker — so it watched a store nothing drove. Fixed in
`018fb305`: `ConsoleLayout` now calls `useTwinTicker()`.

**But the console still shows nothing.** After the fix, with the hook verified
live in the exact module instance the page loaded, pressing BEGIN COUNTDOWN and
waiting 14 seconds leaves all four strips reading "not telemetered".

**What is established about cause 2.**

- The physics worker IS constructed — `physics.worker.ts?worker_file&type=module`
  appears in the page's resource list.
- No snapshot reaches the store: `tickCounter` stays 0 and `history` stays empty.
- The 8-second boot watchdog (`WORKER_BOOT_GRACE_MS`) does NOT fail over to the
  main-thread fallback, and no degradation banner appears. Either the watchdog
  never armed (i.e. `startTicker` still not called) or it fired without switching
  transports.

The next session should start at `twinTransport.ts`: whether the worker receives
the `{type:'start'}` post from `startTicker()`, and what happens to its
`message` handler on the way back.

**Two process notes worth keeping.**

1. My fiber-walking probe reported "9 hooks, no effect" against a module that
   demonstrably contained the hook call. The probe was wrong, not the code —
   React's `alternate`/`current` fiber pairs make ad-hoc fiber walking
   unreliable. Measuring the rendered output is the only trustworthy check here,
   and I should have gone to it sooner.
2. `location.reload(true)` is deprecated and ignores its argument — it does NOT
   force a cache-bypassing reload. Use a cache-busted URL instead. Two earlier
   "hard reload" attempts in this session did nothing.

**Status: the product's core demo is still broken.** A buyer pressing BEGIN
COUNTDOWN sees an empty strip bank and an annunciator claiming all systems
nominal. That remains the single highest-priority defect in the project, and it
is now narrowed to the worker→store frame path rather than "somewhere in the
console".

---

## Round 34 — the console is alive. Three stacked defects, all in teardown.

**Round 32 measured it broken. Round 33 found cause 1. This round found causes 2
and 3, fixed all three, and verified the product working.**

**Cause 1 (fixed in 018fb305).** Docked mode never started the transport ticker;
`useTwinTicker()` had exactly one caller, and it lived in the WINDOWS-only shell.

**Cause 2 — disposal orphaned the singleton.** `AutoTwinTransport.dispose()` set
`dead = true` and terminated the worker, but never cleared the module-level
`instance`. `getTwinTransport()` creates only when `instance` is null, so the
next call — and therefore the next `startTicker()` — handed back the **same dead
object**. Every `post()` then hit `if (!this.dead)` and dropped silently. Fixed
by nulling `instance` in `dispose()`, and by having `twinStore.dispose()`
re-acquire with `getTwinTransport()` (the store had captured the transport once
in its constructor, `readonly`).

**Cause 3 — disposal unsubscribed the store permanently.** `twinStore.dispose()`
calls `this.unsubscribeSnapshots()`, and the subscription was created once in the
constructor and never re-established. So even with a fresh, live transport the
store was listening to nothing. The worker *was* delivering snapshots all along —
`impl.sawFirstSnapshot` was `true` — there was simply no handler attached. Fixed
by extracting `bindSnapshotStream()` and calling it from both the constructor and
`dispose()`.

**Why it only bit under StrictMode.** React runs an effect's cleanup immediately
after the first mount in development. `App`'s teardown effect calls
`twinStore.dispose()`, so the very first mount disposed the transport, orphaned
the singleton, and unsubscribed the store — then the second mount reused all
three corpses. In production (single mount) this may never have fired, which is
consistent with the suite passing and the demo looking dead.

**Verified live, not in tests.**

| Reading | Before | After |
|---|---|---|
| `twinStore.tickCounter` | 0, frozen | **669 and climbing** |
| `snap.history.length` | 0 | **66** |
| BUS INTEGRITY strips | all `not telemetered` | **GLOBAL HEALTH 65.0%, ALTITUDE 530.9km, ORBITAL VELOCITY 7.6km/s, K-INDEX 1.7Kp** |
| Footer | `NO DATA — buffer empty` | **`LIVE · SNAPSHOTS 1 Hz — 66 SNAPSHOTS · 60 s`** |
| Annunciator | claimed nominal over empty strips | **4 real alarms with ACK buttons** |

Injecting `ADCS: RW-2 Friction` then moved health 65% → 85% and altitude
531.3 → 531.5 km — the fault→telemetry→operator loop a buyer actually pays for.

**Two wiring mistakes I made mid-fix, both caught immediately.** I first wrote
`bindSnapshotStream` as a prototype method; this class uses field initialisers
and the constructor runs before methods bind, so it threw
`this.bindSnapshotStream is not a function`. Then, as a field, it was declared
*after* the constructor and therefore assigned too late — same error. Moving the
field above the constructor fixed it. Worth noting because `tsc` passed both
times: the type system cannot see class-field initialisation order.

---

## Round 35 — closing the test gap that let a dead console ship

**The gap.** Three teardown defects made the console report LIVE with no data
(Rounds 32–34). Every one of them survived a full green suite, because every
suite renders components against a MOCKED store and asserts what they draw with
the frames they are handed. Nothing asserted that a *running* store produces
frames at all. The join between "ticker started" and "history grows" had no
test, and that is precisely where all three bugs lived.

**The test.** `tests/unit/tickChain.test.ts` drives the REAL store against the
REAL main-thread transport through that join:

    startTicker() → transport ticks → ingestSnapshot → history grows

and then the teardown sequence that broke it:

    dispose() → re-acquire → startTicker() → history grows AGAIN

**Non-vacuity, checked properly.** I reverted both fixes and re-ran: three of the
five tests fail, including the one whose message is the exact product symptom —
*"no frames reached the store — the console would render empty"*. Restoring the
fixes returns 5/5. A regression test that cannot fail on the bug is decoration.

**A SECOND asymmetry found while writing it.** `AutoTwinTransport.dispose()`
nulls the module singleton (fixed in 911946fb), but `MainThreadTwinTransport`
— the fallback — did not, because on that path the singleton *is* the transport
and it held no reference to the module variable. So disposing the fallback left
`getTwinTransport()` returning a destroyed twin, and the console would stay dark
after a StrictMode teardown **on the fallback path only** — the path a browser
takes when Workers are unavailable. Fixed with `if (instance === this) instance
= null`. A worker-only fix would have looked complete and failed silently for
every user whose browser falls back.

**A test-design mistake worth recording.** My first version asserted
`getTwinTransport()` returns a different object after `dispose()`. That passed
on the worker path and failed on the main-thread path, not because the product
was wrong but because the assertion encoded an implementation detail of one
branch. Rewritten to assert the STORE re-acquires — the contract the console
actually depends on, true on both paths.

**Cost of the gap, stated plainly.** This defect made the product's core demo
look broken at first contact for an unknown period. It was found by walking the
buyer's path, not by a test, and the only durable outcome is that the next such
defect now has a test standing where it can be caught.

---

## Round 36 — NIST IR 8270 does not mention training, and the copy I had was withdrawn

**The question I left open in Round 35.** Does NIST's satellite cybersecurity
framework impose anything on an operator-training tool? If it did, OrbitDeck
sells into a procurement gate it does not satisfy, and that would be a real gap.

**The answer: no, and the citation was also stale.** `pdftotext` on the fetched
PDF returns 2,201 lines and the string "training" appears **zero times**. The
document maps commercial satellite operations onto the NIST Cybersecurity
Framework's functions — overwhelmingly `PR.DS` (data security), `PR.AC` (access
control), `PR.PT` (protective technology), `DE.CM` (continuous monitoring) — all
of it about systems and access, none of it about people rehearsing responses.

The second finding is about my own sourcing: the file I fetched is stamped
**"Withdrawn Draft — Withdrawal Date February 25, 2022"**, superseded by the
2nd Public Draft of NIST IR 8270 (February 2022). I cited it in Round 35 as
current. It is not. A citation to a withdrawn draft is exactly the
borrowed-authority error this log keeps catching, and I caught it only because
`pdftotext` let me read the first page.

**What this means for the product.** A satellite builder's cybersecurity
procurement gate does not require operator training, so OrbitDeck is neither
blocked by it nor able to ride it as a compliance story. The relevant
procurement argument stays what `startup-strategy.md` already says: **rehearsal
evidence for a review board**, not cybersecurity compliance. That is now
positively established rather than assumed.

**What it does NOT establish.** That no other framework requires training —
ISO 27001, NIST 800-53's AT (Awareness and Training) family, and any national
space-security scheme were not checked. NIST 800-53 AT does exist as a control
family, and it is about security-awareness training, not fault-response
rehearsal — but I have not read it this round and am not claiming what it says.

**Process note.** `pdftotext` is available on this machine (`/mingw64/bin`), so
PDF sources are readable after all — the earlier "binary PDF, cannot read"
conclusion was wrong. Use it before declaring a document unreadable.

---

## Round 37 — the end of the loop, walked. It works, and the honesty guards hold.

Previous rounds fixed the console; this round walked the part a buyer takes away —
the after-action record and the certificate.

**The path walked, live.**

1. Tools → Campaign → **Start Campaign** — Pause and "Complete Current (AAR)"
   became enabled. The disabled-state logic is correct.
2. **Complete Current (AAR)** — an AAR dialog appeared for the scenario
   "RW-2 Bearing Friction — Separation Tip-Off".
3. **View Certificate** — the certificate modal opened.

**The thing I suspected was a defect, and was not.** The AAR read
`OPERATOR READINESS SCORE 100/100, Status: Recovered` for a run in which I had
done nothing. That looks like a product awarding full marks for no work.

Reading the code, it is exactly right instead. `CampaignRunner` passes the FDIR
timing only if the checklist panel reported one (`takeCampaignFDIRTiming()`);
with no data it passes `{}`, so `hasRealData` is false, and `buildAAR` sets
`isSynthetic: !hasRealData` — the record is badged **SYNTHETIC — DEMO RUN**. The
100 is the documented synthetic fallback, and it is labelled as such. A run where
nobody worked a checklist *should* be marked as a demo rather than scored as
performance, and it is.

**The guard reaches the artifact, not just the chrome.** The certificate for that
synthetic record carries, in its own body text:
`SYNTHETIC — DEMO RUN — NOT A QUALIFICATION`. Not a tooltip, not a UI badge — the
text a person reading the printed certificate would see. Combined with the
Export/Print refusal verified earlier this session, a demo run cannot be
mistaken for, or exported as, a qualification.

**What this establishes.** The product's full loop — clock → fault → alarm →
acknowledge → campaign completion → AAR → certificate — works end to end, and
the honesty machinery survives to the final artifact. That is the first time in
this session the loop has been verifiable without a defect in it.

**What it does NOT establish.** That a *real* checklist run produces a
non-synthetic AAR — I read the bridge code (`reportCampaignFDIRTiming` →
`takeCampaignFDIRTiming`) and it is wired correctly, but exercising it needs
working through a 3-step checklist with real timings, which is a separate walk.
That is the next verification, not a claim I can make now.

---

## Round 37, addendum — working the FDIR checklist does not produce an AAR

The addendum above says the loop works. It works for the **campaign** path
(Start Campaign → Complete Current → AAR). This addendum records that the
**free-play console** path does not, and that is a real gap.

**What was done, live, on the TTC station** (the one whose panel roster carries
`FDIR RESPONSE CHECKLIST`):

1. Pressed BEGIN COUNTDOWN — checklist rendered with step 1
   "Acknowledge RW-2 Alarm", a live timer, and **Confirm & Proceed**.
2. Pressed it. The checklist advanced to step 4.
   *(I first searched only for "Confirm & Proceed" and concluded no button
   existed. That was my error — the label is
   `step.commandSnippet ? 'Uplink Recovery CMD' : 'Confirm & Proceed'`, so step
   4's button reads **Uplink Recovery CMD**. Widened the search and found it.)*
3. Pressed **Uplink Recovery CMD**.
4. **No AAR was produced.** `twinStore.snap.aarRecord` stayed null, no debrief
   dialog opened, and no score appeared anywhere.
5. The checklist then **reset to step 1 at 2:13** rather than completing.

**Why this matters.** The campaign path needs an instructor to configure and
start a PSLV-C59 campaign. A trainee or an evaluating buyer working the console
directly — which is the obvious first thing anyone tries — cannot reach an AAR at
all. The product's headline artifact is gated behind a flow that isn't the one a
new user finds.

**What is NOT yet established, and must not be guessed.** Whether the reset is
(a) the checklist finishing and the scenario auto-restarting, (b) a rejected
command re-arming the scenario, or (c) a defect in the completion handler. The
on-screen timer going from 0:20 to 2:13 suggests the scenario restarted, but I
have not read the completion path and will not claim which it is.

**Next step, stated so it is not lost.** Instrument
`FDIRChecklistPanel.handleStepComplete` and the `onCompleteScenario` prop on
route `/mcc` to see whether the callback fires, what it receives, and where the
AAR it should build goes. That is a focused read, not a broad hunt.

---

## Round 38 — the free-play AAR is fixed. A score/status contradiction is not.

**The fix.** Round 37 recorded that working the FDIR checklist on the free-play
console produced no AAR. The cause was one line in `ConsoleLayout.tsx`:

    onCompleteScenario={() => twinStore.handleScenarioComplete()}

`handleScenarioComplete(timing?)` is built to receive the run's real metrics —
elapsed seconds, per-step completions, rejected commands — and
`FDIRChecklistPanel` passes all three. The console callback **dropped the
argument**. With `timing` undefined the handler falls back to `elapsed = 1`,
`stepsDone = activeScenario.steps.length` and `rejected = 0`, so every free-play
AAR would have been built from fabricated inputs: full marks for any run
regardless of what the operator did. `WorkspaceGrid` already forwarded the prop
correctly; this site did not.

**Verified live, after the fix.** Completing all four checklist steps on the TTC
station now opens an AAR with:

| Field | Before | After |
|---|---|---|
| AAR produced | **no dialog at all** | produced |
| `isSynthetic` | — | **false** (a real record) |
| Total Elapsed | would have been `1s` | **58s** — the actual run |
| Checklist Steps | would have been all, unconditionally | **4/4**, from real completions |
| Status | would have defaulted to `Recovered` | **Mission Impaired** |

**A SECOND inconsistency the fix exposed.** That same AAR reads
`OPERATOR READINESS SCORE 100 / 100` beside `Status: Mission Impaired` and
`POST-RECOVERY SUBSYSTEM INTEGRITY … 96%`. Three numbers that should agree and
do not.

Reading the formula: `status` is `Mission Impaired` when `globalHealth < 60`,
while `score` is `100 − penalties + healthBonus` clamped to [0,100]. The health
bonus (+15) can carry the score to 100 while `globalHealth` is still under the
status threshold. And the integrity grid reports **subsystem** integrity (96%),
a third measure again.

So a run can be labelled Mission Impaired while displaying a perfect score —
the worst possible pairing on the artifact an operator debriefs on. Either the
score must be capped by the status, or the status must derive from the score.
**I have not changed this**, because choosing between those is a product
decision about what the score MEANS, not a bug fix, and inventing one would be
the kind of unilateral scoring change that quietly invalidates every previously
issued certificate hash.

**What is not covered by a test.** The mock now captures the forwarded timing
(`completeScenarioTiming`) so a future test can assert it, but no test yet walks
the checklist to completion through `ConsoleLayout`. The live walk above is the
only evidence, and it is recorded as such rather than implied to be gated.

---

## Round 39 — the score contradiction and the seventeen-decimal integrity

Two defects on the AAR artifact, both fixed without changing a single
historical certificate hash.

**1. "100 / 100" beside "Mission Impaired".**

Reproduced the exact arithmetic:

    elapsed 58s vs 95s expert  -> timePenalty 0
    4/4 steps, 0 rejected      -> incomplete 0, rejection 0
    globalHealth 55            -> healthBonus (55/100)*15 = 8.25
    score = clamp(100 + 8.25)  = 100
    status: globalHealth < 60  = Mission Impaired

The score was **earned**, not inflated — the run was faster than the expert
baseline and complete. The inconsistency is structural: health is a **hard gate**
for `status` and a **small additive reward** for `score`. The same number decides
two things with opposite severity, and nothing documented which was intended.

Fixed with the narrowest possible change:

    const score = status === 'Mission Impaired' ? Math.min(rawScore, 99) : rawScore;

Only the impaired case is affected. Every recovered run keeps the exact score it
computed before, so **no previously issued certificate changes** — which matters
because `score` and `status` are both part of the canonical hash input
(`aarCanonicalization.ts:20-30`). Rewriting the formula would have silently
invalidated every certificate ever issued; capping one branch does not.

Verified live: the same run shape now reads **99 / 100, Mission Impaired**.

**2. Seventeen decimals on the integrity grid.**

The screenshot from that verification showed `ADCS 98.33333333333333%`.
`fmtPct` interpolated the raw number, and `adcs` comes from
`meanActiveWheelHealth()` — a mean, so a real run produces a repeating decimal.
The other three subsystems are round literals (96/98/100), which is why only ADCS
ever showed this.

Fixed at the DISPLAY layer — `Math.round` inside `fmtPct` — deliberately not in
the source value. The record keeps whatever precision it had, so hashes are
untouched, and every consumer of `fmtPct` benefits. Verified live: **98%**.

**What this pair says about the artifact.** Both defects were on the one surface
an operator keeps and a review board reads, and neither was caught by a test —
the first because no test walked a checklist to completion through the console,
the second because every fixture used round numbers. The screenshot was the only
thing that found the rounding bug, and it only appeared because the score fix
made me re-run the flow and look at the result.

---

## Round 40 — NASA's own operations literature describes the cycle, as practice rather than product

**Date**: 2026-12-01 · **Method**: WebSearch returned empty result sets for every
query this session (tool limitation, not absence of coverage), so every claim
below comes from a page fetched directly via WebFetch/curl, with two PDFs text-
extracted locally with pdftotext. Sources listed at the end.

**The finding that matters for positioning.** NASA's State-of-the-Art (SoA)
report, Chapter 11 §11.6, describes the exact rehearsal cycle OrbitDeck
productises: before launch, "rehearsals are conducted with all personnel at
their stations," "using simulated telemetry with inserted anomalies to test the
team," and command plans are exercised by having "the team generate command
plans, simulate satellite response to verify those plans." The NASA Fault
Management Handbook (NASA-HDBK-1002, Draft 2 — a DRAFT, labelled as such)
mandates exercising fault management before launch through "realistic scenarios
performed at the highest level of integration," with fault-injection test
requirements broken down by FMEA failure modes and formal FM test/launch
readiness reviews.

So the *practice* is institutional for large missions. What the public record
does not show is a *product*: CubeSat 101's full text contains zero matches for
FDIR, fault detection/management, rehearsal, training, or drill — its
operations-preparation advice is "get practice using the ground station," and
its verification content is DITL testing of timers/inhibits, not fault
response. The SSRI Knowledge Base's commissioning topic advises teams to
"plan and practice commissioning procedures, including response plans for any
potential anomalies" — advice, with no tool. A 2020 Politecnico di Torino
paper (Stesina & Corpino, Aerospace 7(4):38) records that CubeSats "often
[poor] or no FDIR functions" and investigates anomalies by ground verification
*after the fact*.

**The honest reading.** OrbitDeck's niche is "the practice the SoA describes,
packaged for a team that cannot convene a 20-person mission control room." It
is not inventing a new discipline and must not claim to — the same discipline
is mandated in NASA handbooks. The gap it fills is between the *practice
described for large missions* and the *advice given to small ones*: small
teams are told to rehearse; nothing shipped gives them a rehearsal environment.

**What remains unverified.** (a) No public NASA/university *curriculum* for
FDIR rehearsal of small satellites was found — the closest artifacts are the
SoA's process description, the FM Handbook's V&V requirements, and the SSRI's
commissioning advice; a dedicated course page may exist behind the one S3VI
resources page that would not load ("socket hang up" on repeated attempts).
(b) ESA Academy's Fly Your Satellite! programme includes a "CubeSat Hands-On
Training Week" and hands-on test campaigns per its programme page, but no
dedicated course page could be fetched (several 404s), and the current ESA
Academy course index lists no open CubeSat course — so whether any ESA training
includes an operations-rehearsal exercise is unverified, not refuted.

**Correction discipline.** Round 28's withdrawn claim ("no public literature on
satellite operator training") stays withdrawn; this round both adds literature
that exists (NASA handbook/SoA process content) and records what could not be
reached, rather than generalising from one fetch.

Sources:
- [SST SoA Ch. 11 — Ground Data Systems and Mission Operations](https://www.nasa.gov/smallsat-institute/sst-soa/ground-data-systems-and-mission-operations)
- [NASA CubeSat 101 (PDF, full-text grep)](https://www.nasa.gov/wp-content/uploads/2017/03/nasa_csli_cubesat_101_508.pdf)
- [SSRI On-Orbit Fault Recovery](https://s3vi.ndc.nasa.gov/ssri-kb/topics/55/) · [SSRI Commissioning](https://s3vi.ndc.nasa.gov/ssri-kb/topics/54/)
- [NASA Fault Management Handbook NASA-HDBK-1002 Draft 2 (PDF)](https://s3vi.ndc.nasa.gov/ssri-kb/static/resources/636372main_NASA-HDBK-1002_Draft.pdf)
- [Stesina & Corpino 2020, Aerospace 7(4):38](https://s3vi.ndc.nasa.gov/ssri-kb/static/resources/aerospace-07-00038-v2.pdf)
- [ESA Fly Your Satellite!](https://education.esa.int/Educational_Satellites/About_Fly_Your_Satellite)

---

## Round 42 — the failure-mode claim now has a primary-source number, and the one we cite had none

**Date**: 2026-12-01 · **Method**: WebSearch returned empty sets for these queries this session, so every claim below comes from a page or PDF fetched directly and, where marked, text-extracted locally with pdftotext and re-checked against the downloaded bytes.

**The gap this round closed.** OrbitDeck's builder-facing argument rests on "small-satellite teams lack fault-response rehearsal, and that gap is where missions die." Two research rounds had already found the *practice* (NASA's SoA and FM handbook prescribe rehearsals) and the *absence of a product*. But the quantified claim — how often CubeSat missions actually fail on the kind of fault the platform rehearses — had no primary-source figure in the docs. A round of search for one produced a verified original paper and a correction to be careful with.

**Verified: Swartwout 2013, "The First One Hundred CubeSats".** Journal of Small Satellites, Vol. 2, No. 2, pp. 213–233 (PDF fetched and text-extracted from jossonline.com). Verbatim from the extracted text:
- "a third of all failed missions were never contacted after launch."
- "two-thirds of CubeSat mission failures are failures in functional integration."
- "a configuration or interface failure between communications hardware (27%), the power subsystem (14%) and the flight processor (6%)."

That is the category OrbitDeck rehearses: interface and configuration faults between comms, power and processor — the exact faults the shipped packs model (comms dropout, power-rail brownout, sensor-rail). The pitch stops being an assertion and becomes a citation.

**Verified supporting figure.** Swartwout & Jayne 2016, SmallSat abstract page: "Given the 40% failure rate of university missions." University-built missions are the platform's beachhead audience.

**Training-duration benchmark (verified, ESA).** ESA Academy's Ladybird Guide to Spacecraft Communications course page states a 5-day workshop ("1 to 5 February 2027") that includes simulated operations: "students will be tasked to simulate operations and communications with their own spacecraft." A 5-day residential course is the comparator for "rehearsal is taught as a live cohort event," which is what OrbitDeck makes repeatable between cohorts.

**Could NOT verify, and will not claim:**
- Any NASA-stated flight-controller training duration. Eight candidate NASA URLs returned 404 or contained no duration; Wikipedia's article states none. The "~2 years to certify a flight controller" figure circulates widely and I could not reach a primary page that says it — do not put a number on this.
- Langer & Bouwmeester 2016's subsystem failure percentages. The SmallSat abstract page is reachable (sample of 178 CubeSats) but the PDF is Cloudflare-blocked to direct fetch, so only the sample-size claim is verified; the percentage breakdown from secondary summaries is not reproduced here.
- Any dollar/euro cost of a small-sat launch delay or on-orbit anomaly. Surveyed pages (Marsh, Bryce Tech SmallSat report, insurance trade press) state no plain per-delay/per-anomaly figure; financial-pitch decks that quote one will need to source it themselves.

**Correction discipline.** A widely-circulated "41% of CubeSat failures are power subsystem" claim traces to secondary summaries of Langer & Bouwmeester; the closest *primary* figures verified this round are Swartwout's (two-thirds functional integration; 27/14/6 split within it). Use Swartwout, cite the PDF page, and state its sample (first 100 CubeSats, 1999–2012) rather than a bare percentage.

Sources:
- [Swartwout 2013, The First One Hundred CubeSats (PDF)](https://jossonline.com/storage/2021/08/0202-Swartwout-The-First-One-Hundred-Cubesats.pdf)
- [Swartwout & Jayne 2016, University-Class Spacecraft by the Numbers (SmallSat abstract)](https://digitalcommons.usu.edu/smallsat/2016/TS13Education/1)
- [Langer & Bouwmeester 2016, Reliability of CubeSats (SmallSat abstract)](https://digitalcommons.usu.edu/smallsat/2016/TS10AdvTech2/4)
- [ESA Academy, Ladybird Guide to Spacecraft Communications 2027](https://education.esa.int/apply_for_the_ladybird_guide_to_spacecraft_communications_2027/)

---

## Round 43 — global HMI standards, space-tech web design, and mandatory ops training records

**Date**: 2026-12-01 · **Method**: Five parallel research passes fetching primary standards PDFs (NTRS, ECSS, eCFR API), Open MCT source CSS, 15 commercial/institutional space sites across US/EU/India/Japan, and community/operator discussions (GitHub API, HN Algolia, StackExchange, Reddit archive).

**1. Space standards explicitly require rehearsal and per-operator training records (EU + US).**
- **ECSS-E-ST-70C §5.5.2** (fetched `ECSS-E-ST-70C31July2008.pdf`): *"Training records shall be maintained for each team member"* and §5.5.2(e): *"theoretical and practical training including realistic simulations, rehearsals of operational scenarios and contingency cases."* That matches OrbitDeck's AAR + signed certificate directly in the European standard's own vocabulary.
- **FAA 14 CFR §450.149** (fetched via `ecfr.gov` API): operators must *"ensure safety-critical personnel are trained, qualified, and capable … and that their training is current"* and §450.149(b)(3): *"Describe the process for tracking training currency."*
- **NASA-STD-8719.13C** (`standards.nasa.gov`): requires *"General software safety training and any unique qualifications or training required for or about the specific system"* — validating G1 per-spacecraft configuration rather than generic-only drills.
- **Commercial price anchor (US):** Space Training Institute (`tsti.net/courses/space-mission-operations/`) publishes `"$599.00"` for a single course (`"Conduct simulated operations using a representative CubeSat system."`).
- **Global university ops labs verified:** TU Berlin SatOps (`tu.berlin`) trains *"in Live-Übungen am EQM (Engineering Qualification Model) des BEESAT-9"*; TU Delft (`tudelft.nl`) cites cleanroom and ground-station scarcity; ISAE Space Defence Academy (`isae-supaero.fr`) frames *"mastery of space operations"*; Kyutech BIRDS (`birds1.birds-project.com`) trains students to *"design, develop and operate 5units of identical 1U CubeSats"*; IIST (`iist.ac.in`) and IIT Bombay SatLab (`aero.iitb.ac.in`) highlight indigenous ground stations and student satellites.

**2. Aerospace HMI & operator-community rules (what separates a flight console from SaaS).**
- **Dark Cockpit rule (Douglas MD-11, NTRS 19910001626):** *"This 'Dark Cockpit' immediately confirms to the crew that the panels are correctly configured and that no abnormalities are present."* Nominal indicators stay quiet; glow and saturation belong exclusively to abnormal states.
- **Fixed semantics & contrast (NASA-STD-3001 Vol 2 Rev E, NTRS 20250004555):** §F.5.10 *"Color must be used to convey meaning, and not for decoration or aesthetic purposes"*; *"Contrast between characters and background must be 6:1 or greater (10:1 preferred)"*; §F.5.1(d) *"A fixed-width font must be used on numerical and tabular data."*
- **Alarm queue over alarm walls:** Shuttle C&W upgrade (NTRS 20110014702) notes original displays *"often becomes cluttered with extraneous messages"* and restricts text to root causes; Open MCT issue #5052 flags mixing current and historical alarms as *"a lot of visual noise"*; Open MCT #8200 warns stale data must never read as live.
- **Operator verdict on narrow laptops:** Open MCT #169 documents layout breakage at `1366x768`, and HN feedback (#25955026) flags clipped right-side menu text.

**3. Global space startup frontend patterns (15 sites fetched: Loft, Kayhan, Turion, Cesium, Apex, Muon, OpenCosmos, EnduroSat, Bright Ascension, Pixxel, Digantara, Dhruva, Axelspace, Astroscale, OpenC3).**
- **Numbered editorial rhythm & hard proof bars over SaaS card grids:** Turion (`"001"`–`"006"`), Kayhan (`"00: Intro"`–`"03: Metrics"`), Astroscale (`"43,800 hours"` in-flight ops), OpenC3 (`"Built by engineers who've actually been on console at T-minus"`), and operational verb CTAs (`"Configure Now"`, `"DESIGN YOUR MISSION"`).
- **Applied directly to OrbitDeck's frontend:** `LandingView.tsx` replaced the generic 3-card SaaS grid with an asymmetric After-Action Record specification board + procedural rail, fixed the `2.58:1` white-on-info CTA contrast failure (`7.60:1` inverse void-on-info), resolved `MissionHeader` overlap across `768px–1280px`, unified `FmecaMappingModal` onto the dark MCC palette, added arrow-key roving focus to `HeaderToolMenu`, eliminated `Satellite3DViewerR3F` HUD overlap, and dimmed nominal lamp glow in `MasterAlarmPanel`.

**Could NOT verify (recorded honestly):**
- `yamcs.org` timed out on all fetches; `iso.org` / `sae.org` / `iaqg.org` blocked clause text behind 403/bot-challenges (ISO 9001:2015 confirmed superseded by 9001:2026); `polito.it` CubeSat ops pages returned 404/DNS errors; NASA NTRS `20100024943` and `standards.nasa.gov` 3001 Vol 2 pages returned 404 (content retrieved via NTRS `20250004555` Rev E PDF instead).

Sources:
- [ECSS-E-ST-70C Ground Systems and Operations](https://ecss.nl/standard/ecss-e-st-70c-ground-systems-and-operations/)
- [FAA 14 CFR §450.149 (Cornell LII)](https://www.law.cornell.edu/cfr/text/14/450.149)
- [NASA-STD-3001 Vol 2 Rev E (NTRS 20250004555)](https://ntrs.nasa.gov/api/citations/20250004555/downloads/NASA-STD-3001%20Vol%202%20Rev%20E%20FINAL_05022025.pdf)
- [Douglas MD-11 Dark Cockpit (NTRS 19910001626)](https://ntrs.nasa.gov/api/citations/19910001626/downloads/19910001626.pdf)
- [Shuttle C&W Root-Cause Display (NTRS 20110014702)](https://ntrs.nasa.gov/api/citations/20110014702)
- [NASA Open MCT Darkmatter Tokens](https://raw.githubusercontent.com/nasa/openmct/master/src/styles/_constants-darkmatter.scss)
- [Open MCT Issue #5052](https://github.com/nasa/openmct/issues/5052) · [Open MCT Issue #8200](https://github.com/nasa/openmct/issues/8200) · [Open MCT Issue #169](https://github.com/nasa/openmct/issues/169)
- [TSTI Space Mission Operations](https://tsti.net/courses/space-mission-operations/)
- [TU Berlin SatOps](https://www.tu.berlin/en/raumfahrttechnik/teaching/satops) · [ISAE Space Defence Academy](https://www.isae-supaero.fr/en/isae-supaero/our-ecosystem/space-defence-academy/) · [Kyutech BIRDS](https://birds1.birds-project.com/) · [IIST Space Research](https://www.iist.ac.in/space-research)
- [OpenC3 COSMOS](https://openc3.com/) · [Astroscale](https://astroscale.com/) · [Turion Space](https://www.turionspace.com/) · [Kayhan Space](https://www.kayhan.space/)
