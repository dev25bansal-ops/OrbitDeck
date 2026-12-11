# SRD Demo Scene Builder

Editor tool that procedurally builds the whole SRD display scene with ONE menu
click — no hand-written `.unity` YAML. The project ships with the C# viewer but
no scene and no URP pipeline asset, so a plain "New Scene" opens magenta/black
and there is nothing to build. This builder is deterministic, idempotent (safe to
re-run), and version-controllable.

**This box could not run Unity** (a separate lane is repairing the install), so
the deliverable is the script + its correctness by API review, not a pre-built
`Main.unity`. The script generates `Assets/Scenes/Main.unity` on the machine
where it runs. **Do not commit a generated `Main.unity`.**

## Menus

| Menu item | What it does |
|---|---|
| `OrbitDeck / SRD Viewer / Build Demo Scene` | Full build: URP assets + pipeline wiring + Player settings + fresh scene + Sony SRD manager (if imported) + save + self-verify. |
| `OrbitDeck / SRD Viewer / Reset URP Settings Only` | Re-apply ONLY the URP pipeline asset, its QualitySettings assignment, and the Sony Player settings. Use when a re-import wiped the pipeline/quality settings. Leaves the scene untouched. |

There is a sibling menu, `OrbitDeck / SRD Viewer / Apply Sony SRD project
settings` (in `Assets/Scripts/OrbitDeck/Editor/SrdProjectSetup.cs`), that applies
the same Player settings. `Build Demo Scene` already applies them, so you do not
need both — but they are interchangeable.

## What one click creates

```
Main.unity (Single scene)
├── Main Camera                      (deleted if the Sony SRD manager is present)
│   └── Camera (Base URP, SolidColor near-black, pos (0,1.6,-3.5), lookAt origin)
│   └── UniversalAdditionalCameraData (renderType = Base)
├── Sun                              (DirectionalLight, intensity 1.2, warm white, euler (-35,-45,0))
├── SRD_Verifier_Root                (empty root)
│   └── SrdViewerBootstrap           (serverBaseUrl=http://localhost:4000, roomId=srd-demo)
│        └── [built at runtime in Awake(): SrdConnection, [SatelliteRig] placeholder,
│            [OrbitRing], HUD_* TextMesh — NOT present in the saved scene]
├── Starfield                        (ParticleSystem, 2000 static white points, size 0.02, r=150 shell)
├── Earth_PLACEHOLDER                (sphere, radius 40 @ (0,-40,0) — swap for a real Earth later)
└── SRDisplayManager                 (Sony prefab, ONLY if the plugin is imported — adds its own stereo cameras)
```

Assets created under `Assets/URP/`:

```
Assets/URP/UniversalPipelineAsset.asset   (UniversalRenderPipelineAsset, shadowDistance 100)
Assets/URP/UniversalRenderer.asset        (UniversalRendererData, wired into the pipeline's renderers list)
Assets/URP/Materials/Starfield.mat        (white unlit — persistent so the saved scene keeps the reference)
Assets/URP/Materials/Earth_Placeholder.mat (dark blue-grey URP Lit)
```

Player settings applied (Sony quickstart): Scripting Backend = **Mono**,
Active Input Handling = **Both**, VSync = **Don't Sync (0)**, arch x86_64
(default for Standalone Windows).

## The Sony SRD manager is OPTIONAL

The builder looks for
`Assets/SRDisplayUnityPlugin/Runtime/Prefabs/SRDisplayManager.prefab`.

- **If present** (plugin imported): it is instantiated, and the builder's
  **Main Camera is deleted** — the plugin ships its own volumetric stereo
  cameras, and a second Base camera would double-render the volume.
- **If absent**: a clear `Warning` is logged and it is skipped. **The scene is
  fully buildable either way.**

After you import the Sony `.unitypackage`, **re-run `Build Demo Scene`** — the
builder picks the prefab up on re-run and swaps in the SRD cameras.

## Expected console output

A passing run ends with:

```
[SRD-Scene] ---- Post-build VERIFY checklist ----
  [PASS] URP pipeline asset assigned to QualitySettings.renderPipeline
  [PASS] Camera present (Main Camera)            (or "SRD stereo camera(s)")
  [PASS] SRD_Verifier_Root + SrdViewerBootstrap present
  [PASS] Sun (directional light) present
  [PASS] Earth_PLACEHOLDER sphere present
  [PASS] Starfield (particle system) present
  [PASS] Scene saved to Assets/Scenes/Main.unity
[SRD-Scene] ---- END checklist ----
[SRD-Scene] ===== SRD DEMO SCENE BUILD: ALL CHECKS PASSED (7/7) =====
[SRD-Scene] Persistence re-verify (reloaded Assets/Scenes/Main.unity): URP=PASS, SRD_Verifier_Root=PASS, camera=PASS, Sun=PASS.
```

If the plugin is not imported you will also see:

```
[SRD-Scene] Sony SRDisplayManager.prefab NOT found at ... — the Sony SRD plugin is
not imported yet — SKIPPED. Import the .unitypackage and RE-RUN this menu item...
```

