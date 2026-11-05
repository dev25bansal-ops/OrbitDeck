// OrbitDeck SRD Viewer — EditMode tests for SrdCinematicDirector.
//
// Verifies:
//   1. Presentation tour initializes in standby mode.
//   2. Shot duration is reasonable for executive presentations.
//   3. ToggleCinematicTour switches state cleanly.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdCinematicDirectorTests
    {
        private GameObject _rigGo;
        private SrdInspectionController _inspection;
        private SrdExplodedViewController _exploded;
        private SrdCinematicDirector _director;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _inspection = _rigGo.AddComponent<SrdInspectionController>();
            _exploded = _rigGo.AddComponent<SrdExplodedViewController>();
            _director = _rigGo.AddComponent<SrdCinematicDirector>();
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
        public void Director_InitialState_IsStandby()
        {
            Assert.IsFalse(_director.isCinematicActive);
            Assert.GreaterOrEqual(_director.shotDuration, 4.0f);
        }

        [Test]
        public void ToggleCinematicTour_SwitchesState()
        {
            Assert.IsFalse(_director.isCinematicActive);
            _director.ToggleCinematicTour();
            Assert.IsTrue(_director.isCinematicActive);
            _director.ToggleCinematicTour();
            Assert.IsFalse(_director.isCinematicActive);
        }
    }
}
