#!/usr/bin/env node
// OrbitDeck SRD mock host — a headless, SCRIPTED host for the Sony SRD viewer.
//
// Plays the host-console role over the OrbitDeck gateway so the Unity SRD
// viewer (unity-srd-viewer/, a trainee seat) can be exercised on the display
// WITHOUT the full web console running:
//
//   1. mints an instructor token          POST /api/auth/token (ENH-07 secret)
//   2. creates (or joins) a room          POST /api/rooms / join_room
//   3. claims the host seat (auto on first host_state — server.ts S1 M-4)
//   4. streams `host_state` at 10 Hz      → relayed to the room as `mirror_state`
//
// The streamed `state` is a plain record with NO server-side field validation
// (server.ts HostStateSchema is structural only), so this script emits
// EXACTLY the field names the Unity viewer's C# mirror reads
// (unity-srd-viewer/Assets/Scripts/OrbitDeck/OrbitDeckState.cs), with nominal
// values mirrored from src/web/src/sim/physicsEngine.ts
// (getInitialNominalState, pixxel-firefly-01) and fault trajectories taken
// from the engine's fault handlers + recovery tails.
//
// THIS IS A SYNTHETIC HOST FOR DISPLAY BRING-UP. The real web console remains
// the source of truth for the real twin (see README.md "Honest limits").
//
// NOTE (portability): socket.io-client is NOT installed in this tool's own
// node_modules — it is loaded via createRequire() from the repo's
// src/web/node_modules (fallback: src/server/node_modules). The coordinator
// can swap loadSocketIoClient() for a local dependency to make it portable.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// ─── repo layout ─────────────────────────────────────────────────────────────
// This file lives at <repo>/tools/srd-mock-host/mock-host.mjs.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ENV_FILE = path.join(REPO_ROOT, 'src', 'server', '.env');

// ─── socket.io-client (repo-provided, no local npm install) ─────────────────
function loadSocketIoClient() {
  const candidates = [
    path.join(REPO_ROOT, 'src', 'web', 'node_modules', 'socket.io-client', 'package.json'),
    path.join(REPO_ROOT, 'src', 'server', 'node_modules', 'socket.io-client', 'package.json'),
  ];
  for (const pkg of candidates) {
    if (fs.existsSync(pkg)) {
      return createRequire(pkg)('socket.io-client');
    }
  }
  console.error('[srd-mock-host] socket.io-client not found under ' +
    'src/web/node_modules or src/server/node_modules — is the repo checked out with deps installed?');
  process.exit(2);
}
const { io } = loadSocketIoClient();

// ─── .env (dotenv-style parse; secret values are NEVER printed) ─────────────
function parseDotEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.length >= 2 && ((val[0] === '"' && val.endsWith('"')) || (val[0] === "'" && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}
function requireRegistrationSecret() {
  const env = parseDotEnv(ENV_FILE);
  const secret = env.TOKEN_REGISTRATION_SECRET;
  if (!secret) {
    console.error(`[srd-mock-host] TOKEN_REGISTRATION_SECRET is not set in ${ENV_FILE} — ` +
      'the server refuses privileged (instructor) token mints without it (S-01 fail-closed).');
    process.exit(2);
  }
  return secret;
}

// ─── CLI ───────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {
    server: 'http://localhost:4000',
    room: 'srd-demo',
    createRoom: false,
    duration: 0,            // 0 = run forever
    script: 'demo',
    faultInterval: 45,      // seconds between faults (demo default; selftest overrides)
    operator: 'SRD-MOCK-HOST',
    help: false,
  };
  let i = 0;
  // `next()` closes over the loop's `i` binding so consuming a flag value
  // also advances the loop (a by-value parameter would not).
  const next = (flag) => {
    if (i + 1 >= argv.length) { console.error(`[srd-mock-host] ${flag} needs a value`); process.exit(2); }
    return argv[++i];
  };
  while (i < argv.length) {
    const a = argv[i];
    switch (a) {
      case '--server': args.server = next(a).replace(/\/$/, ''); break;
      case '--room': args.room = next(a); break;
      case '--create-room': args.createRoom = true; break;
      case '--duration': args.duration = Math.max(0, Number(next(a))); break;
      case '--script': args.script = next(a); break;
      case '--fault-interval': args.faultInterval = Math.max(0.5, Number(next(a))); break;
      case '--operator': args.operator = next(a); break;
      case '--help': case '-h': args.help = true; break;
      default: console.error(`[srd-mock-host] unknown flag: ${a}\n`); args.help = true;
    }
    i += 1;
  }
  if (!Number.isFinite(args.duration)) { console.error('--duration must be a number (seconds, 0 = forever)'); process.exit(2); }
  if (!Number.isFinite(args.faultInterval)) { console.error('--fault-interval must be a number (seconds)'); process.exit(2); }
  if (!/^[A-Z0-9-_]+$/.test(args.operator)) {
    console.error('--operator must match ^[A-Z0-9-_]+$ (the mint schema AuthBodySchema)');
    process.exit(2);
  }
  if (!['demo', 'nominal', 'selftest'].includes(args.script)) {
    console.error(`--script must be one of: demo, nominal, selftest (got "${args.script}")`);
    process.exit(2);
  }
  return args;
}
function printHelp() {
  console.log(`srd-mock-host — scripted host for the OrbitDeck Sony SRD viewer

Usage: node mock-host.mjs [flags]
  --server <url>         OrbitDeck server base URL (default http://localhost:4000)
  --room <id>            room id, ^[a-zA-Z0-9-_]+$ (default srd-demo)
  --create-room          create the room up front instead of trying to join first
  --duration <s>         stop after N seconds (default 0 = run forever)
  --script <name>        demo (fault every 45s) | nominal (no faults) |
                         selftest (fast 2s faults; pair with --fault-interval)
  --fault-interval <s>   seconds between faults (default 45)
  --operator <id>        instructor operatorId to mint (default SRD-MOCK-HOST)

The tool reads TOKEN_REGISTRATION_SECRET from src/server/.env itself
(dotenv-style parse, value never printed) and mints the instructor token
with it. Ctrl-C (SIGINT) disconnects cleanly and exits 0.`);
}

