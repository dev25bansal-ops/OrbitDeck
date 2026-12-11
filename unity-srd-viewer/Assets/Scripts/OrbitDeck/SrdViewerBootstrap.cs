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

        // ---- Orbit-ring mapping constants (web tuning.ts values) ------------
        // SRD-14 parity with the web ECI view (src/web/src/components/3d/tuning.ts):
        // the orbit ring radius is `SCENE_EARTH_RADIUS + altitudeKm / kmPerUnit`
        // where kmPerUnit = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS = 176.97.
        // The scene seeds the torus at 3.0 units (a compact display radius for
        // the volumetric volume); the per-frame update below scales it by the
        // web's linear altitude term, so the ring grows from the seeded display
        // radius rather than the full-scale globe radius.
        private const float EARTH_RADIUS_KM = 6371f; // tuning.ts EARTH_RADIUS_KM
        private const float SCENE_EARTH_RADIUS = 36f; // tuning.ts SCENE_EARTH_RADIUS
        // Scene seed (display units) and the km-per-unit scale the per-frame
        // update divides altitude by — declared once so the Web-unity parity
        // test and the runtime agree on the numbers they cite.
        private const float ORBIT_RING_SEED = 3.0f; // unity display radius, seeded into BuildOrbitRing
        private const float ORBIT_KM_PER_UNIT = 176.97f; // EARTH_RADIUS_KM / SCENE_EARTH_RADIUS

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
                placeholder.GetComponent<MeshRenderer>().sharedMaterial = MakeOpaqueLit(new Color(0.7f, 0.72f, 0.78f, 1f));
                var wingP = GameObject.CreatePrimitive(PrimitiveType.Cube);
                wingP.name = "SOLAR_ARRAY_PORT";
                wingP.transform.SetParent(rig.transform, false);
                wingP.transform.localPosition = new Vector3(-1.6f, 0, 0);
                wingP.transform.localScale = new Vector3(2.4f, 0.05f, 0.9f);
                wingP.GetComponent<MeshRenderer>().sharedMaterial = MakeOpaqueLit(new Color(0.15f, 0.25f, 0.45f, 1f));
                var wingS = GameObject.CreatePrimitive(PrimitiveType.Cube);
                wingS.name = "SOLAR_ARRAY_STARBOARD";
                wingS.transform.SetParent(rig.transform, false);
                wingS.transform.localPosition = new Vector3(1.6f, 0, 0);
                wingS.transform.localScale = new Vector3(2.4f, 0.05f, 0.9f);
                wingS.GetComponent<MeshRenderer>().sharedMaterial = MakeOpaqueLit(new Color(0.15f, 0.25f, 0.45f, 1f));
                renderer = rig;
            }
            if (renderer != null) renderer.connection = connection;

            if (orbitRing == null && autoBuildRig)
            {
                var ring = new GameObject("[OrbitRing]");
                ring.AddComponent<MeshFilter>();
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
                float a0 = (float)(2 * Mathf.PI * i / segs);
                float a1 = (float)(2 * Mathf.PI * (i + 1) / segs);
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
            // Opaque URP/Lit ignores alpha (no transparent queue), so the old
            // {0.3,0.6,1,0.35} rendered as a solid disc; and the flat quad-strip
            // ring is single-sided (front faces +Y), so it vanished from below.
            // Transparent URP Unlit + Cull Off fixes both.
            var mat = MakeTransparentUnlit(new Color(0.3f, 0.6f, 1f, 0.35f));
            mr.sharedMaterial = mat;
            t.localScale = Vector3.one * ORBIT_RING_SEED; // updated per-frame below
        }

        // ---- URP material helpers (reviewer F16/F17/F18) ----------------------
        //
        // This is a URP project — the built-in "Standard"/"Legacy Shaders/Text/*"
        // shaders have no URP pass and render MAGENTA. Everything below uses URP
        // shaders and, where transparency is required, drives the URP surface-type
        // keywords so alpha actually works.

        private static Material _hudUnlit; // shared: every HUD label is white-base, per-glyph color

        private static Material UnlitWhite()
        {
            if (_hudUnlit == null)
            {
                var sh = Shader.Find("Universal Render Pipeline/Unlit");
                if (sh == null)
                {
                    Debug.LogError("[SRD] 'Universal Render Pipeline/Unlit' not found — HUD/ring " +
                                   "will render magenta. Confirm the URP package is installed.");
                    return null;
                }
                _hudUnlit = new Material(sh);
                // White base: the HUD TextMesh carries its color as the per-glyph
                // VERTEX color, and URP Unlit multiplies _BaseColor * vertexColor.
                // A white base means the glyph color shows through unchanged (and
                // updating TextMesh.color in Update() still works).
                _hudUnlit.SetColor("_BaseColor", Color.white);
                _hudUnlit.SetColor("_Color", Color.white);
            }
            return _hudUnlit;
        }

        private static Material MakeTransparentUnlit(Color c)
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null)
            {
                Debug.LogError("[SRD] 'Universal Render Pipeline/Unlit' not found — " +
                               "orbit ring will render magenta/solid.");
                var fallback = Shader.Find("Sprites/Default");
                if (fallback == null)
                {
                    Debug.LogWarning("[SRD] 'Sprites/Default' fallback also not found — " +
                                     "skipping orbit-ring material assignment.");
                    return null;
                }
                return new Material(fallback);
            }
            var mat = new Material(sh);
            mat.SetColor("_BaseColor", c);
            mat.SetColor("_Color", c);
            // URP surface-type keywords: make the Unlit material actually translucent.
            mat.SetFloat("_Surface", 1f);   // 1 = Transparent (0 = Opaque)
            mat.SetFloat("_Blend", 0f);     // 0 = Alpha
            mat.SetFloat("_AlphaClip", 0f);
            mat.SetOverrideTag("RenderType", "Transparent");
            mat.SetInt("_SrcBlend", (int)UnityEngine.Rendering.BlendMode.SrcAlpha);
            mat.SetInt("_DstBlend", (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha);
            mat.SetInt("_ZWrite", 0);
            mat.DisableKeyword("_ALPHATEST_ON");
            mat.EnableKeyword("_ALPHABLEND_ON");
            mat.DisableKeyword("_ALPHAPREMULTIPLY_ON");
            mat.renderQueue = (int)UnityEngine.Rendering.RenderQueue.Transparent;
            // Cull Off: the ring is a flat single-sided quad strip; render both faces.
            mat.SetInt("_Cull", (int)UnityEngine.Rendering.CullMode.Off);
            return mat;
        }

        private static Material MakeOpaqueLit(Color c)
        {
            var sh = Shader.Find("Universal Render Pipeline/Lit");
            if (sh == null)
            {
                Debug.LogError("[SRD] 'Universal Render Pipeline/Lit' not found — " +
                               "placeholder cubes will render magenta.");
                var fallback = Shader.Find("Sprites/Default");
                if (fallback == null)
                {
                    Debug.LogWarning("[SRD] 'Sprites/Default' fallback also not found — " +
                                     "skipping placeholder material assignment.");
                    return null;
                }
                return new Material(fallback);
            }
            // CreatePrimitive's default is the built-in Standard shader (no URP
            // pass -> magenta under URP). Replace it with an opaque URP Lit.
            var mat = new Material(sh);
            mat.SetColor("_BaseColor", c);
            mat.SetFloat("_Metallic", 0.2f);
            mat.SetFloat("_Smoothness", 0.3f);
            return mat;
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
            // F16: URP has no Legacy Text / UI-Default shaders — both would render
            // magenta. URP Unlit multiplies _BaseColor by the TextMesh per-glyph
            // VERTEX color; TextMesh writes `color` into that vertex buffer, so a
            // shared WHITE-base material + per-label `tm.color` (set here and in
            // Update()) gives each label its own color. One shared material across
            // all four labels.
            var mat = UnlitWhite();
            if (mat != null) r.sharedMaterial = mat;
            else Debug.LogWarning("[SRD] HUD label '" + name + "' left without URP Unlit material (shader missing).");
            return tm;
        }

        // ---- per-frame HUD refresh -------------------------------------------

        private void Update()
        {
            if (!showHud) return;
            var s = renderer != null ? renderer.CurrentDisplayedState : null;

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
            // Web: orbitRadiusUnits(altitudeKm) = SCENE_EARTH_RADIUS + altitude / kmPerUnit
            // (earthFrameMath.ts). The scene seeds the torus at ORBIT_RING_SEED for
            // display, so the ring grows from the seeded radius by the same linear
            // altitude term rather than the full-scale globe radius — same slope,
            // display-anchored.
            if (orbitRing != null && s != null && !float.IsNaN(s.altitudeKm))
            {
                float r = ORBIT_RING_SEED + s.altitudeKm / ORBIT_KM_PER_UNIT;
                orbitRing.localScale = Vector3.one * r;
                float inc = float.IsNaN(s.inclinationDeg) ? 97.4f : s.inclinationDeg;
                orbitRing.localRotation = Quaternion.Euler(inc, 0f, 0f);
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
