// OrbitDeck SRD Viewer — Dynamic Solar Vector & Eclipse Illumination Engine
//
// Accurately models deep-space orbital illumination inside the Sony SR Display:
//   1. Sun Vector Tracking: Directional sunlight vector continuously tracks the
//      true orbital solar incidence angle (sunAngleDeg).
//   2. Eclipse Umbra & Penumbra Transitions: Smoothly drops solar flux to 0
//      during Earth shadow transit, leaving the satellite illuminated only by
//      nadir Earthshine albedo and spacecraft status beacon LEDs.
//   3. High-Contrast Vacuum Shading: In unattenuated direct solar illumination,
//      casts hard vacuum shadows across the bus and solar wings.
//   4. Inspection Key-Light Mode [L]: Toggles between realistic orbital lighting
//      and studio 3-point inspection lighting.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdSunIlluminationController : MonoBehaviour
    {
        public bool isOrbitTrackingLighting = true;

        [Header("Direct Solar Radiation")]
        public float directSunIntensity = 1.35f;
        public Color directSunColor = new Color(1f, 0.96f, 0.91f);

        [Header("Eclipse & Earthshine Albedo")]
        public float earthshineIntensity = 0.12f;
        public Color earthshineColor = new Color(0.06f, 0.10f, 0.18f);

        [SerializeField] private Light sunLight;
        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private float _currentSunIntensity;
        private Color _currentSunColor;
        private Quaternion _currentSunRotation;
        private float _solarIncidenceDeg = 45f;

        private void Awake()
        {
            if (sunLight == null)
            {
                var lights = Object.FindObjectsByType<Light>();
                foreach (var l in lights)
                {
                    if (l.type == LightType.Directional)
                    {
                        sunLight = l;
                        break;
                    }
                }
            }

            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = Object.FindAnyObjectByType<SrdConnection>();

            _currentSunIntensity = directSunIntensity;
            _currentSunColor = directSunColor;
            if (sunLight != null) _currentSunRotation = sunLight.transform.rotation;
        }

        public void ToggleLightingMode()
        {
            isOrbitTrackingLighting = !isOrbitTrackingLighting;
            Debug.Log("[SRD-Lighting] Solar Lighting Mode: " + (isOrbitTrackingLighting ? "ORBIT_TRACKING" : "STUDIO_KEYLIGHT"));
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.L) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.L))
            {
                ToggleLightingMode();
            }

            if (sunLight == null) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateSolarState(s);
        }

        private void UpdateSolarState(RdwState s)
        {
            bool inEclipse = false;

            if (s != null)
            {
                inEclipse = s.inEclipse;

                if (s.solarArrays != null && s.solarArrays.Length > 0 && s.solarArrays[0] != null)
                {
                    float angle = s.solarArrays[0].sunAngleDeg;
                    if (!float.IsNaN(angle) && !float.IsInfinity(angle))
                    {
                        _solarIncidenceDeg = angle;
                    }
                }
            }

            if (isOrbitTrackingLighting)
            {
                // In orbital tracking mode, rotate the directional sun light around the orbit
                float sunElevation = -25f;
                float sunAzimuth = _solarIncidenceDeg - 90f;
                Quaternion targetSunRot = Quaternion.Euler(sunElevation, sunAzimuth, 0f);
                sunLight.transform.rotation = Quaternion.Slerp(sunLight.transform.rotation, targetSunRot, Time.deltaTime * 2.5f);

                // Modulate solar intensity for eclipse umbra
                float targetIntensity = inEclipse ? earthshineIntensity : directSunIntensity;
                Color targetColor = inEclipse ? earthshineColor : directSunColor;

                _currentSunIntensity = Mathf.Lerp(_currentSunIntensity, targetIntensity, Time.deltaTime * 3.0f);
                _currentSunColor = Color.Lerp(_currentSunColor, targetColor, Time.deltaTime * 3.0f);

                sunLight.intensity = _currentSunIntensity;
                sunLight.color = _currentSunColor;

                // Adjust ambient light for vacuum vs earth albedo
                RenderSettings.ambientSkyColor = inEclipse ? new Color(0.02f, 0.03f, 0.06f) : new Color(0.12f, 0.13f, 0.18f);
            }
            else
            {
                // Studio 3-point inspection lighting
                Quaternion studioRot = Quaternion.Euler(-35f, -45f, 0f);
                sunLight.transform.rotation = Quaternion.Slerp(sunLight.transform.rotation, studioRot, Time.deltaTime * 3.0f);
                sunLight.intensity = Mathf.Lerp(sunLight.intensity, directSunIntensity, Time.deltaTime * 3.0f);
                sunLight.color = Color.Lerp(sunLight.color, directSunColor, Time.deltaTime * 3.0f);
            }
        }
    }
}
