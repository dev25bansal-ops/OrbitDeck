// OrbitDeck SRD Viewer — EditMode tests for SrdSunIlluminationController.
//
// Verifies:
//   1. Default lighting mode is orbital solar vector tracking.
//   2. Direct solar intensity is calibrated higher than Earthshine albedo.
//   3. ToggleLightingMode switches between orbital tracking and studio key lighting.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdSunIlluminationControllerTests
    {
        private GameObject _sunGo;
        private SrdSunIlluminationController _sunCtrl;

        [SetUp]
        public void SetUp()
        {
            _sunGo = new GameObject("TestSun");
            _sunCtrl = _sunGo.AddComponent<SrdSunIlluminationController>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_sunGo != null)
            {
                Object.DestroyImmediate(_sunGo);
            }
        }

        [Test]
        public void SunController_DefaultsAreCalibrated()
        {
            Assert.IsTrue(_sunCtrl.isOrbitTrackingLighting);
            Assert.Greater(_sunCtrl.directSunIntensity, 1.0f);
            Assert.Less(_sunCtrl.earthshineIntensity, 0.3f);
            Assert.Greater(_sunCtrl.directSunIntensity, _sunCtrl.earthshineIntensity * 3f);
        }

        [Test]
        public void ToggleLightingMode_SwitchesMode()
        {
            Assert.IsTrue(_sunCtrl.isOrbitTrackingLighting);
            _sunCtrl.ToggleLightingMode();
            Assert.IsFalse(_sunCtrl.isOrbitTrackingLighting);
            _sunCtrl.ToggleLightingMode();
            Assert.IsTrue(_sunCtrl.isOrbitTrackingLighting);
        }
    }
}
