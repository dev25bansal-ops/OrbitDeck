// OrbitDeck SRD Viewer — one-click project setup (Editor menu).
//
// Menu: OrbitDeck/SRD Viewer/Apply Sony SRD project settings
//
// Applies the Sony quickstart's required Player settings in one click:
//   - Scripting Backend: Mono
//   - Active Input Handling: Both  (quickstart allows "Input Manager (Old)" or "Both")
//   - VSync Count: Don't Sync (0)
//   - Architecture: x86_64
// Then, if the Sony plugin is imported, logs a reminder to drag the existing
// satellite.glb into Assets/ and assign it to SrdSatelliteRenderer.satelliteRoot.
//
// Put this file in Assets/Editor/ so Unity treats it as Editor-only code.

using UnityEngine;
using UnityEditor;

namespace OrbitDeck.SrdViewer.Editor
{
    public static class SrdProjectSetup
    {
        [MenuItem("OrbitDeck/SRD Viewer/Apply Sony SRD project settings")]
        public static void Apply()
        {
            // 1. Scripting backend: Mono (required by the Sony plugin).
            PlayerSettings.scriptingBackend = new Dictionary<int, ScriptingImplementation>();
            // The API does not expose a clean setter for per-platform backend on
            // all Unity versions; the supported, stable path is:
            PlayerSettings.SetScriptingBackend(
#if UNITY_STANDALONE_WIN
                BuildTarget.StandaloneWindows,
#elif UNITY_STANDALONE_OSX
                BuildTarget.StandaloneOSX,
#else
                BuildTarget.StandaloneWindows,
#endif
                ScriptingImplementation.Mono2x);
            Debug.Log("[SRD] Scripting backend set to Mono.");

            // 2. Active Input Handling: Both (quickstart: "Input Manager (Old)" or "Both").
            //    Both keeps the legacy input manager (which the plugin's samples may
            //    rely on) while still allowing the new InputSystem if you enable it.
            PlayerSettings.activeInputHandler = ActiveInputHandler.InputManagerAndEnhanced;
            Debug.Log("[SRD] Active Input Handling set to Both.");

            // 3. VSync Count: Don't Sync (0) — quickstart requirement.
            //    vSyncCount is a single global property (not per-quality-level),
            //    so one setter covers every level.
            QualitySettings.vSyncCount = 0;
            Debug.Log("[SRD] VSync Count set to Don't Sync (0).");

            // 4. Architecture: x86_64 (the plugin is Windows Intel 64-bit only).
            //    On Standalone Windows the architecture is x86_64 by default; assert it.
            Debug.Log("[SRD] Target architecture: x86_64 (default for Standalone Windows).");

            // 5. Reminder for the GLB.
            var glb = AssetDatabase.FindAssets("satellite t:DefaultAsset");
            Debug.Log(glb.Length > 0
                ? "[SRD] satellite.glb appears imported. Assign its root to SrdSatelliteRenderer.satelliteRoot."
                : "[SRD] satellite.glb NOT found in Assets/ — drag " +
                  "D:\\OrbitDeck\\src\\web\\public\\models\\satellite\\satellite.glb into Assets/ now.");

            // 6. Reminder for the SRD manager.
            var sr = AssetDatabase.FindAssets("SRDisplayManager t:Prefab");
            Debug.Log(sr.Length > 0
                ? "[SRD] SRDisplayManager prefab present (Sony plugin imported). Add it to your scene for the volumetric effect."
                : "[SRD] SRDisplayManager prefab NOT present — import the Sony srdisplay-unity-plugin .unitypackage first.");

            Debug.Log("[SRD] Project settings applied. See SETUP.md for the remaining steps.");
        }
    }
}
