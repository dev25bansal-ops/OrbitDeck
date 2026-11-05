// OrbitDeck SRD Viewer — minimal JSON parser/serializer.
//
// Unity ships only JsonUtility, which (a) cannot parse a JSON array and (b) can't
// hand us back the eventName string of a socket.io event envelope like
//   42["mirror_state", {...}]
// So the socket layer parses the ENVELOPE with this parser, extracts the arg
// object, re-serializes it, and hands the object to JsonUtility for the strongly
// typed model. This is a compact recursive-descent JSON5-ish parser (objects,
// arrays, strings with escapes, numbers, true/false/null). It is NOT a general
// JSON5/JS implementation — just enough to round-trip the socket.io v4 wire
// format and our telemetry payloads, which are plain JSON.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace OrbitDeck.SrdViewer
{
    /// <summary>
    /// Parsed JSON value. Objects are Dictionary&lt;string, object&gt;, arrays are
    /// List&lt;object&gt;, strings/numbers/booleans/null are boxed primitives
    /// (string, double, bool, or null).
    /// </summary>
    public static class MiniJson
    {
        // ---------------- parser ----------------

        private static int _pos;
        private static string _src;

        public static object Parse(string json)
        {
            if (json == null) return null;
            _src = json;
            _pos = 0;
            SkipWs();
            object v = ParseValue();
            SkipWs();
            return v;
        }

        private static object ParseValue()
        {
            SkipWs();
            if (_pos >= _src.Length) return null;
            char c = _src[_pos];
            if (c == '{') return ParseObject();
            if (c == '[') return ParseArray();
            if (c == '"') return ParseString();
            if (c == 't' || c == 'f') return ParseBool();
            if (c == 'n') {
                if (_pos + 4 <= _src.Length) { _pos += 4; return null; } // null
                return null; // truncated — don't advance past end
            }
            return ParseNumber();
        }

        private static Dictionary<string, object> ParseObject()
        {
            var d = new Dictionary<string, object>();
            _pos++; // {
            SkipWs();
            if (_pos < _src.Length && _src[_pos] == '}') { _pos++; return d; }
            while (_pos < _src.Length)
            {
                SkipWs();
                string key = ParseString();
                SkipWs();
                if (_pos < _src.Length && _src[_pos] == ':') _pos++;
                object val = ParseValue();
                d[key] = val;
                SkipWs();
                if (_pos < _src.Length && _src[_pos] == ',') { _pos++; continue; }
                if (_pos < _src.Length && _src[_pos] == '}') { _pos++; break; }
                break;
            }
            return d;
        }

        private static List<object> ParseArray()
        {
            var l = new List<object>();
            _pos++; // [
            SkipWs();
            if (_pos < _src.Length && _src[_pos] == ']') { _pos++; return l; }
            while (_pos < _src.Length)
            {
                l.Add(ParseValue());
                SkipWs();
                if (_pos < _src.Length && _src[_pos] == ',') { _pos++; continue; }
                if (_pos < _src.Length && _src[_pos] == ']') { _pos++; break; }
                break;
            }
            return l;
        }

        private static string ParseString()
        {
            var sb = new StringBuilder();
            if (_pos < _src.Length && _src[_pos] == '"') _pos++;
            while (_pos < _src.Length)
            {
                char c = _src[_pos++];
                if (c == '"') break;
                if (c == '\\' && _pos < _src.Length)
                {
                    char e = _src[_pos++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (_pos + 4 <= _src.Length)
                            {
                                string hex = _src.Substring(_pos, 4);
                                _pos += 4;
                                try { sb.Append((char)Convert.ToInt32(hex, 16)); }
                                catch { sb.Append('�'); }
                            }
                            break;
                        default: sb.Append(e); break;
                    }
                }
                else sb.Append(c);
            }
            return sb.ToString();
        }

        private static bool ParseBool()
        {
            SkipWs();
            // string has no StartsWith(string, int) overload — the 2-arg form takes
            // a StringComparison and checks from index 0, which is NOT what we want.
            // Guard the length so an out-of-range _pos returns false (no throw),
            // matching the original intent of "is the next token the word true?".
            if (_pos + 4 <= _src.Length && _src.Substring(_pos, 4) == "true") { _pos += 4; return true; }
            if (_pos + 5 <= _src.Length) { _pos += 5; } // false (guard truncation)
            return false; // false
        }

        private static double ParseNumber()
        {
            SkipWs();
            int start = _pos;
            while (_pos < _src.Length && (char.IsDigit(_src[_pos]) || _src[_pos] == '-' ||
                   _src[_pos] == '+' || _src[_pos] == '.' || _src[_pos] == 'e' || _src[_pos] == 'E'))
                _pos++;
            string s = _src.Substring(start, _pos - start);
            double d;
            if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d)) return d;
            return 0.0;
        }

        private static void SkipWs()
        {
            while (_pos < _src.Length)
            {
                char c = _src[_pos];
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') _pos++;
                else break;
            }
        }

        // ---------------- serializer ----------------

        public static string Serialize(object o)
        {
            var sb = new StringBuilder();
            WriteValue(sb, o);
            return sb.ToString();
        }

        private static void WriteValue(StringBuilder sb, object o)
        {
            if (o == null) { sb.Append("null"); return; }
            if (o is string s) { WriteString(sb, s); return; }
            if (o is bool b) { sb.Append(b ? "true" : "false"); return; }
            if (o is double d) { sb.Append(d.ToString("R", CultureInfo.InvariantCulture)); return; }
            if (o is float f) { sb.Append(f.ToString("R", CultureInfo.InvariantCulture)); return; }
            if (o is int i) { sb.Append(i.ToString(CultureInfo.InvariantCulture)); return; }
            if (o is long l) { sb.Append(l.ToString(CultureInfo.InvariantCulture)); return; }
            if (o is IDictionary<string, object> dict) { WriteObject(sb, dict); return; }
            if (o is IEnumerable en) { WriteArray(sb, en); return; }
            sb.Append(o.ToString());
        }

        private static void WriteObject(StringBuilder sb, IDictionary<string, object> d)
        {
            sb.Append('{');
            bool first = true;
            foreach (var kv in d)
            {
                if (!first) sb.Append(',');
                first = false;
                WriteString(sb, kv.Key);
                sb.Append(':');
                WriteValue(sb, kv.Value);
            }
            sb.Append('}');
        }

        private static void WriteArray(StringBuilder sb, IEnumerable en)
        {
            sb.Append('[');
            bool first = true;
            foreach (var item in en)
            {
                if (!first) sb.Append(',');
                first = false;
                WriteValue(sb, item);
            }
            sb.Append(']');
        }

        private static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }
    }
}
