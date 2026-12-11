# Running a multi-seat classroom session

A lab of thirty students is not thirty single-user sessions of the same exercise. In OrbitDeck one room is one mission with exactly one authoritative twin, and the people in it hold three roles — instructor, trainee and observer (src/shared/roomEvents.ts:25). The instructor does not have to host the physics; any instructor or trainee seat can, and the others follow. That single design choice decides how you split 30 students into rooms, who presses which button, and what a two-hour lab actually looks like. OrbitDeck is a rehearsal and training platform: nothing here commands or flies anyone's spacecraft.

## What you need

- A deployment students can reach. The shipped compose stack publishes only nginx, on 8443/tcp by default (plaintext 8080/tcp only under `--profile demo`); the Node gateway on port 4000 is internal and must not be opened (docker-compose.yml:48-60,110-146). Point the room at `https://<host>:8443`.
- `TOKEN_REGISTRATION_SECRET` set on the server. It is the one variable compose refuses to start without (docker-compose.yml:70), and without it privileged (instructor/observer) token issuance returns 403 (docs/installation.md:34).
- One instructor token per room you intend to run at the same time.
- Only scenarios whose id appears in `LIBRARY_SCENARIO_FAULTS` — ten ids across the ten shipped packs (SCN-ADCS-01, SCN-EPS-02, SCN-ADCS-03, SCN-PROP-04 and so on) — can be selected when a room is created (src/shared/faultNames.ts:39-53; src/server/src/server.ts:1293).
- Browsers with WebGL. The 3D twin is React Three Fiber; a GPU probe downgrades lighting on software rasterisers rather than failing (src/web/src/components/3d/gpuCapabilities.ts:1-14).

## Six console positions: give each student a station, not the same screen

The three roles above say who may *do* what. The console position says what each operator is *watching*, and it is the more useful split for a lab. The MCC console carries six stations, each with its own callsign, its own panel layout and its own channel set (`src/web/src/components/mcc/consolePositions.ts:72-149`):

| Station | Callsign | What that student watches |
|---|---|---|
| Flight Director | `FLIGHT` | Bus integrity, master events, the big board; owns GO/NO-GO. |
| Guidance, Navigation & Control | `GNC` | Attitude modes, body rates, the reaction-wheel cluster, star-tracker lock. |
| Electrical Power System | `EPS` | Bus regulation, state of charge, thermal margin, solar-array output through eclipse. |
| Tracking, Telemetry & Command | `TTC` | Carrier lock, SNR, Doppler and commandability across each pass. |
| Communications | `COMMS` | Transponder and payload RF, uplink/downlink rates, link quality during contacts. |
| Science Operations | `SCI` | Payload health and observation planning. |

**How to use it.** Give a student a station by opening the console at that position — the URL carries it (`?view=mcc&console=eps`; `src/web/src/App.tsx:101-104`), so you can bookmark six URLs and hand them out.

**Be precise about two limits, because both are easy to get wrong:**

- **Not every station can uplink.** The command uplink terminal lives inside the Telemetry Dashboard panel, and only `FLIGHT` and `SCIENCE` mount that panel (`src/web/src/components/mcc/consolePositions.ts:83,144`). `GNC`, `EPS`, `TTC` and `COMMS` show strips and alarms but no command field. That is arguably right — a station that cannot act has to call the action in, which is the coordination a real shift rehearses — but decide it deliberately. If you want every student to be able to command, seat them on `FLIGHT`.
- **Positions change what is shown, not who is allowed.** Command authority is still the three-role gate below, not the station. Two students on different stations have the same uplink rights *if* they reach a station that has one. The split is pedagogical, not a security boundary.

The console also tracks **who is sitting where**: each station tab carries a live occupancy dot — filled for you, green for another seated operator, hollow when the seat is free (`src/web/src/components/mcc/MccWorkspace.tsx:180-195`). In a multiplayer room the instructor can see at a glance which stations are staffed.

**One station declares its own gap.** `SCI`'s panel blurb says the instrument harness channels are not yet on the telemetry map, so it reads NO DATA — honestly, rather than inventing a reading (`src/web/src/components/mcc/consolePositions.ts:136-139`).

## Step by step


