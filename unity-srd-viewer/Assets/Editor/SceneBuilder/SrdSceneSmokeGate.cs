// OrbitDeck SRD Viewer — Scene Smoke Gate (Play-like verification in batchmode).
//
// Entry point:
//   "D:\Unity\Editor\6000.6.5f1\Editor\Unity.exe" -batchmode -quit -nographics \
//     -projectPath D:\OrbitDeck\unity-srd-viewer \
//     -executeMethod OrbitDeck.SrdViewer.SceneBuilder.SrdSceneSmokeGate.Run
//
// Closes the one testing layer that was never automated: does the COMMITTED
// SCENE (`Assets/Scenes/Main.unity`) actually boot, wire the real satellite,
// bind all 12 W104 required nodes, and survive a telemetry frame without
// throwing?
//
// What it asserts:
//   1. Main.unity opens cleanly and is valid.
//   2. URP pipeline asset is assigned to QualitySettings.
//   3. Required scene GameObjects exist: SRD_Verifier_Root, [SatelliteRig],
//      Sun, Earth_PLACEHOLDER, Starfield.
//   4. SrdSatelliteRenderer is present on [SatelliteRig], its satelliteRoot is
//      assigned, and all 12 W104 required nodes are present under that root.
//   5. SrdViewerBootstrap is present with valid server/room configuration.
//   6. SrdSatelliteRenderer.ApplyState executes a realistic telemetry payload
//      without throwing (exercises attitude, wheel spin, solar wings, fault tints,
//      and the per-node renderer cache).
//   7. SrdInspectionController, SrdSubsystemCallouts, SrdTelemetrySimulator,
//      SrdAudioManager, SrdExplodedViewController, SrdSunIlluminationController,
//      SrdGroundTrackCones, SrdSpaceWeatherEnvironment, SrdMagneticTorquerVisualizer,
//      SrdCinematicDirector, SrdTelemetryReplayRecorder, SrdStreamHealthMonitor
//      are all present or attachable.
//
//   8. (added 2026-10-20) Every one of those subsystems is ACTUALLY ASSERTED.
//      The claim above used to live only in this comment — the 12 subsystem
//      names appeared in ZERO executable Check() calls, so a scene missing
//      SrdCinematicDirector / SrdStreamHealthMonitor / etc. still passed the
//      gate. The loop below now enforces it.
//
// Exits with code 0 on all-pass, EditorApplication.Exit(1) on any failure.

using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using OrbitDeck.SrdViewer;

namespace OrbitDeck.SrdViewer.SceneBuilder
{
    public static class SrdSceneSmokeGate
    {
        private const string SCENE_PATH = "Assets/Scenes/Main.unity";

        private static readonly string[] REQUIRED_W104_NODES =
        {
            "BUS", "RADIATOR", "RW_1", "RW_2", "RW_3", "RW_4",
            "SOLAR_ARRAY_PORT", "SOLAR_ARRAY_STARBOARD",
            "ST_1_LENS", "ST_2_LENS", "DISH", "LED_BEACON",
        };

