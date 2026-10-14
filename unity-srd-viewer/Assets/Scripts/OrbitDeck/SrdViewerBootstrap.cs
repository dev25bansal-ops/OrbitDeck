// OrbitDeck SRD Viewer — bootstrap.
//
// Drop ONE prefab (SrdViewerBootstrap.prefab, or just add this component to an
// empty GameObject) into a scene and the viewer builds everything else:
//
//   * the SrdConnection (wired to your OrbitDeck server URL + room),
//   * the satellite rig (a placeholder cube until you drop your imported
//     satellite.glb root into SrdSatelliteRenderer.satelliteRoot),
//   * an orbit ring + ground-track reference (scaled from state.altitudeKm /
//     inclinationDeg),
//   * a volumetric status HUD (connection status, mission clock T+, health,
//     active alarms) — rendered in 3D so it sits in the SRD content volume.
//
// The SRD display is glasses-free volumetric (the SRDisplayManager prefab from
// Sony's plugin handles stereo + crosstalk correction for you — see the plugin
// README). Keep the whole rig inside the display's content volume; the default
// scale puts the bus ~1 m tall (worldUnitsPerMeter = 0.5).

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdViewerBootstrap : MonoBehaviour
    {
        [Header("OrbitDeck server")]
        public string serverBaseUrl = "http://localhost:4000";
        public string roomId = "room-1";
        public string spacecraftId = "";
        public string scenarioId = "";

        [Header("Scene (auto-built)")]
        public bool autoBuildRig = true;

        [Header("Status HUD")]
        public bool showHud = true;
        public float hudWorldHeight = 0.6f;

        [SerializeField] private SrdConnection connection;
        [SerializeField] private SrdSatelliteRenderer renderer;
        [SerializeField] private TextMesh statusText;
        [SerializeField] private TextMesh missionClockText;
        [SerializeField] private TextMesh healthText;
        [SerializeField] private TextMesh alarmText;
        [SerializeField] private Transform orbitRing;

        private string _lastStatus = "";

        private void Awake()
        {
            if (connection == null)
            {
                var c = new GameObject("[SrdConnection]").AddComponent<SrdConnection>();
                var cfg = new SrdConnectionConfig
                {
                    serverBaseUrl = serverBaseUrl,
                    roomId = roomId,
                    spacecraftId = spacecraftId,
                    scenarioId = scenarioId,
                };
                c.Configure(cfg);
                connection = c;
            }

            if (renderer == null && autoBuildRig)
            {
                var rig = new GameObject("[SatelliteRig]").AddComponent<SrdSatelliteRenderer>();
                // Placeholder body so the display shows *something* before the
                // real GLB is imported. Replace `placeholder` in
                // SrdSatelliteRenderer.satelliteRoot with the imported
                // satellite.glb root (W104 node names) to go live.
                var placeholder = GameObject.CreatePrimitive(PrimitiveType.Cube);
                placeholder.name = "PLACEHOLDER_BUS";
                placeholder.transform.SetParent(rig.transform, false);
                placeholder.transform.localScale = new Vector3(1.4f, 1.8f, 1.3f) / rig.worldUnitsPerMeter;
                var wingP = GameObject.CreatePrimitive(PrimitiveType.Cube);
                wingP.name = "SOLAR_ARRAY_PORT";
                wingP.transform.SetParent(rig.transform, false);
                wingP.transform.localPosition = new Vector3(-1.6f, 0, 0);
                wingP.transform.localScale = new Vector3(2.4f, 0.05f, 0.9f);
                var wingS = GameObject.CreatePrimitive(PrimitiveType.Cube);
                wingS.name = "SOLAR_ARRAY_STARBOARD";
                wingS.transform.SetParent(rig.transform, false);
                wingS.transform.localPosition = new Vector3(1.6f, 0, 0);
                wingS.transform.localScale = new Vector3(2.4f, 0.05f, 0.9f);
                renderer = rig;
            }
            if (renderer != null) renderer.connection = connection;

            if (orbitRing == null && autoBuildRig)
            {
                var ring = new GameObject("[OrbitRing]").AddComponent<MeshFilter>();
                ring.AddComponent<MeshRenderer>();
                orbitRing = ring.transform;
                BuildOrbitRing(orbitRing);
            }

            if (showHud) BuildHud();

            connection.OnStatus += OnConnStatus;
            connection.OnState += OnConnState;
            connection.StartConnection();
        }

        private void OnConnStatus(string s) { _lastStatus = s; }
        private void OnConnState(SrdConnState s) { _lastStatus = "state: " + s; }

        // ---- orbit ring (altitude/inclination reference) ---------------------

        private void BuildOrbitRing(Transform t)
        {
            // A thin torus, unit radius; scaled per-frame from state.altitudeKm
            // the same way the web ECI view maps altitude -> ring radius
            // (Web: OrbitMotionRig orbitRadius — linear in altitude).
            var mf = t.GetComponent<MeshFilter>();
            var mr = t.GetComponent<MeshRenderer>();
            // Simple flat ring from a thin quad-strip circle.
            int segs = 96;
            var verts = new Vector3[segs * 2];
            var uvs = new Vector2[segs * 2];
            var tris = new int[segs * 6];
            for (int i = 0; i < segs; i++)
            {
                float a0 = (float)(2 * Math.PI * i / segs);
                float a1 = (float)(2 * Math.PI * (i + 1) / segs);
                verts[i * 2] = new Vector3(Mathf.Cos(a0), 0, Mathf.Sin(a0));
                verts[i * 2 + 1] = new Vector3(Mathf.Cos(a1), 0, Mathf.Sin(a1));
                uvs[i * 2] = new Vector2(0.95f, 0);
                uvs[i * 2 + 1] = new Vector2(0.95f, 0);
                tris[i * 6] = i * 2;
                tris[i * 6 + 1] = (i + 1) % segs * 2;
                tris[i * 6 + 2] = i * 2 + 1;
                tris[i * 6 + 3] = i * 2 + 1;
                tris[i * 6 + 4] = (i + 1) % segs * 2;
                tris[i * 6 + 5] = (i + 1) % segs * 2 + 1;
            }
            var m = new Mesh { vertices = verts, uv = uvs, triangles = tris };
            m.RecalculateBounds();
            mf.mesh = m;
            var mat = new Material(Shader.Find("Universal Render Pipeline/Lit")) { color = new Color(0.3f, 0.6f, 1f, 0.35f) };
            if (mat.shader.name == "Fallback Error") mat = new Material(Shader.Find("Standard")) { color = new Color(0.3f, 0.6f, 1f, 0.35f) };
            mr.sharedMaterial = mat;
            t.localScale = Vector3.one * 3.0f; // updated per-frame below
        }

        // ---- HUD (3D text in the content volume) -----------------------------

        private void BuildHud()
        {
            statusText = MakeText("HUD_Status", new Vector3(0, 1.6f, -2f), hudWorldHeight * 0.25f, Color.cyan, 18);
            missionClockText = MakeText("HUD_MissionClock", new Vector3(0, 1.2f, -2f), hudWorldHeight * 0.4f, Color.white, 28);
            healthText = MakeText("HUD_Health", new Vector3(-1.2f, 1.2f, -2f), hudWorldHeight * 0.3f, Color.green, 20);
            alarmText = MakeText("HUD_Alarm", new Vector3(1.2f, 1.2f, -2f), hudWorldHeight * 0.3f, Color.yellow, 20);
        }

        private TextMesh MakeText(string name, Vector3 pos, float h, Color c, int fontSize)
        {
            var go = new GameObject(name);
            go.transform.SetParent(transform, false);
            go.transform.localPosition = pos;
            var tm = go.AddComponent<TextMesh>();
            tm.fontSize = fontSize;
            tm.characterSize = h / 30f;
            tm.anchor = TextAnchor.MiddleCenter;
            tm.color = c;
            tm.text = "…";
            var r = go.GetComponent<MeshRenderer>();
            r.material = new Material(Shader.Find("Legacy Shaders/Text/Soft Particulate")) { color = c };
            if (r.material.shader.name == "Fallback Error")
                r.material = new Material(Shader.Find("UI/Default")) { color = c };
            return tm;
        }

        // ---- per-frame HUD refresh -------------------------------------------

        private void Update()
        {
            if (!showHud) return;
            var s = connection != null ? connection.LastState : null;

            if (missionClockText != null)
            {
                if (s != null)
                {
                    float t = s.missionTimeSeconds;
                    if (float.IsNaN(t)) t = 0f;
                    int sec = Mathf.Max(0, Mathf.FloorToInt(t));
                    int hh = sec / 3600, mm = (sec % 3600) / 60, ss = sec % 60;
                    missionClockText.text = string.Format("T+{0:00}:{1:00}:{2:00}", hh, mm, ss);
                }
                else missionClockText.text = "T+--:--:--";
            }
            if (healthText != null && s != null)
            {
                healthText.text = string.Format("Health {0:0}%  ALT {1:0} km  V {2:0.0} km/s",
                    s.globalHealth, s.altitudeKm, s.velocityKmS);
                healthText.color = s.globalHealth < 85f ? Color.yellow : Color.green;
            }
            if (alarmText != null)
            {
                alarmText.text = _lastStatus.Length > 0 ? _lastStatus : "…";
                alarmText.color = _lastStatus.Contains("Reconnect") || _lastStatus.Contains("failed") ? Color.red : Color.yellow;
            }
            if (statusText != null)
            {
                statusText.text = s == null
                    ? "Waiting for mirror_state from host console…"
                    : "LIVE — host " + (connection != null ? "OK" : "?");
            }
            // Orbit ring scale from altitude (linear mapping like the web ECI rig).
            if (orbitRing != null && s != null && !float.IsNaN(s.altitudeKm))
            {
                float r = 3.0f + Mathf.Clamp01(s.altitudeKm / 2000f) * 2.0f;
                orbitRing.localScale = Vector3.one * r;
                float inc = float.IsNaN(s.inclinationDeg) ? 97.4f : s.inclinationDeg;
                orbitRing.localRotation = Quaternion.Euler(0f, 0f, inc);
            }
        }

        private void OnDestroy()
        {
            if (connection != null)
            {
                connection.OnStatus -= OnConnStatus;
                connection.OnState -= OnConnState;
                connection.StopConnection();
            }
        }
    }
}
