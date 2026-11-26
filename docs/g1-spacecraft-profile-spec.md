# G1 — Runtime-loaded spacecraft profile (design spike)

**Status:** spike 2026-11-25; **implemented** by commits `302d54f4` (compiler,
tests) and `d35ee11e` (boot-time loading, G1 complete end to end). The sections
below are the design record and remain normative for the profile format; §8's
"red by design" evidence is the historical spike state, not today's. The
compiler is `src/web/src/data/spacecraftProfile.ts`, the loader is
`src/web/src/data/profileLoader.ts`, the active-profile singleton is
`src/web/src/data/channelResolver.ts`, the shipped default is
`public/profiles/default.yaml` (pinned equivalent to `CHANNEL_CATALOG` by
`src/web/tests/unit/spacecraftProfileEquivalence.test.ts`), and
`public/profiles/example-cubesat.yaml` is the worked customer example pinned by
`src/web/tests/unit/exampleCubesatProfile.test.ts`.

**Owner:** platform division. **Branch:** originally `spike/g1-spacecraft-profile`.
**Source brief:** `docs/startup-strategy.md:103` (G1 row), `:217-219` (§9 action 3).

---

## 0. The constraint, stated precisely

Four files define what a "channel" is today, and none of them is data:

| Fact | Evidence |
|---|---|
| The plot definition is a compiled array of 35 objects. | `src/web/src/data/channelCatalog.ts:25-74` |
| The extractor is a JS arrow function reading `SatelliteState`, keyed by id in a compiled record. | `src/web/src/data/channelCatalog.ts:113-181`, type at `src/web/src/types/channels.ts:57` |
| Telemetered-ness is *presence in that record*, not a field. | `src/web/src/data/channelCatalog.ts:184-186` |
| Three channels are deliberately defined but dark, and a suite pins them dark. | `channelCatalog.ts:69-73`, `channelCatalog.ts:106-112`, `src/web/src/data/channelExtractorContract.test.ts:406-416` |

Consumers read the def list and resolve extractors in seven places; only two
files do the resolving, the rest resolve defs for titles/ranges:
`components/mcc/ConsoleLayout.tsx:29,84` and `:40,182`;
`components/mcc/panelSampling.ts:33,85,115`;
`state/trendRecorder.ts:36,109` (plus the per-sample read at `:222-223`);
`components/mcc/TrendRecorder.tsx:46,532,554,581,647`;
`components/3d/Satellite3DViewerR3F.tsx:15,442`;
`components/mcc/consolePositions.ts:67` (pure re-export).
`isTelemetered` has **no production call site** — only tests. That matters in
§4: the honesty rule is currently enforced by consumers testing
`extract === undefined`, not by calling the helper.

The fault set is likewise compiled, but its *vocabulary* is already
single-sourced from `src/shared/faultNames.ts:26` (`SUPPORTED_FAULT_TYPES`, four
entries at spike time; five after G2), and its per-fault parameter allow-list is
a compiled table at `src/web/src/scenarios/faultRouting.ts:115-141` (spike-time
lines; the live table is `:119-152`).

**What the builder sale needs (§4 falsifier 1, `startup-strategy.md:190-193`):**
a customer declares *their* channels without editing TypeScript. It does not
need new physics — see §3.

---

## 1. D1 — File format and runtime location

### Decision

**YAML, one file per spacecraft, fetched at boot from a same-origin URL under
`/profiles/`, with an optional per-account override fetched from the API.**

### Rationale, with the alternatives that were rejected

