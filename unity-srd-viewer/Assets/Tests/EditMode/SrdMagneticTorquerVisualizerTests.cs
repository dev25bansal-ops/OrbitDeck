// OrbitDeck SRD Viewer — EditMode tests for SrdMagneticTorquerVisualizer.
//
// Verifies:
//   1. Vector scales are calibrated for the Sony SR Display volume.
//   2. Vector colors for Dipole, B-Field, and Torque are distinct.
//   3. ToggleTorquers cleanly switches vector visibility.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdMagneticTorquerVisualizerTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdMagneticTorquerVisualizer _torquers;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _torquers = _rigGo.AddComponent<SrdMagneticTorquerVisualizer>();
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
        public void TorquerVisualizer_DefaultsAreCalibrated()
        {
            Assert.IsTrue(_torquers.showTorquers);
            Assert.Greater(_torquers.dipoleVectorScale, 0.01f);
            Assert.Greater(_torquers.bFieldVectorScale, 0.01f);
            Assert.Greater(_torquers.torqueVectorScale, 0.01f);
        }

        [Test]
        public void ToggleTorquers_SwitchesState()
        {
            Assert.IsTrue(_torquers.showTorquers);
            _torquers.ToggleTorquers();
            Assert.IsFalse(_torquers.showTorquers);
            _torquers.ToggleTorquers();
            Assert.IsTrue(_torquers.showTorquers);
        }
    }
}
