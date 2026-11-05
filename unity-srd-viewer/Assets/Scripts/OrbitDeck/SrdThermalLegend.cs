// OrbitDeck SRD Viewer — 3D Volumetric Thermal FLIR Color Legend & Calibration Bar
//
// Automatically renders a floating 3D thermal scale inside the Sony SR Display
// when FLIR Thermal Mode [T] is active:
//   - Color gradient matching the 6-stop SrdFlirPalette ramp:
//       -20°C (Indigo) -> 0°C (Cyan) -> 25°C (Green) -> 45°C (Amber) -> 70°C (Red) -> 85°C+ (White-Hot)
//   - Live peak-temperature marker arrow tracking the hottest spacecraft component
//   - Floating temperature ticks: -20°C, 0°C, +25°C, +50°C, +80°C

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdThermalLegend : MonoBehaviour
    {
        public bool showLegend = true;

        [Header("Positioning in Display Volume")]
        public Vector3 legendPosition = new Vector3(0.13f, 0.08f, 0.065f);
        public float legendHeight = 0.08f;
        public float legendWidth = 0.006f;

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private GameObject _legendRoot;
        private Transform _peakMarker;
        private TextMesh _peakTempText;
        private Material _unlitWhite;
        private Material _gradientMaterial;
        private Texture2D _rampTexture;
        private bool _built = false;

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = Object.FindAnyObjectByType<SrdConnection>();
        }

        private void Start()
        {
            EnsureMaterials();
            BuildLegend();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _unlitWhite = new Material(sh);
            _unlitWhite.SetColor("_BaseColor", Color.white);

            // 6-stop FLIR ramp texture
            _rampTexture = new Texture2D(1, 64, TextureFormat.RGBA32, false);
            _rampTexture.wrapMode = TextureWrapMode.Clamp;
            for (int i = 0; i < 64; i++)
            {
                float t = (float)i / 63f;
                float tempC = Mathf.Lerp(-20f, 90f, t);
                Color c = SrdFlirPalette.ForTemperature(tempC);
                _rampTexture.SetPixel(0, i, c);
            }
            _rampTexture.Apply();

            _gradientMaterial = new Material(sh);
            _gradientMaterial.SetTexture("_BaseMap", _rampTexture);
            _gradientMaterial.SetColor("_BaseColor", Color.white);
        }

        private void BuildLegend()
        {
            if (_built) return;

            _legendRoot = new GameObject("FLIR_ThermalLegend");
            _legendRoot.transform.SetParent(transform, false);
            _legendRoot.transform.localPosition = legendPosition;

            // 1. Vertical Gradient Bar
            var bar = GameObject.CreatePrimitive(PrimitiveType.Quad);
            bar.name = "GradientBar";
            bar.transform.SetParent(_legendRoot.transform, false);
            bar.transform.localPosition = Vector3.zero;
            bar.transform.localScale = new Vector3(legendWidth, legendHeight, 1f);
            var col = bar.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
            // runtime-safe helper instead.
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);
            bar.GetComponent<MeshRenderer>().sharedMaterial = _gradientMaterial;

            // 2. Temperature tick labels
            CreateTickLabel(_legendRoot.transform, -0.04f, "-20°C");
            CreateTickLabel(_legendRoot.transform, -0.024f, "0°C");
            CreateTickLabel(_legendRoot.transform, -0.005f, "+25°C");
            CreateTickLabel(_legendRoot.transform, 0.015f, "+50°C");
            CreateTickLabel(_legendRoot.transform, 0.038f, "+80°C");

            // 3. Peak temperature marker
            var markerGo = new GameObject("PeakMarker");
            markerGo.transform.SetParent(_legendRoot.transform, false);
            _peakMarker = markerGo.transform;

            var markerTextGo = new GameObject("Text");
            markerTextGo.transform.SetParent(_peakMarker, false);
            markerTextGo.transform.localPosition = new Vector3(-0.012f, 0f, 0f);

            _peakTempText = markerTextGo.AddComponent<TextMesh>();
            _peakTempText.fontSize = 18;
            _peakTempText.characterSize = 0.0005f;
            _peakTempText.anchor = TextAnchor.MiddleRight;
            _peakTempText.color = Color.yellow;
            _peakTempText.text = "MAX: 24.5°C";
            markerTextGo.GetComponent<MeshRenderer>().sharedMaterial = _unlitWhite;

            _built = true;
        }

        private void CreateTickLabel(Transform parent, float yOffset, string text)
        {
            var go = new GameObject("Tick_" + text);
            go.transform.SetParent(parent, false);
            go.transform.localPosition = new Vector3(0.012f, yOffset, 0f);

            var tm = go.AddComponent<TextMesh>();
            tm.fontSize = 16;
            tm.characterSize = 0.00045f;
            tm.anchor = TextAnchor.MiddleLeft;
            tm.color = new Color(0.85f, 0.85f, 0.85f, 0.9f);
            tm.text = text;
            go.GetComponent<MeshRenderer>().sharedMaterial = _unlitWhite;
        }

        private void Update()
        {
            if (!_built) return;

            // Show legend only when FLIR thermal mode is active
            bool shouldShow = showLegend && satelliteRenderer != null && satelliteRenderer.thermalMode;
            if (_legendRoot.activeSelf != shouldShow)
            {
                _legendRoot.SetActive(shouldShow);
            }

            if (!shouldShow) return;

            // Find peak thermal node temperature
            float maxTemp = -20f;
            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            if (s != null && s.thermalNodes != null)
            {
                foreach (var tn in s.thermalNodes)
                {
                    if (tn != null && !float.IsNaN(tn.temperatureC) && tn.temperatureC > maxTemp)
                    {
                        maxTemp = tn.temperatureC;
                    }
                }
            }
            else
            {
                maxTemp = 24.5f;
            }

            // Position pointer along the -20°C to +90°C scale
            float normalizedY = Mathf.InverseLerp(-20f, 90f, maxTemp);
            float yPos = Mathf.Lerp(-legendHeight * 0.5f, legendHeight * 0.5f, normalizedY);

            if (_peakMarker != null)
            {
                _peakMarker.localPosition = new Vector3(0f, yPos, 0f);
            }

            if (_peakTempText != null)
            {
                _peakTempText.text = string.Format("PEAK: {0:0.0}°C", maxTemp);
                _peakTempText.color = maxTemp > 55f ? Color.red : (maxTemp > 35f ? Color.yellow : Color.cyan);
            }
        }

        private void OnDestroy()
        {
            if (_rampTexture != null) Destroy(_rampTexture);
            if (_gradientMaterial != null) Destroy(_gradientMaterial);
            if (_unlitWhite != null) Destroy(_unlitWhite);
        }
    }
}
