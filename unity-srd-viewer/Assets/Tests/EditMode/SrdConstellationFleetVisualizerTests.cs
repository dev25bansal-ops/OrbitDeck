// OrbitDeck SRD Viewer — EditMode tests for SrdConstellationFleetVisualizer.
//
// Verifies:
//   1. Constellation fleet initializes with 6 formation satellites.
//   2. Constellation orbit radius fits within the Sony SR Display volume.
//   3. ToggleConstellationView cleanly switches fleet visibility.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdConstellationFleetVisualizerTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdConstellationFleetVisualizer _fleet;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _fleet = _rigGo.AddComponent<SrdConstellationFleetVisualizer>();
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
        public void Constellation_DefaultsAreCalibrated()
        {
            Assert.AreEqual(6, _fleet.constellationSatelliteCount);
            Assert.Greater(_fleet.constellationRadius, 0.10f);
            Assert.LessOrEqual(_fleet.constellationRadius, 0.20f);
            Assert.IsFalse(_fleet.IsConstellationActive);
        }

        [Test]
        public void ToggleConstellationView_SwitchesState()
        {
            Assert.IsFalse(_fleet.IsConstellationActive);
            _fleet.ToggleConstellationView();
            Assert.IsTrue(_fleet.IsConstellationActive);
            _fleet.ToggleConstellationView();
            Assert.IsFalse(_fleet.IsConstellationActive);
        }
    }
}
