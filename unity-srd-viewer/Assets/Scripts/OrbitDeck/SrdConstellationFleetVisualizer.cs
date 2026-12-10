// OrbitDeck SRD Viewer — Constellation Fleet & Inter-Satellite Laser Link Visualizer
//
// Renders a multi-satellite orbital constellation inside the Sony SR Display:
//   - Visualizes 6 formation microsatellites distributed along LEO orbital planes
//   - Optical Inter-Satellite Laser (OISL) cross-links between formation pairs
//   - Real-time orbital propagation and constellation health badges
//   - Toggle with [O] (Constellation Overview mode)

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdConstellationFleetVisualizer : MonoBehaviour
    {
        public bool showConstellation = false;
        public int constellationSatelliteCount = 6;
        public float constellationRadius = 0.16f; // Meters in display volume

        [SerializeField] private SrdSatelliteRenderer primaryRenderer;

        private class ConstellationNode
        {
            public string id;
            public string name;
            public float trueAnomalyDeg;
            public float orbitalPlaneOffsetDeg;
            public GameObject gameObject;
            public LineRenderer laserLink;
            public TextMesh label;
        }

        private readonly List<ConstellationNode> _nodes = new List<ConstellationNode>();
        private Material _laserMaterial;
        private Material _satelliteMarkerMaterial;
        private Material _textMaterial;
        private GameObject _constellationRoot;
        private bool _built = false;

        public bool IsConstellationActive => showConstellation;

        private void Awake()
        {
            if (primaryRenderer == null) primaryRenderer = GetComponent<SrdSatelliteRenderer>();
        }

        private void Start()
        {
            EnsureMaterials();
            BuildConstellation();
        }

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _laserMaterial = new Material(sh);
            _laserMaterial.SetColor("_BaseColor", new Color(0.1f, 0.95f, 0.8f, 0.7f));

            _satelliteMarkerMaterial = new Material(sh);
            _satelliteMarkerMaterial.SetColor("_BaseColor", Color.white);

            _textMaterial = new Material(sh);
            _textMaterial.SetColor("_BaseColor", Color.white);
        }

        private void BuildConstellation()
        {
            if (_built) return;

            _constellationRoot = new GameObject("Constellation_Fleet");
            _constellationRoot.transform.SetParent(transform.parent != null ? transform.parent : transform, false);
            _constellationRoot.transform.localPosition = new Vector3(0f, 0.08f, 0.065f); // Display volume center

            string[] names = { "OPSSAT-1", "PIXXEL-01", "FIREFLY-2", "ORBIT-ALPHA", "FLEET-05", "SENTINEL-6" };

            for (int i = 0; i < constellationSatelliteCount; i++)
            {
                var go = new GameObject("SatNode_" + names[i % names.Length]);
                go.transform.SetParent(_constellationRoot.transform, false);

                // Small micro-sat marker cube
                var marker = GameObject.CreatePrimitive(PrimitiveType.Cube);
                var col = marker.GetComponent<Collider>();
                // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
                // runtime-safe helper instead.
                if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);
                marker.transform.SetParent(go.transform, false);
                marker.transform.localScale = Vector3.one * 0.008f;
                marker.GetComponent<MeshRenderer>().sharedMaterial = _satelliteMarkerMaterial;

                // Laser cross-link line
                var lr = go.AddComponent<LineRenderer>();
                lr.sharedMaterial = _laserMaterial;
                lr.startWidth = 0.0012f;
                lr.endWidth = 0.0012f;
                lr.positionCount = 2;
                lr.useWorldSpace = true;

                // Floating ID Label
                var labelGo = new GameObject("Label");
                labelGo.transform.SetParent(go.transform, false);
                labelGo.transform.localPosition = new Vector3(0f, 0.012f, 0f);
                var tm = labelGo.AddComponent<TextMesh>();
                tm.fontSize = 16;
                tm.characterSize = 0.0004f;
                tm.anchor = TextAnchor.MiddleCenter;
                tm.color = Color.cyan;
                tm.text = names[i % names.Length];
                labelGo.GetComponent<MeshRenderer>().sharedMaterial = _textMaterial;

                _nodes.Add(new ConstellationNode
                {
                    id = "sat-" + (i + 1),
                    name = names[i % names.Length],
                    trueAnomalyDeg = i * (360f / constellationSatelliteCount),
                    orbitalPlaneOffsetDeg = (i % 2 == 0) ? -15f : 15f,
                    gameObject = go,
                    laserLink = lr,
                    label = tm
                });
            }

            _constellationRoot.SetActive(showConstellation);
            _built = true;
        }

        public void ToggleConstellationView()
        {
            showConstellation = !showConstellation;
            if (_constellationRoot != null) _constellationRoot.SetActive(showConstellation);
            Debug.Log("[SRD-Constellation] Fleet Constellation Overview: " + (showConstellation ? "ACTIVE" : "OFF"));
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.O) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.O))
            {
                ToggleConstellationView();
            }

            if (!showConstellation || !_built) return;

            // Propagate satellites around their orbital planes
            float speedDegPerSec = 15f; // Fast visual orbit propagation

            for (int i = 0; i < _nodes.Count; i++)
            {
                var node = _nodes[i];
                node.trueAnomalyDeg = (node.trueAnomalyDeg + speedDegPerSec * Time.deltaTime) % 360f;

                float rad = node.trueAnomalyDeg * Mathf.Deg2Rad;
                float planeTilt = node.orbitalPlaneOffsetDeg * Mathf.Deg2Rad;

                Vector3 localPos = new Vector3(
                    Mathf.Cos(rad) * constellationRadius,
                    Mathf.Sin(rad) * Mathf.Sin(planeTilt) * constellationRadius,
                    Mathf.Sin(rad) * Mathf.Cos(planeTilt) * constellationRadius
                );

                node.gameObject.transform.localPosition = localPos;
            }

            // Update inter-satellite laser links between adjacent pairs
            for (int i = 0; i < _nodes.Count; i++)
            {
                int nextIdx = (i + 1) % _nodes.Count;
                var currNode = _nodes[i];
                var nextNode = _nodes[nextIdx];

                currNode.laserLink.SetPosition(0, currNode.gameObject.transform.position);
                currNode.laserLink.SetPosition(1, nextNode.gameObject.transform.position);

                // Pulse laser intensity
                float pulse = 0.5f + Mathf.PingPong(Time.time * 5f + i, 0.5f);
                Color c = new Color(0.1f, 0.95f, 0.8f, pulse);
                currNode.laserLink.startColor = c;
                currNode.laserLink.endColor = c;
            }
        }
    }
}
