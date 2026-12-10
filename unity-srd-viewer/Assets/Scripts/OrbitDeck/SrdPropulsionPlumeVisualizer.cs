// OrbitDeck SRD Viewer — Spacecraft Propulsion Plume & Thruster Firing VFX
//
// Renders supersonic RCS/orbit-maintenance thruster plumes on the 4 aft thruster
// nozzles (THRUSTER_1 through THRUSTER_4) on the satellite bus:
//   - Driven in real-time by telemetry:
//       s.propulsion.valveState == "Open" || s.propulsion.thrustN > 0
//   - Manual RCS Burn Trigger [X]: Fires a calibrated 1.5-second test pulse.
//   - Visualizes supersonic expansion gas dynamics, mach diamonds, and
//     volumetric nozzle illumination in true 3D on the Sony SR Display.

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdPropulsionPlumeVisualizer : MonoBehaviour
    {
        public bool showPlumes = true;

        [Header("Plume Particle Settings")]
        public Color plumeCoreColor = new Color(0.4f, 0.85f, 1.0f, 0.95f); // Hot ionized gas
        public Color plumeExhaustColor = new Color(0.15f, 0.45f, 0.95f, 0.35f);
        public float plumeSpeed = 0.8f;
        public float plumeLifetime = 0.25f;

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private class ThrusterNozzle
        {
            public string name;
            public Transform transform;
            public ParticleSystem particles;
        }

        private readonly List<ThrusterNozzle> _nozzles = new List<ThrusterNozzle>();
        private Material _plumeMaterial;
        private bool _isFiring = false;
        private float _manualBurnTimer = 0f;
        private bool _initialized = false;

        public bool IsFiring => _isFiring;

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
            BindThrusters();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _plumeMaterial = new Material(sh);
            _plumeMaterial.SetColor("_BaseColor", plumeCoreColor);
            _plumeMaterial.SetFloat("_Surface", 1f); // Transparent
            _plumeMaterial.renderQueue = 3040;
        }

        private void BindThrusters()
        {
            if (_initialized || satelliteRenderer == null || satelliteRenderer.satelliteRoot == null) return;

            var root = satelliteRenderer.satelliteRoot;

            for (int i = 1; i <= 4; i++)
            {
                string tName = "THRUSTER_" + i;
                var t = FindChildRecursive(root, tName);
                if (t != null)
                {
                    var ps = CreatePlumeParticleSystem(t);
                    _nozzles.Add(new ThrusterNozzle
                    {
                        name = tName,
                        transform = t,
                        particles = ps
                    });
                }
            }

            _initialized = true;
            Debug.Log("[SRD-Propulsion] Bound " + _nozzles.Count + "/4 thruster nozzles for plume VFX.");
        }

        private Transform FindChildRecursive(Transform parent, string name)
        {
            if (parent.name == name) return parent;
            for (int i = 0; i < parent.childCount; i++)
            {
                var found = FindChildRecursive(parent.GetChild(i), name);
                if (found != null) return found;
            }
            return null;
        }

        private ParticleSystem CreatePlumeParticleSystem(Transform parent)
        {
            var go = new GameObject("PlumeVFX");
            go.transform.SetParent(parent, false);
            go.transform.localPosition = Vector3.zero;
            go.transform.localRotation = Quaternion.Euler(0f, 0f, 0f);

            var ps = go.AddComponent<ParticleSystem>();
            var main = ps.main;
            main.playOnAwake = false;
            main.loop = true;
            main.startLifetime = plumeLifetime;
            main.startSpeed = plumeSpeed;
            main.startSize = 0.015f;
            main.startColor = plumeCoreColor;
            main.simulationSpace = ParticleSystemSimulationSpace.Local;

            var emission = ps.emission;
            emission.rateOverTime = 120f;
            emission.enabled = false;

            var shape = ps.shape;
            shape.shapeType = ParticleSystemShapeType.Cone;
            shape.angle = 8f; // Supersonic narrow expansion bell
            shape.radius = 0.005f;

            var psr = go.GetComponent<ParticleSystemRenderer>();
            psr.sharedMaterial = _plumeMaterial;

            return ps;
        }

        public void TriggerManualBurn(float duration = 1.5f)
        {
            _manualBurnTimer = duration;
            // Set the firing intent synchronously so IsFiring is consistent with the
            // request even before the next Update() frame advances the timer.
            // Update() keeps the flag true for the full burn duration and clears it
            // once the timer expires (or when showPlumes is off / telemetry goes idle).
            if (duration > 0f) _isFiring = true;
            Debug.Log("[SRD-Propulsion] Fired Manual RCS Burn (" + duration + "s).");
        }

        private void Update()
        {
            // [X]: Trigger Manual RCS Thruster Burn
            if (Input.GetKeyDown(KeyCode.X) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.X))
            {
                TriggerManualBurn(1.5f);
            }

            if (!_initialized)
            {
                BindThrusters();
                if (!_initialized) return;
            }

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdatePlumes(s);
        }

        private void UpdatePlumes(RdwState s)
        {
            bool telemetryFiring = false;

            if (s != null && s.propulsion != null)
            {
                telemetryFiring = s.propulsion.valveState == "Open" || s.propulsion.thrustN > 0.01f;
            }

            if (_manualBurnTimer > 0f)
            {
                _manualBurnTimer -= Time.deltaTime;
                telemetryFiring = true;
            }

            _isFiring = telemetryFiring && showPlumes;

            foreach (var nozzle in _nozzles)
            {
                if (nozzle.particles == null) continue;

                var emission = nozzle.particles.emission;
                if (_isFiring)
                {
                    if (!emission.enabled)
                    {
                        emission.enabled = true;
                        nozzle.particles.Play();
                    }
                }
                else
                {
                    if (emission.enabled)
                    {
                        emission.enabled = false;
                        nozzle.particles.Stop();
                    }
                }
            }
        }
    }
}
