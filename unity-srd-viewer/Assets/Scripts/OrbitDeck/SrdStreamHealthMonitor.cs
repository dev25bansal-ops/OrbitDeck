// OrbitDeck SRD Viewer — Live Telemetry Stream Health Monitor
//
// For real deployment on the Sony SR Display, operators need to see at a glance
// whether the 10 Hz mirror_state stream is healthy, degraded, or dropped:
//   - Measures received frame rate over a rolling window (target ~10 Hz).
//   - Measures staleness (seconds since last mirror_state).
//   - Classifies stream health: LIVE (>=8 Hz, <2s stale) / DEGRADED / DROPPED.
//   - Renders a compact 3D status badge (colored dot + "10.2 Hz · LIVE") that
//     appears when [Y] is pressed and never obscures the satellite.
//
// Driven entirely by the existing SrdConnection surface (OnMirrorState,
// LastState, LastStateArrivedAtUtc, State) — no new wire fields, no rework.

using System;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public enum SrdStreamHealth { Live, Degraded, Dropped }

    public class SrdStreamHealthMonitor : MonoBehaviour
    {
        public bool showHealthBadge = false;

        [Header("Health Thresholds")]
        public float liveMinHz = 8.0f;      // >= this = healthy 10 Hz stream
        public float degradedMinHz = 2.0f;  // >= this but < liveMinHz = degraded
        public float maxStaleSeconds = 2.0f; // > this = no frames recently
        public float measurementWindowSec = 5.0f;

        [Header("Badge")]
        public Color liveColor = new Color(0.1f, 0.85f, 0.35f);
        public Color degradedColor = new Color(0.95f, 0.7f, 0.1f);
        public Color droppedColor = new Color(0.9f, 0.2f, 0.2f);

        [SerializeField] private SrdConnection connection;

        // The rolling window of frame arrival times.
        //
        // FIX (2026-10-20): the old code kept them in a `List<double>` and
        // pruned with `RemoveAt(0)` every frame — an O(n) array shift per
        // frame, every frame, for the lifetime of the session. The project
        // already ships an O(1) ring buffer (`SrdReplayRingBuffer<T>` in
        // SrdTelemetryReplayRecorder) — reuse it.
        private SrdReplayRingBuffer<double> _frameTimesUtcMs;
        private double _lastFrameUtcMs = 0.0;
        private TextMesh _badgeText;
        private Renderer _badgeDot;
        private GameObject _badgeRoot;
        private Material _unlitWhite;
        private Material _dotMaterial;
        private bool _built = false;

        // Ring capacity: 10 Hz for 2x the measurement window (5 s) is 50
        // samples; round up so a full window always fits.
        private const int FRAME_WINDOW_CAPACITY = 256;

        // ---- read-only state for tests & other components ----
        public SrdStreamHealth Health { get; private set; } = SrdStreamHealth.Dropped;
        public float MeasuredHz { get; private set; }
        public float StaleSeconds { get; private set; }
        public int FramesReceived { get; private set; }
        public bool HasFrames => FramesReceived > 0;

        private void Awake()
        {
            if (connection == null) connection = UnityEngine.Object.FindAnyObjectByType<SrdConnection>();
        }

        private void Start()
        {
            if (connection != null)
            {
                connection.OnMirrorState += OnMirrorStateReceived;
            }
            BuildBadge();
        }

        private void OnMirrorStateReceived(RdwMirrorState mirror)
        {
            if (mirror == null) return;
            double now = UtcNowMs();
            if (_lastFrameUtcMs > 0.0 && now < _lastFrameUtcMs) now = _lastFrameUtcMs; // guard clock skew
            if (_frameTimesUtcMs == null) _frameTimesUtcMs = new SrdReplayRingBuffer<double>(FRAME_WINDOW_CAPACITY);
            _frameTimesUtcMs.Add(now);
            _lastFrameUtcMs = now;
            FramesReceived++;
        }

        public void ToggleHealthBadge()
        {
            showHealthBadge = !showHealthBadge;
            if (_badgeRoot != null) _badgeRoot.SetActive(showHealthBadge);
            Debug.Log("[SRD-Health] Stream Health Badge: " + (showHealthBadge ? "ON" : "OFF"));
        }

        private void BuildBadge()
        {
            if (_built) return;

            _badgeRoot = new GameObject("StreamHealth_Badge");
            _badgeRoot.transform.SetParent(transform, false);
            // Lower-left of the display volume, clear of the satellite body.
            _badgeRoot.transform.localPosition = new Vector3(-0.135f, 0.02f, 0.055f);
            _badgeRoot.SetActive(showHealthBadge);

            // 1. Status dot (small emissive quad)
            var dot = GameObject.CreatePrimitive(PrimitiveType.Quad);
            dot.name = "StatusDot";
            dot.transform.SetParent(_badgeRoot.transform, false);
            dot.transform.localPosition = new Vector3(0f, 0f, 0f);
            dot.transform.localScale = Vector3.one * 0.006f;
            var col = dot.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; at runtime it
            // is unsafe in a player build. DestroyRuntimeObject picks Destroy at
            // runtime and DestroyImmediate in EditMode.
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);
            _badgeDot = dot.GetComponent<MeshRenderer>();

            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");
            _unlitWhite = new Material(sh);
            _unlitWhite.SetColor("_BaseColor", Color.white);
            _dotMaterial = new Material(sh);
            _dotMaterial.SetColor("_BaseColor", droppedColor);
            _badgeDot.sharedMaterial = _dotMaterial;

            // 2. Text label to the right of the dot
            var textGo = new GameObject("Text");
            textGo.transform.SetParent(_badgeRoot.transform, false);
            textGo.transform.localPosition = new Vector3(0.014f, 0f, 0f);
            _badgeText = textGo.AddComponent<TextMesh>();
            _badgeText.fontSize = 18;
            _badgeText.characterSize = 0.00055f;
            _badgeText.anchor = TextAnchor.MiddleLeft;
            _badgeText.color = Color.white;
            _badgeText.text = "-- Hz";
            textGo.GetComponent<MeshRenderer>().sharedMaterial = _unlitWhite;

            _built = true;
        }

        private void Update()
        {
            // [Y] is CENTRALLY owned by SrdInspectionController. Reading it
            // here as well fired the badge toggle TWICE per press — no net
            // change, so the key looked dead.
            if (Input.GetKeyDown(KeyCode.Y) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.Y))
            {
                ToggleHealthBadge();
            }

            if (!_built)
            {
                BuildBadge();
                if (!_built) return;
            }

            UpdateHealth();
            RenderBadge();
        }

        private void UpdateHealth()
        {
            double nowMs = UtcNowMs();

            // Prune the rolling window.
            //
            // FIX (2026-10-20): the old prune was
            //   while (... _frameTimesUtcMs[0] < cutoff) _frameTimesUtcMs.RemoveAt(0);
            // — an O(n) List.RemoveAt(0) array shift on EVERY frame. The window
            // now lives in the project's O(1) ring buffer
            // (SrdReplayRingBuffer<T>), so the oldest sample is popped in
            // constant time. The ring is chronological, so its index 0 is the
            // oldest retained sample.
            if (_frameTimesUtcMs == null) _frameTimesUtcMs = new SrdReplayRingBuffer<double>(FRAME_WINDOW_CAPACITY);
            double cutoff = nowMs - measurementWindowSec * 1000.0;
            while (_frameTimesUtcMs.Count > 0 && _frameTimesUtcMs.Get(0) < cutoff)
            {
                _frameTimesUtcMs.RemoveOldest(out _);
            }

            // Measured Hz over the window (>= 2 samples required for a rate)
            int sampleCount = _frameTimesUtcMs.Count;
            if (sampleCount >= 2)
            {
                double spanSec = (_frameTimesUtcMs.Get(sampleCount - 1) - _frameTimesUtcMs.Get(0)) / 1000.0;
                MeasuredHz = spanSec > 0.01 ? (float)(sampleCount - 1) / (float)spanSec : 0f;
            }
            else
            {
                MeasuredHz = 0f;
            }

            // Staleness: seconds since the last frame
            if (_lastFrameUtcMs > 0.0)
            {
                StaleSeconds = Mathf.Max(0f, (float)((nowMs - _lastFrameUtcMs) / 1000.0));
            }
            else
            {
                StaleSeconds = 0f;
            }

            // Classification
            Health = ClassifyHealth(MeasuredHz, StaleSeconds, liveMinHz, degradedMinHz, maxStaleSeconds);
        }

        // Pure classification so it is unit-testable in EditMode (the Update frame
        // loop does not run there). STALENESS IS DOMINANT: at a 10 Hz stream, if no
        // frame has arrived within maxStaleSeconds (~20 missed frames) the stream is
        // DROPPED regardless of the rolling rate — a "10 Hz but 5 s stale" reading is
        // a dead feed, not a slow one. Only a recently-arrived stream is then graded
        // on its rate: liveMinHz for LIVE, degradedMinHz for DEGRADED.
        public static SrdStreamHealth ClassifyHealth(float hz, float staleSec, float liveMinHz, float degradedMinHz, float maxStaleSec)
        {
            if (staleSec > maxStaleSec) return SrdStreamHealth.Dropped;   // no frame recently -> dead
            if (hz >= liveMinHz) return SrdStreamHealth.Live;
            if (hz >= degradedMinHz) return SrdStreamHealth.Degraded;
            return SrdStreamHealth.Dropped;
        }

        private void RenderBadge()
        {
            if (!showHealthBadge) return;

            Color c;
            string label;
            switch (Health)
            {
                case SrdStreamHealth.Live:
                    c = liveColor;
                    label = string.Format("{0:0.0} Hz · LIVE", MeasuredHz);
                    break;
                case SrdStreamHealth.Degraded:
                    c = degradedColor;
                    label = string.Format("{0:0.0} Hz · DEGRADED", MeasuredHz);
                    break;
                default:
                    c = droppedColor;
                    label = HasFrames
                        ? string.Format("DROPPED · {0:0.0}s stale", StaleSeconds)
                        : "NO STREAM";
                    break;
            }

            if (_dotMaterial != null) _dotMaterial.SetColor("_BaseColor", c);
            if (_badgeText != null)
            {
                _badgeText.text = label;
                _badgeText.color = c;
            }
        }

        private static double UtcNowMs()
            => (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        private void OnDestroy()
        {
            if (connection != null)
            {
                connection.OnMirrorState -= OnMirrorStateReceived;
            }
        }
    }
}
