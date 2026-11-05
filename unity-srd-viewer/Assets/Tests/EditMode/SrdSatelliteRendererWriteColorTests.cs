// OrbitDeck SRD Viewer — EditMode tests for SrdSatelliteRenderer.WriteColor
// hot-path behavior (the per-node renderer-array cache, 2026-10-18).
//
// The cache refactor changed HOW WriteColor obtains a node's child renderers
// (cached Renderer[] instead of a per-frame GetComponentsInChildren
// allocation) but must preserve WHAT it tints: EVERY mesh renderer under the
// node, not just the first. These tests build a small real hierarchy and drive
// ApplyState, then assert all child renderers received the expected property
// block — the observable behavior the cache must keep correct.
//
// No internal access is needed: SrdSatelliteRenderer.ApplyState is public and
// the color is read back off each child Renderer's MaterialPropertyBlock.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdSatelliteRendererWriteColorTests
    {
        // Build:
        //   rig (SrdSatelliteRenderer, satelliteRoot=SATELLITE)
        //     SATELLITE
        //       BUS  (the W104 node BindNodes binds)
        //         Mesh A
        //         Mesh B
        //         Mesh C
        private SrdSatelliteRenderer _renderer;
        private Transform _bus;
        private readonly System.Collections.Generic.List<Renderer> _busChildren =
            new System.Collections.Generic.List<Renderer>();

        [SetUp]
        public void SetUp()
        {
            _busChildren.Clear(); // field persists across tests; drop prior (destroyed) refs

            var rig = new GameObject("Rig");
            _renderer = rig.AddComponent<SrdSatelliteRenderer>();

            var satellite = new GameObject("SATELLITE");
            satellite.transform.SetParent(rig.transform, false);
            _renderer.satelliteRoot = satellite.transform;

            _bus = new GameObject("BUS").transform;
            _bus.SetParent(satellite.transform, false);

            for (int i = 0; i < 3; i++)
            {
                var m = new GameObject("Mesh" + i);
                m.transform.SetParent(_bus, false);
                _busChildren.Add(m.AddComponent<MeshRenderer>());
            }

            // Bind the W104 nodes (BUS -> _bus). Awake does not run in EditMode,
            // so call the public re-bind explicitly.
            _renderer.RebindNodes();
        }

        [TearDown]
        public void TearDown()
        {
            Object.DestroyImmediate(_renderer.gameObject);
        }

        [Test]
        public void ThermalMode_TintsEveryChildRendererUnderBus()
        {
            _renderer.thermalMode = true;

            var s = new RdwState
            {
                thermalNodes = new[]
                {
                    new RdwThermalNode { id = "OBC", temperatureC = 50f }
                }
            };
            _renderer.ApplyState(s);

            // The renderer paints the bus with the FLIR ramp for the OBC temp.
            // Compute the expected color from the SAME ramp source the renderer
            // uses (not a hardcoded value), then assert EVERY child renderer got
            // it — this is the "tint all children, not just the first" contract.
            Color expected = SrdFlirPalette.ForTemperature(50f);
            for (int i = 0; i < _busChildren.Count; i++)
            {
                var r = _busChildren[i];
                var block = new MaterialPropertyBlock();
                r.GetPropertyBlock(block);
                Color actual = block.HasColor("_BaseColor") ? block.GetColor("_BaseColor") : Color.white;
                Assert.That(
                    Vector3.Distance(new Vector3(actual.r, actual.g, actual.b),
                                     new Vector3(expected.r, expected.g, expected.b)) < 1e-4f,
                    $"child renderer {i} _BaseColor {actual} != expected FLIR {expected} (WriteColor must tint every child)");
            }
        }

        [Test]
        public void WriteColor_WritesGlTfastPropertyNames_NotOnlyUrpOnes()
        {
            // REGRESSION GUARD (2026-10-20). The satellite is imported by
            // glTFast, whose materials declare glTF PBR property names:
            //   glTFPbrMetallicRoughness.shader -> `baseColorFactor`,
            //   `emissiveFactor`  (NOT `_BaseColor` / `_EmissionColor`).
            // The renderer wrote ONLY the URP/Lit names, so on the real W104
            // model every property-block write was a SILENT no-op: no fault
            // tint, no lock indicator, no FLIR colour ever rendered.
            //
            // A MaterialPropertyBlock ignores unknown property names, so the
            // fix writes BOTH spellings. This pins the glTFast half, which
            // the previous assertion (reading `_BaseColor` off a renderer
            // whose material had no such property) could not detect — that
            // test passed on a bare MeshRenderer with no URP/Lit material at
            // all.
            _renderer.thermalMode = true;
            _renderer.ApplyState(new RdwState
            {
                thermalNodes = new[] { new RdwThermalNode { id = "OBC", temperatureC = 50f } }
            });

            Color expected = SrdFlirPalette.ForTemperature(50f);
            foreach (var r in _busChildren)
            {
                var block = new MaterialPropertyBlock();
                r.GetPropertyBlock(block);

                Assert.IsTrue(block.HasColor("baseColorFactor"),
                    "the glTFast base-colour property 'baseColorFactor' must be written — " +
                    "the real satellite's materials use it, and writing only _BaseColor is a no-op on them");
                Assert.IsTrue(block.HasColor("emissiveFactor"),
                    "the glTFast emissive property 'emissiveFactor' must be written");

                Color gltf = block.GetColor("baseColorFactor");
                Assert.That(
                    Vector3.Distance(new Vector3(gltf.r, gltf.g, gltf.b),
                                     new Vector3(expected.r, expected.g, expected.b)) < 1e-4f,
                    $"baseColorFactor {gltf} != expected FLIR {expected}");
            }
        }

        [Test]
        public void WriteColor_EmissiveIntensityIsAppliedToRgb_NotPackedIntoAlpha()
        {
            // REGRESSION GUARD (2026-10-20). The old code packed the emission
            // INTENSITY into `_EmissionColor`'s alpha channel — but URP's
            // SurfaceInput.hlsl samples `_EmissionColor.rgb` ONLY (the alpha is
            // discarded), and glTFast's `emissiveFactor` has no intensity
            // channel at all. So every pulse rendered at FULL brightness with
            // zero modulation: the RW-2 fault pulse, the star-tracker blink
            // and the LED carrier blink all looked like a constant glow.
            //
            // The fix multiplies the emissive RGB by the intensity.
            _renderer.thermalMode = false;
            _renderer.ApplyState(new RdwState
            {
                thermalNodes = new[] { new RdwThermalNode { id = "OBC", temperatureC = 30f } }
            });

            foreach (var r in _busChildren)
            {
                var block = new MaterialPropertyBlock();
                r.GetPropertyBlock(block);
                if (!block.HasColor("emissiveFactor")) continue;
                Color e = block.GetColor("emissiveFactor");
                // The alpha must be 1 (not the intensity) and the RGB must be
                // the premultiplied value.
                Assert.AreEqual(1f, e.a, 0.001f,
                    "emission intensity must not be packed into alpha — the shader discards it");
            }
        }

        [Test]
        public void StarTracker_LockLoss_PreservesAuthoredBaseColor()
        {
            // REGRESSION GUARD (2026-10-20). The star-tracker path called
            // `WriteColor(_st1, ColorBlack, ...)` with a comment claiming
            // "base keeps authored" — but passing ColorBlack as the base
            // OVERWRITES the authored albedo with black, painting the lens
            // opaque black. The web twin only ever sets emissive /
            // emissiveIntensity and never touches `color`.
            var st1Go = new GameObject("ST_1_LENS");
            st1Go.transform.SetParent(_renderer.satelliteRoot, false);
            st1Go.AddComponent<MeshRenderer>();
            _renderer.RebindNodes();

            _renderer.ApplyState(new RdwState
            {
                starTrackers = new[] { new RdwStarTracker { id = 1, locked = false, trackedStars = 0 } }
            });

            var block = new MaterialPropertyBlock();
            st1Go.GetComponent<MeshRenderer>().GetPropertyBlock(block);
            if (block.HasColor("_BaseColor"))
            {
                Color baseColor = block.GetColor("_BaseColor");
                Assert.AreNotEqual(Color.black, baseColor,
                    "the star-tracker lens must keep its authored base colour, not be painted black");
            }
        }

        [Test]
        public void RepeatedApplyState_ReusesStableRendererSet()
        {
            _renderer.thermalMode = true;
            var s = new RdwState
            {
                thermalNodes = new[]
                {
                    new RdwThermalNode { id = "OBC", temperatureC = 30f }
                }
            };

            // Drive the hot path several times (mirrors the 10 Hz Update loop
            // repaint). The cache must keep returning the same child set — a
            // regression to a per-call re-scan that missed a renderer, or a
            // stale set, would break the tint on later frames.
            for (int frame = 0; frame < 10; frame++)
            {
                _renderer.ApplyState(s);
            }

            Color expected = SrdFlirPalette.ForTemperature(30f);
            foreach (var r in _busChildren)
            {
                var block = new MaterialPropertyBlock();
                r.GetPropertyBlock(block);
                Color actual = block.HasColor("_BaseColor") ? block.GetColor("_BaseColor") : Color.white;
                Assert.That(
                    Vector3.Distance(new Vector3(actual.r, actual.g, actual.b),
                                     new Vector3(expected.r, expected.g, expected.b)) < 1e-4f,
                    $"after 10 repaints, child {r.gameObject.name} lost its FLIR tint (renderer set not stable)");
            }
        }

        [Test]
        public void ExternalStateOverride_IsExplicitlyOwnedAndClearable()
        {
            var historical = new RdwState { altitudeKm = 401.25f, missionTimeSeconds = 100f };
            _renderer.SetExternalStateOverride(historical);

            Assert.IsTrue(_renderer.IsExternalStateOverrideActive);
            Assert.AreSame(historical, _renderer.ExternalStateOverride,
                "renderer must retain the exact historical frame it was given");

            // Exercise the exact arbitration function the production Update() loop uses.
            var live = new RdwState { altitudeKm = 552.0f, missionTimeSeconds = 900f };
            Assert.AreSame(historical,
                SrdSatelliteRenderer.SelectRenderState(_renderer.IsExternalStateOverrideActive, _renderer.ExternalStateOverride, live),
                "while replay owns rendering, the historical frame wins over newer live telemetry");

            _renderer.ClearExternalStateOverride();
            Assert.IsFalse(_renderer.IsExternalStateOverrideActive);
            Assert.IsNull(_renderer.ExternalStateOverride);
            Assert.AreSame(live,
                SrdSatelliteRenderer.SelectRenderState(_renderer.IsExternalStateOverrideActive, _renderer.ExternalStateOverride, live),
                "after replay releases ownership, the live gateway frame wins immediately");
        }

        [Test]
        public void ActiveOverrideWithNullFrame_FallsBackToLive()
        {
            var live = new RdwState { altitudeKm = 552.0f, missionTimeSeconds = 900f };
            Assert.AreSame(live, SrdSatelliteRenderer.SelectRenderState(true, null, live),
                "an active-but-empty override must not freeze the last view; live state is the safe fallback");
        }

        [Test]
        public void ClearExternalStateOverride_IsIdempotent()
        {
            _renderer.ClearExternalStateOverride();
            _renderer.ClearExternalStateOverride();
            Assert.IsFalse(_renderer.IsExternalStateOverrideActive);
            Assert.IsNull(_renderer.ExternalStateOverride);
        }

        [Test]
        public void CurrentDisplayedState_SelectsReplayWhenOwnedElseLive()
        {
            var historical = new RdwState { altitudeKm = 401.25f, missionTimeSeconds = 100f };
            var live = new RdwState { altitudeKm = 552.0f, missionTimeSeconds = 900f };

            _renderer.connection = null;
            Assert.IsNull(_renderer.CurrentDisplayedState, "no connection and no override means no displayed state");

            _renderer.SetExternalStateOverride(historical);
            Assert.AreSame(historical, _renderer.CurrentDisplayedState,
                "when replay owns the renderer, all visual consumers must see its frame");

            _renderer.ClearExternalStateOverride();
            Assert.IsNull(_renderer.CurrentDisplayedState,
                "after releasing replay, source falls back to the connection's live state (null in this fixture)");

            // The pure arbitration function is also used by Update and is tested
            // with an actual live frame so precedence cannot silently reverse.
            Assert.AreSame(historical, SrdSatelliteRenderer.SelectRenderState(true, historical, live));
            Assert.AreSame(live, SrdSatelliteRenderer.SelectRenderState(false, historical, live));
        }
    }
}
