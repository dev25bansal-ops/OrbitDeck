# Rehearsing LEOP with a campaign, not a single drill

## Why this matters to you

Launch and early orbit is not a single anomaly — it is a sequence of decisions under a clock, where each phase sets up the next. A single drill teaches an operator to respond to one fault. A campaign teaches a team to operate across a mission timeline, which is what LEOP actually requires.

OrbitDeck ships a ten-scenario campaign for exactly this. It is both a usable exercise and the template for authoring your own.

## What you need

- `src/campaigns/pslv-c59.yaml` — the shipped ten-scenario PSLV-C59 LEOP campaign.
- `src/web/src/scenarios/campaignOrchestrator.ts` — how a campaign chains scenarios across a timeline.
- The recorded expert and average-operator baselines, for comparison.

## What the campaign is

The PSLV-C59 campaign runs ten scenarios across a mission timeline from T+00:00 to roughly T+12:00. Each scenario is a normal library-style drill; the campaign orchestrator sequences them and carries the mission clock forward. The package includes a recorded expert baseline and a recorded average-operator baseline, so a run can be compared against both rather than only scored in isolation.

## Step by step

1. **Fly the shipped campaign before authoring your own.** Load the campaign, run it end to end, and watch how the phases connect. The design decisions — which fault belongs in which phase, how much time each gets — are easier to absorb from a working example than from a schema.

2. **Compare against both baselines.** A run that beats the average-operator baseline and stays behind the expert baseline is the normal outcome for a competent team. Look at *where* the gap opens rather than only at the final score.

3. **Author your own campaign against your mission phases.** Your timeline is not PSLV-C59's. Map your LEOP phases — separation, first acquisition, array deployment, first orbit determination, payload first light — and place one or two rehearsable failures in each.

4. **Keep each phase's faults inside the vocabulary.** A campaign is only as representable as its constituent scenarios; the seven-fault vocabulary applies to every phase. See [fault taxonomy mapping](fault-taxonomy-mapping).

5. **Record a baseline for your own campaign.** The shipped campaign's value comes partly from having expert and average baselines. A campaign without a recorded baseline can be scored but not compared, which loses most of its value for a team.

## Honest limits

**The shipped campaign is one mission's LEOP, not yours.** The phases, timings and fault placement reflect PSLV-C59. Treat it as a structural template, not a template of your operations.

**Ten scenarios is not a full LEOP.** A real early-orbit campaign has many more decision points than ten. The shipped campaign is a representative sequence, not a complete one.

**The seven-fault vocabulary constrains campaign design.** You cannot place a fault the engine does not model. A campaign that wants a gyro problem or a software reset in phase two is out of luck until the engine grows; a comms fade, however, is representable as `COMMS_LINK_LOSS` (recovered by `COMMS_REACQUIRE_SIGNAL`, observable on the TX POWER strip), and a bus-wide power loss as `POWER_RAIL_FAILURE` (recovered by `EPS_RESTORE_BUS_SEGMENT`, observable on `eps-bus-v`).

**The baselines are recorded, not live.** Comparing against them is meaningful only if the scenario files are unchanged. Editing a campaign scenario invalidates the comparison.

**A campaign does not change what the AAR tells you.** Each phase produces its own after-action record; the campaign sequences runs, it does not produce a single consolidated judgement.

## Worked example: a three-phase campaign for a university team

A student CubeSat team has three phases they care about: separation and first acquisition, array deployment, and first payload operation. They map each to one of the seven supported faults — a star-tracker lock loss for first acquisition, a battery thermal issue for the power-critical deployment phase, a reaction-wheel degradation for the first attitude manoeuvre, and `COMMS_LINK_LOSS` whenever they want a first-acquisition link-loss drill (recovered with `COMMS_REACQUIRE_SIGNAL`).

They author three scenarios, sequence them in a campaign file following the shipped example, and run the campaign end to end with one operator and one observer. The first two runs have no baseline, so the team records the third run's scores as their average-operator baseline and asks an experienced supervisor to fly it once as the expert baseline. From then on, every new team member's run is compared against both. That is a complete, honest campaign built entirely within the platform's limits.