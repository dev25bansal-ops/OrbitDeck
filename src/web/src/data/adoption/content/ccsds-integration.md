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

## If you need real telemetry, there is now a known target

This is the honest state of the gap and what would close it. The missing piece
is a replay lane: an importer that reads a recorded telemetry file, drives the
console's channel strips from it, and scores a run against known annotations.

A public corpus already exists for exactly that, and it is licensed for
commercial use:

- **ESA Anomaly Dataset** — annotated real telemetry from three ESA missions,
  published by Airbus Defence and Space, KP Labs and ESA/ESOC.
  [Zenodo DOI 10.5281/zenodo.12528696](https://doi.org/10.5281/zenodo.12528696),
  **CC BY 3.0 IGO** (commercial use permitted with attribution to ESA). 11.6 GB
  across three mission archives.
- **ESA-ADB** — the benchmark that consumes it
  ([github.com/kplabs-pl/ESA-ADB](https://github.com/kplabs-pl/ESA-ADB), MIT).
  Its annotation schema is `labels.csv` plus `anomaly_types.csv` per mission.

**No part of this is implemented, and nothing here should be read as "ESA-ADB
supported."** What it changes is that the gap has a concrete shape: read one
mission's CSV, map its channels onto the profile, overlay the labels, and score
a replay. If that is what you need, say so — it is a scoped piece of work, not
an open-ended one.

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