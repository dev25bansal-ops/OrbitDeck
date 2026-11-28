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
