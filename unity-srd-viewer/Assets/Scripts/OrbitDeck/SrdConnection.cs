// OrbitDeck SRD Viewer — the OrbitDeck room connection.
//
// A socket.io v4 client over Unity's built-in WebSocket (System.Net.WebSockets
// .ClientWebSocket — ZERO third-party Unity packages), speaking the Engine.IO
// v4 wire protocol the OrbitDeck server (socket.io ^4.7.5 / engine.io ~6.6.0)
// expects.
//
// ── Wire protocol (verified frame-for-frame against the real server — see
//    tools/srd-protocol-check/README.md and the reference client at
//    src/web/node_modules/{socket.io-client,engine.io-client,socket.io-parser}/
//    build/esm/). Every frame is a single text message; the leading digit is
//    the Engine.IO packet type, and a "message" frame ('4') carries a nested
//    socket.io packet whose OWN leading digit is the socket.io PacketType. ──
//
//   Engine.IO layer (leading digit):
//     client  "0"                        -> Engine.IO open request
//     server  0{"sid":..,"pingInterval":25000,"pingTimeout":20000,"maxPayload":..}
//                                                    -> Engine.IO open
//     both    "2" / "3"                  -> Engine.IO PING / PONG
//     server  "1"                        -> Engine.IO CLOSE (transport closed)
//     both    "4<socket.io packet>"      -> an Engine.IO MESSAGE (socket.io)
//
//   socket.io v4 layer (PacketType, the digit right after the '4'):
//     client  40{"token":<jwt>}          -> CONNECT (auth handshake)
//     server  40{"sid":..}               -> CONNECT ACK (namespace connected)
//     server  44{"message":..}           -> CONNECT_ERROR (auth refused)
//     both    42["event", ...args]       -> EVENT   (the JSON array starts at
//                                              rest[1] — see HandleFrame)
//     client  41                         -> DISCONNECT (close the namespace)
//
// ── HEARTBEAT (the bug this file was fixed for). In Engine.IO v4 the SERVER
//    OWNS the heartbeat: the server sends a bare "2" (ping) every
//    pingInterval and closes the socket if it does not get a bare "3" (pong)
//    within pingTimeout. Reference: engine.io build/socket.js onOpen()
//    ("in protocol v4, the server sends a ping, and the client answers with a
//    pong"), schedulePing()/resetPingTimeout(); the client side answers in
//    engine.io-client build/esm/socket.js _onPacket() case "ping" ->
//    _sendPacket("pong"). There is NO client-initiated ping in v4, and a bare
//    "40" is a socket.io CONNECT — sending one on an already-connected session
//    hits the "invalid state (packet type: 0)" branch of socket.io
//    dist/client.js ondecoded() and the server CLOSES the connection. The
//    earlier revision of this file sent "40" as a client "heartbeat" and was
//    dropped by the server every ~25 s. It now only answers "2" -> "3".
//
// The viewer is a TRAINEE SEAT: it mints a trainee token (POST /api/auth/token
// {"role":"trainee"} — an anonymous mint; the server assigns the identity, no
// secret needed — see server.ts /api/auth/token), emits "join_room"
// { roomId, spacecraftId?, scenarioId? }, and receives "mirror_state"
// { state, alarms, missionTimeSeconds, from, ts } relayed from the host
// console. It never runs physics and never claims the host seat — the web
// console stays the single source of truth; this viewer renders the live twin.
//
// Reconnect mirrors the web client (socketService.ts): 1000 ms delay growing x2
// to a 5000 ms cap, reset on a clean connect.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Networking;

namespace OrbitDeck.SrdViewer
{
    public enum SrdConnState { Disconnected, Connecting, Connected, Reconnecting }

    [Serializable]
    public class SrdConnectionConfig
    {
        // Base URL of the OrbitDeck server, e.g. "http://192.168.1.10:4000".
        // Resolution order at connect time (SrdConnection.ResolveServerBaseUrl):
        // ORBITDECK_SERVER_URL env var > this serialized value > built-in default.
        public string serverBaseUrl = "http://localhost:4000";
        public string roomId = "room-1";
        public string spacecraftId = ""; // optional; one of the server's ALLOWED_SPACECRAFT_IDS
        public string scenarioId = "";   // optional; one of the server's ALLOWED_SCENARIOS
    }

