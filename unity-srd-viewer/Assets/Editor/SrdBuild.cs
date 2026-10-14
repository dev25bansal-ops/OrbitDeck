// OrbitDeck SRD Viewer — batchmode .exe builder (one-shot, run via -executeMethod).
//
//   Unity.exe -batchmode -quit -nographics -projectPath <proj> \
//     -executeMethod OrbitDeck.SrdViewer.BuildOrbitDeckSrd \
//     -buildPlayerTargetPath D:/OrbitDeck/tmp-unity/build/OrbitDeckSRD.exe
//
// The CLI -buildScene/-buildPlayer flags silently no-op in Unity 6 batchmode
// (the target is recognized, the Windows standalone module is registered, but
// no player is written and the process exits 0). An explicit
// BuildPipeline.BuildPlayer call is the reliable path.
using UnityEditor;
using UnityEditor.Build;
using UnityEngine;
using UnityEngine.Rendering;

namespace OrbitDeck.SrdViewer
{
    public static class BuildOrbitDeckSrd
    {
        public static void Build()
        {
            // The Sony plugin requires Mono (SrdProjectSetup sets it; assert it).
            // BuildTargetGroup overload is obsolete-but-functional (CS0618 warning
            // only) — same call SrdProjectSetup.cs uses, which compiles clean.
            var be = PlayerSettings.GetScriptingBackend(BuildTargetGroup.Standalone);
            Debug.Log("[Build] scripting backend: " + be);

            string scene = "Assets/Scenes/Main.unity";
            string outExe = "D:/OrbitDeck/tmp-unity/build/OrbitDeckSRD.exe";

            var opts = new BuildPlayerOptions
            {
                scenes = new[] { scene },
                target = BuildTarget.StandaloneWindows64,
                targetGroup = BuildTargetGroup.Standalone,
                locationPathName = outExe,
                options = BuildOptions.None,
            };

            UnityEditor.Build.Reporting.BuildReport report = BuildPipeline.BuildPlayer(opts);
            // report.summary.result is a BuildResult ENUM (not a string);
            // BuildReport exposes totalErrors/totalWarnings, no .errors list.
            Debug.Log("[Build] result=" + report.summary.result +
                      " totalErrors=" + report.summary.totalErrors +
                      " totalWarnings=" + report.summary.totalWarnings);
            if (report.summary.result != UnityEditor.Build.Reporting.BuildResult.Succeeded)
            {
                Debug.LogError("[Build] BUILD FAILED — result=" + report.summary.result);
            }
            else
            {
                Debug.Log("[Build] BUILD SUCCEEDED -> " + outExe);
            }
        }
    }
}
