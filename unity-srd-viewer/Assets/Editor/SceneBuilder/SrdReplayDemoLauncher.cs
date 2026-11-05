// OrbitDeck SRD Viewer — one-click Editor replay demo launcher.
//
// Menu / shortcut:
//   OrbitDeck > SRD Viewer > Run Replay Demo (Ctrl+Shift+R)
//
// Opens the committed Main.unity scene, enters Play mode, waits for the offline
// 10 Hz simulator (or a live gateway host) to record 30 frames, then enters
// replay and scrubs back 15 frames. The Editor Console prints a clear PASS line
// with recorded count, cursor and selected mission time. Replay remains active
// so the operator can inspect it on the Sony SR Display. Press K to return to
// live; press Play/Stop to end the demo.
//
// This is intentionally Editor-only and does not modify the committed scene.

using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using OrbitDeck.SrdViewer;

namespace OrbitDeck.SrdViewer.SceneBuilder
{
    public static class SrdReplayDemoLauncher
    {
        private const string SCENE_PATH = "Assets/Scenes/Main.unity";
        private const int MIN_FRAMES = 30;
        private const int SCRUB_BACK_FRAMES = 15;
        private const double TIMEOUT_SECONDS = 45.0;

        private static double _deadlineEditorTime;
        private static bool _waiting;

        [MenuItem("OrbitDeck/SRD Viewer/Run Replay Demo %#R")]
        public static void RunReplayDemo()
        {
            if (EditorApplication.isPlaying)
            {
                Debug.LogWarning("[ReplayDemo] Stop Play mode before starting a new replay demo.");
                return;
            }

            var scene = EditorSceneManager.OpenScene(SCENE_PATH, OpenSceneMode.Single);
            if (!scene.IsValid())
            {
                Debug.LogError("[ReplayDemo] Could not open " + SCENE_PATH + ".");
                return;
            }

            _waiting = true;
            _deadlineEditorTime = EditorApplication.timeSinceStartup + TIMEOUT_SECONDS;
            EditorApplication.playModeStateChanged += OnPlayModeStateChanged;
            Debug.Log("[ReplayDemo] Starting Main.unity. Waiting for " + MIN_FRAMES +
                      " telemetry frames, then entering replay and scrubbing back " +
                      SCRUB_BACK_FRAMES + " frames. Offline simulator is used if gateway is unavailable.");
            EditorApplication.isPlaying = true;
        }

        private static void OnPlayModeStateChanged(PlayModeStateChange state)
        {
            if (!_waiting) return;
            if (state == PlayModeStateChange.EnteredPlayMode)
            {
                EditorApplication.update += PollForFrames;
            }
            else if (state == PlayModeStateChange.ExitingPlayMode || state == PlayModeStateChange.EnteredEditMode)
            {
                StopWaiting();
            }
        }

        private static void PollForFrames()
        {
            if (!_waiting) return;
            if (!EditorApplication.isPlaying)
            {
                StopWaiting();
                return;
            }

            var recorder = Object.FindAnyObjectByType<SrdTelemetryReplayRecorder>();
            if (recorder != null && recorder.RecordedFramesCount >= MIN_FRAMES)
            {
                int count = recorder.RecordedFramesCount;
                if (!recorder.ToggleReplayMode())
                {
                    Debug.LogError("[ReplayDemo] Could not enter replay despite " + count + " recorded frames.");
                    StopWaiting();
                    return;
                }

                int scrub = Mathf.Min(SCRUB_BACK_FRAMES, count - 1);
                recorder.ScrubBy(-scrub);
                var frame = recorder.CurrentReplayFrame;
                Debug.Log("[ReplayDemo] PASS — replay active; frames=" + count +
                          ", cursor=" + recorder.CurrentCursorIndex +
                          ", scrubbedBack=" + scrub +
                          ", T+" + (frame != null ? frame.missionTimeSeconds.ToString("F1") : "n/a") +
                          "s. Press K to return live; inspect the hologram on the Sony SR Display.");
                StopWaiting();
                return;
            }

            if (EditorApplication.timeSinceStartup >= _deadlineEditorTime)
            {
                int count = recorder != null ? recorder.RecordedFramesCount : 0;
                Debug.LogError("[ReplayDemo] TIMEOUT after " + TIMEOUT_SECONDS + "s — collected " +
                               count + "/" + MIN_FRAMES + " frames. Check the mock host/gateway or " +
                               "SrdTelemetrySimulator component in Main.unity.");
                StopWaiting();
            }
        }

        private static void StopWaiting()
        {
            _waiting = false;
            EditorApplication.update -= PollForFrames;
            EditorApplication.playModeStateChanged -= OnPlayModeStateChanged;
        }
    }
}
