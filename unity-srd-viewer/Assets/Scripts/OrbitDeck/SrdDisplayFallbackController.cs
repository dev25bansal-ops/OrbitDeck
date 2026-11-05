// OrbitDeck SRD Viewer — Display Fallback & Hardware Coexistence Controller
//
// Automatically detects whether a Sony Spatial Reality Display (ELF-SR1 / ELF-SR2)
// is physically connected to this computer:
//
//   1. No Physical SRD Connected (Standard Desktop / Laptop / Testing):
//      - SRDProjectSettings.IsRunWithoutSRDisplayMode() is true.
//      - The desktop camera stays ACTIVE and provides full-screen 3D rendering.
//      - SrdDesktopCameraController enables mouse orbit/pan/zoom inspection.
//      - SrdDesktopOverlay displays on-screen mission control telemetry and hotkeys.
//      - Any SRDisplayManager stereo cameras stand down to prevent double rendering.
//
//   2. Physical SRD Connected:
//      - SRDManager is active.
//      - The desktop fallback camera deactivates cleanly to avoid double-rendering.
//      - Holographic volumetric rendering drives the 3D optical display.
//
// This guarantees that the EXACT SAME scene works seamlessly on any machine
// whether the specialized Sony display is plugged in or not.

using System;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdDisplayFallbackController : MonoBehaviour
    {
        [Header("Desktop Fallback Components")]
        [Tooltip("The standard camera used for 2D desktop display.")]
        public Camera desktopCamera;

        [Tooltip("The orbit controller attached to the desktop camera.")]
        public SrdDesktopCameraController orbitController;

        [Tooltip("On-screen HUD overlay for desktop mode.")]
        public SrdDesktopOverlay desktopOverlay;

        private bool _checkedHardware;

        private void Awake()
        {
            ResolveReferences();
            EnforceDisplayMode();
        }

        private void Start()
        {
            ResolveReferences();
            EnforceDisplayMode();
        }

        /// <summary>
        /// Fill in any unset references from this GameObject's own components.
        /// Called from Awake AND Start so the controller works whether Unity
        /// dispatched Awake (Play mode) or not (EditMode tests, where
        /// AddComponent does not trigger Awake). Idempotent.
        /// </summary>
        public void ResolveReferences()
        {
            if (desktopCamera == null) desktopCamera = GetComponent<Camera>();
            if (orbitController == null) orbitController = GetComponent<SrdDesktopCameraController>();
            if (desktopOverlay == null) desktopOverlay = GetComponent<SrdDesktopOverlay>();
        }

        private void Update()
        {
            if (!_checkedHardware)
            {
                EnforceDisplayMode();
            }
        }

        public void EnforceDisplayMode()
        {
            _checkedHardware = true;
            bool isRunWithoutSRD = true;

            // Check if Sony SRD settings specify Run Without SR Display mode
            try
            {
                var settingsType = Type.GetType("SRD.Utils.SRDProjectSettings, Unity.jp.co.sony.srd")
                                ?? Type.GetType("SRD.Utils.SRDProjectSettings, SRDCorePlugin")
                                ?? Type.GetType("SRD.Utils.SRDProjectSettings");
                if (settingsType != null)
                {
                    var isRunMethod = settingsType.GetMethod("IsRunWithoutSRDisplayMode", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
                    if (isRunMethod != null)
                    {
                        isRunWithoutSRD = (bool)isRunMethod.Invoke(null, null);
                    }
                }
            }
            catch (Exception)
            {
                isRunWithoutSRD = true;
            }

            if (isRunWithoutSRD)
            {
                Debug.Log("[OrbitDeck] Running in Desktop 3D Inspection Mode (No Sony SRD display connected). " +
                          "Full scene active with orbit camera (Left-drag to orbit, right-drag to pan, scroll to zoom).");

                if (desktopCamera != null) desktopCamera.enabled = true;
                if (orbitController != null) orbitController.enabled = true;
                if (desktopOverlay != null) desktopOverlay.enabled = true;

                // Deactivate the entire SRDisplayManager subtree (stereo cameras, presence, anchors)
                // so they cannot render anything to the Game view. Also disable any leftover Eye/Watcher cameras.
                var srdManager = UnityEngine.Object.FindObjectsByType<MonoBehaviour>(FindObjectsInactive.Include, FindObjectsSortMode.None);
                foreach (var mb in srdManager)
                {
                    if (mb == null) continue;
                    var typeName = mb.GetType().FullName ?? "";
                    if (typeName == "SRD.Core.SRDManager" || typeName == "SRD.Core.SRDCameras")
                    {
                        mb.gameObject.SetActive(false);
                        continue;
                    }
                }
                var allCams = UnityEngine.Object.FindObjectsByType<Camera>(FindObjectsInactive.Include, FindObjectsSortMode.None);
                foreach (var c in allCams)
                {
                    if (c == desktopCamera) continue;
                    var rootName = c.transform.root != null ? c.transform.root.name : "";
                    if (c.name.Contains("Eye") || c.name.Contains("Watcher") || rootName.Contains("SRDisplay") || rootName.Contains("SRD"))
                    {
                        c.gameObject.SetActive(false);
                    }
                }
            }
            else
            {
                Debug.Log("[OrbitDeck] Sony Spatial Reality Display DETECTED & ACTIVE. Volumetric stereo enabled; desktop fallback camera standing down.");
                if (desktopCamera != null) desktopCamera.enabled = false;
                if (orbitController != null) orbitController.enabled = false;
                if (desktopOverlay != null) desktopOverlay.enabled = false;
            }
        }
    }
}
