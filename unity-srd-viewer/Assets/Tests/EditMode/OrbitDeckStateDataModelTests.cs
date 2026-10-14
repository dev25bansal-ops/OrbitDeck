// OrbitDeck SRD Viewer — EditMode data-model regression gate.
//
// SCOPE: pure logic. JsonUtility.FromJson<RdwMirrorState> is a synchronous
// serialization call — no scene, no display, no network needed in batchmode.
//
// WHY THIS TEST EXISTS:
//   Unity's JsonUtility matches JSON keys to C# fields BY NAME and SILENTLY
//   leaves a mistyped field at its default. A typo in OrbitDeckState.cs
//   (e.g. `currentDrawAmps` vs `currentDrawAmp`) would deserialize every wheel
//   to zero amps and the whole suite of rendering logic would still compile.
//   This test feeds a JSON literal built from the EXACT documented wire keys
//   (src/web/src/types/satellite.ts, the SatelliteState the host console
//   streams, plus the mirror_state envelope keys state/alarms/
//   missionTimeSeconds/from/ts from server.ts:3874) and asserts 40+ individual
//   field values. Any field-name typo in the C# model fails this test.
//
//   The literal is intentionally NOT built by serializing a C# object — that
//   would be a tautology (C# -> C#). The literal is the independent
//   ground truth: it says "the wire uses THESE keys" and the test proves the
//   C# model reads them.
//
//   The `state` object below carries the FULL SatelliteState shape (including
//   fields the lean C# model does not declare: spacecraftModel, spaceWeather,
//   magnetorquers, groundStations, battery.cells, rf.txPowerDbm, ...). That is
//   deliberate: the real wire carries them, and this asserts JsonUtility's
//   ignore-undeclared-JSON-fields behavior keeps the lean model working —
//   the host can add fields without breaking the viewer (documented in
//   OrbitDeckState.cs).

