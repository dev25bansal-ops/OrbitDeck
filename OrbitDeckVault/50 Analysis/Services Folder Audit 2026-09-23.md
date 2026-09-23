---
title: "Services Folder Audit — src/web/src/services (F3)"
date: 2026-09-23
verified_at_commit: 52824ac223b79dc8e879d6ddf34e040b503adb2d
tags: [audit, codebase-map, services]
scope: "src/web/src/services/ — 11 files (browser-side integration layer: JWT auth, ONNX worker inference, Web Speech voice loop, CSV export, socket.io rooms, federated learning, SARASWATI tool-use)"
prior_audits_note: >
  Prior audits "ISSUES_CATALOG_v4_2026-09-17.md" and "COMPREHENSIVE_ANALYSIS_2026-09-17.md"
  are NOT present in OrbitDeckVault/50 Analysis/ at HEAD (only the 2026-09-05 set exists),
  so nothing from them is citeable here. Every finding below was re-derived directly from
  HEAD 52824ac with file:line evidence.
---

# Services Folder Audit 2026-09-23 (F3: src/web/src/services)

## Folder map (all verified at 52824ac)

| File | LOC | Role |
|---|---|---|
| apiAuth.ts | 115 | Cached-mint JWT ('trainee', self-minted), proactive refresh (ENH-06), retry cap |
| socketService.ts | 462 | socket.io room client, per-tab singleton, reconnect re-join (S1 M-5), role/secret config |
| mlAnomalyDetectorService.ts | 833 | Main-thread orchestration; worker-only ONNX (PERF-02), z-score fallback (MLF-6), batch tick |
| mlInference.worker.ts | 169 | Lazy ORT import, session cache per modelUrl, batch inference, label-domain probe |
| mlWorkerProtocol.ts | 189 | Pure protocol + WorkerCallBookkeeper (id/timeout map), label-domain helpers |
| voiceIOService.ts | 439 | TTS annunciation + PushToTalkSession recognition, Levenshtein grammar guardrail |
| scenarioPackService.ts | 116 | Runtime pack load/compile/publish/delete via shared compile gate |
| liveTelemetryService.ts | 633 | NOAA/wheretheiss/OPS-SAT/ESA-ADB fetchers with boundary validation (D-09/D-52) |
| telemetryExport.ts | 107 | CSV export from ring/history buffers, unified T+MM:SS timestamps (WEB-B22) |
| federatedLearningService.ts | 378 | Client deltas (L2-clip + privacy noise), JWT retry, room-scoped rounds (ADV-05) |
| saraswatiToolUseService.ts | 349 | Deterministic keyword-router "simulated tool-use"; 5 local tools; honesty labels (D-10) |

Test coverage exists for 10 of 11 files in `src/web/tests/unit/` (see §5). **No dedicated
unit test exists for telemetryExport's downloadTelemetryCsv** (telemetryCsv.test.ts covers
only the pure helpers) and no test covers `mlInference.worker.ts` itself (only the
protocol bookkeeper).

---

## 1. ISSUES & REQUIRED FIXES

Each entry: **[ID] severity / priority / effort / deps / timeline**.

### 1.1 SECURITY

**[SVC-S1] HIGH / P1 / S / none / Sprint+1 — CSV formula injection is NOT mitigated in telemetryExport.ts**
- Evidence: `src/web/src/services/telemetryExport.ts:48-63`. `buildRingCsvRow` and
  `buildHistoryCsvRow` interpolate values with `.toFixed(n)` directly into CSV cells with
  no guard against cells beginning with `=`, `+`, `-`, `@`, tab, or CR.
- Actual status: **not currently exploitable in practice** — every exported cell is a
  `Number.toFixed()` output (always a signed/unsigned decimal literal, never leading `=`/`+`
  except a leading `-` on negative numbers). However:
  - Negative rates (`attitude.ratesDegS[0].toFixed(4)` at :62) DO produce cells starting
    with `-` (e.g. `-0.2222`), the exact prefix Excel/LibreOffice's heuristic importer
    treats as formula-adjacent; benign for numerals but the sanitizer pattern is absent.
  - `buildHistoryCsvRow`'s ISO fallback (`formatIsoTimestamp`, :36-39) returns the raw
    `snapshot.timestamp` string **as-is** when unparseable (line 65 of telemetryCsv.test.ts
    pins this: `expect(formatIsoTimestamp('not-a-date')).toBe('not-a-date')`). If a
    TelemetrySnapshot ever carries an attacker/legacy-sourced wall-clock stamp, that raw
    string lands in cell 0 of the CSV unescaped — a genuine CSV-injection and
    delimiter-corruption vector (a comma/newline inside it silently shifts every row).