    public class SrdConnection : MonoBehaviour
    {
        public event Action<RdwMirrorState> OnMirrorState;
        public event Action<string> OnStatus;       // human-readable status line
        public event Action<string> OnServerError;  // server "error" event message
        public event Action<SrdConnState> OnState;

        [SerializeField] private SrdConnectionConfig config = new SrdConnectionConfig();

        // The last good snapshot. The renderer keeps displaying this through
        // brief disconnects (the web twin holds lastState the same way), so a
        // 200 ms network blip does not blank the display.
        public RdwState LastState { get; private set; }
        // double, not float: this holds a UtcNow epoch-ms (~1.7e12); a float32
        // only carries ~7 significant digits, so it would be accurate to only
        // ~±1000 s and unusable as a wall-clock. (Flagged by the protocol lane;
        // the mirror `ts` is a separate `long` in RdwMirrorState.)
        public double LastStateArrivedAtUtc { get; private set; }

        public SrdConnState State => _state;

        private enum Handshake { AwaitingEngineOpen, AwaitingSocketConnect, InRoom }
        private Handshake _hs = Handshake.AwaitingEngineOpen;
        private SrdConnState _state = SrdConnState.Disconnected;

        private ClientWebSocket _ws;
        private Thread _readThread;
        private volatile bool _running;
        private bool _disposed;

        private string _token;
        private string _resolvedBaseUrl;     // set at each DoConnect; names the endpoint in failure logs
        private double _reconnectAtUtcMs;       // next reconnect attempt
        private int _reconnectDelayMs = 1000;   // grows x2, capped at 5000
        private bool _roomJoined;
        private bool _connectInFlight;          // F5: at most one DoConnect at a time
        private int _connectGeneration;         // F5: token a coroutine checks to know it was abandoned
        private double _connectStartedAtUtcMs;  // F4: handshake-watchdog start
        private const int HANDSHAKE_TIMEOUT_MS = 20000; // F4: DoConnect -> InRoom bound
        private const int MINT_TIMEOUT_MS = 10000;      // F4: token-mint bound

        // F6: ClientWebSocket forbids overlapping SendAsync calls. Serialize
        // sends through a single pending Task guarded by _sendLock.
        private Task _pendingSend;
        private readonly object _sendLock = new object();

        private readonly StringBuilder _netBuffer = new StringBuilder(64 * 1024);
        private readonly Queue<Action> _mainActions = new Queue<Action>();
        private readonly object _lock = new object();

        // ------------------------------------------------------------------

        public void Configure(SrdConnectionConfig c) { if (c != null) config = c; }

        // Endpoint resolution, read at connect time so an operator can point a
        // built player at the server host without a scene edit:
        //   1. ORBITDECK_SERVER_URL env var (trimmed; whitespace-only ignored)
        //   2. the serialized config value (scene/prefab/bootstrap)
        //   3. built-in default below (only when the serialized value is empty)
        public static string ResolveServerBaseUrl(string configured)
        {
            string env = null;
            try { env = Environment.GetEnvironmentVariable("ORBITDECK_SERVER_URL"); } catch { env = null; }
            if (!string.IsNullOrWhiteSpace(env)) return env.Trim().TrimEnd('/');
            if (!string.IsNullOrWhiteSpace(configured)) return configured.Trim().TrimEnd('/');
            return "http://localhost:4000";
        }

        public void StartConnection()
        {
            if (_state != SrdConnState.Disconnected && _state != SrdConnState.Reconnecting) return;
            if (_connectInFlight) return; // F5: never start a second connect
            _disposed = false;
            _reconnectDelayMs = 1000;
            StartCoroutine(DoConnect());
        }

        public void StopConnection()
        {
            _disposed = true;
            TearDownTransport();
            _connectInFlight = false; // allow a future StartConnection
            SetState(SrdConnState.Disconnected);
            SetStatus("Disconnected.");
        }

        // ---- connect (mint -> ws -> engine open -> socket connect -> join) --

