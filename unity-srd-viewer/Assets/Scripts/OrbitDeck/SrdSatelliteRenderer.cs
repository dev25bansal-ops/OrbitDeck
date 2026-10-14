// OrbitDeck SRD Viewer — the satellite renderer.
//
// Reads the live RdwState from SrdConnection and drives the satellite GLB that
// the user imports (the existing OrbitDeck satellite.glb — see the decision:
// work on the EXISTING twin, not a re-authored model). Node names follow the
// W104 contract the web twin's fault/kinematics wiring matches on
// (satelliteGltfPipeline.ts):
//
//   BUS, BUS_RAIL_*, RADIATOR, RADIATOR_TRIM, RADIATOR_LOUVER_*
//   SOLAR_ARRAY_PORT, SOLAR_ARRAY_STARBOARD, PANEL_*
//   RW_1..RW_4 (rotors — dynamic spin), RW_1_HOUSING..RW_4_HOUSING
//   ST_1, ST_2, ST_1_LENS, ST_2_LENS, GPS_*, ANTENNA_*, LED_BEACON
//   PAYLOAD_CAMERA, PAYLOAD_BAFFLE, PAYLOAD_LENS, PAYLOAD_SPIDER_*
//   DISH, DISH_FEED_STRUT, DISH_FEED_HORN, DISH_GIMBAL, DISH_TRIPOD_*
//   THRUSTER_1..4, BOOM_MAG, TORQUER_X/Y/Z
//
// Everything degrades gracefully when a node is missing (the procedural model
// ships without every optional node; a hand-tuned display variant may omit
// more) — a missing node is a no-op, never a crash, matching the web twin's
// "prepared.rw1Mesh &&" guards.