- Fix: escape the timestamp fallback (quote + double inner quotes, prefix `'` on
  `^[=+\-@\t\r]`), and add a defensive `sanitizeCsvCell` for both row builders. Effort: ~20
  LOC + tests. No deps.

**[SVC-S2] MEDIUM / P2 / M / server consent / Sprint+1 — JWT held only in module memory (good) but privileged registration secret flows through JS closure and fetch body with no scrub on error**
- Evidence: `socketService.ts:161-171, 140-158`. `instructorSecret` is a module-scope
  variable set by `configureRoomRole()`; `disconnectFromRoom()` (450-462) correctly clears
  it (D-11). BUT if `getRoomToken()`'s fetch (146-150) throws mid-request, the secret
  remains in `instructorSecret` — acceptable — yet the error path at :153 interpolates the
  **server's error message** into a thrown `Error` and callers render it in the room modal
  UI. If a gateway error ever echoed the request body (some debug endpoints do), the
  registration secret would be reflected into the DOM. Fail-closed rendering is a server
  guarantee the client cannot verify.
- Fix: redact any substring equal to the secret before throwing at :153. Effort: ~5 LOC.

**[SVC-S3] MEDIUM / P2 / S / none / Sprint+1 — socket.io auth token sent in the URL-less handshake is fine, but `transports: ['polling']` fallback weakens header-based auth**
- Evidence: `socketService.ts:266-272`. `io(ROOM_URL, { auth: { token }, transports:
  ['websocket', 'polling'] })`. On the polling transport the token still rides the
  handshake POST body (socket.io ≥4), so it is not a URL leak, but long-polling doubles
  message latency for the 10 Hz `host_state` mirror stream (418-420) and keeps half-open
  poll requests alive through tab sleep, which is the main cause of the stale-token
  handshake storms handled at :205-219.
- Fix: try `['websocket']` first with a polling-only downgrade if a proxy blocks WS.
  Effort: small; needs reverse-proxy confirmation (deployment dep).

**[SVC-S4] LOW / P3 / S / none / Backlog — `speakAlarm` sanitizes only `#` and `-` from alarm titles before speech**
- Evidence: `voiceIOService.ts:224`. `alarm.title.replace(/[#-]/g, ' ')`. Alarm titles
  originate from the twin engine (trusted-ish), but instructor-triggered fault labels and
  future scenario-pack titles flow through here; TTS engines ignore markup so XSS is not
  reachable, but control characters or very long titles can stall utterance queues on
  Chromium. Add a length cap and strip control chars. Effort: trivial.

**[SVC-S5] LOW / P3 / S / none / Backlog — `saraswatiToolUseService` interpolates tool JSON into chat text; rendering safety depends entirely on the modal's choice**
- Evidence: `saraswatiToolUseService.ts:139, 164, 192, 221` return raw JSON strings as
  `content`; `AICoPilotModal.tsx:168` accumulates them into React `text` state (React
  escapes text nodes, so **no XSS at HEAD** — verified the modal renders `{m.text}` as a
  text child, not `dangerouslySetInnerHTML`). This is a fragile-by-contract safety: any
  future markdown/rich rendering of these messages reopens injection with server-fetched
  content (`/api/ai/saraswati` proxy path at AICoPilotModal.tsx:126-131 returns
  server-controlled SSE text). Recommendation: DOMPurify-at-render guard documented as a
  required convention for any consumer of these strings.

### 1.2 BUGS (repro, expected vs actual)