        private IEnumerator DoConnect()
        {
            _connectInFlight = true; // F5: guard against duplicate coroutines
            int myGen = ++_connectGeneration; // F5: a newer connect/teardown bumps this; if it changes while we are suspended between yields, we were abandoned and must stop.
            _connectStartedAtUtcMs = UtcNowMs(); // F4: watchdog arm
            SetState(_state == SrdConnState.Reconnecting ? SrdConnState.Reconnecting : SrdConnState.Connecting);
            _hs = Handshake.AwaitingEngineOpen;
            _roomJoined = false;
            _resolvedBaseUrl = ResolveServerBaseUrl(config.serverBaseUrl);
            SetStatus("Minting trainee token from " + _resolvedBaseUrl + "…");

            // 1. Mint a trainee token. F4/F19: poll the UnityWebRequest op with
            //    `yield return null` + a Stopwatch deadline instead of the bare
            //    `while (!op.isDone) yield return op` (no bound) — the same
            //    pattern is used for the WS connect below (replacing `.Wait()`).
            string mintUrl = _resolvedBaseUrl + "/api/auth/token";
            var mint = new UnityWebRequest(mintUrl, "POST");
            mint.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes("{\"role\":\"trainee\"}"));
            mint.downloadHandler = new DownloadHandlerBuffer();
            mint.SetRequestHeader("Content-Type", "application/json");
            var mintOp = mint.SendWebRequest();
            var mintSw = Stopwatch.StartNew();
            while (!mintOp.isDone && mintSw.ElapsedMilliseconds < MINT_TIMEOUT_MS)
                yield return null;
            if (myGen != _connectGeneration) yield break; // F5: abandoned while minting
            if (!mintOp.isDone)
            {
                // No HTTP response within the bound: host unreachable, wrong
                // port, or TLS rejected before any response. Name the endpoint
                // so a localhost default on a separate display PC is obvious.
                SetStatus("Token mint timed out (" + MINT_TIMEOUT_MS + " ms) against " + mintUrl +
                    " — server unreachable or TLS rejected; check ORBITDECK_SERVER_URL / scene serverBaseUrl.");
                AbortMint(mint);
                if (IsCurrentConnect(myGen)) { TearDownTransport(); ScheduleReconnect("mint timeout"); }
                yield break;
            }
            if (mint.result != UnityWebRequest.Result.Success)
            {
                // mint.error carries the transport detail UnityWebRequest
                // knows (DNS failure, connection refused, TLS/cert errors);
                // responseCode 0 means no HTTP response was ever received.
                SetStatus("Token mint failed against " + mintUrl + ": HTTP " + mint.responseCode +
                    (mint.responseCode == 0 ? " (no HTTP response)" : "") +
                    " — " + mint.error + " — " + mint.downloadHandler.text);
                if (IsCurrentConnect(myGen)) ScheduleReconnect("mint HTTP " + mint.responseCode);
                yield break;
            }
            try
            {
                var doc = (Dictionary<string, object>)MiniJson.Parse(mint.downloadHandler.text);
                _token = (string)doc["token"];
            }
            catch (Exception e)
            {
                SetStatus("Token mint: unparseable response from " + mintUrl + " (" + e.Message + ")");
                if (IsCurrentConnect(myGen)) ScheduleReconnect("bad mint json");
                yield break;
            }

            // 2. Open the Engine.IO websocket. F19: poll the ConnectAsync Task
            //    with `yield return null` + a stopwatch instead of
            //    `task.Wait(10000)` (which blocked the main thread for up to 10 s).
            string wsUrl = _resolvedBaseUrl
                .Replace("http://", "ws://").Replace("https://", "wss://")
                + "/socket.io/?EIO=4&transport=websocket";
            SetStatus("Opening WebSocket…");
            _ws = new ClientWebSocket();
            _running = true;
            _netBuffer.Length = 0;
            bool opened = false;
            Task connectTask = null;
            string wsFailDetail = null; // inner exception type/message from the connect attempt, for diagnosis
            var wsSw = Stopwatch.StartNew();
            try { connectTask = _ws.ConnectAsync(new Uri(wsUrl), CancellationToken.None); }
            catch (Exception e) { wsFailDetail = e.GetType().Name + ": " + e.Message; }
            if (connectTask != null)
            {
                while (!connectTask.IsCompleted && wsSw.ElapsedMilliseconds < 10000)
                    yield return null;
                if (connectTask.IsCompletedSuccessfully && _ws.State == WebSocketState.Open) opened = true;
                else if (connectTask.IsFaulted && connectTask.Exception != null)
                {
                    // Walk to the innermost cause so a TLS/cert rejection
                    // (AuthenticationException chain) is named, not hidden
                    // behind the aggregate. No validation callback is added —
                    // that is a deliberate security decision, out of scope here.
                    var inner = connectTask.Exception;
                    while (inner.InnerException != null && inner.InnerException is AggregateException) inner = inner.InnerException;
                    var cause = inner.InnerException ?? inner;
                    wsFailDetail = cause.GetType().Name + ": " + cause.Message;
                }
                else if (!connectTask.IsCompleted)
                    wsFailDetail = "connect timed out after 10 s";
            }
            if (myGen != _connectGeneration) { if (_ws != null) { try { _ws.Abort(); } catch { } } yield break; } // F5: abandoned while connecting — abort only our own socket
            if (!opened)
            {
                SetStatus("WebSocket connect failed (" + wsUrl + ")" +
                    (!string.IsNullOrEmpty(wsFailDetail) ? " — " + wsFailDetail : "") +
                    ". Showing simulated telemetry until the live server connects; check ORBITDECK_SERVER_URL / scene serverBaseUrl.");
                TearDownTransport();
                ScheduleReconnect("ws connect");
                yield break;
            }

