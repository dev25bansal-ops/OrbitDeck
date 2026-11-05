// OrbitDeck SRD Viewer — Holographic Time-Warp Anomaly Replay Recorder
//
// Records a rolling circular buffer of 10 Hz telemetry frames (default 10 min / 6,000
// frames) for post-incident review. The buffer is a true O(1) ring (no List.RemoveAt(0)
// element-shift on every frame after capacity), and continues recording live frames
// while the operator is scrubbing replay; the selected historical frame stays pinned
// across ring wrap as long as it has not aged out.
//
// Hotkeys:
//   [K]       : Toggle Replay Mode (Freeze live / Return to live)
//   [,] / [←] : Scrub backwards ONE frame per key press
//   [.] / [→] : Scrub forwards ONE frame per key press
//   [Space]   : Play / Pause holographic replay playback at 10 Hz
//
// Render ownership is explicit: while replay is active, this component owns the
// SrdSatelliteRenderer external-state override. Live Update() cannot overwrite a
// historical frame; leaving replay releases ownership back to the live gateway.

using System;
using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    /// <summary>
    /// Fixed-capacity O(1) ring buffer with chronological indexing (0 = oldest,
    /// Count-1 = newest). When full, Add overwrites the oldest item and advances
    /// the head — no per-frame array shifting / O(capacity) copy.
    /// </summary>
    public sealed class SrdReplayRingBuffer<T>
    {
        private readonly T[] _items;
        private int _head;
        private int _count;

        public int Capacity => _items.Length;
        public int Count => _count;
        public bool IsFull => _count == _items.Length;

        public SrdReplayRingBuffer(int capacity)
        {
            if (capacity <= 0) throw new ArgumentOutOfRangeException(nameof(capacity), "capacity must be positive");
            _items = new T[capacity];
        }

        /// <returns>true if adding this item overwrote (evicted) the oldest item.</returns>
        public bool Add(T item)
        {
            bool evicted = IsFull;
            if (evicted)
            {
                _items[_head] = item;
                _head = (_head + 1) % Capacity;
            }
            else
            {
                int tail = (_head + _count) % Capacity;
                _items[tail] = item;
                _count++;
            }
            return evicted;
        }

        public T Get(int chronologicalIndex)
        {
            if (chronologicalIndex < 0 || chronologicalIndex >= _count)
                throw new ArgumentOutOfRangeException(nameof(chronologicalIndex));
            return _items[(_head + chronologicalIndex) % Capacity];
        }

        /// <summary>
        /// Remove and return the OLDEST retained item (O(1) — no array shift).
        /// Returns false when the buffer is empty.
        /// <para>
        /// Added (2026-10-20) for the stream-health monitor's rolling window,
        /// which used to prune a <c>List&lt;double&gt;</c> with
        /// <c>RemoveAt(0)</c> — an O(n) shift on EVERY frame. The monitor now
        /// expires its oldest samples through this O(1) pop instead.
        /// </para>
        /// </summary>
        public bool RemoveOldest(out T item)
        {
            if (_count == 0)
            {
                item = default(T);
                return false;
            }
            item = _items[_head];
            _items[_head] = default(T);
            _head = (_head + 1) % Capacity;
            _count--;
            return true;
        }

        public void Clear()
        {
            Array.Clear(_items, 0, _items.Length);
            _head = 0;
            _count = 0;
        }
    }

    public class SrdTelemetryReplayRecorder : MonoBehaviour
    {
        [Min(1)] public int maxBufferFrames = 6000; // 10 minutes at 10 Hz

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private SrdReplayRingBuffer<RdwState> _history;
        private int _replayCursor;
        private bool _isPlaying;
        private float _playAccumulator;
        private const float REPLAY_FRAME_SECONDS = 0.1f;

        public bool isReplayMode { get; private set; }
        public bool IsReplayActive => isReplayMode;
        public bool IsPlaying => _isPlaying;
        public int RecordedFramesCount => _history != null ? _history.Count : 0;
        public int CurrentCursorIndex => _replayCursor;
        public RdwState CurrentReplayFrame =>
            isReplayMode && _history != null && _replayCursor >= 0 && _replayCursor < _history.Count
                ? _history.Get(_replayCursor) : null;

        private void Awake()
        {
            EnsureReferences();
            EnsureHistoryBuffer();
        }

        private void EnsureReferences()
        {
            // Unity does not invoke Awake in EditMode when a component is added
            // to a test GameObject. Resolve lazily at public API boundaries too,
            // so production callers and headless tests share the same behavior.
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = UnityEngine.Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = UnityEngine.Object.FindAnyObjectByType<SrdConnection>();
        }

        private void EnsureHistoryBuffer()
        {
            int capacity = Mathf.Max(1, maxBufferFrames);
            if (_history == null || _history.Capacity != capacity)
            {
                var replacement = new SrdReplayRingBuffer<RdwState>(capacity);
                int firstRetained = 0;
                if (_history != null)
                {
                    firstRetained = Mathf.Max(0, _history.Count - capacity);
                    for (int i = firstRetained; i < _history.Count; i++) replacement.Add(_history.Get(i));
                    if (isReplayMode)
                    {
                        _replayCursor = replacement.Count > 0
                            ? Mathf.Clamp(_replayCursor - firstRetained, 0, replacement.Count - 1)
                            : 0;
                    }
                }
                _history = replacement;
                if (isReplayMode && _history.Count > 0) ApplyReplayFrame();
            }
        }

        private void Start()
        {
            if (connection != null) connection.OnMirrorState += OnMirrorState;
        }

        // Public ingestion seam for alternate/demo transports and deterministic tests.
        // The live Socket.IO handler delegates here. Frames keep their Unity-owned
        // object graph; JsonUtility creates a fresh RdwState per wire frame.
        public void RecordFrame(RdwState state)
        {
            if (state == null) return;
            EnsureReferences();
            EnsureHistoryBuffer();
            bool evictedOldest = _history.Add(state);

            if (isReplayMode)
            {
                // Keep the operator looking at the same historical frame as the
                // ring head advances. If that frame itself was evicted, clamp to
                // the new oldest retained frame rather than indexing out of range.
                if (evictedOldest) _replayCursor = Mathf.Max(0, _replayCursor - 1);
                // RecordFrame can be fed by either the live socket OR the offline
                // simulator. Re-apply after every append while replay is active:
                // ring eviction/resize may have moved the cursor, and the renderer
                // must not keep a reference to the now-evicted previous frame.
                ApplyReplayFrame();
            }
            else
            {
                _replayCursor = _history.Count - 1;
            }
        }

        private void OnMirrorState(RdwMirrorState mirror)
        {
            if (mirror == null || mirror.state == null) return;
            RecordFrame(mirror.state);
        }

        public bool ToggleReplayMode()
        {
            EnsureReferences();
            EnsureHistoryBuffer();
            if (_history.Count == 0)
            {
                Debug.LogWarning("[SRD-Replay] No telemetry frames recorded yet.");
                return false;
            }

            isReplayMode = !isReplayMode;
            _isPlaying = false;
            _playAccumulator = 0f;
            if (isReplayMode)
            {
                _replayCursor = _history.Count - 1;
                ApplyReplayFrame();
                Debug.Log("[SRD-Replay] Entered Replay Mode (" + _history.Count + " frames available). Use [,] and [.] to scrub.");
            }
            else
            {
                if (satelliteRenderer != null) satelliteRenderer.ClearExternalStateOverride();
                Debug.Log("[SRD-Replay] Returned to Live Telemetry.");
            }
            return true;
        }

        public bool ScrubBy(int frameDelta)
        {
            if (!isReplayMode || _history == null || _history.Count == 0 || frameDelta == 0) return false;
            int next = Mathf.Clamp(_replayCursor + frameDelta, 0, _history.Count - 1);
            if (next == _replayCursor) return false;
            _replayCursor = next;
            ApplyReplayFrame();
            return true;
        }

        public void TogglePlayback()
        {
            if (!isReplayMode || _history == null || _history.Count == 0) return;
            _isPlaying = !_isPlaying;
            _playAccumulator = 0f;
        }

        private void Update()
        {
            // [K] is CENTRALLY owned by SrdInspectionController. Reading it
            // here as well fired ToggleReplayMode() TWICE per press, which
            // nets to NO CHANGE — the key looked completely dead.
            if (Input.GetKeyDown(KeyCode.K) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.K))
                ToggleReplayMode();
            if (!isReplayMode || _history == null || _history.Count == 0) return;

            // GetKeyDown = one-frame-per-press. GetKey repeated at 60 Hz used to
            // skip ~6 recorded telemetry frames per second of hold, making the
            // advertised frame-by-frame scrub uncontrollable.
            if (Input.GetKeyDown(KeyCode.Comma) || Input.GetKeyDown(KeyCode.LeftArrow)) ScrubBy(-1);
            if (Input.GetKeyDown(KeyCode.Period) || Input.GetKeyDown(KeyCode.RightArrow)) ScrubBy(+1);
            // [Space] is centrally owned too (it resets the inspection rig's
            // manual rotation), so the replay playback toggle only runs when
            // the router did NOT claim it. The router already defers to the
            // replay recorder when replay owns the timeline (see its
            // `replayOwnsTimelineKeys` guard), so exactly one of the two
            // handles the press.
            if (Input.GetKeyDown(KeyCode.Space) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.Space))
                TogglePlayback();

            if (_isPlaying)
            {
                _playAccumulator += Time.unscaledDeltaTime;
                while (_playAccumulator >= REPLAY_FRAME_SECONDS && _isPlaying)
                {
                    _playAccumulator -= REPLAY_FRAME_SECONDS;
                    if (_replayCursor + 1 >= _history.Count)
                    {
                        _replayCursor = _history.Count - 1;
                        _isPlaying = false;
                    }
                    else
                    {
                        _replayCursor++;
                    }
                    ApplyReplayFrame();
                }
            }
        }

        private void ApplyReplayFrame()
        {
            if (isReplayMode && _history != null && _replayCursor >= 0 && _replayCursor < _history.Count && satelliteRenderer != null)
                satelliteRenderer.SetExternalStateOverride(_history.Get(_replayCursor));
        }

        /// <summary>
        /// Stop replay and relinquish renderer ownership. Public so UI, scene
        /// transitions, and headless tests can invoke the same cleanup path.
        /// Idempotent: safe to call repeatedly.
        /// </summary>
        public void StopReplayAndReleaseRenderer()
        {
            isReplayMode = false;
            _isPlaying = false;
            _playAccumulator = 0f;
            if (satelliteRenderer != null) satelliteRenderer.ClearExternalStateOverride();
        }

        private void OnDisable()
        {
            // A disabled recorder must never leave the renderer pinned to a stale
            // historical frame (e.g. scene unload / component toggle mid-replay).
            StopReplayAndReleaseRenderer();
        }

        private void OnDestroy()
        {
            if (connection != null) connection.OnMirrorState -= OnMirrorState;
            if (satelliteRenderer != null) satelliteRenderer.ClearExternalStateOverride();
        }
    }
}
