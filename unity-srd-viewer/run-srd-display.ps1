# OrbitDeck — Sony Spatial Reality Display Launcher
#
# One-click script to run the 3D Digital Twin live on the Sony XR / SR Display (ELF-SR1 / ELF-SR2).
#
# Steps performed:
#   1. Checks OrbitDeck gateway connectivity (http://localhost:4000).
#   2. Starts the live 10 Hz telemetry mock-host streaming to room "srd-demo".
#   3. Launches the Unity SRD Viewer on the connected Sony display.
#
# Controls on the Sony Display:
#   [V] / [Tab]       : Toggle View (Whole Satellite <-> Bus Detail zoom)
#   [E]               : Toggle Subsystem Exploded View (reveal internal avionics)
#   [T]               : Toggle FLIR False-Color Thermal Mode
#   [F]               : Toggle Fault / Anomaly Highlights
#   [C]               : Toggle 3D Subsystem Callouts (floating annotations)
#   [L]               : Toggle Solar Vector Illumination Tracking
#   [G]               : Toggle Ground Station Cones & Contact Beams
#   [W]               : Toggle Space Weather & SAA Radiation Hazard Zone
#   [B]               : Toggle 3-Axis Magnetorquers & Earth B-Field Vectors
#   [P]               : Toggle Cinematic Presentation Tour (Autonomous Demo)
#   [K]               : Toggle Telemetry Time-Warp Replay Scrubbing
#   [X]               : Trigger RCS Thrusters Test Burn (Plumes)
#   [O]               : Toggle Constellation Fleet Formation
#   [Y]               : Toggle Stream Health Badge (10 Hz monitor)
#   [U]               : Toggle 3D Guidance Vectors (Sun, Nadir, Velocity)
#   [I]               : Toggle 3D Flight Gauges (Battery SoC, EPS Power, Propellant)
#   [M]               : Toggle Aerospace Spatial Audio (reaction wheel whine, chimes)
#   [D]               : Toggle Demo Simulation Mode (autonomous offline flight)
#   [H]               : Toggle 3D Holographic HUD
#   [Space]           : Reset manual rotation to live telemetry attitude
#   Mouse Drag / WASD : 3D Orbit-Inspect around the digital twin
#   [1] - [4]         : Subsystem focus & anomaly injection (ADCS, EPS, Thermal, Comms)
#   [0]               : Reset all faults to nominal telemetry

param (
    [string]$Server = "http://localhost:4000",
    [string]$Room = "srd-demo",
    [switch]$LaunchMockHost = $true,
    [switch]$OpenEditor = $false
)

$ErrorActionPreference = "Continue"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " OrbitDeck -> Sony Spatial Reality Display Digital Twin   " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$RepoRoot = (Resolve-Path "$PSScriptRoot\..").Path
$BuiltExe = "$RepoRoot\unity-srd-viewer\Builds\OrbitDeckSRD.exe"

# Unity editor: $env:UNITY_EDITOR_PATH wins; else search common install roots.
$UnityExe = $null
if ($env:UNITY_EDITOR_PATH) {
    if (Test-Path $env:UNITY_EDITOR_PATH) {
        $UnityExe = $env:UNITY_EDITOR_PATH
    } else {
        Write-Host "  [!] UNITY_EDITOR_PATH=$env:UNITY_EDITOR_PATH does not exist." -ForegroundColor Yellow
    }
}
if (-not $UnityExe) {
    $UnitySearchRoots = @(
        "D:\Unity\Editor",
        "C:\Program Files\Unity\Hub\Editor",
        "C:\Program Files\Unity\Editor"
    )
    foreach ($root in $UnitySearchRoots) {
        if (-not (Test-Path $root)) { continue }
        $found = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName "Editor\Unity.exe" } |
            Where-Object { Test-Path $_ } |
            Select-Object -First 1
        if ($found) { $UnityExe = $found; break }
    }
}
if (-not $UnityExe) {
    Write-Host "  [!] Unity editor not found. Set UNITY_EDITOR_PATH to your Unity.exe (e.g. D:\Unity\Editor\6000.6.5f1\Editor\Unity.exe) or build the player and re-run without -OpenEditor." -ForegroundColor Yellow
}

# 1. Check Server
Write-Host "`n[1/3] Checking OrbitDeck Gateway at $Server..." -ForegroundColor Yellow
$ServerOnline = $false
try {
    $res = Invoke-RestMethod -Uri "$Server/health" -Method Get -TimeoutSec 2 -ErrorAction Stop
    $ServerOnline = $true
    Write-Host "  [OK] Gateway is ONLINE (status: $($res.status))." -ForegroundColor Green
} catch {
    Write-Host "  [!] Gateway not reachable at $Server." -ForegroundColor Yellow
    Write-Host "      If not already running, start it via: 'npm run dev' inside src/server" -ForegroundColor DarkGray
}

