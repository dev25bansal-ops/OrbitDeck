// OrbitDeck SRD Viewer — the Unity-side data model.
//
// A PARTIAL C# mirror of the `SatelliteState` the host console streams over
// socket.io `mirror_state` (see src/web/src/types/satellite.ts). We declare
// ONLY the fields the spatial viewer renders; Unity's JsonUtility silently
// ignores JSON fields we don't declare and leaves undeclared ones at their
// defaults, so a lean model is both correct and future-proof (the host can add
// fields without breaking this viewer).
//
// Field names MUST match the JSON keys exactly — JsonUtility matches by name.
// The host serializes `state` as a plain object (see server.ts mirror_state),
// so this is a direct shape match, not a DTO.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    // reactionWheels[]  (src/web/src/types/satellite.ts ReactionWheelState)
    [System.Serializable]
    public class RdwWheel
    {
        public int id;
        public string serialNumber;
        public float speedRpm;
        public float targetSpeedRpm;
        public float currentDrawAmps;
        public float temperatureC;
        public float frictionCoeff;
        public float health; // 0-100
        public string status; // 'nominal' | 'warning' | 'critical' | 'emergency' | 'offline' | 'recovering'
        public bool isActive;
    }

    // starTrackers[]  (StarTrackerState)
    [System.Serializable]
    public class RdwStarTracker
    {
        public int id;
        public string serialNumber;
        public bool locked;
        public int trackedStars;
        public float[] quaternion; // [x, y, z, w]
        public bool validRate;
        public string status;
    }

    // thermalNodes[]  (ThermalNodeState)
    [System.Serializable]
    public class RdwThermalNode
    {
        public string id;
        public string name;
        public float temperatureC;
        public float minTempLimitC;
        public float maxTempLimitC;
        public bool heaterActive;
        public string status;
    }

    // propulsion  (PropulsionState)
    [System.Serializable]
    public class RdwPropulsion
    {
        public float propellantMassKg;
        public float tankPressureBar;
        public float chamberTempC;
        public string valveState; // 'Closed' | 'Open' | 'Armed'
        public float thrustN;
        public float specificImpulseS;
        public string status;
    }

    // solarArrays[]  (SolarArrayState)
    [System.Serializable]
    public class RdwSolarArray
    {
        public string panel; // 'Port' | 'Starboard'
        public float sunAngleDeg;
        public float voltageV;
        public float currentAmps;
        public float powerWatts;
        public bool isDeployed;
        public float temperatureC;
    }

    // battery  (the inline `battery` object on SatelliteState)
    [System.Serializable]
    public class RdwBattery
    {
        public float totalVoltageV;
        public float busVoltageV;
        public float totalCurrentAmps;
        public float stateOfChargePct;
        public float netPowerWatts;
        public string status;
    }

    // rf  (the inline `rf` object on SatelliteState)
    [System.Serializable]
    public class RdwRf
    {
        public float snrDb;
        public bool carrierLock;
        public float frequencyMhz;
    }

    // attitude  (the inline `attitude` object on SatelliteState)
    [System.Serializable]
    public class RdwAttitude
    {
        public float rollDeg;
        public float pitchDeg;
        public float yawDeg;
        public float[] ratesDegS; // [3]
        public string mode;
    }

    // magnetorquers[]  (MagnetorquerState — src/web/src/types/satellite.ts)
    [System.Serializable]
    public class RdwMagnetorquer
    {
        public string axis; // 'X' | 'Y' | 'Z'
        public float dipoleMomentAm2;
        public float currentAmps;
        public bool isActive;
    }

    // spaceWeather  (SpaceWeatherState — src/web/src/types/satellite.ts)
    [System.Serializable]
    public class RdwSpaceWeather
    {
        public string solarXrayFlux; // 'A' | 'B' | 'C' | 'M' | 'X'
        public float solarXrayMagnitude;
        public float kpIndex; // 0-9
        public float solarWindSpeedKmS;
        public float protonFluxPfu;
        public bool isInSaaRegion;
        public string seuRiskLevel;
        public float atmosphericDensityKgM3;
    }

    // alarm[]  (AlarmItem) — for the volumetric alarm annunciation
    [System.Serializable]
    public class RdwAlarm
    {
        public string id;
        public long timestamp;
        public string subsystem;
        public string component;
        public string severity; // 'warning' | 'critical' | 'emergency'
        public string title;
        public string message;
        public bool acknowledged;
        public bool cleared;
        public string suggestedAction;
    }

    // The top-level `state` object the host streams. Partial: only rendered fields.
    [System.Serializable]
    public class RdwState
    {
        public long timestamp;
        public float missionTimeSeconds;

        public float altitudeKm;
        public float velocityKmS;
        public float latitudeDeg;
        public float longitudeDeg;
        public float inclinationDeg;
        public bool inEclipse;
        public float orbitalPeriodMin;

        public RdwAttitude attitude;
        public RdwWheel[] reactionWheels;
        public RdwStarTracker[] starTrackers;
        public RdwPropulsion propulsion;
        public RdwBattery battery;
        public RdwRf rf;
        public RdwThermalNode[] thermalNodes;
        public RdwSolarArray[] solarArrays;
        public RdwMagnetorquer[] magnetorquers;
        public RdwSpaceWeather spaceWeather;

        public float globalHealth; // 0-100
        public int activeAlarmsCount;

        // ---- non-JSON helpers -------------------------------------------------

        public RdwWheel Wheel(int id)
        {
            if (reactionWheels == null) return null;
            for (int i = 0; i < reactionWheels.Length; i++)
                if (reactionWheels[i].id == id) return reactionWheels[i];
            return null;
        }

        public RdwStarTracker Tracker(int id)
        {
            if (starTrackers == null) return null;
            for (int i = 0; i < starTrackers.Length; i++)
                if (starTrackers[i].id == id) return starTrackers[i];
            return null;
        }
    }

    // The `mirror_state` socket.io event argument:
    //   { state, alarms, missionTimeSeconds, from, ts }
    [System.Serializable]
    public class RdwMirrorState
    {
        public RdwState state;
        public RdwAlarm[] alarms;
        public float missionTimeSeconds;
        public string from;
        public long ts;
    }
}
