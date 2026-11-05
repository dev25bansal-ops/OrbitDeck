// OrbitDeck SRD Viewer — idempotent "ensure the real satellite is in the
// scene" editor menu (SRD-10 companion, 2026-10-17).
//
//   Menu: OrbitDeck / SRD Viewer / Ensure Satellite In Scene
//
// WHY THIS EXISTS SEPARATELY FROM SrdSceneBuilder.BuildDemoScene:
// the full builder rebuilds the ENTIRE scene from scratch, which is correct
// for a clean authoring run but would discard manual scene tweaks that exist
// only in the working tree (e.g. the starfield burst repeatInterval tuning).
// This menu ADDS the satellite rig to the CURRENT scene — the same rig the
// builder's CreateSatelliteRig builds — without touching anything else.
//
// Idempotency: if a SrdSatelliteRenderer already exists in the scene, the
// menu verifies its wiring (satelliteRoot set + meshes + W104 node count)
// and reports, without duplicating anything. Safe to run any number of times.

using System.Collections.Generic;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using OrbitDeck.SrdViewer;
using OrbitDeck.SrdViewer.Editor;

namespace OrbitDeck.SrdViewer.SceneBuilder
{
    public static class SatelliteRigAdder
    {
        const string REF_PATH = "Assets/Import/SatelliteAssetRef.asset";
        const int REQUIRED_NODE_COUNT = 12;

        // MUST stay in lockstep with SrdSatelliteRenderer (REQUIRED_NODE_COUNT
        // + MissingNodeNames), SatelliteGlbImporter.REQUIRED_NODES and
        // w104-manifest.json — enforced cross-language by
        // src/web/tests/unit/w104ContractParity.test.ts.
        static readonly string[] REQUIRED_NODE_NAMES =
        {
            "BUS", "RADIATOR", "RW_1", "RW_2", "RW_3", "RW_4",
            "SOLAR_ARRAY_PORT", "SOLAR_ARRAY_STARBOARD",
            "ST_1_LENS", "ST_2_LENS", "DISH", "LED_BEACON",
        };

        const string SCENE_PATH = "Assets/Scenes/Main.unity";
        const string VOLUME_PROFILE_PATH = "Assets/DefaultVolumeProfile.asset";

        static void EnsurePostProcessingVolume()
        {
            var existingVol = Object.FindAnyObjectByType<UnityEngine.Rendering.Volume>();
            if (existingVol != null && existingVol.sharedProfile != null) return;

            var profile = AssetDatabase.LoadAssetAtPath<UnityEngine.Rendering.VolumeProfile>(VOLUME_PROFILE_PATH);
            if (profile == null) return;

            if (existingVol != null)
            {
                existingVol.sharedProfile = profile;
                return;
            }

            var go = new GameObject("PostProcessingVolume");
            var vol = go.AddComponent<UnityEngine.Rendering.Volume>();
            vol.isGlobal = true;
            vol.priority = 1f;
            vol.sharedProfile = profile;
            Debug.Log("[SatelliteRig] Added PostProcessingVolume with profile: " + profile.name);
        }

        // Batchmode entry point (CI / automation). Opens the committed scene
        // explicitly (batchmode starts with no scene active) then runs the same
        // idempotent add as the menu. In batchmode this SAVES the scene —
        // there is no human to save it. This is the SURGICAL path that adds the
        // real satellite to the existing scene without regenerating the whole
        // thing (a full BuildDemoScene re-run would discard manual scene tweaks
        // that exist only in the working tree).
        public static void EnsureSatelliteInSceneBatch()
        {
            var scene = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
            if (!scene.IsValid())
            {
                Debug.LogError("[SatelliteRig] could not open " + SCENE_PATH + " in batchmode.");
                if (Application.isBatchMode) { EditorApplication.Exit(1); }
                return;
            }
            EnsureSatelliteInScene();
        }

