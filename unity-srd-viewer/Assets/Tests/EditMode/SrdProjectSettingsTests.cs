// OrbitDeck SRD Viewer — EditMode test for the Sony SRD project settings asset.
//
// DEFECT (found & fixed 2026-10-18): The Sony plugin's DEFAULT behavior when no
// display is connected is `ExitWithError` (enum 0) — which calls
// Application.Quit() on boot. Previously the project had NO
// `SRDProjectSettings.asset` under Resources/, so running the scene on ANY
// machine without the physical Sony display (a dev laptop, a headless CI
// runner, or this box during automation) force-quit the application.
//
// The fix is authoring `Assets/SRDisplayUnityPlugin/Resources/SRDProjectSettings.asset`
// with:
//   BehaviorWhenNoSRDisplay: 1             (RunWithDisabled — log + deactivate, do NOT quit)
//   RunWithoutSpatialRealityDisplay: 1     (operate in standard desktop mode)
//
// CORRECTED 2026-10-20: the ORIGINAL asset used camelCase keys
// (`behaviorWhenNoSRDisplay: 1`). Unity serializes a ScriptableObject's
// public fields by their C# names VERBATIM — it does NOT camel-case them —
// so those keys were silently ignored and the plugin read its own DEFAULTS
// (RunWithoutSpatialRealityDisplay=false, BehaviorWhenNoSRDisplay=
// ExitWithError), which force-quits the app on any machine without the
// display. The asset now uses the exact PascalCase field names (confirmed
// against Sony's own SRDisplayManager.prefab, which serializes
// `IsSRRenderingActive: 1`).
//
// These tests assert the serialized YAML carries those exact values, so a
// future wipe/overwrite that re-introduces the force-quit defect — or a
// re-edit that reverts to camelCase — fails here.

using System.IO;
using NUnit.Framework;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdProjectSettingsTests
    {
        private const string ASSET_PATH = "Assets/SRDisplayUnityPlugin/Resources/SRDProjectSettings.asset";

        [Test]
        public void SettingsAsset_ExistsOnDisk()
        {
            var fullPath = Path.Combine(Application.dataPath, "..", ASSET_PATH);
            Assert.IsTrue(File.Exists(fullPath),
                $"{ASSET_PATH} must exist so the Sony plugin knows how to behave when no display is connected.");
        }

        [Test]
        public void SettingsAsset_ConfiguresRunWithDisabledOnNoDisplay()
        {
            var fullPath = Path.Combine(Application.dataPath, "..", ASSET_PATH);
            var yaml = File.ReadAllText(fullPath);

            // The serialized field names are the C# property names VERBATIM —
            // Unity does NOT camel-case a ScriptableObject's public fields.
            // (Verified against Sony's own SRDisplayManager.prefab, which
            // serializes `IsSRRenderingActive: 1`, not `isSrRenderingActive`.)
            // An earlier version of this asset used the camelCase spelling,
            // which Unity silently ignored — the plugin then read its DEFAULTS
            // and force-quit the app on any machine without the display.
            //
            // BehaviorWhenNoSRDisplay: 1 == RunWithDisabled.
            // 0 == ExitWithError (the defect that calls Application.Quit()).
            StringAssert.Contains("BehaviorWhenNoSRDisplay: 1", yaml,
                "BehaviorWhenNoSRDisplay must be 1 (RunWithDisabled) so the scene does NOT force-quit on non-display machines.");

            // RunWithoutSpatialRealityDisplay must be 1 (true).
            // When true, the plugin operates in standard desktop mode
            // (RunWithoutSRDisplayMode), allowing seamless development, Play
            // mode, and testing on standard PC monitors without demanding
            // physical Sony hardware.
            StringAssert.Contains("RunWithoutSpatialRealityDisplay: 1", yaml,
                "RunWithoutSpatialRealityDisplay must be 1 (true) so the scene does not demand Sony display hardware.");
        }

        [Test]
        public void SettingsAsset_UsesCamelCaseKeys_NoLonger()
        {
            // Regression guard: the camelCase spelling is what caused the
            // force-quit. If someone re-edits the asset by hand and reverts to
            // camelCase, Unity will ignore the values and the plugin falls
            // back to its defaults (ExitWithError). Fail loudly instead.
            var fullPath = Path.Combine(Application.dataPath, "..", ASSET_PATH);
            var yaml = File.ReadAllText(fullPath);

            StringAssert.DoesNotContain("behaviorWhenNoSRDisplay:", yaml,
                "Unity serializes public ScriptableObject fields verbatim (PascalCase). " +
                "The camelCase key is silently ignored by the plugin.");
            StringAssert.DoesNotContain("runWithoutSpatialRealityDisplay:", yaml,
                "Unity serializes public ScriptableObject fields verbatim (PascalCase). " +
                "The camelCase key is silently ignored by the plugin.");
        }
    }
}
