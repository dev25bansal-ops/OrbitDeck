// OrbitDeck SRD Viewer — 3D Holographic EPS & Propulsion Flight Gauges
//
// Renders real-time aerospace flight instrumentation inside the left perimeter
// of the Sony Spatial Reality Display volume:
//   1. EPS Battery Power Gauge:
//      - State of Charge (SoC %): dynamic fill bar (Green >70% / Amber 40-70% / Red <40%)
//      - Power Flow: Charging (+W) vs Discharging (-W) in umbra eclipse
//      - Bus Voltage: e.g. "28.2 V"
//   2. Propulsion Margin Gauge:
//      - Propellant Mass: e.g. "0.85 kg / 1.20 kg"
//      - Tank Pressure: e.g. "18.4 Bar" (Warns below 8.0 Bar)
//   3. RF Telemetry Link Gauge:
//      - SNR: e.g. "18.4 dB" (Carrier Lock indicator)
//
// Positioned at display volume left perimeter (-0.13m, 0.08m, 0.065m),
// perfectly balancing the Thermal Legend on the right perimeter (+0.13m).
//
// Hotkey: [I] Toggles 3D Holographic Flight Gauges on/off.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdFlightGauges : MonoBehaviour
    {
        public bool showGauges = true;

        [Header("Positioning in Display Volume")]
        public Vector3 gaugePosition = new Vector3(-0.13f, 0.08f, 0.065f);
        public float gaugeWidth = 0.008f;
        public float gaugeHeight = 0.07f;

        [Header("Gauges Colors")]
        public Color socHighColor = new Color(0.133f, 0.773f, 0.369f, 0.95f); // 0x22c55e
        public Color socMedColor = new Color(0.961f, 0.620f, 0.043f, 0.95f);  // 0xf59e0b
        public Color socLowColor = new Color(0.937f, 0.267f, 0.267f, 0.95f);  // 0xef4444

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private GameObject _gaugeRoot;
        private Transform _socFillBar;
        private TextMesh _socLabel;
        private TextMesh _powerLabel;
        private TextMesh _propLabel;
        private TextMesh _rfLabel;

        private Material _unlitWhite;
        private Material _socFillMaterial;
        private Material _gaugeBgMaterial;
        private bool _built = false;

        public bool IsShowingGauges => showGauges;

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = UnityEngine.Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = UnityEngine.Object.FindAnyObjectByType<SrdConnection>();
        }

        private void Start()
        {
            EnsureMaterials();
            BuildGauges();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _unlitWhite = new Material(sh);
            _unlitWhite.SetColor("_BaseColor", Color.white);

            _socFillMaterial = new Material(sh);
            _socFillMaterial.SetColor("_BaseColor", socHighColor);

            _gaugeBgMaterial = new Material(sh);
            _gaugeBgMaterial.SetColor("_BaseColor", new Color(0.08f, 0.12f, 0.2f, 0.65f));
            _gaugeBgMaterial.SetFloat("_Surface", 1f);
            _gaugeBgMaterial.renderQueue = 3020;
        }

        private void BuildGauges()
        {
            if (_built) return;

            _gaugeRoot = new GameObject("FlightGauges_Instrumentation");
            _gaugeRoot.transform.SetParent(transform, false);
            _gaugeRoot.transform.localPosition = gaugePosition;

            // 1. Battery SoC Background Track
            var track = GameObject.CreatePrimitive(PrimitiveType.Quad);
            track.name = "SoC_Track";
            track.transform.SetParent(_gaugeRoot.transform, false);
            track.transform.localPosition = Vector3.zero;
            track.transform.localScale = new Vector3(gaugeWidth, gaugeHeight, 1f);
            var col = track.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
            // runtime-safe helper instead.
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);
            track.GetComponent<MeshRenderer>().sharedMaterial = _gaugeBgMaterial;

            // 2. Battery SoC Dynamic Fill Bar
            var fill = GameObject.CreatePrimitive(PrimitiveType.Quad);
            fill.name = "SoC_Fill";
            fill.transform.SetParent(_gaugeRoot.transform, false);
            fill.transform.localPosition = Vector3.zero;
            fill.transform.localScale = new Vector3(gaugeWidth * 0.85f, gaugeHeight, 1f);
            var col2 = fill.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
            // runtime-safe helper instead.
            if (col2 != null) SrdObjectUtility.DestroyRuntimeObject(col2);
            fill.GetComponent<MeshRenderer>().sharedMaterial = _socFillMaterial;
            _socFillBar = fill.transform;

            // 3. Labels
            _socLabel = CreateLabel("Label_SoC", new Vector3(0.012f, 0.035f, 0f), "BAT: 98% (28.2V)", TextAnchor.MiddleLeft);
            _powerLabel = CreateLabel("Label_Power", new Vector3(0.012f, 0.015f, 0f), "+285W CHARGE", TextAnchor.MiddleLeft);
            _propLabel = CreateLabel("Label_Prop", new Vector3(0.012f, -0.010f, 0f), "PROP: 0.85kg (18Bar)", TextAnchor.MiddleLeft);
            _rfLabel = CreateLabel("Label_RF", new Vector3(0.012f, -0.030f, 0f), "LINK: 18.4dB (LOCKED)", TextAnchor.MiddleLeft);

            _gaugeRoot.SetActive(showGauges);
            _built = true;
        }

        private TextMesh CreateLabel(string name, Vector3 pos, string text, TextAnchor anchor)
        {
            var go = new GameObject(name);
            go.transform.SetParent(_gaugeRoot.transform, false);
            go.transform.localPosition = pos;

            var tm = go.AddComponent<TextMesh>();
            tm.fontSize = 15;
            tm.characterSize = 0.00045f;
            tm.anchor = anchor;
            tm.color = Color.white;
            tm.text = text;
            go.GetComponent<MeshRenderer>().sharedMaterial = _unlitWhite;
            return tm;
        }

        public void ToggleFlightGauges()
        {
            showGauges = !showGauges;
            if (_gaugeRoot != null) _gaugeRoot.SetActive(showGauges);
            Debug.Log("[SRD-Gauges] Flight Gauges Instrumentation: " + (showGauges ? "ON" : "OFF"));
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.I) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.I))
            {
                ToggleFlightGauges();
            }

            if (!showGauges || !_built) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateGaugeReadouts(s);
        }

        private void UpdateGaugeReadouts(RdwState s)
        {
            // Default nominal readings
            float soc = 98.0f;
            float busVoltage = 28.2f;
            float netPower = 145.0f;
            bool inEclipse = false;
            float propMass = 0.85f;
            float tankPressure = 18.4f;
            float snr = 18.4f;
            bool carrierLock = true;

            if (s != null)
            {
                inEclipse = s.inEclipse;

                if (s.battery != null)
                {
                    if (!float.IsNaN(s.battery.stateOfChargePct)) soc = Mathf.Clamp(s.battery.stateOfChargePct, 0f, 100f);
                    if (!float.IsNaN(s.battery.busVoltageV)) busVoltage = s.battery.busVoltageV;
                    if (!float.IsNaN(s.battery.netPowerWatts)) netPower = s.battery.netPowerWatts;
                }

                if (s.propulsion != null)
                {
                    if (!float.IsNaN(s.propulsion.propellantMassKg)) propMass = s.propulsion.propellantMassKg;
                    if (!float.IsNaN(s.propulsion.tankPressureBar)) tankPressure = s.propulsion.tankPressureBar;
                }

                if (s.rf != null)
                {
                    if (!float.IsNaN(s.rf.snrDb)) snr = s.rf.snrDb;
                    carrierLock = s.rf.carrierLock;
                }
            }

            // 1. Update SoC fill bar scale and position
            float fillRatio = soc / 100f;
            float currentBarHeight = gaugeHeight * fillRatio;
            float yOffset = (currentBarHeight - gaugeHeight) * 0.5f;

            if (_socFillBar != null)
            {
                _socFillBar.localScale = new Vector3(gaugeWidth * 0.85f, currentBarHeight, 1f);
                _socFillBar.localPosition = new Vector3(0f, yOffset, 0f);
            }

            // 2. Color code by battery health threshold
            Color socColor = soc >= 70f ? socHighColor : (soc >= 40f ? socMedColor : socLowColor);
            if (_socFillMaterial != null)
            {
                _socFillMaterial.SetColor("_BaseColor", socColor);
            }

            // 3. Update Text Readouts
            if (_socLabel != null)
            {
                _socLabel.text = string.Format("BAT: {0:0}% ({1:0.0}V)", soc, busVoltage);
                _socLabel.color = socColor;
            }

            if (_powerLabel != null)
            {
                if (inEclipse || netPower < 0f)
                {
                    _powerLabel.text = string.Format("{0:0}W DRAIN (ECLIPSE)", netPower);
                    _powerLabel.color = socMedColor;
                }
                else
                {
                    _powerLabel.text = string.Format("+{0:0}W EPS NET", netPower);
                    _powerLabel.color = socHighColor;
                }
            }

            if (_propLabel != null)
            {
                _propLabel.text = string.Format("PROP: {0:0.00}kg ({1:0}Bar)", propMass, tankPressure);
                _propLabel.color = tankPressure < 8.0f ? socLowColor : Color.white;
            }

            if (_rfLabel != null)
            {
                _rfLabel.text = carrierLock ? string.Format("S-BAND: {0:0.0}dB (LOCKED)", snr) : "S-BAND: CARRIER UNLOCKED";
                _rfLabel.color = carrierLock ? socHighColor : socMedColor;
            }
        }
    }
}