            _readThread = new Thread(ReadLoop);
            _readThread.IsBackground = true;
            _readThread.Start();

            // 3. Engine.IO open request. The server answers 0{json} (handled on
            //    the main thread: it advances the handshake). F5: the in-flight
            //    flag is deliberately kept set here — the handshake has not
            //    completed, so a second DoConnect must not start. It is cleared
            //    on every exit path: mint fail (above), ws fail (above),
            //    AwaitingSocketConnect watchdog (Update), CONNECT_ERROR
            //    (HandleFrame), engine close '1' (HandleFrame), InRoom
            //    (HandleFrame), and StopConnection/TearDown.
            SendText("0");
        }

        private static void AbortMint(UnityWebRequest r) { try { r.Abort(); } catch { } }

        // F5: true only while THIS DoConnect attempt is still the current one.
        // A newer connect (or StopConnection/OnDestroy) bumps _connectGeneration;
        // once that happens this coroutine is abandoned and must NOT touch _ws or
        // schedule its own reconnect — the newer connect owns those.
        private bool IsCurrentConnect(int myGen) => myGen == _connectGeneration;

        // ---- background read loop ------------------------------------------

        private void ReadLoop()
        {
            var buf = new byte[64 * 1024];
            while (_running && _ws != null && _ws.State == WebSocketState.Open)
            {
                WebSocketReceiveResult r;
                try
                {
                    r = _ws.ReceiveAsync(new ArraySegment<byte>(buf), CancellationToken.None).GetAwaiter().GetResult();
                }
                catch { break; }
                if (r.MessageType == WebSocketMessageType.Close) break;
                // F7: accumulate fragments until EndOfMessage. A single
                // socket.io EVENT (mirror_state carries the full SatelliteState
                // + alarms, tens of KB) can arrive as multiple 64 KB TCP reads
                // or be split by the transport; dispatching a partial frame
                // makes MiniJson throw and the mirror is silently dropped.
                // Engine.IO v4 over websocket: one text message == one frame,
                // so the EndOfMessage boundary is the frame boundary.
                if (r.Count > 0)
                {
                    lock (_lock)
                        _netBuffer.Append(Encoding.UTF8.GetString(buf, 0, r.Count));
                    if (r.EndOfMessage)
                    {
                        string frame;
                        lock (_lock)
                        {
                            frame = _netBuffer.ToString();
                            _netBuffer.Length = 0;
                        }
                        if (frame.Length > 0) EnqueueMain(HandleFrame, frame);
                    }
                }
            }
            if (_running && !_disposed && _ws != null)
            {
                // F20: SetStatus fires OnStatus subscribers — must run on the
                // main thread (a subscriber touching a Unity API off-thread
                // would break). Route through EnqueueMain like the adjacent
                // ScheduleReconnect already does.
                EnqueueMain(() =>
                {
                    SetStatus("Connection lost — reconnecting…");
                    ScheduleReconnect("transport closed");
                });
            }
            TearDownTransport();
        }

        // ---- frame dispatch (main thread) -----------------------------------

