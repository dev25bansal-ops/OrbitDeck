// OrbitDeck SRD Viewer — Interactive 3D Digital Twin Inspection Controller
// for Sony Spatial Reality Display (ELF-SR1 / ELF-SR2).
//
// Enables interactive spatial inspection of the satellite twin inside the
// holographic display volume:
//   - [V] / [Tab]       : Toggle View Preset (Whole Satellite <-> Bus Detail)
//   - [T]               : Toggle FLIR False-Color Thermal Mode
//   - [F]               : Toggle Subsystem Fault & Anomaly Annunciators
//   - [H]               : Toggle 3D Holographic HUD Visibility
//   - [R]               : Toggle Orbit Reference Ring & Earth Horizon
//   - [Space]           : Reset manual rotation to neutral telemetry attitude
//   - Mouse Drag / Arrows: Orbit-inspect the satellite from any angle in 3D
//   - [1] - [4]         : Quick subsystem focus (1:ADCS, 2:EPS, 3:Thermal, 4:Comms)

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public enum SrdViewPreset
    {
        WholeSatellite, // Scale ~0.055f: entire 5.5m wingspan fits inside ~30cm volume
        BusDetail       // Scale ~0.16f : zoomed in on bus (~28cm tall) for internal subsystem inspection
    }

    [RequireComponent(typeof(SrdSatelliteRenderer))]
    public class SrdInspectionController : MonoBehaviour
    {
        [Header("View Presets")]
        public SrdViewPreset currentPreset = SrdViewPreset.WholeSatellite;
        public float wholeSatelliteScale = 0.055f;
        public float busDetailScale = 0.16f;
        public float presetTransitionDuration = 0.5f;

        [Header("Optical Centering for Sony SRD Volume")]
        [Tooltip("Center position of the Sony SRD holographic sweet spot (meters).")]
        public Vector3 displayVolumeCenter = new Vector3(0f, 0.08f, 0.065f);

        [Header("Manual Inspection Orbit")]
        public float orbitSensitivity = 120f;
        public float arrowKeySpeed = 90f;
        public bool allowInspectionOrbit = true;

        [Header("Components")]
        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdViewerBootstrap bootstrap;

        private float _targetScale;
        private float _currentScale;
        private float _scaleVelocity;
        private Vector3 _manualEulerAngles;
        private Vector3 _lastMousePos;
        private bool _isDragging;

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (bootstrap == null) bootstrap = Object.FindAnyObjectByType<SrdViewerBootstrap>();

            _targetScale = currentPreset == SrdViewPreset.WholeSatellite ? wholeSatelliteScale : busDetailScale;
            _currentScale = _targetScale;

            if (satelliteRenderer != null)
            {
                satelliteRenderer.worldUnitsPerMeter = _currentScale;
            }

            // Position this rig at the optical focal center of the Sony SR Display
            transform.localPosition = displayVolumeCenter;
        }

        private void Update()
        {
            HandleKeyboardInput();
            HandleMouseOrbit();
            UpdateScaleTransition();
        }

        private void HandleKeyboardInput()
        {
            // [V] or [Tab]: Toggle View Preset
            if (Input.GetKeyDown(KeyCode.V) || Input.GetKeyDown(KeyCode.Tab))
            {
                ToggleViewPreset();
            }

            // [T]: Toggle Thermal FLIR mode
            if (Input.GetKeyDown(KeyCode.T) && satelliteRenderer != null)
            {
                satelliteRenderer.thermalMode = !satelliteRenderer.thermalMode;
                Debug.Log("[SRD-Controller] FLIR Thermal Mode: " + (satelliteRenderer.thermalMode ? "ON" : "OFF"));
            }

            // [F]: Toggle Fault Indicators
            if (Input.GetKeyDown(KeyCode.F) && satelliteRenderer != null)
            {
                satelliteRenderer.faultIndicators = !satelliteRenderer.faultIndicators;
                Debug.Log("[SRD-Controller] Fault Annunciators: " + (satelliteRenderer.faultIndicators ? "ON" : "OFF"));
            }

            // [H]: Toggle 3D HUD
            if (Input.GetKeyDown(KeyCode.H) && bootstrap != null)
            {
                bootstrap.showHud = !bootstrap.showHud;
                Debug.Log("[SRD-Controller] Holographic HUD: " + (bootstrap.showHud ? "ON" : "OFF"));
            }

            // [C]: Toggle 3D Subsystem Callouts
            if (Input.GetKeyDown(KeyCode.C))
            {
                var callouts = GetComponent<SrdSubsystemCallouts>();
                if (callouts != null) callouts.ToggleCallouts();
            }

            // [M]: Toggle Aerospace Audio
            if (Input.GetKeyDown(KeyCode.M))
            {
                var audioMgr = GetComponent<SrdAudioManager>();
                if (audioMgr != null)
                {
                    audioMgr.isMuted = !audioMgr.isMuted;
                    Debug.Log("[SRD-Controller] Spatial Audio: " + (audioMgr.isMuted ? "MUTED" : "ACTIVE"));
                }
            }

            // [E]: Toggle Subsystem Exploded View
            if (Input.GetKeyDown(KeyCode.E))
            {
                var exploded = GetComponent<SrdExplodedViewController>();
                if (exploded != null) exploded.ToggleExplodedView();
            }

            // [L]: Toggle Solar Lighting Tracking
            if (Input.GetKeyDown(KeyCode.L))
            {
                var sunCtrl = GetComponent<SrdSunIlluminationController>();
                if (sunCtrl != null) sunCtrl.ToggleLightingMode();
            }

            // [G]: Toggle Ground Station Cones
            if (Input.GetKeyDown(KeyCode.G))
            {
                var groundCones = GetComponent<SrdGroundTrackCones>();
                if (groundCones != null) groundCones.ToggleGroundCones();
            }

            // [W]: Toggle Space Weather & SAA
            if (Input.GetKeyDown(KeyCode.W))
            {
                var spaceWeather = GetComponent<SrdSpaceWeatherEnvironment>();
                if (spaceWeather != null) spaceWeather.ToggleSpaceWeather();
            }

            // [B]: Toggle Magnetic Torquers & Earth B-Field
            if (Input.GetKeyDown(KeyCode.B))
            {
                var torquers = GetComponent<SrdMagneticTorquerVisualizer>();
                if (torquers != null) torquers.ToggleTorquers();
            }

            // [P]: Toggle Cinematic Presentation Tour
            if (Input.GetKeyDown(KeyCode.P))
            {
                var director = GetComponent<SrdCinematicDirector>();
                if (director != null) director.ToggleCinematicTour();
            }

            // [K]: Toggle Telemetry Replay Mode
            if (Input.GetKeyDown(KeyCode.K))
            {
                var replay = GetComponent<SrdTelemetryReplayRecorder>();
                if (replay != null) replay.ToggleReplayMode();
            }

            // [X]: Trigger RCS Thruster Test Burn
            if (Input.GetKeyDown(KeyCode.X))
            {
                var plumes = GetComponent<SrdPropulsionPlumeVisualizer>();
                if (plumes != null) plumes.TriggerManualBurn(1.5f);
            }

            // [O]: Toggle Constellation Fleet Overview
            if (Input.GetKeyDown(KeyCode.O))
            {
                var fleet = GetComponent<SrdConstellationFleetVisualizer>();
                if (fleet != null) fleet.ToggleConstellationView();
            }

            // [Y]: Toggle Stream Health Badge
            if (Input.GetKeyDown(KeyCode.Y))
            {
                var health = GetComponent<SrdStreamHealthMonitor>();
                if (health != null) health.ToggleHealthBadge();
            }

            // [U]: Toggle 3D Guidance Vectors
            if (Input.GetKeyDown(KeyCode.U))
            {
                var vectors = GetComponent<SrdGuidanceVectors>();
                if (vectors != null) vectors.ToggleGuidanceVectors();
            }

            // [I]: Toggle 3D Flight Gauges
            if (Input.GetKeyDown(KeyCode.I))
            {
                var gauges = GetComponent<SrdFlightGauges>();
                if (gauges != null) gauges.ToggleFlightGauges();
            }

            // Replay owns Space (play/pause) and arrow keys (frame scrub).
            // Don't let inspection controls consume the same inputs while the
            // replay cursor is active. Mouse drag remains available for viewing.
            var replayRecorder = GetComponent<SrdTelemetryReplayRecorder>();
            bool replayOwnsTimelineKeys = replayRecorder != null && replayRecorder.IsReplayActive;

            // [Space]: Reset manual rotation
            if (!replayOwnsTimelineKeys && Input.GetKeyDown(KeyCode.Space))
            {
                _manualEulerAngles = Vector3.zero;
                transform.localRotation = Quaternion.identity;
                Debug.Log("[SRD-Controller] Reset inspection orientation to neutral.");
            }

            // Subsystem Quick-Focus: 1:ADCS, 2:EPS, 3:Thermal, 4:Comms
            if (Input.GetKeyDown(KeyCode.Alpha1))
            {
                SetPreset(SrdViewPreset.BusDetail);
                _manualEulerAngles = new Vector3(15f, -35f, 0f); // Angles into the reaction wheel deck
            }
            else if (Input.GetKeyDown(KeyCode.Alpha2))
            {
                SetPreset(SrdViewPreset.WholeSatellite);
                _manualEulerAngles = new Vector3(30f, 0f, 0f); // Top-down view of solar arrays
            }
            else if (Input.GetKeyDown(KeyCode.Alpha3))
            {
                SetPreset(SrdViewPreset.BusDetail);
                satelliteRenderer.thermalMode = true;
                _manualEulerAngles = new Vector3(0f, 180f, 0f); // Face the radiator panel directly
            }
            else if (Input.GetKeyDown(KeyCode.Alpha4))
            {
                SetPreset(SrdViewPreset.BusDetail);
                _manualEulerAngles = new Vector3(-25f, 45f, 0f); // Focus on S-band dish
            }

            // Arrow keys manual rotation (suppressed while replay owns arrows for scrub)
            if (allowInspectionOrbit && !replayOwnsTimelineKeys)
            {
                float dx = 0f;
                float dy = 0f;
                if (Input.GetKey(KeyCode.LeftArrow) || Input.GetKey(KeyCode.A)) dy -= arrowKeySpeed * Time.deltaTime;
                if (Input.GetKey(KeyCode.RightArrow) || Input.GetKey(KeyCode.D)) dy += arrowKeySpeed * Time.deltaTime;
                if (Input.GetKey(KeyCode.UpArrow) || Input.GetKey(KeyCode.W)) dx -= arrowKeySpeed * Time.deltaTime;
                if (Input.GetKey(KeyCode.DownArrow) || Input.GetKey(KeyCode.S)) dx += arrowKeySpeed * Time.deltaTime;

                if (dx != 0f || dy != 0f)
                {
                    _manualEulerAngles.x = Mathf.Clamp(_manualEulerAngles.x + dx, -80f, 80f);
                    _manualEulerAngles.y = (_manualEulerAngles.y + dy) % 360f;
                    transform.localRotation = Quaternion.Euler(_manualEulerAngles);
                }
            }
        }

        private void HandleMouseOrbit()
        {
            if (!allowInspectionOrbit) return;

            if (Input.GetMouseButtonDown(0))
            {
                _isDragging = true;
                _lastMousePos = Input.mousePosition;
            }
            else if (Input.GetMouseButtonUp(0))
            {
                _isDragging = false;
            }

            if (_isDragging)
            {
                Vector3 delta = Input.mousePosition - _lastMousePos;
                _lastMousePos = Input.mousePosition;

                float yawDelta = delta.x * (orbitSensitivity / Screen.width);
                float pitchDelta = -delta.y * (orbitSensitivity / Screen.height);

                _manualEulerAngles.x = Mathf.Clamp(_manualEulerAngles.x + pitchDelta, -85f, 85f);
                _manualEulerAngles.y = (_manualEulerAngles.y + yawDelta) % 360f;

                transform.localRotation = Quaternion.Euler(_manualEulerAngles);
            }

            // Mouse wheel fine zoom
            float scroll = Input.GetAxis("Mouse ScrollWheel");
            if (Mathf.Abs(scroll) > 0.001f)
            {
                _targetScale = Mathf.Clamp(_targetScale + scroll * 0.05f, 0.02f, 0.35f);
            }
        }

        public void ToggleViewPreset()
        {
            SetPreset(currentPreset == SrdViewPreset.WholeSatellite ? SrdViewPreset.BusDetail : SrdViewPreset.WholeSatellite);
        }

        public void SetPreset(SrdViewPreset preset)
        {
            currentPreset = preset;
            _targetScale = preset == SrdViewPreset.WholeSatellite ? wholeSatelliteScale : busDetailScale;
            Debug.Log("[SRD-Controller] View Preset: " + currentPreset + " (scale=" + _targetScale + ")");
        }

        /// <summary>
        /// Set the rig's manual orientation (Euler DEGREES) and apply it.
        ///
        /// This controller is the SINGLE writer of `transform.localRotation` on
        /// the rig — the mouse-drag orbit, the arrow keys, the [Space] reset
        /// and the cinematic director's continuous pan all go through it.
        /// FIX (2026-10-20): the cinematic director used to call
        /// `transform.Rotate(...)` on the SAME transform, so two components
        /// wrote the rotation every frame: the shot poses were clobbered and
        /// the pan juddered (it accumulated, then snapped back on the next
        /// operator input). Routing every rotation through this one writer
        /// removes the fight.
        /// </summary>
        public void SetManualOrientation(Vector3 eulerDegrees)
        {
            _manualEulerAngles = eulerDegrees;
            transform.localRotation = Quaternion.Euler(_manualEulerAngles);
        }

        /// <summary>
        /// Add a continuous YAW offset (degrees) to the rig's manual
        /// orientation — the cinematic director's "gentle continuous pan".
        /// The offset is folded into the controller's own orientation state, so
        /// it survives (and composes with) operator input instead of being
        /// overwritten by it.
        /// </summary>
        public void AddYawOffset(float degrees)
        {
            if (float.IsNaN(degrees) || float.IsInfinity(degrees)) return;
            _manualEulerAngles.y = (_manualEulerAngles.y + degrees) % 360f;
            transform.localRotation = Quaternion.Euler(_manualEulerAngles);
        }

        private void UpdateScaleTransition()
        {
            if (Mathf.Abs(_currentScale - _targetScale) > 0.0001f)
            {
                _currentScale = Mathf.SmoothDamp(_currentScale, _targetScale, ref _scaleVelocity, presetTransitionDuration);
                if (satelliteRenderer != null)
                {
                    satelliteRenderer.worldUnitsPerMeter = _currentScale;
                    if (satelliteRenderer.satelliteRoot != null && satelliteRenderer.satelliteRoot != transform)
                    {
                        satelliteRenderer.satelliteRoot.localScale = Vector3.one * _currentScale;
                    }
                }
            }
        }
    }
}
