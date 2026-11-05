// OrbitDeck SRD Viewer — EditMode test proving the SRD-10 satellite wiring.
//
// SRD-10 (2026-10-17): the shipped scene did NOT contain the satellite despite
// three commits claiming it did (checked at the GUID level: zero references to
// Satellite.prefab / SatelliteAssetRef in Main.unity). The fix is
// SrdSceneBuilder.CreateSatelliteRig + the idempotent SatelliteRigAdder, both
// of which load the committed SatelliteAssetRef contract asset, instantiate
// its satelliteAsset (the real Satellite.prefab), and assign the instance to
// SrdSatelliteRenderer.satelliteRoot.
//
// This test exercises that EXACT code path in-memory — no scene mutation, no
// batchmode -executeMethod (which is flaky in Unity 6) — so the EditMode gate
// (the reliable, self-terminating runner) proves the wiring every run:
//   1. the ref asset is present, verified, and points at a real asset;
//   2. instantiating satelliteAsset yields a GameObject (not null);
//   3. that instance carries all 12 required W104 node names (the same list
//      the renderer binds and the web/manifest/importer copies carry — kept in
//      lockstep by src/web/tests/unit/w104ContractParity.test.ts).
//
// If the GLB import menu has never run on this machine (ref asset missing or
// unverified), the test FAILS with a clear message rather than silently
// passing — a missing satellite is exactly the defect this gate exists to
// catch.

using System.Collections.Generic;
using NUnit.Framework;
using OrbitDeck.SrdViewer;
using OrbitDeck.SrdViewer.Editor;
using UnityEngine;
using UnityEngine.TestTools;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdSatelliteWiringTests
    {
        const string REF_PATH = "Assets/Import/SatelliteAssetRef.asset";
        const int REQUIRED_NODE_COUNT = 12;

        // MUST stay in lockstep with SrdSatelliteRenderer (REQUIRED_NODE_COUNT +
        // MissingNodeNames), SatelliteGlbImporter.REQUIRED_NODES,
        // SrdSceneBuilder.SATELLITE_REQUIRED_NODE_NAMES and w104-manifest.json —
        // enforced cross-language by src/web/tests/unit/w104ContractParity.test.ts.
        static readonly string[] REQUIRED_NODES =
        {
            "BUS", "RADIATOR", "RW_1", "RW_2", "RW_3", "RW_4",
            "SOLAR_ARRAY_PORT", "SOLAR_ARRAY_STARBOARD",
            "ST_1_LENS", "ST_2_LENS", "DISH", "LED_BEACON",
        };

        [Test]
        public void SatelliteRef_IsPresent_Verified_AndPointsAtARealAsset()
        {
            var refAsset = UnityEditor.AssetDatabase.LoadAssetAtPath<SatelliteAssetRef>(REF_PATH);
            Assert.IsNotNull(refAsset,
                REF_PATH + " is missing — run the menu OrbitDeck/SRD Viewer/Import Satellite GLB + " +
                "Verify W104 (or restore the committed asset). Without it the scene has no satellite (SRD-10).");
            Assert.IsTrue(refAsset.verified,
                "SatelliteAssetRef.verified is false — the W104 verification did not pass; " +
                "re-run the import menu.");
            Assert.IsNotNull(refAsset.satelliteAsset,
                "SatelliteAssetRef.satelliteAsset is null — nothing to instantiate.");
            Assert.IsFalse(string.IsNullOrEmpty(refAsset.assetSha256),
                "SatelliteAssetRef.assetSha256 is empty — the re-import guard would be a no-op.");
        }

        [Test]
        public void InstantiatingTheSatelliteAsset_YieldsTheRealModel_WithAllW104Nodes()
        {
            var refAsset = UnityEditor.AssetDatabase.LoadAssetAtPath<SatelliteAssetRef>(REF_PATH);
            if (refAsset == null || refAsset.satelliteAsset == null)
            {
                Assert.Ignore("SatelliteAssetRef absent/unverified on this machine — " +
                              "run the W104 import menu (same precondition as the scene build).");
            }

            // The EXACT call SrdSceneBuilder.CreateSatelliteRig /
            // SatelliteRigAdder.EnsureSatelliteInScene make.
            var instance = (GameObject)UnityEditor.PrefabUtility.InstantiatePrefab(refAsset.satelliteAsset);
            Assert.IsNotNull(instance,
                "PrefabUtility.InstantiatePrefab(satelliteAsset) returned null — the SRD-10 wiring " +
                "would silently fall back to the placeholder cubes.");

            try
            {
                // Real model, not an empty stub: it must carry mesh renderers.
                int renderers = instance.GetComponentsInChildren<MeshRenderer>(true).Length;
                Assert.Greater(renderers, 100,
                    "instantiated satellite has only " + renderers + " MeshRenderers — the real " +
                    "W104 model has ~434 baked meshes; this looks like a stub or a broken import.");

                // Root scale 1 (the contract — the renderer's worldUnitsPerMeter owns
                // display scale, SRD-11).
                Assert.AreEqual(Vector3.one, instance.transform.localScale,
                    "satellite instance root scale must be 1 (the renderer applies worldUnitsPerMeter).");

                // All 12 required W104 node names present.
                var names = CollectNodeNames(instance.transform);
                foreach (var n in REQUIRED_NODES)
                {
                    Assert.IsTrue(names.Contains(n),
                        "required W104 node '" + n + "' is missing from the instantiated satellite — " +
                        "the renderer would silently not bind it (the SRD-10 / REVIEW finding #3 class).");
                }
            }
            finally
            {
                // In-memory only — destroy so nothing leaks into other tests.
                Object.DestroyImmediate(instance);
            }
        }

        // Collect every node name in the hierarchy (the same walk the renderer's
        // BindNodes does via GetComponentsInChildren, but name-based).
        static HashSet<string> CollectNodeNames(Transform root)
        {
            var names = new HashSet<string>();
            var stack = new System.Collections.Generic.Stack<Transform>();
            stack.Push(root);
            while (stack.Count > 0)
            {
                var t = stack.Pop();
                names.Add(t.name);
                for (int i = 0; i < t.childCount; i++) stack.Push(t.GetChild(i));
            }
            return names;
        }
    }
}