**[SVC-B1] HIGH / P1 / M / none / Sprint — JWT refresh silently stalls while a tab sleeps, and the first post-wake authenticated call can fire with a dead token; recovery exists but no wake listener**
- Evidence: `apiAuth.ts:78-102`. Proactive refresh (ENH-06) is purely **lazy** — it runs
  only inside `getApiToken()`. Repro: (1) console holds a token minted at T0 with 90 min
  expiry; (2) operator tabs out / laptop sleeps for 2 h; (3) on wake, the first caller of
  `getApiToken()` sees `Date.now() > cachedExpiryAtMs - REFRESH_MARGIN_MS`, forces a
  re-mint — this works — **but** `socketService` does NOT go through `getApiToken()` on
  reconnect: the socket was created once with `auth: { token }` at :266-272 and socket.io
  reuses the ORIGINAL auth payload on auto-reconnect (acknowledged in the comment at
  :200-201). After sleep, the room socket reconnects repeatedly with the expired token →
  every attempt hits `connect_error`; the one-shot `authRetryUsed` flag (:101, reset only
  on `connect` at :185) means the FIRST failed retry burns the single retry, the second
  consecutive post-wake handshake failure surfaces `AUTH` error to listeners and the room
  UI wedges until manual disconnect/reconnect.
- Expected: a session that slept through token expiry should re-authenticate
  transparently on the room socket like every REST path does.
- Actual: room connection wedges after wake; requires `disconnectFromRoom()` + rejoin.
- Fix: on `disconnect`/`connect_error`, always clear the cached token AND, in the retry
  path, construct a fresh `io(...)` with the newly minted token rather than relying on
  socket.io's cached auth payload (rebuild the socket in `getRoomConnection()` when the
  token changed). Also consider a `visibilitychange`/`online` listener that calls
  `clearApiToken()` when `getApiTokenExpiresInMs() === 0`. Effort: ~40 LOC + tests in
  socketService.test.ts. No external deps.

**[SVC-B2] MEDIUM / P2 / S / none / Sprint — `voiceIO.setAnnunciation(false)` never unsubscribes the mute listener; repeated toggles are safe but the singleton holds a permanent audioManager subscription once enabled**
- Evidence: `voiceIOService.ts:167-179`. The `unsubscribeMute` handle is created on first
  enable and never released (the `if (!enabled)` branch only cancels speech). There is no
  API to fully detach the service. Not a leak of SpeechRecognition instances (see §1.3),
  but a one-way ratchet: after the first enable, `audioManager` keeps a subscriber forever,
  and if `audioManager.subscribe` ever returns per-call listeners that accumulate (checked:
  audioManager.subscribe returns an unsubscribe function; voiceIO discards the ability to
  call it). Severity is low because the service is a singleton, but any future
  per-instance use leaks one listener per instance.
- Fix: expose `dispose()` calling `this.unsubscribeMute?.()`; call it from a test.

**[SVC-B3] MEDIUM / P2 / M / none / Sprint — `liveTelemetryService.getNextEsaTelemetryFrame` can await `refreshOpssatCache()` inside the frame loop, stalling the telemetry tick for a full network round-trip with no timeout**
- Evidence: `liveTelemetryService.ts:386-388`: "Refresh cache when we've cycled through
  all rows" → `await this.refreshOpssatCache()` **inside** the frame getter; and
  `refreshOpssatCache` (:406-422) uses bare `fetch` with **no AbortSignal timeout** —
  unlike every public-internet fetch in the module which got one under D-51 (:46).
  Backend-local calls were excluded from D-51 by design, but this call sits on the
  synchronous playback path (called per frame by the OPS-SAT stream UI), so a hung local
  endpoint freezes the stream display with no error surface.
- Fix: add `signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)` (or a shorter local value)
  to the `API_BASE` fetches at :371, :408, :427-430, :464 (this one has it), :473, :484,
  :492, :531. Effort: trivial, mechanical.

**[SVC-B4] MEDIUM / P2 / S / none / Sprint — `mlAnomalyDetectorService` batch fallback silently discards the worker's error, so a broken model is indistinguishable from a worker outage in the UI**
- Evidence: `mlAnomalyDetectorService.ts:633-646`: per-item `r.ok === false` and whole-batch
  catch both fall back to `evaluateTelemetryVector` (z-score heuristic) with **no
  inferenceNote set** on the fallback result to say why. The result's
  `modelType: WINDOW_HEURISTIC_MODEL_TYPE` label is the only signal (set inside
  evaluateTelemetryVector at :756, :792). The ML status panel shows the model live (from
  sessionInfo) while the actual scores silently come from the heuristic whenever a single
  ONNX run errors — an honesty regression vs. the file's own stated goal.