        private void HandleFrame(string frame)
        {
            if (frame.Length == 0) return;
            char t = frame[0];

            // F21: Engine.IO CLOSE frame (a bare "1") — the server tore the
            // transport down. Reconnect. (The WS-level close is also caught in
            // ReadLoop; this is the in-band engine close.)
            if (frame == "1") { TearDownTransport(); ScheduleReconnect("engine close"); return; }

            if (t == '0')
            {
                // Engine.IO open: 0{"sid":..,"pingInterval":..}
                if (_hs == Handshake.AwaitingEngineOpen)
                {
                    _hs = Handshake.AwaitingSocketConnect;
                    // socket.io v4 connect with auth: 40{"token":<jwt>}.
                    SendText("40" + MiniJson.Serialize(new Dictionary<string, object> { { "token", _token } }));
                }
                return;
            }

            if (t == '2')
            {
                // Engine.IO PING (server-initiated in v4) — answer with a bare
                // PONG "3". This handler runs in ALL handshake states, because
                // the server starts pinging as soon as the Engine.IO socket is
                // open (before/while the socket.io CONNECT completes). This is
                // the ONLY heartbeat the client must implement.
                SendText("3");
                return;
            }

            if (t == '3')
            {
                // Engine.IO PONG — we only ever send pongs, so the server
                // never pongs us. Ignore (tolerated for robustness).
                return;
            }

            if (t == '4')
            {
                string rest = frame.Substring(1); // the socket.io packet
                if (_hs == Handshake.AwaitingSocketConnect)
                {
                    // F4: handshake watchdog — if the server accepted the
                    // Engine.IO open but never sends the socket.io CONNECT (or
                    // a CONNECT_ERROR), do not hang on an open-but-useless
                    // socket forever.
                    if (UtcNowMs() - _connectStartedAtUtcMs > HANDSHAKE_TIMEOUT_MS)
                    {
                        SetStatus("Handshake timed out (" + HANDSHAKE_TIMEOUT_MS + " ms).");
                        TearDownTransport();
                        ScheduleReconnect("handshake timeout");
                        return;
                    }
                    if (rest == "0" || rest.StartsWith("0{") || rest.StartsWith("0["))
                    {
                        // socket.io CONNECT ack (40{"sid":..}) — we are connected.
                        _reconnectDelayMs = 1000; // reset on clean connect
                        SetState(SrdConnState.Connected);
                        SetStatus("Connected. Joining " + config.roomId + "…");
                        _hs = Handshake.InRoom;
                        if (!_roomJoined) EmitJoinRoom();
                        _connectInFlight = false; // F5: handshake complete
                        return;
                    }
                    // F4: socket.io CONNECT_ERROR (44{"message":..}) — the auth
                    // middleware refused the token. The old code fell through
                    // here (rest starts "4{" -> matched no branch -> _hs !=
                    // InRoom -> return) and hung forever. Surface the reason
                    // and reconnect.
                    if (rest.StartsWith("4{"))
                    {
                        string msg = "auth rejected";
                        try
                        {
                            var e = (Dictionary<string, object>)MiniJson.Parse(rest.Substring(1));
                            if (e["message"] is string m && !string.IsNullOrEmpty(m)) msg = m;
                        }
                        catch { /* keep default */ }
                        SetStatus("Server rejected the connection: " + msg);
                        TearDownTransport();
                        ScheduleReconnect("connect_error: " + msg);
                        return;
                    }
                    // Any other socket.io frame before the CONNECT ack: ignore.
                    return;
                }
                if (_hs != Handshake.InRoom) return;
                // F21: server socket.io DISCONNECT (a bare "1" on the namespace) —
                // the server dropped this namespace (e.g. connectionStateRecovery
                // or an admin close). Reconnect. (The engine-level "1" is handled
                // at the top of this method.)
                if (rest == "1") { TearDownTransport(); ScheduleReconnect("server close"); return; }
                // socket.io EVENT: rest = `2["name", ...args]`. The '2' is the
                // socket.io EVENT PacketType; the JSON argument array starts at
                // rest[1] (the '['). The reference parser (socket.io-parser
                // build/esm/index.js decodeString) reads it with str.substr(1)
                // after the type byte — i.e. rest.Substring(1), NOT (2).
                // The earlier revision used Substring(2), which dropped the '['
                // and made MiniJson fail on EVERY event — the viewer never
                // rendered mirror_state even on a healthy connection.
                if (rest.StartsWith("2["))
                {
                    HandleSocketEvent(rest.Substring(1));
                }
                return;
            }
        }

