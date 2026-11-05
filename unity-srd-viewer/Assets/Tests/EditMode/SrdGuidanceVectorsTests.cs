// OrbitDeck SRD Viewer — EditMode tests for SrdGuidanceVectors.
//
// Verifies:
//   1. Guidance vectors default configuration is active and lengths are calibrated
//      for the Sony SR Display volume.
//   2. Body axes colors match the aerospace X (red) / Y (green) / Z (blue) convention.
//   3. ToggleGuidanceVectors switches vector visibility cleanly.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdGuidanceVectorsTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdGuidanceVectors _vectors;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _vectors = _rigGo.AddComponent<SrdGuidanceVectors>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_rigGo != null)
            {
                Object.DestroyImmediate(_rigGo);
            }
        }

        [Test]
        public void GuidanceVectors_DefaultsAreCalibrated()
        {
            Assert.IsTrue(_vectors.showVectors);
            Assert.Greater(_vectors.axisLength, 0.02f);
            Assert.LessOrEqual(_vectors.axisLength, 0.08f);
            Assert.Greater(_vectors.sunVectorLength, 0.04f);
            Assert.Greater(_vectors.nadirVectorLength, 0.04f);
            Assert.Greater(_vectors.velocityVectorLength, 0.04f);

            // Red X, Green Y, Blue Z convention
            Assert.Greater(_vectors.colorXAxis.r, _vectors.colorXAxis.g);
            Assert.Greater(_vectors.colorYAxis.g, _vectors.colorYAxis.b);
            Assert.Greater(_vectors.colorZAxis.b, _vectors.colorZAxis.r);
        }

        [Test]
        public void ToggleGuidanceVectors_SwitchesState()
        {
            Assert.IsTrue(_vectors.showVectors);
            _vectors.ToggleGuidanceVectors();
            Assert.IsFalse(_vectors.showVectors);
            _vectors.ToggleGuidanceVectors();
            Assert.IsTrue(_vectors.showVectors);
        }
    }
}
