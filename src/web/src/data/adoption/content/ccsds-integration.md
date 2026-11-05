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
- **No telemetry ingest.** Recorded or live telemetry from your ground station cannot be pulled in through this inspector.
- **No telecommand encoding.** The inspector does not build uplink packets.
- **No support for your mission's specific APID layout.** The frames are synthetic.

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