# 2. Start Mock Host if requested
if ($LaunchMockHost -and $ServerOnline) {
    Write-Host "`n[2/3] Starting 10 Hz Telemetry Stream for room '$Room'..." -ForegroundColor Yellow
    $MockHostScript = "$RepoRoot\tools\srd-mock-host\mock-host.mjs"
    if (Test-Path $MockHostScript) {
        $MockProcess = Start-Process node -ArgumentList "$MockHostScript --server $Server --room $Room --create-room --script demo" -PassThru -WindowStyle Minimized
        Write-Host "  [OK] Telemetry mock host started (PID: $($MockProcess.Id))." -ForegroundColor Green
    }
}

# 3. Launch Unity SRD Viewer
Write-Host "`n[3/3] Launching 3D Digital Twin on Sony Display..." -ForegroundColor Yellow
Write-Host "  Holographic Controls Active:" -ForegroundColor White
Write-Host "    [V] / [Tab]       : Toggle View (Whole Satellite vs Bus Detail)" -ForegroundColor Gray
Write-Host "    [E]               : Toggle Subsystem Exploded View" -ForegroundColor Gray
Write-Host "    [T]               : Toggle FLIR False-Color Thermal Mode" -ForegroundColor Gray
Write-Host "    [F]               : Toggle Subsystem Fault Annunciators" -ForegroundColor Gray
Write-Host "    [C]               : Toggle 3D Subsystem Callouts (Annotations)" -ForegroundColor Gray
Write-Host "    [L]               : Toggle Solar Vector Illumination" -ForegroundColor Gray
Write-Host "    [G]               : Toggle Ground Station Cones & Uplink Beams" -ForegroundColor Gray
Write-Host "    [W]               : Toggle Space Weather & SAA Radiation Zone" -ForegroundColor Gray
Write-Host "    [B]               : Toggle Magnetorquers & Earth B-Field" -ForegroundColor Gray
Write-Host "    [P]               : Toggle Cinematic Presentation Tour" -ForegroundColor Gray
Write-Host "    [K]               : Toggle Telemetry Time-Warp Replay" -ForegroundColor Gray
Write-Host "    [X]               : Trigger RCS Thrusters Test Burn (Plumes)" -ForegroundColor Gray
Write-Host "    [O]               : Toggle Constellation Fleet Formation" -ForegroundColor Gray
Write-Host "    [Y]               : Toggle Stream Health Badge (10 Hz monitor)" -ForegroundColor Gray
Write-Host "    [U]               : Toggle 3D Guidance Vectors (Sun, Nadir, Velocity)" -ForegroundColor Gray
Write-Host "    [I]               : Toggle 3D Flight Gauges (Battery SoC, Power, Prop)" -ForegroundColor Gray
Write-Host "    [M]               : Toggle Spatial Aerospace Audio" -ForegroundColor Gray
Write-Host "    [D]               : Toggle Demo Simulation Mode (Autonomous LEO)" -ForegroundColor Gray
Write-Host "    [H]               : Toggle 3D Holographic HUD" -ForegroundColor Gray
Write-Host "    [Space]           : Reset rotation to neutral attitude" -ForegroundColor Gray
Write-Host "    Mouse Drag / WASD : Free Orbit-Inspect in 3D" -ForegroundColor Gray
Write-Host "    [1] - [4]         : Subsystem focus & anomaly injection" -ForegroundColor Gray
Write-Host "    [0]               : Clear all injected anomalies`n" -ForegroundColor Gray

if ((Test-Path $BuiltExe) -and (-not $OpenEditor)) {
    Write-Host "  Starting Standalone Player on Sony Display: $BuiltExe" -ForegroundColor Green
    Start-Process -FilePath $BuiltExe
} elseif ($UnityExe -and (Test-Path $UnityExe)) {
    Write-Host "  Opening project in Unity 6 Editor ($UnityExe)..." -ForegroundColor Green
    Start-Process -FilePath $UnityExe -ArgumentList "-projectPath `"$RepoRoot\unity-srd-viewer`""
} else {
    Write-Host "  [!] Neither built player ($BuiltExe) nor a Unity editor found. Set UNITY_EDITOR_PATH or build the player first." -ForegroundColor Red
}

Write-Host "`nOrbitDeck Digital Twin is active!" -ForegroundColor Cyan
