// OrbitDeck SRD Viewer — Standalone Telemetry & Fault Simulator
//
// Generates realistic 10 Hz telemetry for the satellite digital twin when
// offline or in Demo Mode [D]:
//   - J2 Keplerian LEO Orbit (550 km, 97.4° inc, 7.6 km/s, eclipse cycle)
//   - Real-time 4-wheel ADCS dynamics (RPM, motor current, bearing temp)
//   - Live interactive fault injection via hotkeys:
//       [1] RW-2 Bearing Friction Excursion
//       [2] Star Tracker 1 Optical Lock Loss
//       [3] Umbra Eclipse & Solar Array Hitch
//       [4] RW-4 Spare Wheel Activation
//       [0] Reset All Faults to Nominal
//
// Automatically yields when the real OrbitDeck server connects.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdTelemetrySimulator : MonoBehaviour
    {
        public bool isSimulationActive = true;
        public bool autoActivateWhenOffline = true;
        [Tooltip("When true, [D] forces demo telemetry even while the live gateway is healthy.")]
        public bool forceDemoMode = false;

        [Header("Fault Injection States")]
        public bool faultRw2Bearing = false;
        public bool faultStarTracker = false;
        public bool faultEclipse = false;
        public bool activeRw4Spare = false;
        public float Rw2Friction => _rw2Friction;
        public float Rw2TemperatureC => _rw2Temp;
        public float RadiatorTemperatureC => _radiatorTemp;

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private float _missionTime = 1420.0f;
        private float _simTickAccum = 0f;
        private const float SIM_TICK_RATE = 0.1f; // 10 Hz

        private float _rw2Friction = 0.011f;
        private float _rw2Temp = 24.5f;
        private float _radiatorTemp = 18.2f;
        private bool _simYieldWarned = false; // edge-trigger latch: stale-live substitution warning fires once per episode

        // Mirrors SrdConnection.LastStateArrivedAtUtc: UTC epoch milliseconds.
        // Kept here (rather than Time.time) so both sides subtract timestamps
        // in the same clock domain.
        private static double CurrentUtcMs()
            => (System.DateTime.UtcNow - new System.DateTime(1970, 1, 1, 0, 0, 0, System.DateTimeKind.Utc)).TotalMilliseconds;

        /// <summary>
        /// True iff a real last-good snapshot exists and its arrival time is a
        /// finite, non-future UTC epoch timestamp no older than maxAgeMs.
        /// Pure/static so the failover boundary can be pinned in EditMode.
        /// A negative age (clock-skew / future timestamp) is treated as stale,
        /// not live — a bad clock must never suppress the fallback simulator.
        /// </summary>
        public static bool IsLiveStateFresh(RdwState state, double arrivedAtUtcMs, double nowUtcMs, double maxAgeMs)
        {
            if (state == null) return false;
            if (double.IsNaN(arrivedAtUtcMs) || double.IsInfinity(arrivedAtUtcMs)) return false;
            if (double.IsNaN(nowUtcMs) || double.IsInfinity(nowUtcMs)) return false;
            if (double.IsNaN(maxAgeMs) || double.IsInfinity(maxAgeMs) || maxAgeMs < 0.0) return false;
            double ageMs = nowUtcMs - arrivedAtUtcMs;
            return ageMs >= 0.0 && ageMs <= maxAgeMs;
        }

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = Object.FindAnyObjectByType<SrdConnection>();
        }

        public static bool ShouldYieldToLive(bool liveStateFresh, bool autoOfflineEnabled, bool forceDemo)
            => liveStateFresh && autoOfflineEnabled && !forceDemo;

        private void Update()
        {
            // [D]: explicitly toggle forced demo override. When the gateway is
            // healthy, the old implementation only flipped isSimulationActive;
            // Update() then immediately returned at the live-stream guard, making
            // the key appear broken on the normal connected deployment. Explicit
            // force mode bypasses the live guard; a subsequent [D] returns to
            // automatic live/offline selection.
            if (Input.GetKeyDown(KeyCode.D))
            {
                forceDemoMode = !forceDemoMode;
                // FIX (2026-10-20): the old line was
                //   isSimulationActive = forceDemoMode || !autoActivateWhenOffline;
                // With the default `autoActivateWhenOffline = true`, leaving
                // force-demo set `isSimulationActive = false` — which SILENTLY
                // disabled the offline demo fallback instead of "returning to
                // automatic live/offline selection" as the comment claimed.
                // After two presses the viewer went blank whenever the gateway
                // dropped.
                //
                // The simulation is now always ENABLED; `ShouldYieldToLive`
                // alone decides live-vs-demo, and `forceDemoMode` is what
                // overrides that decision.
                isSimulationActive = true;
                Debug.Log("[SRD-Sim] Demo override: " + (forceDemoMode ? "FORCED (over live stream)" : "AUTO (live when fresh, demo when stale)"));
            }

            // Fault injection hotkeys
            if (Input.GetKeyDown(KeyCode.Alpha1))
            {
                faultRw2Bearing = !faultRw2Bearing;
                Debug.Log("[SRD-Sim] Injected Fault: RW-2 Bearing Friction = " + faultRw2Bearing);
            }
            if (Input.GetKeyDown(KeyCode.Alpha2))
            {
                faultStarTracker = !faultStarTracker;
                Debug.Log("[SRD-Sim] Injected Fault: Star Tracker 1 Lock Loss = " + faultStarTracker);
            }
            if (Input.GetKeyDown(KeyCode.Alpha3))
            {
                faultEclipse = !faultEclipse;
                Debug.Log("[SRD-Sim] Injected Condition: Eclipse Umbra = " + faultEclipse);
            }
            if (Input.GetKeyDown(KeyCode.Alpha4))
            {
                activeRw4Spare = !activeRw4Spare;
                Debug.Log("[SRD-Sim] Activated Spare: RW-4 Backup Wheel = " + activeRw4Spare);
            }
            if (Input.GetKeyDown(KeyCode.Alpha0))
            {
                ClearAllFaults();
            }

            // If connected to live server, yield unless forced. Connection timestamps
            // are UTC epoch MILLISECONDS (same basis as DateTime.UtcNow and the
            // server's ts field), NOT Unity uptime (Time.time). Comparing Time.time
            // (~seconds since process start) to LastStateArrivedAtUtc/1000 (~1.7e9
            // seconds since Unix epoch) made the delta a huge negative number — so
            // the cached live state looked perpetually fresh and demo fallback NEVER
            // activated after a disconnect (or even if the first mirror was years old).
            bool isLiveConnected = IsLiveStateFresh(connection != null ? connection.LastState : null,
                                                    connection != null ? connection.LastStateArrivedAtUtc : 0.0,
                                                    CurrentUtcMs(), 2000.0);
            if (ShouldYieldToLive(isLiveConnected, autoActivateWhenOffline, forceDemoMode))
            {
                _simYieldWarned = false; // live resumed: re-arm the stale-episode warning below
                return;
            }

            if (!isSimulationActive) return;

            // Edge-triggered (once per stale episode, not per frame): when
            // live truth is stale/absent the simulator silently substitutes
            // synthetic telemetry, so a display PC pointed at a dead endpoint
            // would show fake data with no log. The `State != Disconnected`
            // guard keeps the never-attempted boot path (state never left its
            // initial value, no connection ever tried) silent; once a real
            // attempt has run, the state is Connecting/Reconnecting/Connected
            // and the substitution is reported. Intentional forceDemoMode
            // stays silent. Debug.LogWarning only: this class has no
            // status/HUD event channel of its own, and SrdConnection.OnStatus
            // is an event only its declaring type can raise (no public
            // status-raising method exists there), so there is no existing
            // surface to also write to.
            if (!isLiveConnected && !forceDemoMode && connection != null && connection.State != SrdConnState.Disconnected)
            {
                if (!_simYieldWarned)
                {
                    _simYieldWarned = true;
                    Debug.LogWarning("[SRD-Sim] Live stream stale/absent — showing simulated telemetry (connection state: " + connection.State + ").");
                }
            }
            else
            {
                _simYieldWarned = false;
            }

            // Tick at 10 Hz.
            //
            // FIX (2026-10-20): the old code used `if (_simTickAccum >=
            // SIM_TICK_RATE)`, so a single frame hitch emitted exactly ONE tick
            // and left the surplus in the accumulator — the sim then
            // permanently lagged real time and the tick rate was irregular
            // (long gaps, then a burst). The replay recorder already uses a
            // `while` loop for exactly this reason. Use `while`, and CLAMP the
            // accumulator so a long hitch (e.g. a 2 s stall) cannot trigger a
            // burst of catch-up ticks that would flood the renderer.
            _missionTime += Time.deltaTime;
            _simTickAccum += Time.deltaTime;
            // At most 5 catch-up ticks per frame (0.5 s of backlog); beyond
            // that the backlog is dropped rather than replayed in one frame.
            const int MAX_CATCHUP_TICKS = 5;
            int ticks = 0;
            while (_simTickAccum >= SIM_TICK_RATE && ticks < MAX_CATCHUP_TICKS)
            {
                _simTickAccum -= SIM_TICK_RATE;
                ticks++;
                StepSimulation();
            }
            if (_simTickAccum > SIM_TICK_RATE * MAX_CATCHUP_TICKS)
            {
                // Drop the excess backlog instead of emitting a burst.
                _simTickAccum = 0f;
            }
        }

        /// <summary>
        /// Clears every injected anomaly AND resets the accumulated physical
        /// state (bearing friction, wheel temperature, radiator temperature) to
        /// the true nominal baseline. Public so the HUD, demos, and tests can
        /// invoke the exact same reset as the [0] operator hotkey.
        /// </summary>
        public void ClearAllFaults()
        {
            faultRw2Bearing = false;
            faultStarTracker = false;
            faultEclipse = false;
            activeRw4Spare = false;
            _rw2Friction = 0.011f;
            _rw2Temp = 24.5f;
            _radiatorTemp = 18.2f;
            Debug.Log("[SRD-Sim] Cleared all injected faults and reset physical state to nominal.");
        }

        private void StepSimulation()
        {
            if (satelliteRenderer == null) return;
            // Replay owns the rendered timeline. Never inject synthetic demo
            // frames over a historical frame selected by the operator.
            if (satelliteRenderer.IsReplayHoldingState) return;

            // Anomaly dynamics
            if (faultRw2Bearing)
            {
                _rw2Friction = Mathf.Min(0.085f, _rw2Friction + 0.002f);
                _rw2Temp = Mathf.Min(74.5f, _rw2Temp + 0.35f);
                _radiatorTemp = Mathf.Min(32f, _radiatorTemp + 0.15f);
            }
            else
            {
                _rw2Friction = Mathf.Max(0.011f, _rw2Friction - 0.003f);
                _rw2Temp = Mathf.Max(24.5f, _rw2Temp - 0.5f);
                _radiatorTemp = Mathf.Max(18.2f, _radiatorTemp - 0.2f);
            }

            float rw2Rpm = activeRw4Spare ? 0f : (faultRw2Bearing ? 2209.8f : 2450.0f);
            float rw2Current = activeRw4Spare ? 0.05f : (faultRw2Bearing ? 2.97f : 0.24f);
            string rw2Status = activeRw4Spare ? "idle" : (faultRw2Bearing ? "critical" : "nominal");

            float rw4Rpm = activeRw4Spare ? 2450.0f : 0f;
            float rw4Current = activeRw4Spare ? 0.28f : 0f;
            string rw4Status = activeRw4Spare ? "spare_active" : "nominal";

            // Orbital angle
            float orbitFraction = (_missionTime % 5700f) / 5700f; // 95 min orbit
            float sunAngle = (orbitFraction * 360f) % 360f;
            bool inEclipse = faultEclipse || (sunAngle > 165f && sunAngle < 195f);

            // Construct synthetic state matching RdwState
            var s = new RdwState
            {
                altitudeKm = 550.0f,
                velocityKmS = 7.59f,
                inclinationDeg = 97.4f,
                inEclipse = inEclipse,
                globalHealth = (faultRw2Bearing || faultStarTracker) ? 68.0f : 98.5f,
                missionTimeSeconds = _missionTime,

                attitude = new RdwAttitude
                {
                    rollDeg = Mathf.Sin(_missionTime * 0.05f) * 2.5f,
                    pitchDeg = (faultStarTracker ? Mathf.Sin(_missionTime * 0.2f) * 8.0f : 0.5f),
                    yawDeg = (_missionTime * 0.8f) % 360f
                },

                reactionWheels = new RdwWheel[]
                {
                    // FIX (2026-10-20): `isActive` was never set on any wheel.
                    // The renderer's green spare-wheel indicator is gated on it
                    // (`if (rw4.isActive)` in SrdSatelliteRenderer), so
                    // pressing [4] spun RW-4 up but the indicator never lit.
                    // The three primary wheels are always active; RW-4 is
                    // active only while it is the commanded spare.
                    new RdwWheel { id = 1, isActive = true, speedRpm = 2450f, currentDrawAmps = 0.22f, temperatureC = 23.4f, status = "nominal" },
                    new RdwWheel { id = 2, isActive = true, speedRpm = rw2Rpm, currentDrawAmps = rw2Current, temperatureC = _rw2Temp, status = rw2Status },
                    new RdwWheel { id = 3, isActive = true, speedRpm = 2100f, currentDrawAmps = 0.21f, temperatureC = 22.8f, status = "nominal" },
                    new RdwWheel { id = 4, isActive = activeRw4Spare, speedRpm = rw4Rpm, currentDrawAmps = rw4Current, temperatureC = 21.0f, status = rw4Status }
                },

                starTrackers = new RdwStarTracker[]
                {
                    new RdwStarTracker { id = 1, locked = !faultStarTracker, trackedStars = faultStarTracker ? 0 : 54 },
                    new RdwStarTracker { id = 2, locked = true, trackedStars = 48 }
                },

                solarArrays = new RdwSolarArray[]
                {
                    new RdwSolarArray { panel = "Port", sunAngleDeg = sunAngle, powerWatts = inEclipse ? 0f : 285.0f },
                    new RdwSolarArray { panel = "Starboard", sunAngleDeg = sunAngle, powerWatts = inEclipse ? 0f : 285.0f }
                },

                rf = new RdwRf
                {
                    carrierLock = true,
                    snrDb = 18.4f,
                    frequencyMhz = 2200.5f
                },

                thermalNodes = new RdwThermalNode[]
                {
                    // FIX (2026-10-20): the node ids were LOWERCASE and did not
                    // match the engine's roster, so every offline thermal lookup
                    // missed and fell back to the defaults — FLIR mode showed a
                    // constant 28 C / 18 C no matter what the sim was doing.
                    // The ids MUST be the engine's EXACT ids (physicsEngine.ts
                    // thermalNodes roster, ~lines 661-671):
                    //   'OBC' | 'BAT' | 'PAYLOAD' | 'RW_BOX' | 'TX_S_BAND' |
                    //   'PROPULSION'
                    // SrdSatelliteRenderer.ApplyThermal looks up "OBC" (bus),
                    // "PAYLOAD" (radiator base), "BAT" (radiator override),
                    // "PROPULSION" (bus override) and "RW_BOX" (RW-2 override).
                    // The old ids ("obc", "radiator", "payload", "rw_2") matched
                    // NONE of them.
                    new RdwThermalNode { id = "OBC", temperatureC = 28.0f },
                    new RdwThermalNode { id = "BAT", temperatureC = 21.6f },
                    new RdwThermalNode { id = "PAYLOAD", temperatureC = _radiatorTemp },
                    new RdwThermalNode { id = "RW_BOX", temperatureC = _rw2Temp },
                    new RdwThermalNode { id = "PROPULSION", temperatureC = 21.0f }
                }
            };

            RecordAndDisplaySyntheticState(s);
        }

        // Shared production seam: offline simulation ticks and deterministic
        // tests both pass their generated state here, ensuring demo frames enter
        // the replay history and renderer through the same code path.
        public void RecordAndDisplaySyntheticState(RdwState state)
        {
            if (state == null) return;
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) return;

            var replay = GetComponent<SrdTelemetryReplayRecorder>();
            if (replay == null) replay = GetComponentInChildren<SrdTelemetryReplayRecorder>(true);
            if (replay != null) replay.RecordFrame(state);

            // Feed the synthetic frame into the renderer's simulated state
            satelliteRenderer.SetSimulatedState(state);
        }
    }
}
