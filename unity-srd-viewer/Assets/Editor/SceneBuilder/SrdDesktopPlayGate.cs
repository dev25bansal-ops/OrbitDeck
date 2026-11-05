// OrbitDeck SRD Viewer — Desktop Play Mode Gate (batchmode).
//
// Entry point:
//   "D:\Unity\Editor\6000.6.5f1\Editor\Unity.exe" -batchmode -quit -nographics \
//     -projectPath D:\OrbitDeck\unity-srd-viewer \
//     -executeMethod OrbitDeck.SrdViewer.SceneBuilder.SrdDesktopPlayGate.Run
//
// Closes the last untested layer: the SrdSceneSmokeGate proves the committed
// scene is structurally healthy, but nothing previously entered PLAY MODE
// headlessly. This gate does exactly what a user pressing the Play button
// does: opens Main.unity, enters play mode, lets the runtime bootstrap
// (SrdViewerBootstrap -> SrdDisplayFallbackController -> SrdDesktopCamera-
// Controller -> SrdTelemetrySimulator -> SrdSatelliteRenderer) run for
// PLAY_FRAMES, then asserts:
//
//   1. The scene's Main Camera exists, is active, and is enabled (the
//      SRD fallback did NOT stand it down, and the Sony plugin did not
//      abort play mode — the old runWithoutSpatialRealityDisplay=0 defect
//      force-quit here).
//   2. SrdDesktopCameraController is attached + enabled on it.
//   3. The 10 Hz offline simulator produced telemetry: the satellite
//      renderer's CurrentDisplayedState is non-null after a few seconds.
//   4. The replay recorder has buffered at least MIN_FRAMES frames.
//   5. No error-level log messages were emitted during play.
//
// Exits 0 on all-pass, 1 on any failure.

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
    public static class SrdDesktopPlayGate
    {
        private const string SCENE_PATH = "Assets/Scenes/Main.unity";
        private const int PLAY_FRAMES = 180;         // ~3 s at 60 fps
        private const int MIN_REPLAY_FRAMES = 10;    // 10 Hz simulator -> ~1 s of frames

        private static bool _running;
        private static int _frameCount;
        private static int _idlePolls;
        private const int MAX_IDLE_POLLS = 1200; // ~20 s grace for play mode to start
        private static readonly List<string> _errors = new List<string>();

        [MenuItem("OrbitDeck/SRD Viewer/Run Desktop Play Gate")]
        public static void Run()
        {
            Debug.Log("[PlayGate] ========================================");
            Debug.Log("[PlayGate] Running OrbitDesk SRD Desktop Play Gate");
            Debug.Log("[PlayGate] ========================================");

            Application.logMessageReceived += OnLog;

            var scene = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
            if (!scene.IsValid())
            {
                Debug.LogError("[PlayGate] [FAIL] Could not open " + SCENE_PATH);
                EditorApplication.Exit(1);
                return;
            }

            _running = true;
            _frameCount = 0;
            EditorApplication.update += PollFrame;
            EditorApplication.playModeStateChanged += OnPlayModeStateChanged;
            EditorApplication.isPlaying = true;
        }

        private static void OnLog(string condition, string stackTrace, LogType type)
        {
            if (type == LogType.Error)
                _errors.Add(condition);
        }

        private static void OnPlayModeStateChanged(PlayModeStateChange state)
        {
            if (state == PlayModeStateChange.EnteredPlayMode)
            {
                Debug.Log("[PlayGate] Entered play mode — letting the scene run " + PLAY_FRAMES + " frames.");
            }
        }

        private static void PollFrame()
        {
            if (!_running) return;

            if (!EditorApplication.isPlaying)
            {
                // Grace period while the editor transitions into play mode. If it
                // never arrives, the Sony plugin (or a compile error) aborted it —
                // the exact defect this gate exists to catch.
                _idlePolls++;
                if (_idlePolls > MAX_IDLE_POLLS)
                {
                    Fail("Play mode never entered within " + MAX_IDLE_POLLS +
                         " polls (the Sony plugin aborted it, or compilation failed). " +
                         _errors.Count + " error(s) captured.");
                }
                return;
            }

            _frameCount++;
            if (_frameCount < PLAY_FRAMES) return;
            _running = false;
            EditorApplication.update -= PollFrame;
            Evaluate();
        }

        private static void Evaluate()
        {
            var failures = new List<string>();
            int passed = 0;

            void Check(string name, bool condition, string detail = null)
            {
                if (condition)
                {
                    passed++;
                    Debug.Log("[PlayGate] [PASS] " + name);
                }
                else
                {
                    failures.Add(detail != null ? name + ": " + detail : name);
                    Debug.LogError("[PlayGate] [FAIL] " + (detail != null ? name + ": " + detail : name));
                }
            }

            // 1. Main Camera alive + enabled
            var camGo = GameObject.Find("Main Camera");
            Check("Main Camera exists in play mode", camGo != null);
            Camera cam = camGo != null ? camGo.GetComponent<Camera>() : null;
            Check("Main Camera active in hierarchy", camGo != null && camGo.activeInHierarchy,
                  camGo != null ? "activeInHierarchy=" + camGo.activeInHierarchy : "GameObject missing");
            Check("Main Camera component enabled", cam != null && cam.enabled,
                  cam != null ? "enabled=" + cam.enabled : "Camera component missing");
            var urpData = camGo != null ? camGo.GetComponent<UniversalAdditionalCameraData>() : null;
            Check("Main Camera is a URP Base camera", urpData != null && urpData.renderType == CameraRenderType.Base);

            // 2. Desktop orbit controller live
            var orbit = camGo != null ? camGo.GetComponent<SrdDesktopCameraController>() : null;
            Check("SrdDesktopCameraController attached + enabled", orbit != null && orbit.enabled);
            if (orbit != null)
            {
                // TIGHTENED 2026-10-20: the tolerance was 1.5 m — 4x the
                // camera's 0.374 m working distance — so it passed even when
                // the camera was 1.5 m off the authored hero pose. That is
                // exactly what the yaw-sign defect produced (the camera aimed
                // 155 deg AWAY from the satellite, so the satellite was never
                // in frame). The check now pins BOTH the position (within
                // 5 cm) and the AIM (the camera must actually look at the
                // focus point), which is what the defect broke.
                float posErr = (orbit.transform.position - orbit.defaultHeroPosition).magnitude;
                Check("Orbit camera is at the authored hero position",
                      posErr < 0.05f,
                      "pos=" + orbit.transform.position + " hero=" + orbit.defaultHeroPosition +
                      " err=" + posErr.ToString("F4") + " m");

                Vector3 toFocus = orbit.target - orbit.transform.position;
                if (toFocus.sqrMagnitude > 1e-8f)
                {
                    Vector3 aim = orbit.transform.forward;
                    float dot = Vector3.Dot(aim.normalized, toFocus.normalized);
                    Check("Orbit camera actually LOOKS AT the satellite (not away from it)",
                          dot > 0.99f,
                          "dot(forward, toTarget)=" + dot.ToString("F4") + " (1.0 = aimed at it; -1.0 = aimed away)");
                }
            }

            // Fallback controller present and in desktop mode
            var fallback = camGo != null ? camGo.GetComponent<SrdDisplayFallbackController>() : null;
            Check("SrdDisplayFallbackController attached", fallback != null);

            // 3. Offline simulator driving the renderer
            var renderer = UnityEngine.Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            Check("SrdSatelliteRenderer found at runtime", renderer != null);
            if (renderer != null)
            {
                Check("Telemetry is flowing (CurrentDisplayedState non-null after " +
                      PLAY_FRAMES + " frames)", renderer.CurrentDisplayedState != null,
                      "simulator produced no frames — check SrdTelemetrySimulator");
            }

            // 4. Replay buffer filling
            var recorder = UnityEngine.Object.FindAnyObjectByType<SrdTelemetryReplayRecorder>();
            Check("SrdTelemetryReplayRecorder found at runtime", recorder != null);
            if (recorder != null)
            {
                Check("Replay buffer has >= " + MIN_REPLAY_FRAMES + " frames (got " +
                      recorder.RecordedFramesCount + ")",
                      recorder.RecordedFramesCount >= MIN_REPLAY_FRAMES);
            }

            // 5. No error-level logs during play
            // Filter out known-benign Unity licensing/404/network noise in batchmode.
            var realErrors = new List<string>();
            foreach (var e in _errors)
            {
                if (e.Contains("Licensing") || e.Contains("entitlement") ||
                    e.Contains("404") || e.Contains("fallback shader") ||
                    e.Contains("Curl error") || e.Contains("Burst compilation") ||
                    e.Contains("Failed to connect to localhost")) continue;
                realErrors.Add(e);
            }
            Check("No error-level logs during play (" + realErrors.Count + " captured)",
                  realErrors.Count == 0,
                  realErrors.Count > 0 ? string.Join(" | ", realErrors.GetRange(0, Mathf.Min(3, realErrors.Count))) : null);

            Debug.Log("[PlayGate] ========================================");
            Debug.Log("[PlayGate] RESULTS: " + passed + " passed, " + failures.Count + " failed");
            Debug.Log("[PlayGate] ========================================");

            if (failures.Count == 0)
            {
                Debug.Log("[PlayGate] PLAY GATE PASSED — the scene boots in play mode on a standard " +
                          "desktop (no SRD display) with a live orbit camera and flowing telemetry.");
                EditorApplication.Exit(0);
            }
            else
            {
                Debug.LogError("[PlayGate] PLAY GATE FAILED");
                EditorApplication.Exit(1);
            }
        }

        private static void Fail(string reason)
        {
            _running = false;
            EditorApplication.update -= PollFrame;
            Debug.LogError("[PlayGate] [FAIL] " + reason);
            foreach (var e in _errors) Debug.LogError("[PlayGate]   error: " + e);
            EditorApplication.Exit(1);
        }
    }
}
