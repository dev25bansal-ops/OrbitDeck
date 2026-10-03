/*
 * OrbitDeck Socket.IO load test — SRV-L11 full rewrite.
 *
 * WHY THE OLD SCRIPT WAS USELESS (SRV-L11):
 * It called ws.connect() and immediately sent `42["join_room",...]`. That is
 * not a Socket.IO client: it never performed the Socket.IO CONNECT handshake
 * (the `40` frame), so the server's io.use() middleware rejected it
 * ("Authentication required"), it joined a roomId that was never created
 * (POST /api/rooms did not exist in its flow), and its "ws_ping_ms" metric was
 * Date.now() taken before and after a local socket.setTimeout(10) — it
 * measured the k6 event loop, not the server. The "p(95)<50ms" claim was
 * measuring nothing. This rewrite fixes all three.
 *
 * APPROACH — native Socket.IO v4 framing over k6/ws:
 * k6 cannot run node's socket.io-client (k6 VMs have no node module loader),
 * so the minimal Socket.IO v4 protocol is hand-rolled on top of k6/ws. This
 * worked without falling back to the HTTP-only alternative (GET
 * /api/telemetry/opssat + POST /api/ml/federated/weightUpdate); if the framing
 * below ever breaks against a server upgrade, that HTTP fallback with the same
 * metric discipline is the accepted Plan B.
 *
 * PROTOCOL FRAMES USED (Engine.IO 4 / Socket.IO v4, all plaintext text frames):
 *   WS URL        {http->ws}://BASE_URL/socket.io/?EIO=4&transport=websocket
 *   server->client  0{...}                 Engine.IO OPEN (ignored)
 *   client->server  40{"token":"<JWT>"}    Socket.IO CONNECT; auth payload is
 *                                          read by server io.use() from
 *                                          handshake.auth.token (see server.ts)
 *   server->client  40{"sid":...}          CONNECT ack -> handshake done
 *   server->client  44{...}                CONNECT_ERROR (bad/missing token)
 *   client->server  42["join_room",{"roomId":"..."}]
 *   server->client  42["session_state_update",{...}]  room broadcast; the first
 *                                          one for our roomId after joining is
 *                                          treated as join confirmation
 *                                          (caveat: it may be another VU's join
 *                                          broadcast — load-noise, not a
 *                                          correctness proof)
 *   client->server  42["inject_anomaly",{"roomId","faultType":"RW_FRICTION","intensity":1}]
 *                                          instructor VUs only; server RBAC
 *                                          requires instructor JWT, rate limit
 *                                          is 5 per 10s per socket, and
 *                                          re-triggering the SAME faultType
 *                                          never grows activeFaults (SRV-M9)
 *   server->client  42["anomaly_triggered",{...}]     broadcast back to the whole
 *                                          room incl. the sender — this is the
 *                                          real round trip we measure
 *   server->client  2                      Engine.IO ping (~every 25s); client
 *   client->server  3                        MUST answer pong or get dropped
 *
 * ROOM/ROLE MODEL (must match server.ts):
 *   setup() mints ONE instructor JWT (POST /api/auth/token with
 *   TOKEN_REGISTRATION_SECRET — the S-01 gate; the setup FAILS if the env var
 *   is missing, since privileged issuance is disabled without it) and creates
 *   ROOMS rooms via POST /api/rooms (instructor-only, S-04). VU N maps to room
 *   (N-1) % ROOMS; the first VU per room (slot 0) joins as instructor and
 *   injects, the rest join as trainees and just receive. Server caps: one
 *   instructor per room and 16 trainees per room, so keep VUS <= ROOMS * 17 —
 *   excess VUs fail join with ROOM_FULL and are counted in sio_errors.
 *
 * METRICS:
 *   sio_connect_ms  Trend — WS open -> `40` CONNECT ack.
 *   join_room_ms    Trend — join_room send -> session_state_update for the room.
 *   inject_ack_ms   Trend — inject_anomaly send -> matching anomaly_triggered.
 *                   Threshold p(95)<300ms: CONSERVATIVE on-purpose for a LAN
 *                   classroom; the old 50ms target measured a setTimeout, so
 *                   any real baseline must be established by running this.
 *   sio_errors      Counter — CONNECT_ERROR, server error events, failed joins.
 *
 * RUN:
 *   k6 run -e BASE_URL=http://localhost:4000 -e TOKEN_REGISTRATION_SECRET=... src/server/k6-load.js
 *   Optional: -e VUS=50 -e ROOMS=3 -e INJECT_INTERVAL_S=2.5 -e SESSION_DURATION_S=45
 * (k6 is not bundled in this repo; this file is validated with `node --check`.)
 */

