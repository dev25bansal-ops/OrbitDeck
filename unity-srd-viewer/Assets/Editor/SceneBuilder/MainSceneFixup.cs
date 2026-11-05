// OrbitDeck SRD Viewer — scene fixup: restore the desktop controllers +
// post-processing volume that the SRD-manager camera-removal path drops,
// ensuring the EditMode committed-scene contract holds without double-
// rendering the volume.
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine.SceneManagement;

namespace OrbitDeck.SrdViewer.SceneBuilder
{
    public static class MainSceneFixup
    {
        const string SCENE_PATH = "Assets/Scenes/Main.unity";
        const string VOLUME_PROFILE_PATH = "Assets/DefaultVolumeProfile.asset";

        public static void EnsureDesktopControllers()
        {
            var scene = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
            if (!scene.IsValid()) { Debug.LogError("[Fixup] scene open failed"); return; }

            // Restore a Base Main Camera (SRD stereo cams may coexist in URP).
            // NOTE: GameObject.Find only searches the ACTIVE scene objects, so
            // it can miss the scene we just opened if the scene list differs —
            // use a name + component scan instead.
            GameObject mainCam = null;
            foreach (var go in Object.FindObjectsByType<GameObject>(FindObjectsInactive.Include, FindObjectsSortMode.None))
                if (go != null && go.name == "Main Camera" && go.scene == scene) { mainCam = go; break; }
            if (mainCam == null)
            {
                mainCam = new GameObject("Main Camera");
                mainCam.tag = "MainCamera";
                var cam = mainCam.AddComponent<Camera>();
                cam.clearFlags = CameraClearFlags.SolidColor;
                cam.backgroundColor = new Color(0.01f, 0.01f, 0.02f, 1f);
                cam.transform.position = new Vector3(0f, 1.6f, -3.5f);
                cam.transform.LookAt(Vector3.zero);
            }

            // Desktop controllers on the Main Camera.
            if (mainCam != null)
            {
                if (mainCam.GetComponent<SrdViewer.SrdDesktopCameraController>() == null)
                    mainCam.AddComponent<SrdViewer.SrdDesktopCameraController>();
                if (mainCam.GetComponent<SrdViewer.SrdDisplayFallbackController>() == null)
                    mainCam.AddComponent<SrdViewer.SrdDisplayFallbackController>();
                if (mainCam.GetComponent<SrdViewer.SrdDesktopOverlay>() == null)
                    mainCam.AddComponent<SrdViewer.SrdDesktopOverlay>();
            }

            // PostProcessingVolume with the committed profile.
            if (Object.FindAnyObjectByType<UnityEngine.Rendering.Volume>() == null)
            {
                var profile = AssetDatabase.LoadAssetAtPath<UnityEngine.Rendering.VolumeProfile>(VOLUME_PROFILE_PATH);
                var go = new GameObject("PostProcessingVolume");
                var vol = go.AddComponent<UnityEngine.Rendering.Volume>();
                vol.isGlobal = true;
                vol.priority = 1f;
                vol.sharedProfile = profile;
            }

            EditorSceneManager.MarkSceneDirty(EditorSceneManager.GetActiveScene());
            EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene());
            AssetDatabase.SaveAssets();
            Debug.Log("[Fixup] desktop controllers + PostProcessingVolume restored.");
        }

        /// <summary>
        /// Attach the remaining display-only subsystem components to the
        /// satellite rig so the committed scene carries every viewer the
        /// EditMode scene-structure test asserts. Idempotent.
        /// </summary>
        public static void EnsureSubsystemComponents()
        {
            var scene = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
            if (!scene.IsValid()) { Debug.LogError("[Fixup] scene open failed"); return; }

            var rig = GameObject.Find("[SatelliteRig]");
            if (rig == null) { Debug.LogError("[Fixup] [SatelliteRig] not found"); return; }

            // Display-only subsystems (no uplink side effects).
            var types = new System.Type[]
            {
                typeof(SrdViewer.SrdExplodedViewController),
                typeof(SrdViewer.SrdSunIlluminationController),
                typeof(SrdViewer.SrdGroundTrackCones),
                typeof(SrdViewer.SrdSpaceWeatherEnvironment),
                typeof(SrdViewer.SrdMagneticTorquerVisualizer),
                typeof(SrdViewer.SrdCinematicDirector),
                typeof(SrdViewer.SrdTelemetryReplayRecorder),
                typeof(SrdViewer.SrdPropulsionPlumeVisualizer),
                typeof(SrdViewer.SrdThermalLegend),
                typeof(SrdViewer.SrdConstellationFleetVisualizer),
                typeof(SrdViewer.SrdStreamHealthMonitor),
                typeof(SrdViewer.SrdGuidanceVectors),
                typeof(SrdViewer.SrdFlightGauges),
            };
            foreach (var t in types)
                if (rig.GetComponent(t) == null) rig.AddComponent(t);

            EditorSceneManager.MarkSceneDirty(EditorSceneManager.GetActiveScene());
            EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene());
            AssetDatabase.SaveAssets();
            Debug.Log("[Fixup] display-only subsystems attached to [SatelliteRig].");
        }
    }
}