        private void EmitJoinRoom()
        {
            var payload = new Dictionary<string, object> { { "roomId", config.roomId } };
            if (!string.IsNullOrEmpty(config.spacecraftId)) payload["spacecraftId"] = config.spacecraftId;
            if (!string.IsNullOrEmpty(config.scenarioId)) payload["scenarioId"] = config.scenarioId;
            SendText("42[\"join_room\", " + MiniJson.Serialize(payload) + "]");
            _roomJoined = true;
        }

        private void HandleSocketEvent(string json)
        {
            object parsed;
            try { parsed = MiniJson.Parse(json); }
            catch
            {
                SetStatus("Bad socket.io event frame: " + json.Substring(0, Math.Min(80, json.Length)));
                return;
            }
            if (!(parsed is List<object> evt) || evt.Count < 2) return;
            if (!(evt[0] is string name)) return;

            if (name == "mirror_state")
            {
                if (!(evt[1] is Dictionary<string, object> arg)) return;
                var mirror = JsonUtility.FromJson<RdwMirrorState>(MiniJson.Serialize(arg));
                if (mirror == null || mirror.state == null) return;
                LastState = mirror.state;
                LastStateArrivedAtUtc = UtcNowMs();
                OnMirrorState?.Invoke(mirror);
            }
            else if (name == "error")
            {
                string msg = FormatServerErr(evt[1]);
                SetStatus("Server: " + msg);
                OnServerError?.Invoke(msg);
            }
            // Other events (session_state_update, anomaly_triggered, telemetry_*)
            // are not needed for the spatial render; the alarm annunciation uses
            // the `alarms` array that travels inside mirror_state.
        }

        // SRD-13: format the gateway `error` payload (RoomErrorPayload
        // {code?, message?, details?}) for the display. Code wins; a bare
        // message is prefixed; a legacy bare string is kept; nothing matches
        // the pre-fix "server error" default. Pinned by
        // SrdConnectionErrorFormatTests.
        public static string FormatServerErr(object payload)
        {
            if (payload is string s && !string.IsNullOrEmpty(s)) return "server error: " + s;
            if (payload is Dictionary<string, object> err)
            {
                string code = err.TryGetValue("code", out var c) ? c as string : null;
                string message = err.TryGetValue("message", out var m) ? m as string : null;
                // Defense-in-depth: roomAdmission.ts returns {code, reason}; the
                // join gate maps reason -> message before emitting today
                // (server.ts:3168), but honour a bare `reason` too so the
                // operator is never shown a code alone on a future path.
                if (string.IsNullOrEmpty(message) && err.TryGetValue("reason", out var r)) message = r as string;
                if (!string.IsNullOrEmpty(code) && !string.IsNullOrEmpty(message)) return code + ": " + message;
                if (!string.IsNullOrEmpty(code)) return code;
                if (!string.IsNullOrEmpty(message)) return "server error: " + message;
            }
            return "server error";
        }

        // ---- reconnect (main thread) ----------------------------------------
        //
        // NOTE (heartbeat removed): the old Update() here also sent a client-
        // initiated "40" every _pingIntervalMs as a "heartbeat". That was
        // wrong — in Engine.IO v4 the server owns the ping (see the header). A
        // bare "40" is a socket.io CONNECT; the server closes a session that
        // sends a second CONNECT (socket.io dist/client.js ondecoded,
        // "invalid state (packet type: 0)"). The only client heartbeat duty is
        // answering the server's "2" with "3" (HandleFrame).

        private void Update()
        {
            if (_state == SrdConnState.Reconnecting && !_disposed && !_connectInFlight && UtcNowMs() >= _reconnectAtUtcMs)
                StartCoroutine(DoConnect());
            // F4: handshake watchdog — cover the AwaitingSocketConnect hang
            // that the in-handler check misses when no frame arrives (e.g. the
            // server accepted the engine open and is silent). Only acts while a
            // connect is in flight and has not reached InRoom.
            if (_connectInFlight && _hs != Handshake.InRoom &&
                UtcNowMs() - _connectStartedAtUtcMs > HANDSHAKE_TIMEOUT_MS)
            {
                SetStatus("Handshake timed out (" + HANDSHAKE_TIMEOUT_MS + " ms).");
                _connectInFlight = false;
                TearDownTransport();
                ScheduleReconnect("handshake timeout");
            }
        }

