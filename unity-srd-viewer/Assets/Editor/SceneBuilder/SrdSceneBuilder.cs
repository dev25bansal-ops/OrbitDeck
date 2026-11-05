// OrbitDeck SRD Viewer — one-click demo scene builder (Editor menu).
//
//   Menu: OrbitDeck / SRD Viewer / Build Demo Scene
//   Menu: OrbitDeck / SRD Viewer / Reset URP Settings Only
//
// The Unity project ships with the C# viewer but NO scene and NO URP pipeline
// asset, so it cannot be opened meaningfully (no pipeline asset = magenta/black
// scene; no scene = nothing to build). This editor script procedurally builds
// the whole display scene deterministically from code (no hand-written .unity
// YAML), which keeps it version-controllable and re-runnable.
//
// What one click does:
//   1. Creates/loads the URP pipeline asset + renderer asset under Assets/URP/
//      and wires the renderer into the pipeline.
//   2. Assigns the pipeline to QualitySettings (active level + every level via
//      the serialized ProjectSettings).
//   3. Applies the Sony quickstart Player settings (Mono, Active Input = Both,
//      VSync = Don't Sync) — mirrors SrdProjectSetup.cs.
//   4. Creates a fresh Single scene with: a Base URP Main Camera (space clear
//      color) aimed at the satellite at origin, a warm DirectionalLight "Sun",
//      a dark blue-grey Trilight ambient, the SRD_Verifier_Root GameObject
//      carrying SrdViewerBootstrap (defaults filled), a simple static starfield
//      (Particle System), and a dark Earth placeholder sphere.
//   5. IF the Sony SRDisplayManager.prefab is imported, instantiates it and
//      REMOVES the builder's Main Camera (the plugin provides its own stereo
//      cameras — a second Base camera would double-render the volume).
//   6. Saves the scene to Assets/Scenes/Main.unity.
//   7. Runs a self-verifying PASS/FAIL checklist in the Console, then re-loads
//      the saved scene from disk and re-checks persistence.
//
// API-CORRECTNESS DISCIPLINE: this box cannot run Unity (a separate lane is
// repairing the install), so every URP/editor API is written as the most-
// likely-correct call and any that could not be confirmed against the installed
// URP 17.0.4 package (Library/PackageCache is absent) is tagged:
//   // VERIFY AFTER FIRST OPEN (Unity not available on authoring box): <check>
// See README.md in this folder for the full CONFIRMED vs VERIFY ledger.

using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine.SceneManagement;
using OrbitDeck.SrdViewer;

namespace OrbitDeck.SrdViewer.SceneBuilder
{
    public static class SrdSceneBuilder
    {
        // ---- W104 satellite node-name contract (SRD-16) -----------------------
        // The 12 node names the web pipeline, SatelliteGlbImporter, and the
        // SrdSatelliteRenderer all bind by name. This is the scene-build
        // self-check copy (used by VerifyScene so the checklist can assert the
        // satellite is wired). MUST stay in lockstep with
        //   * web: gltfPipeline.test.ts requiredContractNodes,
        //   * unity-srd-viewer/Assets/Import/w104-manifest.json,
        //   * SatelliteGlbImporter.REQUIRED_NODES,
        //   * SrdSatelliteRenderer's BindNodes switch
        // — enforced cross-language by src/web/tests/unit/w104ContractParity.test.ts.
        public static readonly string[] SATELLITE_REQUIRED_NODE_NAMES =
        {
            "BUS",
            "RADIATOR",
            "RW_1",
            "RW_2",
            "RW_3",
            "RW_4",
            "SOLAR_ARRAY_PORT",
            "SOLAR_ARRAY_STARBOARD",
            "ST_1_LENS",
            "ST_2_LENS",
            "DISH",
            "LED_BEACON",
        };

        // ---- asset / scene paths (project-root-relative) ---------------------
        const string URP_DIR           = "Assets/URP";
        const string URP_PIPELINE_PATH = "Assets/URP/UniversalPipelineAsset.asset";
        const string URP_RENDERER_PATH = "Assets/URP/UniversalRenderer.asset";
        const string MAT_DIR           = "Assets/URP/Materials";
        const string MAT_STAR_PATH     = "Assets/URP/Materials/Starfield.mat";
        const string MAT_EARTH_PATH    = "Assets/URP/Materials/Earth_Placeholder.mat";
        const string SCENES_DIR        = "Assets/Scenes";
        const string SCENE_PATH        = "Assets/Scenes/Main.unity";

