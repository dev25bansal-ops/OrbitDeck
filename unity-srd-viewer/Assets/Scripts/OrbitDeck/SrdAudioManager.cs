// OrbitDeck SRD Viewer — Procedural Aerospace Spatial Sound Engine
//
// Synthesizes real-time spacecraft acoustics procedurally via OnAudioFilterRead:
//   1. Reaction Wheel Gyro Whine: Harmonic turbine frequency modulated by wheel RPM (80 Hz - 550 Hz)
//   2. Anomaly Alarm Warble: Dual-tone aerospace master caution alarm (800/1020 Hz)
//   3. Telemetry Ping: Soft 1400 Hz chirp on incoming telemetry frames
//   4. Deep Space Cockpit Room Tone: Sub-bass background ambience
//
// Zero external audio files required. Toggleable with key [M] (Mute).

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    [RequireComponent(typeof(AudioSource))]
    public class SrdAudioManager : MonoBehaviour
    {
        [Header("Master Controls")]
        public bool isMuted = false;
        [Range(0f, 1f)] public float masterVolume = 0.35f;

        [Header("Subsystem Volume Levels")]
        [Range(0f, 1f)] public float wheelGyroVolume = 0.4f;
        [Range(0f, 1f)] public float telemetryPingVolume = 0.25f;
        [Range(0f, 1f)] public float alarmVolume = 0.5f;

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        private AudioSource _audioSource;
        private double _sampleRate;
        private double _gyroPhase;
        private double _alarmPhase;
        private double _pingPhase;
        private float _pingTimeRemaining = 0f;

        private float _targetGyroFreq = 180f;
        private float _currentGyroFreq = 180f;
        private bool _isAlarmActive = false;

        private void Awake()
        {
            _audioSource = GetComponent<AudioSource>();
            _audioSource.playOnAwake = true;
            _audioSource.loop = true;
            _audioSource.spatialBlend = 0f; // Stereo master
            _sampleRate = AudioSettings.outputSampleRate;

            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = Object.FindAnyObjectByType<SrdConnection>();
        }

        private void Start()
        {
            if (connection != null)
            {
                connection.OnMirrorState += OnMirrorStateReceived;
            }
        }

        private void Update()
        {
            // [M] is CENTRALLY owned by SrdInspectionController. Reading it
            // here as well fired the mute toggle TWICE per press (no net
            // change — the key looked broken).
            if (Input.GetKeyDown(KeyCode.M) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.M))
            {
                isMuted = !isMuted;
                Debug.Log("[SRD-Audio] Master Audio: " + (isMuted ? "MUTED" : "ACTIVE"));
            }

            // Read live state to modulate gyro pitch and alarm tone
            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : (connection != null ? connection.LastState : null);
            if (s != null)
            {
                var rw2 = s.Wheel(2);
                float rpm = rw2 != null ? rw2.speedRpm : 2400f;
                if (float.IsNaN(rpm) || float.IsInfinity(rpm)) rpm = 2400f;

                // Frequency maps from 80 Hz (idle) to 550 Hz (max speed)
                _targetGyroFreq = Mathf.Clamp(80f + (rpm / 6000f) * 470f, 60f, 650f);

                _isAlarmActive = (rw2 != null && (rw2.status == "critical" || rw2.status == "warning"))
                              || (s.starTrackers != null && s.starTrackers.Length > 0 && !s.starTrackers[0].locked);
            }
            else
            {
                _targetGyroFreq = 160f;
                _isAlarmActive = false;
            }

            // Smoothly slew gyro pitch
            _currentGyroFreq = Mathf.Lerp(_currentGyroFreq, _targetGyroFreq, Time.deltaTime * 3f);

            if (_pingTimeRemaining > 0f)
            {
                _pingTimeRemaining -= Time.deltaTime;
            }
        }

        private void OnMirrorStateReceived(RdwMirrorState mirror)
        {
            // Trigger 25ms telemetry chirp
            _pingTimeRemaining = 0.025f;
        }

        private void OnAudioFilterRead(float[] data, int channels)
        {
            if (isMuted || masterVolume <= 0.001f)
            {
                for (int i = 0; i < data.Length; i++) data[i] = 0f;
                return;
            }

            double gyroIncrement = (_currentGyroFreq * 2.0 * System.Math.PI) / _sampleRate;
            double alarmToneFreq = (_alarmPhase * 4.0 % 2.0 > 1.0) ? 1020.0 : 800.0;
            double alarmIncrement = (alarmToneFreq * 2.0 * System.Math.PI) / _sampleRate;
            double pingIncrement = (1400.0 * 2.0 * System.Math.PI) / _sampleRate;

            for (int i = 0; i < data.Length; i += channels)
            {
                // 1. Reaction Wheel Gyro Hum (fundamental + 2nd harmonic)
                double gyroSample = (System.Math.Sin(_gyroPhase) * 0.7 + System.Math.Sin(_gyroPhase * 2.0) * 0.3)
                                  * wheelGyroVolume * masterVolume;
                _gyroPhase += gyroIncrement;
                if (_gyroPhase > System.Math.PI * 2.0) _gyroPhase -= System.Math.PI * 2.0;

                // 2. Alarm Dual-Tone Warble
                double alarmSample = 0.0;
                if (_isAlarmActive)
                {
                    alarmSample = System.Math.Sin(_alarmPhase) * alarmVolume * masterVolume;
                    _alarmPhase += alarmIncrement;
                    if (_alarmPhase > System.Math.PI * 2.0) _alarmPhase -= System.Math.PI * 2.0;
                }

                // 3. Telemetry Packet Ping
                double pingSample = 0.0;
                if (_pingTimeRemaining > 0f)
                {
                    pingSample = System.Math.Sin(_pingPhase) * telemetryPingVolume * masterVolume;
                    _pingPhase += pingIncrement;
                    if (_pingPhase > System.Math.PI * 2.0) _pingPhase -= System.Math.PI * 2.0;
                }

                float sample = (float)(gyroSample + alarmSample + pingSample);

                for (int c = 0; c < channels; c++)
                {
                    data[i + c] = sample;
                }
            }
        }

        private void OnDestroy()
        {
            if (connection != null)
            {
                connection.OnMirrorState -= OnMirrorStateReceived;
            }
        }
    }
}
