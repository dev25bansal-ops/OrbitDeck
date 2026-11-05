// OrbitDeck SRD Viewer — EditMode tests for SrdSpaceWeatherEnvironment.
//
// Verifies:
//   1. Space weather thresholds are calibrated to NOAA geomagnetic storm scales.
//   2. Auroral and SAA colors have valid alpha channels for transparency.
//   3. ToggleSpaceWeather switches environmental rendering state cleanly.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdSpaceWeatherEnvironmentTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdSpaceWeatherEnvironment _spaceWeather;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _spaceWeather = _rigGo.AddComponent<SrdSpaceWeatherEnvironment>();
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
        public void SpaceWeather_DefaultsAreValid()
        {
            Assert.IsTrue(_spaceWeather.showSpaceWeather);
            Assert.AreEqual(5.0f, _spaceWeather.highKpThreshold); // NOAA G1 Minor storm
            Assert.AreEqual(7.0f, _spaceWeather.severeKpThreshold); // NOAA G3 Strong storm
            Assert.Greater(_spaceWeather.saaZoneColor.a, 0.1f);
            Assert.Greater(_spaceWeather.auroraNominalColor.a, 0.1f);
        }

        [Test]
        public void ToggleSpaceWeather_SwitchesState()
        {
            Assert.IsTrue(_spaceWeather.showSpaceWeather);
            _spaceWeather.ToggleSpaceWeather();
            Assert.IsFalse(_spaceWeather.showSpaceWeather);
            _spaceWeather.ToggleSpaceWeather();
            Assert.IsTrue(_spaceWeather.showSpaceWeather);
        }
    }
}