1. **Size the rooms.** A room holds at most 16 non-instructor seats (`MAX_TRAINEES`, src/server/src/roomAdmission.ts:51), and observers consume that same allowance. Thirty students therefore need at least two rooms; five or six rooms of five or six students gives everyone a console. Each room needs an instructor seat present before any trainee can join (`NO_INSTRUCTOR`, roomAdmission.ts:134-136), and only one instructor may hold a room at a time (`ROOM_HAS_INSTRUCTOR`, roomAdmission.ts:114).
2. **Mint one instructor token per concurrent room.** `POST /api/auth/token` with `role: "instructor"` and the registration secret; tokens live 90 minutes (src/server/src/auth.ts:139). Trainee tokens need no secret.
3. **Create the rooms.** `POST /api/rooms` is instructor-only, capped at 8 live rooms per operator identity (`MAX_ROOMS_PER_OPERATOR`, src/server/src/server.ts:601, route at :2572). Body: `{roomId, scenarioId?, spacecraftId?}`. `roomId` is letters, digits, dash and underscore, max 64 (server.ts:904); defaults are `SCN-ADCS-01` and `pixxel-firefly-01`.
4. **Seat the students.** Trainees join through the multiplayer room window; a trainee token is an anonymous `op-<uuid>` minted per request (server.ts:2702) and kept in browser module memory only, so a page reload is a new person with an empty history (docs/pricing.md:50). Tell students not to refresh mid-exercise.
5. **Assign exactly one host per room.** Press HOST PHYSICS on the instructor or a trainee seat — observers are refused (`FORBIDDEN`, server.ts:3837) — and everyone else presses FOLLOW HOST. The host is the single writer: it streams mirrors at roughly 10 Hz (src/shared/roomEvents.ts:52) and followers render them through the same store path as local physics (src/web/src/state/twinStore.ts:265-274). A live host cannot be stolen (`HOST_TAKEN`, server.ts:3850).
6. **Know the role matrix.** Injecting and clearing faults is instructor-only (`authorizeCommandAction`, server.ts:968-974; enforced at the relay call site server.ts:3494). Instructors may uplink any of the 12 `FLIGHT_COMMANDS`; trainees only `TELEMETRY_QUERY_ADCS_SUBSYSTEM`, `ADCS_SWITCH_SECONDARY_STAR_TRACKER` and `COMMS_REACQUIRE_SIGNAL` (src/shared/commandVocabulary.ts:38-79,101-108; uplink gate at server.ts:1006-1008, called from server.ts:3298). Observers are read-only and the command console paints that lock (src/web/src/components/mcc/CommandConsole.tsx:24-30, 537).
7. **Watch the session card.** It shows trainee count, instructor presence, who hosts and the active fault list (src/web/src/components/multiplayer/MultiplayerRoomModal.tsx:497-513). After the run, the hash-chained journal is at `GET /api/rooms/:roomId/journal`, readable only by seated operators (server.ts:3107).
8. **Reset between rounds.** CLEAR ALL FAULTS returns the twin to nominal; rooms survive, but unclaimed rooms are swept after 2 hours and any room dies at 24 hours (server.ts:1181-1196).

## A two-hour run-of-show

- **0:00-0:10 — Briefing.** Students connect, join their room, instructor confirms the seat list on the session card.
- **0:10-0:30 — Guided round.** Instructor hosts physics so every screen shows the same twin. Create the room with `SCN-ADCS-01`; the fault triggers at T+5 s and the instructor narrates the alarm, then works the detect-isolate-recover-verify checklist aloud before clearing faults.
- **0:30-1:20 — Two student rounds, 25 minutes each.** Hand hosting to a student in each room (stop hosting first; a live host blocks the claim). Round one: SCN-ADCS-01 (RW-2 bearing). Round two: SCN-EPS-02 (battery cell 2, src/web/src/scenarios/library/02_EPS-BAT-002.yaml). Instructors inject and observe; students uplink the two whitelisted commands and work the checklist.
- **1:20-1:45 — Debrief.** Pull the room journal, compare per-seat timings, and let each host explain one decision.
- **1:45-2:00 — Reset and exit.** Clear faults, leaving the room is fine; history does not follow the seat.

## Worked example

Create a room for the RW-2 pack through the deployed nginx front end:

```bash
curl -X POST https://localhost:8443/api/rooms \
  -H "Authorization: Bearer $INSTRUCTOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"roomId":"lab-a-rw2","scenarioId":"SCN-ADCS-01","spacecraftId":"pixxel-firefly-01"}'
```

The scenario behind it is a real file, `src/web/src/scenarios/library/01_ADCS-RW-001.yaml`: `scenario_id: SCN-ADCS-01`, `difficulty: Standard`, `trigger_time_s: 5`, `inject.fault_type: friction_ramp` (an alias of `RW2_BEARING_DEGRADATION`), and four steps with phases detect, isolate, isolate, verify and `time_limit_s` 45/60/90/60. Students will see the RW-2 current climb from T+5 s.

## Honest limits

- **A whole lab shares per-IP budgets.** `/api/auth/*` allows 20 requests per 60 s per IP (src/server/src/rateLimiting.ts:63), and token mints are capped at 120 per 10 minutes per IP (rateLimiting.ts:132-134). Log thirty students behind one NAT in waves.
- **The room window hard-codes the instructor name.** It mints instructors as operator id `ROOM-INSTRUCTOR` (socketService.ts:157), so several instructors using the window share one identity — and therefore the 8-room quota and room ownership. Mint tokens with distinct registered identities (`POST /api/auth/register`, server.ts:2742) if that matters.
- **One instructor cannot supervise two rooms.** Joining a second room detaches the socket from the first (server.ts:3579-3611). Thirty students in five rooms need five instructor or TA seats present at once.
- **Observers look like trainees.** They are admitted into the same non-instructor list and render as TRAINEE in the roster (src/web/src/hooks/useSeatOccupancy.ts:24-28).
- **Student history is not durable.** A trial seat is anonymous and reload-fragile; named seats, rosters and retained records are what an account adds (src/shared/commercial.ts:57-72). The catalogue's University row exists in src/shared/commercial.ts, but plan-level room and trainee ceilings are not enforced in the running code — the effective caps are 8 rooms per operator and 16 per room.
- **Rooms and journals live in memory.** A gateway restart clears live rooms and the bounded 64-room journal archive (server.ts:1099-1101) unless you configure Redis and accept the graceful-shutdown checkpoint (server.ts:4454-4489).
- **Your own authored scenario cannot be selected for a room** until its id is added to `LIBRARY_SCENARIO_FAULTS` (server.ts:1293) — a source change, not a setting. See instructor-authoring.

Related: lab-deployment, course-labs, assessment-grading, student-data-privacy, licensing-costs, accessibility-classroom.