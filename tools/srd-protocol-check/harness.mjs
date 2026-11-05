/**
 * OrbitDeck SRD protocol check — the red→green harness.
 *
 * What it proves
 * ==============
 * `SrdConnection.cs` (the Unity SRD viewer's socket.io client) speaks Engine.IO
 * v4 over the raw websocket. The LEGACY client modelled here is EXACTLY what the
 * C# shipped: it answers the engine `2` ping with `3` (correct), BUT it ALSO
 * sends a client-initiated bare `40` every pingInterval — a misreading of the
 * v4 protocol in which `40` (CONNECT) was treated as a "ping" that the client
 * must send. Against the real server that bare `40` is a CONNECT packet on an
 * already-connected session, and socket.io closes the connection for it
 * ("invalid state (packet type: 0)"). The FIX removes that bogus heartbeat and
 * relies on the (already-correct) bare `2`→`3` answer.
 *
 * The harness:
 *   1. starts the REAL server (src/server, `tsx src/server.ts`) on PORT=4011
 *      (isolated — never 4000), passing the .env values through without
 *      printing them;
 *   2. mints an INSTRUCTOR token (POST /api/auth/token with the ENH-07 dev
 *      registration secret) and a TRAINEE token ({"role":"trainee"});
 *   3. creates room `harness-room` (POST /api/rooms) with the instructor token;
 *   4. runs a HOST with the real socket.io-client (from src/web/node_modules)
 *      that joins the room and emits `host_state` at 10 Hz;
 *   5. runs TWO raw `ws` clients (from src/server/node_modules) speaking the
 *      C# protocol frame-for-frame, as a TRAINEE:
 *        - default (FIXED) = the corrected C# (no client-initiated `40`);
 *        - `--legacy`      = the OLD C# (client-initiated `40` heartbeat);
 *      and a second raw client that is ALWAYS the other variant, so a single
 *      run observes both against one server.
 *
 * Assertions (deterministic):
 *   - both raw clients connect, join, and receive >= 5 `mirror_state` events
 *     (proves the happy path is intact);
 *   - at time T = firstMirror + (pingInterval + pingTimeout + 15 s grace):
 *        the LEGACY client is CLOSED (by the server) and the FIXED client is
 *        STILL CONNECTED and has received >= 10 mirror_state events.
 *
 * Exit code 0 iff every assertion passes.
 *
 * Run:  node harness.mjs           (fixed + legacy, the full comparison)
 *       node harness.mjs --legacy  (legacy-only quick repro)
 *
 * Options:
 *   --legacy              primary client is the OLD (buggy) C#; default is FIXED
 *   --timeout=<seconds>   overall watchdog: hard-exit (code 124) if the run has
 *                         not finished by then (default 120 s; 0 = no watchdog).
 *                         The heartbeat heartbeats (engine 2->3 each pingInterval)
 *                         are observed, NOT hung — this flag only bounds CI.
 *   --mock-host           run against a mock host (in-process fake socket.io
 *                         host emitting host_state/mirror_state) instead of
 *                         the real server; exercises the raw-client protocol
 *                         without spawning src/server. Exit 0 iff the fixed
 *                         client receives >= 5 parsed mirror_state frames.
 *   --help, -h            print this usage and exit 0
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const SERVER_DIR = path.join(REPO, 'src', 'server');
const WEB_NM = path.join(REPO, 'src', 'web', 'node_modules');
const PORT = 4011;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOM_ID = 'harness-room';
const SCENARIO_ID = 'SCN-ADCS-01';
const SPACECRAFT_ID = 'pixxel-firefly-01';

// --legacy → this run's "primary" model is the OLD C#; default is the FIXED C#.
const LEGACY_MODE = process.argv.includes('--legacy');
const MOCK_HOST = process.argv.includes('--mock-host');
const HELP = process.argv.includes('--help') || process.argv.includes('-h');

// --timeout=<seconds>: overall watchdog (default 120 s; 0 disables). Armed
// in main() so --help/--mock-host can still return quickly.
const _tArg = process.argv.find((a) => a.startsWith('--timeout'));
let TIMEOUT_MS = 120_000;
if (_tArg !== undefined) {
  const raw = _tArg.includes('=') ? _tArg.split('=')[1] : process.argv[process.argv.indexOf(_tArg) + 1];
  const secs = Number(raw);
  if (!Number.isFinite(secs) || secs < 0) {
    console.error(`error: --timeout expects a non-negative number of seconds (got ${JSON.stringify(raw)})`);
    process.exit(2);
  }
  TIMEOUT_MS = secs * 1000;
}

// --help short-circuits before any server spawn / dep load.
if (HELP) {
  console.log([
    'OrbitDeck SRD protocol check — red→green harness',
    '',
    'Usage: node harness.mjs [--legacy] [--timeout=<seconds>] [--mock-host] [--help]',
    '',
    '  --legacy           primary client is the OLD (buggy) C#; default is FIXED',
    '  --timeout=<sec>    overall watchdog (default 120 s; 0 = off; exit 124 on expiry)',
    '  --mock-host        mock-host self-test: fake host emitting mirror_state,',
    '                     no real server — exit 0 iff fixed client parses >= 5 frames',
    '  --help, -h         print this usage and exit 0',
    '',
    '  (no flags)         full fixed+legacy comparison against the real server',
  ].join('\n'));
  process.exit(0);
}

// The two raw clients. Each run always contains one LEGACY and one FIXED so the
// comparison is made against a single shared server + host.
const MODES = [LEGACY_MODE ? 'legacy' : 'fixed', LEGACY_MODE ? 'fixed' : 'legacy'];

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── .env — read values in-process, never print them ─────────────────────────
function parseDotEnv(file) {
  const out = {};
  try {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      out[m[1]] = v;
    }
  } catch { /* no .env — rely on process env / dev fallbacks */ }
  return out;
}