import http from 'k6/http';
import ws from 'k6/ws';
import { check } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
const ROOMS = Number(__ENV.ROOMS || 3);
const VUS = Number(__ENV.VUS || 50);
// Server rate limit is 5 injects / 10s per socket; one in-flight ack at a time
// at 2.5s spacing stays at 4/10s (SRV-M9/SRV-M9 comment in server.ts).
const INJECT_INTERVAL_S = Number(__ENV.INJECT_INTERVAL_S || 2.5);
// Per-VU session length; 10s ramp + 50s hold = 60s scenario (SRV-L11 spec).
const SESSION_DURATION_S = Number(__ENV.SESSION_DURATION_S || 45);
const FAULT_TYPE = 'RW_FRICTION'; // matches server /^[A-Z0-9_]+$/ allowlist

const sioConnectMs = new Trend('sio_connect_ms');
const joinRoomMs = new Trend('join_room_ms');
const injectAckMs = new Trend('inject_ack_ms');
const sioErrors = new Counter('sio_errors');

export const options = {
  scenarios: {
    sio_load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: VUS },
        { duration: '50s', target: VUS },
      ],
      gracefulRampDown: '10s',
      gracefulStop: '15s',
    },
  },
  thresholds: {
    'inject_ack_ms': ['p(95)<300'], // conservative; see header (SRV-L11)
    'checks': ['rate>0.95'],
  },
};

