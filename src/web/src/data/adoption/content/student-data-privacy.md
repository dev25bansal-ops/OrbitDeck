# Student data: what is stored, where, and for how long

## Why this matters to you

Putting student names into a system is a data-protection decision, and a registrar will ask you three questions: what is stored, where does it live, and how long does it survive. OrbitDeck's honest answer is unusually specific, and part of it will surprise you — the most durable thing in the system is not the one you would guess.

## What you need

- The deployment topology from [lab deployment](lab-deployment): a `server` service and a `web` service, with a named volume mounted at `/data`.
- A decision on identities: anonymous trial seats (no student names, no durable history) or named account seats (stable identity, durable history).
- The institution's retention policy, so you can map it onto what the system actually does.

## What exists, and where it lives

| Record | Where it lives | Survives a restart? |
|---|---|---|
| Seat identity | JWT, held in browser memory | No — anonymous seats are re-minted per request |
| Named account and roster | Server account store | Depends on deployment; the store is server-side state |
| After-action record | Server store, keyed by operator identity | Depends on store durability; `/data` volume for persisted packs and AARs |
| Scenario packs | Server store plus the `/data` volume | Yes, via the volume |
| Session journal (Mission Theater) | Bounded in-memory archive | **No** — a gateway restart clears it |
| Multiplayer room state | In-memory server state | No |
| Telemetry history | Browser memory (ring buffer) | No — reload clears it |

## Step by step

1. **Decide named versus anonymous before week one.** An anonymous seat is `op-` followed by a random identifier, minted per request, held in browser memory only, and expiring after 90 minutes. A named seat has a stable identity. Everything about grading and record-keeping follows from this one choice.

2. **If names must not be stored, do not put them in.** Anonymous seats never collect a student name; you can run a whole module with anonymous seats and collect grades on paper. You lose durable history and you gain the simplest possible data-protection story.

3. **If you need durable records, use named accounts and say so in your privacy notice.** A named seat's after-action history accumulates server-side and is attributable to that identity.

4. **Do not treat the session journal as an archive.** The Mission Theater journal is a hash-chained, membership-gated record — genuinely tamper-evident — but it is held in a bounded in-memory archive. Capture a copy at close time if you need it; a gateway restart clears it.

5. **Mount the `/data` volume deliberately.** Persisted scenario packs and after-action records go to the volume in the shipped compose file. If the volume is ephemeral in your deployment, so are they.

## Honest limits

**A completed run's AAR is durable where a gateway is reachable — the journals are not.** A rehearsal now writes its after-action record to the server store and the debrief panel shows whether that write landed and, if so, the stored id (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232-240`). That store is globally capped at 10,000 records / 32 MiB, oldest dropped first, so a record can still be evicted (`src/server/src/persistence.ts:161`, `:167`). Session journals and room state remain in-memory, and a trial seat's history is not durable at all. The records that survive are the ones written to the `/data` volume or exported by the user.

**There is no built-in retention policy, no data-export endpoint for a student, and no right-to-erasure workflow.** If your institution requires GDPR-style subject access or erasure, you are implementing it at the deployment level, not using a feature.

**In-memory does not mean anonymous.** A named seat's identity is in the record for as long as the record lives. Choosing in-memory storage limits *duration*, not *identifiability*.

**The server does not serve static files, and the store is server-side state.** This matters for a data-protection review because it means the record lives in one service you can point at, not in a distributed set of browser caches — but it also means the store's durability is a deployment decision you own.

**Nothing here has been reviewed by a data-protection authority, and this section is not legal advice.** It is what the code does.

## Worked example: a defensible minimal deployment

You want to run a four-week module and store no student names. Provision the app with the shipped compose stack, teach with anonymous seats, have students write their name on a paper AAR export at the end of each session, and do not enable named accounts. You now have: no student names in the system, no durable records server-side, and a paper gradebook. The trade-off is that nothing is attributable across weeks inside the platform — which may be exactly what your registrar prefers.