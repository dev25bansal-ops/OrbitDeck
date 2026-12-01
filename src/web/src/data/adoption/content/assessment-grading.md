# Assessment: scoring, after-action review and certificates

## Why this matters to you

A rehearsal is only assessable if it produces a record you can compare across students, across weeks, and across a cohort. OrbitDeck produces an after-action review for every run: the scenario, the score, the status, the decision timeline and the certificate. This section explains what that record contains, how the score is computed, what a certificate actually attests, and the one deployment decision that determines whether any of it survives.

## What you need

- Named account seats. This is the load-bearing requirement and it is explained under Honest limits.
- A scenario with `success_criteria` and timed steps — all ten library scenarios have them.
- A policy for what you do with the AAR after the run: export it, screenshot it, or rely on the server record.

## What the AAR record contains

The client type is `AARRecord` in `src/web/src/types/satellite.ts`. It carries the scenario identity (`scenarioId`, `scenarioTitle`), the run window (`startTime`, `endTime`, `durationSeconds`), a `status` of `Recovered`, `Mission Impaired` or `Loss of Vehicle`, and a numeric `score`. The scoring model lives in `src/web/src/scenarios/scoring.ts` and is driven by the scenario's own declared steps and success criteria rather than a global formula, so two scenarios can weight the same decision differently.

## Step by step

1. **Decide seat durability before you promise a gradebook.** The default anonymous seat is minted per request and its after-action history does not survive a reload. A named account seat has a stable identity and its record accumulates. If your module spans weeks, provision named seats. See [student data](student-data-privacy) for where each record lives.

2. **Fix the scenario set before week one.** Because scoring is per-scenario, a cohort is only comparable if every student runs the same scenario files. Pin the library version you teach against.

3. **Grade the AAR timeline, not just the score.** The score answers "did they recover"; the timeline answers "did they understand". A student who recovered by luck and a student who recovered by diagnosis can share a score and should not share a grade.

4. **Use the signed export as evidence, not as a credential.** The qualification certificate is computed over the canonical after-action form and its hash fails closed, so a tampered certificate does not verify. A stored run can be exported as an RS256-signed bundle (`POST /api/aar/:id/export-signed`, downloaded as `<cert>.signed.json`) that a reviewer holding no account checks at the public `GET /api/aar/verify-signed`; the response is explicit that the signature proves integrity and issuance, not that the underlying claims are true (`src/server/src/server.ts:2882-2968`). The export refuses — rather than signing something unverifiable — on a deployment without an RSA key pair (`501 NO_RS256_KEYS`) and on a run the server never stored. It attests that a run was completed and scored; it is not an accredited qualification and should not be presented to students as one.

5. **Know where the record lives before you promise a gradebook.** On a deployment with a reachable gateway, a completed run now writes its AAR to the server store and the debrief panel shows the stored id (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232`). On a deployment with no gateway the panel says "Not stored (offline)" (`:240`) and the record is not durable, so export each AAR at the end of the session rather than assuming next week's server will still have it. The store is globally capped at 10,000 records / 32 MiB, oldest dropped first (`src/server/src/persistence.ts:161`, `:167`).

## Honest limits

**A trial seat's history is not durable, and this is the single biggest trap for a graded module.** The anonymous token is minted per request, the client holds it in memory only, and it expires after 90 minutes. Reload the page and the student is a different operator with an empty history. A twelve-week gradebook is impossible on trial seats.

**The certificate is not an accreditation.** It verifies that a specific run produced a specific result. It does not certify competence, it is not recognised by any regulator, and a university issuing it as a formal qualification would be misrepresenting what it is.

**A stored AAR is only reachable by the identity that stored it.** Server reads are owner-scoped: `GET /api/aar` returns only records where `record.ownerOperatorId === claims.operatorId` (`src/server/src/server.ts:2862`), and `GET /api/aar/:id` answers 404 rather than disclosing another owner's record (`:2989-2991`). The durable store accumulates a record for a stable identity; it does not by itself give an instructor or an organisation a pooled view across students.

**The score is a rubric match, not a measure of skill.** It reflects whether the declared steps were executed inside their time limits. A thoughtful operator who deviates for a good reason can score lower than a fast one who follows the checklist. Grade with that in mind.

**Nothing here is anonymised for you.** If students enter names into seat identities, those names are in the record. Decide your institution's policy before the first session rather than after.

**Session records live in the server's store and the `/data` volume, and journals are in-memory.** The precise split is in [student data](student-data-privacy); a gateway restart clears the in-memory parts.

## Worked example: turning one run into a grade

A student runs `ADCS-RW-001`. The AAR returns `Recovered`, a score in the high range, and a timeline showing the wheel isolated at 41 seconds against a declared limit of 60. You have three defensible grades: full marks for the outcome, full marks minus a penalty for acting 41 seconds into a 60-second window with no diagnostic note, or full marks for the reasoning if their written debrief justifies the delay. The platform gives you the timeline; the grading policy is yours. Write it down before the first run, because a cohort will compare notes.