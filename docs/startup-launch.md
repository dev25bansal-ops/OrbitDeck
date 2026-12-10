# OrbitDeck: start here

**Next decision:** In ten working days, decide whether one Indian university CubeSat lab has a procedure OrbitDeck can rehearse today and a credible path to paying for a pilot. This is a pre-launch project. The original `OrbitDeck_Concept_Note.pdf` was a challenge application, not evidence of incorporation, endorsements, outreach, letters of intent, paying customers, revenue, or ROI.

**Buyer:** The PI or faculty lead of an Indian university CubeSat team approaching a design review or launch-readiness rehearsal. The student systems or operations lead is the champion who owns the checklist and recruits operators. Verify who controls the budget and who can approve the purchase; the student’s interest is not approval.

> Rehearse one CubeSat recovery procedure before launch and bring a scored debrief and a clear list of simulation gaps to your next review.

## The next ten working days

| Days | Founder action | Evidence to record |
| --- | --- | --- |
| 1–2 | Open `/#pilot`, export the sample coverage notes, and dry-run a supported scenario through the debrief. Build a shortlist of 12 Indian university CubeSat teams with a plausible upcoming review. Prepare one personalized message per team; have the owner approve the text and channel before sending. | Sample export, sample debrief and any demo blocker; one public source for each team’s fit. |
| 3–5 | After approval, contact the shortlisted teams and aim to book five 20-minute conversations. Ask about the last actual rehearsal, what the team used, what was hard to test or document, the next dated milestone, and who funds the work. Ask before showing the demo. | Replies and completed calls counted separately, by lab; recent concrete example, next review date, current workaround and decision maker. |
| 6–8 | Complete the calls. With qualified labs, map a few approved redacted lines on screen, with no original FMECA or telemetry requested. Check one must-rehearse procedure against the model and checklist. Ask the faculty buyer what funding and procurement steps a paid pilot would require; use University list pricing as context, not a pilot quote. | At least two coverage checks as a target; record matched and missing cues/actions, budget owner, funding source, buying steps and next decision date. |
| 9–10 | Send a coverage readout only with approval and through the agreed channel. Ask the best-fit PI to reserve a rehearsal date and route a fixed-scope paid pilot through their buying process. Decide whether to proceed, narrow the offer, or stop. | Sponsor and champion, scope, sharing permissions, run date, budget/procurement status and next action. Keep refusals and objections. |

**Day-10 gate (targets, not results):** Look for five completed lab conversations (including at least two faculty buyers), three labs describing a recent rehearsal or review-evidence problem without prompting, two redacted coverage checks, and one faculty sponsor with a supported procedure, a dated rehearsal milestone and a named funding and approval path. If you miss the interview target, the signal is inconclusive: fix recruiting, not the product. If buyers report no recurring problem or no budget path, pause the offer. If required cues or actions are missing, mark the gap and do not sell that procedure as covered.

## The design-partner pilot

**Propose two weeks after approval.** One lab, one pre-launch spacecraft, one versioned recovery procedure, one simulated fault and the same checklist for two runs. For example, consider a main power-bus undervoltage response using `POWER_RAIL_FAILURE` **only if** the lab confirms that the modeled cues and supported actions fit its procedure. No custom model, live connection, flight commanding, hardware-in-the-loop validation, or certification. Don’t substitute an unrelated bundled drill and call it customer coverage.

1. **Agree scope before starting.** The PI approves the scope and deliverables; the champion supplies only an approved redacted procedure excerpt. Walk the required cues, decisions, actions, and stop conditions together in the simulator. Agree the rubric and artifact handling before the first run. If a necessary cue or action cannot be demonstrated, stop or select a better-fit procedure before fixing the scope.
2. **Run and repeat.** Run the same scenario and checklist once as a baseline and once after debrief, with the same team/roles and conditions where practical. Log changes or deviations. The champion leads the repeat run; do not count founder coaching as team self-service.
3. **Deliver two artifacts.** **Coverage notes:** record model/scenario and procedure versions, candidate matches (exact vs suggested), which cues/actions were actually exercised, and all unsupported or untested items with their impact. **Scored debrief:** include both run scores, checklist misses and elapsed time, deviations and next steps. Treat differences as observations from a practised repeat, not ROI, validated improvement, or a flight-readiness claim.

