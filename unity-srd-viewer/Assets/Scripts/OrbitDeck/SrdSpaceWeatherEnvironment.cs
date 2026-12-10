// OrbitDeck SRD Viewer — Space Weather & SAA Radiation Environment Visualizer
//
// Real-time NOAA Space Weather Prediction Center (SWPC) environmental rendering:
//   1. South Atlantic Anomaly (SAA) Zone: Renders the proton radiation flux
//      trap contour over the South Atlantic (10°S–45°S, 70°W–20°E).
//   2. Real-Time Radiation Alert: Detects when the satellite penetrates the SAA
//      belt (isInSaaRegion) or when SEU risk is ELEVATED/CRITICAL.
//   3. Geomagnetic Storm & Auroral Ovals: Modulates polar auroral intensity
//      based on the planetary Kp index (0–9 scale, G1–G5 storm classes).
//   4. Solar Proton Flux Particle Stream: Streams interplanetary solar wind
//      particles (solarWindSpeedKmS) past the spacecraft.
//
// Hotkey: [W] Toggles Space Weather holographic visualization.

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdSpaceWeatherEnvironment : MonoBehaviour
    {
        public bool showSpaceWeather = true;

        [Header("Space Weather Thresholds")]
        public float highKpThreshold = 5.0f; // G1 Minor storm
        public float severeKpThreshold = 7.0f; // G3 Strong storm

        [Header("Colors")]
        public Color saaZoneColor = new Color(0.95f, 0.25f, 0.25f, 0.35f);
        public Color auroraNominalColor = new Color(0.2f, 0.95f, 0.45f, 0.35f);
        public Color auroraStormColor = new Color(0.85f, 0.2f, 0.95f, 0.65f);
        public Color solarWindColor = new Color(0.95f, 0.9f, 0.4f, 0.4f);

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private GameObject _saaZoneGo;
        private GameObject _northAuroraGo;
        private GameObject _southAuroraGo;
        private ParticleSystem _solarWindParticles;

        private Material _saaMaterial;
        private Material _auroraMaterial;

        private bool _isInsideSaa = false;
        private float _currentKp = 2.0f;
        private string _xrayClass = "A";

        public bool IsInsideSaa => _isInsideSaa;
        public float CurrentKp => _currentKp;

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
            BuildSaaContour();
            BuildAuroralOvals();
            BuildSolarWindParticles();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _saaMaterial = new Material(sh);
            _saaMaterial.SetColor("_BaseColor", saaZoneColor);
            _saaMaterial.SetFloat("_Surface", 1f); // Transparent
            _saaMaterial.renderQueue = 3030;

            _auroraMaterial = new Material(sh);
            _auroraMaterial.SetColor("_BaseColor", auroraNominalColor);
            _auroraMaterial.SetFloat("_Surface", 1f);
            _auroraMaterial.renderQueue = 3035;
        }

        private void BuildSaaContour()
        {
            var earthObj = GameObject.Find("Earth_PLACEHOLDER");
            Transform earthTransform = earthObj != null ? earthObj.transform : transform;
            float earthRadius = earthObj != null ? earthObj.transform.localScale.x * 0.5f : 0.6f;

            // SAA geographic center is ~25°S, 35°W
            float saaLatRad = -25f * Mathf.Deg2Rad;
            float saaLonRad = -35f * Mathf.Deg2Rad;

            Vector3 saaPos = new Vector3(
                Mathf.Cos(saaLatRad) * Mathf.Sin(saaLonRad),
                Mathf.Sin(saaLatRad),
                Mathf.Cos(saaLatRad) * Mathf.Cos(saaLonRad)
            ) * (earthRadius * 1.01f);

            _saaZoneGo = new GameObject("SAA_RadiationZone");
            _saaZoneGo.transform.SetParent(earthTransform, false);
            _saaZoneGo.transform.localPosition = saaPos;
            _saaZoneGo.transform.localScale = new Vector3(0.35f, 0.22f, 0.08f);

            // Ellipsoidal proxy for radiation anomaly
            var sphere = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            var col = sphere.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
            // runtime-safe helper instead.
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);

            sphere.transform.SetParent(_saaZoneGo.transform, false);
            sphere.transform.localPosition = Vector3.zero;
            sphere.transform.localScale = Vector3.one;
            sphere.GetComponent<MeshRenderer>().sharedMaterial = _saaMaterial;
        }

        private void BuildAuroralOvals()
        {
            var earthObj = GameObject.Find("Earth_PLACEHOLDER");
            Transform earthTransform = earthObj != null ? earthObj.transform : transform;
            float earthRadius = earthObj != null ? earthObj.transform.localScale.x * 0.5f : 0.6f;

            // North Auroral Oval Ring (centered at North Pole)
            _northAuroraGo = CreateAuroralRing("North_Aurora", earthTransform, new Vector3(0f, earthRadius * 0.94f, 0f), 0.25f);

            // South Auroral Oval Ring (centered at South Pole)
            _southAuroraGo = CreateAuroralRing("South_Aurora", earthTransform, new Vector3(0f, -earthRadius * 0.94f, 0f), 0.25f);
        }

        private GameObject CreateAuroralRing(string name, Transform parent, Vector3 localPos, float radius)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            go.transform.localPosition = localPos;

            var lr = go.AddComponent<LineRenderer>();
            lr.sharedMaterial = _auroraMaterial;
            lr.startWidth = 0.008f;
            lr.endWidth = 0.008f;
            lr.useWorldSpace = false;
            lr.loop = true;

            int segments = 48;
            lr.positionCount = segments;
            for (int i = 0; i < segments; i++)
            {
                float angle = (float)i / segments * 2f * Mathf.PI;
                lr.SetPosition(i, new Vector3(Mathf.Cos(angle) * radius, 0f, Mathf.Sin(angle) * radius));
            }

            return go;
        }

        private void BuildSolarWindParticles()
        {
            var go = new GameObject("SolarWind_Particles");
            go.transform.SetParent(transform, false);
            go.transform.localPosition = new Vector3(0.25f, 0f, 0f); // Stream from Sun direction

            _solarWindParticles = go.AddComponent<ParticleSystem>();
            var main = _solarWindParticles.main;
            main.playOnAwake = true;
            main.loop = true;
            main.startLifetime = 1.5f;
            main.startSpeed = -0.3f; // Flow toward satellite
            main.startSize = 0.004f;
            main.startColor = solarWindColor;
            main.simulationSpace = ParticleSystemSimulationSpace.Local;

            var emission = _solarWindParticles.emission;
            emission.rateOverTime = 25f;

            var shape = _solarWindParticles.shape;
            shape.shapeType = ParticleSystemShapeType.Cone;
            shape.angle = 12f;
            shape.radius = 0.05f;

            var psr = go.GetComponent<ParticleSystemRenderer>();
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");
            var mat = new Material(sh);
            mat.SetColor("_BaseColor", solarWindColor);
            psr.sharedMaterial = mat;
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.W) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.W))
            {
                ToggleSpaceWeather();
            }

            if (!showSpaceWeather) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateEnvironment(s);
        }

        private void UpdateEnvironment(RdwState s)
        {
            if (s != null && s.spaceWeather != null)
            {
                _isInsideSaa = s.spaceWeather.isInSaaRegion;
                _currentKp = s.spaceWeather.kpIndex;
                _xrayClass = s.spaceWeather.solarXrayFlux;
            }
            else
            {
                _isInsideSaa = false;
                _currentKp = 2.0f;
                _xrayClass = "A";
            }

            // Pulse SAA zone if satellite is inside
            if (_saaMaterial != null)
            {
                float pulse = _isInsideSaa ? 0.6f + Mathf.PingPong(Time.time * 6f, 0.4f) : 0.25f;
                Color c = saaZoneColor;
                c.a = pulse;
                _saaMaterial.SetColor("_BaseColor", c);
            }

            // Modulate Auroral Oval glow with Kp Index
            if (_auroraMaterial != null)
            {
                bool isStorm = _currentKp >= highKpThreshold;
                Color targetCol = isStorm ? auroraStormColor : auroraNominalColor;
                float intensity = Mathf.Clamp01(_currentKp / 9.0f);
                targetCol.a = 0.2f + intensity * 0.7f;

                _auroraMaterial.SetColor("_BaseColor", targetCol);
            }

            // Modulate solar wind particle flow
            if (_solarWindParticles != null)
            {
                var emission = _solarWindParticles.emission;
                float rate = 15f + (_currentKp * 10f); // Higher geomagnetic activity -> heavier proton flux
                emission.rateOverTime = rate;
            }
        }

        public void ToggleSpaceWeather()
        {
            showSpaceWeather = !showSpaceWeather;
            if (_saaZoneGo != null) _saaZoneGo.SetActive(showSpaceWeather);
            if (_northAuroraGo != null) _northAuroraGo.SetActive(showSpaceWeather);
            if (_southAuroraGo != null) _southAuroraGo.SetActive(showSpaceWeather);
            if (_solarWindParticles != null) _solarWindParticles.gameObject.SetActive(showSpaceWeather);
            Debug.Log("[SRD-SpaceWeather] Space Weather & SAA: " + (showSpaceWeather ? "ON" : "OFF"));
        }
    }
}
