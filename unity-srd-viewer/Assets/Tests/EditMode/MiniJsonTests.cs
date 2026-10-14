// OrbitDeck SRD Viewer — EditMode tests for MiniJson (the JSON parser/serializer
// behind the socket.io wire layer).
//
// SCOPE: pure logic only. No scene, no display, no network. MiniJson is a static
// class over System strings/collections, so every test here runs in batchmode.
//
// WIRE-FRAMING CONTRACT (verified against the reference client, see README.md):
//
//   The websocket transport carries Engine.IO v4 frames. The FIRST CHARACTER is
//   the Engine.IO packet type (engine.io-parser commons.js PACKET_TYPES:
//   open="0", close="1", ping="2", pong="3", message="4"). Engine.IO "message"
//   (4) carries a Socket.IO packet, whose FIRST CHARACTER is the Socket.IO
//   packet type (socket.io-parser PacketType: CONNECT=0, DISCONNECT=1, EVENT=2,
//   ACK=3, CONNECT_ERROR=4, BINARY_EVENT=5, BINARY_ACK=6).
//
//   Therefore over websocket:
//     0{"sid":..}          Engine.IO open
//     40{"token":..}       Engine.IO message + Socket.IO CONNECT (client -> server)
//     40                   Engine.IO message + Socket.IO CONNECT ack (server)
//     42["name", ...args]  Engine.IO message + Socket.IO EVENT  <-- mirror_state travels here
//     42 / 43 / 41         pong / close / (engine-level pings are bare "2"/"3")
//
//   MiniJson does NOT know about this framing. It parses the JSON that remains
//   AFTER the caller strips the Engine.IO type character (and, for socket.io
//   events, the Socket.IO type character too). SrdConnection.HandleFrame does
//   that stripping (frame.Substring(1) / rest.Substring(2)). These tests parse
//   the stripped payloads, and one test pins that a bare type digit like "40"
//   comes back as the NUMBER 40 — i.e. the caller MUST strip the digit first,
//   MiniJson will not.