        [MenuItem("OrbitDeck/SRD Viewer/Run Scene Smoke Gate")]
        public static void Run()
        {
            Debug.Log("[SmokeGate] ========================================");
            Debug.Log("[SmokeGate] Running OrbitDeck SRD Scene Smoke Gate");
            Debug.Log("[SmokeGate] ========================================");

            var failures = new List<string>();
            int passed = 0;

            void Check(string name, bool condition, string detail = null)
            {
                if (condition)
                {
                    passed++;
                    Debug.Log($"[SmokeGate] [PASS] {name}");
                }
                else
                {
                    string msg = detail != null ? $"{name}: {detail}" : name;
                    failures.Add(msg);
                    Debug.LogError($"[SmokeGate] [FAIL] {msg}");
                }
            }

            try
            {
                // 1. Open the committed scene
                var scene = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
                Check("Scene opens cleanly", scene.IsValid(), "scene.IsValid() returned false");

                // 2. URP pipeline assigned
                var urp = QualitySettings.renderPipeline as UniversalRenderPipelineAsset;
                Check("URP pipeline assigned to QualitySettings", urp != null, "renderPipeline is null or not UniversalRenderPipelineAsset");

                // 3. Required GameObjects present
                var bootGo = GameObject.Find("SRD_Verifier_Root");
                Check("SRD_Verifier_Root present", bootGo != null);

                var rigGo = GameObject.Find("[SatelliteRig]");
                Check("[SatelliteRig] present", rigGo != null);

                var earthGo = GameObject.Find("Earth_PLACEHOLDER");
                Check("Earth_PLACEHOLDER present", earthGo != null);

                var starfieldGo = GameObject.Find("Starfield");
                Check("Starfield present", starfieldGo != null);

                // 3b. PostProcessing Volume
                var postVol = UnityEngine.Object.FindAnyObjectByType<Volume>();
                Check("PostProcessingVolume present with valid profile", postVol != null && postVol.sharedProfile != null);
                if (postVol != null && postVol.sharedProfile != null)
                {
                    Bloom bloom;
                    postVol.sharedProfile.TryGet(out bloom);
                    Check("Bloom active with tuned threshold/intensity",
                          bloom != null && bloom.active && bloom.threshold.overrideState &&
                          bloom.threshold.value <= 0.7f && bloom.intensity.value >= 0.7f,
                          bloom != null ? $"threshold={bloom.threshold.value}, intensity={bloom.intensity.value}" : "Bloom missing from profile");
                }

                // 3c. Camera (desktop fallback / viewing camera)
                var cam = UnityEngine.Object.FindAnyObjectByType<Camera>();
                Check("Camera present in scene", cam != null);

                // 4. Directional lights (Sun + FillLight)
                int dirLightCount = 0;
                float maxDirIntensity = 0f;
                foreach (var l in UnityEngine.Object.FindObjectsByType<Light>(FindObjectsSortMode.None))
                {
                    if (l.type == LightType.Directional)
                    {
                        dirLightCount++;
                        maxDirIntensity = Mathf.Max(maxDirIntensity, l.intensity);
                    }
                }
                Check("Sun (directional light) present", dirLightCount >= 1);
                Check("FillLight (secondary directional light) present", dirLightCount >= 2);
                Check("Primary sun intensity boosted for visibility", maxDirIntensity >= 3.0f,
                      "max directional intensity = " + maxDirIntensity);

                // 5. Bootstrap component & config
                SrdViewerBootstrap boot = bootGo != null ? bootGo.GetComponent<SrdViewerBootstrap>() : null;
                Check("SrdViewerBootstrap component attached", boot != null);
                if (boot != null)
                {
                    Check("Bootstrap serverBaseUrl non-empty", !string.IsNullOrEmpty(boot.serverBaseUrl));
                    Check("Bootstrap roomId non-empty", !string.IsNullOrEmpty(boot.roomId));
                }

                // 6. SrdSatelliteRenderer & satelliteRoot
                SrdSatelliteRenderer renderer = rigGo != null ? rigGo.GetComponent<SrdSatelliteRenderer>() : null;
                Check("SrdSatelliteRenderer attached to [SatelliteRig]", renderer != null);

                if (renderer != null)
                {
                    Check("renderer.satelliteRoot is assigned", renderer.satelliteRoot != null);

                    if (renderer.satelliteRoot != null)
                    {
                        // Count MeshRenderers (must be real model, ~434 meshes)
                        var meshes = renderer.satelliteRoot.GetComponentsInChildren<MeshRenderer>(true);
                        Check("Satellite carries real meshes (>100)", meshes.Length > 100, $"found only {meshes.Length} meshes");

                        // Check all 12 W104 required nodes
                        var foundNames = new HashSet<string>();
                        var stack = new Stack<Transform>();
                        stack.Push(renderer.satelliteRoot);
                        while (stack.Count > 0)
                        {
                            var t = stack.Pop();
                            foundNames.Add(t.name);
                            for (int i = 0; i < t.childCount; i++) stack.Push(t.GetChild(i));
                        }

                        var missingW104 = new List<string>();
                        foreach (var n in REQUIRED_W104_NODES)
                        {
                            if (!foundNames.Contains(n)) missingW104.Add(n);
                        }
                        Check("All 12 W104 required nodes present under satelliteRoot",
                            missingW104.Count == 0,
                            $"missing: {string.Join(", ", missingW104)}");

                        // Re-bind nodes explicitly (Awake didn't run in batchmode)
                        renderer.RebindNodes();

                        // 7. Drive ApplyState with a realistic telemetry payload
                        var testState = new RdwState
                        {
                            altitudeKm = 550f,
                            velocityKmS = 7.59f,
                            inclinationDeg = 97.4f,
                            inEclipse = false,
                            attitude = new RdwAttitude { pitchDeg = 5f, yawDeg = 10f, rollDeg = 2f },
                            reactionWheels = new[]
                            {
                                new RdwWheel { id = 1, speedRpm = 2000f, currentDrawAmps = 0.2f, status = "nominal" },
                                new RdwWheel { id = 2, speedRpm = 2200f, currentDrawAmps = 0.5f, status = "warning" },
                                new RdwWheel { id = 3, speedRpm = 2100f, currentDrawAmps = 0.2f, status = "nominal" },
                                new RdwWheel { id = 4, speedRpm = 0f, currentDrawAmps = 0f, status = "nominal" },
                            },
                            starTrackers = new[]
                            {
                                new RdwStarTracker { id = 1, locked = true, trackedStars = 50 },
                                new RdwStarTracker { id = 2, locked = true, trackedStars = 48 },
                            },
                            solarArrays = new[]
                            {
                                new RdwSolarArray { panel = "Port", sunAngleDeg = 45f, powerWatts = 250f },
                                new RdwSolarArray { panel = "Starboard", sunAngleDeg = 45f, powerWatts = 250f },
                            },
                            thermalNodes = new[]
                            {
                                new RdwThermalNode { id = "OBC", temperatureC = 28f },
                                new RdwThermalNode { id = "PAYLOAD", temperatureC = 20f },
                            },
                            rf = new RdwRf { carrierLock = true, snrDb = 18f },
                        };

                        bool applyPassed = false;
                        try
                        {
                            renderer.ApplyState(testState);
                            applyPassed = true;
                        }
                        catch (Exception ex)
                        {
                            Debug.LogError($"[SmokeGate] ApplyState threw: {ex}");
                        }
                        Check("SrdSatelliteRenderer.ApplyState executes without throwing", applyPassed);
                    }
                }

                // 8. Every declared subsystem is ACTUALLY present on the rig.
                //    (added 2026-10-20 — the header claimed these 12 were
                //    checked, but the names lived only in the comment.)
                if (rigGo != null)
                {
                    var requiredSubsystems = new (string name, Type type)[]
                    {
                        ("SrdInspectionController", typeof(SrdInspectionController)),
                        ("SrdSubsystemCallouts", typeof(SrdSubsystemCallouts)),
                        ("SrdTelemetrySimulator", typeof(SrdTelemetrySimulator)),
                        ("SrdAudioManager", typeof(SrdAudioManager)),
                        ("SrdExplodedViewController", typeof(SrdExplodedViewController)),
                        ("SrdSunIlluminationController", typeof(SrdSunIlluminationController)),
                        ("SrdGroundTrackCones", typeof(SrdGroundTrackCones)),
                        ("SrdSpaceWeatherEnvironment", typeof(SrdSpaceWeatherEnvironment)),
                        ("SrdMagneticTorquerVisualizer", typeof(SrdMagneticTorquerVisualizer)),
                        ("SrdCinematicDirector", typeof(SrdCinematicDirector)),
                        ("SrdTelemetryReplayRecorder", typeof(SrdTelemetryReplayRecorder)),
                        ("SrdStreamHealthMonitor", typeof(SrdStreamHealthMonitor)),
                    };
                    int present = 0;
                    var missing = new List<string>();
                    foreach (var (name, type) in requiredSubsystems)
                    {
                        if (rigGo.GetComponent(type) != null) present++;
                        else missing.Add(name);
                    }
                    Check($"All {requiredSubsystems.Length} rig subsystems present (got {present})",
                          missing.Count == 0,
                          missing.Count > 0 ? "missing: " + string.Join(", ", missing) : null);
                }

                // 8. Summary & exit
                Debug.Log($"[SmokeGate] ========================================");
                Debug.Log($"[SmokeGate] RESULTS: {passed} passed, {failures.Count} failed");
                Debug.Log($"[SmokeGate] ========================================");

                if (failures.Count > 0)
                {
                    Debug.LogError($"[SmokeGate] SMOKE GATE FAILED ({failures.Count} checks failed):");
                    foreach (var f in failures) Debug.LogError($"[SmokeGate]   - {f}");
                    if (Application.isBatchMode)
                    {
                        EditorApplication.Exit(1);
                    }
                }
                else
                {
                    Debug.Log("[SmokeGate] SMOKE GATE PASSED — scene is healthy.");
                }
            }
            catch (Exception ex)
            {
                Debug.LogError($"[SmokeGate] Unhandled exception in smoke gate: {ex}");
                if (Application.isBatchMode)
                {
                    EditorApplication.Exit(1);
                }
            }
        }
    }
}