| Option | Verdict | Why |
|---|---|---|
| **YAML** | **Chosen** | `yaml` is already a direct dependency of the web bundle (`src/web/package.json` → `"yaml"`), so this adds **no dependency**, which the fleet rules forbid anyway (`FLEET_OPS.md:16`). It is what the scenario DSL already is: `src/web/src/scenarios/loader.ts:1` imports `parse` from `yaml`, called at `:443`; the library is `src/web/src/scenarios/library/*.yaml` loaded by glob at `scenarioLibrary.ts:10-15`. Comments are legal in YAML and a customer profile **needs** comments (unit tables, provenance of a limit). A build that offers YAML for scenarios and JSON for profiles makes a customer learn two formats. |
| JSON | Rejected | Machine-emittable, but no comments, and the builder-facing artefact here is hand-edited. If a tool needs to emit a profile it can emit YAML — it is a superset. |
| **Static file under `src/web/public/profiles/`** | **Chosen for the default and the pilot** | nginx serves the vite bundle from `/usr/share/nginx/html` (`deploy/nginx.conf:83-84`). Anything in `src/web/public/` lands in that root and is reachable at its own path. There is already a precedent for a same-origin non-bundle asset prefix with explicit cache and MIME policy: `location /models/` at `deploy/nginx.conf:137-159`, which fetches the ~10 MB ONNX detector. A profile is a few KiB of text and needs no special MIME. |
| API-server static | **Impossible by design** | The server serves no statics and says so in its own build file: `Dockerfile:4-9` — "`src/server/src/server.ts` does NOT serve static files … no `express.static`, no `res.sendFile`"; HTTP surface is exactly `/api/*`, `/socket.io/*`, `/metrics`, `/.well-known/jwks.json`. A confirmed negative grep over `src/server/src` for `express.static|sendFile|serveStatic` returned no matches. Adding statics to the server would be a topology change and is **out of scope for G1**. |
| Uploaded + stored per account | **Deferred to v2, not rejected** | This is the right end state for the commercial product (a builder edits their profile in a console, it follows their account like a named seat does). But it needs a store, an upload route, validation on the server, and a versioning story — each of which G1 does not need to answer the *format* question. The format decided here is transport-agnostic: the same `compileSpacecraftProfile` runs on a `fetch()` body whether that body came from `/profiles/acme.yaml` or `GET /api/profile`. |

### The nginx trap, named

`location / { try_files $uri $uri/ /index.html; }` (`deploy/nginx.conf:159-161`)
means a request for a **missing** `/profiles/acme.yaml` returns `index.html`
with **HTTP 200**, not a 404. A loader that checks `res.ok` will hand the HTML
document to the YAML parser and report a nonsense parse error instead of "no
such profile". The implementation MUST additionally verify the
`Content-Type` is not `text/html`, and must treat a 200-with-HTML as
`profile/not-found`. This is the single most likely way the first implementation
wave ships a confusing error.

### Where the file can actually live in this deployment

There are **no bind mounts for the web container** in `docker-compose.yml:83-101`
— only the TLS certificate mount is documented, and commented out. So "drop a
file in the container's html root" is not a supported runtime path today; the
profile must either be baked at image build (a `src/web/public/profiles/` file,
shipped with the build) or added as a compose volume in the implementation wave.
This is a real deployment decision the spec must not fudge: **baking is the v1
answer, a read-only volume mount is the pilot answer,** and per-account upload is
v2.

---

## 2. D2 — Schema for channel definitions, and the extractor problem

### The hard problem, stated honestly

`ChannelExtractor` is `(s: SatelliteState) => number | null`
(`src/web/src/types/channels.ts:57`). A JSON/YAML document **cannot carry a
JavaScript function**, and it must not: a profile that could name an arbitrary
expression evaluated against `SatelliteState` is a code-execution surface and an
untestable one. Note the extractors are not trivial field reads — the honest
ones encode domain decisions:

- `gnc-rate-x` length-guards a tuple because `?? null` would not
  (`channelCatalog.ts:131-134`);
- `eps-batt-t` reads cell **1 by declared id** with a fallback, because the
  positional read was a shipped defect (`channelCatalog.ts:151-156`, W66/W69 at
  `:83-101`);
- `sci-bay-temp` resolves a `ThermalNodeId`, because index 0 is the OBC
  (`channelCatalog.ts:175-180`).

An expression language rich enough to reproduce those three would be a
programming language with worse error messages.

### Decision: **(a) a small named-extractor registry the profile references**, with (c) as the honest fallback

- The profile's `extractor` field is a **string name**, not a function.
- The implementation exports a registry of the **32 shipped extractors**
  (`channelCatalog.ts:113-181` — 32 keys against 35 defs; the three-def gap is
  the deliberately dark SCIENCE payload) keyed by name. The natural naming is
  the existing channel id, which makes the default profile a near-mechanical
  re-serialisation of `CHANNEL_CATALOG`.