// ─── HTTP helpers (Node 18+ global fetch) ────────────────────────────────────
async function postJson(url, body, token) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, json };
}
async function mintToken(server, body) {
  const { status, json } = await postJson(`${server}/api/auth/token`, body);
  if (status !== 200 || !json?.token) {
    throw new Error(`token mint failed (HTTP ${status}): ${json?.error ?? 'no token in response'}`);
  }
  return json; // { token, operatorId, role, expiresInSeconds }
}

// ─── deterministic PRNG (Mulberry32 — same family the engine uses, H-5) ─────
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─── rounding + the engine's recovery approach (WEB-B2) ─────────────────────
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
// target + (cur - target) * e^(-dt/tau) — physicsEngine.ts approach()
function approach(current, target, dt, tau) {
  return target + (current - target) * Math.exp(-dt / tau);
}
const RECOVERY_TAU = 2.5; // engine: RECOVERY_TAIL_TAU_SEC

// ─── orbital / sun geometry — the engine's own fallback formulas ────────────
// groundTrackLatitudeDeg (utils/groundTrack.ts), the longitude fallback in
// update(), solarBetaRad (utils/sunGeometry.ts) with the engine's -22.5°
// LTAN assumption. Same formulas ⇒ the mock's ground track, eclipse and
// panel-angle breathing match what the real twin produces.
const EARTH_RADIUS_KM = 6371;
function solarDeclinationDegFromDoy(doy) { return 23.44 * Math.sin((2 * Math.PI * (doy - 81)) / 365); }
function dayOfYear(date) {
  const start = new Date(date.getFullYear(), 0, 0);
  return Math.floor((date.getTime() - start.getTime()) / 86400000);
}

