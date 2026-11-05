// OrbitDeck SRD Viewer — EditMode tests for SrdSubsystemCallouts.
//
// Verifies:
//   1. Subsystem callouts component initializes cleanly on a rig.
//   2. ToggleCallouts correctly switches active state.
//   3. Material and color definitions are valid.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdSubsystemCalloutsTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdSubsystemCallouts _callouts;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _callouts = _rigGo.AddComponent<SrdSubsystemCallouts>();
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
        public void Callouts_DefaultsAreValid()
        {
            Assert.IsTrue(_callouts.showCallouts);
            Assert.Greater(_callouts.lineThickness, 0f);
            Assert.Greater(_callouts.nominalColor.a, 0.5f);
            Assert.Greater(_callouts.warningColor.a, 0.5f);
            Assert.Greater(_callouts.criticalColor.a, 0.5f);
        }

        [Test]
        public void ToggleCallouts_SwitchesState()
        {
            Assert.IsTrue(_callouts.showCallouts);
            _callouts.ToggleCallouts();
            Assert.IsFalse(_callouts.showCallouts);
            _callouts.ToggleCallouts();
            Assert.IsTrue(_callouts.showCallouts);
        }
    }
}
