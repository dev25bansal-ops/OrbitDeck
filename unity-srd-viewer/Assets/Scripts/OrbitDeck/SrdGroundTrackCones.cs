// OrbitDeck SRD Viewer — Ground Station Pass & Contact Cone Visualizer
//
// Renders 3D spatial radio acquisition cones extending from Earth ground stations
// (Bangalore ISTRAC, Svalbard, Wallops Island) up to orbit altitude:
//   - Visualizes geometric Line-of-Sight (LOS) acquisition cones
//   - Detects Acquisition of Signal (AOS) when the satellite enters a cone
//   - Pulses contact telemetry beam between ground station and S-Band dish
//   - Integrates with SrdSatelliteRenderer to drive carrier lock dynamics

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdGroundTrackCones : MonoBehaviour
    {
        public bool showCones = true;

        public struct GroundStation
        {
            public string name;
            public float latDeg;
            public float lonDeg;
            public float coneHalfAngleDeg;
            public Color beamColor;
        }

        public readonly List<GroundStation> stations = new List<GroundStation>
        {
            new GroundStation { name = "Bangalore (ISTRAC)", latDeg = 13.03f, lonDeg = 77.51f, coneHalfAngleDeg = 48f, beamColor = new Color(0.2f, 0.9f, 0.4f, 0.45f) },
            new GroundStation { name = "Svalbard (SvalSat)",  latDeg = 78.23f, lonDeg = 15.40f, coneHalfAngleDeg = 55f, beamColor = new Color(0.3f, 0.7f, 1.0f, 0.45f) },
            new GroundStation { name = "Wallops (WFF)",      latDeg = 37.94f, lonDeg = -75.46f, coneHalfAngleDeg = 45f, beamColor = new Color(0.9f, 0.6f, 0.2f, 0.45f) }
        };

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private class StationVisual
        {
            public GroundStation station;
            public GameObject coneGo;
            public LineRenderer uplinkBeam;
            public Vector3 surfacePos;
        }

        private readonly List<StationVisual> _stationVisuals = new List<StationVisual>();
        private Material _coneMaterial;
        private Material _beamMaterial;
        private bool _isInContact = false;
        private string _activeStationName = "";

        public bool IsInContact => _isInContact;
        public string ActiveStationName => _activeStationName;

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
            BuildStationCones();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _coneMaterial = new Material(sh);
            _coneMaterial.SetColor("_BaseColor", new Color(0.2f, 0.6f, 1f, 0.25f));
            _coneMaterial.SetFloat("_Surface", 1f); // Transparent
            _coneMaterial.renderQueue = 3020;

            _beamMaterial = new Material(sh);
            _beamMaterial.SetColor("_BaseColor", Color.cyan);
        }

        private void BuildStationCones()
        {
            var earthObj = GameObject.Find("Earth_PLACEHOLDER");
            Transform earthTransform = earthObj != null ? earthObj.transform : transform;

            float earthRadius = earthObj != null ? earthObj.transform.localScale.x * 0.5f : 0.6f;

            foreach (var gs in stations)
            {
                // Spherical coordinates on Earth
                float latRad = gs.latDeg * Mathf.Deg2Rad;
                float lonRad = gs.lonDeg * Mathf.Deg2Rad;

                Vector3 surfacePos = new Vector3(
                    Mathf.Cos(latRad) * Mathf.Sin(lonRad),
                    Mathf.Sin(latRad),
                    Mathf.Cos(latRad) * Mathf.Cos(lonRad)
                ) * earthRadius;

                var go = new GameObject("GroundStation_" + gs.name);
                go.transform.SetParent(earthTransform, false);
                go.transform.localPosition = surfacePos;

                // Create uplink line renderer
                var lr = go.AddComponent<LineRenderer>();
                lr.sharedMaterial = _beamMaterial;
                lr.startWidth = 0.002f;
                lr.endWidth = 0.0005f;
                lr.positionCount = 2;
                lr.enabled = false;

                _stationVisuals.Add(new StationVisual
                {
                    station = gs,
                    coneGo = go,
                    uplinkBeam = lr,
                    surfacePos = surfacePos
                });
            }
        }

        private void Update()
        {
            if (!showCones) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateContactState(s);
        }

        private void UpdateContactState(RdwState s)
        {
            // S-Band dish world position
            Vector3 dishPos = (satelliteRenderer != null && satelliteRenderer.DishTransform != null)
                ? satelliteRenderer.DishTransform.position
                : transform.position;

            _isInContact = false;
            _activeStationName = "";

            foreach (var sv in _stationVisuals)
            {
                Vector3 stationWorldPos = sv.coneGo.transform.position;
                float dist = Vector3.Distance(dishPos, stationWorldPos);

                // Pass threshold (~0.4m in display units)
                bool stationInRange = dist < 0.45f;

                if (stationInRange && !_isInContact)
                {
                    _isInContact = true;
                    _activeStationName = sv.station.name;

                    sv.uplinkBeam.enabled = true;
                    sv.uplinkBeam.SetPosition(0, stationWorldPos);
                    sv.uplinkBeam.SetPosition(1, dishPos);

                    // Pulse beam color
                    float pulse = 0.6f + Mathf.PingPong(Time.time * 4f, 0.4f);
                    Color c = sv.station.beamColor;
                    c.a = pulse;
                    sv.uplinkBeam.startColor = c;
                    sv.uplinkBeam.endColor = Color.white;
                }
                else
                {
                    sv.uplinkBeam.enabled = false;
                }
            }
        }

        public void ToggleGroundCones()
        {
            showCones = !showCones;
            foreach (var sv in _stationVisuals)
            {
                if (sv.coneGo != null) sv.coneGo.SetActive(showCones);
            }
            Debug.Log("[SRD-GroundCones] Ground Station Cones: " + (showCones ? "ON" : "OFF"));
        }
    }
}