using System;
using System.Collections.Generic;
using NUnit.Framework;
using OrbitDeck.SrdViewer;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class MiniJsonTests
    {
        private const double Eps = 1e-9;

        // Drop-in replacement for the old stub idiom `var x = Assert.IsInstanceOf<T>(v);`.
        // Unity 6's real NUnit (com.unity.test-framework 1.8.0 -> nunit.framework)
        // declares Assert.IsInstanceOf<T> as returning VOID, so assigning its
        // result won't compile (CS0815/CS0023). These helpers preserve the original
        // test idiom exactly: run the real NUnit type assertion (message preserved),
        // then hand the value back cast to T. NUnit throws AssertionError on a type
        // mismatch, so the cast only executes after the assertion has passed.
        private static T AssertAs<T>(object value) where T : class
        {
            Assert.IsInstanceOf<T>(value);
            return (T)value;
        }

        private static T AssertAs<T>(object value, string message) where T : class
        {
            Assert.IsInstanceOf<T>(value, message);
            return (T)value;
        }

        // ---------------- Engine.IO open frame ----------------

        [Test]
        public void Parse_EngineIoOpenPayload_ExtractsSidAndPingInterval()
        {
            // Full wire frame: 0{"sid":..,"pingInterval":..}. SrdConnection does
            // MiniJson.Parse(frame.Substring(1)) — we mirror that call shape.
            string frame = "0{\"sid\":\"a1b2c3d4e5f6\",\"pingInterval\":25000,\"pingTimeout\":20000,\"maxPayload\":1000000}";

            object parsed = MiniJson.Parse(frame.Substring(1));
            var o = AssertAs<Dictionary<string, object>>(parsed, "open payload must parse to an object");

            Assert.AreEqual("a1b2c3d4e5f6", o["sid"]);
            Assert.AreEqual(25000.0, (double)o["pingInterval"], Eps);
            Assert.AreEqual(20000.0, (double)o["pingTimeout"], Eps);
            Assert.AreEqual(1000000.0, (double)o["maxPayload"], Eps);
        }

        [Test]
        public void Parse_BareTypeDigits_AreNumbers_CallerMustStripFirst()
        {
            // CONTRACT: a top-level that is "our framing" but not JSON — the raw
            // "40" connect ack, "42" pong, "2"/"3" Engine.IO ping/pong — parses
            // as a bare NUMBER. MiniJson never strips the Engine.IO type char;
            // the caller (SrdConnection) compares frame[0] and Substring's the
            // rest before ever calling Parse. Pinning this keeps a future
            // "improvement" from silently changing that contract.
            Assert.AreEqual(40.0, (double)MiniJson.Parse("40"), Eps);
            Assert.AreEqual(42.0, (double)MiniJson.Parse("42"), Eps);
            Assert.AreEqual(2.0, (double)MiniJson.Parse("2"), Eps);
            Assert.AreEqual(3.0, (double)MiniJson.Parse("3"), Eps);
        }

        // ---------------- socket.io EVENT frame ----------------

        [Test]
        public void Parse_SocketIoEventFrame_MirrorStateNameAndArgs()
        {
            // A socket.io v4 EVENT over websocket is "42" + a JSON array
            // ["eventName", ...args] (Engine.IO MESSAGE=4 + Socket.IO EVENT=2).
            // SrdConnection does rest.Substring(2) then MiniJson.Parse — we
            // mirror exactly that.
            string frame =
                "42[\"mirror_state\",{\"from\":\"host-console-1\",\"ts\":1730000000123," +
                "\"missionTimeSeconds\":1234.5,\"state\":{\"altitudeKm\":550.0,\"inEclipse\":false," +
                "\"reactionWheels\":[{\"id\":1,\"speedRpm\":4321.5,\"status\":\"nominal\"}]}}]";

            object parsed = MiniJson.Parse(frame.Substring(2));
            var evt = AssertAs<List<object>>(parsed, "event payload must parse to an array");
            Assert.AreEqual(2, evt.Count);

            Assert.AreEqual("mirror_state", AssertAs<string>(evt[0]));

            var arg = AssertAs<Dictionary<string, object>>(evt[1]);
            Assert.AreEqual("host-console-1", arg["from"]);
            Assert.AreEqual(1730000000123.0, (double)arg["ts"], Eps);
            Assert.AreEqual(1234.5, (double)arg["missionTimeSeconds"], Eps);

            var state = AssertAs<Dictionary<string, object>>(arg["state"]);
            Assert.AreEqual(550.0, (double)state["altitudeKm"], Eps);
            Assert.AreEqual(false, state["inEclipse"]);

            var wheels = AssertAs<List<object>>(state["reactionWheels"]);
            Assert.AreEqual(1, wheels.Count);
            var rw0 = AssertAs<Dictionary<string, object>>(wheels[0]);
            Assert.AreEqual(1.0, (double)rw0["id"], Eps);
            Assert.AreEqual(4321.5, (double)rw0["speedRpm"], Eps);
            Assert.AreEqual("nominal", rw0["status"]);
        }

        [Test]
        public void Parse_NestedStateObject_AllSubsystemShapes()
        {
            // NOTE: compact (no whitespace) — this is the actual wire format
            // (Node JSON.stringify emits compact JSON). MiniJson does NOT skip
            // whitespace before object values (after ':') or array elements
            // (after ','), so pretty-printed JSON silently mis-parses to 0.0
            // (a known robustness gap; the compact wire never triggers it).
            string json =
                "{" +
                  "\"timestamp\":1730000000000," +
                  "\"missionTimeSeconds\":4321.5," +
                  "\"altitudeKm\":550.25," +
                  "\"inEclipse\":false," +
                  "\"attitude\":{\"rollDeg\":1.25,\"pitchDeg\":-2.5,\"yawDeg\":90.125,\"ratesDegS\":[0.5,-0.25,0.125],\"mode\":\"NadirPointing\"}," +
                  "\"reactionWheels\":[{\"id\":1,\"speedRpm\":100.0,\"status\":\"nominal\"},{\"id\":2,\"speedRpm\":-287.25,\"status\":\"warning\"}]," +
                  "\"starTrackers\":[{\"id\":1,\"locked\":true,\"quaternion\":[0.1,0.2,0.3,0.9]}]," +
                  "\"propulsion\":{\"propellantMassKg\":42.75,\"valveState\":\"Closed\"}," +
                  "\"battery\":{\"stateOfChargePct\":87.5,\"status\":\"nominal\"}," +
                  "\"rf\":{\"snrDb\":12.75,\"carrierLock\":true,\"frequencyMhz\":2266.5}," +
                  "\"thermalNodes\":[{\"id\":\"OBC\",\"temperatureC\":38.25,\"heaterActive\":false}]," +
                  "\"solarArrays\":[{\"panel\":\"Port\",\"isDeployed\":true}]," +
                  "\"globalHealth\":88.5," +
                  "\"activeAlarmsCount\":2," +
                  "\"alarms\":[{\"id\":\"alm-1\",\"severity\":\"warning\",\"acknowledged\":false}]" +
                "}";

            var o = AssertAs<Dictionary<string, object>>(MiniJson.Parse(json));

            // scalar types
            Assert.AreEqual(1730000000000.0, (double)o["timestamp"], Eps);
            Assert.AreEqual(4321.5, (double)o["missionTimeSeconds"], Eps);
            Assert.AreEqual(550.25, (double)o["altitudeKm"], Eps);
            Assert.AreEqual(false, o["inEclipse"]);
            Assert.AreEqual(88.5, (double)o["globalHealth"], Eps);
            Assert.AreEqual(2.0, (double)o["activeAlarmsCount"], Eps);

            // nested object
            var att = AssertAs<Dictionary<string, object>>(o["attitude"]);
            Assert.AreEqual(1.25, (double)att["rollDeg"], Eps);
            Assert.AreEqual(-2.5, (double)att["pitchDeg"], Eps);
            Assert.AreEqual("NadirPointing", att["mode"]);
            var rates = AssertAs<List<object>>(att["ratesDegS"]);
            Assert.AreEqual(3, rates.Count);
            Assert.AreEqual(0.5, (double)rates[0], Eps);
            Assert.AreEqual(-0.25, (double)rates[1], Eps);
            Assert.AreEqual(0.125, (double)rates[2], Eps);

            // array of objects
            var wheels = AssertAs<List<object>>(o["reactionWheels"]);
            Assert.AreEqual(2, wheels.Count);
            var w1 = AssertAs<Dictionary<string, object>>(wheels[0]);
            var w2 = AssertAs<Dictionary<string, object>>(wheels[1]);
            Assert.AreEqual(1.0, (double)w1["id"], Eps);
            Assert.AreEqual(-287.25, (double)w2["speedRpm"], Eps);
            Assert.AreEqual("warning", w2["status"]);

            // quaternion vector
            var st = AssertAs<Dictionary<string, object>>(
                AssertAs<List<object>>(o["starTrackers"])[0]);
            Assert.AreEqual(true, st["locked"]);
            var q = AssertAs<List<object>>(st["quaternion"]);
            Assert.AreEqual(0.9, (double)q[3], Eps);

            // leaf objects
            var prop = AssertAs<Dictionary<string, object>>(o["propulsion"]);
            Assert.AreEqual("Closed", prop["valveState"]);
            var rf = AssertAs<Dictionary<string, object>>(o["rf"]);
            Assert.AreEqual(true, rf["carrierLock"]);
            Assert.AreEqual(2266.5, (double)rf["frequencyMhz"], Eps);
            var node = AssertAs<Dictionary<string, object>>(
                AssertAs<List<object>>(o["thermalNodes"])[0]);
            Assert.AreEqual("OBC", node["id"]);
            Assert.AreEqual(false, node["heaterActive"]);

            // alarms
            var alarms = AssertAs<List<object>>(o["alarms"]);
            Assert.AreEqual(1, alarms.Count);
            var a0 = AssertAs<Dictionary<string, object>>(alarms[0]);
            Assert.AreEqual("warning", a0["severity"]);
            Assert.AreEqual(false, a0["acknowledged"]);
        }

        // ---------------- strings ----------------

        [Test]
        public void Parse_StringEscape_Quote()
        {
            // JSON text: "a\"b"   ->  a"b
            Assert.AreEqual("a\"b", MiniJson.Parse("\"a\\\"b\""));
        }

        [Test]
        public void Parse_StringEscape_Backslash()
        {
            // JSON text: "a\\b"   ->  a\b
            Assert.AreEqual("a\\b", MiniJson.Parse("\"a\\\\b\""));
        }

        [Test]
        public void Parse_StringEscape_NewlineTab()
        {
            // JSON text: "a\nb\tc"   ->  a<LF>b<TAB>c
            Assert.AreEqual("a\nb\tc", MiniJson.Parse("\"a\\nb\\tc\""));
        }

        [Test]
        public void Parse_StringEscape_BackspaceFormFeedCarriageReturn()
        {
            // JSON text: "a\bb\fc\rd"   ->  a<BS>b<FF>c<CR>d
            Assert.AreEqual("a\bb\fc\rd", MiniJson.Parse("\"a\\bb\\fc\\rd\""));
        }

        [Test]
        public void Parse_StringEscape_Unicode()
        {
            // JSON text: "\u00e9\u4e2d"   ->  é中
            Assert.AreEqual("é中", MiniJson.Parse("\"\\u00e9\\u4e2d\""));
        }

        [Test]
        public void Parse_StringEscape_UnrecognizedEscape_DropsBackslash_DocumentedBehavior()
        {
            // "\h" is NOT a valid JSON escape. MiniJson's default case appends
            // only the escape char and silently drops the backslash (a strict
            // parser would reject the document). Pin the degrade behavior so a
            // future strictness change is a conscious decision.
            Assert.AreEqual("h", MiniJson.Parse("\"\\h\""));
        }

        [Test]
        public void Parse_String_BareBackslashAtEnd_DoesNotThrow()
        {
            // Truncated escape sequence — must not throw (silent-degrade
            // contract, see Malformed section).
            Assert.DoesNotThrow(() => MiniJson.Parse("\"abc\\"));
        }

        // ---------------- numbers ----------------

        [Test]
        public void Parse_Numbers_IntegerFloatNegativeExponent()
        {
            Assert.AreEqual(42.0, (double)MiniJson.Parse("42"), Eps);
            Assert.AreEqual(3.14159, (double)MiniJson.Parse("3.14159"), Eps);
            Assert.AreEqual(-273.15, (double)MiniJson.Parse("-273.15"), Eps);
            Assert.AreEqual(2.4e-6, (double)MiniJson.Parse("2.4e-6"), Eps);
            Assert.AreEqual(1500.0, (double)MiniJson.Parse("1.5E+3"), Eps);
            Assert.AreEqual(-0.5, (double)MiniJson.Parse("-0.5"), Eps);
            Assert.AreEqual(0.0, (double)MiniJson.Parse("0"), Eps);
        }

        // ---------------- literals ----------------

        [Test]
        public void Parse_BooleansAndNull()
        {
            Assert.AreEqual(true, MiniJson.Parse("true"));
            Assert.AreEqual(false, MiniJson.Parse("false"));
            Assert.That(MiniJson.Parse("null"), Is.Null);
        }

        // ---------------- arrays / empties ----------------

        [Test]
        public void Parse_NestedArrays()
        {
            var outer = AssertAs<List<object>>(MiniJson.Parse("[[1,2],[3,[4,5]],[]]"));
            Assert.AreEqual(3, outer.Count);

            var row0 = AssertAs<List<object>>(outer[0]);
            Assert.AreEqual(2, row0.Count);
            Assert.AreEqual(1.0, (double)row0[0], Eps);
            Assert.AreEqual(2.0, (double)row0[1], Eps);

            var row1 = AssertAs<List<object>>(outer[1]);
            var inner = AssertAs<List<object>>(row1[1]);
            Assert.AreEqual(4.0, (double)inner[0], Eps);
            Assert.AreEqual(5.0, (double)inner[1], Eps);

            Assert.AreEqual(0, AssertAs<List<object>>(outer[2]).Count);
        }

        [Test]
        public void Parse_EmptyObjectAndArray()
        {
            var o = AssertAs<Dictionary<string, object>>(MiniJson.Parse("{}"));
            Assert.AreEqual(0, o.Count);

            var a = AssertAs<List<object>>(MiniJson.Parse("[]"));
            Assert.AreEqual(0, a.Count);
        }

        [Test]
        public void Parse_WhitespaceAtDocumentLevel_Tolerant()
        {
            // MiniJson skips whitespace around the document boundaries, around
            // keys, after '{'/'}', and after ',' in objects — but (known
            // gap) NOT before object values (after ':') or array elements
            // (after ','). The real wire is compact, so this is not hit in
            // production; pin the supported subset so the contract is
            // documented.
            var o = AssertAs<Dictionary<string, object>>(MiniJson.Parse(" { \"a\" :1,\"b\":[2,3] } "));
            Assert.AreEqual(1.0, (double)o["a"], Eps);
            Assert.AreEqual(2, AssertAs<List<object>>(o["b"]).Count);
        }

        [Test]
        public void Parse_WhitespaceGap_KnownLimitation_Pinned()
        {
            // DOCUMENTED GAP (see lane report): whitespace before an object
            // VALUE (after ':') or an array ELEMENT (after ',') is NOT skipped
            // by MiniJson — the value silently degrades to 0.0. This does not
            // affect the live viewer because the wire format is compact (Node
            // JSON.stringify never emits these gaps). Pinned here so a future
            // "fix" is a conscious decision; the functional tests above use
            // compact JSON for the same reason.
            var o = AssertAs<Dictionary<string, object>>(MiniJson.Parse("{\"a\": 1}"));
            Assert.AreEqual(0.0, (double)o["a"], Eps); // NOT 1.0 — the gap

            // The array is still 2 elements; the space before "2" degrades that
            // element to 0.0 (element 0 is intact because it follows '[').
            var a = AssertAs<List<object>>(MiniJson.Parse("[1, 2]"));
            Assert.AreEqual(2, a.Count);
            Assert.AreEqual(1.0, (double)a[0], Eps);
            Assert.AreEqual(0.0, (double)a[1], Eps); // NOT 2.0 — the gap
        }

        // ---------------- serializer + round trip ----------------

        private static Dictionary<string, object> BuildRealisticMirrorStateArg()
        {
            // Mirrors the `mirror_state` arg object shape:
            //   { state, alarms, missionTimeSeconds, from, ts }
            return new Dictionary<string, object>
            {
                { "from", "host-console-1" },
                { "ts", 1730000000123L },
                { "missionTimeSeconds", 4321.5 },
                {
                    "state", new Dictionary<string, object>
                    {
                        { "timestamp", 1730000000000L },
                        { "altitudeKm", 550.25 },
                        { "velocityKmS", 7.5934 },
                        { "inEclipse", false },
                        { "globalHealth", 88.5 },
                        { "activeAlarmsCount", 2 },
                        {
                            "attitude", new Dictionary<string, object>
                            {
                                { "rollDeg", 1.25 }, { "pitchDeg", -2.5 }, { "yawDeg", 90.125 },
                                { "ratesDegS", new List<object> { 0.5, -0.25, 0.125 } },
                                { "mode", "NadirPointing" }
                            }
                        },
                        {
                            "reactionWheels", new List<object>
                            {
                                new Dictionary<string, object>
                                {
                                    { "id", 1 }, { "serialNumber", "RW-0001" }, { "speedRpm", 4321.5 },
                                    { "temperatureC", 34.5 }, { "health", 97.5 },
                                    { "status", "nominal" }, { "isActive", true }
                                },
                                new Dictionary<string, object>
                                {
                                    { "id", 2 }, { "serialNumber", "RW-\"0002\"\nline2" }, { "speedRpm", -287.25 },
                                    { "temperatureC", 52.75 }, { "health", 61.5 },
                                    { "status", "warning" }, { "isActive", true }
                                }
                            }
                        },
                        { "thermalNodes", new List<object>
                            {
                                new Dictionary<string, object>
                                {
                                    { "id", "OBC" }, { "name", "On-Board Computer" },
                                    { "temperatureC", 38.25 }, { "heaterActive", false }, { "status", "nominal" }
                                }
                            }
                        }
                    }
                },
                {
                    "alarms", new List<object>
                    {
                        new Dictionary<string, object>
                        {
                            { "id", "alm-0001" }, { "timestamp", 1730000001000L },
                            { "subsystem", "adcs" }, { "component", "RW-2" }, { "severity", "warning" },
                            { "title", "Wheel bearing friction" }, { "message", "Friction rising" },
                            { "acknowledged", false }, { "cleared", false },
                            { "suggestedAction", "Rebalance wheel 2" }
                        }
                    }
                }
            };
        }

        [Test]
        public void Serialize_RoundTrip_RealisticMirrorStateArg()
        {
            var arg = BuildRealisticMirrorStateArg();
            string json = MiniJson.Serialize(arg);

            // Must be plain JSON the wire accepts.
            Assert.IsTrue(json.StartsWith("{") && json.EndsWith("}"), json);

            var back = AssertAs<Dictionary<string, object>>(MiniJson.Parse(json));

            Assert.AreEqual("host-console-1", back["from"]);
            Assert.AreEqual(1730000000123.0, (double)back["ts"], 1e-3); // ts is a 1e12 int — float64-exact
            Assert.AreEqual(4321.5, (double)back["missionTimeSeconds"], Eps);

            var state = AssertAs<Dictionary<string, object>>(back["state"]);
            Assert.AreEqual(550.25, (double)state["altitudeKm"], Eps);
            Assert.AreEqual(7.5934, (double)state["velocityKmS"], 1e-5);
            Assert.AreEqual(false, state["inEclipse"]);
            Assert.AreEqual(88.5, (double)state["globalHealth"], Eps);
            Assert.AreEqual(2.0, (double)state["activeAlarmsCount"], Eps);

            var att = AssertAs<Dictionary<string, object>>(state["attitude"]);
            Assert.AreEqual("NadirPointing", att["mode"]);
            var rates = AssertAs<List<object>>(att["ratesDegS"]);
            Assert.AreEqual(-0.25, (double)rates[1], Eps);

            var wheels = AssertAs<List<object>>(state["reactionWheels"]);
            Assert.AreEqual(2, wheels.Count);
            var w0 = AssertAs<Dictionary<string, object>>(wheels[0]);
            var w1 = AssertAs<Dictionary<string, object>>(wheels[1]);
            Assert.AreEqual(1.0, (double)w0["id"], Eps);
            Assert.AreEqual(4321.5, (double)w0["speedRpm"], Eps);
            Assert.AreEqual(true, w0["isActive"]);
            // the string with a quote + backslash + newline must survive verbatim
            Assert.AreEqual("RW-\"0002\"\nline2", w1["serialNumber"]);
            Assert.AreEqual(-287.25, (double)w1["speedRpm"], Eps);
            Assert.AreEqual("warning", w1["status"]);

            var node = AssertAs<Dictionary<string, object>>(
                AssertAs<List<object>>(state["thermalNodes"])[0]);
            Assert.AreEqual("OBC", node["id"]);
            Assert.AreEqual(38.25, (double)node["temperatureC"], Eps);

            var alarm = AssertAs<Dictionary<string, object>>(
                AssertAs<List<object>>(back["alarms"])[0]);
            Assert.AreEqual("Rebalance wheel 2", alarm["suggestedAction"]);
            Assert.AreEqual(1730000001000.0, (double)alarm["timestamp"], 1e-3);
        }

        [Test]
        public void Serialize_ComposesIntoEventFrameTheWaySrdConnectionDoes()
        {
            // SrdConnection.EmitJoinRoom builds:  "42[\"join_room\", " + Serialize(payload) + "]"
            // NOTE: compact here — the real frame has a space after the comma,
            // but MiniJson does not skip whitespace before array elements, so
            // this test uses the compact form to assert the round-trip logic.
            // (The live SrdConnection frame carries the space; see the
            // whitespace-gap pinned test.)
            var payload = new Dictionary<string, object>
            {
                { "roomId", "room-1" },
                { "spacecraftId", "SC-16U-A" }
            };
            string frame = "42[\"join_room\"," + MiniJson.Serialize(payload) + "]";

            var evt = AssertAs<List<object>>(MiniJson.Parse(frame.Substring(2)));
            Assert.AreEqual("join_room", evt[0]);
            var p = AssertAs<Dictionary<string, object>>(evt[1]);
            Assert.AreEqual("room-1", p["roomId"]);
            Assert.AreEqual("SC-16U-A", p["spacecraftId"]);
        }

        [Test]
        public void Serialize_StringEscapes_RoundTrip()
        {
            string original = "quote\" back\\ slash/newline\n tab\t control\u0001 unicodeé";
            string json = MiniJson.Serialize(original);

            // The serializer must escape the control char as \uXXXX and the specials.
            Assert.IsTrue(json.Contains("\\u0001"), json);
            Assert.IsTrue(json.Contains("\\n"), json);

            Assert.AreEqual(original, MiniJson.Parse(json));
        }

        [Test]
        public void Serialize_PrimitivesAndEmptyCollections()
        {
            Assert.AreEqual("null", MiniJson.Serialize(null));
            Assert.AreEqual("true", MiniJson.Serialize(true));
            Assert.AreEqual("false", MiniJson.Serialize(false));
            Assert.AreEqual("7", MiniJson.Serialize(7));
            Assert.AreEqual("[]", MiniJson.Serialize(new List<object>()));
            Assert.AreEqual("{}", MiniJson.Serialize(new Dictionary<string, object>()));
        }

        // ---------------- malformed input ----------------

        [Test]
        public void Parse_Malformed_TruncatedObject_DoesNotThrow()
        {
            // FINDING (see lane report): MiniJson.Parse has no try/catch and
            // does NOT throw on malformed input — it silently under-parses.
            // The contract the tests pin: it must never take down the Unity
            // main thread. (SrdConnection wraps the call in try/catch too, but
            // that guard is dead code for malformed JSON — the real protection
            // is the `is Dictionary<...>`/`is List<object>` type checks.)
            Assert.DoesNotThrow(() => MiniJson.Parse("{\"a\": 1, \"b\": [1, 2"));
            Assert.DoesNotThrow(() => MiniJson.Parse("{\"a\":"));
            Assert.DoesNotThrow(() => MiniJson.Parse("{"));
        }

        [Test]
        public void Parse_Malformed_TruncatedArrayStringNumber_DoesNotThrow()
        {
            Assert.DoesNotThrow(() => MiniJson.Parse("[1, 2,"));
            Assert.DoesNotThrow(() => MiniJson.Parse("["));
            Assert.DoesNotThrow(() => MiniJson.Parse("\"abc"));
            Assert.DoesNotThrow(() => MiniJson.Parse("12"));
            Assert.DoesNotThrow(() => MiniJson.Parse("tru"));
            Assert.DoesNotThrow(() => MiniJson.Parse(""));
            Assert.DoesNotThrow(() => MiniJson.Parse((string)null));
        }

        [Test]
        public void Parse_Malformed_TruncatedObject_SilentlyUnderParses_DocumentedBehavior()
        {
            // Current behavior: a cut-off object yields the keys parsed so far.
            // If a future fix makes Parse strict (throw or return null), this
            // test fails ON PURPOSE — it is a documented-behavior pin, and the
            // caller contract (best-effort parse + type checks) must be
            // revisited together with the change.
            var o = MiniJson.Parse("{\"a\":1,\"b\":2,");
            AssertAs<Dictionary<string, object>>(o);
            Assert.AreEqual(1.0, (double)((Dictionary<string, object>)o)["a"], Eps);
        }

        [Test]
        public void Parse_GarbageTopLevel_NeverThrows()
        {
            Assert.DoesNotThrow(() => MiniJson.Parse("}"));
            Assert.DoesNotThrow(() => MiniJson.Parse("]"));
            Assert.DoesNotThrow(() => MiniJson.Parse("xyz"));
            Assert.DoesNotThrow(() => MiniJson.Parse("\u0000"));
        }
    }
}
