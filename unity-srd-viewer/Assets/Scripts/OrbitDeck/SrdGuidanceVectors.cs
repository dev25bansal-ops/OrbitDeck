// OrbitDeck SRD Viewer — 3D Holographic Guidance Vectors & Spacecraft Body Axes
//
// Renders aerospace attitude & orbital guidance references inside the Sony SR Display:
//   1. Spacecraft Body Axes (mounted to satellite bus):
//      - +X (Roll axis, Red 0xef4444): along satellite longitudinal flight axis
//      - +Y (Pitch axis, Green 0x10b981): along solar array hinge rotation axis
//      - +Z (Yaw axis, Blue 0x3b82f6): along optical payload nadir boresight
//   2. Orbital Guidance Vector Trio:
//      - Sun Vector (Amber 0xfbbf24): true solar line-of-sight vector
//      - Nadir Vector (Sky Blue 0x38bdf8): sub-satellite nadir pointing vector to Earth
//      - Velocity Vector (Green 0x22c55e): orbital velocity flight path, scaled by speed
//
// Hotkey: [U] Toggles 3D Guidance Vectors on/off.

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdGuidanceVectors : MonoBehaviour
    {
        public bool showVectors = true;

        [Header("Vector Scales (Display Space)")]
        public float axisLength = 0.045f;
        public float sunVectorLength = 0.085f;
        public float nadirVectorLength = 0.075f;
        public float velocityVectorLength = 0.065f;
        public float lineWidth = 0.0018f;

        [Header("Colors (Tuning Parity)")]
        public Color colorXAxis = new Color(0.937f, 0.267f, 0.267f); // 0xef4444 (Roll)
        public Color colorYAxis = new Color(0.063f, 0.725f, 0.506f); // 0x10b981 (Pitch)
        public Color colorZAxis = new Color(0.231f, 0.510f, 0.965f); // 0x3b82f6 (Yaw)
        public Color colorSunVector = new Color(0.984f, 0.749f, 0.141f); // 0xfbbf24 (Amber)
        public Color colorNadirVector = new Color(0.220f, 0.741f, 0.973f); // 0x38bdf8 (Sky)
        public Color colorVelVector = new Color(0.133f, 0.773f, 0.369f); // 0x22c55e (Green)

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private GameObject _vectorsRoot;
        private LineRenderer _lineX, _lineY, _lineZ;
        private LineRenderer _lineSun, _lineNadir, _lineVel;
        private Material _lineMaterial;
        private bool _built = false;

        public bool IsShowingVectors => showVectors;

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = UnityEngine.Object.FindAnyObjectByType<SrdConnection>();
        }

        private void Start()
        {
            EnsureMaterials();
            BuildVectors();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _lineMaterial = new Material(sh);
            _lineMaterial.SetColor("_BaseColor", Color.white);
        }

        private void BuildVectors()
        {
            if (_built) return;

            Transform anchor = (satelliteRenderer != null && satelliteRenderer.BusTransform != null)
                ? satelliteRenderer.BusTransform
                : transform;

            _vectorsRoot = new GameObject("Guidance_Vectors");
            _vectorsRoot.transform.SetParent(anchor, false);
            _vectorsRoot.transform.localPosition = Vector3.zero;

            // 1. Body Axes (always attached to bus body frame)
            _lineX = CreateVectorLine("Axis_+X_Roll", colorXAxis, lineWidth, new Vector3(axisLength, 0f, 0f));
            _lineY = CreateVectorLine("Axis_+Y_Pitch", colorYAxis, lineWidth, new Vector3(0f, axisLength, 0f));
            _lineZ = CreateVectorLine("Axis_+Z_Yaw", colorZAxis, lineWidth, new Vector3(0f, 0f, axisLength));

            // 2. Guidance Vector Trio
            _lineSun = CreateVectorLine("Vector_Sun", colorSunVector, lineWidth * 1.3f, Vector3.right * sunVectorLength);
            _lineNadir = CreateVectorLine("Vector_Nadir", colorNadirVector, lineWidth * 1.3f, Vector3.down * nadirVectorLength);
            _lineVel = CreateVectorLine("Vector_Velocity", colorVelVector, lineWidth * 1.3f, Vector3.forward * velocityVectorLength);

            _vectorsRoot.SetActive(showVectors);
            _built = true;
        }

        private LineRenderer CreateVectorLine(string name, Color color, float width, Vector3 endPos)
        {
            var go = new GameObject(name);
            go.transform.SetParent(_vectorsRoot.transform, false);
            go.transform.localPosition = Vector3.zero;

            var lr = go.AddComponent<LineRenderer>();
            lr.sharedMaterial = _lineMaterial;
            lr.startColor = color;
            lr.endColor = color;
            lr.startWidth = width;
            lr.endWidth = width * 0.4f;
            lr.useWorldSpace = false;
            lr.positionCount = 2;
            lr.SetPosition(0, Vector3.zero);
            lr.SetPosition(1, endPos);
            return lr;
        }

        public void ToggleGuidanceVectors()
        {
            showVectors = !showVectors;
            if (_vectorsRoot != null) _vectorsRoot.SetActive(showVectors);
            Debug.Log("[SRD-Guidance] 3D Guidance Vectors: " + (showVectors ? "ON" : "OFF"));
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.U) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.U))
            {
                ToggleGuidanceVectors();
            }

            if (!showVectors || !_built) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateGuidanceDirections(s);
        }

        private void UpdateGuidanceDirections(RdwState s)
        {
            Transform bus = (satelliteRenderer != null && satelliteRenderer.BusTransform != null)
                ? satelliteRenderer.BusTransform
                : transform;

            Quaternion busRot = bus.rotation;
            Quaternion busInv = Quaternion.Inverse(busRot);

            // 1. Sun Vector (in bus local frame)
            float sunAngle = (s != null && s.solarArrays != null && s.solarArrays.Length > 0 && s.solarArrays[0] != null)
                ? s.solarArrays[0].sunAngleDeg
                : 45f;
            if (float.IsNaN(sunAngle) || float.IsInfinity(sunAngle)) sunAngle = 45f;

            // In world space, Sun is roughly along the solar incidence angle
            float sunRad = sunAngle * Mathf.Deg2Rad;
            Vector3 sunWorldDir = new Vector3(Mathf.Cos(sunRad), 0.35f, Mathf.Sin(sunRad)).normalized;
            Vector3 sunLocalDir = busInv * sunWorldDir;

            if (_lineSun != null)
            {
                _lineSun.SetPosition(1, sunLocalDir * sunVectorLength);
            }

            // 2. Nadir Vector (points toward Earth center in world space: Vector3.down)
            Vector3 nadirWorldDir = Vector3.down;
            Vector3 nadirLocalDir = busInv * nadirWorldDir;

            if (_lineNadir != null)
            {
                _lineNadir.SetPosition(1, nadirLocalDir * nadirVectorLength);
            }

            // 3. Velocity Vector (along flight path, scaled by speed ratio v / 7.59)
            float speed = (s != null && !float.IsNaN(s.velocityKmS) && !float.IsInfinity(s.velocityKmS))
                ? s.velocityKmS
                : 7.59f;
            float vScale = Mathf.Clamp(speed / 7.59f, 0.5f, 1.5f);

            // Flight vector in world space: perpendicular to nadir and orbit normal
            Vector3 velWorldDir = Vector3.forward;
            Vector3 velLocalDir = busInv * velWorldDir;

            if (_lineVel != null)
            {
                _lineVel.SetPosition(1, velLocalDir * (velocityVectorLength * vScale));
            }
        }
    }
}
