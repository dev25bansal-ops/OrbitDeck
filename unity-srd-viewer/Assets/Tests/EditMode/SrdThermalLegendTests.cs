// OrbitDeck SRD Viewer — EditMode tests for SrdThermalLegend.
//
// Verifies:
//   1. Thermal legend position is calibrated inside the right perimeter of display volume.
//   2. Legend dimensions fit cleanly in display vertical space.
//   3. Default visibility flag is enabled.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdThermalLegendTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdThermalLegend _legend;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _legend = _rigGo.AddComponent<SrdThermalLegend>();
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
        public void ThermalLegend_DefaultsAreCalibrated()
        {
            Assert.IsTrue(_legend.showLegend);
            Assert.Greater(_legend.legendPosition.x, 0.08f); // Right side of display
            Assert.Greater(_legend.legendHeight, 0.04f);
            Assert.Less(_legend.legendHeight, 0.14f);
        }
    }
}
