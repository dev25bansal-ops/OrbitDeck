// OrbitDeck SRD Viewer — the OrbitDeck room connection.
//
// A socket.io v4 client over Unity's built-in WebSocket (System.Net.WebSockets
// .ClientWebSocket — ZERO third-party Unity packages), speaking the Engine.IO v4
// wire protocol the OrbitDeck server (socket.io ^4.7.5) expects.
//
// Protocol (Engine.IO v4 over the websocket transport — every frame is a single
// text message; the leading digit is the packet type):
//
//   client  "0"                         -> Engine.IO open request
//   server  0{"sid":..,"pingInterval":..,"pingTimeout":..,"maxPayload":..}
//   client  "40{\"token\":<jwt>}"       -> socket.io v4 connect, with auth
//   server  "40" (or 40{sid})           -> socket.io connected (ack)
//   server  "40"                        -> ping        ->  client answers "42"
//   client  "42"                        -> pong
//   both    "42[\"event\", ...args]"    -> a socket.io EVENT (v4 uses 42)
//   server  "42[\"error\", {...}]"      -> socket.io error event
//   client  "41"                        -> close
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
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using UnityEngine;
using UnityEngine.Networking;

namespace OrbitDeck.SrdViewer
{
    public enum SrdConnState { Disconnected, Connecting, Connected, Reconnecting }

    [Serializable]
    public class SrdConnectionConfig
    {
        // Base URL of the OrbitDeck server, e.g. "http://192.168.1.10:4000".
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
        public float LastStateArrivedAtUtc { get; private set; }

        public SrdConnState State => _state;

        private enum Handshake { AwaitingEngineOpen, AwaitingSocketConnect, InRoom }
        private Handshake _hs = Handshake.AwaitingEngineOpen;
        private SrdConnState _state = SrdConnState.Disconnected;

        private ClientWebSocket _ws;
        private Thread _readThread;
        private volatile bool _running;
        private bool _disposed;

        private string _token;
        private int _pingIntervalMs = 25000;   // from the 0{json} open frame
        private double _nextPingUtcMs;          // next heartbeat due (DateTime.UtcNow ticks)
        private double _reconnectAtUtcMs;       // next reconnect attempt
        private int _reconnectDelayMs = 1000;   // grows x2, capped at 5000
        private bool _roomJoined;

        private readonly StringBuilder _netBuffer = new StringBuilder(64 * 1024);
        private readonly Queue<Action> _mainActions = new Queue<Action>();
        private readonly object _lock = new object();

        // ------------------------------------------------------------------

        public void Configure(SrdConnectionConfig c) { if (c != null) config = c; }

        public void StartConnection()
        {
            if (_state != SrdConnState.Disconnected && _state != SrdConnState.Reconnecting) return;
            _disposed = false;
            _reconnectDelayMs = 1000;
            StartCoroutine(DoConnect());
        }

        public void StopConnection()
        {
            _disposed = true;
            TearDownTransport();
            SetState(SrdConnState.Disconnected);
            SetStatus("Disconnected.");
        }

        // ---- connect (mint -> ws -> engine open -> socket connect -> join) --

        private IEnumerator DoConnect()
        {
            SetState(_state == SrdConnState.Reconnecting ? SrdConnState.Reconnecting : SrdConnState.Connecting);
            _hs = Handshake.AwaitingEngineOpen;
            _roomJoined = false;
            SetStatus("Minting trainee token…");

            // 1. Mint a trainee token.
            var mint = new UnityWebRequest(config.serverBaseUrl.TrimEnd('/') + "/api/auth/token", "POST");
            mint.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes("{\"role\":\"trainee\"}"));
            mint.downloadHandler = new DownloadHandlerBuffer();
            mint.SetRequestHeader("Content-Type", "application/json");
            var op = mint.SendWebRequest();
            while (!op.isDone) yield return op;
            if (mint.result != UnityWebRequest.Result.Success)
            {
                SetStatus("Token mint failed: HTTP " + mint.responseCode + " — " + mint.downloadHandler.text);
                ScheduleReconnect("mint HTTP " + mint.responseCode);
                yield break;
            }
            try
            {
                var doc = (Dictionary<string, object>)MiniJson.Parse(mint.downloadHandler.text);
                _token = (string)doc["token"];
            }
            catch (Exception e)
            {
                SetStatus("Token mint: unparseable response (" + e.Message + ")");
                ScheduleReconnect("bad mint json");
                yield break;
            }

            // 2. Open the Engine.IO websocket.
            string wsUrl = config.serverBaseUrl.TrimEnd('/')
                .Replace("http://", "ws://").Replace("https://", "wss://")
                + "/socket.io/?EIO=4&transport=websocket";
            SetStatus("Opening WebSocket…");
            _ws = new ClientWebSocket();
            _running = true;
            _netBuffer.Length = 0;
            bool opened;
            try
            {
                var t = _ws.ConnectAsync(new Uri(wsUrl), CancellationToken.None);
                opened = t.Wait(10000) && t.IsCompletedSuccessfully && _ws.State == WebSocketState.Open;
            }
            catch
            {
                opened = false;
            }
            if (!opened)
            {
                SetStatus("WebSocket connect failed.");
                TearDownTransport();
                ScheduleReconnect("ws connect");
                yield break;
            }

            _readThread = new Thread(ReadLoop);
            _readThread.IsBackground = true;
            _readThread.Start();