// ── load the real client/server libs from the repo's node_modules ───────────
const requireServer = createRequire(path.join(SERVER_DIR, 'package.json'));
const requireWeb = createRequire(path.join(WEB_NM, 'package.json'));
const WebSocket = requireServer('ws');
const socketIoClient = requireWeb('socket.io-client'); // CJS default = io(lookup)

// ── HTTP helpers ─────────────────────────────────────────────────────────────
async function httpJson(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, json };
}

async function waitServerReady(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch (e) { lastErr = e; }
    await sleep(400);
  }
  throw new Error(`server did not become ready on ${BASE} (${lastErr?.message ?? 'unknown'})`);
}

// ── raw C#-protocol client ──────────────────────────────────────────────────
/**
 * Modeled frame-for-frame on SrdConnection.cs.
 *
 *   send  "0"                                  engine open request
 *   recv  0{json: pingInterval, pingTimeout}   engine open
 *   send  40{"token":<jwt>}                    socket.io CONNECT (auth)
 *   recv  40                                   socket.io CONNECT ACK
 *   send  42["join_room", {...}]               EVENT
 *   recv  2                                    engine PING  -> send "3" (pong)
 *   recv  42["mirror_state", {...}]            EVENT
 *   (LEGACY ONLY) send "40" every pingInterval  ← B1: bogus client heartbeat
 *
 * The SHIPPED C# (SrdConnection.cs, pre-fix) has TWO independent bugs, and the
 * `legacy` model reproduces BOTH:
 *   B1 — client-initiated `40` every pingInterval (a socket.io CONNECT on an
 *        already-connected session) → server closes the connection at ~25 s.
 *   B2 — EVENT payload parsed at `rest.Substring(2)` instead of the correct
 *        offset 1 → the leading '[' is dropped, MiniJson fails, EVERY event
 *        (mirror_state, session_state_update) is silently dropped. The viewer
 *        would render nothing even on a healthy connection.
 * `fixed`  = neither bug (the corrected C#): no periodic `40`, payload at offset 1.
 *
 * To PROVE B2 independently of B1, each client also counts rawMirrorFrames —
 * the `42[...` EVENT frames that actually arrived on the wire (transport OK) —
 * distinct from mirrorCount (successfully parsed). legacy: rawMirrorFrames >> 0
 * but mirrorCount == 0 (the off-by-one dropped them); fixed: the two agree.
 */
