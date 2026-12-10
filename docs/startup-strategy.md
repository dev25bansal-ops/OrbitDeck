# OrbitDeck — Startup Strategy: Satellite Builders as Customers

**Origin:** 2026-11-25 repositioning from operator training to rehearsal for the
teams building the spacecraft. **Readiness review:** 2026-12-02.

The [concept note](../OrbitDeck_Concept_Note.pdf) records the broader ambition;
this document scopes what OrbitDeck can put in front of a design partner now.
OrbitDeck is a **pre-launch project**, not a claim of incorporation, sales,
customer results, institutional affiliation or production readiness. Product
claims below refer to the repository; buyer and budget claims are hypotheses.

## 1. The repositioning in one paragraph

OrbitDeck is a browser-based fault-response rehearsal console for **university
CubeSat labs and smallsat builders, India-first**. Before flight, a team can
choose a modeled fault, run a procedure, and review what the operator did. The
initial wedge is one relevant procedure during design or assembly, integration
and test (AIT), not flight control, a digital replica of an arbitrary spacecraft,
or verification and validation (V&V) sign-off. Operator training remains a use
case; the hypothesis is that builders will find value earlier, when they can still
change a procedure or decide what needs a flatsat or software-in-the-loop test.

## 2. What already exists in the repository

| Capability | Evidence and boundary |
|---|---|
| Adoption guide and evidence-cited limits | [`?view=adopt` content](../src/web/src/data/adoption/content/) covers channels, authoring, AAR, and integration boundaries. |
| Configurable spacecraft profile | [`profileLoader.ts`](../src/web/src/data/profileLoader.ts) loads a static YAML at boot, selected via `?profile=<name>`, with default/bundled fallback. [`spacecraftProfile.ts`](../src/web/src/data/spacecraftProfile.ts) configures channels, limits and supported fault selection over existing extractors/physics, not new physics, a per-account profile store, or a private asset upload. |
| Seven fault models and preliminary line mapping | [`faultNames.ts`](../src/shared/faultNames.ts) lists reaction-wheel bearing degradation, battery-cell thermal runaway, star-tracker lock loss, propulsion overpressure, comms link loss, power-rail failure and sensor-rail dropout. The [browser mapper](../src/web/src/data/fmecaMapping.ts) distinguishes exact vocabulary from keyword suggestions and preserves unmatched lines. Neither kind of match is proof of coverage; exercise it in a scenario. |
| Recorded telemetry playback | The [browser file import](../src/web/src/components/replay/RecordingImportButton.tsx) parses `time,<channel>…` CSV (25 MiB UI limit). The [channel resolver](../src/web/src/data/channelResolver.ts) reads imported history rather than the twin for panel values. Missing data is not filled by the simulator. This is not live ingest, raw CCSDS decoding, or hardware-in-the-loop. |
| Scenario authoring, procedure execution and facilitator controls | [Scenario schema](../src/shared/scenarioSchema.ts), [publish-time flight test](../src/web/src/sim/packFlightTest.ts), and [instructor UI](../src/web/src/components/instructor/InstructorControlPanel.tsx). “Flight test” here means running the pack in the simulator, not testing flight hardware. Multiplayer room scenario IDs are limited to the compiled library. |
| Scored after-action review (AAR), best-effort persistence, and optional signed export | The [completion path](../src/web/src/state/twinStore.ts) attempts a [gateway write](../src/web/src/services/aarPersist.ts). The debrief distinguishes a stored ID from an offline or failed save. Reads and unsigned hash verification are owner-scoped; signed export and retention have conditions below. |
| Accounts, named seats and billing-event ingestion | [`routes/commercial.ts`](../src/server/src/routes/commercial.ts) is mounted on the gateway. Provisioned seats can sign in with stable `seat-*` operator IDs; anonymous trial is a separate identity path. The project does not have self-service paid checkout or proven tenant isolation. |
| Other implementation assets | [README](../README.md) describes deterministic counterfactual branching (ADV-01); [`src/models/twin/`](../src/models/twin/) contains the embeddable C++ twin (parity caveat in §4); [Compose](../docker-compose.yml) supplies a self-host deployment path, not a no-egress or enterprise delivery guarantee. |