// ─── nominal state ───────────────────────────────────────────────────────────
// Values are the engine's seeds (physicsEngine.ts getInitialNominalState,
// spacecraft pixxel-firefly-01: 520 km SSO, 97.4°, 95.2 min). Field names
// match OrbitDeckState.cs exactly (Unity JsonUtility matches by name) and are
// a superset-friendly subset of src/web/src/types/satellite.ts.
function nominalState() {
  return {
    timestamp: Date.now(),
    missionTimeSeconds: 0,

    altitudeKm: 520,
    velocityKmS: 7.61,
    latitudeDeg: 12.9716,
    longitudeDeg: 77.5946,
    inclinationDeg: 97.4,
    inEclipse: false,
    orbitalPeriodMin: 95.2,

    attitude: {
      rollDeg: 0.08,
      pitchDeg: -0.04,
      yawDeg: 0.15,
      ratesDegS: [0.002, -0.001, 0.003],
      mode: 'NadirPointing',
    },

    reactionWheels: [
      { id: 1, serialNumber: 'RW-SIN-0142', speedRpm: 2450, targetSpeedRpm: 2400, currentDrawAmps: 0.42, temperatureC: 23.5, frictionCoeff: 0.012, health: 98, status: 'nominal', isActive: true },
      { id: 2, serialNumber: 'RW-SIN-0143', speedRpm: 1820, targetSpeedRpm: 1800, currentDrawAmps: 0.38, temperatureC: 24.1, frictionCoeff: 0.011, health: 99, status: 'nominal', isActive: true },
      { id: 3, serialNumber: 'RW-SIN-0144', speedRpm: 2100, targetSpeedRpm: 2150, currentDrawAmps: 0.40, temperatureC: 22.8, frictionCoeff: 0.013, health: 97, status: 'nominal', isActive: true },
      { id: 4, serialNumber: 'RW-SIN-0145', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0.02, temperatureC: 19.5, frictionCoeff: 0.010, health: 100, status: 'nominal', isActive: false },
    ],

    starTrackers: [
      { id: 1, serialNumber: 'ST-OPT-901', locked: true, trackedStars: 18, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
      { id: 2, serialNumber: 'ST-OPT-902', locked: true, trackedStars: 14, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
    ],

    propulsion: {
      propellantMassKg: 3.45,
      tankPressureBar: 18.2,
      chamberTempC: 21.0,
      valveState: 'Closed',
      thrustN: 0.0,
      specificImpulseS: 220,
      status: 'nominal',
    },

    battery: {
      cells: [
        { id: 1, voltageV: 4.12, temperatureC: 21.4, stateOfChargePct: 91.2, currentDrawAmps: 0.93, status: 'nominal' },
        { id: 2, voltageV: 4.11, temperatureC: 21.8, stateOfChargePct: 91.0, currentDrawAmps: 0.92, status: 'nominal' },
        { id: 3, voltageV: 4.13, temperatureC: 21.2, stateOfChargePct: 91.5, currentDrawAmps: 0.94, status: 'nominal' },
        { id: 4, voltageV: 4.12, temperatureC: 22.0, stateOfChargePct: 91.3, currentDrawAmps: 0.93, status: 'nominal' },
      ],
      totalVoltageV: 16.48,
      busVoltageV: 28.12,
      totalCurrentAmps: 3.72,
      stateOfChargePct: 91.25,
      netPowerWatts: 25.1,
      capacityAh: 20.0,
      status: 'nominal',
    },

    solarArrays: [
      { panel: 'Port', sunAngleDeg: 14.2, voltageV: 32.4, currentAmps: 2.1, powerWatts: 68.0, isDeployed: true, temperatureC: 45.2 },
      { panel: 'Starboard', sunAngleDeg: 14.8, voltageV: 32.2, currentAmps: 2.05, powerWatts: 66.0, isDeployed: true, temperatureC: 44.8 },
    ],

    thermalNodes: [
      { id: 'OBC', name: 'On-Board Computer Core', temperatureC: 28.5, minTempLimitC: -10, maxTempLimitC: 55, heaterActive: false, status: 'nominal' },
      { id: 'BAT', name: 'Battery Module Assembly', temperatureC: 21.6, minTempLimitC: 0, maxTempLimitC: 40, heaterActive: false, status: 'nominal' },
      { id: 'PAYLOAD', name: 'Optical/SAR Payload Assembly', temperatureC: 18.2, minTempLimitC: -20, maxTempLimitC: 35, heaterActive: false, status: 'nominal' },
      { id: 'RW_BOX', name: 'ADCS Reaction Wheel Bay', temperatureC: 23.5, minTempLimitC: -15, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
      { id: 'TX_S_BAND', name: 'S-Band Transmitter Amplifier', temperatureC: 34.2, minTempLimitC: -10, maxTempLimitC: 65, heaterActive: false, status: 'nominal' },
      { id: 'PROPULSION', name: 'RCS Propellant Manifold', temperatureC: 21.0, minTempLimitC: -15, maxTempLimitC: 60, heaterActive: false, status: 'nominal' },
    ],

    rf: {
      txPowerDbm: 30.0,
      rxSignalDbm: -88.4,
      snrDb: 18.2,
      bitErrorRate: 1e-7,
      downlinkDataRateKbps: 2048,
      uplinkDataRateKbps: 64,
      carrierLock: true,
      frequencyMhz: 2245.5,
      polarization: 'RHCP',
      dopplerShiftHz: 1420.0,
    },

    globalHealth: 100,
    activeAlarmsCount: 0,
  };
}

// Exact AlarmItem shape (src/web/src/types/satellite.ts) == RdwAlarm (C#).
// Message text mirrors triggerAlarmIfNotExists() in the engine.
function mkAlarm(id, subsystem, component, severity, title, suggestedAction) {
  return {
    id,
    timestamp: Date.now(),
    subsystem,
    component,
    severity,
    title,
    message: `${component}: Anomalous telemetry signature detected. Immediate verification required.`,
    acknowledged: false,
    cleared: false,
    suggestedAction,
  };
}
function pushAlarmOnce(alarms, f, key, id, subsystem, component, severity, title, suggestedAction) {
  if (f[key]) return;
  f[key] = true;
  alarms.push(mkAlarm(id, subsystem, component, severity, title, suggestedAction));
}

// ─── fault definitions ───────────────────────────────────────────────────────
// Each fault mirrors a physicsEngine.ts handler. ctx = { state, dt, p, rng,
// alarms, inst } where inst is the per-fault-instance scratch object the
// twin owns ({ startedAt, penalty, alarm flags, ... }). Lifecycle per cycle:
//   activate → tickActive for activeSec (p = 0..1 progress) →
//   tickRecovery for tailSec (engine recovery tail, component shows
//   'recovering') → finalize (snap to nominal, clear the fault's alarms).
//
// Value ramps use the engine's authored end states and threshold values but
// compressed so the full trajectory plays inside the active window (the
// engine's own RW2 friction ramp takes ~49 s at default rate). 'recovering'
// is a valid ComponentStatus the engine does not use in these paths; the
// mock uses it during the tail so the display's recovering-tint pipeline is
// exercised. Alarms are cleared by flipping `cleared: true` (the engine only
// wipes its whole list on clearAllFaults — flipping gives the C# annunciation
// a visible clear transition on RdwAlarm.cleared).
const FAULT_DEFS = {
  RW2_BEARING_DEGRADATION: {
    // engine FAULT 1: friction 0.011→0.085 @ 0.0015/s; current = 0.38 +
    // (friction-0.011)*35 → 2.97 A at cap; temp = 24.1 + (friction-0.011)*650
    // → 72.1 C at cap; speed sheds past friction 0.03. FOD thresholds: warn
    // current > 0.55 A (after the 3-frame debounce), crit current > 0.85 A
    // || temp > 45 C. Engine ramp to cap: 49.33 s.
    RAMP_SECONDS: 49.33,
    alarmPrefix: 'adcs_rw2',
    activate(ctx) { ctx.state.reactionWheels[1].status = 'warning'; },
    tickActive({ state, dt, p, rng, alarms, inst }) {
      const w = state.reactionWheels[1];
      const eff = p * this.RAMP_SECONDS;
      w.frictionCoeff = Math.min(0.085, 0.011 + eff * 0.0015);
      w.currentDrawAmps = r3(0.38 + (w.frictionCoeff - 0.011) * 35.0 + (rng() * 0.08 - 0.04));
      w.temperatureC = r2(Math.min(78.0, 24.1 + (w.frictionCoeff - 0.011) * 650.0));
      w.speedRpm = r2(Math.max(0, 1800 - (w.frictionCoeff > 0.03 ? (w.frictionCoeff - 0.03) * 12000 : 0) + (rng() * 40 - 20)));
      w.isActive = true;
      if (w.frictionCoeff > 0.04) {
        // engine: pitch perturbation + 0.08 deg/s pitch rate
        state.attitude.pitchDeg = r3(state.attitude.pitchDeg + (rng() * 0.4 - 0.2) * dt * 10);
        state.attitude.ratesDegS[1] = 0.08;
      }
      const crit = w.currentDrawAmps > 0.85 || w.temperatureC > 45;
      const warn = w.currentDrawAmps > 0.55;
      w.status = crit ? 'critical' : warn ? 'warning' : 'nominal';
      inst.penalty = crit ? 35 : warn ? 15 : 0;
      // thermal coupling: the wheel bay node tracks the hottest active wheel
      // (engine 3b relaxes toward maxRwTemp; the mock couples directly so the
      // 8 s display window actually shows the heating)
      const bay = state.thermalNodes.find((n) => n.id === 'RW_BOX');
      bay.temperatureC = r2(w.temperatureC);
      bay.status = w.temperatureC > 45 ? 'critical' : w.temperatureC > 40 ? 'warning' : 'nominal';
      if (warn) pushAlarmOnce(alarms, inst, 'warnRaised', 'adcs_rw2_warn', 'adcs', 'Reaction Wheel #2', 'warning',
        'RW-2 Current Deviation Exceeds Nominal Envelope', 'Deselect RW-2 and activate redundant RW-4.');
      if (crit) pushAlarmOnce(alarms, inst, 'critRaised', 'adcs_rw2_critical', 'adcs', 'Reaction Wheel #2', 'critical',
        'RW-2 High Current Spike & Bearing Thermal Anomaly', 'Deselect RW-2 and activate redundant RW-4.');
    },
    tickRecovery({ state, dt }) {
      const w = state.reactionWheels[1];
      w.frictionCoeff = approach(w.frictionCoeff, 0.011, dt, RECOVERY_TAU);
      w.currentDrawAmps = r3(approach(w.currentDrawAmps, 0.38, dt, RECOVERY_TAU));
      w.temperatureC = r2(approach(w.temperatureC, 24.1, dt, RECOVERY_TAU));
      w.speedRpm = r2(Math.max(0, approach(w.speedRpm, w.targetSpeedRpm, dt, RECOVERY_TAU)));
      w.status = 'recovering';
      state.attitude.ratesDegS[1] = approach(state.attitude.ratesDegS[1], -0.001, dt, 1.5);
      // thermal coupling: the wheel bay node tracks RW-2's temperature (engine 3b)
      const bay = state.thermalNodes.find((n) => n.id === 'RW_BOX');
      if (w.temperatureC > bay.temperatureC) {
        bay.temperatureC = r2(approach(bay.temperatureC, w.temperatureC, dt, RECOVERY_TAU));
        bay.status = w.temperatureC > 45 ? 'critical' : 'warning';
      }
    },
    finalize({ state }) {
      const w = state.reactionWheels[1];
      w.frictionCoeff = 0.011; w.currentDrawAmps = 0.38; w.temperatureC = 24.1;
      w.speedRpm = w.targetSpeedRpm; w.status = 'nominal';
      state.attitude.ratesDegS[1] = -0.001;
      state.thermalNodes.find((n) => n.id === 'RW_BOX').status = 'nominal';
    },
  },

  STAR_TRACKER_LOCK_LOSS: {
    // engine FAULT 3: instantaneous — locked=false, trackedStars=1,
    // validRate=false, status=critical; yaw drifts +0.08 deg/s while lost.
    // Recovery tail: stars approach 18 @ tau 2.5; locked/validRate snap at end.
    alarmPrefix: 'st1_',
    activate({ state, alarms, inst }) {
      const st = state.starTrackers[0];
      st.locked = false; st.trackedStars = 1; st.validRate = false; st.status = 'critical';
      pushAlarmOnce(alarms, inst, 'critRaised', 'st1_loss', 'adcs', 'Star Tracker #1', 'critical',
        'ST-1 Lost Inertial Star Lock - Pattern Match Failed', 'Switch navigation to ST-2 and reset ST-1 FPGA.');
    },
    tickActive({ state, dt, inst }) {
      state.attitude.yawDeg = r3(state.attitude.yawDeg + 0.08 * dt);
      inst.penalty = 25;
    },
    tickRecovery({ state, dt, inst }) {
      const st = state.starTrackers[0];
      st.trackedStars = Math.round(approach(st.trackedStars, 18, dt, RECOVERY_TAU));
      st.status = 'recovering';
      inst.penalty = 25;
    },
    finalize({ state }) {
      const st = state.starTrackers[0];
      st.trackedStars = 18; st.locked = true; st.validRate = true; st.status = 'nominal';
      // yaw drift settles back toward nominal
      state.attitude.yawDeg = r3(approach(state.attitude.yawDeg, 0.15, 5, RECOVERY_TAU));
    },
  },

  PROPULSION_OVERPRESSURE: {
    // engine FAULT 4: pressure ramps 0.12 bar/s toward terminal 24.5 (the
    // mock starts from 16.5 — the engine's own post-recovery target, W59);
    // chamber 21 + 0.35 C/s → 48; warning tier at > 21.0 bar (FOD authors
    // NO critical tier for propulsion). The mid-fault "purge" is the
    // PROPULSION_PURGE_VALVE -1.5 bar step the console uplinks. Engine ramp
    // 16.5→24.5 at 0.12/s = 66.67 s.
    RAMP_SECONDS: 66.67,
    alarmPrefix: 'prop_',
    activate({ state }) {
      state.propulsion.tankPressureBar = 16.5;
    },
    tickActive({ state, p, alarms, inst }) {
      const prop = state.propulsion;
      const eff = p * this.RAMP_SECONDS;
      const unvented = Math.min(24.5, 16.5 + eff * 0.12);
      // the scripted purge kicks in once the warning has clearly latched
      if (!inst.purged && unvented >= 22.5) {
        inst.purged = true;
        prop.valveState = 'Open';
      } else if (inst.purged) {
        inst.purgeTicks = (inst.purgeTicks ?? 0) + 1;
        if (inst.purgeTicks > 10) prop.valveState = 'Closed';
      }
      prop.tankPressureBar = r2(Math.max(12.0, unvented - (inst.purged ? 1.5 : 0)));
      prop.chamberTempC = r2(Math.min(48.0, 21.0 + eff * 0.35));
      const warn = prop.tankPressureBar > 21.0;
      prop.status = warn ? 'warning' : 'nominal';
      inst.penalty = warn ? 20 : 0;
      pushAlarmOnce(alarms, inst, 'warnRaised', 'prop_overpressure_warn', 'propulsion', 'RCS Propellant Manifold', 'warning',
        'RCS Manifold Overpressure >21 Bar (Nominal <18)', 'Uplink PROPULSION_PURGE_VALVE to vent through secondary thruster nozzle.');
      // thermal coupling: the PROPULSION node tracks chamberTempC (engine 3b)
      const node = state.thermalNodes.find((n) => n.id === 'PROPULSION');
      node.temperatureC = prop.chamberTempC;
      node.status = warn ? 'warning' : 'nominal';
    },
    tickRecovery({ state, dt }) {
      const prop = state.propulsion;
      prop.tankPressureBar = r2(approach(prop.tankPressureBar, 16.5, dt, RECOVERY_TAU)); // engine target
      prop.chamberTempC = r2(approach(prop.chamberTempC, 21.0, dt, RECOVERY_TAU));
      prop.valveState = 'Closed';
      prop.status = 'recovering';
      const node = state.thermalNodes.find((n) => n.id === 'PROPULSION');
      node.temperatureC = prop.chamberTempC;
      node.status = 'recovering';
    },
    finalize({ state }) {
      const prop = state.propulsion;
      prop.tankPressureBar = 16.5; prop.chamberTempC = 21.0; prop.valveState = 'Closed'; prop.status = 'nominal';
      const node = state.thermalNodes.find((n) => n.id === 'PROPULSION');
      node.temperatureC = 21.0; node.status = 'nominal';
    },
  },

  BATTERY_CELL2_THERMAL_RUNAWAY: {
    // engine FAULT 2: cell2 temp 21.8 + 0.8 C/s, voltage 4.11 - 0.03 V/s.
    // The mock stops the ramp at 38 C (~20.25 s of engine time): warning
    // tier (FOD warn > 35 C), below the emergency conjunction (temp > 45 C
    // AND low voltage) — matching the "24→38→recovery→24.5" display arc.
    // Recovery tail: temp → 24.5 (the engine's authored target), voltage →
    // 4.11, both @ tau 2.5.
    RAMP_SECONDS: 20.25,
    alarmPrefix: 'bat_cell2',
    activate() { /* ramp starts from nominal cell2 values */ },
    tickActive({ state, p, alarms, inst }) {
      const cell2 = state.battery.cells.find((c) => c.id === 2);
      const eff = p * this.RAMP_SECONDS;
      cell2.temperatureC = r2(Math.min(88.0, 21.8 + eff * 0.8));
      cell2.voltageV = r3(Math.max(2.1, 4.11 - eff * 0.03));
      const warn = cell2.temperatureC > 35;
      const emergency = cell2.temperatureC > 45 && cell2.voltageV < 3.7;
      cell2.status = emergency ? 'critical' : warn ? 'warning' : 'nominal';
      // battery-level status = worst cell (the display's battery tint reads it)
      const rank = { nominal: 0, recovering: 1, warning: 2, critical: 3, emergency: 4, offline: 4 };
      state.battery.status = state.battery.cells.reduce((m, c) => (rank[c.status] > rank[m] ? c.status : m), 'nominal');
      inst.penalty = emergency ? 45 : warn ? 20 : 0;
      if (warn) pushAlarmOnce(alarms, inst, 'warnRaised', 'bat_cell2_warn', 'eps', 'Battery Cell #2', 'warning',
        'BAT-CELL-2 Over-Temperature Warning', 'Isolate Cell #2 via SSR and engage load shedding.');
      if (emergency) pushAlarmOnce(alarms, inst, 'critRaised', 'bat_cell2_critical', 'eps', 'Battery Cell #2', 'emergency',
        'BAT-CELL-2 Thermal Runaway >55°C - BURST RISK', 'Isolate Cell #2 via SSR and engage load shedding.');
      // thermal coupling: the BAT node tracks the cell (engine 3b)
      const node = state.thermalNodes.find((n) => n.id === 'BAT');
      node.temperatureC = cell2.temperatureC;
      node.status = warn || emergency ? 'warning' : 'nominal';
    },
    tickRecovery({ state, dt }) {
      const cell2 = state.battery.cells.find((c) => c.id === 2);
      cell2.temperatureC = r2(approach(cell2.temperatureC, 24.5, dt, RECOVERY_TAU)); // engine target
      cell2.voltageV = r3(approach(cell2.voltageV, 4.11, dt, RECOVERY_TAU));
      cell2.status = 'recovering';
      state.battery.status = 'recovering';
      const node = state.thermalNodes.find((n) => n.id === 'BAT');
      node.temperatureC = cell2.temperatureC;
      node.status = 'recovering';
    },
    finalize({ state }) {
      const cell2 = state.battery.cells.find((c) => c.id === 2);
      cell2.temperatureC = 24.5; cell2.voltageV = 4.11; cell2.status = 'nominal';
      state.battery.status = 'nominal';
      state.thermalNodes.find((n) => n.id === 'BAT').status = 'nominal';
    },
  },
};

const FAULT_ROTATION = [
  'RW2_BEARING_DEGRADATION',
  'STAR_TRACKER_LOCK_LOSS',
  'PROPULSION_OVERPRESSURE',
  'BATTERY_CELL2_THERMAL_RUNAWAY',
];

// ─── the mock twin ───────────────────────────────────────────────────────────
class MockTwin {
  constructor(script, faultIntervalSec) {
    this.faultInterval = script === 'nominal' ? Infinity : faultIntervalSec;
    // selftest compresses the windows so a 12 s run covers full cycles:
    // 2 s active + 2 s tail, faults every 3 s.
    this.activeSec = script === 'selftest' ? 2 : 8;
    this.tailSec = script === 'selftest' ? 2 : 10; // engine RECOVERY_TAIL_DURATION_SEC = 10
    // Nominal lead-in before the first fault (the display should show a
    // healthy twin briefly; selftest keeps it short to fit cycles in 12 s).
    this.leadInSec = script === 'selftest' ? 1 : 5;

    this.t = 0;
    this.rng = mulberry32(0x5EED);
    this.state = nominalState();
    this.alarms = [];            // live + recently-cleared AlarmItems
    this.activeFaults = [];      // { type, inst: { startedAt, done, penalty, ... } }
    this.lastCycleK = -1;
    this.doy = dayOfYear(new Date());

    // Beta angle (constant over a run — the engine recomputes it from the
    // epoch date; a bring-up session never crosses a day boundary).
    const incRad = (this.state.inclinationDeg * Math.PI) / 180;
    const deltaRad = (solarDeclinationDegFromDoy(this.doy) * Math.PI) / 180;
    const sinBeta = Math.cos(deltaRad) * Math.sin(incRad) * Math.sin(-22.5 * Math.PI / 180)
      + Math.sin(deltaRad) * Math.cos(incRad);
    this.betaRad = Math.asin(Math.max(-1, Math.min(1, sinBeta)));
  }

  get missionTimeSeconds() { return this.t; }

  /** Advance one tick and return the host_state payload:
   *  { state, alarms, missionTimeSeconds } — plain objects, safe to
   *  JSON-serialize (the relay does exactly that). */
  tick(dt = 0.1) {
    this.t += dt;
    const s = this.state;
    const periodSec = s.orbitalPeriodMin * 60;
    const phase = (this.t % periodSec) / periodSec;
    const rng = this.rng;

    // ── 1. orbital dynamics (engine fallback path, identical formulas) ──
    const earthRotDegPerSec = 360 / 86400;
    const satOrbitalSpeedDegPerSec = 360 / periodSec;
    s.longitudeDeg = ((s.longitudeDeg + (satOrbitalSpeedDegPerSec - earthRotDegPerSec) * dt) % 360 + 360) % 360;
    const incRad = (s.inclinationDeg * Math.PI) / 180;
    const orbitPhaseRad = (2 * Math.PI * this.t) / periodSec;
    s.latitudeDeg = r3((Math.asin(Math.sin(incRad) * Math.sin(orbitPhaseRad)) * 180) / Math.PI);
    // SSO breathing around 520 km mean (seed apogee/perigee: +4.5 / -3.8 km)
    s.altitudeKm = r2(520 + 4.0 * Math.sin(2 * Math.PI * phase + 0.6));
    s.velocityKmS = r3(7.61 + 0.02 * Math.cos(2 * Math.PI * phase + 0.6));

    // ── 2. eclipse (engine math: beta vs Earth shadow, centered phase 0.5) ──
    const rhoRad = Math.asin(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + s.altitudeKm));
    let inEclipse = false;
    if (Math.abs(this.betaRad) <= rhoRad) {
      const shadowHalfRad = Math.acos(Math.cos(rhoRad) / Math.cos(this.betaRad));
      const eclipseFraction = shadowHalfRad / Math.PI;
      inEclipse = Math.abs(phase - 0.5) < eclipseFraction / 2;
    }
    s.inEclipse = inEclipse;

    // ── 3. solar-array sun tracking (engine 1a: breathes with orbit phase) ──
    const sinB = Math.sin(this.betaRad);
    const sinU = Math.sin(2 * Math.PI * phase);
    const cosTrack = Math.sqrt(Math.max(0, 1 - sinB * sinB * sinU * sinU));
    const sunIncDeg = (Math.acos(Math.min(1, cosTrack)) * 180) / Math.PI;
    s.solarArrays[0].sunAngleDeg = Number((sunIncDeg + 0.3).toFixed(1));
    s.solarArrays[1].sunAngleDeg = Number((sunIncDeg - 0.3).toFixed(1));
    s.solarArrays[0].powerWatts = r1(68.0 * (inEclipse ? 0 : 1) + (rng() * 2 - 1));
    s.solarArrays[1].powerWatts = r1(66.0 * (inEclipse ? 0 : 1) + (rng() * 2 - 1));
    s.solarArrays[0].currentAmps = r3(s.solarArrays[0].powerWatts / 32.4);
    s.solarArrays[1].currentAmps = r3(s.solarArrays[1].powerWatts / 32.2);

    // ── 4. RF + wheel/bus idle jitter (the display "alive" texture) ──
    s.rf.snrDb = r2(18.2 + (rng() * 1.2 - 0.6));
    s.rf.rxSignalDbm = r2(-88.4 + (rng() * 1.6 - 0.8));
    s.rf.dopplerShiftHz = r2(1420.0 + 120 * Math.sin(4 * Math.PI * phase));
    for (const w of s.reactionWheels) {
      if (w.isActive && w.status === 'nominal') w.speedRpm = r2(w.targetSpeedRpm + (rng() * 10 - 5));
    }
    s.battery.busVoltageV = r2(28.12 + (rng() * 0.06 - 0.03));
    s.battery.netPowerWatts = r1(s.solarArrays[0].powerWatts + s.solarArrays[1].powerWatts - 130);
    s.timestamp = Date.now();
    s.missionTimeSeconds = r3(this.t);

    // ── 5. fault schedule + lifecycle ──
    let penalty = 0;
    if (this.faultInterval < Infinity && this.t >= this.leadInSec) {
      const tc = this.t - this.leadInSec;
      const k = Math.floor(tc / this.faultInterval);
      if (k !== this.lastCycleK) {
        this.lastCycleK = k;
        const type = FAULT_ROTATION[k % FAULT_ROTATION.length];
        const def = FAULT_DEFS[type];
        const inst = { type, startedAt: this.leadInSec + k * this.faultInterval, done: false, penalty: 0 };
        def.activate({ state: s, dt, p: 0, rng, alarms: this.alarms, inst });
        this.activeFaults = this.activeFaults.filter((f) => f.inst.type !== type && !f.inst.done);
        this.activeFaults.push({ type, inst });
      }
      for (const { type, inst } of [...this.activeFaults]) {
        const def = FAULT_DEFS[type];
        const e = this.t - inst.startedAt;
        const ctx = { state: s, dt, p: Math.min(1, e / this.activeSec), rng, alarms: this.alarms, inst };
        if (e < this.activeSec) {
          def.tickActive(ctx);
        } else if (e < this.activeSec + this.tailSec) {
          def.tickRecovery(ctx);
        } else {
          def.finalize(ctx);
          for (const a of this.alarms) {
            if (a.id.startsWith(def.alarmPrefix) && !a.cleared) a.cleared = true;
          }
          inst.done = true;
          inst.penalty = 0;
        }
        penalty += inst.penalty || 0;
      }
      this.activeFaults = this.activeFaults.filter((f) => !f.inst.done);
      // keep the relay array bounded: drop cleared alarms after 60 s
      const now = Date.now();
      this.alarms = this.alarms.filter((a) => !a.cleared || now - a.timestamp < 60000);
    }

    // ── 6. health + counters (engine semantics: max(5, 100 - penalties)) ──
    s.globalHealth = Math.max(5, 100 - penalty);
    s.activeAlarmsCount = this.alarms.filter((a) => !a.cleared).length;

    return { state: s, alarms: this.alarms, missionTimeSeconds: s.missionTimeSeconds };
  }

  /** Comma-joined short names of faults in their fault/recovery window
   *  (e.g. "RW2_BEARING" for RW2_BEARING_DEGRADATION). */
  activeFaultNames() {
    const short = (t) => t.split('_').slice(0, 2).join('_');
    return this.activeFaults.map((f) => short(f.type)).join(',') || 'none';
  }
}

// ─── main ───────────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { printHelp(); return; }
  const secret = requireRegistrationSecret();
  console.log(`[srd-mock-host] server=${args.server} room=${args.room} script=${args.script} ` +
    `operator=${args.operator} duration=${args.duration || 'forever'} faultInterval=${args.faultInterval}s`);

  // 1. Mint the instructor token (the host IS the instructor seat).
  const mint = await mintToken(args.server, {
    role: 'instructor',
    operatorId: args.operator,
    registrationSecret: secret,
    callsign: 'SRD-MOCK',
  });
  console.log(`[srd-mock-host] instructor token minted for ${mint.operatorId} (expires in ${mint.expiresInSeconds}s)`);

  // 2. Room: --create-room → create up front; default → join first, create on
  //    ROOM_NOT_FOUND (the server no longer auto-creates rooms, S-04).
  if (args.createRoom) await ensureRoom(args.server, mint.token, args.room);

  // 3. Connect, join, claim the host seat (claim happens on first host_state
  //    — server.ts S1 M-4), then stream at 10 Hz.
  const twin = new MockTwin(args.script, args.faultInterval);
  const socket = io(args.server, {
    auth: { token: mint.token },
    transports: ['websocket', 'polling'],
    reconnection: false,
  });

  let joined = false;
  let createAttempted = args.createRoom;
  let stopped = false;
  let interval = null;

  const stop = (code) => {
    if (stopped) return;
    stopped = true;
    if (interval) clearInterval(interval);
    try { socket.disconnect(); } catch { /* already gone */ }
    process.exit(code);
  };
  process.on('SIGINT', () => { console.log('\n[srd-mock-host] SIGINT — clean disconnect'); stop(0); });
  process.on('SIGTERM', () => stop(0));

  socket.on('connect_error', (err) => {
    console.error(`[srd-mock-host] connect_error: ${err.message}`);
    stop(1);
  });

  socket.on('error', (payload) => {
    const code = payload?.code;
    if (!joined) {
      if (code === 'ROOM_NOT_FOUND' && !createAttempted) {
        createAttempted = true;
        console.log('[srd-mock-host] room not found — creating it (instructor token)');
        ensureRoom(args.server, mint.token, args.room)
          .then(() => socket.emit('join_room', { roomId: args.room, spacecraftId: 'pixxel-firefly-01', scenarioId: 'SCN-ADCS-01' }))
          .catch((e) => { console.error(`[srd-mock-host] room creation failed: ${e.message}`); stop(1); });
        return;
      }
      if (code === 'ROOM_HAS_INSTRUCTOR') {
        console.error(`[srd-mock-host] ${payload?.message ?? 'room already has a live instructor seat'} — ` +
          'the web console is probably hosting this room. Pick another --room or stop the console.');
        stop(1);
        return;
      }
      if (['HANDOVER_NOT_AUTHORIZED', 'NO_INSTRUCTOR', 'ROOM_FULL', 'CAPACITY', 'UNAUTHENTICATED', 'VALIDATION_ERROR'].includes(code)) {
        console.error(`[srd-mock-host] join denied (${code}): ${payload?.message ?? 'no reason'}`);
        stop(1);
        return;
      }
    }
    if (code === 'HOST_TAKEN') {
      console.error(`[srd-mock-host] ${payload?.message ?? 'HOST_TAKEN'} — another seat claimed the host seat; stopping.`);
      stop(1);
      return;
    }
    if (code === 'RATE_LIMITED') {
      console.warn('[srd-mock-host] mirror rate limited by the server (should not happen at 10 Hz vs the 130/10 s limit)');
    }
    // other transient errors: visible but non-fatal
  });

  socket.on('session_state_update', () => {
    // The join handler broadcasts this to the room after seating us — the
    // first one we receive means the join succeeded (we only get it in-room).
    if (joined || stopped) return;
    joined = true;
    console.log(`[srd-mock-host] joined room ${args.room} as instructor — streaming host_state at 10 Hz`);

    let bytesWindow = 0;
    let emitted = 0;
    const t0 = Date.now();
    let lastStatus = t0;

    interval = setInterval(() => {
      const payload = twin.tick(0.1);
      socket.emit('host_state', payload); // relayed to the room as mirror_state
      emitted += 1;
      bytesWindow += Buffer.byteLength(JSON.stringify(payload), 'utf8');
      const now = Date.now();
      if (now - lastStatus >= 5000) {
        lastStatus = now;
        const hz = emitted / ((now - t0) / 1000);
        const kbps = bytesWindow / 5 / 1024;
        bytesWindow = 0;
        console.log(`[srd-mock-host] T+${twin.missionTimeSeconds.toFixed(1)}s ` +
          `fault=${twin.activeFaultNames()} ${hz.toFixed(1)} Hz ${kbps.toFixed(1)} KB/s ` +
          `alarms=${payload.alarms.filter((a) => !a.cleared).length} health=${payload.state.globalHealth}`);
      }
      if (args.duration > 0 && now - t0 >= args.duration * 1000) {
        console.log(`[srd-mock-host] duration ${args.duration}s elapsed — clean disconnect`);
        stop(0);
      }
    }, 100); // 10 Hz — well under the server's 130/10 s mirror limit
  });

  socket.on('connect', () => {
    socket.emit('join_room', { roomId: args.room, spacecraftId: 'pixxel-firefly-01', scenarioId: 'SCN-ADCS-01' });
  });

  // Safety: fail fast instead of hanging when the server is unreachable or
  // the join is stuck.
  setTimeout(() => {
    if (!joined && !stopped) {
      console.error('[srd-mock-host] no join success within 20 s — giving up. ' +
        'Check the server URL, that the room exists / can be created, and TOKEN_REGISTRATION_SECRET.');
      stop(1);
    }
  }, 20000).unref();
}

async function ensureRoom(server, token, roomId) {
  const { status, json } = await postJson(`${server}/api/rooms`, {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
  }, token);
  if (status === 201) {
    console.log(`[srd-mock-host] created room ${roomId} (SCN-ADCS-01 / pixxel-firefly-01)`);
    return;
  }
  if (status === 409) return; // already exists — fine
  throw new Error(`room creation failed (HTTP ${status}): ${json?.error ?? 'unknown'}`);
}

main().catch((e) => {
  console.error(`[srd-mock-host] fatal: ${e?.stack ?? e}`);
  process.exit(1);
});