class RawClient {
  constructor(name, token, mode) {
    this.name = name;
    this.token = token;
    this.mode = mode;
    this.offByOne = (mode === 'legacy'); // B2: shipped C# parsed at offset 2, not 1
    this.ws = null;
    this.connected = false;        // engine open received
    this.socketConnected = false;  // socket.io CONNECT ack received
    this.joined = false;
    this.pingIntervalMs = 25000;
    this.pingTimeoutMs = 20000;
    this.mirrorCount = 0;          // successfully PARSED mirror_state
    this.rawMirrorFrames = 0;      // raw 42["mirror_state",... frames seen (transport)
    this.lastMirrorAtMs = 0;
    this.closedAtMs = null;
    this.closeCode = null;
    this.closeReason = '';
    this.error = null;
    this._sent = [];   // [tMs, frame] — sent frames (for the report)
    this._recv = [];   // [tMs, frame] — received frames (for the report)
    this._evCounts = {}; // event name -> count (diagnostics)
    this._hbTimer = null;
    this._startedAt = 0;
  }

  open() {
    this._startedAt = Date.now();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/socket.io/?EIO=4&transport=websocket`);
      this.ws = ws;
      ws.on('open', () => { this._send('0'); });
      ws.on('message', (data) => this._onFrame(String(data)));
      ws.on('close', (code, reason) => {
        this.closedAtMs = Date.now();
        this.closeCode = code;
        this.closeReason = String(reason || '');
        this._stopHb();
        log(`  [${this.name}] WS CLOSE code=${code} reason=${JSON.stringify(this.closeReason)} (t+${(this.closedAtMs - this._startedAt) / 1000}s)`);
      });
      ws.on('error', (e) => {
        this.error = e.message;
        log(`  [${this.name}] WS ERROR ${e.message}`);
      });
      // resolve once the socket.io CONNECT ack arrives (the C# "InRoom" point)
      const iv = setInterval(() => {
        if (this.socketConnected) { clearInterval(iv); resolve(this); }
        if (this.closedAtMs) { clearInterval(iv); reject(new Error(`${this.name} closed before socket connect: ${this.closeReason}`)); }
      }, 25);
      setTimeout(() => { clearInterval(iv); reject(new Error(`${this.name} connect timeout`)); }, 15_000);
    });
  }

  _send(frame) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const t = Date.now() - this._startedAt;
    this._sent.push([t, frame.length > 48 ? frame.slice(0, 48) + `…(${frame.length})` : frame]);
    if (frame === '0' || frame === '2' || frame === '3' || frame === '40' || frame === '42' || frame.startsWith('40')) {
      log(`  [${this.name}] SEND (t+${(t / 1000).toFixed(1)}s) ${frame.length > 48 ? frame.slice(0, 48) + `…(${frame.length})` : frame}`);
    }
    try { this.ws.send(frame); } catch (e) { /* ignore */ }
  }

  _onFrame(frame) {
    const t = Date.now() - this._startedAt;
    this._recv.push([t, frame.length > 64 ? frame.slice(0, 64) + `…(${frame.length})` : frame]);
    if (frame.length === 0) return;
    const type = frame[0];
    // Diagnostics (independent of the off-by-one): show handshake frames, the
    // first occurrence of each event NAME (parsed from the wire bytes), and
    // every server "error" event in full. Proves frames ARRIVE even when the
    // (legacy) parse drops them.
    if (type === '4' && frame.slice(1).startsWith('2[')) {
      let nm = '?';
      try { nm = JSON.parse(frame.slice(2))[0]; } catch { /* leave '?' */ }
      if (this._evCounts[nm] === 0) log(`  [${this.name}] RECV first event "${nm}" on the wire (t+${(t / 1000).toFixed(1)}s) [${this.offByOne ? 'legacy parse will DROP it' : 'parses OK'}]`);
      this._evCounts[nm] = (this._evCounts[nm] || 0) + 1;
      if (nm === 'error') log(`  [${this.name}] RECV error event (t+${(t / 1000).toFixed(1)}s) ${frame.slice(2).slice(0, 200)}`);
    } else if (type === '0' || frame === '3' || frame === '1' || (type === '4' && frame.slice(1).length <= 2)) {
      log(`  [${this.name}] RECV (t+${(t / 1000).toFixed(1)}s) ${frame.slice(0, 64)}${frame.length > 64 ? '…' : ''}`);
    }

    if (type === '0') {
      // engine open: 0{json}
      try {
        const o = JSON.parse(frame.slice(1));
        if (typeof o.pingInterval === 'number') this.pingIntervalMs = o.pingInterval;
        if (typeof o.pingTimeout === 'number') this.pingTimeoutMs = o.pingTimeout;
      } catch { /* default */ }
      this.connected = true;
      log(`  [${this.name}] ENGINE OPEN (t+${(t / 1000).toFixed(1)}s) pingInterval=${this.pingIntervalMs}ms pingTimeout=${this.pingTimeoutMs}ms`);
      // socket.io v4 CONNECT with auth — the C# sends `40{"token":...}`.
      this._send('40' + JSON.stringify({ token: this.token }));
      return;
    }

    if (type === '2') {
      // Engine.IO PING (server-initiated in v4) — answer with a bare PONG "3".
      // This is the CORRECT handler the C# already has (SrdConnection.cs:265).
      log(`  [${this.name}] RECV ping (t+${(t / 1000).toFixed(1)}s) -> pong`);
      this._send('3');
      return;
    }

    if (type === '4') {
      const rest = frame.slice(1);
      if (!this.socketConnected) {
        if (rest === '0' || rest.startsWith('0{') || rest.startsWith('0[')) {
          // socket.io CONNECT ack.
          this.socketConnected = true;
          log(`  [${this.name}] SOCKET CONNECT (t+${(t / 1000).toFixed(1)}s) — joining room`);
          this._send('42["join_room", ' + JSON.stringify({ roomId: ROOM_ID, spacecraftId: SPACECRAFT_ID, scenarioId: SCENARIO_ID }) + ']');
          this.joined = true;
          if (this.mode === 'legacy') this._startHb(); // legacy: begin bogus `40` heartbeat
        }
        return;
      }
      // InRoom frames. rest = `2["name",...]`: the '2' is the socket.io EVENT
      // type byte, the JSON array starts at rest[1] (the '['). The SHIPPED C#
      // parsed at offset 2 (rest.Substring(2)) — dropping the '[' — so model
      // the shipped behaviour exactly: legacy slices at 2 (unparseable ->
      // every event dropped), fixed slices at 1 (correct). Count raw frames
      // BEFORE parsing so B2 (off-by-one) is provable independently of B1
      // (the close): rawMirrorFrames >> 0 while mirrorCount == 0.
      if (rest.startsWith('2[')) {
        // The JSON argument array starts at rest[1] (the '[').
        const arr = rest.slice(1); // `["name", ...]`
        if (arr.startsWith('["mirror_state"')) this.rawMirrorFrames += 1;
        // Shipped C# parsed at offset 2 == arr.slice(1), which drops the '[' and
        // is unparseable; the fix parses arr (offset 1).
        const payload = this.offByOne ? arr.slice(1) : arr;
        this._onEvent(payload);
      }
      return;
    }

    if (type === '3') {
      // engine pong (we only ever send pongs; the server never pongs us). No-op.
      return;
    }
  }

  _onEvent(json) {
    try {
      const evt = JSON.parse(json);
      if (!Array.isArray(evt) || typeof evt[0] !== 'string') return;
      if (evt[0] === 'mirror_state') {
        this.mirrorCount += 1;
        this.lastMirrorAtMs = Date.now();
        if (this.mirrorCount === 1 || this.mirrorCount % 25 === 0) {
          log(`  [${this.name}] mirror_state #${this.mirrorCount} (t+${((Date.now() - this._startedAt) / 1000).toFixed(1)}s)`);
        }
      } else if (evt[0] === 'error') {
        log(`  [${this.name}] server error event: ${JSON.stringify(evt[1])}`);
      }
    } catch { /* ignore */ }
  }

  _startHb() {
    this._stopHb();
    // The C# arms `_nextPingUtcMs` at engine-open (line 234) and, once InRoom,
    // sends a bare `40` every `_pingIntervalMs`. So the first fire is ~1 interval
    // after the engine open (≈ right after the connect).
    this._hbTimer = setInterval(() => {
      log(`  [${this.name}] SEND heartbeat "40" (t+${((Date.now() - this._startedAt) / 1000).toFixed(1)}s) [LEGACY bogus CONNECT]`);
      this._send('40');
    }, this.pingIntervalMs);
  }

  _stopHb() { if (this._hbTimer) { clearInterval(this._hbTimer); this._hbTimer = null; } }

  close() {
    this._stopHb();
    try { this.ws?.close(1000, 'harness done'); } catch { /* ignore */ }
  }
}

