// OrbitDeck SRD Viewer — Desktop Mission Control On-Screen Overlay
//
// Renders an intuitive, mission-control style HUD and interactive control dock
// directly in the Game view when running on standard 2D displays (without a
// physical Sony Spatial Reality Display):
//
//   - Live telemetry status banner (Mission Clock T+, Health, Altitude, Speed)
//   - Hardware status badge ("DESKTOP PREVIEW — NO SRD DETECTED")
//   - Subsystem quick-readout (ADCS, EPS, Thermal, RF)
//   - Interactive on-screen buttons (clickable with mouse or activated via hotkeys)
//   - Collapsible key bindings cheat sheet ([F1] to toggle)

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdDesktopOverlay : MonoBehaviour
    {
        [Header("Overlay Settings")]
        public bool showOverlay = true;
        public bool showHelpCard = true;

        [Header("Target Controllers")]
        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdTelemetrySimulator simulator;
        [SerializeField] private SrdInspectionController inspectionController;
        [SerializeField] private SrdExplodedViewController explodedController;
        [SerializeField] private SrdCinematicDirector cinematicDirector;
        [SerializeField] private SrdTelemetryReplayRecorder replayRecorder;
        [SerializeField] private SrdSubsystemCallouts callouts;
        [SerializeField] private SrdAudioManager audioManager;
        [SerializeField] private SrdFlightGauges flightGauges;
        [SerializeField] private SrdDesktopCameraController cameraController;

        private GUIStyle _headerStyle;
        private GUIStyle _subHeaderStyle;
        private GUIStyle _badgeStyle;
        private GUIStyle _boxStyle;
        private GUIStyle _buttonStyle;
        private GUIStyle _buttonActiveStyle;
        private GUIStyle _labelStyle;
        private GUIStyle _valueStyle;
        private bool _stylesInitialized;

        // Late-binding retry: FindControllers() runs once in Awake, but rigs/
        // controllers created later in the load order are not in the scene yet
        // at that point, so their slots stay null (and their buttons dead) for
        // the whole session. While any slot is unresolved, Update() re-runs
        // FindControllers() at most once per RetryIntervalSeconds; each lookup
        // only fills a null slot, so a found controller is cached forever;
        // once every slot is filled the retry block is skipped entirely.
        private const float RetryIntervalSeconds = 0.5f;
        private float _nextResolveAttemptTime;

        private void Awake()
        {
            FindControllers();
        }

        private void FindControllers()
        {
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (simulator == null) simulator = Object.FindAnyObjectByType<SrdTelemetrySimulator>();
            if (inspectionController == null) inspectionController = Object.FindAnyObjectByType<SrdInspectionController>();
            if (explodedController == null) explodedController = Object.FindAnyObjectByType<SrdExplodedViewController>();
            if (cinematicDirector == null) cinematicDirector = Object.FindAnyObjectByType<SrdCinematicDirector>();
            if (replayRecorder == null) replayRecorder = Object.FindAnyObjectByType<SrdTelemetryReplayRecorder>();
            if (callouts == null) callouts = Object.FindAnyObjectByType<SrdSubsystemCallouts>();
            if (audioManager == null) audioManager = Object.FindAnyObjectByType<SrdAudioManager>();
            if (flightGauges == null) flightGauges = Object.FindAnyObjectByType<SrdFlightGauges>();
            if (cameraController == null) cameraController = Object.FindAnyObjectByType<SrdDesktopCameraController>();
        }

        private bool ControllersResolved()
        {
            return satelliteRenderer != null
                && simulator != null
                && explodedController != null
                && cinematicDirector != null
                && replayRecorder != null
                && callouts != null
                && audioManager != null
                && flightGauges != null
                && cameraController != null;
        }

        private void Update()
        {
            if (!ControllersResolved() && Time.time >= _nextResolveAttemptTime)
            {
                FindControllers();
                _nextResolveAttemptTime = Time.time + RetryIntervalSeconds;
            }

            if (Input.GetKeyDown(KeyCode.F1))
            {
                showHelpCard = !showHelpCard;
            }
        }

        private void InitStyles()
        {
            if (_stylesInitialized) return;

            var bgTex = MakeSolidTexture(2, 2, new Color(0.04f, 0.06f, 0.10f, 0.82f));
            var boxTex = MakeSolidTexture(2, 2, new Color(0.07f, 0.11f, 0.18f, 0.88f));
            var btnTex = MakeSolidTexture(2, 2, new Color(0.12f, 0.20f, 0.32f, 0.90f));
            var btnHoverTex = MakeSolidTexture(2, 2, new Color(0.18f, 0.30f, 0.48f, 0.95f));
            var btnActiveTex = MakeSolidTexture(2, 2, new Color(0.08f, 0.50f, 0.70f, 0.95f));

            _headerStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 15,
                fontStyle = FontStyle.Bold,
                normal = { textColor = new Color(0.2f, 0.85f, 1f) }
            };

            _subHeaderStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold,
                normal = { textColor = new Color(0.85f, 0.90f, 0.95f) }
            };

            _badgeStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 10,
                fontStyle = FontStyle.Bold,
                alignment = TextAnchor.MiddleCenter,
                normal = { textColor = new Color(1f, 0.78f, 0.20f), background = boxTex }
            };

            _boxStyle = new GUIStyle(GUI.skin.box)
            {
                normal = { background = boxTex },
                padding = new RectOffset(10, 10, 8, 8)
            };

            _buttonStyle = new GUIStyle(GUI.skin.button)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold,
                normal = { textColor = Color.white, background = btnTex },
                hover = { textColor = new Color(0.3f, 0.9f, 1f), background = btnHoverTex },
                active = { textColor = Color.cyan, background = btnActiveTex },
                margin = new RectOffset(3, 3, 3, 3),
                padding = new RectOffset(6, 6, 4, 4)
            };

            _buttonActiveStyle = new GUIStyle(_buttonStyle)
            {
                normal = { textColor = Color.cyan, background = btnActiveTex }
            };

            _labelStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                normal = { textColor = new Color(0.65f, 0.72f, 0.82f) }
            };

            _valueStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold,
                normal = { textColor = Color.white }
            };

            _stylesInitialized = true;
        }

        private Texture2D MakeSolidTexture(int w, int h, Color col)
        {
            var pix = new Color[w * h];
            for (int i = 0; i < pix.Length; i++) pix[i] = col;
            var t = new Texture2D(w, h);
            t.SetPixels(pix);
            t.Apply();
            return t;
        }

        private void OnGUI()
        {
            if (!showOverlay) return;
            InitStyles();

            DrawTopTelemetryBar();
            if (showHelpCard)
            {
                DrawHelpAndControlDock();
            }
            else
            {
                DrawCollapsedHelpButton();
            }
        }

        private void DrawTopTelemetryBar()
        {
            float barWidth = Screen.width - 20f;
            float barHeight = 44f;
            Rect barRect = new Rect(10f, 10f, barWidth, barHeight);

            GUI.Box(barRect, "", _boxStyle);

            GUILayout.BeginArea(barRect);
            GUILayout.BeginHorizontal();
            GUILayout.Space(8);

            // Title & Mission Clock
            GUILayout.BeginVertical();
            GUILayout.Space(4);
            GUILayout.Label("ORBITDECK 3D DIGITAL TWIN  |  OPS-SAT", _headerStyle);

            RdwState state = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : null;
            string clockStr = "T+--:--:--";
            if (state != null)
            {
                int sec = Mathf.Max(0, Mathf.FloorToInt(state.missionTimeSeconds));
                clockStr = string.Format("T+{0:00}:{1:00}:{2:00}", sec / 3600, (sec % 3600) / 60, sec % 60);
            }
            GUILayout.Label(clockStr + "  •  550 km SSO", _labelStyle);
            GUILayout.EndVertical();

            GUILayout.FlexibleSpace();

            // Hardware Badge
            GUILayout.BeginVertical();
            GUILayout.Space(8);
            GUILayout.Label("  DESKTOP PREVIEW (NO SRD DISPLAY)  ", _badgeStyle);
            GUILayout.EndVertical();

            GUILayout.Space(16);

            // Vital Telemetry Metrics
            if (state != null)
            {
                GUILayout.BeginVertical();
                GUILayout.Space(5);
                GUILayout.Label(string.Format("HEALTH: {0:0}%  |  VEL: {1:0.0} km/s  |  SUN: {2}",
                    state.globalHealth, state.velocityKmS, state.inEclipse ? "ECLIPSE" : "SUNLIGHT"), _subHeaderStyle);
                // FIX (2026-10-20): the attitude row dereferenced
                // `state.attitude.pitchDeg` after checking only `state != null`.
                // A wire frame with no `attitude` object leaves the field null
                // (JsonUtility does not create missing nested objects), so this
                // threw a NullReferenceException EVERY FRAME in OnGUI.
                if (state.attitude != null)
                {
                    GUILayout.Label(string.Format("ATTITUDE: P {0:0.0}°  Y {1:0.0}°  R {2:0.0}°",
                        state.attitude.pitchDeg, state.attitude.yawDeg, state.attitude.rollDeg), _labelStyle);
                }
                else
                {
                    GUILayout.Label("ATTITUDE: --", _labelStyle);
                }
                GUILayout.EndVertical();
            }

            GUILayout.Space(8);
            GUILayout.EndHorizontal();
            GUILayout.EndArea();
        }

        private void DrawHelpAndControlDock()
        {
            float dockWidth = 330f;
            float dockHeight = 420f;
            float x = Screen.width - dockWidth - 12f;
            float y = Screen.height - dockHeight - 12f;
            Rect dockRect = new Rect(x, y, dockWidth, dockHeight);

            GUI.Box(dockRect, "", _boxStyle);

            GUILayout.BeginArea(dockRect);
            GUILayout.BeginVertical();
            GUILayout.Space(4);

            // Header row with close button
            GUILayout.BeginHorizontal();
            GUILayout.Label("INTERACTIVE CONTROLS", _headerStyle);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button("[F1] Hide", _buttonStyle, GUILayout.Width(65), GUILayout.Height(22)))
            {
                showHelpCard = false;
            }
            GUILayout.EndHorizontal();

            GUILayout.Label("Left-drag to Orbit  •  Right-drag to Pan  •  Scroll to Zoom", _labelStyle);
            GUILayout.Space(6);

            // Quick Action Buttons
            DrawActionRow(
                "[D] Sim Mode", simulator != null && simulator.isSimulationActive,
                () => { if (simulator != null) simulator.isSimulationActive = !simulator.isSimulationActive; },
                "[T] FLIR Thermal", satelliteRenderer != null && satelliteRenderer.thermalMode,
                () => { if (satelliteRenderer != null) satelliteRenderer.thermalMode = !satelliteRenderer.thermalMode; }
            );

            DrawActionRow(
                "[F] Fault Indicators", satelliteRenderer != null && satelliteRenderer.faultIndicators,
                () => { if (satelliteRenderer != null) satelliteRenderer.faultIndicators = !satelliteRenderer.faultIndicators; },
                "[E] Exploded View", explodedController != null && explodedController.isExploded,
                () => { if (explodedController != null) explodedController.ToggleExplodedView(); }
            );

            DrawActionRow(
                "[I] Flight Gauges", flightGauges != null && flightGauges.showGauges,
                () => { if (flightGauges != null) flightGauges.showGauges = !flightGauges.showGauges; },
                "[C] 3D Callouts", callouts != null && callouts.showCallouts,
                () => { if (callouts != null) callouts.ToggleCallouts(); }
            );

            DrawActionRow(
                "[P] Cinematic Tour", cinematicDirector != null && cinematicDirector.isCinematicActive,
                () => { if (cinematicDirector != null) cinematicDirector.ToggleCinematicTour(); },
                "[K] Replay Scrub", replayRecorder != null && replayRecorder.IsReplayActive,
                () => { if (replayRecorder != null) replayRecorder.ToggleReplayMode(); }
            );

            DrawActionRow(
                "[M] Spatial Audio", audioManager != null && !audioManager.isMuted,
                () => { if (audioManager != null) audioManager.isMuted = !audioManager.isMuted; },
                "[V] Reset Framing", false,
                () => { if (cameraController != null) cameraController.ResetToHeroView(); }
            );

            GUILayout.Space(8);
            GUILayout.Label("ANOMALY SIMULATION (KEYS 1-5)", _subHeaderStyle);
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("[1] RW-2 Fault", _buttonStyle)) { if (simulator != null) simulator.faultRw2Bearing = !simulator.faultRw2Bearing; }
            if (GUILayout.Button("[3] Eclipse", _buttonStyle)) { if (simulator != null) simulator.faultEclipse = !simulator.faultEclipse; }
            if (GUILayout.Button("[2] StarTracker", _buttonStyle)) { if (simulator != null) simulator.faultStarTracker = !simulator.faultStarTracker; }
            if (GUILayout.Button("[0] Clear", _buttonStyle)) { if (simulator != null) simulator.ClearAllFaults(); }
            GUILayout.EndHorizontal();

            GUILayout.Space(6);
            GUILayout.Label("HINT: You can click the buttons above OR press the shortcut keys directly on your keyboard.", _labelStyle);

            GUILayout.EndVertical();
            GUILayout.EndArea();
        }

        private void DrawCollapsedHelpButton()
        {
            Rect btnRect = new Rect(Screen.width - 150f, Screen.height - 40f, 138f, 28f);
            if (GUI.Button(btnRect, "[F1] Controls Guide", _buttonStyle))
            {
                showHelpCard = true;
            }
        }

        private void DrawActionRow(string label1, bool active1, System.Action action1, string label2, bool active2, System.Action action2)
        {
            GUILayout.BeginHorizontal();
            if (GUILayout.Button(label1, active1 ? _buttonActiveStyle : _buttonStyle, GUILayout.Height(24)))
            {
                action1();
            }
            if (GUILayout.Button(label2, active2 ? _buttonActiveStyle : _buttonStyle, GUILayout.Height(24)))
            {
                action2();
            }
            GUILayout.EndHorizontal();
        }
    }
}
