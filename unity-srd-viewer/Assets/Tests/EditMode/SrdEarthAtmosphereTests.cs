// OrbitDeck SRD Viewer — EditMode tests for SrdEarthAtmosphere.
//
// The Sub-Satellite-Point (SSP) tracking math is PURE (no GPU, no textures),
// so it is fully provable in EditMode — unlike the procedural Earth/cloud
// shells, which need a renderer and are NOT verified headlessly.
//
// The SSP invariant: TrackingRotationDeg(lat, lon) is the minimal rotation
// that carries the surface point at (lat, lon) to +Y (the nadir, directly
// under the spacecraft). We verify that invariant for a spread of lat/lon,
// including the poles (where the direction is parallel to +Y and a naive
// FromToRotation would be degenerate/NaN).

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdEarthAtmosphereTests
    {
        private const float AngleEpsDeg = 0.05f;

        [Test]
        public void SurfaceDirection_IsUnitVector_ForSpreadOfPoints()
        {
            float[] lats = { 0f, 30f, 60f, 45f, -45f };
            float[] lons = { 0f, 45f, 90f, 135f };
            for (int i = 0; i < lats.Length; i++)
            {
                for (int j = 0; j < lons.Length; j++)
                {
                    Vector3 d = SrdEarthAtmosphere.SurfaceDirectionDeg(lats[i], lons[j]);
                    Assert.That(d.magnitude, Is.EqualTo(1f).Within(1e-4f),
                        $"SurfaceDirectionDeg({lats[i]}, {lons[j]}) must be unit length, got {d.magnitude}");
                }
            }
        }

        [Test]
        public void SurfaceDirection_MatchesExpectedAxes()
        {
            // Equator/prime-meridian -> +X; north pole -> +Y; 90E equator -> +Z.
            Vector3 eq0 = SrdEarthAtmosphere.SurfaceDirectionDeg(0f, 0f);
            Assert.That(Vector3.Dot(eq0, Vector3.right), Is.EqualTo(1f).Within(1e-4f), "lat0/lon0 must be +X");

            Vector3 north = SrdEarthAtmosphere.SurfaceDirectionDeg(90f, 0f);
            Assert.That(Vector3.Dot(north, Vector3.up), Is.EqualTo(1f).Within(1e-4f), "lat90 must be +Y");

            Vector3 eq90 = SrdEarthAtmosphere.SurfaceDirectionDeg(0f, 90f);
            Assert.That(Vector3.Dot(eq90, Vector3.forward), Is.EqualTo(1f).Within(1e-4f), "lat0/lon90 must be +Z");
        }

        // THE SSP invariant: after applying TrackingRotationDeg, the surface
        // point at (lat, lon) must point at +Y (the nadir / spacecraft). This is
        // the geometric guarantee the whole Earth-tracking feature depends on.
        [Test]
        public void TrackingRotation_BringsSSPToNadir()
        {
            float[] lats = { 0f, 23.4f, 45f, 67.5f, 40f, -40f, -23.4f };
            float[] lons = { 0f, 77.5f, -122.4f, 150f, -179f, 180f };
            for (int i = 0; i < lats.Length; i++)
            {
                for (int j = 0; j < lons.Length; j++)
                {
                    float lat = lats[i];
                    float lon = lons[j];
                    Quaternion rot = SrdEarthAtmosphere.TrackingRotationDeg(lat, lon);
                    Vector3 surfaceDir = SrdEarthAtmosphere.SurfaceDirectionDeg(lat, lon);
                    Vector3 rotated = rot * surfaceDir;

                    float rotSqrMag = rot.x * rot.x + rot.y * rot.y + rot.z * rot.z + rot.w * rot.w;
                    Assert.That(rotSqrMag, Is.EqualTo(1f).Within(1e-4f),
                        $"rotation must stay a unit quaternion for ({lat},{lon}), sqrMag={rotSqrMag}");
                    Assert.That(Vector3.Distance(rotated, Vector3.up), Is.LessThan(AngleEpsDeg),
                        $"TrackingRotationDeg({lat},{lon}) must carry the SSP to +Y nadir, got {rotated}");
                }
            }
        }

        // The poles: the surface direction is exactly parallel to +Y, where
        // FromToRotation can be degenerate. TrackingRotationDeg clamps latitude
        // to +/-89.5 so the result stays finite and still near-nadir.
        [Test]
        public void TrackingRotation_HandlesPolesWithoutNaN()
        {
            foreach (float lat in new[] { 90f, -90f, 89.9f, -89.9f })
            {
                Quaternion rot = SrdEarthAtmosphere.TrackingRotationDeg(lat, 0f);
                Assert.IsFalse(float.IsNaN(rot.x) || float.IsNaN(rot.y) ||
                               float.IsNaN(rot.z) || float.IsNaN(rot.w),
                    $"rotation at lat {lat} must have no NaN components, got {rot}");

                // Even at the clamped pole, the (clamped) surface point ends near +Y.
                float clamped = Mathf.Clamp(lat, -89.5f, 89.5f);
                Vector3 rotated = rot * SrdEarthAtmosphere.SurfaceDirectionDeg(clamped, 0f);
                Assert.That(Vector3.Dot(rotated, Vector3.up), Is.GreaterThan(0.99f),
                    $"pole SSP (clamped to {clamped}) must land near +Y nadir, dot={Vector3.Dot(rotated, Vector3.up)}");
            }
        }

        [Test]
        public void Component_AttachesCleanly()
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            try
            {
                var atmo = go.AddComponent<SrdEarthAtmosphere>();
                Assert.IsNotNull(atmo.GetComponent<MeshRenderer>());
                Assert.IsTrue(atmo.trackSubSatellitePoint, "SSP tracking must be on by default");
            }
            finally
            {
                Object.DestroyImmediate(go);
            }
        }
    }
}