        // Sony SRD plugin prefab (imported manually from the .unitypackage, NOT a
        // manifest package). Path per SETUP.md quickstart.
        const string SRD_PREFAB_PATH = "Assets/SRDisplayUnityPlugin/Runtime/Prefabs/SRDisplayManager.prefab";

        // SrdViewerBootstrap defaults to fill (per task contract).
        const string BOOTSTRAP_URL  = "http://localhost:4000";
        const string BOOTSTRAP_ROOM = "srd-demo";

        // ------------------------------------------------------------------
        //  Main entry: build the entire demo scene + self-verify.
        // ------------------------------------------------------------------
        [MenuItem("OrbitDeck/SRD Viewer/Build Demo Scene")]
        public static void BuildDemoScene()
        {
            Debug.Log("[SRD-Scene] === Building SRD demo scene ===");
            try
            {
                // 1 + 2: URP assets + pipeline assignment.
                EnsureUrpAssets(out var urpAsset);

                // 3: Sony quickstart player settings.
                ApplyPlayerSettings();

                // 4: fresh empty scene.
                var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

                // Camera first — we may delete it if the SRD manager is present.
                GameObject myCamera = CreateMainCamera();

                // Lighting + environment.
                CreateSun();
                ConfigureAmbient();

                // The viewer bootstrap (drives the live twin + HUD at runtime).
                CreateBootstrapRoot();

                // Persistent placeholder materials + starfield + Earth.
                EnsureMaterials(out var starMat, out var earthMat);
                CreateStarfield(starMat);
                CreateEarthPlaceholder(earthMat);

                // 5: Sony SRD manager (optional — only if the plugin is imported).
                bool hasSrdCam = TryAddSrDisplayManager(myCamera, out var srRoot);
                if (srRoot != null && hasSrdCam && myCamera != null)
                {
                    // The SRD manager ships its own volumetric stereo cameras. Two
                    // Base cameras in one URP scene would render the same volume
                    // twice / fight over the framebuffer, so we drop ours.
                    Debug.Log("[SRD-Scene] SRDisplayManager provides its own stereo camera(s) — removed the builder's Main Camera to avoid double-rendering.");
                    UnityEngine.Object.DestroyImmediate(myCamera);
                    myCamera = null;
                }

                // 6: save to Assets/Scenes/Main.unity.
                EnsureFolder(SCENES_DIR);
                EditorSceneManager.SaveScene(scene, SCENE_PATH);
                AssetDatabase.SaveAssets();

                // 7: self-verify (in-memory), then re-load from disk and re-check.
                var results = VerifyScene(hasSrdCam);
                PrintChecklist(results);
                ReloadAndVerifyPersistence();
            }
            catch (Exception e)
            {
                Debug.LogError("[SRD-Scene] BUILD FAILED: " + e.GetType().Name + ": " + e.Message + "\n" + e.StackTrace);
            }
        }

        // ------------------------------------------------------------------
        //  Re-apply just the pipeline + Player settings (no scene rebuild).
        //  Use after a re-import that wiped the URP asset or quality settings.
        // ------------------------------------------------------------------
        [MenuItem("OrbitDeck/SRD Viewer/Reset URP Settings Only")]
        public static void ResetUrpSettingsOnly()
        {
            Debug.Log("[SRD-Scene] === Reset URP settings only (no scene build) ===");
            EnsureUrpAssets(out _);
            ApplyPlayerSettings();
            AssetDatabase.SaveAssets();
            Debug.Log("[SRD-Scene] URP pipeline + Player settings re-applied. Scene left untouched.");
        }

        // ====================================================================
        //  URP asset creation / pipeline wiring
        // ====================================================================