        private void ScheduleReconnect(string reason)
        {
            if (_disposed) return;
            _connectInFlight = false; // F5: this path exits a connect attempt
            SetState(SrdConnState.Reconnecting);
            SetStatus("Reconnecting in " + (_reconnectDelayMs / 1000f) + "s (" + reason + ")…");
            _reconnectAtUtcMs = UtcNowMs() + _reconnectDelayMs;
            _reconnectDelayMs = Mathf.Min(_reconnectDelayMs * 2, 5000);
        }

        // ---- plumbing --------------------------------------------------------

        private static double UtcNowMs() => (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        private void SendText(string frame)
        {
            // F6: ClientWebSocket allows only one in-flight SendAsync. A second
            // overlapping send throws InvalidOperationException, whose catch
            // used to set _running=false and tear down a healthy connection.
            // Serialize: wait (bounded) for the previous send to finish before
            // issuing the next. Sends are tiny text frames, so a 2 s bound is
            // ample and the wait is effectively instant.
            Task prev;
            lock (_sendLock)
            {
                prev = _pendingSend;
                if (prev != null && prev.IsCompleted) _pendingSend = null;
            }
            if (prev != null && !prev.IsCompleted)
            {
                try { prev.Wait(2000); } catch { /* give up on the old send */ }
            }
            var ws = _ws;
            if (ws == null || ws.State != WebSocketState.Open) return;
            try
            {
                var task = ws.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(frame)),
                                        WebSocketMessageType.Text, true, CancellationToken.None);
                lock (_sendLock) _pendingSend = task;
                // Surface a hard send failure: mark the transport dead so the
                // read loop exits and we reconnect (without blocking here).
                task.ContinueWith(t =>
                {
                    if (!t.IsCompletedSuccessfully) _running = false;
                }, TaskScheduler.Default);
            }
            catch { _running = false; }
        }

        private void TearDownTransport()
        {
            _running = false;
            try { if (_ws != null && _ws.State == WebSocketState.Open) _ws.Abort(); } catch { }
            _ws = null;
            lock (_lock) _netBuffer.Length = 0;
            // F5: bumping the generation is the single authoritative "this
            // transport/connect is dead" signal. Any DoConnect coroutine that
            // resumes from its mint/WS-polling yield and sees a newer generation
            // knows it was abandoned and stops before touching a fresh _ws. The
            // in-flight flag is cleared here so a later StartConnection/Update
            // can reconnect (the specific handler that scheduled the reconnect
            // already set _connectInFlight=false where it also called
            // ScheduleReconnect, so this is a safe no-op in that case).
            _connectGeneration++;
            _connectInFlight = false;
        }

        private void EnqueueMain(Action a) { lock (_lock) _mainActions.Enqueue(a); }
        private void EnqueueMain(Action<string> a, string arg) { lock (_lock) _mainActions.Enqueue(() => a(arg)); }

        private void LateUpdate()
        {
            while (true)
            {
                Action a;
                lock (_lock) { if (_mainActions.Count == 0) break; a = _mainActions.Dequeue(); }
                a();
            }
        }

        private void SetState(SrdConnState s)
        {
            if (_state == s) return;
            _state = s;
            OnState?.Invoke(s);
        }

        private void SetStatus(string s)
        {
            OnStatus?.Invoke(s);
            // Failure-class statuses also get a Unity warning so they are
            // greppable in the player log even when nobody is watching the HUD.
            // This is the simulator-yield channel: OnStatus drives the HUD
            // alarmText in SrdViewerBootstrap, and the yield log below names
            // the endpoint the same way.
            UnityEngine.Debug.Log("[SrdConnection] " + s);
            if (s.Contains("failed") || s.Contains("timed out") || s.Contains("unparseable") || s.Contains("rejected"))
                UnityEngine.Debug.LogWarning("[SrdConnection] " + s);
        }

        private void OnDestroy()
        {
            _disposed = true;
            TearDownTransport();
        }
    }
}