**Certificate boundary (recorded 2026-11-29).** Owning a stored record gives a
seat access to `GET /api/aar/:id/verify`; other seats do not get access by
being on the roster. An RS256-configured deployment can issue a signed bundle
to the owner via `POST /api/aar/:id/export-signed`. A reviewer can call public
`GET /api/aar/verify-signed` with the hash/signature pair and no mission token.
That endpoint checks the pair **not the record contents**. To check that a
shared record matches the signed hash, the reviewer must also recompute the
hash from its [canonical fields](../src/shared/aarCanonicalization.ts). The
signature establishes integrity of those fields and issuance under the
trusted key, not truth of client-submitted metrics, mission safety, operator
qualification or compliance. HS256 deployments cannot sign or verify bundles
via those routes. Test export, independent verification and key handling before
promising a reviewer workflow (`src/server/tests/aarSignedExport.test.ts`).

## 3. The buyer and the wedge

1. **University CubeSat / smallsat lab:** the likely first design partner is a
   lab with a near-term review or integration milestone and a team that writes
   or rehearses procedures. Ask who would champion the trial (team lead or
   faculty adviser), approve data use, and control the budget. A grant or lab
   budget is a hypothesis, not a purchase commitment.
2. **Pre-launch smallsat startup:** look for a systems/AIT or mission-ops lead
   who can name a procedure they would rehearse and explain their current
   alternative. Ask whether the work shares a test budget or has no buyer.
3. **Mission integrator / institution:** later discovery, not a current
   Enterprise pipeline. Confirm a procurement path, data rules and acceptance
   criteria before treating it as addressable.

The value proposition is **repeatable subsystem-fault rehearsal, procedure
execution and structured debrief**. Test whether that changes a decision or
helps a team prepare for a higher-fidelity test. There is no measured savings,
onboarding-compression number, evidence of willingness to pay, or basis for
claiming exclusivity. See §10 for adjacent tools.

## 4. What shipped, and what still gates adoption

| # | Status and provenance | Remaining boundary |
|---|---|---|
| G1 | **Runtime profile implemented.** The original goal and format are in the [G1 spec](g1-spacecraft-profile-spec.md). | A static asset configures existing channel bindings and faults without a TypeScript fork. A new simulated signal still needs an extractor/model change; a channel with no source shows NO DATA. Treat static profile assets as readable by anyone who can reach the web deployment. |
| G2 | **Fault set expanded from four to seven; inert parameters closed 2026-12-10.** The 2026-11-26 [G2 spike](g2-fault-contribution-spec.md) audited the then-supported parameter subset, flagged the then-unenforced `faults.enabled` selection, and prioritized comms → power-rail → sensor-rail. [Routing](../src/web/src/scenarios/faultRouting.ts) now checks fault selection. The spike's 13 inert keys (of the then-17) are resolved: 6 wired into their engine arms, 7 descoped from the allow-list — 16 allow-listed keys, all live ([plan](g2-inert-parameter-plan-2026-12-10.md)). | Parameters only work where the routing/model consumes them; vocabulary coverage is not vehicle fidelity. Deployables and arbitrary fault physics are not implied. Published custom packs are not necessarily selectable as multiplayer room scenarios (`ALLOWED_SCENARIOS` in `server.ts`). |
| G3 | **Partial: browser CSV playback implemented 2026-11-30.** [Parser](../src/web/src/data/telemetryRecording.ts) rejects malformed input and non-increasing time; blanks are absent; failed import does not switch to partial data. | Replaying a time series is not a live connection, driving new simulated physics, or decoding/decommutating CCSDS downlink. CCSDS frame generator/inspector remains educational. |
| G4 | **Stable named-seat sign-in mounted 2026-11-25 (`bd654b1f`).** Earlier commercial routes were not reachable on the main gateway. | The account route creates the first seat; do not assume self-service roster administration. Verified identity is not organisation isolation. The gateway has no organisation room ownership/count; the [pack listing](../src/server/src/server.ts) is unauthenticated and returns raw published YAML. Use approved synthetic/redacted content on shared/public setups. |
| G5 | **Partial: SQLite AAR read index added 2026-11-30** ([`aarIndex.ts`](../src/server/src/aarIndex.ts), [`persistence.ts`](../src/server/src/persistence.ts)). JSONL is authoritative and remains the fallback; `trimOwner()` exists but is not wired into retention. | Global eviction still applies (JSONL: 10,000 rows / 32 MiB; index: global row cap). Do not promise a time window, per-tenant quota or an archive. Live room journals use in-memory state and are not a durable review repository. Test export, backup/restore and data handling in the target environment before keeping required review evidence there. |
| G6 | **C++ twin available with parity caveat** (TWIN-03; [digital-twin guide](../src/web/src/data/adoption/content/digital-twin-library.md)). | Full JS↔C++ parity is not established; not needed for a browser pilot. Do not imply embedded-rig equivalence. |
| G7 | **Completion-to-gateway write added 2026-11-30.** Earlier completed runs created a local AAR without POSTing it; `twinStore` now calls `aarPersist`. The current completion path attaches `certNumber` and the persistence projection forwards it when present. | An offline or rejected write is not durable; check the debrief and read back with the owning seat. The signed path needs RSA configuration; export required evidence promptly rather than relying on retention. |