            // 3. Engine.IO open request. The server answers 0{json} (handled on
            //    the main thread: it parses pingInterval and advances the
            //    handshake).
            SendText("0");
        }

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
                if (r.Count > 0)
                {
                    lock (_lock)
                    {
                        _netBuffer.Append(Encoding.UTF8.GetString(buf, 0, r.Count));
                        // Engine.IO over websocket: each text message is exactly
                        // one frame, so each receive is one complete frame.
                        string frame = _netBuffer.ToString();
                        _netBuffer.Length = 0;
                        if (frame.Length > 0) EnqueueMain(HandleFrame, frame);
                    }
                }
            }
            if (_running && !_disposed && _ws != null)
            {
                SetStatus("Connection lost — reconnecting…");
                TearDownTransport();
                EnqueueMain(() => ScheduleReconnect("transport closed"));
            }
        }

        // ---- frame dispatch (main thread) -----------------------------------

        private void HandleFrame(string frame)
        {
            if (frame.Length == 0) return;
            char t = frame[0];
            if (t == '0')
            {
                // Engine.IO open: 0{"sid":..,"pingInterval":..}
                if (_hs == Handshake.AwaitingEngineOpen)
                {
                    try
                    {
                        var o = (Dictionary<string, object>)MiniJson.Parse(frame.Substring(1));
                        if (o.ContainsKey("pingInterval") && o["pingInterval"] is double d)
                            _pingIntervalMs = (int)d;
                    }
                    catch { /* tolerate; default interval */ }
                    _nextPingUtcMs = UtcNowMs() + _pingIntervalMs;
                    // socket.io v4 connect with auth.
                    string auth = MiniJson.Serialize(new Dictionary<string, object> { { "token", _token } });
                    SendText("40" + auth);
                    _hs = Handshake.AwaitingSocketConnect;
                }
            }
            else if (t == '4')
            {
                string rest = frame.Substring(1);
                if (_hs == Handshake.AwaitingSocketConnect && (rest == "0" || rest.StartsWith("0{") || rest.StartsWith("0[")))
                {
                    // socket.io connected ack (40) — we are connected.
                    _reconnectDelayMs = 1000; // reset on clean connect
                    SetState(SrdConnState.Connected);
                    SetStatus("Connected. Joining " + config.roomId + "…");
                    _hs = Handshake.InRoom;
                    if (!_roomJoined) EmitJoinRoom();
                    return;
                }
                if (_hs != Handshake.InRoom) return;
                if (rest == "0") { SendText("42"); return; }   // ping -> pong
                if (rest == "1") { TearDownTransport(); ScheduleReconnect("server close"); return; }
                if (rest == "3") return;                        // server pong (we only send 42)
                if (rest.StartsWith("2["))
                {
                    HandleSocketEvent(rest.Substring(2));
                }
            }
            // "2"/"3" top-level (Engine.IO ping/pong at the engine layer, pre-
            // socket.io) can appear on some server builds; answer pings:
            else if (t == '2') { SendText("3"); }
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
                string msg = "server error";
                if (evt[1] is Dictionary<string, object> err && err["message"] is string m) msg = m;
                SetStatus("Server: " + msg);
                OnServerError?.Invoke(msg);
            }
            // Other events (session_state_update, anomaly_triggered, telemetry_*)
            // are not needed for the spatial render; the alarm annunciation uses
            // the `alarms` array that travels inside mirror_state.
        }

        // ---- heartbeat + reconnect (main thread) ----------------------------

        private void Update()
        {
            if (_state == SrdConnState.Reconnecting && !_disposed && UtcNowMs() >= _reconnectAtUtcMs)
                StartCoroutine(DoConnect());
            if (_hs == Handshake.InRoom && UtcNowMs() >= _nextPingUtcMs)
            {
                SendText("40");
                _nextPingUtcMs = UtcNowMs() + _pingIntervalMs;
            }
        }

        private void ScheduleReconnect(string reason)
        {
            if (_disposed) return;
            SetState(SrdConnState.Reconnecting);
            SetStatus("Reconnecting in " + (_reconnectDelayMs / 1000f) + "s (" + reason + ")…");
            _reconnectAtUtcMs = UtcNowMs() + _reconnectDelayMs;
            _reconnectDelayMs = Mathf.Min(_reconnectDelayMs * 2, 5000);
        }

        // ---- plumbing --------------------------------------------------------

        private static double UtcNowMs() => (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        private void SendText(string frame)
        {
            var ws = _ws;
            if (ws == null || ws.State != WebSocketState.Open) return;
            try
            {
                ws.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(frame)),
                             WebSocketMessageType.Text, true, CancellationToken.None)
                   .ContinueWith(t => { if (!t.IsCompletedSuccessfully) _running = false; });
            }
            catch { _running = false; }
        }

        private void TearDownTransport()
        {
            _running = false;
            try { if (_ws != null && _ws.State == WebSocketState.Open) _ws.Abort(); } catch { }
            _ws = null;
            lock (_lock) _netBuffer.Length = 0;
        }

        private void EnqueueMain(Action a) { lock (_lock) _mainActions.Enqueue(a); }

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
            Debug.Log("[SrdConnection] " + s);
        }

        private void OnDestroy()
        {
            _disposed = true;
            TearDownTransport();
        }
    }
}
