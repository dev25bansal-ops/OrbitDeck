# Contributing back and getting help

## Why this matters to you

OrbitDeck is MIT-licensed, which means you can fork it, change it and never tell anyone. That is a legitimate choice. The other choice is to send a change upstream so the next team does not repeat your work — and this repository has more gates around that than most, because it has more ways to silently ship something wrong.

This section is how to contribute without tripping those gates, and where to ask questions.

## What you need

- The repository at the version you are running.
- `CONTRIBUTING.md` for branching, verification and PR rules; `docs/installation.md` for setup.
- `docs/open-source-licenses.md` for the dependency licences you inherit.

## What is easy to contribute

**A scenario** in the YAML DSL, if it uses only the supported faults and passes the flight-test gate. Add it to `src/web/src/scenarios/library/` and confirm the loader accepts it.

**A channel** in `src/web/src/data/channelCatalog.ts`, with its extractor, if the engine already produces the value. That is the vendor-build path. Most customer channel work does not need it: a spacecraft profile under `public/profiles/` re-labels, re-ranges and re-limits the 32 shipped signals and declares unlimited dark channels, no rebuild of the registry required (`docs/g1-spacecraft-profile-spec.md`; copy `public/profiles/example-cubesat.yaml`).

**A documentation correction** — especially a fact this adoption programme got wrong. The whole guide is built on the premise that a claim without a citation is a bug.

## What needs more care

**A new fault** follows the contribution contract in `docs/g2-fault-contribution-spec.md` §3: a shared-vocabulary name, a registry entry in `src/web/src/scenarios/faultModels.ts`, an engine arm that reads at least one declared parameter, a rulebook-gated alarm, and a recovery command — each obligation enforced by `src/web/tests/unit/g2FaultContribution.test.ts` and `src/web/src/scenarios/faultModelsEffect.test.ts`, not by reviewer vigilance. If it should be usable in multiplayer, its library pack also joins the room-validation list.

**A new deployment topology** touches `docker-compose.yml`, `deploy/nginx.conf` and `docs/installation.md` together; the comments in those files explain why each choice was made.

**A new adoption section** is a markdown file plus a manifest entry, compiled by `node scripts/build-adoption.mjs` from `src/web` (the npm alias does not exist; see `docs/adoption-programme.md`). The generator fails on a missing body, an orphan body, or a bad slug.

## Step by step

1. **Read the gate before you write the change.** The loader excludes invalid scenarios rather than half-loading them; the vault snapshot has a digest gate; the adoption registry and its content must match exactly. Knowing the gate saves a review round-trip.

2. **Run the suites locally.** The web suite and the server suite both run under vitest, and the C++ harness runs under CTest. A change that breaks a determinism gate will be caught there.

3. **Describe the defect, not only the fix.** This repository's comments and tests are unusually explicit about *why* a piece of code exists; a pull request that says what broke and how you proved it fixed is much easier to accept.

4. **File an issue with the evidence.** A failing test, a loader diagnostic, a reproducible command — the same standard the fact sheets in this guide were held to.

5. **Ask before a large change.** A new fault taxonomy, a telemetry ingest path or a new deployment target is a design conversation first.

## Honest limits

**There is no support contract, no SLA and no paid support tier for the open repository.** An account tier exists for durable identity, an organisation roster and retained records, not for a support line. If you need a supported deployment, that is a commercial conversation; if you need the code to change, the issue tracker is the route.

**Nothing in this guide is a commitment from the maintainers.** It describes the platform as it is at the version you are reading, and the repository moves.

**The seven-fault limit is the single most common thing teams want changed**, and it is a shared-package change with test implications in both web and server. Expect it to take longer than a first contribution suggests. G2's `COMMS_LINK_LOSS` is the worked precedent: one engine arm, one recovery command, one registry entry, both sides of the vocabulary.

**The gates are strict on purpose and some of them will reject a change that looks correct.** The loader's allow-list, the digest gate on the vault snapshot, and the adoption registry/content parity check all exist because the failure mode they prevent — a silently wrong artifact — is worse than the error they produce.

## Worked example: your first contribution

You notice that a library scenario's summary describes the fault slightly inaccurately, and you have the source to prove it. The change is one line in a YAML file.

You edit `src/web/src/scenarios/library/01_ADCS-RW-001.yaml`, run `npm --prefix src/web test` to confirm the loader still accepts the pack and nothing pinned the old text, and open a pull request that quotes the source line you corrected against. That is a mergeable contribution in an afternoon — small, evidenced, and it leaves the library better for the next team. The same standard scales: the fact sheets behind this guide were reviewed the same way, claim by claim, against the files.