**Gate order:** run a synthetic end-to-end rehearsal first. Check the selected
profile and pack paths, role boundaries, AAR save/read-back/export, and what
leaves the deployment before any real-data pilot. If required isolation or
record handling is unproven, stay synthetic or postpone. Let actual partner
gaps drive new fault families, raw ingest or storage work.

## 5. Packaging and pricing

The [catalogue](../src/shared/commercial.ts) lists Community (free), University
(₹2,00,000/year), Starter (₹6,00,000/year), Pro (₹18,00,000/year), and Enterprise
(quote only). This is a published price list, not an offer to transact here, a
sales record, or evidence of demand. The billing unit is the organisation;
named seats are roster entitlements, not a per-seat or per-spacecraft price.
Community is a named account tier; anonymous trial is not a tier.

- **What entitlements deliver:** the account store checks the seat limit at
  provisioning (2/25/100 for Community/University/Starter; unspecified counts
  remain platform-capped). On eligible account plans, the usage endpoint reports
  available usage (not organisation room count), and the audit endpoint exports
  **account ledger events**, not pooled training records. Room safety limits are
  not guaranteed allocations; plan-specific organisation room/trainee limits
  should not be presented as enforced. The catalogue's organisation AAR day
  windows are planned, not enforced and not retention guarantees.
- **No cart or enterprise availability claim:** the pricing UI says to ask for
  an account; paid activation is via a configured signed billing event. A webhook
  and catalogue do not demonstrate a production checkout or invoicing flow.
  Enterprise SSO and on-premises terms are contract concepts, not verified
  deliveries; training services are marked `available: false`.