- An **absent** `extractor` key is legal and means NO DATA (§4).
- A **present but unresolvable** name is a hard, coded error (§2c below).

Why not (b), a restricted declarative expression (`field: attitude.rollDeg`,
`member: reactionWheels, id: 2, field: speedRpm`)? It is genuinely attractive —
it would let a builder add a wheel-5 speed channel with no vendor change — but
it re-opens the W66/W69 defect class in a *data* file, where the repo's existing
contract suite (`channelExtractorContract.test.ts`) cannot see it. It is the
right **v2** feature, scoped as a new extractor *kind* that compiles to a
function and is validated against the same identity discipline. It is not the v1
format.

### Limits of (a), stated so nobody discovers them in a pilot

1. **A customer's channel must map onto a shipped sensor.** They can re-label,
   re-range, re-limit and re-title any of the 32 shipped signals, and can
   declare any number of additional dark channels. They **cannot** add a
   thirty-third telemetered signal without a vendor build. This is exactly the
   §3 "definitions yes, new physics no" line, applied to channels.
2. **The registry name is not namespaced per-spacecraft.** Two profiles on one
   deployment share it; that is fine because it ships with the build, but a v2
   per-account profile must not be able to *add* names.
3. **Removing a channel from a profile does not remove its extractor** from the
   bundle — the registry is compiled. Tree-shaking one customer's unused
   extractor is not a G1 goal and would fight the single-bundle design.

### Schema (normative)

```yaml
schemaVersion: 1            # required, integer, exact match — else profile/unsupported-version
id: acme-cubesat-3u         # required, /^[a-z0-9][a-z0-9-]*$/
name: ACME 3U Bus           # required, non-empty
channels:                   # required, non-empty array
  - id: dd-roll             # required, unique across the profile
    title: ROLL ANGLE       # required, non-empty
    unit: deg               # required, may be "" (the catalog has two radio/boolean "" units: :36, :54)
    range: { min: -30, max: 30 }   # required, both finite, min < max
    limits:                 # optional; every key optional, as StripLimits allows
      warnLow: -15
      warnHigh: 15
      redlineLow: -25
      redlineHigh: 25
    nominalValue: 0         # optional, finite, within range
    extractor: gnc-roll     # optional NAME; absent = NO DATA; present+unresolved = error
```

Every field except `extractor` is exactly `ChannelDef` at
`src/web/src/types/channels.ts:40-50` plus `StripLimits` at `:22-27`. The
profile **adds one key** to the type's surface — `extractor: string` — and the
compiled result strips it into a separate extractor map so that a
`SpacecraftProfile.channels` entry is structurally a `ChannelDef`. That is what
makes it consumable at `ConsoleLayout.tsx:182` and `panelSampling.ts:115`
without touching them.

### §2c — Why an unknown name is an error while an absent one is not

This is the one place the honesty rule (`channelCatalog.ts:15-18`) is *not* the
whole answer, and the distinction is load-bearing:

| Declaration | Meaning | Behaviour |
|---|---|---|
| `extractor` key absent | "this channel is not on my telemetry map" | Legal. `isTelemetered()` false, `getChannel()` defined, strip renders NO DATA. This is how the customer declares a planned-but-not-yet-flown instrument, and it mirrors the three dark SCIENCE channels at `channelCatalog.ts:69-73,106-112`. |
| `extractor: gnc-rlo` (typo) | "this channel IS telemetered, via a name that does not exist" | **Hard error** `profile/unknown-extractor`, naming the channel and the name. A typo that silently degrades to NO DATA is the worst outcome: the customer believes the channel is live and reads a permanently blank strip as a telemetry outage. |
| `extractor: ""` | ambiguous — is this absent or a typo? | **Hard error.** Treated as a typo; absence has a syntax (omit the key). |

