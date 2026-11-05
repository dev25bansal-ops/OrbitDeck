// OrbitDeck SRD Viewer — EditMode tests for SrdConnection.FormatServerErr.
//
// SRD-13: the gateway's `error` event payload is RoomErrorPayload
// (src/shared/roomEvents.ts): { code?, message?, details? }. The join-room
// gate paths emit ONLY `code` (NO_INSTRUCTOR, ROOM_FULL, ROOM_NOT_FOUND,
// ROOM_HAS_INSTRUCTOR); the host_state validation path emits {code, details}
// with NO message. The pre-fix viewer read `message` only, so every one of
// those surfaced as the identical "Server: server error" and an operator on
// the display could not tell "no instructor seated in this room" from
// "room full". These tests pin the code-wins / message-fills / legacy-string
// / empty behavior.

using System.Collections.Generic;
using NUnit.Framework;
using OrbitDeck.SrdViewer;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdConnectionErrorFormatTests
    {
        private static Dictionary<string, object> Err(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (int i = 0; i < kv.Length - 1; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        [Test]
        public void Format_CodeOnly_ReturnsCode()
        {
            // The join gate paths emit code without message (server.ts
            // NO_INSTRUCTOR / ROOM_FULL / ROOM_NOT_FOUND).
            Assert.AreEqual("NO_INSTRUCTOR", SrdConnection.FormatServerErr(Err("code", "NO_INSTRUCTOR")));
            Assert.AreEqual("ROOM_FULL", SrdConnection.FormatServerErr(Err("code", "ROOM_FULL")));
            Assert.AreEqual("ROOM_NOT_FOUND", SrdConnection.FormatServerErr(Err("code", "ROOM_NOT_FOUND")));
        }

        [Test]
        public void Format_CodeAndMessage_CodeWins()
        {
            Assert.AreEqual(
                "HOST_TAKEN: host seat already claimed",
                SrdConnection.FormatServerErr(Err("code", "HOST_TAKEN", "message", "host seat already claimed")));
        }

        [Test]
        public void Format_MessageOnly_Prefixed()
        {
            // A bare message (no code) must not be dropped.
            Assert.AreEqual(
                "server error: rate limit exceeded",
                SrdConnection.FormatServerErr(Err("message", "rate limit exceeded")));
        }

        [Test]
        public void Format_LegacyBareString_Kept()
        {
            // socket.io's default error shape is a plain string.
            Assert.AreEqual("server error: disconnected", SrdConnection.FormatServerErr("disconnected"));
        }

        [Test]
        public void Format_Nothing_MatchesPreFixDefault()
        {
            Assert.AreEqual("server error", SrdConnection.FormatServerErr(null));
            Assert.AreEqual("server error", SrdConnection.FormatServerErr(new Dictionary<string, object>()));
            Assert.AreEqual("server error", SrdConnection.FormatServerErr(Err("details", "zod: field ts required")));
        }
    }
}
