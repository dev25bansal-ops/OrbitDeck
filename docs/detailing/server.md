# Server, realtime & persistence — deep audit (2026-12-09)

Branch `spike/g2-fault-contribution` at commit `99d59f76`. **Read-only audit**: no product
code changed, no test weakened, no dependency added. Nothing committed or pushed; the
checkout's ~184 uncommitted user files were not touched.

Scope: `src/server/` — Express routes (`src/server/src/server.ts` and `src/server/src/routes/`),
Socket.IO wiring (`io.use`, `io.on('connection')`, every `socket.on`), the telemetry proxy
(`src/server/src/routes/telemetry.ts`, `src/server/src/streams/`), journal/persistence
(`src/server/src/persistence.ts`, `src/server/src/aarIndex.ts`, `src/server/src/rooms/sessionStore.ts`),
the commercial surface (`src/server/src/commercial/`, `src/server/src/routes/commercial.ts`),
rate limiting (`rateLimiter.ts` / `rateLimiting.ts`), and the server suites in `src/server/tests/`.
The web half of the wire contract (`src/web/src/services/socketService.ts`,
`liveTelemetryService.ts`, `apiAuth.ts`, `aarPersist.ts`, `scenarioPackService.ts`,
`commercialService.ts`, `federatedLearningService.ts`) was read read-only to check agreement.

Every finding below carries a concrete failure scenario and an exact working-tree `file:line`.
The full fleet output (all slices, including items deliberately not promoted here) is in the
shared notes file `server-fleet-findings-2026-12-08.md`.

## Gate evidence (run, not fixed)