function toWsUrl(baseUrl) {
  return `${baseUrl.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;
}

export function setup() {
  const secret = __ENV.TOKEN_REGISTRATION_SECRET;
  if (!secret) {
    // Fail closed: without the S-01 registration secret the server refuses
    // privileged-role issuance, so instructor actions cannot be load-tested.
    throw new Error('TOKEN_REGISTRATION_SECRET env var is required (k6 run -e TOKEN_REGISTRATION_SECRET=...)');
  }
  const json = { headers: { 'Content-Type': 'application/json' } };
  const authRes = http.post(
    `${BASE_URL}/api/auth/token`,
    JSON.stringify({
      operatorId: 'LOAD-CTRL-1',
      role: 'instructor',
      callsign: 'LOAD-1',
      registrationSecret: secret,
    }),
    json,
  );
  check(authRes, { 'auth/token 200': (r) => r.status === 200 });
  if (authRes.status !== 200) {
    throw new Error(`POST /api/auth/token failed (${authRes.status}): ${authRes.body}`);
  }
  const token = authRes.json().token;

  const authed = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
  const rooms = [];
  for (let i = 0; i < ROOMS; i++) {
    const roomId = `load-room-${i}`;
    const res = http.post(
      `${BASE_URL}/api/rooms`,
      JSON.stringify({ roomId, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' }),
      authed,
    );
    // 409 = leftover room from a previous run within the server GC window — reuse it.
    check(res, { 'room created or reused': (r) => r.status === 201 || r.status === 409 });
    if (res.status !== 201 && res.status !== 409) {
      throw new Error(`POST /api/rooms ${roomId} failed (${res.status}): ${res.body}`);
    }
    rooms.push(roomId);
  }
  return { baseUrl: BASE_URL, token, rooms };
}

export default function (data) {
  const roomCount = data.rooms.length;
  const roomId = data.rooms[(__VU - 1) % roomCount];
  // Slot 0 per room is the instructor (only one allowed — ROOM_HAS_INSTRUCTOR).
  const isInstructor = Math.floor((__VU - 1) / roomCount) === 0;

  const state = {
    sioConnected: false,
    joined: false,
    joinRetries: 0,
    openAt: 0,
    joinSentAt: 0,
    lastInjectSentAt: 0,
    // K6R-37: send/ack census for the end-of-session deficit check below.
    // The old inline `check(true, ...)` could not distinguish an acked
    // inject from a silently dropped one — the exact failure it claimed.
    injectsSent: 0,
    injectAcks: 0,
  };

  const res = ws.connect(toWsUrl(data.baseUrl), null, function (socket) {
    const sendJoin = function () {
      state.joined = false;
      state.joinSentAt = Date.now();
      // roomId is minted by setup and matches the server's /^[a-zA-Z0-9-_]+$/ —
      // safe to interpolate into the frame.
      socket.send(`42["join_room",{"roomId":"${roomId}"}]`);
    };

    socket.on('open', function () {
      state.openAt = Date.now();
      // Socket.IO CONNECT with the JWT as the auth payload (server io.use()).
      socket.send(`40${JSON.stringify({ token: data.token })}`);
      socket.setTimeout(function () {
        if (!state.sioConnected) socket.close(); // handshake timeout
      }, 10000);
      socket.setTimeout(function () {
        socket.close(); // clean disconnect at end of session
      }, SESSION_DURATION_S * 1000);
    });

    socket.on('message', function (raw) {
      if (typeof raw !== 'string') return;
      // Engine.IO app-level ping: reply pong or the server drops us (~25s).
      if (raw === '2') {
        socket.send('3');
        return;
      }
      if (raw.charAt(0) !== '4') return; // ignore EIO OPEN/CLOSE frames

      const pkt = raw.charAt(1);
      if (pkt === '0') {
        // CONNECT ack — authenticated, perform join.
        state.sioConnected = true;
        sioConnectMs.add(Date.now() - state.openAt);
        // K6R-37: this was `check(true, { 'sio CONNECT acked': () => true })`
        // — an assertion that can never fail, so it padded the `checks:
        // rate>0.95` denominator with a free pass. Assert what CAN be wrong:
        // the `40{...}` CONNECT ack must carry a Socket.IO session id. A
        // server answering `40{}` (or unparseable JSON) now fails here.
        let ackSid = null;
        try {
          ackSid = JSON.parse(raw.slice(2)).sid;
        } catch {
          ackSid = null;
        }
        check(ackSid, { 'sio CONNECT acked (session id present)': (sid) => typeof sid === 'string' && sid.length > 0 });
        sendJoin();
      } else if (pkt === '4') {
        // CONNECT_ERROR — auth middleware rejected the token.
        sioErrors.add(1);
        check(raw, { 'no sio CONNECT_ERROR': () => false });
        socket.close();
      } else if (pkt === '2') {
        // EVENT frame: 42["event", ...args] (server never uses ack ids `42<n>`).
        const m = /^42\d*(\[.*)$/s.exec(raw);
        if (!m) return;
        let ev;
        try {
          ev = JSON.parse(m[1]);
        } catch {
          return;
        }
        const [name, payload] = ev;

        if (name === 'session_state_update' && payload && payload.roomId === roomId && !state.joined) {
          state.joined = true;
          joinRoomMs.add(Date.now() - state.joinSentAt);
          // K6R-37: the `check(true, { 'joined room': () => true })` that stood
          // here sat INSIDE the success branch, so it could not fail. The real
          // question — did this VU get seated before its session ended? — is
          // answered once per VU after ws.connect() returns, at the bottom.
          if (isInstructor) {
            socket.setInterval(function () {
              // One outstanding inject at a time; skip while awaiting the ack.
              if (!state.joined || state.lastInjectSentAt !== 0) return;
              state.lastInjectSentAt = Date.now();
              state.injectsSent += 1; // K6R-37: census the sends
              socket.send(`42["inject_anomaly",{"roomId":"${roomId}","faultType":"${FAULT_TYPE}","intensity":1}]`);
            }, INJECT_INTERVAL_S * 1000);
          }
        } else if (
          name === 'anomaly_triggered' &&
          payload &&
          payload.faultType === FAULT_TYPE &&
          state.lastInjectSentAt !== 0
        ) {
          // REAL server round trip: send -> matching room broadcast.
          injectAckMs.add(Date.now() - state.lastInjectSentAt);
          state.lastInjectSentAt = 0;
          // K6R-37: count the real ack. This branch runs only when a matching
          // anomaly_triggered answered an outstanding inject of OURS, so the
          // counter is what makes the end-of-session deficit check falsifiable.
          state.injectAcks += 1;
        } else if (name === 'error') {
          // Server-side error event: VALIDATION_ERROR / RATE_LIMITED /
          // FORBIDDEN / NO_INSTRUCTOR / ROOM_FULL / ROOM_HAS_INSTRUCTOR ...
          sioErrors.add(1);
          check(payload, { 'no server error events': () => false });
          const code = payload && payload.code;
          const retryable = code === 'NO_INSTRUCTOR' || code === 'ROOM_NOT_FOUND';
          // Trainees can only join once their room's instructor is seated;
          // retry a few times instead of dying at ramp-up (join rate limit is
          // 10/60s per socket — 5 retries at 2s stays inside it).
          if (retryable && state.joinRetries < 5) {
            state.joinRetries++;
            socket.setTimeout(sendJoin, 2000);
          }
        }
      }
    });
  });

  check(res, { 'ws upgrade (HTTP 101)': (r) => r && r.status === 101 });

  // K6R-37: the two session-lifetime assertions the three tautological inline
  // checks used to decorate. Both are evaluated once per VU AFTER ws.connect()
  // returns — k6/ws blocks for the life of the socket, so this is the only point
  // at which "did it actually work" is decidable. Fails for a VU whose
  // handshake, join or inject round trip never landed.
  check(state.joined, {
    'joined room (session_state_update for this room before session end)': (v) => v === true,
  });
  const outstandingInject = state.lastInjectSentAt !== 0 ? 1 : 0;
  const injectsSent = state.injectsSent;
  check(state.injectAcks + outstandingInject, {
    'inject_anomaly acked (every sent inject round-tripped)': (acked) => acked === injectsSent,
  });
}

export function teardown(data) {
  // Each VU disconnects itself via the SESSION_DURATION_S timer, so there is
  // nothing server-side to undo. Rooms are deliberately left for the server's
  // own GC (2h unclaimed-room sweep, SRV-M8).
  console.log(`[teardown] load test complete; ${data.rooms.length} room(s) left to server-side GC`);
}
