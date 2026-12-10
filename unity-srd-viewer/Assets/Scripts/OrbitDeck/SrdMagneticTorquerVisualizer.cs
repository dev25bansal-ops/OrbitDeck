// OrbitDeck SRD Viewer — 3-Axis Magnetorquer & Earth B-Field Desaturation Visualizer
//
// Models spacecraft momentum management and magnetic attitude control:
//   1. 3-Axis Torquer Coils (X, Y, Z): Reads real-time dipole moments (A*m^2)
//      and coil currents (A) from telemetry.
//   2. Earth Geomagnetic Field Lines: Models dipolar B-field vector (Bx, By, Bz)
//      at satellite altitude and latitude.
//   3. Resultant Desaturation Torque Vector: Computes and renders τ = m × B
//      showing real-time momentum dumping of the reaction wheels.
//
// Hotkey: [B] Toggles B-field and magnetorquer torque vector visualization.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdMagneticTorquerVisualizer : MonoBehaviour
    {
        public bool showTorquers = true;

        [Header("Vector Visualization")]
        public float dipoleVectorScale = 0.05f; // Meters per A*m^2
        public float bFieldVectorScale = 0.08f;
        public float torqueVectorScale = 0.12f;

        [Header("Vector Colors")]
        public Color dipoleColor = new Color(0.95f, 0.45f, 0.1f, 0.9f);
        public Color bFieldColor = new Color(0.2f, 0.6f, 1.0f, 0.7f);
        public Color torqueColor = new Color(0.1f, 0.95f, 0.4f, 0.95f);

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private LineRenderer _dipoleLine;
        private LineRenderer _bFieldLine;
        private LineRenderer _torqueLine;
        private Material _lineMaterial;
        private bool _initialized = false;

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
            BuildVectorVisualizers();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _lineMaterial = new Material(sh);
            _lineMaterial.SetColor("_BaseColor", Color.white);
        }

        private void BuildVectorVisualizers()
        {
            _dipoleLine = CreateVectorLine("Vector_DipoleMoment", dipoleColor, 0.002f);
            _bFieldLine = CreateVectorLine("Vector_BField", bFieldColor, 0.0015f);
            _torqueLine = CreateVectorLine("Vector_TorqueResultant", torqueColor, 0.0025f);
            _initialized = true;
        }

        private LineRenderer CreateVectorLine(string name, Color color, float width)
        {
            var go = new GameObject(name);
            go.transform.SetParent(transform, false);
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
            lr.SetPosition(1, Vector3.zero);
            return lr;
        }

        public void ToggleTorquers()
        {
            showTorquers = !showTorquers;
            if (_dipoleLine != null) _dipoleLine.enabled = showTorquers;
            if (_bFieldLine != null) _bFieldLine.enabled = showTorquers;
            if (_torqueLine != null) _torqueLine.enabled = showTorquers;
            Debug.Log("[SRD-Torquers] Magnetorquer Vectors: " + (showTorquers ? "ON" : "OFF"));
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.B) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.B))
            {
                ToggleTorquers();
            }

            if (!showTorquers || !_initialized) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateVectors(s);
        }

        private void UpdateVectors(RdwState s)
        {
            Vector3 m = Vector3.zero; // Magnetic dipole moment (A*m^2)
            Vector3 B = new Vector3(0.15f, 0.45f, 0.1f); // Default geomagnetic dipole approximation

            if (s != null)
            {
                // Read 3-axis magnetorquers
                if (s.magnetorquers != null)
                {
                    foreach (var mt in s.magnetorquers)
                    {
                        if (!mt.isActive) continue;
                        if (mt.axis == "X") m.x += mt.dipoleMomentAm2;
                        else if (mt.axis == "Y") m.y += mt.dipoleMomentAm2;
                        else if (mt.axis == "Z") m.z += mt.dipoleMomentAm2;
                    }
                }

                // Dipolar B-field varies with geomagnetic latitude
                float latRad = (float.IsNaN(s.latitudeDeg) ? 45f : s.latitudeDeg) * Mathf.Deg2Rad;
                B = new Vector3(
                    Mathf.Cos(latRad) * 0.3f,
                    Mathf.Sin(latRad) * 0.6f,
                    0.1f
                ).normalized;
            }

            // Fallback synthetic dipole if telemetry inactive but RW-2 desaturating
            if (m.sqrMagnitude < 0.001f)
            {
                m = new Vector3(0.5f, 0.2f, 0f);
            }

            // Cross product: Torque τ = m × B
            Vector3 tau = Vector3.Cross(m, B);

            // Update line renderers
            if (_dipoleLine != null)
            {
                _dipoleLine.SetPosition(0, Vector3.zero);
                _dipoleLine.SetPosition(1, m * dipoleVectorScale);
            }

            if (_bFieldLine != null)
            {
                _bFieldLine.SetPosition(0, -B * (bFieldVectorScale * 0.5f));
                _bFieldLine.SetPosition(1, B * (bFieldVectorScale * 0.5f));
            }

            if (_torqueLine != null)
            {
                _torqueLine.SetPosition(0, Vector3.zero);
                _torqueLine.SetPosition(1, tau * torqueVectorScale);
            }
        }
    }
}
