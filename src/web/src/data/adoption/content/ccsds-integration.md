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

- **No CCSDS parser.** There is no path that reads a CCSDS transfer frame or Space Packet and de-commutates it into telemetry. What ships instead is a **CSV recording import** — a shape you produce from your own ground system, or round-trip out of the console's own Export.
- **No transfer frames.** CCSDS Transfer Frames, Reed-Solomon coding and the rest of the link layer are outside the inspector.
- **No direct ingest from your ground station.** You cannot point OrbitDeck at your station and pull telemetry in. You *can* load a recorded CSV and drive the console strips from it (see below).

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

So the honest split is: **you cannot decode your own downlink; you can load your
own recorded CSV, and you can already look at real ESA, NASA, NOAA and CelesTrak
data.** Both are shipped. What remains the gap is turning raw CCSDS frames into
telemetry — the link-layer work below.
- **No telecommand encoding.** The inspector does not build uplink packets.
- **No support for your mission's specific APID layout.** The frames are synthetic.

## Real flight telemetry already plays — 745 million samples

The gap that used to sit in this section is **closed for ESA Mission 1**, and
this is no longer a plan.

- **ESA Anomaly Dataset, Mission 1** — real annotated telemetry published by
  Airbus Defence and Space, KP Labs and ESA/ESOC.
  [Zenodo DOI 10.5281/zenodo.12528696](https://doi.org/10.5281/zenodo.12528696),
  **no licence declared** on the Zenodo record (publicly available research
  benchmark — attribute to ESA; commercial-use rights are not granted by a
  licence field, so treat redistribution as a legal question, not a given).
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

## Loading your own recording — CSV replay

This is the honest answer to "can I look at my own telemetry", and it is a
deliberately small thing: **a CSV file, not a downlink.**

**The format.** Two or more columns, the first named `time`, every other column a
channel id from your active profile:

```
time,eps-batt-t,eps-bus-v
0,21.4,28.1
10,21.5,28.0
```

`time` is seconds from the start of the recording and must not go backwards.
That is exactly the shape the console's own **Export CSV** produces, so you can
round-trip your data out and back in.

**What it does.** Loading a file switches the console's engineering strips from
the simulator's values to your recording's. Verified live: a three-sample file
drove the EPS station's BUS VOLTAGE to `30.3V` and BATT CELL-1 TEMP to `99.3°C`
on a stopped console, while channels the file did not carry kept reading
`not telemetered`. That last part is the point — a replay must never invent data
for a channel it does not have.

**What it refuses.** A malformed file loads nothing and lists every problem,
with line numbers. An empty cell is recorded as *absent*, never as `0` — a strip
that drew zero where a sample is missing would be a confident lie. Time that
jumps backwards is rejected, because a strip that draws into the past is worse
than one that stops.

**What it is not.** It is not a CCSDS decoder, does not de-commutate transfer
frames, and infers no units. If your data is raw downlink, you still need a
decoder to turn it into a CSV. If you can already produce a CSV — from a ground
system, a flatsat run, or a spreadsheet — you can use this today.

**Keep the distinction straight.** An imported recording is *history*, not a
rehearsal. The console labels it "Imported history — not simulator output", and
no score or certificate is computed from it.

## Step by step

1. **Decide what you actually need.** If you want to teach packet structure and CRC behaviour, the inspector does that today. If you need to replay your own captured downlink, it does not, and no configuration will make it.

2. **Use the inspector for what it is.** Open it, look at how a Space Packet is laid out, demonstrate the APID field and the sequence counter, and show a CRC check succeeding and failing. For a university lab that is a genuinely useful exercise.

3. **Do not build a procedure around ingest.** Any training or analysis workflow that assumes OrbitDeck will parse your downlink is built on something that does not exist.

4. **If ingest is the requirement, scope it as engine work.** It is a real feature request — a parser and a transfer-frame layer — not a configuration change, and it belongs in a roadmap conversation rather than an adoption plan.

## Honest limits

**The name "packet inspector" oversells what ships.** What exists is a synthetic frame generator plus an inspector — no CCSDS parser, no transfer frames, no telecommand encoding. **Separately**, the console can replay a recorded **CSV** you provide (see "Loading your own recording" above); that is a data-file import, not downlink decoding, and the two must not be confused.

**No mission's specific downlink is supported.** The APIDs and packet contents are synthetic; nothing about the tool is parameterised by a real mission's ICD.

**A team that needs downlink replay should look elsewhere for that step.** The rehearsal platform can rehearse an operator's response to an anomaly, but it cannot be the system that decodes the telemetry that anomaly produced.

**This is not a standards-compliance claim.** The inspector demonstrates Space Packet structure and CRC-16-CCITT behaviour. It is not certified against any CCSDS standard.

## Worked example: a fair lab exercise

Use the inspector to show a cohort how a Space Packet carries an APID and how a sequence counter advances per APID. Generate frames, read the header fields together, then corrupt a byte and watch the CRC-16-CCITT check fail. The learning objective — "a CRC is how a receiver knows a frame arrived intact" — is fully achieved.

The exercise a team should *not* attempt is "load yesterday's downlink capture and find the anomaly". That needs an ingest path that does not exist, and the shortest honest route is to state that in the adoption plan rather than to discover it during a rehearsal.