The same logic gives `profile/duplicate-id` (`getChannel` is a first-match
`find` at `channelCatalog.ts:77-79`, so a duplicate silently hides the second
def), `profile/bad-range` (the strip derives its y-axis from `range`; `min >=
max` renders an empty plot with no error), `profile/bad-limits` (a `warnHigh`
beyond `redlineHigh` inverts the amber/red derivation described at
`types/channels.ts:20-21`), and `profile/unsupported-version` (a v2 document
must not be half-applied by a v1 build).

All five codes are pinned by the spike test, so the first implementation cannot
quietly choose a different shape.

---

## 3. D3 — How the fault set is declared

### Decision

**A profile selects a subset of the supported faults and supplies, at
most, a default `intensity` per fault. It does not define physics.**

> **Post-spike update (G2, commits `78ee0669`, `71b31a38`, `d601c778`):** the
> supported set is now **five** — `COMMS_LINK_LOSS` was contributed end to end,
> with recovery command `COMMS_REACQUIRE_SIGNAL` and two live parameters
> (`drop_rate_db_per_sec`, `link_down_to_db`). The design decision below is
> unchanged: `faults.enabled` names must be a subset of `SUPPORTED_FAULT_TYPES`
> at `src/shared/faultNames.ts:26-32`, whatever its length, and the
> parameter allow-list is `SUPPORTED_FAULT_PARAMETERS` at
> `src/web/src/scenarios/faultRouting.ts:119-152`. Where the rationale below
> says "four faults" or "17 keys", read it as the spike-time count; the live
> numbers are five faults and 19 keys, six of them read by the engine.

### Rationale

The faults are engine-implemented arms inside `physicsEngine.ts`, reached
through `resolveScenarioFault` in `src/web/src/scenarios/faultRouting.ts`. The
vocabulary is already single-sourced from `src/shared/faultNames.ts:26-32`
(`SUPPORTED_FAULT_TYPES`), and each fault's parameter allow-list is the compiled
table at `faultRouting.ts:119-152` (four faults and 17 keys at spike time; five
faults and 19 keys after G2). `startup-strategy.md:104`
records the spike-time limit: 13 of those 17 keys were inert — the engine hardcoded
values instead of reading them. **A profile therefore cannot "declare" a fault's
behaviour even for the supported faults**; it can only choose which of them its
spacecraft admits.

So the profile block is a *selection*, not a *definition*:

```yaml
faults:                       # optional; absent = all supported faults (today's behaviour)
  enabled:                    # must be a subset of SUPPORTED_FAULT_TYPES
    - RW2_BEARING_DEGRADATION
    - STAR_TRACKER_LOCK_LOSS
  defaults:                   # optional per-fault intensity, clamped by faultRouting.ts:41-45
    RW2_BEARING_DEGRADATION: 1.5
```

`enabled` names must be validated against `SUPPORTED_FAULT_TYPES` at load time;
an unknown fault name is `profile/unknown-fault` (same reasoning as
`profile/unknown-extractor` — a typo must not silently disable a fault the
instructor will rely on in a rehearsal). This reuses the existing
`normalizeFaultType` alias machinery at `faultRouting.ts:15` rather than
inventing a second matcher.

**Explicitly out of scope (at spike time):** new fault models. That was G2
(`startup-strategy.md:104`), and its fix shape is a contribution path plus a
contract test, not a config key — G2 has since shipped `COMMS_LINK_LOSS` that
way. The spec must not create the impression a
builder can declare a fault by editing YAML — they cannot, and
`docs/pricing.md` §9's rule about not promising what is not built applies.

This block is **not pinned by the spike test** — the format is a policy decision
for the commander; only the channel half is executable today.

---

## 4. D4 — Interaction with the honesty rule

The rule as written (`channelCatalog.ts:15-18`): *"an id with NO extractor is
deliberately untelemetered … Console strips must render an honest NO DATA stub
for those, never a fabricated trace. `isTelemetered()` encodes that contract."*

The profile preserves it in three places and adds one sharpening:

1. **Absence stays meaningful.** `extractor` omitted ⇒ no entry in the compiled
   extractor map ⇒ identical to today's three dark SCIENCE channels. The
   spike test asserts both halves: `isTelemetered('dd-obc-temp') === false`
   **and** `getChannel('dd-obc-temp')` is defined.
