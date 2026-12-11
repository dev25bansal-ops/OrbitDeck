# GlbImport — satellite.glb import + W104 contract verification

One menu click makes the **actual OrbitDeck satellite** (the web twin's
`src/web/public/models/satellite/satellite.glb`, W104 node-contract model) a
first-class, versioned project asset in this Unity viewer, and proves a future
re-export hasn't dropped/renamed a contract node before it reaches the Sony
display.

## The one menu click

**OrbitDeck → SRD Viewer → Import Satellite GLB + Verify W104**

What it does, in order:

1. **Guards the bytes.** `Assets/Import/satellite.glb` must exist and its
   sha256 must equal `w104-manifest.json`'s `sourceSha256` (see below). A
   corrupted or stale copy stops here.
2. **Imports deterministically.** Force-reimports at **scale 1.0**
   (the GLB is real-world meters — `SrdSatelliteRenderer.worldUnitsPerMeter`
   owns display scale, so import scale must stay 1.0; never bake display scale
   into the import). GLTFast in this URP project emits **URP Lit** materials;
   the fallback Model path uses the
   **OrbitDeck → SRD Viewer → Convert Satellite Materials to URP Lit** menu
   (`ConvertToUrpLit` in `SatelliteGlbImporter.cs`), which guarantees
   `_BaseColor` **and** `_EmissionColor` exist as settable properties —
   `SrdSatelliteRenderer`'s fault tinting writes both via
   `MaterialPropertyBlock`.
3. **Verifies the W104 node contract.** Walks the imported hierarchy and logs a
   `node → FOUND/MISSING` table. REQUIRED = the web's pinned list
   (`src/web/tests/unit/gltfPipeline.test.ts:169-182`, quoted verbatim in
   `SatelliteGlbImporter.cs`); everything else is optional-with-warning (the web
   pipeline no-ops on missing sub-parts). **A missing REQUIRED node is a hard
   ERROR and no asset ref is written** — the renderer would bind nothing.
4. **Verifies the material-name contract** (warn-only: the web re-skins by
   material name, so a miss degrades to the baked look, never a wrong tint).
5. **On PASS** writes the contract output (next section).

Regenerating the manifest + re-copying the GLB (after any Blender re-export):

```
node unity-srd-viewer/Assets/Editor/GlbImport/dump-manifest.mjs
```

