// OrbitDeck SRD Viewer — EditMode tests for SrdExplodedViewController.
//
// Verifies:
//   1. Exploded view defaults to collapsed state (flight configuration).
//   2. Displacement offset and transition duration are within sensible bounds
//      for the Sony Spatial Reality Display volume.
//   3. ToggleExplodedView flips the isExploded state cleanly.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdExplodedViewControllerTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdExplodedViewController _explodedCtrl;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _explodedCtrl = _rigGo.AddComponent<SrdExplodedViewController>();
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
        public void ExplodedView_InitialState_IsCollapsed()
        {
            Assert.IsFalse(_explodedCtrl.isExploded);
            Assert.Greater(_explodedCtrl.explodedOffsetMeters, 0.02f);
            Assert.LessOrEqual(_explodedCtrl.explodedOffsetMeters, 0.10f);
            Assert.Greater(_explodedCtrl.transitionDuration, 0.2f);
        }

        [Test]
        public void ToggleExplodedView_FlipsState()
        {
            Assert.IsFalse(_explodedCtrl.isExploded);
            _explodedCtrl.ToggleExplodedView();
            Assert.IsTrue(_explodedCtrl.isExploded);
            _explodedCtrl.ToggleExplodedView();
            Assert.IsFalse(_explodedCtrl.isExploded);
        }
    }
}