2. **The renderer's existing guard is unchanged.** Consumers drop a sample when
   `v !== null && Number.isFinite(v)` fails (`ConsoleLayout.tsx:89`,
   `panelSampling.ts:90`). The profile supplies only the extractor function; the
   filter stays where it is.
3. **An empty extractor source cannot fabricate.** The registry returns
   *existing* functions, so a profile cannot introduce a return `0` lie.
   The `null`-never-`undefined` contract (`types/channels.ts:53-56`) is inherited
   from the 32 shipped extractors, which are already pinned by
   `channelExtractorContract.test.ts:251-315`.
4. **Sharpening: a typo is not a policy** (§2c). The rule's spirit is "absence
   is declared, not accidental". A name that does not resolve is an accident,
   so it is an error, not silence.

One residual risk to state: because `isTelemetered` has **no production call
site** (only tests), the honesty rule on the shipped console is enforced by
consumers reading the extractor map directly. A profile implementation that
introduces a *second* map must not create a second source of truth. The
implementation should compile to the **existing** `CHANNEL_EXTRACTORS` shape and
export `isTelemetered` computed from it — otherwise the two-map drift hazard
that the module header (`channelCatalog.ts:1-19`) exists to prevent returns.

---

## 5. D5 — Rollout

### Decision

**Default profile = the current bundled catalog, byte-for-byte equivalent, and
a build-time flag is NOT used. The profile is additive: the console asks the
loader for a catalog; with no profile configured the loader returns the
compiled one.**

### Rationale

- **No flag infrastructure exists to piggyback on.** There is no flags module
  and no `localStorage` gate beyond per-feature keys (`orbitdeck.wmMode` at
  `MccWorkspace.tsx:88`, `orbitdeck.quality` at `App.tsx:156`). The only
  build-time toggles are `import.meta.env.VITE_*` reads at
  `campaignOrchestrator.ts:284` and `twinTransport.ts:917`, and a
  `import.meta.env.DEV` branch at `WindowManagerShell.tsx:894`. Inventing a flag
  system for G1 would be a second product decision bundled into a config change.
- **The safe default is structural, not a flag.** A loader that returns
  `CHANNEL_CATALOG` when no profile is present cannot "break the demo" by
  misconfiguration — there is nothing to misconfigure. That is stronger than a
  flag defaulting to off, because a flag has a code path that runs.
- **Selection is a URL/param, resolved in one place.** v1: a `?profile=` query
  param or a build-time `VITE_SPACECRAFT_PROFILE` naming a file under
  `/profiles/`. If it fails to load, the console **falls back to the bundled
  catalog and surfaces a visible diagnostic** — never a blank console. The
  fallback with a warning is the same pattern the scenario loader already uses
  (`scenarioLibrary.ts:22-25` warns on compile failures rather than failing
  boot).
- **Nothing in v1 changes `channelCatalog.ts`.** The loader is a new module; the
  compiled catalog stays the default and the oracle. A profile that reproduces
  `CHANNEL_CATALOG` exactly is the acceptance test for the implementation wave.

A feature flag becomes appropriate at v2, when a *server-stored* profile can be
rolled out to one account. Not before, and not for the format question.

---

## 6. What this spike deliberately did not decide

| Open question | Why it is open | Who closes it |
|---|---|---|
| Per-account profile storage, upload route, validation-on-server | Needs a store + auth; G5 (durable store, `startup-strategy.md:107`) is adjacent and also unbuilt | commander, after a pilot |
| Declarative field-path extraction (option b) | Real feature, re-opens W66/W69 in data files; needs its own contract suite | v2 spec |
| Fault parameter *effectiveness* (the 13 inert keys) | That is G2, not config | G2 wave |
| Whether the profile also drives `spacecraftModel` metadata | The twin's model card is `SatelliteState.spacecraftModel` (`types/satellite.ts:183`); conflating it with channel config widens the blast radius | implementation wave, optionally |
| e2e coverage of a loaded profile | No browser assertion exists yet | first implementation wave (Playwright) |

---

## 7. The first implementation wave, ordered