(exits 1 if a REQUIRED node is missing from the re-export — that's your drift
detection; uses `@gltf-transform` from `src/web/node_modules`, the same
toolchain as the web's `optimize-satellite-glb.mjs`.)

## Why GLTFast — there is NO built-in glTF importer

The coordinator's brief assumed Unity 6 ships a built-in glTF/glTFast-based
importer. **It does not.** Verified on this box's actual editor
(Unity `6000.6.5f1`): no glTF types in `Unity.dll`/`UnityEditor.dll`, no glTF
import module under `Editor/Data`, and no `.glb` importer registered without
GLTFast. A `.glb` dropped in `Assets/` without this package produces **no
asset at all**. The importer this project actually installs is **Atteneder
glTFast** (`com.atteneder.gltfast`, version **6.20.0**). **Verified shape
of this pin — it does NOT produce a `GLTF` asset:** its editor importer's
main object is a **scene GameObject** (`Library/PackageCache/
com.atteneder.gltfast@7e778180c5fe/Editor/Scripts/GltfImporter.cs:375-378`
calls `ctx.SetMainObject(sceneGo)`), and its runtime component is
**`GLTFast.GltfAsset`** (`Runtime/Scripts/GltfAsset.cs:17`:
`public class GltfAsset : GltfAssetBase`). This importer's walk path
still probes for a type named `GLTF` (`SatelliteGlbImporter.cs:149`:
`TypeNameOf(gltfAsset) == "GLTF"`; `:652`:
`asm.GetType("GltFast.GLTF", false)`), which does **not** match this
pin's types as-is. The walk path needs a code follow-up before anyone
claims it works with this pin.

**Manifest line already in `Packages/manifest.json:10`** (the dependency is
installed; do NOT hand-edit casually):

```json
"com.atteneder.gltfast": "https://github.com/atteneder/glTFast.git#openupm",
```

That git ref is mutable, so the pin is the lock hash, not the manifest line:
`Packages/packages-lock.json` records source `git` pinned to hash
`7e778180c5fe0e284eee505e7275b2d91d9a1566` (resolved version **6.20.0**;
the cached package's `_fingerprint` matches that hash). Switching to another
glTFast package (for example a registry package) is a separate decision —
do not do it casually. The importer talks to GLTFast purely by reflection,
so a patch rename degrades to a logged warning, not a compile break. If the
dependency is removed, the menu fails loud — but the Console text is
**STALE** relative to the atteneder pin: the `LogError` at
`SatelliteGlbImporter.cs:139-145` still prints the line
`"com.unity.gltfast": "7.5.0",` (source line 143). Do not expect the
atteneder manifest line there until that code string is changed in a
separate code follow-up.

## The W104 manifest (ground truth from the ACTUAL asset)

`w104-manifest.json` was dumped from the shipped GLB with
`@gltf-transform` v4.5.0 (same version/pinning the web workspace uses).

- **sha256** (source == imported copy, verified byte-identical):
  `f89d079c8eaa88b96e432789970c3bba11d0e2845853248a0c0cedfa11d6068e`
  (289,656 bytes)
- **Node contract: 12/12 REQUIRED present — no drift** between the web's
  required list and the actual asset.

**REQUIRED nodes** (web `gltfPipeline.test.ts:169-182`):

```
BUS, RADIATOR, RW_1, RW_2, RW_3, RW_4,
SOLAR_ARRAY_PORT, SOLAR_ARRAY_STARBOARD,
ST_1_LENS, ST_2_LENS, DISH, LED_BEACON
```

**All 436 node names in the asset** (full list in `w104-manifest.json`,
`nodes` array — sorted; the contract-relevant families):

| Family | Nodes present |
| --- | --- |
| Bus | `BUS`, `BUS_RAIL_*` (4), `BUS_GUSSET_*` (4), `BUS_DECK_TOP/BOT`, deck bolts, `HATCH_AVIONICS`, `HATCH_TETHER_ANCHOR`, `UMBILICAL_*`, `MISSION_PLACARD`, `SERIAL_PLATE` |
| MLI | `MLI_TAPE_*` (12), `MLI_QUILT_STRAP_*` (6), `MLI_GROUND_STRAP`, `LAUNCH_ADAPTER_RING`, `SEP_SPRING_1..4` |
| Thermal | `RADIATOR`, `RADIATOR_TRIM`, `HEAT_PIPE_1/2`, `RADIATOR_LOUVER_1..4`, `OBC_MODULE`+fins, `BATTERY_PACK`, `PCDU_UNIT`, `HARNESS_CONDUIT_1/2`, `SUN_SENSOR_*` (4) |
| Solar | `SOLAR_ARRAY_PORT`, `SOLAR_ARRAY_STARBOARD`, `PANEL_PORT_*` (~48), `PANEL_STARBOARD_*` (~48), `SADM_PORT/STARBOARD` |
| RW | `RW_1..4` (rotors), `RW_N_HOUSING`, `RW_N_FIN` + 8 spokes each, `RW_N_HUB` + 6 bolts, `RW_N_CONNECTOR`, `RW_N_ISOLATOR_1..3`, `RW_TRUSS_1..6` |
| Dish | `DISH` (the reflector — D-30 rank 0), `DISH_GIMBAL`, `DISH_GIMBAL_AZ_DRIVE`, `DISH_RIM`, `DISH_RIB_1..8`, `DISH_HOOP_1/2`, `DISH_HUB`, `DISH_FEED_STRUT`, `DISH_FEED_HORN`, `DISH_SUBREFLECTOR`, `DISH_WAVEGUIDE`, `DISH_RF_CABLE_1..5`, `DISH_TRIPOD_{0,120,240}` + feet |
| Payload | `PAYLOAD_CAMERA`, `PAYLOAD_BAFFLE`, `PAYLOAD_LENS`, `PAYLOAD_SPIDER_1..4`, `PAYLOAD_SECONDARY_HUB`, `PAYLOAD_ELECTRONICS`, `OPTICAL_BENCH` |
| Star trackers | `ST_1/ST_2` hoods, baffles (3 vanes + ring), **`ST_1_LENS`, `ST_2_LENS`**, retainers, flanges + 4 bolts each, thermal straps |
| Avionics/prop | `IMU_UNIT`, `IMU_CONNECTOR`, `PROPULSION_TANK` family, `THRUSTER_BLOCK_1..4`, **`THRUSTER_1..4`** + lat, `BOOM_MAG` family, `TORQUER_X/Y/Z`, `GPS_1/2` families, `ANTENNA_OMNI_1/2` families, `UHF_CANNISTER` |
| Beacon | `LED_BEACON`, `LED_BEACON_COLLAR` |

**All 14 material names in the asset:**

```
MLI_GOLD, MLI_SILVER, SOLAR_CELL, DARK_CARBON, LENS_GLASS, DISH_MESH   <- contract (6/6 present)
BOOM_ROD, BOOM_ROD_COPPER, GOLD_PLATING, MLI_TAPE, WHITE_PAINT,
THERMAL_BLACK_ANODIZE, LED_BEACON_MAT, THRUSTER_NOZZLE                <- in-asset extras
```

## Scene contract (chosen: **asset-ref**, `SatelliteAssetRef.asset`)

`Assets/Import/SatelliteAssetRef.asset` is a `ScriptableObject`
(`SatelliteAssetRef.cs`, editor-only):

```csharp
public Object satelliteAsset;   // the persistent imported asset (GLTF or Prefab)
public string assetSha256;      // re-import guard
public string[] requiredNodes;  // the 12 REQUIRED (lockstep with the web test)
public string[] materialContract;
public bool verified;           // true only after a full pass
public string verifiedAtUtc;
```

**CONTRACT for the SceneBuilder lane:** instantiate
`SatelliteAssetRef.satelliteAsset` into the rig at **local scale 1** (display
scale belongs to `SrdSatelliteRenderer.worldUnitsPerMeter`) and assign the
instance root to `SrdSatelliteRenderer.satelliteRoot`, replacing the
bootstrap's `PLACEHOLDER_BUS` cube. When `satelliteAsset` is null, keep the
placeholder — the `[GlbImport]` Console log says why.

**Why asset-ref instead of the scene-path alternative
(`SRD_Verifier_Rig/Satellite`):** the importer writes a persistent
*asset* (`Satellite.prefab` when the walk produced a live hierarchy, otherwise
the GLTF asset itself, which GLTFast materializes when instantiated in a live
scene). Scene Transforms don't persist in a ScriptableObject across scenes, so
the scene-path contract would only ever work in one specific scene; the
asset-ref contract works for any scene the SceneBuilder produces and survives
reloads, and the sha256 field makes a stale re-import detectable.

## Files in this lane

| File | Role |
| --- | --- |
| `Assets/Import/satellite.glb` | exact-byte copy of the web hero asset (sha256 above) |
| `Assets/Import/w104-manifest.json` | ground-truth dump: 436 nodes, 14 materials, required list, sha256 |
| `Assets/Import/SatelliteAssetRef.asset` | **generated by the menu** on a passing verification |
| `Assets/Import/Satellite.prefab` | **generated by the menu** when a live hierarchy walk succeeds |
| `Assets/Editor/GlbImport/SatelliteGlbImporter.cs` | the menu + verification + `ConvertToUrpLit` |
| `Assets/Editor/GlbImport/SatelliteAssetRef.cs` | the contract ScriptableObject |
| `Assets/Editor/GlbImport/dump-manifest.mjs` | Node tool: re-copies the GLB + re-dumps the manifest |
| `Assets/Editor/GlbImport/GlbImport.asmdef` | editor-only; references: none (GLTFast touched via reflection only) |

## VERIFY-AFTER-FIRST-OPEN (do these the first time the menu runs in Unity)

- [ ] **Importer shape:** confirm `AssetDatabase.LoadAssetAtPath<Object>(
      "Assets/Import/satellite.glb")` returns the installed atteneder
      6.20.0 shape by name — a **scene GameObject** as main object
      (`GltfImporter.cs:375-378`: `ctx.SetMainObject(sceneGo)`) with
      runtime component **`GLTFast.GltfAsset`** — and that
      `InstantiateAsset()` produced a walkable hierarchy. `Walk()` logs the
      actual object graph when it finds zero named children — read that log and
      adjust `InstantiateAsset()`/`Walk()` for the 6.20.0 shape if it
      materializes the scene differently in editor context (tick the item
      with the observed shape).
- [ ] **Live walk vs manifest fallback:** the first open may take the manifest
      fallback (GLTFast often materializes lazily — the scene builds on Awake
      in a *live* scene, which an editor menu isn't). Both paths verify the
      same 12 REQUIRED nodes; record which one ran and, if fallback, run the
      menu again from Play mode / a live scene context to exercise the live
      walk.
- [ ] **Where the settings live:** confirm which object carries `scaleFactor`
      for the installed GLTFast revision (`GLTFImportSettings` vs the GLTF
      asset) — the probe logs which path ran; tick with the observed location.
- [ ] **Materials are URP Lit:** in the Project window, inspect the imported
      materials — they must be `Universal Render Pipeline/Lit` with both
      `_BaseColor` and `_EmissionColor` settable (the renderer's
      `MaterialPropertyBlock` tint writes both). If any material is not URP
      Lit, run `OrbitDeck/SRD Viewer/Convert Satellite Materials to URP Lit`.
- [ ] **Renderer binding smoke test:** with `SrdSatelliteRenderer.satelliteRoot`
      pointed at the instantiated root, confirm in the Console/Hierarchy that
      `_bus`, `_rw1..4`, `_st1/2`, `_solarPort/Starboard`, `_ledBeacon` all
      bound (a missing bind means the walk or the GLTFast materialization
      stripped names).
- [ ] **Re-export drill:** rename a node in a *scratch copy* of the GLB,
      re-copy, re-run `dump-manifest.mjs` (expect exit 1) and the menu (expect
      the MISSING row + no ref written) — proves the drift gate actually bites.

## Notes / known drift

- **No W104 drift found:** the web's required list and the actual asset agree
  exactly (12/12). `ST_1`/`ST_2` (the housing nodes) are present but NOT in the
  web's required list — the web binds lenses (`ST_N_LENS`) and treats the
  housing as optional; the Unity verifier mirrors that split.
- The web's `DISH_REFLECTOR_NODE_NAMES` preference list (satelliteGltfPipeline
  .ts:76-83) ranks `DISH` first; the asset contains exactly `DISH` (rank 0) —
  the D-30 reflector contract is satisfied.
- `.meta` files are deliberately NOT hand-written: Unity generates them on
  first import; the deterministic path is the menu itself.
