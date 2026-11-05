// OrbitDeck SRD Viewer — EditMode tests for SrdFlightGauges.
//
// Verifies:
//   1. Flight gauges defaults are calibrated for display volume perimeter.
//   2. Battery SoC thresholds (High/Med/Low) have distinct colors.
//   3. ToggleFlightGauges cleanly switches visibility.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdFlightGaugesTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdFlightGauges _gauges;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _gauges = _rigGo.AddComponent<SrdFlightGauges>();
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
        public void FlightGauges_DefaultsAreCalibrated()
        {
            Assert.IsTrue(_gauges.showGauges);
            Assert.Less(_gauges.gaugePosition.x, -0.08f); // Left perimeter of display volume
            Assert.Greater(_gauges.gaugeHeight, 0.04f);
            Assert.LessOrEqual(_gauges.gaugeHeight, 0.12f);
            Assert.Greater(_gauges.gaugeWidth, 0.004f);

            // High is green, Low is red
            Assert.Greater(_gauges.socHighColor.g, _gauges.socHighColor.r);
            Assert.Greater(_gauges.socLowColor.r, _gauges.socLowColor.g);
        }

        [Test]
        public void ToggleFlightGauges_SwitchesState()
        {
            Assert.IsTrue(_gauges.showGauges);
            _gauges.ToggleFlightGauges();
            Assert.IsFalse(_gauges.showGauges);
            _gauges.ToggleFlightGauges();
            Assert.IsTrue(_gauges.showGauges);
        }
    }
}