1. Write `src/web/src/data/spacecraftProfile.ts` with the API the spike test
   already calls: `compileSpacecraftProfile(raw: unknown) → { profile:
   SpacecraftProfile | null, problems: ProfileProblem[] }`, where
   `ProfileProblem = { code, message, channelId? }` and
   `SpacecraftProfile` exposes `id`, `name`, `schemaVersion`, `channels:
   readonly ChannelDef[]`, `getChannel(id)`, `isTelemetered(id)`,
   `getExtractor(id)`. Compile to the **existing** `ChannelExtractor` map shape;
   do not introduce a parallel one.
2. Make `g1SpacecraftProfile.test.ts` green without weakening a case — the six
   validation codes are the spec.
3. Add the **default profile fixture** (`src/web/public/profiles/default.yaml`)
   that reproduces the 35 bundled defs, plus a test asserting the compiled
   default is structurally equal to `CHANNEL_CATALOG` and that its telemetered
   set equals `Object.keys(CHANNEL_EXTRACTORS)`. This is the no-regression proof.
4. Wire a single resolution point that both `ConsoleLayout.tsx` and
   `panelSampling.ts` read from — the two files that resolve extractors — so a
   profile cannot be plottable in one surface and dead in the other (the drift
   hazard `consolePositions.ts:67` and the module header exist to prevent).
5. Fetch at boot with the `Content-Type: text/html` → `profile/not-found` guard
   from §1, and fall back to the bundled catalog with a visible diagnostic.
6. Only after that: the `faults.enabled` block (§3), and last the
   `VITE_SPACECRAFT_PROFILE` / `?profile=` selector.

Item 3 is the gate that matters. If the default profile is not provably
equivalent to today's catalog, the rest is a rewrite of the console's data
layer disguised as a feature.

---

## 8. Evidence and the gate consequence

The spike's own test output, captured on branch `spike/g1-spacecraft-profile`
with `cd src/web && npx vitest run tests/unit/g1SpacecraftProfile.test.ts`:

```
 FAIL  tests/unit/g1SpacecraftProfile.test.ts [ tests/unit/g1SpacecraftProfile.test.ts ]
Error: Failed to resolve import "../src/data/spacecraftProfile" from "tests/unit/g1SpacecraftProfile.test.ts". Does the file exist?
  Plugin: vite:import-analysis
  File: D:/OrbitDeck/src/web/tests/unit/g1SpacecraftProfile.test.ts:46:7

 Test Files  1 failed (1)
      Tests  no tests
EXIT=1
```

**This is the intended state.** It is a module-not-found, not an assertion
failure, which is the proof the design has a concrete target rather than a
prose wish. Consequence for the commander: the web `vitest` gate is **red on
this branch by construction** and must not be treated as a regression. Merge
options, in order of preference:

1. Land this branch's two files together with the first implementation wave,
   so the suite goes green in the same commit.
2. Land the spec now and move `g1SpacecraftProfile.test.ts` to
   `docs/g1/` as a reference until the implementation starts (the spec already
   contains the contract in prose).
3. Land both and accept a known-red suite for one wave, recorded in
   `GRAND_FLEET.md` — least preferred; a red suite trains people to ignore red.

**Verified during this spike** (each read, not inferred): the 35-def / 32-extractor
counts (`channelCatalog.ts:25-74` vs `:113-181`, counted programmatically); the
server-serves-no-statics claim (`Dockerfile:4-9` plus a negative grep over
`src/server/src`); the nginx SPA-fallback trap (`deploy/nginx.conf:159-161`);
`yaml` as an existing web dependency (`src/web/package.json`); the spike-time
fault vocabulary (`src/shared/faultNames.ts:26-33`; now five entries); and the absence of any feature-flag
module (only per-feature `localStorage` keys at `MccWorkspace.tsx:88`,
`App.tsx:156` and `VITE_*` build-time reads at `campaignOrchestrator.ts:284`,
`twinTransport.ts:917`).

**One stale citation found in the tree while checking, not mine to fix:**
`channelExtractorContract.test.ts:17-20` quotes the consumer guard as
`ConsoleLayout.tsx:86` / `panelSampling.ts:75`; the live lines are `:89` and
`:90`. This spec cites the live lines.