        [MenuItem("OrbitDeck/SRD Viewer/Ensure Satellite In Scene")]
        public static void EnsureSatelliteInScene()
        {
            EnsurePostProcessingVolume();

            var existing = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (existing != null)
            {
                int existingNodes = existing.satelliteRoot != null
                    ? CountW104Nodes(existing.satelliteRoot) : 0;
                bool ok = existing.satelliteRoot != null &&
                          existing.satelliteRoot.GetComponentsInChildren<MeshRenderer>(true).Length > 0;
                Debug.Log("[SatelliteRig] SrdSatelliteRenderer already on '" + existing.gameObject.name +
                          "' — satelliteRoot=" + (ok ? existing.satelliteRoot.name : "MISSING") +
                          ", W104 nodes " + existingNodes + "/" + REQUIRED_NODE_COUNT + ".");
                if (!ok)
                {
                    Debug.LogWarning("[SatelliteRig] existing renderer has no satellite root — re-run the " +
                                     "W104 import menu (OrbitDeck/SRD Viewer/Import Satellite GLB + Verify W104) " +
                                     "then this menu again.");
                }
                if (Application.isBatchMode)
                {
                    EditorSceneManager.MarkSceneDirty(EditorSceneManager.GetActiveScene());
                    EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene());
                    AssetDatabase.SaveAssets();
                    Debug.Log("[SatelliteRig] (batchmode) scene SAVED with PostProcessingVolume.");
                }
                return;
            }

            var refAsset = AssetDatabase.LoadAssetAtPath<SatelliteAssetRef>(REF_PATH);
            if (refAsset == null || !refAsset.verified || refAsset.satelliteAsset == null)
            {
                Debug.LogError("[SatelliteRig] " + REF_PATH + " is missing or unverified (verified=" +
                               (refAsset != null ? refAsset.verified.ToString() : "n/a") + "). Run the W104 " +
                               "import menu first. The scene was NOT modified.");
                return;
            }

            var rig = new GameObject("[SatelliteRig]");
            rig.transform.localPosition = new Vector3(0f, 0.08f, 0.065f);
            var renderer = rig.AddComponent<SrdSatelliteRenderer>();
            renderer.worldUnitsPerMeter = 0.055f;
            rig.AddComponent<SrdInspectionController>();
            rig.AddComponent<SrdSubsystemCallouts>();
            rig.AddComponent<SrdTelemetrySimulator>();
            rig.AddComponent<SrdAudioManager>();

            var satellite = (GameObject)PrefabUtility.InstantiatePrefab(refAsset.satelliteAsset);
            satellite.name = "Satellite";
            satellite.transform.SetParent(rig.transform, false);
            // Contract (SatelliteAssetRef.cs:13-15): instance stays at scale 1;
            // the renderer's worldUnitsPerMeter owns display scale (applied in
            // SrdSatelliteRenderer.Awake, SRD-11).
            satellite.transform.localScale = Vector3.one;
            renderer.satelliteRoot = satellite.transform;

            int nodes = CountW104Nodes(satellite.transform);
            EnsurePostProcessingVolume();
            if (Application.isBatchMode)
            {
                // Batchmode/CI callers expect the result persisted (there is no
                // human to save it); the interactive menu leaves the scene
                // dirty and unmodified-by-save so the change is reviewable.
                EditorSceneManager.MarkSceneDirty(EditorSceneManager.GetActiveScene());
                EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene());
                AssetDatabase.SaveAssets();
                Debug.Log("[SatelliteRig] (batchmode) scene SAVED with the real satellite: " +
                          satellite.name + " under " + rig.name + ", W104 nodes " + nodes + "/" +
                          REQUIRED_NODE_COUNT + ".");
            }
            else
            {
                EditorSceneManager.MarkSceneDirty(EditorSceneManager.GetActiveScene());
                Debug.Log("[SatelliteRig] Added real satellite to the current scene: " + satellite.name +
                          " under " + rig.name + ", W104 nodes " + nodes + "/" + REQUIRED_NODE_COUNT + ". " +
                          "SAVE THE SCENE to keep it (File > Save Scene).");
            }
        }

        static int CountW104Nodes(Transform root)
        {
            var names = new HashSet<string>();
            var stack = new Stack<Transform>();
            stack.Push(root);
            while (stack.Count > 0)
            {
                var t = stack.Pop();
                names.Add(t.name);
                for (int i = 0; i < t.childCount; i++) stack.Push(t.GetChild(i));
            }
            int found = 0;
            foreach (var n in REQUIRED_NODE_NAMES)
                if (names.Contains(n)) found++;
            return found;
        }
    }
}