- Fix: thread the error message into `inferenceNote` on the fallback path. ~10 LOC.

**[SVC-B5] LOW / P3 / S / none / Backlog — `evaluateTelemetryVectorsBatch` mutates histories even when the worker later fails, so z-score fallback and ONNX histories share the same buffer but the vectorHistories window may be stale relative to ONNX ticks**
- Evidence: `mlAnomalyDetectorService.ts:582-585` (ONNX history push) vs
  `evaluateTelemetryVector`'s separate `vectorHistories` (:741-744). When mode flips
  (worker dies mid-session), the z-score heuristic starts cold from the CURRENT value with
  an empty `vectorHistories` → 20-frame warm-up of `isAnomaly:false, anomalyScore:0`
  (:746-761) even though 80 frames of history exist in `histories`. Detection gap of
  ~8 s per 400 ms tick after every mode flip.
- Fix: on `disableWorker`, mirror recent `histories` into `vectorHistories` per subsystem.
  ~10 LOC.

**[SVC-B6] LOW / P3 / S / none / Backlog — `socketService` joins are keyed on regex-matched error messages**
- Evidence: `socketService.ts:399-404`: `onError` decides whether a gateway error fails the
  join via `/room|join|instructor|capacity|seat|valid/i` on `err.message`. A gateway error
  message change (server-side copy edit) silently breaks join rejection; and rate-limit
  noise containing the word "seat" (e.g. "seat rate exceeded") would fail joins wrongly.
  The comment at :397-398 acknowledges the scoping intent but the mechanism is fragile.
  Prefer error-code matching (`err.code`) once the gateway sets codes on all join errors.

**[SVC-B7] LOW / P3 / S / none / Backlog — `saraswatiToolUseService.check_fdir_rulebook` token matching matches substrings of rule IDs, producing false positives**
- Evidence: `saraswatiToolUseService.ts:207-217`. `tokens.some(t => rTrig.includes(t) ||
  rId.includes(t) || rAct.includes(t))` — a single token like `"a"` or `"is"` matches
  nearly every rule (e.g. `'isolate'.includes('a')`). Repro: query `what is wrong` → tokens
  `what`,`is`,`wrong` → `'is'` ⊂ `'isolate'`/`'is_error'`-style actions → all four
  isolate-phase rules returned as matches. Contrast with the D-10 intent router at
  :295-298 which at least distinguishes exact-word vs substring. Fix: require token
  length ≥ 4 or word-boundary regex like the router does.

### 1.3 PERFORMANCE

**[SVC-P1] MEDIUM / P2 / M / none / Sprint — single shared inference worker: one stuck ONNX `session.run` blocks ALL subsystems and the batch timeout is the only guard**
- Evidence: `mlAnomalyDetectorService.ts:383-407` — exactly ONE worker for all four
  detectors; the worker executes `runBatch` with `Promise.all` (`mlInference.worker.ts:133-142`)
  so a hung WASM run stalls every subsequent postMessage (the worker is single-threaded;
  requests queue). The 10 s steady-state timeout (:99) abandons the call client-side but
  the worker thread remains wedged; after 3 consecutive timeouts the sticky disable
  (:447-451) kills the path permanently for the session — a single poisoned model costs
  the entire ONNX path for all four subsystems even though three sessions are healthy.
- Session lifetime is otherwise well-managed: sessions cached per modelUrl
  (`mlInference.worker.ts:62-109`), rejected creations evicted for retry (:107), worker
  terminate on crash/timeout-excess (`mlAnomalyDetectorService.ts:410-425`).
- Fix options (in cost order): (a) per-subsystem round-robin across 2 workers;
  (b) per-model `session.close()` on repeated per-item errors with re-create (the worker
  currently never closes a session, so a corrupted session wedges forever); (c) accept and
  document. Effort: (a) ~50 LOC, (b) ~25 LOC.

**[SVC-P2] LOW / P3 / S / none / Backlog — `buildFeatures` allocates 5 intermediate arrays + a sort per feature vector per tick**
- Evidence: `mlAnomalyDetectorService.ts:511-547`: `history.map`, two `slice`s, two
  `reduce`s, a `[...win].sort()` and a `f.slice` — at 4 subsystems × 2.5 ticks/s this is
  negligible in absolute terms (< 100 µs) but the sort for median of 20 elements is
  wasteful; a fixed-size insertion or `Array.prototype` partial selection suffices.
  Cosmetic unless profiling shows otherwise. Do NOT optimize without a profile.

