// OrbitDeck SRD Viewer — EditMode tests for Desktop Fallback, Orbit Camera, and Full Scene Structure.

using System.IO;
using NUnit.Framework;
using UnityEngine;
using OrbitDeck.SrdViewer;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdDesktopAndSceneTests
    {
        private const string SCENE_PATH = "Assets/Scenes/Main.unity";

        [Test]
        public void DesktopCameraController_InitializesAndResetsToHeroView()
        {
            var go = new GameObject("TestCam");
            var cam = go.AddComponent<Camera>();
            var ctrl = go.AddComponent<SrdDesktopCameraController>();

            Assert.IsNotNull(ctrl);
            // minDistance was tightened to 0.08 m when the hero framing moved
            // closer (0.12 -> 0.08) so fine subsystem inspection stays inside
            // the Sony SR Display content volume.
            Assert.AreEqual(0.08f, ctrl.minDistance);
            Assert.AreEqual(2.0f, ctrl.maxDistance);
            Assert.AreEqual(new Vector3(0f, 0.08f, 0.065f), ctrl.target);

            ctrl.ResetToHeroView();
            Assert.Greater(ctrl.transform.position.magnitude, 0.3f);

            Object.DestroyImmediate(go);
        }

        [Test]
        public void DesktopCameraController_HeroView_AimsAtTheSatellite()
        {
            // REGRESSION GUARD (2026-10-20). The hero yaw was -19.18 deg, which
            // is 180 deg off: a Unity camera looks along its local -Z, so the
            // camera ended up facing 155 deg AWAY from the satellite and the
            // satellite was never in frame in the desktop Game view. The
            // defect was invisible because the play gate's position check used
            // a 1.5 m tolerance — 4x the camera's working distance.
            //
            // This pins BOTH halves of the contract:
            //   1. the camera sits at the authored hero position, and
            //   2. the camera's forward vector actually POINTS at the focus.
            var go = new GameObject("TestCam");
            go.AddComponent<Camera>();
            var ctrl = go.AddComponent<SrdDesktopCameraController>();

            ctrl.ResetToHeroView();

            float posErr = (ctrl.transform.position - ctrl.defaultHeroPosition).magnitude;
            Assert.Less(posErr, 0.02f,
                "camera must sit at the authored hero position; err=" + posErr + " m");

            Vector3 toFocus = ctrl.target - ctrl.transform.position;
            float dot = Vector3.Dot(ctrl.transform.forward.normalized, toFocus.normalized);
            Assert.Greater(dot, 0.99f,
                "camera must LOOK AT the satellite; dot(forward, toTarget)=" + dot +
                " (1.0 = aimed at it, -1.0 = aimed away from it)");

            Object.DestroyImmediate(go);
        }

        [Test]
        public void DisplayFallbackController_AttachesAndConfiguresDefaults()
        {
            var go = new GameObject("TestCam");
            var cam = go.AddComponent<Camera>();
            var orbit = go.AddComponent<SrdDesktopCameraController>();
            var overlay = go.AddComponent<SrdDesktopOverlay>();
            var fallback = go.AddComponent<SrdDisplayFallbackController>();

            Assert.IsNotNull(fallback);
            // EditMode's AddComponent does not dispatch Awake, so the
            // controller resolves its own references lazily. Calling
            // ResolveReferences() mirrors what Awake/Start do in Play mode.
            fallback.ResolveReferences();
            Assert.AreEqual(cam, fallback.desktopCamera);
            Assert.AreEqual(orbit, fallback.orbitController);
            Assert.AreEqual(overlay, fallback.desktopOverlay);

            Object.DestroyImmediate(go);
        }

        [Test]
        public void DesktopOverlay_AttachesAndFindsControllers()
        {
            var go = new GameObject("TestOverlay");
            var overlay = go.AddComponent<SrdDesktopOverlay>();

            Assert.IsNotNull(overlay);
            Assert.IsTrue(overlay.showOverlay);
            Assert.IsTrue(overlay.showHelpCard);

            Object.DestroyImmediate(go);
        }

        [Test]
        public void CommittedScene_ContainsMainCameraAndDesktopControllers()
        {
            var fullPath = Path.Combine(Application.dataPath, "..", SCENE_PATH);
            Assert.IsTrue(File.Exists(fullPath), $"{SCENE_PATH} must exist.");

            var yaml = File.ReadAllText(fullPath);

            StringAssert.Contains("m_Name: Main Camera", yaml, "Main Camera GameObject must be serialized in Main.unity.");
            StringAssert.Contains("m_TagString: MainCamera", yaml, "Main Camera must be tagged MainCamera.");
            StringAssert.Contains("SrdDesktopCameraController", yaml, "SrdDesktopCameraController must be attached to Main Camera.");
            StringAssert.Contains("SrdDisplayFallbackController", yaml, "SrdDisplayFallbackController must be attached to Main Camera.");
            StringAssert.Contains("SrdDesktopOverlay", yaml, "SrdDesktopOverlay must be attached to Main Camera.");
        }

        [Test]
        public void CommittedScene_ContainsAllKeySubsystemsAndRoots()
        {
            var fullPath = Path.Combine(Application.dataPath, "..", SCENE_PATH);
            var yaml = File.ReadAllText(fullPath);

            StringAssert.Contains("SRD_Verifier_Root", yaml);
            StringAssert.Contains("Sun", yaml);
            StringAssert.Contains("Starfield", yaml);
            StringAssert.Contains("Earth_PLACEHOLDER", yaml);
            StringAssert.Contains("PostProcessingVolume", yaml);
            StringAssert.Contains("'[SatelliteRig]'", yaml);
            StringAssert.Contains("SrdSatelliteRenderer", yaml);
            StringAssert.Contains("SrdInspectionController", yaml);
            StringAssert.Contains("SrdSubsystemCallouts", yaml);
            StringAssert.Contains("SrdTelemetrySimulator", yaml);
            StringAssert.Contains("SrdAudioManager", yaml);
            StringAssert.Contains("SrdExplodedViewController", yaml);
            StringAssert.Contains("SrdSunIlluminationController", yaml);
            StringAssert.Contains("SrdGroundTrackCones", yaml);
            StringAssert.Contains("SrdSpaceWeatherEnvironment", yaml);
            StringAssert.Contains("SrdMagneticTorquerVisualizer", yaml);
            StringAssert.Contains("SrdCinematicDirector", yaml);
            StringAssert.Contains("SrdTelemetryReplayRecorder", yaml);
            StringAssert.Contains("SrdPropulsionPlumeVisualizer", yaml);
            StringAssert.Contains("SrdThermalLegend", yaml);
            StringAssert.Contains("SrdConstellationFleetVisualizer", yaml);
            StringAssert.Contains("SrdStreamHealthMonitor", yaml);
            StringAssert.Contains("SrdGuidanceVectors", yaml);
            StringAssert.Contains("SrdFlightGauges", yaml);
        }
    }
}
