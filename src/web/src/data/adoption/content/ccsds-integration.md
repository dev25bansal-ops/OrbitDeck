# Bringing your CCSDS downlink into the packet inspector

## Why this matters to you

CCSDS is the standard most small satellites use for telemetry framing, and a team reasonably expects a mission-rehearsal platform to ingest their downlink. OrbitDeck has a CCSDS packet inspector — and it is important to be exact about what it does, because the honest answer is narrower than the name suggests.

This section states precisely which subset is implemented, so you can decide whether it fits your downlink before you plan around it.

## What you need

- `src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx` — the inspector.
- A clear statement of what you need: framing inspection for teaching, or actual telemetry ingest for operations.

## What is implemented

The inspector works with CCSDS **Space Packets**. It generates synthetic frames and lets you inspect them: the packet header, the **APID**, a per-APID **sequence counter**, and a **CRC-16-CCITT** check over the packet.

That is a teaching and inspection tool. It demonstrates the structure of a Space Packet, lets an operator see how APIDs multiplex different telemetry streams, and shows what a CRC failure looks like.

## What is not implemented

- **No parser.** There is no path that reads a real downlink file and decodes it into telemetry.
- **No transfer frames.** CCSDS Transfer Frames, Reed-Solomon coding and the rest of the link layer are outside the inspector.
- **No telemetry ingest from YOUR ground station.** Recorded or live telemetry from your own spacecraft cannot be pulled in through this inspector.

## What this is not the same as: real telemetry already ships

The sentence above is narrow on purpose, and a broader claim that used to sit
here was wrong. OrbitDeck **does** display real published mission telemetry,
just not yours. Verified live in the running console (2026-11-29), the
**Real-Time Telemetry Feeds** surface shows:

- **ESA OPS-SAT** ground truth — a live frame stream (it read "Frames received:
  43", channel CADC0872 while checked), with a dataset summary carrying row
  count, DOI and licence.
- **NASA JPL Telemanom** — 81 channels, 104 anomaly sequences.
- **NOAA SWPC** — live Kp index, X-ray class (GOES-18), solar wind and F10.7.
- **CelesTrak** — live NORAD two-line elements, SGP4-ready.

It is reachable from **Tools → Real ingest feeds**. That is how the anomaly
views are demonstrated on real data rather than simulator output.

So the honest split is: **you cannot ingest your own downlink yet; you can
already look at real ESA, NASA, NOAA and CelesTrak data.** The first is the gap.
The second is a shipped feature that a guide claiming "no telemetry ingest" was
hiding — and hiding a working live-data surface is a worse error than
over-claiming, because it loses a sale that the product could already win.
- **No telecommand encoding.** The inspector does not build uplink packets.
- **No support for your mission's specific APID layout.** The frames are synthetic.

## Real flight telemetry already plays — 745 million samples

The gap that used to sit in this section is **closed for ESA Mission 1**, and
this is no longer a plan.

- **ESA Anomaly Dataset, Mission 1** — real annotated telemetry published by
  Airbus Defence and Space, KP Labs and ESA/ESOC.
  [Zenodo DOI 10.5281/zenodo.12528696](https://doi.org/10.5281/zenodo.12528696),
  **CC BY 3.0 IGO** (commercial use permitted, **attribution to ESA required**).
  The dataset's own benchmark paper is Kotowski et al., *European Space Agency
  Benchmark for Anomaly Detection in Satellite Telemetry*,
  [arXiv:2406.17826](https://arxiv.org/abs/2406.17826) — worth reading if you
  want to know how your detector scores on the same data the console streams.
- **What plays in the console**: **76 channels, 744,856,895 samples**, spanning
  2000-01-01 → 2013-12-31, streamed by the ESA panel under
  Tools → Real ingest feeds. Verified live.

**What "plays" means here, precisely.** The console streams real channel values
and lets you watch them move, and it now shows the dataset's ground-truth
anomaly labels alongside them. It does **not** score a run against those
labels. So this is real-flight *replay with annotations*, not a scored
rehearsal — do not confuse the two.

**The annotations are shown, and only the ones on the channel you are watching.**
The ESA panel reads `labels.csv` and prints a
`GROUND-TRUTH ANOMALY LABELS — 3,589 intervals (Mission 1)` block, filtered to
the channel currently being walked. `channel_12` carries 40 annotated intervals
and `channel_41` carries 212, so a channel with none (such as `channel_1`) reads
`No annotated intervals on channel_1.` rather than an invented mark. This is
still **not** rehearsal: the labels record what actually happened on ESA's
spacecraft, not what an operator did in response to it.

**The anomaly taxonomy is read but not yet surfaced.** `anomaly_types.csv`
holds 200 anomaly *types* across Mission 1, each tagged on four axes:
**Category** (118 Anomaly, 78 Rare Event, 4 Communication Gap),
**Dimensionality** (164 multivariate, 32 univariate), **Locality** (113 global,
83 local) and **Length** (184 subsequence, 12 point). The distribution is a
real constraint on anyone who wants to rehearse these events: 78% of the fully
tagged types are multivariate subsequences, while the shipped twin models seven
single-component faults. The numbers are in `fault-taxonomy-mapping`, which is
where they belong; the taxonomy is not yet rendered as a view of its own.

**Missions 2 and 3 are not converted.** Only Mission 1 is registered.

**What is still the gap.** Your *own* spacecraft's downlink. Everything above is
ESA's data, not yours. That remains the honest limitation this section opened
with, and it is what a runtime profile plus a future importer would address.

## Step by step

1. **Decide what you actually need.** If you want to teach packet structure and CRC behaviour, the inspector does that today. If you need to replay your own captured downlink, it does not, and no configuration will make it.

2. **Use the inspector for what it is.** Open it, look at how a Space Packet is laid out, demonstrate the APID field and the sequence counter, and show a CRC check succeeding and failing. For a university lab that is a genuinely useful exercise.

3. **Do not build a procedure around ingest.** Any training or analysis workflow that assumes OrbitDeck will parse your downlink is built on something that does not exist.

4. **If ingest is the requirement, scope it as engine work.** It is a real feature request — a parser and a transfer-frame layer — not a configuration change, and it belongs in a roadmap conversation rather than an adoption plan.

## Honest limits

**The name "packet inspector" oversells what ships.** What exists is a synthetic frame generator plus an inspector. There is no parser, no transfer frames, no ingest and no telecommand encoding.

**No mission's specific downlink is supported.** The APIDs and packet contents are synthetic; nothing about the tool is parameterised by a real mission's ICD.

**A team that needs downlink replay should look elsewhere for that step.** The rehearsal platform can rehearse an operator's response to an anomaly, but it cannot be the system that decodes the telemetry that anomaly produced.

**This is not a standards-compliance claim.** The inspector demonstrates Space Packet structure and CRC-16-CCITT behaviour. It is not certified against any CCSDS standard.

## Worked example: a fair lab exercise

Use the inspector to show a cohort how a Space Packet carries an APID and how a sequence counter advances per APID. Generate frames, read the header fields together, then corrupt a byte and watch the CRC-16-CCITT check fail. The learning objective — "a CRC is how a receiver knows a frame arrived intact" — is fully achieved.

The exercise a team should *not* attempt is "load yesterday's downlink capture and find the anomaly". That needs an ingest path that does not exist, and the shortest honest route is to state that in the adoption plan rather than to discover it during a rehearsal.