        static void EnsureUrpAssets(out UniversalRenderPipelineAsset asset)
        {
            EnsureFolder(URP_DIR);

            // --- pipeline asset (reused if present, so re-runs are idempotent) ---
            var urp = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(URP_PIPELINE_PATH);
            if (urp == null)
            {
                // URP 17.6: a vanilla pipeline asset must be created through
                // UniversalRenderPipelineAsset.Create(), which assigns the
                // default UniversalRendererData. A ScriptableObject.CreateInstance
                // here would leave the asset with NO renderer, and
                // CreatePipeline() then returns null (magenta/nothing rendered).
                urp = UniversalRenderPipelineAsset.Create();
                urp.name = "UniversalPipelineAsset";
                AssetDatabase.CreateAsset(urp, URP_PIPELINE_PATH);
                Debug.Log("[SRD-Scene] Created URP pipeline asset (with default renderer) at " + URP_PIPELINE_PATH);
            }
            else
            {
                Debug.Log("[SRD-Scene] Reused existing URP pipeline asset at " + URP_PIPELINE_PATH);
            }

            // --- renderer asset (source-verified against URP 17.6) ---
            // URP source (Runtime/Data/UniversalRenderPipelineAsset.cs):
            //   * Create() (line 699) assigns only a TRANSIENT
            //     CreateInstance<UniversalRendererData>() — it does NOT serialize,
            //     so the saved pipeline asset ends up with
            //     m_RendererDataList[0] = {fileID: 0}, CreatePipeline() returns
            //     null (line 795), and the player build fails with
            //     "Default Renderer is missing".
            //   * The Reset() callback that provisions a real renderer asset
            //     (line 689) fires on inspector interaction only — NEVER in
            //     batchmode, so it cannot be relied on here.
            //   * LoadBuiltinRendererData() (line 760, public editor API) is the
            //     reliable path: it creates a PERSISTENT UniversalRenderer.asset
            //     and assigns it into slot 0.
            var renderers = urp.rendererDataList;
            if (renderers.Length == 0 || renderers[0] == null)
            {
                urp.LoadBuiltinRendererData(RendererType.UniversalRenderer);
                EditorUtility.SetDirty(urp);
                AssetDatabase.SaveAssets();
                var wired = urp.rendererDataList.Length > 0 ? urp.rendererDataList[0] : null;
                Debug.Log("[SRD-Scene] URP renderer provisioned via LoadBuiltinRendererData() -> " +
                          AssetDatabase.GetAssetPath(wired));
            }
            else
            {
                Debug.Log("[SRD-Scene] URP pipeline already has a renderer: " +
                          AssetDatabase.GetAssetPath(urp.rendererDataList[0]));
            }

            // Reasonable defaults. The display is volumetric (Sony handles
            // stereo/crosstalk), so post-process antialiasing matters less; MSAA
            // is left at URP default (off). Shadow distance ~100.
            urp.shadowDistance = 100f;

            // --- assign the pipeline GLOBALLY + to every quality level ---
            // A player build fails with "assets in its associated Quality
            // levels and Graphics Settings that belong to different render
            // pipelines" unless EVERY quality level AND the GraphicsSettings
            // default agree on the same pipeline. Setting only the active level
            // (QualitySettings.renderPipeline) leaves the other levels and
            // GraphicsSettings at {fileID: 0} -> build error. (This exact
            // failure was hit and fixed 2026-10-14; the old
            // WritePipelineToAllQualityLevels searched ProjectSettings.asset for
            // a non-existent 'm_RenderPipeline' field and only ever patched the
            // active level.)
            GraphicsSettings.defaultRenderPipeline = urp;
            QualitySettings.renderPipeline = urp; // active level (public property)
            WritePipelineToAllQualityLevels(urp);
            EditorUtility.SetDirty(urp);
            Debug.Log("[SRD-Scene] URP pipeline assigned to GraphicsSettings default + all " +
                      QualitySettings.names.Length + " quality levels.");

            asset = urp;
        }

