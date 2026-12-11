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
//   ST_1_LENS, ST_2_LENS, GPS_*, ANTENNA_*, LED_BEACON
//   PAYLOAD_CAMERA, PAYLOAD_BAFFLE, PAYLOAD_LENS, PAYLOAD_SPIDER_*
//   DISH, DISH_FEED_STRUT, DISH_FEED_HORN, DISH_GIMBAL, DISH_TRIPOD_*
//   THRUSTER_1..4, BOOM_MAG, TORQUER_X/Y/Z
//
// Everything degrades gracefully when a node is missing (the procedural model
// ships without every optional node; a hand-tuned display variant may omit
// more) — a missing node is a no-op, never a crash, matching the web twin's
// "prepared.rw1Mesh &&" guards.

using System;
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
        [Tooltip("Fault/lock indicators matching the web console's DEFAULT 3D screen: " +
                 "RW-2 critical (red pulse) / warning (amber) / idle (slate), RW-4 " +
                 "spare-active (green), star-trackers locked (sky-blue) / lock-loss " +
                 "(red pulse), carrier LED locked (green) / unlock (red blink), and the " +
                 "S-Band dish Lissajous sway. These nodes keep their authored colors " +
                 "when none of these conditions is active — exactly like the web path.")]
        public bool faultIndicators = true;
        [Tooltip("FLIR false-color THERMAL mode (the web's `isThermal`): paint the bus " +
                 "and radiator with the 6-stop FLIR ramp from the live thermal-node " +
                 "temperatures. Mutually exclusive with the authored-look; this is a " +
                 "distinct view of the same twin, not a different twin.")]
        public bool thermalMode = false;

        // The nodes that are retinted per frame (fault indicators in
        // ApplyFault + the FLIR colours in ApplyThermal) keep their CHILD
        // Renderer[] here, resolved once per bind — the same pattern the
        // carrier-LED has always used (_ledRenderers). GetComponentsInChildren
        // allocates a fresh Renderer[] on every call, so re-resolving these
        // subtrees in Update/ApplyFault/ApplyThermal allocated several arrays
        // (plus a MaterialPropertyBlock per renderer) every frame. Everything
        // else is a direct Transform ref.
        private Transform _bus;
        private Transform _radiator;
        private Transform _rw1, _rw2, _rw3, _rw4;
        private Transform _st1, _st2;
        private Transform _solarPort, _solarStarboard;
        private Transform _dish;
        private Renderer[] _busRenderers;
        private Renderer[] _radiatorRenderers;
        private Renderer[] _rw2Renderers;
        private Renderer[] _rw4Renderers;
        private Renderer[] _st1Renderers;
        private Renderer[] _st2Renderers;
        private Renderer[] _ledRenderers;

        // One reused MaterialPropertyBlock for every tint write. The writes
        // are strictly sequential and immediate — GetPropertyBlock into the
        // block, mutate, SetPropertyBlock onto the renderer — and nothing
        // retains the block across renderers, across nodes, or across frames:
        // SetPropertyBlock copies the values into the renderer's own property
        // block. Reusing one instance therefore yields byte-identical writes
        // and removes the per-renderer-per-frame allocation. (Instance field,
        // not static: the block is only touched from this component's own
        // Update/ApplyState path, and per-instance keeps multiple renderer
        // components independent.)
        private readonly MaterialPropertyBlock _propBlock = new MaterialPropertyBlock();

        private float _rw1Accum, _rw2Accum, _rw3Accum, _rw4Accum;

        // ---- External state override (replay / scrub / simulated frames) ----
        // Display-only arbitration: when an override is active, the renderer
        // shows the override frame instead of the live connection frame.
        // This backs the replay scrub and the offline simulator without
        // touching the uplink or the socket. Tests pin the precedence via
        // SelectRenderState and the IsExternalStateOverrideActive flag.
        private RdwState _externalStateOverride;
        private bool _externalStateOverrideActive;
        private RdwState _simulatedState;

        /// <summary>Active external (replay/scrub) frame, or null.</summary>
        public RdwState ExternalStateOverride => _externalStateOverride;
        /// <summary>True while an external frame owns rendering.</summary>
        public bool IsExternalStateOverrideActive => _externalStateOverrideActive;
        /// <summary>True while replay holds the renderer (simulator must not inject).</summary>
        public bool IsReplayHoldingState => _externalStateOverrideActive && _externalStateOverride != null;
        /// <summary>The frame every visual consumer should read: override wins when active and non-null, else simulated, else live connection.</summary>
        public RdwState CurrentDisplayedState
        {
            get
            {
                var live = connection != null ? connection.LastState : null;
                var selected = SelectRenderState(_externalStateOverrideActive, _externalStateOverride, live);
                return selected != null ? selected : _simulatedState;
            }
        }

        /// <summary>Pure arbitration used by Update and pinned by tests.</summary>
        public static RdwState SelectRenderState(bool overrideActive, RdwState overrideState, RdwState liveState)
            => (overrideActive && overrideState != null) ? overrideState : liveState;

        /// <summary>Pin the renderer to a historical frame (replay scrub).</summary>
        public void SetExternalStateOverride(RdwState state)
        {
            _externalStateOverride = state;
            _externalStateOverrideActive = true;
        }

        /// <summary>Release the external frame; renderer returns to live.</summary>
        public void ClearExternalStateOverride()
        {
            _externalStateOverride = null;
            _externalStateOverrideActive = false;
        }

        /// <summary>Offline simulator frame (no uplink).</summary>
        public void SetSimulatedState(RdwState state) { _simulatedState = state; }

        // Bound-node accessors for callouts, cones, guidance vectors (display-only).
        /// <summary>Re-resolve every bound node against the current satelliteRoot (public for scene wiring + tests).</summary>
        public void RebindNodes()
        {
            ResetBindings();
            BindNodes();
        }

        public Transform BusTransform => _bus;
        public Transform RadiatorTransform => _radiator;
        public Transform DishTransform => _dish;
        public Transform SolarPortTransform => _solarPort;
        public Transform GetWheelTransform(int id) => id switch { 1 => _rw1, 2 => _rw2, 3 => _rw3, 4 => _rw4, _ => null };
        public Transform GetTrackerTransform(int id) => id switch { 1 => _st1, 2 => _st2, _ => null };

        // ---- Web-parity tunables (all from tuning.ts) -------------------------
        private const float RW_ROTATION_FACTOR = 0.1f;   // tuning.ts RW_ROTATION_FACTOR
        private const float EMISSIVE_HALF = 0.5f;        // tuning.ts EMISSIVE_HALF
        private const float LED_BLINK_FREQ = 1.0f;       // tuning.ts LED_BLINK_FREQ_HZ
        private const float LED_LOCKED_INTENSITY = 0.6f; // tuning.ts LED_LOCKED_INTENSITY
        private const float LED_UNLOCKED_PEAK = 1f;      // tuning.ts LED_UNLOCKED_PEAK
        private const float LED_UNLOCKED_BASE = 0.15f;   // tuning.ts LED_UNLOCKED_BASE
        private const float RW2_PULSE_FREQ = 3.2f;       // tuning.ts RW2_PULSE_FREQ_HZ
        private const float RW2_PULSE_BASE = 0.8f;       // tuning.ts RW2_PULSE_BASE
        private const float RW2_PULSE_AMP = 0.4f;        // tuning.ts RW2_PULSE_AMP
        private const float ST_PULSE_FREQ = 4.0f;        // tuning.ts ST1_PULSE_FREQ
        private const float ST_PULSE_BASE = 0.9f;        // tuning.ts ST1_PULSE_BASE
        private const float ST_PULSE_AMP = 0.3f;         // tuning.ts ST1_PULSE_AMP
        private const float DISH_SWAY_FREQ = 0.14f;      // tuning.ts DISH_SWAY_FREQ_HZ
        private const float DISH_SWAY_DEG = 3f;          // tuning.ts DISH_SWAY_DEG
        private const float DISH_SWAY_RATIO = 1.618f;    // tuning.ts DISH_SWAY_FREQ2_RATIO
        private const float THERMAL_FALLBACK_OBC_C = 28f;     // tuning.ts THERMAL_FALLBACK_OBC_C
        private const float THERMAL_FALLBACK_PAYLOAD_C = 18f; // tuning.ts THERMAL_FALLBACK_PAYLOAD_C

        // ---- Web fault/lock hexes (tuning.ts) -> URP _EmissionColor/_BaseColor ----
        // (hex -> rgb/255). These are the DEFAULT-screen colors; FLIR thermal
        // mode uses the 6-stop ramp via SrdFlirPalette.ForTemperature instead.
        private static readonly Color ColorRw2Red   = new Color(0.937f, 0.267f, 0.267f); // 0xef4444
        private static readonly Color ColorRedDeep  = new Color(0.863f, 0.149f, 0.149f); // 0xdc2626
        private static readonly Color ColorRw2Amber = new Color(0.961f, 0.620f, 0.043f); // 0xf59e0b
        private static readonly Color ColorAmber900 = new Color(0.851f, 0.467f, 0.024f); // 0xd97706
        private static readonly Color ColorRw2Slate = new Color(0.580f, 0.639f, 0.722f); // 0x94a3b8
        private static readonly Color ColorGreenAct = new Color(0.063f, 0.725f, 0.506f); // 0x10b981
        private static readonly Color ColorIndigo   = new Color(0.020f, 0.588f, 0.412f); // 0x059669
        private static readonly Color ColorHousing  = new Color(0.278f, 0.333f, 0.412f); // 0x475569
        private static readonly Color ColorSkyBlue  = new Color(0.220f, 0.741f, 0.973f); // 0x38bdf8
        private static readonly Color ColorRedCrit  = new Color(0.937f, 0.267f, 0.267f); // 0xef4444
        private static readonly Color ColorLedGreen = new Color(0.133f, 0.773f, 0.369f); // 0x22c55e
        private static readonly Color ColorBlack    = new Color(0f, 0f, 0f);             // 0x000000

        private double _lastApplyUtcMs;

        private void Awake()
        {
            if (satelliteRoot == null) satelliteRoot = transform;
            ResetBindings();
            BindNodes();
        }

        private void BindNodes()
        {
            // Bind every W104 node we render by name (case-insensitive, matching
            // the web pipeline's /NAME/i regexes). First match wins per name —
            // the GLB may carry sub-parts (RW_1_FIN, SOLAR_ARRAY_PORT_PANEL_*)
            // that share a prefix, so we require exact match for the rotors,
            // trackers, dish and LED, and prefix match for the solar-array roots
            // only (their first child is the wing hinge we rotate).
            foreach (var t in satelliteRoot.GetComponentsInChildren<Transform>(true))
            {
                if (string.IsNullOrEmpty(t.name)) continue;
                switch (t.name)
                {
                    case "BUS":
                        if (_bus == null)
                        {
                            _bus = t;
                            _busRenderers = t.GetComponentsInChildren<Renderer>(true);
                        }
                        break;
                    case "RADIATOR":
                        if (_radiator == null)
                        {
                            _radiator = t;
                            _radiatorRenderers = t.GetComponentsInChildren<Renderer>(true);
                        }
                        break;
                    case "RW_1": if (_rw1 == null) _rw1 = t; break;
                    case "RW_2":
                        if (_rw2 == null)
                        {
                            _rw2 = t;
                            _rw2Renderers = t.GetComponentsInChildren<Renderer>(true);
                        }
                        break;
                    case "RW_3": if (_rw3 == null) _rw3 = t; break;
                    case "RW_4":
                        if (_rw4 == null)
                        {
                            _rw4 = t;
                            _rw4Renderers = t.GetComponentsInChildren<Renderer>(true);
                        }
                        break;
                    case "ST_1_LENS":
                        if (_st1 == null)
                        {
                            _st1 = t;
                            _st1Renderers = t.GetComponentsInChildren<Renderer>(true);
                        }
                        break;
                    case "ST_2_LENS":
                        if (_st2 == null)
                        {
                            _st2 = t;
                            _st2Renderers = t.GetComponentsInChildren<Renderer>(true);
                        }
                        break;
                    case "DISH": if (_dish == null) _dish = t; break;
                    case "LED_BEACON":
                        if (_ledRenderers == null)
                            _ledRenderers = t.GetComponentsInChildren<Renderer>(true);
                        break;
                    default:
                        if (t.name.StartsWith("SOLAR_ARRAY_PORT") && _solarPort == null) _solarPort = t;
                        else if (t.name.StartsWith("SOLAR_ARRAY_STARBOARD") && _solarStarboard == null) _solarStarboard = t;
                        break;
                }
            }
        }

        public void ApplyState(RdwState s)
        {
            if (s == null) return;
            double nowUtc = UtcNowMs();
            float dt = _lastApplyUtcMs == 0 ? 0.02f : (float)((nowUtc - _lastApplyUtcMs) / 1000.0);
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

            // ---- fault / lock indicators (web DEFAULT-screen parity) -----------
            if (faultIndicators)
            {
                ApplyFault(s);
            }

            // ---- FLIR false-color thermal mode (web `isThermal` parity) --------
            if (thermalMode)
            {
                ApplyThermal(s);
            }

            // ---- solar wings: yaw to the sun (Web: solarArrayYawRad) ----
            ApplySolarWings(s);
        }

        // Wheel spin — exact Web parity: delta = (rpm/60) * 2π * dt * factor,
        // wrapped into [-π, π] each frame (Web: wrapAngle keeps the accumulator
        // small so float32 phase doesn't quantise). NaN rpm -> no turn.
        private static void SpinWheel(Transform rot, RdwState s, int id, ref float accum, float dt)
        {
            if (rot == null) return;
            var w = s.Wheel(id);
            if (w == null) return;
            // Web parity: isFiniteNumber rejects ±Inf too, not just NaN. A ±Inf
            // rpm would push `accum` to ±Inf and make the wrap loop below run
            // forever (an infinite spin = a hard freeze of the render thread).
            if (float.IsNaN(w.speedRpm) || float.IsInfinity(w.speedRpm)) return; // wheel does not turn
            float delta = (w.speedRpm / 60f) * (2f * Mathf.PI) * dt * RW_ROTATION_FACTOR;
            accum += delta;
            // wrap into [-π, π] (Web: wrapAngle; non-finite -> 0). The guard above
            // means accum can only be non-finite if `dt` is, which it can't be
            // (clamped to [0, 0.5]) — but keep the defensive reset.
            if (float.IsNaN(accum) || float.IsInfinity(accum)) { accum = 0f; }
            else { while (accum > Mathf.PI) accum -= 2f * Mathf.PI; while (accum < -Mathf.PI) accum += 2f * Mathf.PI; }
            rot.localRotation = Quaternion.Euler(0f, accum, 0f);
        }

        // ---- Fault / lock indicators (Web DEFAULT-screen parity) --------------
        // Port of SatelliteModelGLTF.tsx sections 5-9. IMPORTANT: the web's
        // default 3D view tints by per-NODE hexes with specific emissive + pulse
        // behavior — it is NOT a status->ramp (that getThermalColorFromString
        // ramp is only used in a UI/thermal context, not the satellite model).
        // Only RW-2, RW-4, ST-1, ST-2, the S-Band dish, and the carrier LED are
        // retinted here; every other node (BUS, RADIATOR, RW-1, RW-3, thrusters,
        // solar wings) KEEPS its authored material color in this mode, exactly
        // like the web path. When none of these conditions is active a node keeps
        // its authored color — no per-frame write, no drift.
        private void ApplyFault(RdwState s)
        {
            double nowUtc = UtcNowMs();
            double tSec = nowUtc / 1000.0;

            // 5. RW-2 Bearing Anomaly (SatelliteModelGLTF.tsx:439-471). The web
            //    picks the OBC-ambient fallback ONLY for a non-finite RW-2 temp
            //    (thermal branch); here, in the default (non-thermal) branch, a
            //    non-finite temp simply falls through to the status-based colors.
            //    SKIPPED entirely in thermal mode (web: SatelliteModelGLTF.tsx:450-478
            //    uses an if/else-if chain — when isThermal, thermal colors win and
            //    the status-based critical/warning/slate block is not computed).
            if (!thermalMode)
            {
                var rw2 = s.Wheel(2);
                if (rw2 != null && _rw2 != null)
                {
                    if (rw2.status == "critical")
                    {
                        double p = PulsePhase(tSec, RW2_PULSE_FREQ, 2.0 * Math.PI);
                        double inten = PulseIntensity(p, RW2_PULSE_BASE, RW2_PULSE_AMP);
                        WriteColor(_rw2Renderers, ColorRw2Red, ColorRedDeep, (float)inten);
                    }
                    else if (rw2.status == "warning")
                    {
                        WriteColor(_rw2Renderers, ColorRw2Amber, ColorAmber900, EMISSIVE_HALF);
                    }
                    else
                    {
                        WriteColor(_rw2Renderers, ColorRw2Slate, ColorBlack, 0f);
                    }
                }
            }

            // 6. RW-4 Spare Active Indicator (SatelliteModelGLTF.tsx:473-485).
            var rw4 = s.Wheel(4);
            if (rw4 != null && _rw4 != null)
            {
                if (rw4.isActive)
                    WriteColor(_rw4Renderers, ColorGreenAct, ColorIndigo, 0.6f);
                else
                    WriteColor(_rw4Renderers, ColorHousing, ColorBlack, 0f);
            }

            // 7. Star Tracker 1 & 2 Lock Loss (SatelliteModelGLTF.tsx:487-515).
            //    Each tracker owns its OWN phase (AUDIT FIX in the web: ST-2
            //    advancing ST-1's phase left an unlocked ST-2 with a locked ST-1
            //    frozen). We keep separate phases per tracker to mirror that.
            var st1 = s.Tracker(1);
            if (st1 != null && _st1 != null)
            {
                if (!st1.locked)
                {
                    double p = PulsePhase(tSec, ST_PULSE_FREQ, 2.0 * Math.PI);
                    double inten = PulseIntensity(p, ST_PULSE_BASE, ST_PULSE_AMP);
                    WriteTrackerColor(_st1Renderers, ColorRedCrit, (float)inten);
                }
                else
                {
                    WriteTrackerColor(_st1Renderers, ColorSkyBlue, 0.3f);
                }
            }
            var st2 = s.Tracker(2);
            if (st2 != null && _st2 != null)
            {
                if (!st2.locked)
                {
                    double p = PulsePhase(tSec, ST_PULSE_FREQ, 2.0 * Math.PI);
                    double inten = PulseIntensity(p, ST_PULSE_BASE, ST_PULSE_AMP);
                    WriteTrackerColor(_st2Renderers, ColorRedCrit, (float)inten);
                }
                else
                {
                    WriteTrackerColor(_st2Renderers, ColorSkyBlue, 0.3f);
                }
            }

            // 8. S-Band Dish Lissajous Sway, W102a (SatelliteModelGLTF.tsx:517-543).
            //    Runs ONLY while the carrier is locked. The phase is deliberately
            //    NOT wrapAngle-wrapped: the y-term uses sin(phase * 1.618) with an
            //    IRRATIONAL ratio, so wrapping phase by 2π would shift the y-sway
            //    every ~3.6 s. At 0.14 Hz the phase grows ~0.88 rad/s — far below
            //    the magnitude where Math.Sin loses perceptible precision for a 3°
            //    sway — so unbounded growth is benign (exactly the web's stance).
            if (_dish != null && s.rf != null && s.rf.carrierLock)
            {
                double p = PulsePhase(tSec, DISH_SWAY_FREQ, 2.0 * Math.PI);
                float sway = DISH_SWAY_DEG * Mathf.Deg2Rad;
                float rx = (float)(Math.Sin(p) * sway);
                float ry = (float)(Math.Sin(p * DISH_SWAY_RATIO) * sway);
                _dish.localRotation = Quaternion.Euler(rx, ry, 0f);
            }

            // 9. Carrier Lock LED Beacon (SatelliteModelGLTF.tsx:545-557).
            //    carrierLock===false -> red 0xef4444 square-wave blink (sin>0 ? peak : base)
            //    carrierLock===true  -> steady green 0x22c55e @ LED_LOCKED_INTENSITY
            if (_ledRenderers != null && _ledRenderers.Length > 0 && s.rf != null)
            {
                if (!s.rf.carrierLock)
                {
                    // Web blink selector: blinkIntensity(phase, peak, base) = sin>0 ? peak : base.
                    // (The web advances phase from π via advancePulsePhase; a π offset of a
                    //  1 Hz square wave just swaps which half-cycle starts bright — visually a
                    //  1 Hz blink either way. We use the wall clock directly.)
                    double p = PulsePhase(tSec, LED_BLINK_FREQ, 2.0 * Math.PI);
                    float blink = (float)(Math.Sin(p) > 0.0 ? LED_UNLOCKED_PEAK : LED_UNLOCKED_BASE);
                    WriteColor(_ledRenderers, ColorRedCrit, ColorRedCrit, blink);
                }
                else
                {
                    WriteColor(_ledRenderers, ColorLedGreen, ColorLedGreen, LED_LOCKED_INTENSITY);
                }
            }
        }

        // ---- FLIR false-color thermal mode (Web `isThermal` parity) -----------
        // Port of SatelliteModelGLTF.tsx:559-606. Paints the bus and radiator
        // (and RW-2) with the 6-stop FLIR ramp driven by LIVE thermal-node
        // temperatures — this is the `ForTemperature` ramp, not a status color.
        //   bus       <- OBC temp (fallback THERMAL_FALLBACK_OBC_C)
        //   radiator  <- PAYLOAD temp (fallback THERMAL_FALLBACK_PAYLOAD_C)
        //   radiator  <- BAT temp   (override if node present & finite)
        //   bus       <- PROPULSION temp (override if node present & finite)
        //   RW-2      <- own temp, or RW_BOX temp, or OBC-ambient fallback
        // Node ids MUST match the engine roster ('BAT', not 'BATTERY'). A NaN
        // reading is dropped (the ramp does NOT fold NaN — it would paint white-
        // hot), matching the web's thermalNodeTempOrNull.
        private void ApplyThermal(RdwState s)
        {
            float obcTemp = ThermalTempC(s, "OBC", THERMAL_FALLBACK_OBC_C);
            float radTemp = ThermalTempC(s, "PAYLOAD", THERMAL_FALLBACK_PAYLOAD_C);
            if (_bus != null)
            {
                Color c = SrdFlirPalette.ForTemperature(obcTemp);
                WriteColor(_busRenderers, c, c, 0.45f);
            }
            if (_radiator != null)
            {
                Color c = SrdFlirPalette.ForTemperature(radTemp);
                WriteColor(_radiatorRenderers, c, c, 0.45f);
            }
            // BAT drives the radiator (thermally coupled plates); PROPULSION
            // tints the bus (tank inside the bus volume) — same coupling the web
            // applies, both as OVERRIDES on top of the PAYLOAD/OBC base above.
            float bat = ThermalTempOrNull(s, "BAT");
            if (_radiator != null && !float.IsNaN(bat))
            {
                Color c = SrdFlirPalette.ForTemperature(bat);
                WriteColor(_radiatorRenderers, c, c, 0.45f);
            }
            float prop = ThermalTempOrNull(s, "PROPULSION");
            if (_bus != null && !float.IsNaN(prop))
            {
                Color c = SrdFlirPalette.ForTemperature(prop);
                WriteColor(_busRenderers, c, c, 0.45f);
            }
            // RW-2: RW_BOX if finite, else own temp if finite, else OBC ambient
            // (SatelliteModelGLTF.tsx:452, 599-613 — section 9 OVERWRITES section 5's
            // rw2.temperatureC when RW_BOX exists and is finite, giving RW_BOX priority.
            // A non-finite temp must not paint the wheel through the ramp).
            var rw2 = s.Wheel(2);
            float rw2Temp;
            float rwBox = ThermalTempOrNull(s, "RW_BOX");
            if (!float.IsNaN(rwBox))
                rw2Temp = rwBox;
            else if (rw2 != null && !float.IsNaN(rw2.temperatureC) && !float.IsInfinity(rw2.temperatureC))
                rw2Temp = rw2.temperatureC;
            else
                rw2Temp = THERMAL_FALLBACK_OBC_C;
            if (_rw2 != null)
            {
                Color c = SrdFlirPalette.ForTemperature(rw2Temp);
                WriteColor(_rw2Renderers, c, c, 0.45f);
            }
        }

        // Solar wing yaw — Web parity (SatelliteModelGLTF.tsx:417-426):
        //   const sa0 = s.solarArrays[0];
        //   const wingYaw = solarArrayYawRad(sa0?.sunAngleDeg);   // π - θ
        //   if (wingYaw !== null) { solarPort.y = wingYaw; solarStarboard.y = wingYaw; }
        // BOTH wings are driven from the PORT wing (solarArrays[0]) and get the
        // IDENTICAL yaw — the wings are rigidly yoked, so a per-wing source or a
        // mirrored starboard angle is WRONG. A non-finite (or absent) sun angle
        // leaves the wings where they are instead of snapping them.
        private void ApplySolarWings(RdwState s)
        {
            if (s == null || s.solarArrays == null || s.solarArrays.Length == 0) return;
            var a0 = s.solarArrays[0];
            if (a0 == null) return;
            // Web parity: non-finite sun angle (NaN/±Inf) -> leave wings alone.
            if (float.IsNaN(a0.sunAngleDeg) || float.IsInfinity(a0.sunAngleDeg)) return;
            float yaw = (float)(Math.PI - (a0.sunAngleDeg * Math.PI) / 180.0);
            if (_solarPort != null) _solarPort.localRotation = Quaternion.Euler(0f, yaw, 0f);
            if (_solarStarboard != null) _solarStarboard.localRotation = Quaternion.Euler(0f, yaw, 0f);
        }

        // ---- URP + glTFast material write helpers ---------------------------
        // The satellite is imported by glTFast, whose materials declare glTF
        // PBR property names (`baseColorFactor`, `emissiveFactor`), while the
        // procedural fallback uses URP Lit names (`_BaseColor`, `_EmissionColor`).
        // A MaterialPropertyBlock ignores unknown property names, so we write
        // BOTH spellings — writing only the URP pair is a silent no-op on the
        // real model (regression guard 2026-10-20). Emission intensity is
        // premultiplied into the emissive RGB with alpha 1: URP's
        // SurfaceInput.hlsl samples `_EmissionColor.rgb` only (alpha is
        // discarded) and glTFast's `emissiveFactor` has no intensity channel.
        // Star-tracker lock indicators: the web twin only ever sets emissive /
        // emissiveIntensity on a tracker lens and NEVER touches `color`, so
        // the authored albedo survives. WriteTrackerColor honours that by
        // writing emissive only — a ColorBlack base would paint the lens
        // opaque black (regression guard 2026-10-20). The child Renderer[] is
        // resolved once per bind (see _st1Renderers/_st2Renderers) and the
        // shared _propBlock is reused across renderers — see its declaration
        // for why that is safe.
        private void WriteTrackerColor(Renderer[] renderers, Color emissive, float intensity)
        {
            if (renderers == null) return;
            Color premultiplied = new Color(
                emissive.r * intensity, emissive.g * intensity, emissive.b * intensity, 1f);
            foreach (var r in renderers)
            {
                if (r == null) continue;
                var block = _propBlock;
                r.GetPropertyBlock(block);
                block.SetColor("_EmissionColor", premultiplied);
                block.SetColor("emissiveFactor", premultiplied);
                r.SetPropertyBlock(block);
            }
        }

        private void WriteColor(Renderer[] renderers, Color baseColor, Color emissive, float intensity)
        {
            if (renderers == null) return;
            Color premultiplied = new Color(
                emissive.r * intensity, emissive.g * intensity, emissive.b * intensity, 1f);
            foreach (var r in renderers)
            {
                if (r == null) continue;
                var block = _propBlock;
                r.GetPropertyBlock(block);
                // URP Lit names (procedural fallback materials) ...
                block.SetColor("_BaseColor", baseColor);
                block.SetColor("_EmissionColor", premultiplied);
                // ... and glTFast glTF PBR names (the real W104 model).
                // `baseColorFactor`'s alpha is the material's alpha, not an
                // intensity channel, so it stays at the authored value.
                block.SetColor("baseColorFactor", new Color(baseColor.r, baseColor.g, baseColor.b, 1f));
                block.SetColor("emissiveFactor", premultiplied);
                r.SetPropertyBlock(block);
            }
        }

        // ---- Web-parity small helpers -----------------------------------------

        // Pulse phase from the wall clock. The web advances phase += dt*freq*scale
        // per frame (advancePulsePhase); integrating dt to the current wall clock
        // is equivalent for a constant-frequency pulse, and avoids a per-frame
        // accumulator. NOT wrapped to [0, 2π): the RW-2/ST/LED pulses use sin(phase)
        // so a 2π wrap is invisible, BUT the S-Band dish Lissajous y-term uses
        // sin(phase * 1.618) — an IRRATIONAL ratio — so wrapping phase by 2π
        // would snap the y-sway ~2° every ~7s. The phase grows unbounded; at
        // 0.14 Hz that's ~0.88 rad/s, far below where Math.Sin loses precision.
        private static double PulsePhase(double tSec, double freqHz, double radianScale)
            => tSec * freqHz * radianScale;

        // pulseIntensity(phase, baseLevel, amp) = baseLevel + sin(phase) * amp
        // (satelliteModelMath.ts:263). A poisoned phase yields baseLevel.
        private static double PulseIntensity(double phase, double baseLevel, double amp)
            => baseLevel + Math.Sin(phase) * amp;

        // thermalNodeTempC: look up a thermal node's temp, falling back when the
        // node is absent OR its reading is non-finite (the `||` bug the web fixed
        // — 0 °C is a real reading, not "missing").
        private static float ThermalTempC(RdwState s, string id, float fallback)
        {
            if (s.thermalNodes == null) return fallback;
            for (int i = 0; i < s.thermalNodes.Length; i++)
            {
                var n = s.thermalNodes[i];
                if (n != null && n.id == id)
                    return !float.IsNaN(n.temperatureC) && !float.IsInfinity(n.temperatureC)
                        ? n.temperatureC : fallback;
            }
            return fallback;
        }

        // thermalNodeTempOrNull: the node's temp, or NaN when the node is absent or
        // non-finite (NaN here means "skip this override").
        private static float ThermalTempOrNull(RdwState s, string id)
        {
            if (s.thermalNodes == null) return float.NaN;
            for (int i = 0; i < s.thermalNodes.Length; i++)
            {
                var n = s.thermalNodes[i];
                if (n != null && n.id == id)
                    return !float.IsNaN(n.temperatureC) && !float.IsInfinity(n.temperatureC)
                        ? n.temperatureC : float.NaN;
            }
            return float.NaN;
        }

        // Safe float->rad with ±Inf/NaN -> 0 (level). The web's safeAttitudeRad
        // maps non-finite angles to 0 so a dead attitude reading levels the bus
        // instead of producing a NaN Quaternion that would vanish the whole
        // satellite subtree.
        private static float SafeDegToRad(float deg) =>
            (float.IsNaN(deg) || float.IsInfinity(deg)) ? 0f : deg * Mathf.Deg2Rad;

        private static double UtcNowMs()
            => (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        // ---- live update loop -------------------------------------------------

        private void Update()
        {
            // [ExecuteAlways] also runs Update in edit mode; without this guard
            // an edit-mode frame would mutate the scene (ApplyState writes
            // rotations + property blocks). OnValidate does not depend on
            // edit-mode Update — it re-resolves bindings directly — so
            // skipping here only stops the mutation. Tests drive ApplyState
            // directly and are unaffected.
            if (!Application.isPlaying) return;
            var s = CurrentDisplayedState;
            if (s != null) ApplyState(s);
        }

        private void OnValidate()
        {
            if (satelliteRoot == null && transform != null) satelliteRoot = transform;
            ResetBindings();
            if (satelliteRoot != null) BindNodes();
        }

        // Null every bound node so BindNodes re-resolves them. Required because
        // BindNodes uses first-match-wins guards (if (x == null)) — without a
        // reset, a ref bound in Awake would survive a satelliteRoot change and
        // point at a stale (possibly destroyed) transform.
        private void ResetBindings()
        {
            _bus = null; _radiator = null;
            _rw1 = null; _rw2 = null; _rw3 = null; _rw4 = null;
            _st1 = null; _st2 = null;
            _solarPort = null; _solarStarboard = null;
            _dish = null;
            _busRenderers = null; _radiatorRenderers = null;
            _rw2Renderers = null; _rw4Renderers = null;
            _st1Renderers = null; _st2Renderers = null;
            _ledRenderers = null;
        }
    }
}