**[SVC-P3] LOW / P3 / S / none / Backlog — `telemetryExport.buildTelemetryCsv` does string concatenation in a loop over up to 600+120 rows**
- Evidence: `telemetryExport.ts:77-92`. Fine at current sizes (worst ~70 KB); switch to
  array-join only if export windows grow. Note the DOM path (`downloadTelemetryCsv`,
  :96-107) revokes the object URL after a fixed 2 s — on very slow downloads (mobile,
  dev-server stalls) the blob can be revoked before the save dialog completes; use a
  longer window or revoke on `a.onclick` completion. Trivial fix.

**[SVC-P4] LOW / P3 / M / none / Backlog — voice recognition: no leak of SpeechRecognition instances across modal toggles (verified), but `stop()` leaves the recognition object referenced until GC**
- Verified specifically: **PushToTalkSession instances do NOT leak.** `VoiceIOButton.tsx`
  creates one session per press (`startSession`, :97-134), sets `sessionRef.current =
  null` in all four terminal callbacks (onMatch :103, onNoMatch :119, onError :124,
  onEnd :129) AND in `stopSession` (:136-139), and the unmount effect (:159-164) calls
  `stopSession()` + `clearConfirmTimer()`. `PushToTalkSession.start()` creates a fresh
  `Ctor()` per burst (`voiceIOService.ts:360-361`) — one recognition object per burst,
  dropped when the session ref clears; `continuous: false` means the engine ends itself.
  The only retained reference after a burst is the closure held by the browser's
  recognition service until `onend` fires, which is engine-owned and unavoidable.
  Remaining nit: `voiceIOService.ts:377-379` — `onend` fires `events.onEnd()` but never
  nulls `this.recognition`; the recognition object stays reachable from the (already
  discarded) session instance until GC. Add `this.recognition = null` in onend for
  determinism.

### 1.4 CODE QUALITY / ARCHITECTURE / TECH DEBT

**[SVC-Q1] MEDIUM / P2 / M / none / Sprint — `mlAnomalyDetectorService.ts` is 833 lines, violating the 800 absolute-max and 400 target file limits; it mixes worker plumbing, feature engineering, statistics fallback, threshold policy and metadata parsing**
- Extract: `mlFeatureEngineering.ts` (buildFeatures, resolveNormalization,
  isUsableChannelStd, getTrainedChannelId — lines 122-188, 511-547),
  `mlZScoreFallback.ts` (evaluateTelemetryVector logic, 731-794), keep service =
  orchestration + worker plumbing. Pure mechanical extraction; tests already cover the
  seams (mlAnomalyDetectorService.test.ts, 42 tests).

**[SVC-Q2] LOW / P3 / S / none / Backlog — duplicate "room token mint" logic between socketService.getRoomToken and apiAuth.mintToken**
- Evidence: `socketService.ts:135-158` re-implements the `/api/auth/token` POST with its
  own cache (`roomTokenCache`) and no expiry tracking — the room token never proactively
  refreshes (compounding SVC-B1). Extract a shared `mintToken(opts)` in apiAuth with
  per-identity caches. Effort: ~30 LOC; reduces divergence risk.

**[SVC-Q3] LOW / P3 / S / none / Backlog — `voiceIOService` and `VoiceLoop.tsx` both hand-roll speechSynthesis wrappers with divergent mute semantics**
- Evidence: `voiceIOService.speak` (:229-243) respects only `audioManager.getIsMuted()`
  and hard-codes volume 0.9; `VoiceLoop.speakLoop` (VoiceLoop.tsx:136-158) has its own
  local muted/volume refs and utterance lifecycle tracking (A04 M2). Two cancel()
  call-sites with different guards. If both surfaces are active, voiceIO's
  `cancelQueuedSpeech()` (global cancel, :246-252) **will silence VoiceLoop's utterances**
  — the exact cross-window bug A04 M2 fixed within VoiceLoop, still present across the
  two modules. Fix: share one utterance-tracking TTS utility; voiceIO's cancel should
  count its own live utterances like VoiceLoop does. Effort: ~40 LOC.