        // Every quality level's pipeline lives in ProjectSettings/
        // QualitySettings.asset as m_QualitySettings[i].customRenderPipeline
        // (6 entries in this project). The public API only exposes
        // GetRenderPipelineAssetAt(int) / renderPipeline (active level) — there
        // is no public per-level SETTER (verified against the 6000.6.5f1
        // CoreModule XML docs), so write the serialized array directly.
        static void WritePipelineToAllQualityLevels(UniversalRenderPipelineAsset urp)
        {
            try
            {
                var proj = AssetDatabase.LoadMainAssetAtPath("ProjectSettings/QualitySettings.asset");
                if (proj == null)
                {
                    Debug.LogWarning("[SRD-Scene] Could not load QualitySettings.asset; pipeline applied to the active level + GraphicsSettings only.");
                    return;
                }
                var so = new SerializedObject(proj);
                var levels = so.FindProperty("m_QualitySettings");
                if (levels == null || levels.arraySize == 0)
                {
                    Debug.LogWarning("[SRD-Scene] m_QualitySettings array not found; pipeline applied to the active level + GraphicsSettings only.");
                    return;
                }
                for (int i = 0; i < levels.arraySize; i++)
                {
                    var crp = levels.GetArrayElementAtIndex(i).FindPropertyRelative("customRenderPipeline");
                    if (crp != null && crp.propertyType == SerializedPropertyType.ObjectReference)
                        crp.objectReferenceValue = urp;
                }
                so.ApplyModifiedProperties();
                EditorUtility.SetDirty(proj);
                Debug.Log("[SRD-Scene] Wrote customRenderPipeline on all " + levels.arraySize + " quality levels (QualitySettings.asset).");
            }
            catch (Exception e)
            {
                Debug.LogWarning("[SRD-Scene] Serialized QualitySettings write skipped (non-fatal): " + e.Message);
            }
        }

        // ====================================================================
        //  Sony quickstart Player settings (mirrors SrdProjectSetup.cs, minus the
        //  buggy `scriptingBackend = new Dictionary<...>()` line there).
        // ====================================================================

        static void ApplyPlayerSettings()
        {
            // 1. Scripting backend: Mono (required by the Sony SRD plugin).
            // SetScriptingBackend takes a BuildTargetGroup (not a BuildTarget) —
            // Standalone covers the Windows build this viewer targets.
            PlayerSettings.SetScriptingBackend(BuildTargetGroup.Standalone, ScriptingImplementation.Mono2x);

            // 2. Active Input Handling: Both. Sony's quickstart allows
            //    "Input Manager (Old)" or "Both". There is NO public PlayerSettings
            //    API for this in Unity 6 (no PlayerSettings.activeInputHandler /
            //    ActiveInputHandler enum) — it is a Player Settings UI field
            //    (ProjectSettings.asset), and it defaults to "Both" automatically
            //    because com.unity.inputsystem is in the manifest. So we only remind:
            //    a manual change is one click in Player Settings > Player > Active
            //    Input Handling if the editor ever defaults it to "Enhanced".
            //
            // VERIFY AFTER FIRST OPEN: confirm Active Input Handling = "Both"
            // (or "Input Manager (Old)") in Project Settings > Player.
            Debug.Log("[SRD-Scene] Active Input Handling: confirm it is 'Both' (or " +
                      "'Input Manager (Old)') in Project Settings > Player. The " +
                      "inputsystem package is already in Packages/manifest.json.");

            // 3. VSync: Don't Sync (0). Single global property, covers all levels.
            QualitySettings.vSyncCount = 0;

            // 4. Architecture: x86_64 is the default for Standalone Windows; the
            //    plugin sets it automatically. Nothing to assert here.

            Debug.Log("[SRD-Scene] Player settings: Mono backend, VSync = Don't Sync (0), arch = x86_64 (default). Active Input Handling = confirm 'Both' manually (no Unity 6 API).");
        }

        // ====================================================================
        //  Scene objects
        // ====================================================================

        static GameObject CreateMainCamera()
        {
            var camGo = new GameObject("Main Camera");
            camGo.tag = "MainCamera";

            var cam = camGo.AddComponent<Camera>();
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = new Color(0.01f, 0.01f, 0.02f, 1f); // near-black (space)
            cam.nearClipPlane = 0.01f;
            cam.farClipPlane = 500f; // reach the r=150 starfield shell
            cam.fieldOfView = 60f;

            // Position per task: (0, 1.6, -3.5), looking at the satellite at origin.
            cam.transform.position = new Vector3(0f, 1.6f, -3.5f);
            cam.transform.LookAt(Vector3.zero);

            // URP render type. URP auto-adds UniversalAdditionalCameraData to
            // cameras when a URP pipeline is active, so grab-or-create: never
            // add a second one if URP's hook beat us to it.
            var camData = camGo.GetComponent<UniversalAdditionalCameraData>();
            if (camData == null) camData = camGo.AddComponent<UniversalAdditionalCameraData>();
            camData.renderType = CameraRenderType.Base;

            return camGo;
        }

