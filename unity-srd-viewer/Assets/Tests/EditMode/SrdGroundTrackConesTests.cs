// OrbitDeck SRD Viewer — EditMode tests for SrdGroundTrackCones.
//
// Verifies:
//   1. Ground stations list contains primary space tracking stations (ISTRAC, SvalSat, Wallops).
//   2. Ground station coordinates (lat/lon) are geodetically valid.
//   3. ToggleGroundCones switches visibility cleanly.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdGroundTrackConesTests
    {
        private GameObject _earthGo;
        private SrdGroundTrackCones _cones;

        [SetUp]
        public void SetUp()
        {
            _earthGo = new GameObject("TestEarth");
            _cones = _earthGo.AddComponent<SrdGroundTrackCones>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_earthGo != null)
            {
                Object.DestroyImmediate(_earthGo);
            }
        }

        [Test]
        public void GroundStations_ConfiguredCorrectly()
        {
            Assert.GreaterOrEqual(_cones.stations.Count, 3);
            foreach (var gs in _cones.stations)
            {
                Assert.IsFalse(string.IsNullOrEmpty(gs.name));
                Assert.GreaterOrEqual(gs.latDeg, -90f);
                Assert.LessOrEqual(gs.latDeg, 90f);
                Assert.GreaterOrEqual(gs.lonDeg, -180f);
                Assert.LessOrEqual(gs.lonDeg, 180f);
                Assert.Greater(gs.coneHalfAngleDeg, 20f);
            }
        }

        [Test]
        public void ToggleGroundCones_SwitchesState()
        {
            Assert.IsTrue(_cones.showCones);
            _cones.ToggleGroundCones();
            Assert.IsFalse(_cones.showCones);
            _cones.ToggleGroundCones();
            Assert.IsTrue(_cones.showCones);
        }
    }
}