// ── host using the real socket.io-client ─────────────────────────────────────
function startHost(token) {
  const s = socketIoClient(BASE, { auth: { token }, transports: ['websocket'] });
  const host = { socket: s, connected: false, joined: false, seated: false, mirrors: 0, emitted: 0, error: null, _iv: null };
  host.seatedP = new Promise((resolve) => { host._seatedResolve = resolve; });
  s.on('connect', () => {
    host.connected = true;
    log(`  [HOST] socket.io connected (id=${s.id}) — joining (claims instructor seat)`);
    s.emit('join_room', { roomId: ROOM_ID, spacecraftId: SPACECRAFT_ID, scenarioId: SCENARIO_ID });
    host.joined = true;
    // 10 Hz mirror stream. ~100/10s stays under the host_state cap (130/10s).
    let mt = 0;
    host._iv = setInterval(() => {
      mt += 0.1;
      host.emitted += 1;
      if (host.emitted === 1) log(`  [HOST] first host_state emitted`);
      if (host.emitted % 50 === 0) log(`  [HOST] host_state emitted x${host.emitted}`);
      s.emit('host_state', {
        state: {
          attitude: { roll: 0, pitch: 0, yaw: mt },
          velocity: 7.6,
          altitude: 408,
          battery: { packVoltage: 27.8 },
          missionClock: mt.toFixed(1) + 's',
        },
        alarms: [],
        missionTimeSeconds: mt,
      });
    }, 100);
  });
  // The host is seated (instructorSocketId set) once its own join_room has been
  // processed — the server then broadcasts session_state_update to the room
  // (which includes the host). Gating the trainee joins on THIS is what removes
  // the NO_INSTRUCTOR race: in the real deployment the host (web console) is
  // always seated before the SRD viewer (trainee) connects.
  s.on('session_state_update', (st) => {
    if (!host.seated && st && (st.instructorSocketId || st.hostSocketId)) {
      host.seated = true;
      log(`  [HOST] seated (instructorSocketId=${st.instructorSocketId ?? 'n/a'}) — trainees may now join`);
      host._seatedResolve?.();
    }
  });
  s.on('connect_error', (e) => { host.error = e.message; log(`  [HOST] connect_error ${e.message}`); });
  s.on('mirror_state', () => { host.mirrors += 1; });
  s.onAny((name, ...args) => {
    if (name === 'error') log(`  [HOST] server error event: ${JSON.stringify(args[0] ?? args).slice(0, 200)}`);
  });
  return host;
}