        static void CreateSun()
        {
            var go = new GameObject("Sun");
            var light = go.AddComponent<Light>();
            light.type = LightType.Directional;
            light.intensity = 1.2f;
            light.color = new Color(1f, 0.95f, 0.88f); // warm white
            go.transform.rotation = Quaternion.Euler(-35f, -45f, 0f);
        }

        static void ConfigureAmbient()
        {
            // Dark blue-grey Trilight ambient (space). Null skybox so the camera's
            // near-black clear color shows through (the starfield adds the stars).
            RenderSettings.ambientMode = AmbientMode.Trilight;
            RenderSettings.ambientSkyColor     = new Color(0.12f, 0.13f, 0.18f, 1f);
            RenderSettings.ambientEquatorColor = new Color(0.08f, 0.09f, 0.12f, 1f);
            RenderSettings.ambientGroundColor  = new Color(0.05f, 0.05f, 0.07f, 1f);
            RenderSettings.fog = false;
            RenderSettings.skybox = null;
        }

        static void CreateBootstrapRoot()
        {
            var go = new GameObject("SRD_Verifier_Root");
            var boot = go.AddComponent<SrdViewerBootstrap>();
            boot.serverBaseUrl = BOOTSTRAP_URL;
            boot.roomId = BOOTSTRAP_ROOM; // override the component default "room-1"
            // spacecraftId / scenarioId left empty (component defaults): the host
            // console claims the seat; the viewer only receives mirror_state.
            // The rig / orbit ring / HUD are built by SrdViewerBootstrap.Awake()
            // at runtime (Play mode), so the saved scene only carries this empty
            // root + the component.
            Debug.Log("[SRD-Scene] Added SRD_Verifier_Root + SrdViewerBootstrap (server=" + boot.serverBaseUrl + ", room=" + boot.roomId + ").");
        }

        // Persistent material assets (not in-memory `new Material`) so the SAVED
        // scene keeps valid material references on reload — an in-memory material
        // would show as "Missing (Material)" after the scene reopens.
        static void EnsureMaterials(out Material starMat, out Material earthMat)
        {
            EnsureFolder(MAT_DIR);

            // --- starfield: white, unlit ---
            starMat = AssetDatabase.LoadAssetAtPath<Material>(MAT_STAR_PATH);
            if (starMat == null)
            {
                var sh = Shader.Find("Universal Render Pipeline/Unlit");
                if (sh == null) sh = Shader.Find("Sprites/Default");
                starMat = new Material(sh) { name = "Starfield" };
                if (sh.name == "Universal Render Pipeline/Unlit") starMat.SetColor("_BaseColor", Color.white);
                else starMat.SetColor("_Color", Color.white); // Sprites/Default fallback
                AssetDatabase.CreateAsset(starMat, MAT_STAR_PATH);
            }

            // --- Earth placeholder: dark blue-grey, URP Lit so the Sun carves a terminator ---
            earthMat = AssetDatabase.LoadAssetAtPath<Material>(MAT_EARTH_PATH);
            if (earthMat == null)
            {
                var sh = Shader.Find("Universal Render Pipeline/Lit");
                if (sh == null) sh = Shader.Find("Standard");
                earthMat = new Material(sh) { name = "Earth_Placeholder" };
                var baseColor = new Color(0.09f, 0.13f, 0.24f, 1f);
                if (sh.name == "Universal Render Pipeline/Lit")
                {
                    earthMat.SetColor("_BaseColor", baseColor);
                    earthMat.SetFloat("_Metallic", 0f);
                    earthMat.SetFloat("_Smoothness", 0.08f);
                }
                else // Standard fallback
                {
                    earthMat.SetColor("_Color", baseColor);
                    earthMat.SetFloat("_Glossiness", 0.08f);
                }
                AssetDatabase.CreateAsset(earthMat, MAT_EARTH_PATH);
            }
        }

