# Mission Theater: evidence you can hand to a review board

## Why this matters to you

A review board does not want a claim that the team rehearsed; it wants a record that cannot have been edited afterwards. OrbitDeck's Mission Theater journals a room session into a hash-chained record: each entry is sealed so that any insertion, drop or alteration is detectable. That is a genuinely useful property, and it comes with a retention caveat you must understand before you rely on it.

## What you need

- `src/server/src/server.ts` — the gateway that journals room mutations.
- `src/web/src/components/theater/MissionTheaterModal.tsx` — the Theater surface that scrubs the recorded timeline.
- `verifyJournalChain` — the verification function, which uses WebCrypto with a pure-JS SHA-256 fallback for non-secure contexts.

## What is recorded

The gateway journals room mutations — inject, clear, uplink, host command, seat changes and host-seat changes — plus a one-sample-per-second capture of the host mirror stream. Entries are sealed in true append order into a SHA-256 hash chain. The Theater modal replays the recorded timeline with event markers so a reviewer can scrub to any moment.

## What it proves

**That a record exists and has not been altered since it was written.** Any insertion, deletion or modification breaks the chain, and `verifyJournalChain` detects it.

**That the recorded events happened in that order, in that room.** The chain is in append order, so sequence is part of what is attested.

**That the evidence is access-controlled.** `GET /api/rooms/:id/journal` serves the bundle to the mission's seats only — membership-gated.

## Step by step

1. **Capture the journal at close time if you need it beyond the session.** This is the critical operational step and it is covered under Honest limits.

2. **Verify the chain before you present it.** Run `verifyJournalChain` over the bundle and show the result. A board is more convinced by a verification than by a claim.

3. **Scrub the Theater timeline to the decision moments.** The event markers let you put a reviewer at the frame where a choice was made, rather than at the start of the recording.

4. **Pair the journal with the after-action record.** The journal shows what happened; the AAR scores it. A review board usually wants both.

5. **State the retention boundary in the evidence pack itself.** If the board knows the journal is from an in-memory archive captured at session close, they can weigh it correctly.

## Honest limits

**Journals live in a bounded, in-memory archive and a gateway restart clears them.** Capture a copy at close time if you need it beyond the session. This is the single most important thing to understand about Mission Theater: it is tamper-evident evidence with a retention horizon measured in a server's uptime, not an archive.

**Only the latest receipt per room is retained** for federated rounds, and journals are bounded to 64 rooms in the archive. Old rooms fall out.

**A hash chain proves integrity, not truth.** It proves nobody edited the record after it was written. It does not prove the recorded events were correct, complete or wise.

**Membership-gated access is not the same as sealed evidence.** A seat with room membership can read the journal. If your review board needs independent custody, copy it out and hash it yourself at close time.

**The journal has no signed export of its own.** The RS256-signed bundle and public verification this platform ships cover the **after-action record**, not the room journal (`POST /api/aar/:id/export-signed`, `GET /api/aar/verify-signed`). For the journal you are exporting the JSON and its verification output yourself; capture the AAR's signed bundle alongside it if the board wants both.

## Worked example: a rehearsal you can defend

You run a team rehearsal in a multiplayer room — instructor, trainee, observer. The gateway journals every inject, clear, uplink and seat change, plus a one-hertz sample of the host stream. At the end of the session, before the room is torn down, you fetch `GET /api/rooms/:id/journal`, run `verifyJournalChain` over it, and save both the bundle and the verification output alongside the after-action record.

What you now hold is: a tamper-evident timeline of the rehearsal, a verification that it is intact, and a scored review of the outcome. What you do **not** hold is an archive — if the gateway restarts before you capture it, it is gone. The capture-at-close step is the whole difference between evidence and a session that happened.