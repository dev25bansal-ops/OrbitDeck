// OrbitDeck SRD Viewer — 3D Holographic Subsystem Callouts
//
// Renders floating 3D spatial annotations anchored to individual satellite
// components inside the Sony Spatial Reality Display volume:
//   - Reaction Wheel 2: RPM, Temp, and Bearing Fault status
//   - Star Tracker 1: Optical Lock state
//   - Solar Array: Gimbal Sun Angle & EPS generation
//   - S-Band Dish: RF Carrier link state & tracking sway
//   - Radiator Panel: Thermal rejection temperature
//
// Toggleable at runtime with key [C] or via SrdInspectionController.

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdSubsystemCallouts : MonoBehaviour
    {
        public bool showCallouts = true;

        [Header("Leader Lines")]
        public float lineThickness = 0.0015f;
        public Color nominalColor = new Color(0.2f, 0.8f, 1f, 0.85f);
        public Color warningColor = new Color(0.96f, 0.62f, 0.04f, 0.95f);
        public Color criticalColor = new Color(0.94f, 0.27f, 0.27f, 0.95f);

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private class SubsystemCallout
        {
            public string name;
            public Transform anchor;
            public Vector3 localOffset;
            public GameObject rootGo;
            public TextMesh textMesh;
            public LineRenderer lineRenderer;
        }

        private readonly List<SubsystemCallout> _callouts = new List<SubsystemCallout>();
        private Material _unlitWhite;
        private Material _lineMaterial;
        private bool _built;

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
            BuildCallouts();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _unlitWhite = new Material(sh);
            _unlitWhite.SetColor("_BaseColor", Color.white);
            _unlitWhite.SetColor("_Color", Color.white);

            _lineMaterial = new Material(sh);
            _lineMaterial.SetColor("_BaseColor", nominalColor);
            _lineMaterial.SetColor("_Color", nominalColor);
        }

        public void ToggleCallouts()
        {
            showCallouts = !showCallouts;
            foreach (var c in _callouts)
            {
                if (c.rootGo != null) c.rootGo.SetActive(showCallouts);
            }
            Debug.Log("[SRD-Callouts] 3D Subsystem Callouts: " + (showCallouts ? "ON" : "OFF"));
        }

        private void BuildCallouts()
        {
            if (_built || satelliteRenderer == null) return;

            // 1. RW-2 Bearing Callout
            CreateCallout("Callout_RW2", satelliteRenderer.GetWheelTransform(2), new Vector3(0.04f, 0.03f, -0.02f));

            // 2. Star Tracker 1 Callout
            CreateCallout("Callout_ST1", satelliteRenderer.GetTrackerTransform(1), new Vector3(-0.04f, 0.03f, 0.03f));

            // 3. Solar Array Port Callout
            CreateCallout("Callout_Solar", satelliteRenderer.SolarPortTransform, new Vector3(-0.08f, 0.04f, 0f));

            // 4. S-Band Dish Callout
            CreateCallout("Callout_Dish", satelliteRenderer.DishTransform, new Vector3(0.04f, -0.03f, -0.03f));

            // 5. Radiator Callout
            CreateCallout("Callout_Radiator", satelliteRenderer.RadiatorTransform, new Vector3(0f, 0.04f, -0.04f));

            _built = true;
        }

        private void CreateCallout(string id, Transform anchor, Vector3 localOffset)
        {
            if (anchor == null) return;

            var go = new GameObject(id);
            go.transform.SetParent(anchor, false);

            var labelGo = new GameObject("Label");
            labelGo.transform.SetParent(go.transform, false);
            labelGo.transform.localPosition = localOffset;

            var tm = labelGo.AddComponent<TextMesh>();
            tm.fontSize = 20;
            tm.characterSize = 0.0006f;
            tm.anchor = TextAnchor.MiddleCenter;
            tm.color = nominalColor;
            tm.text = id;
            var mr = labelGo.GetComponent<MeshRenderer>();
            mr.sharedMaterial = _unlitWhite;

            var lr = go.AddComponent<LineRenderer>();
            lr.sharedMaterial = _lineMaterial;
            lr.startWidth = lineThickness;
            lr.endWidth = lineThickness * 0.5f;
            lr.useWorldSpace = false;
            lr.positionCount = 2;
            lr.SetPosition(0, Vector3.zero);
            lr.SetPosition(1, localOffset);

            _callouts.Add(new SubsystemCallout
            {
                name = id,
                anchor = anchor,
                localOffset = localOffset,
                rootGo = go,
                textMesh = tm,
                lineRenderer = lr
            });
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.C) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.C))
            {
                ToggleCallouts();
            }

            if (!showCallouts || !_built) return;

            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            UpdateCalloutContent(s);
        }

        private void UpdateCalloutContent(RdwState s)
        {
            if (s == null) return;

            foreach (var c in _callouts)
            {
                if (c.textMesh == null) continue;

                if (c.name == "Callout_RW2")
                {
                    var rw2 = s.Wheel(2);
                    if (rw2 != null)
                    {
                        bool isCrit = rw2.status == "critical";
                        bool isWarn = rw2.status == "warning";

                        c.textMesh.color = isCrit ? criticalColor : (isWarn ? warningColor : nominalColor);
                        if (isCrit)
                        {
                            c.textMesh.text = string.Format("▲ RW-2 FRICTION FAULT\n{0:0} RPM | {1:0.0}A", rw2.speedRpm, rw2.currentDrawAmps);
                        }
                        else if (isWarn)
                        {
                            c.textMesh.text = string.Format("! RW-2 WARNING\n{0:0} RPM", rw2.speedRpm);
                        }
                        else
                        {
                            c.textMesh.text = string.Format("RW-2: {0:0} RPM", rw2.speedRpm);
                        }
                    }
                }
                else if (c.name == "Callout_ST1")
                {
                    var st1 = s.Tracker(1);
                    if (st1 != null)
                    {
                        bool locked = st1.locked;
                        c.textMesh.color = locked ? nominalColor : criticalColor;
                        c.textMesh.text = locked ? "ST-1: LOCKED (54 stars)" : "▲ ST-1: LOCK LOST";
                    }
                }
                else if (c.name == "Callout_Solar")
                {
                    if (s.solarArrays != null && s.solarArrays.Length > 0 && s.solarArrays[0] != null)
                    {
                        var sa = s.solarArrays[0];
                        c.textMesh.color = s.inEclipse ? warningColor : nominalColor;
                        c.textMesh.text = s.inEclipse
                            ? "EPS: IN ECLIPSE (BATTERY DRAIN)"
                            : string.Format("EPS: {0:0.0}W | SUN {1:0}°", sa.powerWatts, sa.sunAngleDeg);
                    }
                }
                else if (c.name == "Callout_Dish")
                {
                    if (s.rf != null)
                    {
                        c.textMesh.color = s.rf.carrierLock ? nominalColor : warningColor;
                        c.textMesh.text = s.rf.carrierLock
                            ? "S-BAND: CARRIER LOCKED\n(-68 dBm | 2.048 Mbps)"
                            : "S-BAND: SEARCHING...";
                    }
                }
                else if (c.name == "Callout_Radiator")
                {
                    float temp = 18.5f;
                    if (s.thermalNodes != null && s.thermalNodes.Length > 1 && s.thermalNodes[1] != null)
                    {
                        temp = s.thermalNodes[1].temperatureC;
                    }
                    c.textMesh.color = temp > 45f ? criticalColor : (temp > 35f ? warningColor : nominalColor);
                    c.textMesh.text = string.Format("RADIATOR: {0:0.0}°C", temp);
                }
            }
        }
    }
}