        static void CreateStarfield(Material starMat)
        {
            var go = new GameObject("Starfield");
            var ps = go.AddComponent<ParticleSystem>();

            var main = ps.main;
            main.playOnAwake = true;
            main.loop = false;             // emit the full batch once at t=0 -> static field
            main.duration = 0.1f;
            // NOTE: MainModule.startCount (the "Initial" emit count) was removed in Unity 6.
            // The equivalent is an emission BURST at t=0 — same static one-shot batch.
            main.startLifetime = 100000f;  // effectively immortal (static stars)
            main.startSpeed = 0f;          // no motion
            main.startSize = 0.02f;        // per task
            main.startColor = new Color(1f, 1f, 1f, 0.85f);
            main.simulationSpace = ParticleSystemSimulationSpace.World;

            var emission = ps.emission;
            emission.rateOverTime = 0;     // no continuous emission
            // 2000 stars in a single burst at t=0 (replaces MainModule.startCount = 2000).
            // Burst count is Int16 (max 32767), so 2000 fits.
            emission.SetBursts(new ParticleSystem.Burst[]
            {
                new ParticleSystem.Burst(0f, 2000)
            });

            var shape = ps.shape;
            shape.enabled = true;
            shape.shapeType = ParticleSystemShapeType.Sphere;
            shape.radius = 150f;           // a shell enclosing the scene; camera is inside
            shape.position = Vector3.zero;
            shape.scale = Vector3.one;

            // ParticleSystemRenderer is a SEPARATE component (ps.render does not exist).
            var render = ps.GetComponent<ParticleSystemRenderer>();
            render.renderMode = ParticleSystemRenderMode.Billboard;
            render.sortMode = ParticleSystemSortMode.None;
            render.material = starMat;
        }

        static void CreateEarthPlaceholder(Material earthMat)
        {
            // PLACEHOLDER: a large dark sphere whose surface curves under the
            // satellite at the origin. A later lane swaps this in for a real
            // textured Earth model.
            var earth = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            earth.name = "Earth_PLACEHOLDER";

            // The primitive sphere has radius 0.5; scale 80 -> radius 40. Centering
            // at (0, -40, 0) puts the "north pole" surface right at the origin so
            // the horizon curves below the satellite.
            earth.transform.position = new Vector3(0f, -40f, 0f);
            earth.transform.localScale = Vector3.one * 80f;

            var col = earth.GetComponent<Collider>();
            if (col != null) UnityEngine.Object.DestroyImmediate(col); // static display, no physics needed

            earth.GetComponent<MeshRenderer>().sharedMaterial = earthMat;
        }

        // Returns true if the SRD prefab was found AND it contributes a camera.
        // If the plugin isn't imported, logs a clear message and skips (the
        // scene stays fully buildable without it).
        static bool TryAddSrDisplayManager(GameObject myCamera, out GameObject srRoot)
        {
            srRoot = null;

            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(SRD_PREFAB_PATH);
            if (prefab == null)
            {
                Debug.LogWarning("[SRD-Scene] Sony SRDisplayManager.prefab NOT found at " + SRD_PREFAB_PATH +
                                 ". The Sony SRD plugin is not imported yet — SKIPPED. " +
                                 "Import the .unitypackage and RE-RUN this menu item to add volumetric stereo/crosstalk.");
                return false;
            }

            var root = PrefabUtility.InstantiatePrefab(prefab) as GameObject;
            if (root == null)
            {
                Debug.LogError("[SRD-Scene] Failed to instantiate SRDisplayManager prefab from " + SRD_PREFAB_PATH);
                return false;
            }

            srRoot = root;
            var cams = root.GetComponentsInChildren<Camera>(true);
            Debug.Log("[SRD-Scene] Added Sony SRDisplayManager (" + cams.Length + " camera(s)) at position " + root.transform.position +
                      ". It provides the volumetric stereo + crosstalk SRD pipeline.");
            return cams.Length > 0;
        }

        // ====================================================================
        //  Self-verification
        // ====================================================================