// ── orchestration ────────────────────────────────────────────────────────────
let serverProc = null;
function killServer() {
  if (serverProc && !serverProc.killed) {
    try { serverProc.kill('SIGTERM'); } catch { /* ignore */ }
    const p = serverProc;
    setTimeout(() => { try { if (!p.killed) p.kill('SIGKILL'); } catch { /* ignore */ } }, 3000).unref();
  }
}
process.on('SIGINT', () => { killServer(); process.exit(130); });
process.on('SIGTERM', () => { killServer(); process.exit(143); });

async function main() {
  // Watchdog: --timeout=<sec> (default 120 s). Heartbeats were observed
  // (not hung) — this only bounds the run so CI cannot hang forever.
  const watchdog = TIMEOUT_MS > 0
    ? setTimeout(() => {
        console.error(`[harness] TIMEOUT after ${TIMEOUT_MS / 1000}s (--timeout) — aborting (exit 124)`);
        killServer();
        process.exit(124);
      }, TIMEOUT_MS)
    : null;
  const clearWatchdog = () => { if (watchdog) clearTimeout(watchdog); };

  // --mock-host: self-test against an in-process fake host. No real server,
  // no token minting — exercises the raw-client frame protocol only.
  if (MOCK_HOST) {
    const fixed = new RawClient('FIXED', 'mock-token', 'fixed');
    log(`=== SRD protocol check — mock-host self-test ===\n  fixed client only; fake host emits mirror_state at 10 Hz\n`);
    // Fake Engine.IO/socket.io server: open + CONNECT ack + periodic mirror_state.
    const wsServer = new WebSocket.Server({ port: PORT });
    wsServer.on('connection', (ws) => {
      ws.send('0{"sid":"mock","upgrades":[],"pingInterval":5000,"pingTimeout":5000}');
      ws.on('message', (data) => {
        const f = String(data);
        if (f.startsWith('40')) ws.send('40');
        if (f.startsWith('42')) {
          const iv = setInterval(() => {
            if (ws.readyState !== 1) { clearInterval(iv); return; }
            ws.send('42["mirror_state",{"attitude":{"roll":0,"pitch":0,"yaw":1},"missionTimeSeconds":1}]');
          }, 100);
        }
      });
    });
    await fixed.open();
    await new Promise((res) => {
      const iv = setInterval(() => { if (fixed.mirrorCount >= 5 || fixed.closedAtMs) { clearInterval(iv); res(); } }, 50);
      setTimeout(() => { clearInterval(iv); res(); }, 15_000);
    });
    const pass = fixed.mirrorCount >= 5;
    console.log(`mock-host: ${pass ? 'PASS' : 'FAIL'} parsed=${fixed.mirrorCount} rawMirrorFrames=${fixed.rawMirrorFrames}`);
    fixed.close();
    wsServer.close();
    clearWatchdog();
    process.exit(pass ? 0 : 1);
  }

  log(`\n=== SRD protocol check ===\n  primary mode: ${LEGACY_MODE ? 'legacy' : 'fixed'} | clients: ${MODES.join(' + ')}\n`);

  // 1. start the real server on 4011
  const env = parseDotEnv(path.join(SERVER_DIR, '.env'));
  const childEnv = { ...process.env, ...env, PORT: String(PORT), NODE_ENV: 'development' };
  log(`[server] spawning tsx src/server.ts on PORT=${PORT} (env passthrough, secrets not printed)`);
  serverProc = spawn('node', [path.join(SERVER_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(SERVER_DIR, 'src', 'server.ts')], {
    cwd: SERVER_DIR,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => { const s = String(d); if (/running on|FATAL|error/i.test(s)) log('  [server] ' + s.trim().split('\n').slice(-1)[0]); });
  serverProc.stderr.on('data', (d) => { const s = String(d).trim(); if (s && /FATAL|EADDRINUSE|error/i.test(s)) log('  [server:err] ' + s.split('\n').slice(0, 3).join(' | ')); });
  const serverExit = new Promise((r) => serverProc.on('exit', (code, sig) => r({ code, sig })));

  await waitServerReady(60_000);
  log(`[server] ready on ${BASE}`);

  // 2. mint tokens
  const inst = await httpJson('POST', `${BASE}/api/auth/token`,
    { role: 'instructor', operatorId: 'SRD-HARNESS', registrationSecret: env.TOKEN_REGISTRATION_SECRET || '' });
  if (inst.status !== 200 || !inst.json?.token) throw new Error(`instructor mint failed: HTTP ${inst.status} ${JSON.stringify(inst.json)}`);
  log(`[auth] instructor token minted (operatorId=${inst.json.operatorId}, role=${inst.json.role})`);

  const train = await httpJson('POST', `${BASE}/api/auth/token`, { role: 'trainee' });
  if (train.status !== 200 || !train.json?.token) throw new Error(`trainee mint failed: HTTP ${train.status} ${JSON.stringify(train.json)}`);
  log(`[auth] trainee token minted (operatorId=${train.json.operatorId}, role=${train.json.role})`);

  // 3. create the room
  const room = await httpJson('POST', `${BASE}/api/rooms`,
    { roomId: ROOM_ID, spacecraftId: SPACECRAFT_ID, scenarioId: SCENARIO_ID },
    { authorization: `Bearer ${inst.json.token}` });
  if (room.status !== 201) throw new Error(`room create failed: HTTP ${room.status} ${JSON.stringify(room.json)}`);
  log(`[room] created ${ROOM_ID} (createdBy=${room.json.createdBy})`);

  // 4. host — must be SEATED (instructor present) before any trainee may join
  const host = startHost(inst.json.token);
  log(`[host] connecting socket.io host…`);
  await host.seatedP;

  // 5. two raw clients (one legacy, one fixed) — connected only AFTER the
  //    instructor seat is held, so their trainee join_room cannot hit NO_INSTRUCTOR.
  const legacy = new RawClient('LEGACY', train.json.token, 'legacy');
  const fixed = new RawClient('FIXED', train.json.token, 'fixed');
  log(`[clients] connecting raw C#-protocol clients (instructor already seated)…`);
  await legacy.open();
  await fixed.open();

  const waitN = (c, n, ms, key) => new Promise((res) => {
    const iv = setInterval(() => { if ((c[key] || 0) >= n || c.closedAtMs) { clearInterval(iv); res(); } }, 50);
    setTimeout(() => { clearInterval(iv); res(); }, ms);
  });

  // GREEN happy path: the fixed client must parse >=5 mirror_state. The legacy
  // client never parses any (off-by-one B2) but its raw frames do arrive — wait
  // on rawMirrorFrames so this does not burn the 30 s timeout.
  await Promise.all([
    waitN(fixed, 5, 30_000, 'mirrorCount'),
    waitN(legacy, 5, 30_000, 'rawMirrorFrames'),
  ]);
  log(`\n[happy-path] fixed parsed=${fixed.mirrorCount}  legacy rawFrames=${legacy.rawMirrorFrames} (legacy parsed=${legacy.mirrorCount} — off-by-one drops them)`);

  // T = (now, i.e. the moment the first of the two clients just crossed >=5
  // mirrors) + pingInterval + pingTimeout + 15 s grace. The legacy client's
  // first bogus `40` fires ~1 pingInterval after its engine-open (≈ now + a few
  // s), so this window covers that fire with a full pingTimeout + 15 s of margin
  // for the server's response to arrive.
  const firstMirrorClock = Date.now();
  const Tms = firstMirrorClock + legacy.pingIntervalMs + legacy.pingTimeoutMs + 15_000;
  log(`\n[wait] holding to T = firstMirror + ${legacy.pingIntervalMs}ms + ${legacy.pingTimeoutMs}ms + 15000ms`);
  log(`[wait] T is in ${((Tms - Date.now()) / 1000).toFixed(1)}s — observing the legacy client's fate\n`);
  while (Date.now() < Tms) await sleep(250);

  // 6. assertions.
  //
  // The FIXED client is the GREEN: it models the corrected C# (no `40`, correct
  // event parse) and must connect, join, and stream mirror_state for the whole
  // window. The LEGACY client is the SHIPPED C# (both bugs: the `40` heartbeat
  // B1 and the off-by-one event parse B2) and must be CLOSED by the server.
  // B2 is proven INDEPENDENTLY of B1 via rawMirrorFrames (frames that arrived
  // on the wire) vs mirrorCount (frames the shipped parse actually decoded).
  const results = [];
  const assert = (name, cond, detail) => { results.push({ name, pass: !!cond, detail }); }

  // GREEN — the corrected C# works end to end and survives the window.
  assert('GREEN  fixed: connected + joined + received >=10 mirror_state', fixed.socketConnected && fixed.joined && fixed.mirrorCount >= 10,
    `connected=${fixed.socketConnected} joined=${fixed.joined} mirrors=${fixed.mirrorCount}`);
  assert('GREEN  fixed: parse succeeds (parsed == raw frames seen)', fixed.mirrorCount >= 10 && fixed.rawMirrorFrames >= fixed.mirrorCount,
    `parsed=${fixed.mirrorCount} rawMirrorFrames=${fixed.rawMirrorFrames}`);
  assert('GREEN  fixed: STILL CONNECTED at time T', fixed.closedAtMs === null && fixed.ws?.readyState === 1,
    fixed.closedAtMs === null ? `open at T, mirrors=${fixed.mirrorCount}` : `closed at t+${((fixed.closedAtMs - fixed._startedAt) / 1000).toFixed(1)}s code=${fixed.closeCode}`);

  // B1 — the client-initiated "40" makes the server close the connection.
  assert('B1     legacy: CLOSED by the server by time T (the "40" heartbeat)', legacy.closedAtMs !== null,
    legacy.closedAtMs !== null ? `closed at t+${((legacy.closedAtMs - legacy._startedAt) / 1000).toFixed(1)}s code=${legacy.closeCode} reason=${JSON.stringify(legacy.closeReason)}` : 'STILL OPEN at T (server tolerated the 40 — report this)');

  // B2 — the off-by-one parse drops events even though the frames arrive.
  assert('B2     legacy: mirror_state frames ARRIVED on the wire (transport OK)', legacy.rawMirrorFrames > 0,
    `rawMirrorFrames=${legacy.rawMirrorFrames} (frames delivered by the server)`);
  assert('B2     legacy: shipped parse decoded ZERO (off-by-one dropped them)', legacy.mirrorCount === 0,
    `parsed=${legacy.mirrorCount} of ${legacy.rawMirrorFrames} raw frames — the Substring(2) parse drops every event`);

  // print frame timelines
  log(`\n── frame timeline (t = seconds since each client's WS open) ──`);
  for (const c of [legacy, fixed]) {
    log(`\n[${c.name}] mode=${c.mode}  parsed mirrors=${c.mirrorCount}  rawMirrorFrames=${c.rawMirrorFrames}  closed=${c.closedAtMs !== null ? 't+' + ((c.closedAtMs - c._startedAt) / 1000).toFixed(1) + 's code=' + c.closeCode : 'no'}`);
    log(`  events on the wire: ${JSON.stringify(c._evCounts)}`);
    log(`  SENT frames (${c._sent.length}):`);
    for (const [t, f] of c._sent.slice(0, 12)) log(`    t+${(t / 1000).toFixed(1)}s  ${f}`);
    if (c._sent.length > 12) log(`    … ${c._sent.length - 12} more`);
  }

  // summary
  log(`\n================ RESULTS ================`);
  let allPass = true;
  for (const r of results) {
    log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}   ${r.detail ? '— ' + r.detail : ''}`);
    if (!r.pass) allPass = false;
  }
  // The findings, printed prominently.
  if (legacy.closedAtMs !== null) {
    log(`\n[FINDING B1] LEGACY (shipped C# client-initiated "40" heartbeat) was CLOSED by the server:`);
    log(`              t+${((legacy.closedAtMs - legacy._startedAt) / 1000).toFixed(1)}s  WS close code=${legacy.closeCode}  reason=${JSON.stringify(legacy.closeReason)}`);
    log(`              (a "40" is a socket.io CONNECT; a second CONNECT on an open namespace -> "invalid state" -> server close.)`);
  } else {
    log(`\n[FINDING B1] LEGACY client SURVIVED to T — the server tolerated the "40" heartbeat. (The fix is still correct-by-conformance.)`);
  }
  log(`\n[FINDING B2] LEGACY shipped parse (Substring(2)) decoded ${legacy.mirrorCount}/${legacy.rawMirrorFrames} mirror_state frames — the off-by-one drops EVERY event; the viewer would render nothing even on a healthy connection.`);
  log(`\n================ ${allPass ? 'ALL PASS' : 'SOME FAILED'} ================\n`);

  // teardown
  clearWatchdog();
  fixed.close(); legacy.close();
  clearInterval(host._iv);
  host.socket?.disconnect();
  killServer();
  const ex = await Promise.race([serverExit, sleep(4000).then(() => ({ code: -1 }))]);
  log(`[server] exited (code=${ex.code} sig=${ex.sig ?? '-'})`);

  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  log(`\n[harness] FATAL: ${e.stack ?? e.message}`);
  killServer();
  process.exit(2);
});