using System;
using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    [ExecuteAlways]
    public class SrdSatelliteRenderer : MonoBehaviour
    {
        [Header("Wiring")]
        [Tooltip("The SrdConnection streaming the live twin.")]
        public SrdConnection connection;
        [Tooltip("Root of the satellite GLB (drop the imported satellite.glb root here). " +
                 "If empty, this component searches its own transform's children for " +
                 "W104 node names.")]
        public Transform satelliteRoot;

        [Header("Display scale")]
        [Tooltip("World units per meter of satellite. The GLB is real-world meters " +
                 "(bus ~1.4 m); on the SRD content volume 0.5 puts a ~2 m bus at 1 m tall.")]
        public float worldUnitsPerMeter = 0.5f;

        [Header("Fault visualization")]
        [Tooltip("Tint components by ComponentStatus (green/amber/red/white). " +
                 "Same rule the web fault shader applies, but driven by the " +
                 "telemetry `status` field so the display agrees with the web console.")]
        public bool tintByStatus = true;
        public float emissiveBoost = 1.5f; // extra emissive on faulted components

        // W104 node -> the state field that drives its fault state.
        private class NodeBinding
        {
            public Transform transform;
            public Renderer[] renderers;
            public string label;             // which state field drives it
            public Action<RdwState, NodeBinding> apply;
            public Color baseColor = Color.white;
            public MaterialPropertyBlock block = new MaterialPropertyBlock();
        }

        private readonly Dictionary<string, NodeBinding> _nodes = new Dictionary<string, NodeBinding>();
        private Transform _bus;
        private Transform _rw1, _rw2, _rw3, _rw4;
        private Transform _st1, _st2;
        private Transform _solarPort, _solarStarboard;
        private Transform _ledBeacon;
        private NodeBinding _ledBinding;

        private float _wheelSpinAccum = 0f; // shared; each wheel keeps its own below
        private float _rw1Accum, _rw2Accum, _rw3Accum, _rw4Accum;
        private double _ledPhaseUtcMs;      // LED blink phase accumulator (Web parity: LED_BLINK_FREQ_HZ = 1)
        private double _rw2PulseUtcMs;      // RW-2 fault pulse (Web parity: RW2_PULSE_FREQ_HZ = 3.2)
        private double _stPulseUtcMs;       // star-tracker lock-loss pulse (Web parity: ST1_PULSE_FREQ = 4)
        private double _dishSwayUtcMs;      // dish sway Lissajous phase (Web parity: 0.14 Hz, x:1.618 y)

        private const float RW_ROTATION_FACTOR = 0.1f;   // tuning.ts RW_ROTATION_FACTOR
        private const float RW2_PULSE_FREQ = 3.2f;        // tuning.ts RW2_PULSE_FREQ_HZ
        private const float ST_PULSE_FREQ = 4.0f;         // tuning.ts ST1_PULSE_FREQ
        private const float LED_BLINK_FREQ = 1.0f;        // tuning.ts LED_BLINK_FREQ_HZ
        private const float DISH_SWAY_FREQ = 0.14f;       // W102a dish sway (W59: advancePulsePhase)

        private double _lastApplyUtcMs;

        private void Awake()
        {
            if (satelliteRoot == null) satelliteRoot = transform;
            BindNodes();
        }

        private void BindNodes()
        {
            // Collect every descendant with a W104 name and index it (case
            // insensitive, matching the web pipeline's /NAME/i regexes).
            foreach (var t in satelliteRoot.GetComponentsInChildren<Transform>(true))
            {
                if (string.IsNullOrEmpty(t.name)) continue;
                if (_nodes.ContainsKey(t.name.ToLowerInvariant())) continue;
                var b = new NodeBinding
                {
                    transform = t,
                    label = t.name.ToLowerInvariant(),
                    renderers = t.GetComponentsInChildren<Renderer>(true),
                    baseColor = SampleBaseColor(t)
                };
                _nodes[t.name.ToLowerInvariant()] = b;
                if (t.name == "BUS") _bus = t;
                else if (t.name == "RW_1") _rw1 = t;
                else if (t.name == "RW_2") _rw2 = t;
                else if (t.name == "RW_3") _rw3 = t;
                else if (t.name == "RW_4") _rw4 = t;
                else if (t.name == "ST_1") _st1 = t;
                else if (t.name == "ST_2") _st2 = t;
                else if (t.name.StartsWith("SOLAR_ARRAY_PORT")) _solarPort = t;
                else if (t.name.StartsWith("SOLAR_ARRAY_STARBOARD")) _solarStarboard = t;
                else if (t.name == "LED_BEACON") _ledBeacon = t;
            }
            if (_ledBeacon != null) _ledBinding = _nodes[_ledBeacon.name.ToLowerInvariant()];
        }

        // Sample the material's base color so status-tinting restores to the
        // author's look, not white (the web path re-skins by material name;
        // here we preserve whatever the author baked).
        private static Color SampleBaseColor(Transform t)
        {
            var r = t.GetComponentInChildren<Renderer>(true);
            if (r != null && r.sharedMaterial != null)
            {
                if (r.sharedMaterial.HasProperty("_BaseColor"))
                    return r.sharedMaterial.GetColor("_BaseColor");
                if (r.sharedMaterial.HasProperty("_Color"))
                    return r.sharedMaterial.GetColor("_Color");
            }
            return Color.white;
        }

        private void ApplyState(RdwState s)
        {
            if (s == null) return;
            double nowUtc = UtcNowMs();
            float dt = _lastApplyUtcMs == 0 ? 0.02f : (float)(nowUtc - _lastApplyUtcMs) / 1000.0;
            if (dt < 0) dt = 0; if (dt > 0.5f) dt = 0.5f; // clamp hitches (Web parity: dt clamp)
            _lastApplyUtcMs = nowUtc;

            // ---- attitude: rotation.x=pitch, .y=yaw, .z=roll (Web: safeAttitudeRad) ----
            if (_bus != null && s.attitude != null)
            {
                float pitch = SafeDegToRad(s.attitude.pitchDeg);
                float yaw = SafeDegToRad(s.attitude.yawDeg);
                float roll = SafeDegToRad(s.attitude.rollDeg);
                // The web model applies x=pitch, y=yaw, z=roll (rotation.order default
                // XYZ); NaN degrades to level (0,0,0) via the safeAttitudeRad fallback.
                _bus.localRotation = Quaternion.Euler(pitch, yaw, roll);
            }

            // ---- reaction wheels: rotor spin (Web: wheelSpinRadDelta + wrapAngle) ----
            SpinWheel(_rw1, s, 1, ref _rw1Accum, dt);
            SpinWheel(_rw2, s, 2, ref _rw2Accum, dt);
            SpinWheel(_rw3, s, 3, ref _rw3Accum, dt);
            SpinWheel(_rw4, s, 4, ref _rw4Accum, dt);

            // ---- thermal tint: every component with a status field ----
            if (tintByStatus)
            {
                TintFromState(s);
            }

            // ---- solar wings: yaw to the sun (Web: solarArrayYawRad) ----
            ApplySolarWings(s);

            // ---- LED beacon blink (Web: LED_BLINK_FREQ_HZ pulse) ----
            _ledPhaseUtcMs = AdvancePulsePhase(_ledPhaseUtcMs, nowUtc, LED_BLINK_FREQ, 0.0);
            if (_ledBinding != null)
            {
                float blink = PulseIntensity((float)(_ledPhaseUtcMs / (Math.PI * 2)), 0.9f, 0.1f);
                _ledBinding.block.SetFloat("_EmissionIntensity", blink);
                foreach (var r in _ledBinding.renderers) r.SetPropertyBlock(_ledBinding.block);
            }
        }

        // Wheel spin — exact Web parity: delta = (rpm/60) * 2π * dt * factor,
        // wrapped into [-π, π] each frame (Web: wrapAngle keeps the accumulator
        // small so float32 phase doesn't quantise). NaN rpm -> no turn.
        private static void SpinWheel(Transform rot, RdwState s, int id, ref float accum, float dt)
        {
            if (rot == null) return;
            var w = s.Wheel(id);
            if (w == null) return;
            if (float.IsNaN(w.speedRpm)) return; // Web parity: non-finite RPM -> wheel does not turn
            float delta = (w.speedRpm / 60f) * (2f * Mathf.PI) * dt * RW_ROTATION_FACTOR;
            accum += delta;
            // wrap into [-π, π] (Web: wrapAngle; NaN -> 0)
            if (float.IsNaN(accum)) { accum = 0f; }
            else { while (accum > Mathf.PI) accum -= 2f * Mathf.PI; while (accum < -Mathf.PI) accum += 2f * Mathf.PI; }
            rot.localRotation = Quaternion.Euler(0f, accum, 0f);
        }

        // ---- status tinting (Web fault-shader parity, status-driven) ----------

        private void TintFromState(RdwState s)
        {
            // Reaction wheels: by id.
            Tint(_nodes, "rw_1", s, b => { var w = s.Wheel(1); return w == null ? "nominal" : w.status; });
            Tint(_nodes, "rw_2", s, b => { var w = s.Wheel(2); return w == null ? "nominal" : w.status; });
            Tint(_nodes, "rw_3", s, b => { var w = s.Wheel(3); return w == null ? "nominal" : w.status; });
            Tint(_nodes, "rw_4", s, b => { var w = s.Wheel(4); return w == null ? "nominal" : w.status; });
            // Star trackers.
            Tint(_nodes, "st_1", s, b => { var t = s.Tracker(1); return t == null ? "nominal" : t.status; });
            Tint(_nodes, "st_2", s, b => { var t = s.Tracker(2); return t == null ? "nominal" : t.status; });
            // Propulsion / EPS / thermal / bus / radiators — the thermal nodes
            // drive the radiator and bus panels via their status.
            if (s.propulsion != null)
            {
                Tint(_nodes, "thruster_1", s, b => s.propulsion.status);
                Tint(_nodes, "thruster_2", s, b => s.propulsion.status);
                Tint(_nodes, "thruster_3", s, b => s.propulsion.status);
                Tint(_nodes, "thruster_4", s, b => s.propulsion.status);
            }
            if (s.battery != null)
            {
                Tint(_nodes, "bus", s, b => s.battery.status);
            }
            if (s.thermalNodes != null)
            {
                foreach (var node in s.thermalNodes)
                {
                    if (node == null || string.IsNullOrEmpty(node.id)) continue;
                    // Map the thermal node id to a W104 name (RADIATOR, RADIATOR_LOUVER_*, etc.).
                    Tint(_nodes, node.id.ToLowerInvariant(), s, b => node.status);
                }
            }
            // Solar wings — by the solarArrays status (port/starboard).
            if (s.solarArrays != null)
            {
                foreach (var a in s.solarArrays)
                {
                    if (a == null) continue;
                    // solarArrays has no `status` field in the wire model (it's
                    // derived); use temperatureC against a nominal band as the
                    // Web computePanelEmissive does. Keep it simple: > 80 C -> warning.
                    Tint(_nodes, a.panel == "Port" ? "solar_array_port" : "solar_array_starboard",
                         s, b => a.temperatureC > 80f ? "warning" : "nominal");
                }
            }
        }

        private static void Tint(Dictionary<string, NodeBinding> nodes, string name, RdwState s,
                                  Func<NodeBinding, string> statusOf)
        {
            if (!nodes.TryGetValue(name, out var b)) return;
            string status = statusOf(b);
            Color c = SrdFlirPalette.ForStatus(status);
            b.block.SetColor("_BaseColor", status == "nominal" ? b.baseColor : c);
            b.block.SetFloat("_EmissionIntensity", status == "nominal" ? 0f : emissiveBoost);
            foreach (var r in b.renderers) r.SetPropertyBlock(b.block);
        }

        // Solar wing yaw — Web parity: yaw = π - sunAngleDeg (in radians).
        private void ApplySolarWings(RdwState s)
        {
            if (s == null || s.solarArrays == null) return;
            foreach (var a in s.solarArrays)
            {
                if (a == null) continue;
                Transform wing = a.panel == "Port" ? _solarPort : _solarStarboard;
                if (wing == null) continue;
                if (float.IsNaN(a.sunAngleDeg)) continue; // Web parity: non-finite -> leave wing
                float yaw = (float)(Math.PI - (a.sunAngleDeg * Math.PI) / 180.0);
                wing.localRotation = Quaternion.Euler(0f, yaw, 0f);
            }
        }

        // ---- Web-parity small helpers -----------------------------------------

        private static float SafeDegToRad(float deg) => float.IsNaN(deg) ? 0f : deg * Mathf.Deg2Rad;

        // Web parity: advancePulsePhase (advance only when finite, wrap to 2π).
        private static double AdvancePulsePhase(double phase, double nowUtcMs, float freqHz, float phase0)
        {
            // phase advances by freqHz * 2π per second of wall-clock; we use the
            // display's wall clock (the Web twin uses delta-seconds; here the
            // display clock IS the wall clock, which is fine for a pulse).
            double t = nowUtcMs / 1000.0;
            return (t * freqHz * 2.0 * Math.PI + phase0) % (2.0 * Math.PI);
        }

        // Web parity: pulseIntensity(phase, base, amp) = base + amp * (0.5 + 0.5 sin(phase))
        private static float PulseIntensity(float phase, float base, float amp)
            => base + amp * (0.5f + 0.5f * Mathf.Sin(phase));

        private static double UtcNowMs()
            => (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        // ---- live update loop -------------------------------------------------

        private void Update()
        {
            if (connection == null) return;
            var s = connection.LastState;
            if (s != null) ApplyState(s);
        }

        private void OnValidate()
        {
            if (satelliteRoot == null && transform != null) satelliteRoot = transform;
            _nodes.Clear();
            if (satelliteRoot != null) BindNodes();
        }
    }
}
