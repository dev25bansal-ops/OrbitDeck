#!/usr/bin/env node
// srd-mock-host self-test — deterministic end-to-end check.
//
//  1. starts a throwaway OrbitDeck server on PORT=4012 (tsx child, .env loaded
//     by the server itself via dotenv with cwd=src/server; scratch data dir so
//     the real D:/OrbitDeck/data is never touched — the sibling
//     tools/srd-protocol-check harness uses PORT=4011 and is left alone)
//  2. starts mock-host.mjs against it: --script selftest (2 s active + 2 s
//     recovery tail per fault), --fault-interval 3, --duration 12 — so a 12 s
//     run covers 4 faults and at least 3 full fault→recovery→alarm-clear
//     cycles (the demo script's 45 s interval would not fit one cycle)
//  3. connects a raw TRAINEE socket (anonymous trainee token mint, join_room
//     with retries until the instructor seat is seated) to the same room
//  4. ASSERTS:
//       a. mirror_state count within the expected 10 Hz band for the
//          observation window (count >= 90, rate 8.5–11.5 Hz)
//       b. >= 1 alarm appears (cleared=false) and is later seen cleared=true
//       c. the state carries the exact field names OrbitDeckState.cs reads
//          (checklist of >= 15 top-level keys + nested component keys)
//       d. missionTimeSeconds is monotonic non-decreasing across the stream
//  5. prints PASS/FAIL per check + final verdict; exit 0 on PASS, 1 on FAIL.
//     The server child is killed on every exit path.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SERVER_DIR = path.join(REPO_ROOT, 'src', 'server');
const TSX_CLI = path.join(SERVER_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const MOCK_HOST = path.join(__dirname, 'mock-host.mjs');

const PORT = 4012; // 4011 belongs to the srd-protocol-check harness
const BASE = `http://127.0.0.1:${PORT}`;
const SCRATCH = 'D:/OrbitDeck/.tmp-srdmock'; // task-mandated scratch (gitignored via .tmp-*/)
const ROOM = `srd-self-${process.pid}`;      // unique per run (regex ^[a-zA-Z0-9-_]+$)
const DURATION_S = 12;

const { io } = createRequire(path.join(REPO_ROOT, 'src', 'web', 'node_modules', 'socket.io-client', 'package.json'))('socket.io-client');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

// ─── child lifecycle ─────────────────────────────────────────────────────────
let serverChild = null;
let hostChild = null;
let scratchKept = false;

function cleanup(failed) {
  for (const child of [hostChild, serverChild]) {
    if (child && !child.killed) {
      try { child.kill(); } catch { /* already gone */ }
    }
  }
  // SIGTERM on Windows maps to TerminateProcess; give it a moment, then force.
  setTimeout(() => {
    for (const child of [hostChild, serverChild]) {
      if (child && child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    }
  }, 4000).unref();
  try {
    if (!failed && !scratchKept) fs.rmSync(SCRATCH, { recursive: true, force: true });
    else if (failed) console.log(`[self-test] kept scratch for inspection: ${SCRATCH}`);
  } catch { /* best effort */ }
}
process.on('SIGINT', () => { console.log('\n[self-test] interrupted'); cleanup(true); process.exit(1); });

function spawnAndLog(name, cmd, args, env, logFile) {
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });
  const child = spawn(cmd, args, {
    cwd: SERVER_DIR,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => {
    logStream.write(d);
    process.stdout.write(`    [${name}] ${d.toString().trimEnd()}\n`);
  });
  child.stderr.on('data', (d) => {
    logStream.write(d);
    process.stderr.write(`    [${name}] ${d.toString().trimEnd()}\n`);
  });
  child.on('error', (e) => {
    process.stderr.write(`    [${name}] spawn error: ${e.message}\n`);
  });
  return child;
}

function waitExit(child, ms, label) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const t = setTimeout(() => resolve('timeout'), ms);
    child.on('exit', (code) => { clearTimeout(t); resolve(code); });
  });
}