- **Start with the [two-week design-partner pilot](startup-launch.md#the-design-partner-pilot), not a new SKU.** Test scope, delivery cost and willingness to pay. Extend toward the adoption roadmap below only if the partner wants more work and the delivery requirements are met. Do not inherit the Starter price, promise a service as available, or describe the pilot as sold. University is a catalogue reference, not a validated entry price for a lab.

## 6. Proposed pilot playbook (up to 90 days, one builder)

Adapted from the [team adoption roadmap](../src/web/src/data/adoption/content/team-adoption-roadmap.md).
These are milestones to agree with a willing partner, not contracted delivery.

| Phase | Weeks | Deliverable and exit check |
|---|---|---|
| Stand-up | 1–2 | Synthetic run and named roles if needed; verify run result and record save/read-back in the intended setup, or agree on a local export-only flow. |
| Map | 3–4 | One procedure plus a few synthetic or approved redacted failure-mode/channel examples; document candidate matches, NO DATA and unmapped lines. Verify a candidate against the active profile and an actual scenario. Do not request raw FMECA or a recorded flight pass. |
| Author | 5–8 | One agreed scenario with criteria, reviewed with the builder and flight-tested in the simulator. Flag if it requires a local rather than multiplayer run. |
| Rehearse and review | 9–12 | Repeat the procedure, compare the debriefs, and get the builder's view on what changed and what still needs higher-fidelity test. Agree who owns any reviewed export. |

Track time to first usable authored pack and first passing run, what changed
in the procedure, and which gaps stopped adoption. AARs already surface
`reactionTimeSeconds`, `durationSeconds`, hesitation, mistakes and a baseline
comparison (`src/web/src/types/satellite.ts`); those are rehearsal measures,
not proof that onboarding sped up. Define measures with the partner before
using them. A workload measure such as NASA-TLX is an optional research design,
not a shipped feature or a required pilot questionnaire. Keep findings internal
unless the partner approves external use separately.

**Exit:** the builder can author or adapt and run the agreed exercise, states
which failure modes were not covered, and decides whether further work is worth
it. An explicit no-fit result on the high-priority procedure is useful evidence,
not a case study or a sales success.

## 7. Go-to-market, India-first

- Start discovery with university CubeSat teams and smallsat builders in India
  with an upcoming design review or integration milestone. IIT/NIT/IIST labs,
  student teams and space-sector networks are places to look, not affiliations.
  INR list pricing does not imply local data residency, DPIIT or StartupTN
  recognition, or IN-SPACe/ISTRAC affiliation or approval.
- First conversation: **one procedure and a few synthetic or approved redacted
  examples**. Use the browser mapper to get a preliminary gap list; coverage
  notes include the text entered, so share only approved copies. Do not email
  or paste raw FMECA, telemetry, credentials, or restricted material into a
  public instance or an intake channel.
- Start with what the team can debrief from a synthetic run. Discuss private
  handling, network boundaries, record export and reviewer checks separately
  before accepting sensitive inputs. See the [builder one-pager](builder-one-pager.md).

## 8. What would make this strategy wrong (falsifiers)

1. **Configuration does not cover the job.** Can a team map its target
   procedure without a source edit? Measure where the profile, channel coverage,
   or room allowlist stops it.
2. **The model misses the important faults.** Count confirmed, suggested and
   unmapped high-priority lines, then see which require different physics or a
   higher-fidelity environment.
3. **There is no buyer or budget.** Ask who would pay, from which budget, and
   what the team already uses. If no owner values the outcome over the current
   alternative, change the segment or scope.
4. **The rehearsal does not change an outcome.** Record setup effort and
   whether the team found a useful procedure change or would schedule a second
   rehearsal. Do not sell time savings without a comparison.
5. **Interested teams will only try it free.** This willingness-to-pay
   hypothesis (added 2026-11-29) came from the internal [competitive research
   log](competitive-research-2026-11-29.md); it is not a market-wide finding.
   Ask what outcome, if any, would make a follow-on worth paying for.
6. **Procurement does not fit.** The 2026-11-29 review found no reliable
   published numerical procurement floor. Ask about the buyer's actual route,
   policy thresholds and approved vendor requirements; do not quote a universal
   floor or infer that government buyers can buy at the published list price.

## 9. Immediate next actions

1. Retain the record of completed work: G4 route mounting (`bd654b1f`), G1
   [profile spike](g1-spacecraft-profile-spec.md) and runtime loader, G2
   [contribution spike](g2-fault-contribution-spec.md) and fault expansion, and
   the G3/G5/G7 partial or completed work tracked in §4.
2. Make the [builder one-pager](builder-one-pager.md) and sample mapper useful
   before turning on real outreach. Dry-run the journey from a redacted sample
   to a supported scenario and a debrief. Return an explicit gap rather than
   letting a weak keyword match decide coverage.
3. Recruit discovery conversations only through an agreed intake route and
   collect the decision evidence in §6/§8. Review pilot data handling, export
   and deployment configuration before accepting anything non-synthetic.
4. Re-prioritise engineering from demonstrated blockers. Don't treat the
   presence of checkout-adjacent routes, a static deployment recipe or a signed
   export API as proof of production operations.

## 10. Category difference: tools are complementary unless evidence says otherwise

[NASA NOS3](https://github.com/nasa/nos3) describes itself as a suite for
software development, integration and test, mission operations/training, V&V
and system checkout; its [documentation](https://nos3.readthedocs.io/en/latest/)
describes spacecraft hardware models and a ground/operator interface. That is
an adjacent use case, not evidence that NOS3 does not support training or fault
injection. For flight-software integration and V&V, assess NOS3 or the team's
existing rig on the team's requirements. OrbitDeck's testable wedge is a
browser-first loop of a modeled fault, role-separated procedure execution, and
scored debrief; it is not an integration rig or V&V sign-off tool. The earlier
comparison focused on whether public documentation showed the same debrief
workflow; absence from a docs scan does not establish absence in a product.
Ask builders to show how they do this today before claiming a gap.
