# Federated anomaly detection across partner teams

## Why this matters to you

Two small teams each have too little anomaly data. Pooling it would help, and pooling it means sharing telemetry nobody wants to share. Federated learning is the standard answer — train locally, share only model updates — and OrbitDeck implements it over the multiplayer room layer.

The implementation is real and the privacy claim is narrower than the phrase "federated learning" usually implies. This section is precise about both.

## What you need

- A multiplayer room with the gateway running.
- Seats that can train a local model on their own telemetry ring.
- `src/shared/roomEvents.ts` — the room event contract.
- `src/server/src/server.ts` — the aggregation and signing path.

## How a round works

Each seat trains on its own telemetry ring and contributes **privacy-noised weight deltas** — never raw telemetry. The instructor or host closes the round. The gateway aggregates with deterministic FedAvg, and because the order is sorted by operator id the round is bit-reproducible, which the tests assert. Per-seat influence is capped at median × 4 sample weight. The result is signed into a round receipt: RS256 when the gateway has keypairs installed, and an HMAC-over-JWT-secret development fallback otherwise.

Every seat sees the round accounting: who contributed, when, and with what sample count.

## Step by step

1. **Agree the governance before the first round.** Two teams pooling model updates need a written agreement about what each contributes, who holds the receipt, and what happens when a partner leaves. The platform does not negotiate that for you.

2. **Establish the room and seats.** Round participation is room-scoped; a seat outside the room cannot contribute.

3. **Train locally, contribute deltas.** Each seat's model is trained on its own ring; only noised weight deltas leave the seat.

4. **Have the host close the round.** Aggregation is deterministic and signed into a receipt. Capture the receipt at close time.

5. **Review the round accounting.** The per-seat contribution list is the transparency the scheme provides; read it, and check the influence cap is doing what you expect.

## Honest limits

**This is explicitly NOT formal differential privacy.** The system uses privacy-noised weight deltas, and there is **no differential-privacy budget accounting**. No epsilon is tracked, consumed or guaranteed. Calling this "DP" in a paper, a proposal or a procurement document would be a false claim, and the repository labels it honestly as not-DP for that reason.

**Only the latest receipt per room is retained**, and receipts survive room teardown only through a bounded archive of 64 rooms, in-memory. A gateway restart clears them — capture a receipt at close time.

**The demo global-aggregate path still ships alongside**, and its honesty label remains "demo purposes only". Do not confuse it with the room-scoped federated path.

**FedAvg is not a strong privacy mechanism on its own.** Noised weight deltas raise the cost of inference; they do not make it impossible, and there is no formal bound in this implementation.

**Aggregation is deterministic, which helps reproducibility and does not help privacy.** A bit-reproducible round is easier to verify and easier to reason about; neither property protects a contributor.

**Cross-team rounds are only as useful as the models are similar.** Two teams with different spacecraft learn different things; FedAvg over mismatched models can produce something worse than either local model.

## Worked example: a two-university pilot

Two university labs each operate a CubeSat and each has a year of housekeeping telemetry with a handful of labelled events. They agree to run a federated pilot: each lab trains an IsolationForest locally, contributes noised weight deltas to a shared room, and the host closes the round weekly.

They write into their agreement, explicitly: contributions are noised weight deltas and not raw telemetry; there is no differential-privacy guarantee and they will not describe the pilot as DP; receipts are captured at close time because they are not archived; and each lab retains the right to inspect the round accounting. At the end they compare the aggregated model against each local model on each lab's held-out set. That comparison — not the aggregation itself — is the finding, and it is publishable because the privacy claim was stated honestly from the start.