async function waitForServerHealth(timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.status === 200) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function mintToken(role, extra = {}) {
  const res = await fetch(`${BASE}/api/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role, ...extra }),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status !== 200 || !json.token) throw new Error(`mint ${role} failed (HTTP ${res.status}): ${json.error ?? 'no token'}`);
  return json.token;
}

// ─── field-name checklist (OrbitDeckState.cs — JsonUtility matches by name) ─
// Top-level `state` keys the C# mirror declares (RdwState), then the nested
// component keys, and the mirror envelope + alarm keys.
const CHECKLIST = {
  'state (top level, RdwState)': ['timestamp', 'missionTimeSeconds', 'altitudeKm', 'velocityKmS', 'latitudeDeg',
    'longitudeDeg', 'inclinationDeg', 'inEclipse', 'orbitalPeriodMin', 'attitude', 'reactionWheels',
    'starTrackers', 'propulsion', 'battery', 'rf', 'thermalNodes', 'solarArrays', 'globalHealth', 'activeAlarmsCount'],
  'attitude (RdwAttitude)': ['rollDeg', 'pitchDeg', 'yawDeg', 'ratesDegS', 'mode'],
  'reactionWheels[i] (RdwWheel)': ['id', 'serialNumber', 'speedRpm', 'targetSpeedRpm', 'currentDrawAmps', 'temperatureC', 'frictionCoeff', 'health', 'status', 'isActive'],
  'starTrackers[i] (RdwStarTracker)': ['id', 'serialNumber', 'locked', 'trackedStars', 'quaternion', 'validRate', 'status'],
  'propulsion (RdwPropulsion)': ['propellantMassKg', 'tankPressureBar', 'chamberTempC', 'valveState', 'thrustN', 'specificImpulseS', 'status'],
  'battery (RdwBattery)': ['totalVoltageV', 'busVoltageV', 'totalCurrentAmps', 'stateOfChargePct', 'netPowerWatts', 'status'],
  'rf (RdwRf)': ['snrDb', 'carrierLock', 'frequencyMhz'],
  'thermalNodes[i] (RdwThermalNode)': ['id', 'name', 'temperatureC', 'minTempLimitC', 'maxTempLimitC', 'heaterActive', 'status'],
  'solarArrays[i] (RdwSolarArray)': ['panel', 'sunAngleDeg', 'voltageV', 'currentAmps', 'powerWatts', 'isDeployed', 'temperatureC'],
  'mirror envelope (RdwMirrorState)': ['state', 'alarms', 'missionTimeSeconds', 'from', 'ts'],
  'alarms[i] (RdwAlarm)': ['id', 'timestamp', 'subsystem', 'component', 'severity', 'title', 'message', 'acknowledged', 'cleared', 'suggestedAction'],
};

function pickLatestChecklistStates(mirrors) {
  // Use the last mirror (post-fault-recovery, so all fields present) plus the
  // last mirror that carried a non-empty alarms array.
  const last = mirrors[mirrors.length - 1];
  const withAlarm = [...mirrors].reverse().find((m) => m.alarms?.length > 0) ?? last;
  return { last, withAlarm };
}

// ─── main ───────────────────────────────────────────────────────────────────
async function main() {
  console.log(`[self-test] scratch=${SCRATCH} port=${PORT} room=${ROOM} duration=${DURATION_S}s`);
  fs.mkdirSync(SCRATCH, { recursive: true });
  const dataDir = path.join(SCRATCH, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  // 1. throwaway server (PORT override wins: the server's dotenv.config()
  //    does not clobber existing process.env vars; ORBITDECK_DATA_DIR isolates
  //    credentials.json / session checkpoints from the real data dir)
  serverChild = spawnAndLog('server', process.execPath, [TSX_CLI, path.join(SERVER_DIR, 'src', 'server.ts')],
    { PORT: String(PORT), ORBITDECK_DATA_DIR: dataDir, LOG_LEVEL: 'info' }, path.join(SCRATCH, 'server.log'));
  if (!(await waitForServerHealth())) {
    check('server starts on PORT=4012', false, 'no /api/health 200 within 60 s');
    finish(false);
    return;
  }
  check('server starts on PORT=4012', true);

  // 2. mock host: selftest script (2s active + 2s tail), fault every 3 s
  const hostStartWall = Date.now();
  hostChild = spawnAndLog('host', process.execPath,
    [MOCK_HOST, '--server', BASE, '--room', ROOM, '--script', 'selftest',
      '--fault-interval', '3', '--duration', String(DURATION_S), '--operator', 'SRD-MOCK-SELFTEST'],
    { ORBITDECK_DATA_DIR: dataDir }, path.join(SCRATCH, 'mock-host.log'));

  // 3. raw trainee seat. The instructor seat (mock host) is only seated ~1 s
  //    into the host's life, so join with a bounded retry — the server's join
  //    rate limit is 10/60 s per socket, so cap retries at 5 (NO_INSTRUCTOR /
  //    ROOM_NOT_FOUND are the expected transient denials while the mock is
  //    still seating itself).
  const traineeToken = await mintToken('trainee');
  const trainee = io(BASE, { auth: { token: traineeToken }, transports: ['websocket', 'polling'], reconnection: false });

  const mirrors = [];               // every mirror_state payload
  const alarmHistory = new Map();   // id → { activeSeen, clearedSeen }
  let joinedAt = 0;
  let joinRetries = 0;
  let traineeFatal = null;

  const tryJoin = () => {
    if (joinedAt || traineeFatal) return;
    trainee.emit('join_room', { roomId: ROOM, spacecraftId: 'pixxel-firefly-01', scenarioId: 'SCN-ADCS-01' });
  };

  const traineeJoinDone = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!joinedAt && !traineeFatal) reject(new Error('trainee join timeout (25 s)'));
    }, 25000);
    trainee.on('session_state_update', (s) => {
      if (joinedAt) return;
      joinedAt = Date.now();
      clearTimeout(timer);
      resolve(s);
    });
    trainee.on('error', (p) => {
      if (joinedAt) return;
      const code = p?.code;
      if ((code === 'NO_INSTRUCTOR' || code === 'ROOM_NOT_FOUND') && joinRetries < 5) {
        joinRetries += 1;
        setTimeout(tryJoin, 1000);
        return;
      }
      if (code === 'RATE_LIMITED') {
        traineeFatal = true;
        clearTimeout(timer);
        reject(new Error('trainee join rate-limited after 5 retries (mock host probably failed to seat)'));
        return;
      }
      traineeFatal = true;
      clearTimeout(timer);
      reject(new Error(`trainee error: ${code ?? '?'} ${p?.message ?? ''}`));
    });
    trainee.on('connect_error', (e) => {
      if (joinedAt) return;
      traineeFatal = true;
      clearTimeout(timer);
      reject(new Error(`trainee connect_error: ${e.message}`));
    });
  });

  trainee.on('connect', tryJoin);

  trainee.on('mirror_state', (m) => {
    mirrors.push(m);
    for (const a of m.alarms ?? []) {
      const h = alarmHistory.get(a.id) ?? { activeSeen: false, clearedSeen: false };
      if (a.cleared) h.clearedSeen = true; else h.activeSeen = true;
      alarmHistory.set(a.id, h);
    }
  });

  try {
    await traineeJoinDone;
  } catch (e) {
    check('trainee joins the room', false, e.message);
    finish(false);
    return;
  }
  check('trainee joins the room', true, `joined ~${((Date.now() - hostStartWall) / 1000).toFixed(1)} s after host start`);

  // 4. collect for the host's full duration (+2 s margin for teardown)
  const collectUntil = hostStartWall + (DURATION_S + 4) * 1000;
  while (Date.now() < collectUntil) {
    await new Promise((r) => setTimeout(r, 200));
    if (hostChild.exitCode !== null) break;
  }
  const hostExit = await waitExit(hostChild, 8000, 'host');
  try { trainee.disconnect(); } catch { /* already gone */ }

  const observedMs = mirrors.length > 1
    ? mirrors[mirrors.length - 1].ts - mirrors[0].ts
    : 0;
  const rateHz = observedMs > 0 ? ((mirrors.length - 1) / (observedMs / 1000)) : 0;

  // ── check a: 10 Hz stream ──
  check('mirror_state rate ~10 Hz',
    mirrors.length >= 90 && rateHz >= 8.5 && rateHz <= 11.5,
    `${mirrors.length} events in ${(observedMs / 1000).toFixed(2)} s = ${rateHz.toFixed(2)} Hz (need >=90 events, 8.5–11.5 Hz)`);
  check('mock host exited cleanly on duration', hostExit === 0, `exit code ${hostExit}`);

  // ── check b: alarm appear + clear ──
  const seenAlarm = [...alarmHistory.entries()].find(([, h]) => h.activeSeen && h.clearedSeen);
  const anyAlarm = [...alarmHistory.entries()].find(([, h]) => h.activeSeen);
  check('alarm appears and clears', !!seenAlarm,
    seenAlarm
      ? `alarm "${seenAlarm[0]}" active then cleared (${alarmHistory.size} distinct alarms total)`
      : anyAlarm
        ? `alarm "${anyAlarm[0]}" appeared but was never seen cleared (${[...alarmHistory.keys()].join(', ')})`
        : 'no alarms observed at all');

  // ── check c: field-name checklist ──
  const { last, withAlarm } = pickLatestChecklistStates(mirrors);
  let missing = [];
  const expectKeys = (obj, keys, label) => {
    for (const k of keys) if (!(k in (obj ?? {}))) missing.push(`${label}.${k}`);
  };
  if (last) {
    const s = last.state;
    for (const [label, keys] of Object.entries(CHECKLIST)) {
      if (label === 'mirror envelope (RdwMirrorState)') expectKeys(last, keys, 'mirror');
      else if (label === 'alarms[i] (RdwAlarm)') {
        const a = (withAlarm.alarms ?? [])[0];
        if (a) expectKeys(a, keys, 'alarms[i]');
      } else if (label.startsWith('state')) expectKeys(s, keys, 'state');
      else if (label.startsWith('attitude')) expectKeys(s.attitude, keys, 'state.attitude');
      else if (label.startsWith('reactionWheels')) expectKeys(s.reactionWheels?.[0], keys, 'reactionWheels[i]');
      else if (label.startsWith('starTrackers')) expectKeys(s.starTrackers?.[0], keys, 'starTrackers[i]');
      else if (label.startsWith('propulsion')) expectKeys(s.propulsion, keys, 'state.propulsion');
      else if (label.startsWith('battery')) expectKeys(s.battery, keys, 'state.battery');
      else if (label.startsWith('rf')) expectKeys(s.rf, keys, 'state.rf');
      else if (label.startsWith('thermalNodes')) expectKeys(s.thermalNodes?.[0], keys, 'thermalNodes[i]');
      else if (label.startsWith('solarArrays')) expectKeys(s.solarArrays?.[0], keys, 'solarArrays[i]');
    }
  }
  const topCount = CHECKLIST['state (top level, RdwState)'].length;
  check(`state field names match OrbitDeckState.cs (checklist >= ${topCount} top-level keys)`,
    last !== undefined && missing.length === 0,
    missing.length === 0 ? `all ${topCount} top-level + nested component + alarm + envelope keys present`
      : `MISSING: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ` (+${missing.length - 12} more)` : ''}`);

  // ── check d: missionTimeSeconds monotonic ──
  let monotonic = true;
  let firstMt = null;
  let lastMt = null;
  for (const m of mirrors) {
    const mt = m.missionTimeSeconds;
    if (firstMt === null) firstMt = mt;
    if (lastMt !== null && mt < lastMt) { monotonic = false; break; }
    lastMt = mt;
    const smt = m.state?.missionTimeSeconds;
    if (smt !== undefined && lastMt !== null && smt < lastMt) { monotonic = false; break; }
  }
  check('missionTimeSeconds monotonic', monotonic && lastMt >= 8,
    `T+${firstMt} → T+${lastMt} s across ${mirrors.length} events (state.missionTimeSeconds checked too)`);

  finish(!results.some((r) => !r.ok), { rateHz, count: mirrors.length });
}

function finish(ok, stats) {
  console.log('');
  if (ok) {
    console.log(`SELF-TEST PASS  (${stats ? `${stats.count} mirror events @ ${stats.rateHz.toFixed(2)} Hz` : ''})`);
    cleanup(false);
    process.exit(0);
  } else {
    const failed = results.filter((r) => !r.ok).map((r) => r.name);
    console.log(`SELF-TEST FAIL  (${failed.join('; ')})`);
    cleanup(true);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(`[self-test] fatal: ${e?.stack ?? e}`);
  finish(false);
});
