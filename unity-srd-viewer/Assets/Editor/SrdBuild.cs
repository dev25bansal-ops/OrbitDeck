// OrbitDeck SRD Viewer — batchmode .exe builder (one-shot, run via -executeMethod).
//
//   Unity.exe -batchmode -quit -nographics -projectPath <proj> \
//     -executeMethod OrbitDeck.SrdViewer.BuildOrbitDeckSrd.Build
//
// Output: $env:ORBITDECK_SRD_BUILD_DIR\OrbitDeckSRD.exe when that env var is
// set, else <unity-srd-viewer>\Builds\OrbitDeckSRD.exe (repo-relative default).
//
// The CLI -buildScene/-buildPlayer flags silently no-op in Unity 6 batchmode
// (the target is recognized, the Windows standalone module is registered, but
// no player is written and the process exits 0). An explicit
// BuildPipeline.BuildPlayer call is the reliable path.
using System;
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
            // Env override, else repo-relative Builds/ under the project root.
            string buildDir = Environment.GetEnvironmentVariable("ORBITDECK_SRD_BUILD_DIR");
            if (string.IsNullOrWhiteSpace(buildDir))
            {
                buildDir = System.IO.Path.GetFullPath(
                    System.IO.Path.Combine(Application.dataPath, "..", "Builds"));
            }
            string outExe = System.IO.Path.Combine(buildDir, "OrbitDeckSRD.exe");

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
