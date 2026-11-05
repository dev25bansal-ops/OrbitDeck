// OrbitDeck SRD Viewer — EditMode tests for SrdInspectionController & Spatial Representation
// on Sony Spatial Reality Display (ELF-SR1 / ELF-SR2).
//
// Verifies:
//   1. View presets: WholeSatellite (scale ~0.055) fits within 34cm volume;
//      BusDetail (scale ~0.16) provides focused subsystem inspection.
//   2. Optical focal centering: positions satellite at (0, 0.08, 0.065) meters
//      within the holographic sweet spot.
//   3. Toggle logic transitions cleanly between presets.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdInspectionControllerTests
    {
        private GameObject _testGo;
        private SrdSatelliteRenderer _renderer;
        private SrdInspectionController _controller;

        [SetUp]
        public void SetUp()
        {
            _testGo = new GameObject("TestRig");
            _renderer = _testGo.AddComponent<SrdSatelliteRenderer>();
            _controller = _testGo.AddComponent<SrdInspectionController>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_testGo != null)
            {
                Object.DestroyImmediate(_testGo);
            }
        }

        [Test]
        public void InitialPreset_IsWholeSatellite_AndScaleFitsVolume()
        {
            Assert.AreEqual(SrdViewPreset.WholeSatellite, _controller.currentPreset);
            // WholeSatellite scale must be <= 0.07 so 5.5m wingspan fits in 34cm width
            Assert.LessOrEqual(_controller.wholeSatelliteScale, 0.07f);
            Assert.Greater(_controller.wholeSatelliteScale, 0.03f);
        }

        [Test]
        public void BusDetailPreset_ProvidesZoomedInspectionScale()
        {
            Assert.Greater(_controller.busDetailScale, _controller.wholeSatelliteScale * 2f);
            // BusDetail bus height (1.8m * 0.16 = ~28cm) fits comfortably in height
            Assert.LessOrEqual(_controller.busDetailScale, 0.25f);
        }

        [Test]
        public void DisplayVolumeCenter_IsInHolographicSweetSpot()
        {
            // Center must be positive Y (~8cm up from bottom bezel) and positive Z (~6.5cm into screen)
            Assert.AreEqual(0f, _controller.displayVolumeCenter.x, 0.001f);
            Assert.Greater(_controller.displayVolumeCenter.y, 0.04f);
            Assert.Less(_controller.displayVolumeCenter.y, 0.12f);
            Assert.Greater(_controller.displayVolumeCenter.z, 0.03f);
            Assert.Less(_controller.displayVolumeCenter.z, 0.10f);
        }

        [Test]
        public void TogglePreset_SwitchesBetweenWholeAndDetail()
        {
            Assert.AreEqual(SrdViewPreset.WholeSatellite, _controller.currentPreset);
            _controller.ToggleViewPreset();
            Assert.AreEqual(SrdViewPreset.BusDetail, _controller.currentPreset);
            _controller.ToggleViewPreset();
            Assert.AreEqual(SrdViewPreset.WholeSatellite, _controller.currentPreset);
        }

        [Test]
        public void SetPreset_DirectlySetsTarget()
        {
            _controller.SetPreset(SrdViewPreset.BusDetail);
            Assert.AreEqual(SrdViewPreset.BusDetail, _controller.currentPreset);
            _controller.SetPreset(SrdViewPreset.WholeSatellite);
            Assert.AreEqual(SrdViewPreset.WholeSatellite, _controller.currentPreset);
        }
    }
}