**[SVC-Q4] LOW / P3 / S / none / Backlog — `federatedLearningService.trainLocal` logs a `console.warn` on every sub-50-sample call; under normal startup this fires repeatedly**
- Evidence: `federatedLearningService.ts:167-170`. Called per training tick; convert to a
  once-per-session warn or a returned status. Same pattern at :189-192, :250, :265.

**[SVC-Q5] LOW / P3 / S / none / Backlog — `saraswatiToolUseService` embeds a hardcoded rule table inline (:197-203) duplicating the FDIR rulebook sources in scenarios/**
- Two sources of truth for FOD rules (ids FOD-ADCS-01 etc. here vs scenario YAML
  rulebook). Route `check_fdir_rulebook` through the compiled scenario rulebook so pack
  authors can extend the co-pilot's knowledge. Effort: ~30 LOC + wire-through.

---

## 2. ENHANCEMENTS & MODIFICATIONS (per service)

### apiAuth.ts
- **E-A1 Wake-aware expiry guard**: expose `ensureFreshToken()` that listens to
  `visibilitychange`/`online` and re-mints when expiry has passed; REST paths then never
  see a 401 after sleep. Trade-off: one extra mint per wake; benefits: removes SVC-B1's
  REST half.
- **E-A2 Token expiry from JWT payload**: decode the `exp` claim client-side (no
  verification needed — expiry is not a security decision, only a hint) so servers that
  omit `expiresInSeconds` still get accurate proactive refresh instead of the 90 min
  fallback (:57-59).

### socketService.ts
- **E-S1 Rebuild-on-token-change**: re-create the socket when the minted token differs
  from the handshake token (closes SVC-B1). Approach: track the token used at connect;
  on reconnect-with-different-token, `socket.disconnect(); socket = io(..., { auth: {
  token: fresh } })`. Benefits: self-healing rooms; trade-off: a 1-frame mirror gap.
- **E-S2 Typed error codes over regex**: request the gateway stamp `code` on every
  join-related error; replace the :401 regex.
- **E-S3 Emit acknowledgement for host_state**: current `sendHostState` is fire-and-forget
  at 10 Hz (:418-420); add a lightweight seq counter so consumers can detect gaps
  instead of the gateway-only dedup.

### mlAnomalyDetectorService.ts + worker
- **E-M1 Thread fallback reasons into `inferenceNote`** (SVC-B4) — the honest-mode
  contract the file already establishes, completed.
- **E-M2 Session eviction/recreate on repeated per-model failure** (SVC-P1b).
- **E-M3 Warm-up history seeding** (SVC-B5) so mode flips don't blind the fallback for
  20 frames.
- **E-M4 Optional batch across time**: coalesce the 400 ms tick with any stray
  `evaluateTelemetryVectorAsync` callers into the same batch window (the shim already
  routes through the batch path at :713-722, so this is mostly documentation).

### voiceIOService.ts
- **E-V1 Shared TTS utility with utterance counting** (SVC-Q3) — prevents the
  voiceIO↔VoiceLoop cross-cancel.
- **E-V2 Multi-alternative confirm resolution**: `maxAlternatives: 3` is already set
  (:365) but `tryResolveConfirmWord` tests only the raw transcript (:271-278); pass all
  3 alternatives so "confirm" heard as "the firm" still resolves. Small win in noisy
  ops rooms.
- **E-V3 Configurable rate/volume/voice**: expose setter used by both TTS surfaces.

### scenarioPackService.ts
- **E-SC1 Retry-with-fresh-token on 401 for deleteScenarioPack** (:109-116 returns false
  on 401 without the clearApiToken+retry dance that publishScenarioPack does at :96).
  Inconsistent auth recovery between the two write paths.
- **E-SC2 Cache packs with ETag/If-None-Match** to avoid refetching the full YAML set on
  every library refresh.

### liveTelemetryService.ts
- **E-L1 Uniform timeouts on all `API_BASE` fetches** (SVC-B3).
- **E-L2 Backoff + jitter on NOAA fetches**: the 30 s client rate-limit windows
  (:275, :303) are fixed-cadence; add exponential backoff on consecutive failures to be
  a good SWPC citizen and survive transient 429 storms.
- **E-L3 Replace the `opssatFrameIndex % length` modulo cycling** (:383-388) with a
  prefetch-ahead ring: the current design awaits a page refresh exactly at the boundary
  (see SVC-B3); a 2-page prefetch removes the boundary stall entirely.

### telemetryExport.ts
- **E-T1 CSV sanitization** (SVC-S1) + unit tests for hostile timestamp fallbacks.
- **E-T2 Streaming export for large windows**: when export spans grow beyond the 600
  frame ring, generate via `ReadableStream` → blob so memory stays bounded.

### federatedLearningService.ts
- **E-F1 Once-per-session warnings** (SVC-Q4).
- **E-F2 Round contribution idempotency key**: include a client-generated
  `contributionId` so a retried POST after a network error cannot double-count a
  contribution in the gateway's FedAvg.

### saraswatiToolUseService.ts
- **E-SR1 Rulebook from compiled scenarios** (SVC-Q5).
- **E-SR2 Word-boundary token matching** (SVC-B7).
- **E-SR3 Real proxy wiring behind the existing JWT**: AICoPilotModal already tries
  `/api/ai/saraswati` first (AICoPilotModal.tsx:124-131) with the local router as
  fallback — the service contract is ready for a genuine model stream; document the
  SSE schema the local generator must mirror so the swap is drop-in.

---

## 3. ADVANCED FEATURES

- **A1 WebTransport/WebCodecs telemetry channel**: replace socket.io polling fallback
  (SVC-S3) with WebTransport for the 10 Hz mirror stream where the proxy supports HTTP/3;
  falls back to WebSocket. Unidirectional server→client streams map 1:1 onto mirror_state.
- **A2 Streaming inference batching with SharedArrayBuffer**: move feature vectors into a
  preallocated SAB ring shared with the worker (transferable-free, zero-copy), enabling
  sub-ms tick inference and removing per-batch Float32Array clones
  (`mlInference.worker.ts` postMessage serialization). Requires cross-origin isolation
  headers — a deployment prerequisite.
- **A3 Multi-language voice grammar**: parameterize `VOICE_COMMAND_PHRASES` + recognizer
  `lang` (:363) with per-locale phrase tables and a phonetic matcher (double-metaphone)
  instead of raw Levenshtein, which over-matches for non-English confusables. Keep the
  confirm-guardrail semantics unchanged (they are language-agnostic edit distances).
- **A4 Real Yamms/OpenC3 telemetry client**: an adapter implementing the
  `liveTelemetryService` public surface (`fetchLiveStreams`, `getNextEsaTelemetryFrame`,
  `fetchFleetTles`) backed by Yamcs REST/WebSocket or OpenC3 COSMOS Script API, selected
  by config. The boundary validation layer (D-09/D-52 helpers, :64-132) is exactly the
  right place to enforce real-ground-software schemas.
- **A5 Wake-word / continuous listening mode** for hands-busy rehearsal (optional,
  opt-in, continuous=false semantics preserved via phrase-end detection), with the same
  grammar post-filter so the security posture (voice never invents commands) is kept.

## 4. NEW ADDITIONS (practical new services)

- **N1 `groundIngestBridgeService.ts`**: a thin adapter that takes Yamcs/OpenC3/C2SDS
  parameter updates (via WS) and feeds the twin's snapshot ingest + the existing
  validation helpers — turns the rehearsal console into a live-ops shadow console.
  Reuses `liveTelemetryService` validators.
- **N2 `serviceHealthService.ts`**: aggregates worker liveness
  (`initInFlight`, `workerDisabled`), token expiry (`getApiTokenExpiresInMs`), room
  connection state, and dataset presence (`probeDatasetPresence`) into one status
  snapshot for the operator header — today each surface polls its own service.
- **N3 `telemetryExportChunker`**: export scheduling for long rehearsals (rolling
  hourly CSVs + a manifest), building on E-T2.
- **N4 `voiceGrammarPackService.ts`**: loadable phrase packs (per-mission, per-spacecraft
  command sets) compiled from scenario YAML — extends the closed-vocabulary guarantee
  to scenario-defined commands without opening free text.

## 5. VERIFICATION & TESTING

### Current coverage (counts are `it(`/`test(` occurrences in src/web/tests/unit/)
| Service | Test file | Tests |
|---|---|---|
| mlAnomalyDetectorService | mlAnomalyDetectorService.test.ts | 42 |
| liveTelemetryService | liveTelemetryService.test.ts | 34 |
| socketService | socketService.test.ts | 22 |
| voiceIOService | voiceIO.test.ts (grammar, confirm state machine, cumulative results, annunciation) | 18 |
| saraswatiToolUseService | saraswatiToolUseService.test.ts | 18 |
| federatedLearningService | federatedLearningService.test.ts | 16 |
| mlWorkerProtocol | mlWorkerProtocol.test.ts (bookkeeper, label domain) | 15 |
| scenarioPackService | scenarioPackService.test.ts | 14 |
| apiAuth | apiAuth.test.ts (getApiToken, ENH-06 refresh, clearApiToken, expiry) | 13 |
| telemetryExport | telemetryCsv.test.ts (pure helpers only) | 4 |
| **mlInference.worker.ts** | **none** (only the protocol bookkeeper is tested) | 0 |

### Gaps (ranked)
1. **SVC-B1 wake/re-auth path**: no test drives `getApiToken()` across a simulated expiry
   followed by a socket reconnect; apiAuth.test.ts covers the lazy refresh but not the
   socket's cached-auth-payload interaction.
2. **Worker crash/timeout stickiness** (M5/A12): disableWorker /
   consecutiveWorkerTimeouts logic is untested at the service level (needs a Worker mock;
   jsdom has none — a `Worker` stub injecting onmessage/onerror would exercise
   :400-455).
3. **CSV injection/sanitization**: no test feeds a hostile `snapshot.timestamp` or
   leading `=` cell into buildHistoryCsvRow (add with E-T1).
4. **voiceIO**: no test for `setAnnunciation(false→true→false)` subscription lifecycle
   (SVC-B2), nor cross-surface cancel behavior (SVC-Q3).
5. **scenarioPackService.deleteScenarioPack**: 401-retry inconsistency (E-SC1) untested.
6. **liveTelemetryService**: refreshOpssatCache offset/pagination has the C-3 fix tested;
   the no-timeout hang (SVC-B3) and boundary-await stall (E-L3) are untestable without
   timer/abort mocks.
7. **saraswatiToolUseService**: token-matching false positives (SVC-B7) — add a
   "what is wrong" → expect no rule match regression test when fixed.
8. **telemetryExport.downloadTelemetryCsv**: zero coverage (DOM path); jsdom can assert
   URL.createObjectURL was called and the blob content matches buildTelemetryCsv.

### Specific assessments requested by the audit brief
- **Does mlInference.worker terminate cleanly on error?** The worker itself never throws
  out of `handleRequest` (all paths return `{type:'error'}`, mlInference.worker.ts:144-165),
  so it stays alive for correctable errors. Session-creation rejection is evicted for
  retry (:101-108). Crash-termination is the MAIN thread's job: `onerror`/`onmessageerror`
  → `disableWorker` → `worker.terminate()` (mlAnomalyDetectorService.ts:400-404, 410-425).
  Residual risk: a hang inside WASM `session.run` produces neither response nor onerror —
  only the 10 s client timeout (×3 sticky) reclaims the path; the wedged worker thread
  persists until disableWorker terminates it. Acceptable, but per-model session
  close/recreate (E-M2) would preserve the healthy 3 of 4 detectors.
- **Does voiceIOService leak SpeechRecognition instances across modal toggles?** No
  (verified above, SVC-P4): per-burst instances, all terminal callbacks clear the session
  ref, unmount stops and clears the timer. Annunciation mute subscription is a one-way
  ratchet (SVC-B2) — subscription, not recognition, leak.
- **Is telemetryExport vulnerable to CSV injection?** Currently not exploitable through
  the numeric cells (all `.toFixed()` output), but two latent vectors exist: the raw
  unparseable-timestamp passthrough (SVC-S1) and missing defensive cell sanitization for
  any future non-numeric column. Fix is ~20 LOC.
- **JWT refresh when the tab sleeps**: proactive refresh is lazy-only; REST paths
  self-heal on the first post-wake call, but the room socket reconnects with its original
  auth payload and its single auth-retry budget can be exhausted by post-wake handshake
  failures, wedging the room until manual disconnect (SVC-B1, full repro above).