using System;
using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class OrbitDeckStateDataModelTests
    {
        private const float Eps = 1e-4f;

        // The exact wire keys from src/web/src/types/satellite.ts + the
        // mirror_state envelope from src/server/server.ts:3874
        //   socket.to(roomId).emit('mirror_state',
        //     { state, alarms, missionTimeSeconds, from, ts })
        //
        // NOTE: the envelope's top-level `missionTimeSeconds` and
        // `state.missionTimeSeconds` are DIFFERENT values here on purpose —
        // the test proves each lands in its own C# field.
        private const string WireJson = @"
        {
          ""state"": {
            ""timestamp"": 1730000000123,
            ""missionTimeSeconds"": 74213.75,
            ""spacecraftModel"": { ""id"": ""sc-001"", ""name"": ""TestSat"", ""category"": ""16U CubeSat"",
              ""busType"": ""Pixxel Firefly Class"", ""massKg"": 12.5, ""orbitAltitudeKm"": 550.2,
              ""inclinationDeg"": 97.4, ""primaryMission"": ""test"", ""payloadType"": ""EO"" },
            ""spaceWeather"": { ""solarXrayFlux"": ""B"", ""solarXrayMagnitude"": 0.0000024, ""kpIndex"": 3.0,
              ""solarWindSpeedKmS"": 412.0, ""protonFluxPfu"": 10.0, ""isInSaaRegion"": false,
              ""seuRiskLevel"": ""NOMINAL"", ""atmosphericDensityKgM3"": 0.0000000000025 },
            ""altitudeKm"": 550.25,
            ""velocityKmS"": 7.5934,
            ""latitudeDeg"": 47.25,
            ""longitudeDeg"": -112.75,
            ""inclinationDeg"": 97.4,
            ""inEclipse"": true,
            ""orbitalPeriodMin"": 95.5,
            ""apogeeKm"": 551.0,
            ""perigeeKm"": 549.0,
            ""groundStations"": [],
            ""activeGroundStation"": null,
            ""attitude"": {
              ""rollDeg"": 1.25,
              ""pitchDeg"": -2.5,
              ""yawDeg"": 90.125,
              ""ratesDegS"": [0.5, -0.25, 0.125],
              ""mode"": ""NadirPointing"",
              ""targetQuat"": [0.0, 0.0, 0.0, 1.0],
              ""estimatedQuat"": [0.01, 0.02, 0.03, 0.99]
            },
            ""reactionWheels"": [
              { ""id"": 1, ""serialNumber"": ""RW-0001"", ""speedRpm"": 4321.5, ""targetSpeedRpm"": 4300.0,
                ""currentDrawAmps"": 0.42, ""temperatureC"": 34.5, ""frictionCoeff"": 0.0012,
                ""health"": 97.5, ""status"": ""nominal"", ""isActive"": true },
              { ""id"": 2, ""serialNumber"": ""RW-0002"", ""speedRpm"": -287.25, ""targetSpeedRpm"": -300.0,
                ""currentDrawAmps"": 1.85, ""temperatureC"": 52.75, ""frictionCoeff"": 0.0158,
                ""health"": 61.5, ""status"": ""warning"", ""isActive"": true },
              { ""id"": 3, ""serialNumber"": ""RW-0003"", ""speedRpm"": 0.0, ""targetSpeedRpm"": 0.0,
                ""currentDrawAmps"": 0.0, ""temperatureC"": 41.0, ""frictionCoeff"": 0.0021,
                ""health"": 88.0, ""status"": ""offline"", ""isActive"": false },
              { ""id"": 4, ""serialNumber"": ""RW-0004"", ""speedRpm"": 1523.75, ""targetSpeedRpm"": 1500.0,
                ""currentDrawAmps"": 0.66, ""temperatureC"": 44.25, ""frictionCoeff"": 0.0033,
                ""health"": 93.0, ""status"": ""recovering"", ""isActive"": true }
            ],
            ""magnetorquers"": [
              { ""axis"": ""X"", ""dipoleMomentAm2"": 0.5, ""currentAmps"": 1.2, ""isActive"": true },
              { ""axis"": ""Y"", ""dipoleMomentAm2"": 0.0, ""currentAmps"": 0.0, ""isActive"": false },
              { ""axis"": ""Z"", ""dipoleMomentAm2"": 0.0, ""currentAmps"": 0.0, ""isActive"": false }
            ],
            ""starTrackers"": [
              { ""id"": 1, ""serialNumber"": ""ST-1001"", ""locked"": true, ""trackedStars"": 14,
                ""quaternion"": [0.1, 0.2, 0.3, 0.9], ""validRate"": true, ""status"": ""nominal"" },
              { ""id"": 2, ""serialNumber"": ""ST-1002"", ""locked"": false, ""trackedStars"": 3,
                ""quaternion"": [0.0, 0.0, 0.0, 1.0], ""validRate"": false, ""status"": ""critical"" }
            ],
            ""propulsion"": {
              ""propellantMassKg"": 42.75, ""tankPressureBar"": 28.5, ""chamberTempC"": 291.5,
              ""valveState"": ""Closed"", ""thrustN"": 0.0, ""specificImpulseS"": 225.0,
              ""status"": ""nominal""
            },
            ""battery"": {
              ""cells"": [ { ""id"": 1, ""voltageV"": 3.7, ""temperatureC"": 28.0,
                             ""stateOfChargePct"": 87.5, ""currentDrawAmps"": 1.2, ""status"": ""nominal"" } ],
              ""totalVoltageV"": 25.9, ""busVoltageV"": 28.0, ""totalCurrentAmps"": 1.85,
              ""stateOfChargePct"": 87.5, ""netPowerWatts"": -12.5, ""capacityAh"": 45.0,
              ""status"": ""nominal""
            },
            ""solarArrays"": [
              { ""panel"": ""Port"", ""sunAngleDeg"": 12.5, ""voltageV"": 27.5, ""currentAmps"": 2.25,
                ""powerWatts"": 61.9, ""isDeployed"": true, ""temperatureC"": 38.5 },
              { ""panel"": ""Starboard"", ""sunAngleDeg"": 12.75, ""voltageV"": 27.25, ""currentAmps"": 2.1,
                ""powerWatts"": 57.25, ""isDeployed"": true, ""temperatureC"": 55.25 }
            ],
            ""thermalNodes"": [
              { ""id"": ""OBC"", ""name"": ""On-Board Computer"", ""temperatureC"": 38.25,
                ""minTempLimitC"": 5.0, ""maxTempLimitC"": 55.0, ""heaterActive"": false, ""status"": ""nominal"" },
              { ""id"": ""BAT"", ""name"": ""Battery Pack"", ""temperatureC"": -5.5,
                ""minTempLimitC"": -10.0, ""maxTempLimitC"": 45.0, ""heaterActive"": true, ""status"": ""warning"" }
            ],
            ""rf"": {
              ""txPowerDbm"": 32.0, ""rxSignalDbm"": -95.5, ""snrDb"": 12.75, ""bitErrorRate"": 1.0e-9,
              ""downlinkDataRateKbps"": 256.0, ""uplinkDataRateKbps"": 64.0, ""carrierLock"": true,
              ""frequencyMhz"": 2266.5, ""polarization"": ""RHCP"", ""dopplerShiftHz"": 1250.0
            },
            ""globalHealth"": 88.5,
            ""activeAlarmsCount"": 2
          },
          ""alarms"": [
            { ""id"": ""alm-0001"", ""timestamp"": 1730000001000, ""subsystem"": ""adcs"",
              ""component"": ""RW-2"", ""severity"": ""warning"",
              ""title"": ""Wheel bearing friction"", ""message"": ""Friction coefficient rising above 0.015"",
              ""acknowledged"": false, ""cleared"": false, ""suggestedAction"": ""Rebalance wheel 2"" },
            { ""id"": ""alm-0002"", ""timestamp"": 1730000002000, ""subsystem"": ""thermal"",
              ""component"": ""BAT"", ""severity"": ""emergency"",
              ""title"": ""Battery temperature below limit"", ""message"": ""Heater engaged"",
              ""acknowledged"": true, ""cleared"": false }
          ],
          ""missionTimeSeconds"": 74213.8,
          ""from"": ""operator-alpha"",
          ""ts"": 1730000000999
        }";

        private static RdwMirrorState Deserialize()
        {
            // Exactly what SrdConnection.HandleSocketEvent does with the
            // re-serialized arg object (SrdConnection.cs:292).
            return JsonUtility.FromJson<RdwMirrorState>(WireJson);
        }

        // ---------------- envelope (mirror_state arg object) ----------------

        [Test]
        public void Envelope_FromTsMissionTime_Deserialize()
        {
            var m = Deserialize();
            Assert.IsNotNull(m, "envelope must deserialize");
            Assert.IsNotNull(m.state, "state must deserialize");
            Assert.AreEqual("operator-alpha", m.from);
            Assert.AreEqual(1730000000999L, m.ts);
            // Envelope missionTimeSeconds (74213.8) is distinct from
            // state.missionTimeSeconds (74213.75) — must not cross-contaminate.
            Assert.AreEqual(74213.8f, m.missionTimeSeconds, Eps);
        }

        // ---------------- orbit / scalar fields ----------------

        [Test]
        public void State_OrbitAndScalarFields_Deserialize()
        {
            var s = Deserialize().state;
            Assert.AreEqual(1730000000123L, s.timestamp);
            Assert.AreEqual(74213.75f, s.missionTimeSeconds, Eps);
            Assert.AreEqual(550.25f, s.altitudeKm, Eps);
            Assert.AreEqual(7.5934f, s.velocityKmS, Eps);
            Assert.AreEqual(47.25f, s.latitudeDeg, Eps);
            Assert.AreEqual(-112.75f, s.longitudeDeg, Eps);
            Assert.AreEqual(97.4f, s.inclinationDeg, Eps);
            Assert.IsTrue(s.inEclipse);
            Assert.AreEqual(95.5f, s.orbitalPeriodMin, Eps);
            Assert.AreEqual(88.5f, s.globalHealth, Eps);
            Assert.AreEqual(2, s.activeAlarmsCount);
        }

        // ---------------- attitude ----------------

        [Test]
        public void State_Attitude_Deserialize()
        {
            var a = Deserialize().state.attitude;
            Assert.IsNotNull(a);
            Assert.AreEqual(1.25f, a.rollDeg, Eps);
            Assert.AreEqual(-2.5f, a.pitchDeg, Eps);
            Assert.AreEqual(90.125f, a.yawDeg, Eps);
            Assert.IsNotNull(a.ratesDegS, "ratesDegS vector must deserialize");
            Assert.AreEqual(3, a.ratesDegS.Length);
            Assert.AreEqual(0.5f, a.ratesDegS[0], Eps);
            Assert.AreEqual(-0.25f, a.ratesDegS[1], Eps);
            Assert.AreEqual(0.125f, a.ratesDegS[2], Eps);
            Assert.AreEqual("NadirPointing", a.mode);
            // targetQuat/estimatedQuat are in the wire but NOT declared in the
            // lean C# model — JsonUtility must ignore them without error.
        }

        // ---------------- reaction wheels ----------------

        [Test]
        public void State_ReactionWheels_AllFourDeserialize()
        {
            var ws = Deserialize().state.reactionWheels;
            Assert.IsNotNull(ws);
            Assert.AreEqual(4, ws.Length);

            var w1 = ws[0];
            Assert.AreEqual(1, w1.id);
            Assert.AreEqual("RW-0001", w1.serialNumber);
            Assert.AreEqual(4321.5f, w1.speedRpm, Eps);
            Assert.AreEqual(4300.0f, w1.targetSpeedRpm, Eps);
            Assert.AreEqual(0.42f, w1.currentDrawAmps, Eps);
            Assert.AreEqual(34.5f, w1.temperatureC, Eps);
            Assert.AreEqual(0.0012f, w1.frictionCoeff, 1e-5f);
            Assert.AreEqual(97.5f, w1.health, Eps);
            Assert.AreEqual("nominal", w1.status);
            Assert.IsTrue(w1.isActive);

            var w2 = ws[1];
            Assert.AreEqual(2, w2.id);
            Assert.AreEqual("RW-0002", w2.serialNumber);
            Assert.AreEqual(-287.25f, w2.speedRpm, Eps);
            Assert.AreEqual(1.85f, w2.currentDrawAmps, Eps);
            Assert.AreEqual(0.0158f, w2.frictionCoeff, 1e-5f);
            Assert.AreEqual("warning", w2.status);

            var w3 = ws[2];
            Assert.AreEqual(3, w3.id);
            Assert.IsFalse(w3.isActive);
            Assert.AreEqual("offline", w3.status);

            var w4 = ws[3];
            Assert.AreEqual(4, w4.id);
            Assert.AreEqual(1523.75f, w4.speedRpm, Eps);
            Assert.AreEqual("recovering", w4.status);
        }

        // ---------------- star trackers ----------------

        [Test]
        public void State_StarTrackers_BothDeserialize()
        {
            var ts = Deserialize().state.starTrackers;
            Assert.IsNotNull(ts);
            Assert.AreEqual(2, ts.Length);

            Assert.AreEqual(1, ts[0].id);
            Assert.AreEqual("ST-1001", ts[0].serialNumber);
            Assert.IsTrue(ts[0].locked);
            Assert.AreEqual(14, ts[0].trackedStars);
            Assert.IsNotNull(ts[0].quaternion);
            Assert.AreEqual(4, ts[0].quaternion.Length);
            Assert.AreEqual(0.9f, ts[0].quaternion[3], Eps);
            Assert.IsTrue(ts[0].validRate);
            Assert.AreEqual("nominal", ts[0].status);

            Assert.AreEqual(2, ts[1].id);
            Assert.IsFalse(ts[1].locked);
            Assert.AreEqual(3, ts[1].trackedStars);
            Assert.IsFalse(ts[1].validRate);
            Assert.AreEqual("critical", ts[1].status);
        }

        // ---------------- propulsion / battery / rf ----------------

        [Test]
        public void State_Propulsion_Deserialize()
        {
            var p = Deserialize().state.propulsion;
            Assert.IsNotNull(p);
            Assert.AreEqual(42.75f, p.propellantMassKg, Eps);
            Assert.AreEqual(28.5f, p.tankPressureBar, Eps);
            Assert.AreEqual(291.5f, p.chamberTempC, Eps);
            Assert.AreEqual("Closed", p.valveState);
            Assert.AreEqual(0.0f, p.thrustN, Eps);
            Assert.AreEqual(225.0f, p.specificImpulseS, Eps);
            Assert.AreEqual("nominal", p.status);
        }

        [Test]
        public void State_Battery_Deserialize_CellsIgnored()
        {
            var b = Deserialize().state.battery;
            Assert.IsNotNull(b);
            Assert.AreEqual(25.9f, b.totalVoltageV, Eps);
            Assert.AreEqual(28.0f, b.busVoltageV, Eps);
            Assert.AreEqual(1.85f, b.totalCurrentAmps, Eps);
            Assert.AreEqual(87.5f, b.stateOfChargePct, Eps);
            Assert.AreEqual(-12.5f, b.netPowerWatts, Eps);
            Assert.AreEqual("nominal", b.status);
            // battery.cells and battery.capacityAh are wire fields the lean C#
            // model omits — they must be ignored, not fatal.
        }

        [Test]
        public void State_Rf_Deserialize()
        {
            var rf = Deserialize().state.rf;
            Assert.IsNotNull(rf);
            Assert.AreEqual(12.75f, rf.snrDb, Eps);
            Assert.IsTrue(rf.carrierLock);
            Assert.AreEqual(2266.5f, rf.frequencyMhz, Eps);
            // txPowerDbm/rxSignalDbm/bitErrorRate/data rates/polarization/
            // dopplerShiftHz are wire fields the lean C# model omits — ignored.
        }

        // ---------------- thermal nodes / solar arrays ----------------

        [Test]
        public void State_ThermalNodes_Deserialize()
        {
            var ns = Deserialize().state.thermalNodes;
            Assert.IsNotNull(ns);
            Assert.AreEqual(2, ns.Length);

            Assert.AreEqual("OBC", ns[0].id);
            Assert.AreEqual("On-Board Computer", ns[0].name);
            Assert.AreEqual(38.25f, ns[0].temperatureC, Eps);
            Assert.AreEqual(5.0f, ns[0].minTempLimitC, Eps);
            Assert.AreEqual(55.0f, ns[0].maxTempLimitC, Eps);
            Assert.IsFalse(ns[0].heaterActive);
            Assert.AreEqual("nominal", ns[0].status);

            Assert.AreEqual("BAT", ns[1].id);
            Assert.AreEqual(-5.5f, ns[1].temperatureC, Eps);
            Assert.IsTrue(ns[1].heaterActive);
            Assert.AreEqual("warning", ns[1].status);
        }

        [Test]
        public void State_SolarArrays_Deserialize()
        {
            var sa = Deserialize().state.solarArrays;
            Assert.IsNotNull(sa);
            Assert.AreEqual(2, sa.Length);

            Assert.AreEqual("Port", sa[0].panel);
            Assert.AreEqual(12.5f, sa[0].sunAngleDeg, Eps);
            Assert.AreEqual(27.5f, sa[0].voltageV, Eps);
            Assert.AreEqual(2.25f, sa[0].currentAmps, Eps);
            Assert.AreEqual(61.9f, sa[0].powerWatts, Eps);
            Assert.IsTrue(sa[0].isDeployed);
            Assert.AreEqual(38.5f, sa[0].temperatureC, Eps);

            Assert.AreEqual("Starboard", sa[1].panel);
            Assert.AreEqual(55.25f, sa[1].temperatureC, Eps);
        }

        // ---------------- alarms ----------------

        [Test]
        public void State_Alarms_Deserialize_IncludingOptionalField()
        {
            var alarms = Deserialize().alarms;
            Assert.IsNotNull(alarms);
            Assert.AreEqual(2, alarms.Length);

            Assert.AreEqual("alm-0001", alarms[0].id);
            Assert.AreEqual(1730000001000L, alarms[0].timestamp);
            Assert.AreEqual("adcs", alarms[0].subsystem);
            Assert.AreEqual("RW-2", alarms[0].component);
            Assert.AreEqual("warning", alarms[0].severity);
            Assert.AreEqual("Wheel bearing friction", alarms[0].title);
            Assert.AreEqual("Friction coefficient rising above 0.015", alarms[0].message);
            Assert.IsFalse(alarms[0].acknowledged);
            Assert.IsFalse(alarms[0].cleared);
            Assert.AreEqual("Rebalance wheel 2", alarms[0].suggestedAction);

            Assert.AreEqual("alm-0002", alarms[1].id);
            Assert.AreEqual("emergency", alarms[1].severity);
            Assert.IsTrue(alarms[1].acknowledged);
            // suggestedAction is OPTIONAL in the wire model (AlarmItem.
            // suggestedAction?) — alarm 2 omits it; must stay null.
            Assert.IsNull(alarms[1].suggestedAction);
        }

        // ---------------- helper accessors (renderer contract) -------------

        [Test]
        public void Helpers_WheelById_ReturnsMatchingWheel()
        {
            var s = Deserialize().state;
            // Wheel(2) must return the id-2 wheel by its distinctive values —
            // proves the lookup matches `id`, and the values survived.
            var w2 = s.Wheel(2);
            Assert.IsNotNull(w2);
            Assert.AreEqual("RW-0002", w2.serialNumber);
            Assert.AreEqual("warning", w2.status);

            var w1 = s.Wheel(1);
            Assert.IsNotNull(w1);
            Assert.AreEqual("RW-0001", w1.serialNumber);
        }

        [Test]
        public void Helpers_TrackerById_ReturnsMatchingTracker()
        {
            var s = Deserialize().state;
            var t1 = s.Tracker(1);
            Assert.IsNotNull(t1);
            Assert.AreEqual("ST-1001", t1.serialNumber);
            Assert.IsTrue(t1.locked);

            var t2 = s.Tracker(2);
            Assert.IsNotNull(t2);
            Assert.AreEqual("ST-1002", t2.serialNumber);
        }

        [Test]
        public void Helpers_MissingIds_ReturnNull_RendererNoOp()
        {
            // The renderer (SrdSatelliteRenderer.SpinWheel/Tint) relies on
            // Wheel(id)/Tracker(id) returning null for a missing id — a no-op,
            // never an exception.
            var s = Deserialize().state;
            Assert.IsNull(s.Wheel(99));
            Assert.IsNull(s.Wheel(0));
            Assert.IsNull(s.Tracker(99));
        }

        [Test]
        public void Helpers_NullArrays_ReturnNull_NotThrow()
        {
            // A state frame that omits reactionWheels/starTrackers entirely
            // (JsonUtility leaves the arrays null) must make the helpers
            // return null, not throw — the renderer calls these every frame.
            var s = JsonUtility.FromJson<RdwState>(
                "{ \"altitudeKm\": 550.25, \"globalHealth\": 50.0 }");
            Assert.IsNotNull(s);
            Assert.AreEqual(550.25f, s.altitudeKm, Eps);
            Assert.IsNull(s.reactionWheels);
            Assert.IsNull(s.starTrackers);
            Assert.IsNull(s.Wheel(1));
            Assert.IsNull(s.Tracker(1));
            // Missing nested [Serializable] objects: REAL Unity JsonUtility
            // materializes them as DEFAULT INSTANCES (not null) — pinned here
            // against the actual editor (an earlier draft of this test assumed
            // null; the 52/53 run proved the true semantics). What the renderer
            // actually relies on: a defaulted attitude is all-zero angles
            // (SafeDegToRad(0) -> level bus, no NaN), and the missing ARRAYS
            // above stay null so the by-id helpers return null (asserted above).
            Assert.IsNotNull(s.attitude);
            Assert.AreEqual(0f, s.attitude.rollDeg, Eps);
            Assert.AreEqual(0f, s.attitude.pitchDeg, Eps);
            Assert.AreEqual(0f, s.attitude.yawDeg, Eps);
            Assert.IsNotNull(s.propulsion);
        }

        [Test]
        public void Helpers_WheelLookupIsByIdNotByIndex()
        {
            // Pure-logic proof the helper matches `id` (not the array index):
            // an out-of-order array must still route Wheel(1) to the id-1 wheel.
            var s = JsonUtility.FromJson<RdwState>(@"
            { ""reactionWheels"": [
                { ""id"": 3, ""serialNumber"": ""RW-0003"", ""speedRpm"": 0.0 },
                { ""id"": 1, ""serialNumber"": ""RW-0001"", ""speedRpm"": 100.0 }
              ] }");
            var w = s.Wheel(1);
            Assert.IsNotNull(w);
            Assert.AreEqual("RW-0001", w.serialNumber);
            Assert.AreEqual(100.0f, w.speedRpm, Eps);
        }

        // ---------------- lean-model tolerance ----------------

        [Test]
        public void Model_UndeclaredWireFields_AreIgnoredNotFatal()
        {
            // The full SatelliteState carries many fields the lean C# model
            // does not declare. The whole payload above (spacecraftModel,
            // spaceWeather, magnetorquers, groundStations, battery.cells,
            // rf extras, attitude targetQuat/estimatedQuat, apogeeKm, ...)
            // already proves this — but pin the contract explicitly:
            // deserialization succeeds AND the declared fields are correct.
            var m = Deserialize();
            Assert.IsNotNull(m.state);
            Assert.AreEqual("NadirPointing", m.state.attitude.mode);
            Assert.AreEqual("RW-0002", m.state.reactionWheels[1].serialNumber);
        }
    }
}