**Pilot exit:** The champion completes the repeat run, both debriefs are exportable or recorded and handed over through the agreed channel, and the PI can name what was rehearsed, what was not, and whether the artifacts help with the upcoming review. Ask for a dated next purchase decision even if the technical pilot was useful. A successful rehearsal is not a sale.

## What counts as demand

- **Interest:** a reply, call, redacted excerpt, or a rehearsal reservation. Label each as such.
- **Nonbinding intent:** a letter of intent can document scope, sponsor and timing. It is not a purchase order, payment, or revenue. A budget owner naming a funding line is stronger than enthusiasm, but still not a purchase.
- **Commercial commitment:** a binding paid agreement or valid institutional purchase order with price and terms, after the contracting and invoicing route is cleared. Record it separately from **payment received**, verified against the invoice and receipt. Do not request or accept funds until the owner has cleared how to contract and invoice; see [operations](startup-operations.md).
- **Build gate:** Until there is payment evidence, do not build new fault families, bespoke spacecraft twins, telemetry integrations, an enterprise hosting/SSO package, or automated lead capture, billing or a new pilot SKU. Use the existing flow and fix only defects blocking the proof. After payment, prioritize gaps documented against the buyer’s required workflow; one payment does not establish repeatable demand.

## What the site can do now

- `/#pilot` opens the design-partner section. **Check fault coverage** maps sample or redacted lines in the browser and downloads coverage notes, including no-match items. The mapper does not upload the input, and its matches do not establish scenario fidelity.
- Only configure `VITE_PILOT_CONTACT_EMAIL` with an owner-approved public mailbox. The optional link opens an email draft in the visitor’s mail client, with no coverage attachment; the visitor chooses whether to send it. There is no pilot lead-collection API. With no valid mailbox configured, there is no email link.
- The simulator produces a scored after-action review. Offline debriefs are **not stored**. Record the agreed debrief fields before closing; use the unsigned local qualification-record PDF as a score summary, not a substitute for the full debrief. Publicly verifiable signing requires a gateway-stored run and a gateway configured with an RSA key pair. A signature proves integrity and issuance, not correctness or accreditation. This is simulation, never live flight or a certification tool.
- First-party code is [MIT-licensed](../LICENSE); [datasets carry separate licenses and attribution](open-source-licenses.md#datasets). Check permissions before sharing or redistributing data. The software license grants no rights to a lab’s material.

**Catalogue, not a pilot quote:** [Commercial source](../src/shared/commercial.ts) lists Community free, University ₹2,00,000/year, Starter ₹6,00,000/year, Pro ₹18,00,000/year, and Enterprise by quote (indicative ₹10,00,000–₹20,00,000/year). These are organisation-level prices, not per-spacecraft or per-seat charges. The separate training SKU is not available. There is no catalogue pilot price; agree scope and get owner approval before making any pilot offer. The concept note is not the price list.

## Outreach draft — not sent

**Subject:** One recovery procedure before your CubeSat review

> Hi Professor [Name], I saw [specific public lab milestone]. I’m working on OrbitDeck, a browser simulator for rehearsing satellite fault response before launch. I’d like to understand how your team rehearsed its last recovery procedure and what evidence you wanted for the review. Would you and your student systems or ops lead have 20 minutes next week? If useful, I can show how we check one procedure against the faults we can simulate and document the gaps. No mission files needed for the first call.

**Working pages:** [Discovery and evidence capture](startup-discovery.md) · [Contracting, privacy and operations](startup-operations.md) · [Demo runbook](startup-demo.md) · [Broader strategy and assumptions](startup-strategy.md).