        static List<(string label, bool pass)> VerifyScene(bool hasSrdCam)
        {
            var r = new List<(string, bool)>();

            // 1. URP pipeline assigned.
            var rp = QualitySettings.renderPipeline;
            var urpRp = rp as UniversalRenderPipelineAsset;
            r.Add(("URP pipeline asset assigned to QualitySettings.renderPipeline", urpRp != null));

            // 2. A camera exists (the Main Camera, or the SRD stereo cameras).
            var anyCam = UnityEngine.Object.FindObjectOfType<Camera>();
            string camDesc = hasSrdCam ? "SRD stereo camera(s)" : "Main Camera";
            r.Add(("Camera present (" + camDesc + ")", anyCam != null));

            // 3. Bootstrap root + component.
            var boot = UnityEngine.Object.FindObjectOfType<SrdViewerBootstrap>();
            bool bootOk = boot != null && boot.gameObject.name == "SRD_Verifier_Root";
            r.Add(("SRD_Verifier_Root + SrdViewerBootstrap present", bootOk));

            // 4. Sun (any directional light).
            r.Add(("Sun (directional light) present", FindSun() != null));

            // 5. Earth placeholder.
            r.Add(("Earth_PLACEHOLDER sphere present", GameObject.Find("Earth_PLACEHOLDER") != null));

            // 6. Starfield.
            r.Add(("Starfield (particle system) present", UnityEngine.Object.FindObjectOfType<ParticleSystem>() != null));

            // 7. Saved scene asset exists in the asset database.
            r.Add(("Scene saved to " + SCENE_PATH, AssetDatabase.LoadAssetAtPath<SceneAsset>(SCENE_PATH) != null));

            return r;
        }

        static Light FindSun()
        {
            foreach (var l in UnityEngine.Object.FindObjectsOfType<Light>())
                if (l.type == LightType.Directional) return l;
            return null;
        }

        static void PrintChecklist(List<(string label, bool pass)> results)
        {
            int passed = 0;
            Debug.Log("[SRD-Scene] ---- Post-build VERIFY checklist ----");
            foreach (var (label, p) in results)
            {
                if (p) passed++;
                Debug.Log(p ? "  [PASS] " + label : "  [FAIL] " + label);
            }
            Debug.Log("[SRD-Scene] ---- END checklist ----");
            if (passed == results.Count)
                Debug.Log("[SRD-Scene] ===== SRD DEMO SCENE BUILD: ALL CHECKS PASSED (" + passed + "/" + results.Count + ") =====");
            else
                Debug.LogError("[SRD-Scene] ===== SRD DEMO SCENE BUILD: FAILED (" + passed + " passed, " + (results.Count - passed) + " failed) =====");
        }

        // Re-open the scene from disk to prove the SAVE persisted everything,
        // then re-check the critical items. Non-fatal (a failure here only
        // downgrades confidence; the in-memory verify already passed).
        static void ReloadAndVerifyPersistence()
        {
            try
            {
                var reloaded = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
                if (!reloaded.IsValid())
                {
                    Debug.LogWarning("[SRD-Scene] Persistence reload returned an invalid scene; skipping disk re-verify.");
                    return;
                }

                bool urpOk   = (QualitySettings.renderPipeline as UniversalRenderPipelineAsset) != null;
                var boot     = UnityEngine.Object.FindObjectOfType<SrdViewerBootstrap>();
                bool bootOk  = boot != null && boot.gameObject.name == "SRD_Verifier_Root";
                var cam      = UnityEngine.Object.FindObjectOfType<Camera>();
                var sun      = FindSun();

                Debug.Log("[SRD-Scene] Persistence re-verify (reloaded " + SCENE_PATH + "):" +
                          " URP=" + (urpOk ? "PASS" : "FAIL") +
                          ", SRD_Verifier_Root=" + (bootOk ? "PASS" : "FAIL") +
                          ", camera=" + (cam != null ? "PASS" : "FAIL") +
                          ", Sun=" + (sun != null ? "PASS" : "FAIL") + ".");
            }
            catch (Exception e)
            {
                Debug.LogWarning("[SRD-Scene] Persistence re-verify skipped (non-fatal): " + e.Message);
            }
        }

        // ====================================================================
        //  Helpers
        // ====================================================================

        // Recursively ensure a folder path exists under Assets/ (idempotent).
        static void EnsureFolder(string path)
        {
            if (AssetDatabase.IsValidFolder(path)) return;
            int slash = path.LastIndexOf('/');
            if (slash <= 0)
            {
                AssetDatabase.CreateFolder("Assets", path);
                return;
            }
            string parent = path.Substring(0, slash);
            string leaf = path.Substring(slash + 1);
            EnsureFolder(parent);
            if (!AssetDatabase.IsValidFolder(path))
                AssetDatabase.CreateFolder(parent, leaf);
        }
    }
}