| Gate | Command (from `src/server`) | Result |
|---|---|---|
| TypeScript build | `npm run build` (`tsc`) | **Exit 0.** No diagnostics. |
| Server suite, THREADS pool | `npx vitest run --pool=threads --maxWorkers=1` | **Exit 1 — environment abort, not assertions.** 101/102 files, 970/974 tests passed (`1 skipped`). The 3 failures are all `tests/prodTestSurface.test.ts`: its `execFileSync` subprocess dies inside Node startup with `Assertion failed: ncrypto::CSPRNG(nullptr, 0)` (native stack at `node::InitializeOncePerProcess`). This is the OS entropy/commit path failing under low free RAM (free physical memory measured **1.2 GB** during the run), not a product defect. |
| Server suite, FORKS pool (the repo's pinned config) | `npx vitest run --no-file-parallelism` | **Exit 0.** 102 files passed; 973 tests passed, 1 skipped, 0 failed. The same `prodTestSurface` suite passes 4/4 in this pool (isolated re-run: 9.14 s). |

Logs: `C:\Users\dev25\AppData\Local\Claude-3p\side-session-notes\local_c70ce11c-9b86-4905-b180-60e51fc80040\server-gate-2026-12-08-tsc.log`,
`server-gate-2026-12-08-vitest.log` (threads), `server-gate-2026-12-09-vitest-forks.log` (forks).

**Machine-constraint correction (evidence-backed):** `docs/detailing/STATUS.md` says "vitest:
always `--pool=threads --maxWorkers=1` (fork pool hangs on low free RAM)". For this suite the
inverse was observed: `src/server/vitest.config.ts:17-18` pins `pool: 'forks'` +
`fileParallelism: false`, and the full 102-file suite ran cleanly under it, while the threads
pool loses only the subprocess-spawning `prodTestSurface` suite to the memory pressure. The
threads rule is right for the web tree; the server tree's own pinned config is the reliable gate.

The default suite does **not** collect coverage; the coverage floors (lines 80 / branches 72 /
functions 73 / statements 78, `src/server/vitest.config.ts:30-49`) enforce only under
`npm run test:coverage`, which this audit did not run.

## Findings

Severity: **P1** = wrong behavior reachable through normal product use with a real
operational cost; **P2** = edge/boundary path, small resource cost, latent defect, or false
documentation claim. No P0 was found: no unauthenticated arbitrary write, no persistent-state
corruption, no cross-tenant read in default deployment.

### S-1 (P1) — A capacity/eviction burst silently detaches every live seat in a room

- **Where:** `src/server/src/server.ts:896-910` (`gcSocketRoomMap`), reached from
  `server.ts:3832-3838` (`join_room` CAPACITY path).
- **Mechanism:** `gcSocketRoomMap` evicts **insertion-order-oldest** entries, but exits as
  soon as `socketRoomMap.size <= SOCKET_ROOM_MAP_CAP`, so it stops at exactly 1000 bindings.
  A `join_room` at a full map then evicts `size − cap` bindings. `socketRoomMap` is the
  authoritative seat binding ([`server.ts:1347-1349`](src/server/src/server.ts:1347)) and
  recall/leave only removes bindings for **live** sockets, so `isSocketSeatedInRoom`
  returns false for every still-connected member whose binding was evicted.
- **Failure scenario:** 1 000 live seat bindings across rooms; a 1 001st join arrives (or an
  attacker open-connects to grow the map). One binding is evicted — say a seated trainee.
  That trainee's next `inject_anomaly`/`telecommand_uplink`/`host_state` gets
  `NOT_IN_ROOM` ([`server.ts:3940`](src/server/src/server.ts:3940)) even though it is still
  seated and still receiving the room's broadcasts; `host_release` also refuses
  ([`server.ts:4262`](src/server/src/server.ts:4262)). A `liveSockets` guard
  ([`server.ts:894-895`](src/server/src/server.ts:894)) prevents evicting live ids, but it is
  never passed on the `join_room` path: only `gcSocketRoomMap(io.sockets.sockets)`
  (`server.ts:3834`) is, and the map is *at* cap, so the loop has nothing to delete and the
  join is refused with `CAPACITY` — the *seated* live sockets are untouched there. The
  residual defect is the reverse: **orphaned seated clients older than the eviction stop**
  keep their session seat but lose their `socketRoomMap` binding, and no path re-binds them
  except a fresh `join_room` (which a client does on `connect`, not on CAPACITY refusal).
- **Coverage:** no test (`Grep CAPACITY` in `tests/` → no matches; coverage map row 2/4).

### S-2 (P2) — Restored (post-shutdown) rooms keep dead socket ids and block seats until the next full broadcast

- **Where:** `src/server/src/server.ts:4535-4565` (`restoreSessionCheckpoint`) restores
  serialized sessions verbatim, including `traineeSocketIds` / `instructorSocketId` /
  `hostSocketId` that belonged to sockets destroyed by the restart.
- **Failure scenario:** an operator restarts the gateway mid-mission with one instructor and
  three trainees seated. On reboot the room is restored "occupied": a new trainee's
  `join_room` still sees `session.instructorSocketId` set (the dead id) and passes
  `NO_INSTRUCTOR` → they join; a *second* would hit `ROOM_FULL` only after 16 dead ids.
  A joining instructor sees `ROOM_HAS_INSTRUCTOR` and is refused until the creator
  reconnects. `canJoinRoom` is the only gate and nobody sanitizes seat lists at boot.
  There is no identity check on the restored socket ids (`io.sockets.sockets.get(...)` is
  only done at `telecommand`/`host_state`, which then answers `NO_HOST`/`HOST_TAKEN`).
  The next successful join broadcasts the stale lists ([`server.ts:3911`](src/server/src/server.ts:3911))
  and a legitimately reconnecting client overwrites its own old id — so the room self-heals
  on the first join, but a room with no live client never broadcasts and every subsequent
  join is refused. Restored seat lists also count toward the `MAX_TRAINEES` cap.
- **Coverage:** `w59CheckpointRestore.test.ts` proves a room round-trips; it does not assert
  that the restored seat lists are pruned or that admission works against them. Coverage
  map: no test.

### S-3 (P2) — `RedisSessionStore.delete()` does not arm the delete/hydrate generation guard it documents

- **Where:** `src/server/src/rooms/sessionStore.ts:492-514` (`delete`), guard at
  `sessionStore.ts:239-249` and `:330-338`, bump only at `:450` (`set`).
- **Mechanism:** the comment at `:239-247` states "`set()`/`delete()` bump the counter;
  `hydrate()` captures it before the Redis read and discards the result if it moved." In
  fact only `set()` calls `bumpGeneration`; `delete()` removes the local mem/TTL entry and
  fires the Redis `DEL` but leaves `generations` untouched. A `hydrate()` already awaiting
  the Redis `GET` therefore passes the generation check and can `mem.set` the just-deleted
  room back inside the 15 s read window (it only learns about the delete if its GET
  happens to return `null` after the DEL lands).
- **Failure scenario:** instance A `delete`Session(R) (e.g. empty-room GC) while a
  concurrent `activeSessions.get(R)`/`has(R)` from a second request has a hydrate in flight;
  the GET races the DEL and wins → room R reappears in `mem` with a 15 s TTL.
  `has(R)` then returns true, a `POST /api/rooms` with the same id gets 409, and the GC'd
  room's seats/journal resurface for up to 15 s. Self-healing on TTL expiry, hence P2, but
  the guard's stated invariant ("rejects a deleted room") is false.
- **Coverage:** `redisReadThrough.test.ts:144-152` tests only the **sequential**
  delete-then-hydrate order, where the DEL has already landed; the in-flight race is
  untested.

### S-4 (P2) — The client checkpoint API targets server routes that do not exist

- **Where:** `src/web/src/services/socketService.ts:867-910` (`saveCheckpoint`,
  `restoreCheckpoint`) `fetch('/api/checkpoints/:roomId/save' | '/latest')`.
- **Evidence:** no `/api/checkpoints` route exists anywhere in `src/server` (the only
  checkpoint surface is `saveSessionCheckpoint`/`loadSessionCheckpoint` in
  `persistence.ts:888-964`, wired at `server.ts:4610` and `:4537` — shutdown/boot only).
  Both client functions are exported and unit-tested against mocked fetch
  (`socketService.test.ts:742-772`) but called by **no** UI component (`Grep` for
  `saveCheckpoint|restoreCheckpoint` across `src/web` → only the service, its test, and
  sim-local checkpoints). S4-style "instructor saves a checkpoint" is therefore a dangling
  contract: any future caller gets `404 {error:'Not found'}` from the JSON 404 handler
  ([`server.ts:4451`](src/server/src/server.ts:4451)) and a thrown "Failed to save
  checkpoint".
- **Coverage:** client unit test covers only the mocked path; no server test could exist.

### S-5 (P2) — Misleading webhook tests: a "DOCUMENTS A BUG" suite asserts a defect the real gateway does not have

- **Where:** `src/server/tests/commercialRoutes.test.ts:576-607` plus the default
  `buildApp` at `:127-138`, which mounts only the global `express.json` (and optional raw
  parser) and claims to mirror production.
- **Evidence:** the real server mounts `express.raw` for the webhook **before** the global
  JSON parser (`server.ts:305-314`), and `g4NamedTraineeSeats.test.ts:235-262` drives the
  **live gateway** with a correctly signed webhook and asserts `200 applied: true planId:
  'pro'`. The HMAC-over-raw-bytes path therefore works. But `commercialRoutes.test.ts:576`
  is named "DOCUMENTS A BUG: under the production wiring a correctly signed event is
  rejected", its `buildApp` default omits the pre-parser raw mount that `server.ts` has, and
  its stale comment cites line numbers (`server.ts:237/4218`) that no longer correspond.
  Anyone reading the suite concludes billing HMAC is broken in production; it is not.
  The actual gap the suite leaves is that **no test asserts the global-json-first ordering
  absence** — i.e. a future refactor that drops the `server.ts:313` mount would only be
  caught by the e2e suite in `g4`.
- **Severity rationale:** false documentation in tests, not a product defect; hence P2.

### S-6 (P2) — `error` middleware returns with `headersSent` without ending the response

- **Where:** `src/server/src/server.ts:4454-4486` (error handler; `if (res.headersSent) return;`
  at `:4484`).
- **Mechanism:** when a response has already begun (the SSE route `POST /api/ai/saraswati`
  writes `200 text/event-stream` at [`server.ts:1951`](src/server/src/server.ts:1951), then a
  later synchronous throw — e.g. `res.write` on a closed pipe or a large
  `stateSnapshot` stringify — is caught by Express and routed here). Returning at
  `:4484` without `res.end()`/`res.destroy()` leaves the connection open; the client waits
  for a terminator that never arrives. Express normally warns "Cannot set headers after they
  are sent" and relies on the default handler to destroy the socket; this custom handler
  skips that.
- **Failure scenario:** a client POSTs `/api/ai/saraswati` with `Accept: text/event-stream`
  and a large `stateSnapshot`; the SSE head is sent, the handler's async body then rejects
  (or throws) at the `await new Promise(setTimeout,150)`/`send`, reaching the error handler
  post-headers — the connection hangs until the client's own deadline.
- **Coverage:** none; the saraswati happy path is tested, the post-header failure path is not.

### S-7 (P2) — One shutdown checkpoint file is shared by every instance and room set

- **Where:** `src/server/src/persistence.ts:921-941` (`session-checkpoint.json` single
  path), written by `server.ts:4606-4620`.
- **Failure scenario:** in the documented multi-instance topology (Redis adapter; two
  gateway processes, `RECONCILED` sticky sessions), each instance writes the same
  `<data>/session-checkpoint.json` at shutdown. The last writer wins; the file also contains
  a **whole-store** snapshot from that instance only, so a restart of both instances
  restores one instance's rooms and silently loses the other's. With no `nodeId`/instance
  key anywhere in the checkpoint (`Grep instanceId|nodeId|hostname` → no matches in
  `server.ts`), nothing can merge the two. `server.ts:4579-4589` then loads that file at
  boot regardless of which rooms this instance actually owned (rooms are returned
  indiscriminately; the session store is keyed only by `roomId`).
- **Coverage:** `w56FailoverCheckpoint.test.ts`/`shutdownCheckpoint.test.ts` cover the
  single-node happy path only.

### S-8 (P2) — Verification gap: several security-relevant realtime branches have no test

Documented by the coverage map; not individually re-verified as bugs, but load-bearing
because these are the branches a regression would pass through silently:

- revoked-`jti` on the **socket handshake** (`server.ts:3766`) — only HTTP-revocation tested;
- `socketRoomMap` CAPACITY/GC (`server.ts:3832`) — no test;
- `host_release` by a **non-holder** (`server.ts:4271`) — no test that it is a silent no-op;
- archived-journal **403 for an outsider** (`server.ts:3107`) — only creator success tested;
- journal `before`+`offset` mutual exclusion (`server.ts:3119`) and `GET /api/aar`
  `limit→100` clamp (`server.ts:3291`) — untested boundaries;
- `disconnect` after a 24 h sweep already unbound the socket (`server.ts:4308`) — untested.

`connectionStateRecovery` (`server.ts:1153`) is configured but no client uses it
(`reconnection` is not set by the first-party `socketService`, which instead replays
`join_room` on `connect`, `socketService.ts:371-384`); the recovery protocol path is
therefore dead in practice — not a defect, but misconfigured surface area worth deleting
or documenting.

### S-9 (P1) — OPS-SAT replay labels every nominal frame "ANOMALOUS"

- **Where:** server `src/server/src/routes/telemetry.ts:157,210` (rows are
  `Record<string, string>` — every CSV cell ships as a string); client
  `src/web/src/services/liveTelemetryService.ts:9-17` (`interface OpssatFrame { anomaly: number }`),
  `:463` (`isAnomaly: Boolean(frame.anomaly)`); display
  `src/web/src/components/live/RealDataStreamingModal.tsx:239` (`ANOMALOUS (1)` / `Nominal (0)`).
- **Mechanism:** the real dataset's `anomaly` column contains the strings `"0"` and `"1"`
  (counted from `datasets/raw/opssat_ad_full/dataset.csv`: 1 689 nominal rows, 434 anomalous).
  The client type-casts the row to `OpssatFrame` without coercion, then `Boolean("0")` is
  `true`, so **every** frame — including the 79.6 % that are nominal — renders as
  `ANOMALOUS (1)`. `value` is correctly coerced elsewhere via `readChannelValue`
  (`liveTelemetryService.ts:453`), which is what makes the missing coercion on `anomaly`
  the trap.
- **Failure scenario:** open the live OPS-SAT replay modal; the "Anomaly Label" reads
  `ANOMALOUS (1)` in critical colour continuously, so the operator can never distinguish a
  labelled anomaly from normal data — the ground-truth label the panel exists to show is
  constant.
- **Coverage:** web fixtures stub numeric `anomaly: 0` (`liveTelemetryService.outage.test.ts:142,172`)
  so the string path is never exercised; no server test asserts the replay row value types.

### S-10 (P1) — Scenario-pack publish/delete from the authoring UI is sent with a trainee token and always 403s

- **Where:** client `src/web/src/services/scenarioPackService.ts:49` (`authedFetch` →
  `getApiToken()`), used by publish `:191-194` and delete `:234`; `getApiToken` mints
  `{ role: 'trainee' }` (`src/web/src/services/apiAuth.ts:85`). Server gates are
  instructor-only: `server.ts:3595-3596` (publish) and `:3665-3666` (delete).
- **Failure scenario:** an instructor opens the authoring modal
  (`src/web/src/components/scenarios/ScenarioAuthoringModal.tsx:302` calls
  `publishScenarioPack`) and clicks Save — the request carries a trainee token, the server
  answers `403 "Only instructors may publish scenario packs"`, and the pack is never
  persisted. Delete is worse: the 403 is surfaced as
  `'Not permitted to delete this pack (owner check)'` (`scenarioPackService.ts:258-259`),
  mis-attributing a role failure to ownership. The correctly-roled instructor seat token
  already exists (`getRoomScopedApiToken`, `socketService.ts:697-704`) but this service
  never imports it, and the `clearApiToken`-on-401 retry re-mints another trainee token.
- **Coverage:** the web unit test mocks the token (`scenarioPackService.test.ts:11`
  `getApiToken: vi.fn().mockResolvedValue('test-jwt-token')`), pinning only header presence;
  the server test pins the 403 for a trainee (`scenarioPacks.test.ts:152-158`) but no test
  joins the two halves.

### S-11 (P1) — Provider billing events are applied in arrival order; `occurredAt` is parsed then ignored

- **Where:** `src/server/src/commercial/billing.ts:229,240` (parses `occurredAt`), apply
  path `:449-505` (no ordering check); transition rules
  `src/server/src/commercial/accounts.ts:601-604` (`cancelled: ['cancelled','active']`),
  `:624-628` (reactivation allowed when the event carries `expiresAt`).
- **Failure scenario:** `t1` provider emits `invoice.paid` (evt-1, `expiresAt` next year);
  `t2` customer cancels → `subscription.cancelled` applied, account `cancelled`; `t3` evt-1
  is delivered late (provider retry / out-of-order queue). `hasApplied(evt-1)` is false, and
  the `cancelled→active` transition is permitted because evt-1 carries `expiresAt` — the
  **cancelled account reactivates with a paid plan** from a stale event. Mirror case: a
  delayed `subscription.plan_changed` silently overwrites a newer plan.
- **Coverage:** none. Grep `occurredAt` in `tests/` → 0 matches; `commercialRoutes.test.ts`
  covers only sequential happy paths, replay and bad signature.

### S-12 (P1) — The mission journal has no per-route read budget and re-verifies the whole chain on every request

- **Where:** `src/server/src/server.ts:3099-3186` (`GET /api/rooms/:roomId/journal`);
  chain verification at `:3150` (`verifyJournalChain` over `journal.events` + `journal.mirrors`);
  implementation `src/shared/missionJournal.ts:342-400` hashes every entry with an `await`
  per entry (`sha256Hex` → WebCrypto `subtle.digest`, `:100-108`). The global limiter
  (`rateLimiting.ts:47-54`, 120/min/IP) is the only bound; unlike `GET /api/aar`, which
  has a per-operator read budget (`aarReadRateLimiter`, `server.ts:3287`), this route has
  none.
- **Failure scenario:** any seated operator (including a free anonymous trainee token)
  repeats the read at the global budget. Each call is O(journal) hashing with an async
  digest per entry — at the byte ceiling (`MAX_JOURNAL_TOTAL_BYTES` 8 MiB,
  `server.ts:418`) a room's journal can hold ~10 000 events + 7 200 mirror samples, i.e.
  ~17 000 WebCrypto round-trips per request. The route's stated contract ("a malformed
  request never costs an RSA op", `server.ts:3111-3112`) already cares about this cost
  class, but nothing raises the parameter check into a per-operator budget.
- **Coverage:** `journalPagination.test.ts` pins paging semantics; no test asserts a read
  budget or measures verification cost.

### S-13 (P1) — A `getAar`-triggered backfill can arm the index "verified" proof with an empty index (and a zero-record owner can arm it via `listAars`)

- **Where:** `src/server/src/persistence.ts:466-482` (`ensureIndexPopulated`) calls
  `clearBackfillNeeded` (→ `setIndexVerified`, `:454-456`) after `backfillAarIndex` even
  when it returns `n === 0` (`aarIndex.ts:373-376` error rollback, or `:366-367` id-less
  records skipped); the verified branch (`persistence.ts:342-362`) then serves
  `pageIndexedAars` with `total: 0`. `getAar` is the unguarded caller: `persistence.ts:406-408`
  awaits `ensureIndexPopulated()` and returns the index result without any count check,
  whereas `listAars` rescues the same failure **only when the requesting owner has a nonzero
  count** — its post-scan proof (`:386-390`) compares `indexedAarCount() === total`, and a
  `total > 0` withdraws the proof again. For an owner with zero records (`total === 0`) the
  comparison also holds with an empty index, so the proof survives into this process.
- **Failure scenario:** an upgraded deployment has records in `aar.jsonl` and an empty index.
  A `GET /api/aar/:id` verify triggers the backfill; a transient SQLite failure rolls it
  back → `n = 0` → the proof is set anyway. The verified branch then serves `total: 0`
  (and `getAar` resolves `undefined`) even though the file is intact, until the next append
  withdraws the proof (`withdrawIndexVerified`) or the process restarts. A read-only
  review board sees an empty store.
- **Coverage:** `f3Regression.test.ts` pre-seeds a **partial** index (count=1) which skips
  `ensureIndexPopulated` entirely; no test drives a zero-row backfill or a zero-record
  owner list.

### S-14 (P1) — The ESA-ADB catalog route hangs forever on a shape-drifted manifest

- **Where:** `src/server/src/routes/telemetry.ts:1011-1013` dereferences
  `manifest.converted.length` / `.reduce` inside an `async` handler with **no** try/catch;
  `loadEsaAdbManifest` (`:436-455`) validates only that the file parses as JSON, not its
  shape. The sibling `:channel` route has the catch this route lacks (`:1042-1050`), and
  Express 4 does not forward async rejections.
- **Failure scenario:** `manifest.json` is valid JSON but `converted` is missing or not an
  array (an interrupted conversion run). `manifest.converted.length` throws a `TypeError`
  inside the async handler → the promise rejects with no route handler → no response is ever
  sent and the client hangs until its own 8 s client-side timeout, holding the socket.
- **Coverage:** no test hits `/api/telemetry/esaadb/catalog` (grep `esaadb/catalog` in
  `src/server/tests` → 0).

### S-15 (P1) — The ESA-ADB byte index never revalidates file identity, so a dataset replacement serves stale offsets until restart

- **Where:** `src/server/src/routes/telemetry.ts:565-577` (`getEsaAdbIndex` returns the
  cached entry on a name-keyed hit with no mtime/size check), unlike every sibling cache in
  the same file (manifest `:436`, labels `:805`, taxonomy `:745` are all mtime-keyed).
- **Failure scenario:** an operator re-runs the conversion script, replacing
  `channels/<ch>.csv` in place while the server runs. The cache returns old byte
  offsets/lineCount with no invalidation: if the new file is shorter, pages come back empty
  while `totalRows` still reports the old count; if the size happens to match, wrong lines
  are served under correct-looking pagination — until the process restarts.
- **Coverage:** `esaAdbIndexCache.test.ts` pins only LRU/boundedness; no file-replacement case.

### S-16 (P1) — Nothing in the server fsyncs: every "atomic" store can lose or zero data on power loss

- **Where:** all persistence writers use `writeFile`/`appendFile`/`rename` with no
  `fsync`/`fdatasync` anywhere (`Grep fsync|fdatasync` over `src/server` → **0 matches**):
  `persistence.ts:156` (AAR append), `:287-288` (compaction rename), `:883-884` (federated),
  `:936-939` (checkpoint), `:1036-1042` (credentials); `commercial/accounts.ts:552-559`;
  `commercial/billing.ts:383`.
- **Failure scenario:** requires host power loss or a kernel crash (not a mere process
  crash, which the tmp+rename and queue discipline do survive). `POST /api/aar` returns 201
  after `appendFile` resolves on page-cache only; power loss loses the line. Worse, the
  credentials/accounts stores rename `.tmp` over the target with neither file nor directory
  fsync — on ext4 the renamed name can survive with zero-length/stale contents, and boot
  then fails closed: `loadOperatorCredentials` throws → privileged minting returns 503
  (`server.ts:2607-2609`) until an operator hand-repairs the file.
- **Coverage:** none observable in-suite — the torn-write tests simulate a throwing
  `writeFile` (process death), which cannot observe OS-cache loss.

### S-17 (P1) — The Redis journal WAL is written but never replayed; a crash inside the 1 s coalesce window loses journal entries

- **Where:** `src/server/src/rooms/sessionStore.ts` declares `lrange?` on its client
  interface (`:136`) and `appendWal` does `RPUSH`+`LTRIM` (`:416-448`), but `hydrate`
  (`:325-370`) reads only `orbitdeck:session:<id>` and **no code path calls `lrange`**
  (`Grep .lrange(` in `src/server/src` → 0 call sites).
- **Failure scenario:** a journal append calls `set()`, which `RPUSH`es to the WAL and
  schedules a snapshot in 1 s (`:398-413`). The process is SIGKILLed at +0.5 s. Restart
  hydrates the pre-append snapshot; the WAL entries the WAL successfully accepted are never
  read by anything, so the events and chain-head advance are gone — the mission journal is
  the evidence record, and the comments describe a replayable recovery that does not exist.
- **Coverage:** `w56JournalWal.test.ts` and `walBounding.test.ts` pin pushes/trims only; no
  replay test.

### S-18 (P2) — `GET /api/aar` silently coerces malformed paging input instead of rejecting it

- **Where:** `src/server/src/server.ts:3291` —
  `Math.min(100, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 50))`.
- **Mechanism:** the numeric clamp itself holds — `parseInt('1000000000')` → `1000000000`,
  capped to 100, and `parseInt('1e9')` → `1` (stops at the `e`), also bounded. The defect is
  the handling of **non-numeric** input: `parseInt('abc')` is `NaN`, which `|| 50` silently
  turns into the default page size, and `parseInt('0')` → `0` → also 50, so a mistyped page
  looks like a real one instead of a 400. The journal route on the same surface treats this
  class as an error by contract (`parsePagingInt`, `server.ts:3055-3060`, returns `null`
  → 400 for `limit=abc`).
- **Failure scenario:** a debrief client with a corrupted paging cursor sends
  `GET /api/aar?limit=abc&offset=xyz`; the server answers 200 with the default page, and the
  client renders it as the requested window — pages silently repeat or skip across a walk.
- **Coverage:** `aarReadLimit.test.ts` uses `limit=9999`/`1`; no `abc`/`0`/negative case
  (coverage map row 14 lists the same gap).

### S-19 (P2) — The billing trail is unbounded and `hasApplied` re-reads and parses the whole file on every webhook

- **Where:** `src/server/src/commercial/billing.ts:378-385` (append, no cap/rotation),
  `:387-413` (`list` reads the whole file; `hasApplied` calls it with
  `Number.MAX_SAFE_INTEGER`).
- **Failure scenario:** every delivery appends ≥2 lines (received + applied/duplicate/refused)
  and full-scans the file. A provider retry-storm on one event (or an unknown-account event,
  which records received+refused then 404s) makes each attempt parse the entire multi-MB
  trail synchronously; at ~10⁵ lines each webhook takes seconds, the provider times out and
  retries → positive feedback until the endpoint is effectively down.
- **Coverage:** none for growth; `commercialAuditPagination.test.ts` exercises the account
  ledger, not this sink's growth.

### S-20 (P2) — Scenario-pack quota is TOCTOU: parallel publishes bypass the 50-pack cap

- **Where:** `src/server/src/server.ts:3616-3631` reads ownership + owned-count through the
  store queue, decides with `reservePackPublishQuota`, then publishes — the comment at
  `:3610-3615` concedes the race; `persistence.ts:628-657` (`publishScenarioPackAsOwner`)
  re-checks ownership but has no quota parameter.
- **Failure scenario:** an operator at 49 packs fires 10 concurrent POSTs with distinct ids;
  all ten read `ownedCount=49`, all pass the quota gate, all publish → 59 packs, repeatable
  to fill the disk 64 KB at a time. Ownership/clobber protection is unaffected.
- **Coverage:** the pure decision rule and a serial fill are pinned
  (`scenarioPackValidationCache.test.ts:224-300`); no concurrent-publish case.

### S-21 (P2) — Scenario-pack publish overwrites the YAML body in place; a crash mid-write destroys the previous good pack

- **Where:** `src/server/src/persistence.ts:648-651` — `publishScenarioPackAsOwner` writes
  the `.owner` sidecar first (deliberate, documented at `:641-647`, so a crash leaves an
  invisible orphan sidecar rather than an unauthorised body) then `writeFile`s the new YAML
  **directly over** the old body.
- **Failure scenario:** an instructor re-publishes her own pack; the process dies halfway
  through the body `writeFile`. On disk is a truncated prefix of the new version, and the
  previous good version is unrecoverable (no backup). `GET /api/scenarios/packs` serves the
  truncated body with validation errors until republished.
- **Coverage:** queue ordering is pinned (`persistenceDepth.test.ts:234-429`); the in-place
  torn body is not (contrast `persistenceDurability.test.ts` for the JSON stores, which use
  tmp+rename).

### S-22 (P2) — The commercial sign-in token is returned then dropped; the account has no UI caller

- **Where:** client `src/web/src/services/commercialService.ts:467-471` and `:496-500`
  validate and return `data.token` but never install it; `apiAuth` exposes only
  `getApiToken`/`clearApiToken`/`getApiTokenExpiresInMs` (`apiAuth.ts:145,344,360`), no
  setter. All later authed calls use the anonymous trainee token
  (`commercialService.ts:321,540`).
- **Failure scenario:** a caller signs in via `createSession`, then `fetchUsage`/`fetchAudit`
  send the anonymous trainee token; the server resolves trial entitlements or
  `PLAN_FEATURE_REQUIRED`/empty history despite the just-authenticated named seat. No shipped
  UI reaches these functions at all (grep of `src/web/src` for `createSession|createAccount|`
  `fetchUsage|fetchAudit` → only the service definitions).
- **Coverage:** none — `commercialService.test.ts` has no `createSession`/`fetchUsage` case.

### S-23 (P2) — AAR persistence calls carry no deadline and never clear a rejected token

- **Where:** `src/web/src/services/aarPersist.ts:160-164` (POST `/api/aar`) and `:236-239`
  (export-signed) `fetch` with no `signal`; the module never imports `httpDeadline`. A
  401 at `:170-176`/`:247` and `aarHistory.ts:106-109` returns `{ok:false, …}` with no
  `clearApiToken`, against the house pattern (`commercialService.ts:550-556`,
  `federatedLearningService.ts:391-397`).
- **Failure scenario:** a rehearsal completes and `void persistAar(record)`
  (`src/web/src/state/twinStore.ts:1226`) hits a gateway that accepts and never answers —
  the promise never settles and no failure is ever surfaced. Separately, after a token
  revocation or gateway restart the cached 401'd token keeps being reused for up to ~85 min
  (`apiAuth.ts:35,159-197`), so every later persist/history/export in the tab silently fails
  and the record is lost. **Coverage:** none for the deadline or the 401-clear on these calls.

### S-24 (P2) — Trainee seat identity rotates on proactive token refresh, so room-round REST calls fail the seat gate after ~85 minutes

- **Where:** `src/web/src/services/socketService.ts:702` — for trainees,
  `getRoomScopedApiToken` returns `getApiToken()`, which mints a fresh random `op-<uuid>`
  per mint (`apiAuth.ts:85`, no `operatorId` in the body; server mints a random identity at
  `server.ts:2648-2651`). The proactive refresh swaps it ~5 min before the 90-min expiry
  (`apiAuth.ts:35,159-197`), while the socket seat keeps the handshake identity recorded in
  `journalReaders` at join (`server.ts:3909`).
- **Failure scenario:** a trainee seated >85 min contributes to a federated round (or the
  panel polls accounting) after a refresh → new `op-…` identity → 403 "Not a seat of this
  mission" (`server.ts:2345-2347`, `:2436-2438`) despite being seated;
  `fetchRoundAccounting` swallows it to null (`federatedLearningService.ts:502`), silently
  freezing the panel. Instructor seats are unaffected (stable `ROOM-INSTRUCTOR` identity).
- **Coverage:** none — federated tests mock `getRoomScopedApiToken`.

### S-25 (P2) — The Redis WAL keys have no TTL; each crash leaks one key forever

- **Where:** `src/server/src/rooms/sessionStore.ts:420,446` (RPUSH/LTRIM, no `EXPIRE`),
  `:503-513` (`DEL` only on graceful `delete()`).
- **Failure scenario:** a session snapshot expires in 24 h (`SET EX 86400`), but
  `orbitdeck:wal:<roomId>` never expires and is deleted only on graceful teardown, which a
  crashed process never runs. Every ungraceful death strands one key permanently; Redis
  accumulates dead keys one per room lost to a crash.

### S-26 (P2) — The shutdown checkpoint is restored regardless of age and is never consumed

- **Where:** `src/server/src/persistence.ts:947-963` (`loadSessionCheckpoint` validates shape
  only, no freshness bound), `:965-969` (`clearSessionCheckpoint` has **zero** production
  callers — grep `src/` → definition only); restore `server.ts:4535-4550`.
- **Failure scenario:** a graceful shutdown writes a checkpoint with room R. The next boot
  restores R; the operator deliberately ends R; the process is `kill -9`'d before the next
  graceful shutdown (the only writer). The next boot resurrects R from the stale checkpoint,
  because the deliberate teardown never touched the checkpoint file and nothing expires it.

### S-27 (P2) — Malformed 2xx bodies are reported to the user as success

- **Where:** `src/web/src/services/aarPersist.ts:178-179` —
  `return { ok: true, id: data?.id ?? id, storedAt: data?.storedAt ?? '' }`; the server
  ignores client ids and mints its own (`server.ts:3263-3265`), so the cited fallback id will
  404 for any reviewer. `src/web/src/services/federatedLearningService.ts:531-533` returns
  `{ ok: true, receipt: {} }` on an unreadable close-round body.
- **Failure scenario:** a proxy/captive-portal 200 page or truncated body on either call →
  the UI records a durable record / closed round that does not exist server-side. Sibling
  paths do this correctly (`exportSignedAar` refuses unusable bundles, `aarPersist.ts:252-260`).
- **Coverage:** none verified for malformed-2xx handling at either site.

### S-28 (P2) — Telemetry dataset routes: several hangs, stale caches and unvalidated upstream fields

Grouped because they share the "async handler has no guard / cache has no revalidation"
root cause, all in `src/server/src/routes/telemetry.ts` and `src/server/src/streams/`:

- **Uncaught `readdirSync` hangs `/datasets` and `/api/ml/models`** — `telemetry.ts:312-317`
  and `:328-329`: a permission-denied directory makes `existsSync` true and `readdirSync`
  throw synchronously inside an async handler with no catch → the request hangs (contrast
  the absent-directory `[]` branch the tests pin).
- **OPS-SAT/Telemanom slice caches lack in-flight dedup** — `telemetry.ts:252-272`,
  `:285-299`: a cold/expired cache under N concurrent anonymous requests triggers N full
  CSV parses while the taxonomy/labels/ML caches in the same file all dedup.
- **`/opssat/channels` and the Telemanom summary describe only the cached slice** —
  `telemetry.ts:894` (channels from the 5 000-row slice) and `:927-932` (summary from the
  2 000-row slice): the first 5 000 rows are all one channel (`CADC0872`, per
  `telemetryRoutes.test.ts:102`), so `totalChannels: 1` is served for a multi-channel corpus.
- **Row-count cache poisons on a transient read error** — `telemetry.ts:134-137`: a mid-scan
  `EIO`/`EACCES` resolves `0` and caches `{mtimeMs, totalRows: 0}` until mtime changes.
- **No deadline on disk scans; the stream abort signal is dead code** — `telemetry.ts:98-146`,
  `:154-176`: `streamCsvFile` accepts an `opts.signal` that no `src/server/src` caller passes,
  so a stalled network-mount read holds the request and the dedup slot forever.
- **`parseEsaAdbChunk` swallows parser errors** — `telemetry.ts:712`
  (`on('error', () => resolve(out))`): rows after a malformed line are silently dropped,
  returning a truncated page with `200` indistinguishable from a legitimate short page.
- **`/api/ml/models` sits outside the 30/min dataset limiter** — `telemetry.ts:844` mounts
  the limiter on `/api/telemetry` only; `:987` registers this route outside that prefix, so
  it gets only the global 120/min.

### S-29 (P2) — Stream pollers: unvalidated or un-capped upstream data can be served as real readings

Grouped, all in `src/server/src/streams/`:

- **Upstream bodies parsed with no byte cap** — `liveStreams.ts:133-155` `res.json()`/
  `res.text()` and `:373-381` (SatNOGS cap applied **after** full parse);
  `spaceWeatherParser.ts:102-114` (Kp rows all cached). A multi-GB JSON body buffers before
  the 5-10 s abort fires; the Kp cache retains every row indefinitely.
- **Solar-wind poller caches unvalidated fields** — `liveStreams.ts:218-225` copies
  `proton_speed` etc. via `?? null` with no finite check, so a string/object/Infinity reaches
  a client typed `number | null` (Kp/X-ray/F10.7/ISS pollers in the same file all gate).
- **Negative finite flux accepted** — `spaceWeatherParser.ts:29-36,129-135`;
  `liveStreams.ts:98-100,195,247`: `flux: -1e-6` passes the finite gate, classifies as
  `A`, and is cached/served as a negative-magnitude reading (the web client's
  `readFluxWatts` correctly requires positive).
- **Empty-but-200 upstream leaves `lastError` stale-null in 4 of 8 pollers** —
  `liveStreams.ts:164-169,204-207,252-255,219-228` (contrast SatNOGS `:395-397`, ISS `:418`):
  `/api/streams/health` reports `{fresh: true, error: null}` for up to the freshness window
  while the feed produces nothing usable.
- **TLE validation is prefix-only** — `liveStreams.ts:286-293,354-367`: `tle1: "1 ABC"` /
  `tle2: "2 DEF"` passes both `startsWith` checks and is cached/served with
  `noradId: "ABC"`; downstream SGP4 then fails on a "tracked" entry.
- **Server ISS mirror stores km/h in `velocityKmS`** — `liveStreams.ts:36,412-426`: the real
  wheretheiss.at payload is km/h and the web counterpart divides by 3600
  (`liveTelemetryService.ts:183`), but the server copies it raw, so `velocityKmS: 27580`.
  No in-repo consumer of the server field today; a wrong field on a public snapshot.
- **`startStreamPolling` is not idempotent and has no stop** — `liveStreams.ts:472-492`,
  sole call `server.ts:1519`: a second call silently doubles all 8 intervals and the
  upstream request rate forever (handles discarded, no `stopStreamPolling` anywhere).

### S-30 (P2) — Commercial ledger: unbounded growth and fail-open normalization edges

- **Whole-document read per request, events never capped** — `accounts.ts:522-537` (read),
  `:569-578` (read-modify-write whole file), `:912-915`; route paging after full load at
  `routes/commercial.ts:517-518`. Years of events → multi-MB document parsed per commercial
  request; latency degrades monotonically.
- **A duplicate-email signup leaves a permanent orphan account** — `routes/commercial.ts:380-387`:
  `createAccount` then `provisionSeat` are two separate writes, the clash is detected only at
  the second (`accounts.ts:710-715`), so every failed signup persists a seat-less
  organisation (the wrong behaviour is pinned as `DOCUMENTS A HALF-APPLY`,
  `commercialRoutes.test.ts:303-322`).
- **`normalizeStore` degrades fail-open** — `accounts.ts:432,:484` (missing arrays → `[]`),
  `:487-510` (malformed events dropped then persisted away on next write),
  `:478`+`entitlements.ts:338` (a garbage `expiresAt` string → `Date.parse` `NaN` →
  `NaN <= now` false → **never expires**). Requires a corrupt/hand-edited file, but the
  direction is dangerous.
- **Billing trail stores nested provider detail verbatim at default file mode** —
  `billing.ts:54-67` (sanitizer is top-level only), `:227-232,:461` (unknown fields swept
  into `detail`), `:383` (`appendFile` with no `mode`): a nested PAN/token under an innocent
  key is stored indefinitely on a world-readable-on-shared-host file, unlike
  `accounts.json`/`credentials.json` (0600).
- **Concurrent duplicate webhook gets 409, not `duplicate`** — `billing.ts:464-520` treats
  any `!result.applied` as refused; the store returns `{applied:false, duplicate:true}`
  (`accounts.ts:829-831`) on the loser of two concurrent identical deliveries, polluting the
  trail with a false refusal and paging on a non-error.

### S-31 (P2) — `GET /api/aar/:id` can serve records that byte-compaction already removed from `aar.jsonl`

- **Where:** `src/server/src/persistence.ts:160-179` (index trim to the 10 000-record cap runs
  **before** `compactAarLogIfNeeded`), `:257-269` (32 MiB byte budget),
  `:401-415` (`getAar` returns an index hit without touching the file).
- **Failure scenario:** route bodies are capped (~16 KB), so the 32 MiB byte budget binds at
  ~2 000 records while the index keeps 10 000. A record aged out of the file by
  byte-compaction is still returned by `GET /api/aar/:id` from the index, yet absent from
  `listAars` totals — retention is unenforced on the by-id read path.
- **Coverage:** compaction is asserted against the file only; index trim is count-only; no
  combined byte-compaction + `getAar` case.

### S-32 (P2) — `deserializeSession` accepts any JSON object with a string `roomId`

- **Where:** `src/server/src/rooms/sessionStore.ts:197-208`.
- **Failure scenario:** a version-skewed or partially-migrated Redis/checkpoint payload
  lacking `journal`/`journalSeq` hydrates into a live session; the next journal append
  dereferences `session.journal.events` and throws inside a socket handler. Access fails
  closed via the empty reader Set, so this is a crash/DoS, not privilege escalation.
- **Coverage:** malformed JSON → miss and missing `journalReaders` → empty Set are pinned
  (`s2Hygiene.test.ts:228-254`); the missing-`journal` case is not.

## Top 5

1. **S-9** — OPS-SAT replay labels **every** nominal frame "ANOMALOUS": CSV strings
   `"0"`/`"1"` reach `Boolean("0") === true` through an unchecked cast
   (`telemetry.ts:157,210` → `liveTelemetryService.ts:463` → `RealDataStreamingModal.tsx:239`).
2. **S-10** — Scenario-pack publish/delete from the authoring UI always 403s: the client
   sends a trainee token to an instructor-only route
   (`scenarioPackService.ts:49` vs `server.ts:3595-3596`).
3. **S-13** — A `getAar`-triggered AAR-index backfill arms the "verified" proof even when
   it indexed nothing (`n === 0`), and the indexed branch then serves `total: 0` over an
   intact store; `listAars` self-heals only when the caller owns ≥1 record
   (`persistence.ts:454-482,342-362,386-390`).
4. **S-11** — Provider billing events apply in arrival order with no `occurredAt` monotonic
   guard; a late `invoice.paid` reactivates a cancelled account
   (`billing.ts:449-505`, `accounts.ts:601-628`).
5. **S-1** — `gcSocketRoomMap` eviction silently detaches seated live sockets on a capacity
   burst → `NOT_IN_ROOM` for legitimately seated members (`server.ts:896-910`, `:3832-3838`,
   `:3940`).

## Deliberately left out

- **`docs/audits/` and `src/models/twin/shared/`** — excluded by the task; not read.
- **Live-server and load tests (`k6-load.js`, port-binding suites)** — not run; the brief
  forbids starting the server on :5173, and the gate runs above are the evidence.
- **Correct-by-design items re-verified, not re-reported**: global rate limiter installed and
  all declared limiters in the prune sweep (`rateLimiting.ts:188-228`); global JWT
  verification (issuer/audience/maxAge pinned, `auth.ts:229-239`) and the fail-closed key/secret
  guards (`auth.ts:82-209`); journal churn/byte ceilings (`server.ts:407-448,601-737`); the
  in-place churn-rollup chain rebuild (`server.ts:854-867`); pack-id sanitisation and
  owner-atomic publish/delete (`persistence.ts:548-555,633-657,801-816`); entitlement binding
  and status transitions (`accounts.ts:601-631,941-955`); webhook HMAC shape + constant-time
  compare (`billing.ts:157-173`, live `g4`); AAR torn-tail tolerance and newest-record
  retention (`persistence.ts:228-241,257-269`); Redis WAL/checkpoint paths' sequencing (only
  the fsync/replay gaps above are findings); fleet-TLE merge and drift eviction
  (`liveStreams.ts:307-349`); ESA channel path sanitisation and 503 path-disclosure scrubbing;
  the pack sidecar-first write order (`persistence.ts:641-647`, deliberate crash-consistency
  choice — only the body overwrite is S-21); all 7 client→server socket events agree via
  shared typed maps (`shared/roomEvents.ts:199-243`) and `anomaly_broadcast` non-binding is
  documented (`socketService.ts:448-481`).
- **Redis/PG live backends** — the suite uses injected doubles; no live Redis/PG was
  started, so the multi-instance, WAL-replay and writer-crash paths are reasoned from code.
- **Coverage percentages** — not measured; `npm run test:coverage` was not run (the default
  suite does not collect it).
- **Unity/3D/ML areas** — out of scope for this session (covered by sibling audits).