Any `[FAIL]` line or a final `BUILD FAILED` / `FAILED (n failed)` error means the
self-verify caught a problem — read the preceding log line for the cause.

## URP-asset caveats: verified vs VERIFY-after-first-open

Most APIs are CONFIRMED from the URP 17 API reference / long-stable Unity docs.
A few could NOT be confirmed against the *installed* `com.unity.render-pipelines
.universal 17.0.4` (its `Library/PackageCache` does not exist on this box yet).
Each such spot is tagged in the source with
`// VERIFY AFTER FIRST OPEN (Unity not available on authoring box): ...`.

**CONFIRMED (URP 17 API reference / stable Unity docs):**

- `UniversalRenderPipelineAsset` / `UniversalRendererData` are `ScriptableObject`s
  → `ScriptableObject.CreateInstance<T>()` + `AssetDatabase.CreateAsset`.
- `QualitySettings.renderPipeline` (URP extension property, `RenderPipelineAsset`)
  — settable from editor code.
- `UniversalAdditionalCameraData.renderType` / `CameraRenderType.Base`.
- `PlayerSettings.SetScriptingBackend(BuildTarget, ScriptingImplementation)`,
  `PlayerSettings.activeInputHandler` (`ActiveInputHandler.InputManagerAndEnhanced`),
  `QualitySettings.vSyncCount`.
- `EditorSceneManager.NewScene/SaveScene/OpenScene`, `AssetDatabase.CreateFolder/
  LoadAssetAtPath/LoadMainAssetAtPath/CreateAsset/SaveAssets`, `Object.FindObjectOfType`.
- `RenderSettings` ambient (`AmbientMode.Trilight`, sky/equator/ground colors),
  `Camera` (SolidColor + `backgroundColor`), `Light` directional, `ParticleSystem`
  (`main`/`emission`/`shape`/`render` sub-components).

**VERIFY AFTER FIRST OPEN (could not confirm against the installed 17.0.4 package):**

1. **`UniversalRenderPipelineAsset.renderers` collection type** — written as a
   `List<UniversalRendererData>` (the canonical `asset.renderers.Add(data)`
   pattern from URP 14+). Check it is a settable list on 17.0.4; if the member is
   named/typed differently on this version, adjust the `Contains`/`Add` calls in
   `EnsureUrpAssets`.
2. **Serialized QualitySettings field name** — the belt-and-suspenders pass reads
   `m_RenderPipeline` off `ProjectSettings/ProjectSettings.asset`. If that property
   is absent, Unity logs a `Warning` and falls back to the direct
   `QualitySettings.renderPipeline` assignment (which still applies the pipeline to
   the ACTIVE quality level — the demo still renders). Open
   `ProjectSettings/ProjectSettings.asset` in a text editor to confirm the exact
   serialized field name for this URP/Unity version.
3. **`shadowDistance` as a direct pipeline-asset property** — written as
   `urp.shadowDistance = 100f`. In URP 14+ this is a top-level `UniversalRenderPipelineAsset`
   property; confirm it is still named `shadowDistance` on 17.0.4 (it maps to the
   Inspector's Main Light Shadows → Max Shadow Distance). If it moved under a
   sub-struct, set it there.

## Server URL (`serverBaseUrl`) — baked demo default, env override

The builder always bakes `http://localhost:4000` (`BOOTSTRAP_URL` → `boot.serverBaseUrl`
in `CreateBootstrapRoot`); that is the local demo default, not production pointing.
To point a built player at a real server, set **`ORBITDECK_SERVER_URL`** on the
display PC — `SrdConnection.ResolveServerBaseUrl` resolves env var > serialized
scene value > hardcoded localhost, so the env var wins without a scene edit.
Manual Inspector edits to `serverBaseUrl` in the scene do **not** survive a
rebuild: `BuildDemoScene` destroys and recreates the scene, re-baking the
localhost default. No gate checks the URL value — the smoke gate only asserts
`serverBaseUrl` is non-empty.

## Re-running after importing the Sony plugin

1. Import the `.unitypackage` (all options checked, per SETUP.md).
2. Re-run `OrbitDeck / SRD Viewer / Build Demo Scene`.
   The builder will now find `SRDisplayManager.prefab`, instantiate it, and remove
   the plain Main Camera so the Sony stereo cameras own the view.
3. Watch for the `Added Sony SRDisplayManager (N camera(s))` log line.

## Files

- `SrdSceneBuilder.cs` — the two menu items + all scene/asset/verify logic.
- `SceneBuilder.asmdef` — Editor-only assembly. References `OrbitDeck.SrdViewer`
  (for `SrdViewerBootstrap`) and the URP assemblies
  (`Unity.RenderPipelines.Universal.Runtime` / `.Editor`), the predefined
  assembly names published by the installed URP 17.0.4 package. (If a URP
  reference name does not resolve on first open, the fix is to drop that entry —
  `UniversalRenderPipelineAsset`, `UniversalRendererData`, and
  `UniversalAdditionalCameraData` all live in the URP **Runtime** assembly, so
  the Runtime reference is the one that matters.)
- `README.md` — this file.
