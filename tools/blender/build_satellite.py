# OrbitDeck satellite authoring script — Blender 4.x headless.
# Run (from the repo root): blender --background --python tools/blender/build_satellite.py
#
# Builds an aerospace-grade, photorealistic smallsat digital twin in DEPLOYED configuration
# and exports glTF 2.0 (.glb) for OrbitDeck's 3D visualization pipeline.
#
# Aerospace Coordinate System (matching SatelliteModel.tsx):
#   ±X : Solar array wing deployment axis (Port -X, Starboard +X)
#   +Y : Thermal radiator panel face (deep space heat rejection)
#   -Y : Propulsion and avionics equipment bay
#   +Z : S-band high-gain antenna dish (zenith / deep space)
#   -Z : Earth-facing nadir deck (Earth observation payload, star trackers, beacon, mag boom)
#
# Full Node Naming Contract (wired to live telemetry, kinematics & fault shaders in SatelliteModelGLTF.tsx):
#   BUS, BUS_RAIL_*, RADIATOR, RADIATOR_TRIM, RADIATOR_LOUVER_*
#   SOLAR_ARRAY_PORT, SOLAR_ARRAY_STARBOARD (rotatable roots for real-time sun tracking)
#   PANEL_PORT_1..3, PANEL_STARBOARD_1..3, PANEL_*_BACK_*, PANEL_*_HINGE_*
#   RW_1..RW_4 (flywheel rotors with live speed rotation, RW_2 thermal fault glow, RW_4 spare)
#   RW_1_HOUSING..RW_4_HOUSING, RW_TRUSS_* (mounting brackets & space frame)
#   ST_1_LENS, ST_2_LENS (star-tracker objective lenses with lock-loss alert
#                    shaders; "ST_1"/"ST_2" are build config keys, not object names)
#   PAYLOAD_CAMERA, PAYLOAD_BAFFLE, PAYLOAD_LENS, PAYLOAD_SPIDER_* (optical telescope)
#   DISH, DISH_FEED_STRUT, DISH_FEED_HORN, DISH_GIMBAL, DISH_TRIPOD_*
#   THRUSTER_1..THRUSTER_4 (RCS thruster pods at bus corners)
#   BOOM_MAG, BOOM_MAG_TIP (magnetometer boom)
#   TORQUER_X, TORQUER_Y, TORQUER_Z (magnetic torque rods)
#   GPS_1, GPS_2, ANTENNA_OMNI_1, ANTENNA_OMNI_2
#   LED_BEACON (carrier-lock status beacon)

import math
import os
import bpy

# K7-29: derive the default output from this file's own location so the build
# works on any checkout or OS. ORBITDECK_GLTF_OUT still overrides it.
_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_PATH = os.environ.get(
    "ORBITDECK_GLTF_OUT",
    os.path.join(_REPO_ROOT, "src", "web", "public", "models", "satellite", "satellite.glb"),
)

# ---------------------------------------------------------------- scene setup
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'

def make_mat(name, color, metallic, roughness):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
    return mat

MAT_MLI_GOLD = make_mat("MLI_GOLD", (0.82, 0.62, 0.18), 0.88, 0.35)
MAT_MLI_SILVER = make_mat("MLI_SILVER", (0.85, 0.86, 0.90), 0.92, 0.28)
MAT_SOLAR = make_mat("SOLAR_CELL", (0.02, 0.05, 0.25), 0.35, 0.18)
MAT_CARBON = make_mat("DARK_CARBON", (0.04, 0.04, 0.045), 0.45, 0.55)
MAT_WHITE = make_mat("WHITE_PAINT", (0.92, 0.92, 0.92), 0.05, 0.70)
MAT_LENS = make_mat("LENS_GLASS", (0.01, 0.02, 0.04), 0.75, 0.08)
MAT_DISH = make_mat("DISH_MESH", (0.85, 0.86, 0.88), 0.75, 0.30)
MAT_NOZZLE = make_mat("THRUSTER_NOZZLE", (0.28, 0.28, 0.32), 0.85, 0.40)
MAT_BOOM = make_mat("BOOM_ROD", (0.65, 0.65, 0.68), 0.88, 0.35)
MAT_BEACON = make_mat("LED_BEACON_MAT", (1.0, 0.05, 0.05), 0.0, 0.30)
MAT_COPPER = make_mat("BOOM_ROD_COPPER", (0.78, 0.42, 0.20), 0.82, 0.32)
MAT_GOLD_PLATE = make_mat("GOLD_PLATING", (0.90, 0.72, 0.25), 0.95, 0.22)
MAT_THERMAL_BLACK = make_mat("THERMAL_BLACK_ANODIZE", (0.02, 0.02, 0.025), 0.30, 0.75)
MAT_TAPE = make_mat("MLI_TAPE", (0.88, 0.88, 0.82), 0.10, 0.60)
MAT_ELASTOMER = make_mat("SILICONE_ELASTOMER", (0.06, 0.06, 0.07), 0.0, 0.85)

# ------------------------------------------------------------------ LOD scale
# ORBITDECK_LOD_SCALE (default 0 = OFF, i.e. the full-detail LOD0 build that
# ships as satellite.glb and that CI's 300 KiB asset budget is measured against).
#
# Lane 2 of COLLABORATION.md: produce satellite-lod1.glb, the distant-view LOD.
#
# WHY SUBDIVISION AND NOT POST-HOC DECIMATION. The obvious approach — build at
# full detail, then run a simplifier over the exported GLB — provably cannot
# work on this asset, and src/web/scripts/export-satellite-lod1-glb.mjs already
# proves it: it reduces 8266 -> 7254 triangles (12%) against a 50% gate and
# refuses to write. The reason is that the glTF exporter splits every face to
# bake flat-shaded normals, so the mesh arrives as isolated 1–3 triangle islands
# that MeshoptSimplifier cannot collapse, and glTF-Transform's weld() cannot
# reconnect them because it hashes the whole vertex stream and never matches
# across a UV/normal seam.
#
# Re-exporting at LOWER SUBDIVISION sidesteps the problem entirely: fewer
# segments means fewer faces to begin with, so there is nothing to collapse and
# no seam to fail to weld across. This is the fix that file's own header points
# at, and it keeps the node-name contract intact because scaling happens inside
# the primitive helpers — object names are untouched.
ORBITDECK_LOD_SCALE = float(os.environ.get("ORBITDECK_LOD_SCALE", "0") or 0)
# Floor so a heavily-scaled LOD cannot produce a 0- or 1-segment primitive,
# which Blender rejects (and which would render as a degenerate sliver).
ORBITDECK_LOD_MIN_SEG = int(os.environ.get("ORBITDECK_LOD_MIN_SEG", "4") or 4)


def _seg(n):
    """Scale a primitive's segment count for the LOD build; identity at scale 0."""
    if ORBITDECK_LOD_SCALE <= 0:
        return n
    return max(ORBITDECK_LOD_MIN_SEG, int(round(n * ORBITDECK_LOD_SCALE)))


def add_box(name, size, loc, mat, rot=(0, 0, 0), parent=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[1], size[2])
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

def add_cyl(name, radius, depth, loc, mat, rot=(0, 0, 0), vertices=24, parent=None):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=depth, location=loc, rotation=rot, vertices=_seg(vertices))
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

def add_cone(name, radius1, depth, loc, mat, radius2=0.0, rot=(0, 0, 0), vertices=16, parent=None):
    bpy.ops.mesh.primitive_cone_add(radius1=radius1, radius2=radius2, depth=depth, location=loc, rotation=rot, vertices=_seg(vertices))
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

def add_sphere(name, radius, loc, mat, segments=24, ring_count=16, parent=None):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, location=loc, segments=_seg(segments), ring_count=_seg(ring_count))
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

def add_torus(name, major_radius, minor_radius, loc, mat, rot=(0, 0, 0), major_segments=24, minor_segments=8, parent=None):
    bpy.ops.mesh.primitive_torus_add(major_radius=major_radius, minor_radius=minor_radius,
                                     location=loc, rotation=rot,
                                     major_segments=_seg(major_segments), minor_segments=_seg(minor_segments))
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
        obj.matrix_parent_inverse = parent.matrix_world.inverted()
    return obj

# Bolt circles are built inline at each site rather than through a shared
# helper: the reaction-wheel hub and star-tracker flange circles live in a
# rotated local frame, and the hatch fasteners are a 2x2 rectangle, not a
# circle. K7-32 removed the unused add_bolts helper instead of wiring it up -
# its axis="Y" branch also collapsed every bolt onto a single point.
# ==============================================================================
# 1. MAIN BUS & STRUCTURAL AIRFRAME
# ==============================================================================
# 1.20 m (X) × 1.20 m (Y) × 1.80 m (Z) central smallsat chassis
bus = add_box("BUS", (1.20, 1.20, 1.80), (0, 0, 0), MAT_MLI_GOLD)

# Aluminum 6061-T6 corner structural rails with corner fastener brackets
for sx in (-1, 1):
    for sy in (-1, 1):
        add_box(f"BUS_RAIL_{sx}_{sy}", (0.055, 0.055, 1.84),
                (sx * 0.59, sy * 0.59, 0), MAT_CARBON)
        # Structural corner gussets at mid-height
        add_box(f"BUS_GUSSET_{sx}_{sy}", (0.08, 0.08, 0.04),
                (sx * 0.58, sy * 0.58, 0), MAT_BOOM)

# Top & bottom equipment decks with machining lip
add_box("BUS_DECK_TOP", (1.18, 1.18, 0.035), (0, 0, 0.91), MAT_CARBON)
add_box("BUS_DECK_BOT", (1.18, 1.18, 0.035), (0, 0, -0.91), MAT_CARBON)

# Deck-edge bolt circles: 8x M5 fasteners around the top and bottom deck perimeters
for di in range(8):
    d_ang = math.radians(22.5 + di * 45)
    add_cyl(f"TOPDECK_BOLT_{di+1}", 0.010, 0.02,
            (math.cos(d_ang) * 0.55, math.sin(d_ang) * 0.55, 0.93), MAT_BOOM, vertices=6)
    add_cyl(f"BOTDECK_BOLT_{di+1}", 0.010, 0.02,
            (math.cos(d_ang) * 0.55, math.sin(d_ang) * 0.55, -0.93), MAT_BOOM, vertices=6)

# Equipment access hatch with bolt circle on the -X wall (avionics service panel)
add_box("HATCH_AVIONICS", (0.02, 0.30, 0.36), (-0.615, -0.10, 0.30), MAT_MLI_SILVER)
for bi in range(4):
    bz = 0.30 + (0.16 if bi % 2 == 0 else -0.16)
    by = -0.10 + (0.16 if bi < 2 else -0.16)
    add_cyl(f"HATCH_AVIONICS_BOLT_{bi+1}", 0.009, 0.016, (-0.622, by, bz), MAT_BOOM,
            rot=(0, math.pi / 2, 0), vertices=6)
# Hatch retention tether anchor point
add_sphere("HATCH_TETHER_ANCHOR", 0.012, (-0.63, 0.08, 0.30), MAT_BOOM, segments=10, ring_count=8)

# External umbilical / separation connector panels (bolted circular DCDC connectors)
add_cyl("UMBILICAL_CONN_1", 0.045, 0.025, (0.60, 0.10, -0.75), MAT_GOLD_PLATE, rot=(0, math.pi / 2, 0), vertices=20)
add_cyl("UMBILICAL_CONN_2", 0.045, 0.025, (-0.60, 0.10, -0.75), MAT_GOLD_PLATE, rot=(0, -math.pi / 2, 0), vertices=20)
# 6-pin connector bolt circles
for ci, cx in ((1, 0.60), (2, -0.60)):
    for bi in range(6):
        b_ang = math.radians(30 + bi * 60)
        add_cyl(f"UMBILICAL_{ci}_BOLT_{bi+1}", 0.006, 0.014,
                (cx + (0.028 if cx > 0 else -0.028), 0.10 + math.cos(b_ang) * 0.045, -0.75 + math.sin(b_ang) * 0.045),
                MAT_BOOM, rot=(0, math.pi / 2, 0), vertices=6)

# Flight-unit serial number & mission decal plate (etched aluminum placard)
add_box("MISSION_PLACARD", (0.14, 0.005, 0.10), (0.0, 0.606, 0.62), MAT_TAPE)
add_box("SERIAL_PLATE", (0.10, 0.005, 0.03), (0.0, 0.606, -0.62), MAT_TAPE)

# MLI Blanket Grounding Tape & Seam Lines (realistic quilted insulation look)
for i in (-0.45, 0.0, 0.45):
    add_box(f"MLI_TAPE_HORIZ_POSY_{i:.2f}", (1.18, 0.005, 0.025), (0, 0.603, i), MAT_MLI_SILVER)
    add_box(f"MLI_TAPE_HORIZ_NEGY_{i:.2f}", (1.18, 0.005, 0.025), (0, -0.603, i), MAT_MLI_SILVER)
    add_box(f"MLI_TAPE_VERT_POSX_{i:.2f}", (0.005, 1.18, 0.025), (0.603, 0, i), MAT_MLI_SILVER)
    add_box(f"MLI_TAPE_VERT_NEGX_{i:.2f}", (0.005, 1.18, 0.025), (-0.603, 0, i), MAT_MLI_SILVER)
# Diagonal quilt stitching straps crossing the +X / -X blanket faces (real MLI look)
for qi in range(3):
    qz = -0.30 + qi * 0.30
    add_box(f"MLI_QUILT_STRAP_POSX_{qi+1}", (0.012, 0.012, 1.30),
            (0.605, 0, qz), MAT_TAPE, rot=(0, 0, 0))
    add_box(f"MLI_QUILT_STRAP_NEGX_{qi+1}", (0.012, 0.012, 1.30),
            (-0.605, 0, qz), MAT_TAPE, rot=(0, 0, 0))
# MLI blanket velcro/static discharge ground strap to structure
add_cyl("MLI_GROUND_STRAP", 0.006, 0.14, (0.58, 0.58, 0.75), MAT_COPPER,
        rot=(0, 0, math.radians(45)), vertices=6)

# Launch Vehicle Interface Ring & Separation Plungers at base (-Z)
add_cyl("LAUNCH_ADAPTER_RING", 0.46, 0.06, (0, 0, -0.93), MAT_BOOM, vertices=32)
for idx, (px, py) in enumerate([(-0.35, -0.35), (0.35, -0.35), (-0.35, 0.35), (0.35, 0.35)], 1):
    add_cyl(f"SEP_SPRING_{idx}", 0.02, 0.08, (px, py, -0.94), MAT_CARBON, vertices=12)

# ==============================================================================
# 2. THERMAL CONTROL SUBSYSTEM (Radiator, Louvers & Heat Pipes)
# ==============================================================================
# Thermal radiator panel on +Y face (y = +0.61 m, facing deep space)
add_box("RADIATOR", (0.95, 0.02, 1.45), (0, 0.61, 0), MAT_WHITE)
add_box("RADIATOR_TRIM", (0.98, 0.015, 1.48), (0, 0.605, 0), MAT_MLI_SILVER)

# Dual ammonia heat-pipe manifold header tubes running vertically on the radiator
add_cyl("HEAT_PIPE_1", 0.012, 1.40, (-0.28, 0.622, 0), MAT_BOOM, vertices=10)
add_cyl("HEAT_PIPE_2", 0.012, 1.40, (0.28, 0.622, 0), MAT_BOOM, vertices=10)

# Thermal Optical Surface Reflector (OSR) / Louver louvres
for li in range(4):
    lz = -0.45 + li * 0.30
    add_box(f"RADIATOR_LOUVER_{li+1}", (0.80, 0.012, 0.04), (0, 0.625, lz), MAT_MLI_SILVER, rot=(0.25, 0, 0))

# ==============================================================================
# 3. AVIONICS & POWER DISTRIBUTION BAY (-Y Face)
# ==============================================================================
# Flight computer (OBC) with heat sink cooling fins
add_box("OBC_MODULE", (0.35, 0.05, 0.40), (-0.26, -0.62, 0.25), MAT_CARBON)
for fi in range(5):
    add_box(f"OBC_FIN_{fi+1}", (0.32, 0.015, 0.01), (-0.26, -0.648, 0.12 + fi * 0.065), MAT_BOOM)

# Power Conditioning & Distribution Unit (PCDU) & Li-Ion battery pack
add_box("BATTERY_PACK", (0.45, 0.06, 0.50), (0.22, -0.62, -0.20), MAT_CARBON)
add_box("PCDU_UNIT", (0.30, 0.05, 0.28), (-0.26, -0.62, -0.25), MAT_CARBON)

# Electrical wire harness conduits running from equipment bays
add_cyl("HARNESS_CONDUIT_1", 0.016, 1.40, (-0.56, -0.56, 0), MAT_MLI_GOLD, vertices=8)
add_cyl("HARNESS_CONDUIT_2", 0.016, 1.40, (0.56, -0.56, 0), MAT_MLI_GOLD, vertices=8)

# 4 Coarse Sun Sensors (CSS) on cardinal bus faces
add_cyl("SUN_SENSOR_POS_X", 0.025, 0.02, (0.61, 0, 0.50), MAT_WHITE, rot=(0, math.pi/2, 0), vertices=12)
add_cyl("SUN_SENSOR_NEG_X", 0.025, 0.02, (-0.61, 0, 0.50), MAT_WHITE, rot=(0, -math.pi/2, 0), vertices=12)
add_cyl("SUN_SENSOR_POS_Y", 0.025, 0.02, (0, 0.62, 0.50), MAT_WHITE, rot=(math.pi/2, 0, 0), vertices=12)
add_cyl("SUN_SENSOR_NEG_Y", 0.025, 0.02, (0, -0.63, 0.50), MAT_WHITE, rot=(-math.pi/2, 0, 0), vertices=12)

# ==============================================================================
# 4. SOLAR ARRAY WINGS (Multi-Panel Articulated Photovoltaic Arrays)
# ==============================================================================
# Wings rotate in real-time around Y axis via SOLAR_ARRAY_PORT/STARBOARD empties for sun tracking.
# Photovoltaic cells cover both front and back faces, enclosed in carbon-composite sandwich frames.
def build_solar_wing(prefix, sign):
    wing_root = bpy.data.objects.new(f"SOLAR_ARRAY_{prefix}", None)
    scene.collection.objects.link(wing_root)
    wing_root.location = (sign * 0.60, 0, 0.15)
    bpy.context.view_layer.update()

    # Solar Array Drive Mechanism (SADM) rotary drive collar
    add_cyl(f"SADM_{prefix}", 0.055, 0.12, (sign * 0.66, 0, 0.15), MAT_BOOM,
            rot=(0, math.pi / 2, 0), vertices=20, parent=wing_root)

    # Main drive boom
    add_cyl(f"PANEL_{prefix}_BOOM", 0.035, 0.24, (sign * 0.78, 0, 0.15), MAT_CARBON,
            rot=(0, math.pi / 2, 0), vertices=16, parent=wing_root)

    # Deployment drive yoke
    add_box(f"PANEL_{prefix}_YOKE", (0.09, 0.18, 0.22), (sign * 0.92, 0, 0.15), MAT_CARBON, parent=wing_root)

    # 3 articulated panel segments per wing
    seg_w = 0.62
    seg_h = 1.30
    for i in range(3):
        seg_num = i + 1
        cx = sign * (1.28 + i * 0.66)

        # Carbon composite honeycomb substrate
        add_box(f"PANEL_{prefix}_BACK_{seg_num}", (seg_w, 0.024, seg_h),
                (cx, 0, 0.15), MAT_CARBON, parent=wing_root)

        # Yellow Kapton closeout frame sealing the honeycomb edges (all 4 sides)
        fz = 0.15 + seg_h / 2 - 0.02
        add_box(f"PANEL_{prefix}_CLOSEOUT_{seg_num}_TOP", (seg_w, 0.03, 0.022),
                (cx, 0, fz), MAT_GOLD_PLATE, parent=wing_root)
        add_box(f"PANEL_{prefix}_CLOSEOUT_{seg_num}_BOT", (seg_w, 0.03, 0.022),
                (cx, 0, 0.15 - seg_h / 2 + 0.02), MAT_GOLD_PLATE, parent=wing_root)
        add_box(f"PANEL_{prefix}_CLOSEOUT_{seg_num}_IN", (0.018, 0.03, seg_h),
                (cx - sign * (seg_w / 2 - 0.01), 0, 0.15), MAT_GOLD_PLATE, parent=wing_root)
        add_box(f"PANEL_{prefix}_CLOSEOUT_{seg_num}_OUT", (0.018, 0.03, seg_h),
                (cx + sign * (seg_w / 2 - 0.01), 0, 0.15), MAT_GOLD_PLATE, parent=wing_root)

        # Dual-sided active photovoltaic solar cell arrays (maps to getSolarCellTexture())
        add_box(f"PANEL_{prefix}_{seg_num}", (seg_w - 0.03, 0.028, seg_h - 0.04),
                (cx, 0, 0.15), MAT_SOLAR, parent=wing_root)

        # Solar cell string dividing busbars (interconnect header strips)
        add_box(f"PANEL_{prefix}_BUSBAR_{seg_num}_1", (seg_w - 0.04, 0.031, 0.008),
                (cx, 0, 0.15 + 0.30), MAT_BOOM, parent=wing_root)
        add_box(f"PANEL_{prefix}_BUSBAR_{seg_num}_2", (seg_w - 0.04, 0.031, 0.008),
                (cx, 0, 0.15 - 0.30), MAT_BOOM, parent=wing_root)
        # String series interconnect jump wires between busbars
        for wire_i in range(4):
            wx = cx - (seg_w / 2 - 0.08) + wire_i * ((seg_w - 0.16) / 3)
            add_cyl(f"PANEL_{prefix}_WIRE_{seg_num}_{wire_i+1}", 0.003, 0.56,
                    (wx, 0.014, 0.15), MAT_COPPER, vertices=4, parent=wing_root)

        # Photoresist grid: thin cell-to-cell gap lines (visual string separation)
        for gi in range(1, 4):
            gz = 0.15 - seg_h / 2 + 0.06 + gi * ((seg_h - 0.12) / 4)
            add_box(f"PANEL_{prefix}_GRID_{seg_num}_{gi}", (seg_w - 0.05, 0.0305, 0.004),
                    (cx, 0, gz), MAT_THERMAL_BLACK, parent=wing_root)

        # Inter-segment deployment torsion hinges
        if i < 2:
            hx = sign * (1.61 + i * 0.66)
            add_cyl(f"PANEL_{prefix}_HINGE_{seg_num}", 0.022, seg_h * 0.96,
                    (hx, 0, 0.15), MAT_CARBON,
                    rot=(0, math.pi / 2, 0), vertices=14, parent=wing_root)
            # Hinge clevis fork lugs
            add_cyl(f"PANEL_{prefix}_HINGE_LUG_{seg_num}_1", 0.014, 0.05,
                    (hx, 0, 0.15 + seg_h * 0.44), MAT_BOOM, rot=(0, math.pi / 2, 0), vertices=8, parent=wing_root)
            add_cyl(f"PANEL_{prefix}_HINGE_LUG_{seg_num}_2", 0.014, 0.05,
                    (hx, 0, 0.15 - seg_h * 0.44), MAT_BOOM, rot=(0, math.pi / 2, 0), vertices=8, parent=wing_root)
            # Torsion spring coils at top and bottom of hinge
            add_cyl(f"PANEL_{prefix}_SPRING_{seg_num}_1", 0.03, 0.04,
                    (hx, 0, 0.15 + seg_h * 0.42), MAT_BOOM,
                    rot=(0, math.pi / 2, 0), vertices=12, parent=wing_root)
            add_cyl(f"PANEL_{prefix}_SPRING_{seg_num}_2", 0.03, 0.04,
                    (hx, 0, 0.15 - seg_h * 0.42), MAT_BOOM,
                    rot=(0, math.pi / 2, 0), vertices=12, parent=wing_root)

    # Hold-Down & Release Mechanism (HDRM) cups
    add_cyl(f"PANEL_{prefix}_HDRM_1", 0.025, 0.04, (sign * 1.30, 0, 0.15 + 0.50), MAT_BOOM,
            rot=(math.pi/2, 0, 0), vertices=12, parent=wing_root)
    add_cyl(f"PANEL_{prefix}_HDRM_2", 0.025, 0.04, (sign * 1.30, 0, 0.15 - 0.50), MAT_BOOM,
            rot=(math.pi/2, 0, 0), vertices=12, parent=wing_root)

build_solar_wing("PORT", -1)
build_solar_wing("STARBOARD", 1)

# ==============================================================================
# 5. ADCS REACTION WHEEL CLUSTER (Tetrahedral Space Frame on +X Wall)
# ==============================================================================
# Mounted on +X equipment wall at x = +0.62 m (clearly visible from camera orbit)
# RW_2 is the fault wheel, RW_4 is the active spare
rw_configs = [
    ("RW_1", (0.62, 0.24, 0.38), (0, math.pi / 2, 0)),
    ("RW_2", (0.62, -0.22, 0.38), (math.pi / 2, 0, 0)),
    ("RW_3", (0.62, 0.24, -0.38), (0, 0, math.pi / 2)),
    ("RW_4", (0.62, -0.22, -0.38), (math.pi / 4, math.pi / 4, 0)),
]

for name, loc, rot in rw_configs:
    # Stator motor housing with heat sink ring
    add_cyl(f"{name}_HOUSING", 0.16, 0.08, (loc[0] - 0.01, loc[1], loc[2]), MAT_CARBON, rot=rot, vertices=24)
    add_cyl(f"{name}_FIN", 0.17, 0.015, (loc[0] + 0.01, loc[1], loc[2]), MAT_BOOM, rot=rot, vertices=24)
    # Radial cooling fins around each housing (8 spokes)
    for fi in range(8):
        f_ang = math.radians(fi * 45)
        add_box(f"{name}_FIN_SPOKE_{fi+1}", (0.02, 0.05, 0.008),
                (loc[0] + 0.035, loc[1] + math.cos(f_ang) * 0.15, loc[2] + math.sin(f_ang) * 0.15),
                MAT_BOOM, rot=rot)
    # Rotating flywheel rotor (name matches contract for live RPM rotation)
    add_cyl(name, 0.14, 0.04, (loc[0] + 0.04, loc[1], loc[2]), MAT_MLI_SILVER, rot=rot, vertices=24)
    # Flywheel central hub cap with 6-shaft bolt circle
    add_cyl(f"{name}_HUB", 0.05, 0.048, (loc[0] + 0.045, loc[1], loc[2]), MAT_CARBON, rot=rot, vertices=16)
    for bi in range(6):
        b_ang = math.radians(bi * 60)
        add_cyl(f"{name}_HUB_BOLT_{bi+1}", 0.006, 0.012,
                (loc[0] + 0.045, loc[1] + math.cos(b_ang) * 0.035, loc[2] + math.sin(b_ang) * 0.035),
                MAT_BOOM, rot=rot, vertices=6)
    # Micro-D telemetry/service connector on each housing
    add_box(f"{name}_CONNECTOR", (0.03, 0.04, 0.025),
            (loc[0] - 0.03, loc[1] - 0.14, loc[2] + 0.06), MAT_GOLD_PLATE)
    # Vibration isolation damper mounts (3 per wheel, silicon elastomer pucks)
    for di in range(3):
        d_ang = math.radians(90 + di * 120)
        add_cyl(f"{name}_ISOLATOR_{di+1}", 0.014, 0.012,
                (loc[0] - 0.045, loc[1] + math.cos(d_ang) * 0.10, loc[2] + math.sin(d_ang) * 0.10),
                MAT_ELASTOMER, vertices=10)

# Tetrahedral structural truss frame connecting the 4 wheels
add_cyl("RW_TRUSS_1", 0.012, 0.46, (0.62, 0.01, 0.38), MAT_BOOM, rot=(math.pi / 2, 0, 0), vertices=8)
add_cyl("RW_TRUSS_2", 0.012, 0.46, (0.62, 0.01, -0.38), MAT_BOOM, rot=(math.pi / 2, 0, 0), vertices=8)
add_cyl("RW_TRUSS_3", 0.012, 0.76, (0.62, 0.24, 0), MAT_BOOM, rot=(0, 0, 0), vertices=8)
add_cyl("RW_TRUSS_4", 0.012, 0.76, (0.62, -0.22, 0), MAT_BOOM, rot=(0, 0, 0), vertices=8)
add_cyl("RW_TRUSS_5", 0.012, 0.88, (0.62, 0.01, 0), MAT_BOOM, rot=(0, math.radians(31), math.radians(58)), vertices=8)
add_cyl("RW_TRUSS_6", 0.012, 0.88, (0.62, 0.01, 0), MAT_BOOM, rot=(0, -math.radians(31), math.radians(58)), vertices=8)

# ==============================================================================
# 6. S-BAND HIGH-GAIN ANTENNA DISH (Zenith Deck +Z)
# ==============================================================================
# 2-axis gimbal steering mechanism at base
add_box("DISH_GIMBAL", (0.18, 0.18, 0.10), (0, 0.18, 0.95), MAT_CARBON)
add_cyl("DISH_GIMBAL_AZ_DRIVE", 0.045, 0.08, (0, 0.18, 0.99), MAT_BOOM, vertices=16)

# Parabolic antenna reflector: 0.80 m aperture shallow cone in metallic dish mesh
add_cone("DISH", 0.40, 0.14, (0, 0.18, 1.06), MAT_DISH, radius2=0.06, rot=(0, 0, 0), vertices=32)
add_cyl("DISH_RIM", 0.405, 0.01, (0, 0.18, 1.13), MAT_BOOM, vertices=32)

# Radial back-rib structural lattice reinforcing the reflector's rear surface
for ri in range(8):
    rib_ang = math.radians(ri * 45)
    add_box(f"DISH_RIB_{ri+1}", (0.34, 0.012, 0.012),
            (math.cos(rib_ang) * 0.20, 0.18 + math.sin(rib_ang) * 0.20, 0.995),
            MAT_BOOM, rot=(0, 0, rib_ang))
# Circumferential back stiffener hoop rings
add_torus("DISH_HOOP_1", 0.18, 0.006, (0, 0.18, 0.99), MAT_BOOM, major_segments=32)
add_torus("DISH_HOOP_2", 0.31, 0.006, (0, 0.18, 0.975), MAT_BOOM, major_segments=32)
# Central rear hub boss
add_cyl("DISH_HUB", 0.05, 0.05, (0, 0.18, 0.985), MAT_CARBON, vertices=16)

# Central RF waveguide feed strut & horn at focus
add_cyl("DISH_FEED_STRUT", 0.018, 0.28, (0, 0.18, 1.20), MAT_BOOM, vertices=12)
add_cone("DISH_FEED_HORN", 0.045, 0.07, (0, 0.18, 1.35), MAT_CARBON, vertices=16)
add_cyl("DISH_SUBREFLECTOR", 0.05, 0.015, (0, 0.18, 1.39), MAT_WHITE, vertices=16)
add_cyl("DISH_WAVEGUIDE", 0.012, 0.22, (0, 0.18, 0.88), MAT_GOLD_PLATE, vertices=8)

# RF coax cable run from transmitter (bus top deck) to dish feed along the strut
pts_count = 5
for ci in range(pts_count):
    cz = 0.95 + ci * 0.09
    cable_sag = 0.03 * math.sin(math.pi * ci / (pts_count - 1))
    add_cyl(f"DISH_RF_CABLE_{ci+1}", 0.006, 0.095,
            (0.055, 0.18 + cable_sag, cz - 0.04), MAT_COPPER,
            rot=(0.35, 0, 0.05), vertices=6)

# 3-leg tubular chrome tripod support to focal point
for angle_deg in (0, 120, 240):
    rad = math.radians(angle_deg)
    sx = math.cos(rad) * 0.18
    sy = math.sin(rad) * 0.18 + 0.18
    add_cyl(f"DISH_TRIPOD_{angle_deg}", 0.008, 0.34, (sx * 0.5, sy, 1.22), MAT_BOOM,
            rot=(0, -math.radians(angle_deg) * 0.35, math.radians(angle_deg)), vertices=6)
    # Tripod foot flange plates bolted to the reflector rim
    add_box(f"DISH_TRIPOD_FOOT_{angle_deg}", (0.03, 0.03, 0.008),
            (sx, sy, 1.115), MAT_CARBON, rot=(0, 0, math.radians(angle_deg)))

# ==============================================================================
# 7. EARTH-OBSERVATION OPTICAL PAYLOAD (Nadir Deck -Z, Facing Earth)
# ==============================================================================
# High-resolution telescope pointing along -Z toward Earth
add_cyl("PAYLOAD_CAMERA", 0.24, 0.35, (0, -0.12, -1.05), MAT_CARBON, vertices=24)
add_cone("PAYLOAD_BAFFLE", 0.24, 0.18, (0, -0.12, -1.25), MAT_CARBON, radius2=0.17, rot=(0, 0, 0), vertices=24)
add_cyl("PAYLOAD_LENS", 0.16, 0.02, (0, -0.12, -1.35), MAT_LENS, vertices=24)

# Telescope 4-vane entrance spider mount supporting secondary mirror
for si, rot_z in enumerate((0, math.pi/2, math.pi, 3*math.pi/2)):
    add_box(f"PAYLOAD_SPIDER_{si+1}", (0.006, 0.16, 0.015), (0, -0.12, -1.33), MAT_BOOM, rot=(0, 0, rot_z))
add_cyl("PAYLOAD_SECONDARY_HUB", 0.04, 0.02, (0, -0.12, -1.33), MAT_CARBON, vertices=16)

# Focal plane sensor electronics & thermal radiator
add_box("PAYLOAD_ELECTRONICS", (0.28, 0.28, 0.08), (0, -0.12, -0.93), MAT_CARBON)

# ==============================================================================
# 8. STAR TRACKERS & ATTITUDE SENSORS (Nadir Deck -Z)
# ==============================================================================
# Rigid optical bench mounting plate
add_box("OPTICAL_BENCH", (0.75, 0.30, 0.03), (0, 0.28, -0.92), MAT_CARBON)

# Dual star trackers (ST_1 & ST_2) with 2-stage light-rejection hoods
st_configs = [
    ("ST_1", 0.28, 0.28, 0.35),
    ("ST_2", -0.28, 0.28, -0.35),
]
for name, x, y, tilt in st_configs:
    rot = (tilt, 0, 0)
    add_cyl(f"{name}_HOOD", 0.11, 0.26, (x, y, -1.02), MAT_CARBON, rot=rot, vertices=20)
    # Stepped internal baffle vanes: 3 knife-edge light traps down the hood throat
    for vi in range(3):
        v_off = 0.05 + vi * 0.055
        add_cyl(f"{name}_BAFFLE_VANE_{vi+1}", 0.105 - vi * 0.012, 0.012,
                (x, y + math.sin(tilt) * v_off, -1.02 - math.cos(tilt) * v_off),
                MAT_THERMAL_BLACK, rot=rot, vertices=20)
    # Stepped internal baffle ring
    add_cyl(f"{name}_BAFFLE_RING", 0.09, 0.03, (x, y + math.sin(tilt) * 0.07, -1.02 - math.cos(tilt) * 0.07), MAT_CARBON, rot=rot, vertices=16)
    # Front objective aperture lens with retaining retainer ring
    add_cyl(f"{name}_LENS", 0.08, 0.02, (x, y + math.sin(tilt) * 0.13, -1.02 - math.cos(tilt) * 0.13), MAT_LENS, rot=rot, vertices=20)
    add_cyl(f"{name}_RETAINER", 0.088, 0.012, (x, y + math.sin(tilt) * 0.145, -1.02 - math.cos(tilt) * 0.145), MAT_BOOM, rot=rot, vertices=20)
    # Base mounting flange with bolt circle (4x M4 fasteners)
    add_cyl(f"{name}_MOUNT_FLANGE", 0.13, 0.02, (x, y - 0.01, -0.915), MAT_CARBON, vertices=20)
    for bi in range(4):
        b_ang = math.radians(45 + bi * 90)
        add_cyl(f"{name}_FLANGE_BOLT_{bi+1}", 0.009, 0.018,
                (x + math.cos(b_ang) * 0.115, y - 0.01 + math.sin(b_ang) * 0.115, -0.912),
                MAT_BOOM, vertices=6)
    # Copper thermal cooling braid connecting detector to bus
    add_cyl(f"{name}_THERMAL_STRAP", 0.008, 0.18, (x, y - 0.08, -0.96), MAT_COPPER, vertices=8)

# Inertial Measurement Unit (IMU) on the optical bench — fiber-optic gyro block
add_box("IMU_UNIT", (0.16, 0.16, 0.10), (0, 0.28, -0.895), MAT_CARBON)
add_box("IMU_CONNECTOR", (0.05, 0.03, 0.03), (0, 0.38, -0.895), MAT_GOLD_PLATE)

# ==============================================================================
# 9. PROPULSION & COLD-GAS RCS SUBSYSTEM
# ==============================================================================
# Pressurized COPV propellant storage vessel with equatorial wrap band
add_sphere("PROPULSION_TANK", 0.28, (0, -0.25, -0.15), MAT_MLI_SILVER, segments=20, ring_count=20)
add_torus("PROP_TANK_WRAP", 0.28, 0.008, (0, -0.25, -0.15), MAT_CARBON, major_segments=32)
add_cyl("PROP_TANK_BOSS", 0.05, 0.04, (0, -0.25, 0.13), MAT_BOOM, vertices=16)
add_cyl("PROP_TANK_BOSS_FILL", 0.03, 0.03, (0, -0.25, -0.43), MAT_BOOM, vertices=12)

# Fill/vent valve service port on the -Z deck with protective dust cap
add_cyl("PROP_FILL_VALVE", 0.025, 0.03, (0.30, -0.45, -0.925), MAT_GOLD_PLATE, vertices=12)
add_cyl("PROP_FILL_CAP", 0.032, 0.015, (0.30, -0.45, -0.95), MAT_BOOM, vertices=12)

# High-pressure regulator and latch valve manifold block
add_box("PROP_REGULATOR", (0.12, 0.10, 0.10), (0.35, -0.35, -0.20), MAT_CARBON)
for li in range(3):
    add_cyl(f"PROP_LINE_{li+1}", 0.008, 0.40, (0.15 + li * 0.08, -0.40, -0.30), MAT_BOOM,
            rot=(math.radians(30), 0, math.radians(45)), vertices=6)
# Swage-lock tube fittings at each propellant line junction
for li in range(3):
    add_cyl(f"PROP_FITTING_{li+1}", 0.012, 0.02,
            (0.15 + li * 0.08 + 0.20, -0.40 - 0.115, -0.30 - 0.115), MAT_GOLD_PLATE, vertices=8)

# 4x RCS attitude control thruster clusters at lower bus corners
rcs_corners = [
    (-0.52, -0.52, -0.82),
    (0.52, -0.52, -0.82),
    (-0.52, 0.52, -0.82),
    (0.52, 0.52, -0.82),
]
for i, pos in enumerate(rcs_corners, start=1):
    # Cluster mounting block
    add_box(f"THRUSTER_BLOCK_{i}", (0.09, 0.09, 0.06), pos, MAT_CARBON)
    # 2 micro-nozzles per cluster pointing in pitch & roll axes
    add_cone(f"THRUSTER_{i}", 0.045, 0.10, (pos[0], pos[1], pos[2] - 0.06), MAT_NOZZLE, rot=(math.pi, 0, 0), vertices=16)
    add_cone(f"THRUSTER_{i}_LAT", 0.04, 0.08, (pos[0], pos[1] - 0.05, pos[2]), MAT_NOZZLE, rot=(-math.pi/2, 0, 0), vertices=16)

# Deployable Magnetometer Boom extending along -Z with hinge & damper
add_cyl("BOOM_MAG_HINGE", 0.02, 0.05, (0.50, -0.42, -0.925), MAT_CARBON, vertices=12)
add_cyl("BOOM_MAG", 0.015, 0.90, (0.50, -0.42, -1.38), MAT_BOOM, vertices=12)
add_box("BOOM_MAG_TIP", (0.06, 0.06, 0.08), (0.50, -0.42, -1.84), MAT_CARBON)
add_cyl("BOOM_MAG_SENSOR", 0.022, 0.05, (0.50, -0.42, -1.89), MAT_BOOM, vertices=12)
# Boom release actuator pin-puller at the stowage point
add_cyl("BOOM_MAG_ACTUATOR", 0.018, 0.04, (0.50, -0.42, -0.945), MAT_GOLD_PLATE, vertices=10)
# Boom heater cable spiraling along the mast
for hc in range(6):
    hz = -1.00 - hc * 0.14
    add_torus(f"BOOM_HEATER_CABLE_{hc+1}", 0.018, 0.0022, (0.50, -0.42, hz), MAT_COPPER,
             rot=(math.radians(hc * 30), 0, 0), major_segments=12, minor_segments=4)

# 3-Axis Magnetorquer rods with copper coil windings
add_cyl("TORQUER_X", 0.02, 0.85, (0, -0.50, 0.55), MAT_COPPER, rot=(0, math.pi / 2, 0), vertices=12)
add_cyl("TORQUER_Y", 0.02, 0.85, (-0.50, 0, 0.55), MAT_COPPER, rot=(math.pi / 2, 0, 0), vertices=12)
add_cyl("TORQUER_Z", 0.02, 1.10, (0.50, 0.45, 0), MAT_COPPER, rot=(0, 0, 0), vertices=12)

# ==============================================================================
# 10. COMMUNICATIONS, SENSORS & STATUS BEACONS
# ==============================================================================
# Dual GPS/Galileo navigation patch antennas on top deck (+Z) with MCX RF connectors
add_box("GPS_1", (0.11, 0.11, 0.025), (-0.22, 0.32, 0.92), MAT_WHITE)
add_cyl("GPS_1_FLANGE", 0.07, 0.005, (-0.22, 0.32, 0.91), MAT_BOOM, vertices=16)
add_cyl("GPS_1_RF_CONN", 0.012, 0.03, (-0.30, 0.32, 0.925), MAT_GOLD_PLATE, vertices=8)
add_cyl("GPS_1_RF_CABLE", 0.005, 0.20, (-0.36, 0.40, 0.895), MAT_COPPER, rot=(0, 0, math.radians(40)), vertices=6)
add_box("GPS_2", (0.11, 0.11, 0.025), (0.22, 0.32, 0.92), MAT_WHITE)
add_cyl("GPS_2_FLANGE", 0.07, 0.005, (0.22, 0.32, 0.91), MAT_BOOM, vertices=16)
add_cyl("GPS_2_RF_CONN", 0.012, 0.03, (0.14, 0.32, 0.925), MAT_GOLD_PLATE, vertices=8)
add_cyl("GPS_2_RF_CABLE", 0.005, 0.20, (0.08, 0.40, 0.895), MAT_COPPER, rot=(0, 0, math.radians(-40)), vertices=6)

# Dual deployable Low-Gain Omnidirectional Antennas (LGA) with helix loading coils
add_cyl("ANTENNA_OMNI_1", 0.008, 0.32, (-0.52, 0.48, 1.06), MAT_BOOM, vertices=8)
add_cyl("ANTENNA_OMNI_1_BASE", 0.02, 0.03, (-0.52, 0.48, 0.92), MAT_CARBON, vertices=12)
add_sphere("ANTENNA_OMNI_1_TIP", 0.012, (-0.52, 0.48, 1.22), MAT_BOOM, segments=10, ring_count=8)
add_cyl("ANTENNA_OMNI_2", 0.008, 0.32, (0.52, -0.48, 1.06), MAT_BOOM, vertices=8)
add_cyl("ANTENNA_OMNI_2_BASE", 0.02, 0.03, (0.52, -0.48, 0.92), MAT_CARBON, vertices=12)
add_sphere("ANTENNA_OMNI_2_TIP", 0.012, (0.52, -0.48, 1.22), MAT_BOOM, segments=10, ring_count=8)

# UHF deployable antenna: coiled tape measure stored in canister (Surrey-style)
add_cyl("UHF_CANNISTER", 0.06, 0.09, (-0.52, -0.48, 0.93), MAT_CARBON, vertices=20)
add_box("UHF_CANNISTER_LID", (0.13, 0.13, 0.012), (-0.52, -0.48, 0.98), MAT_CARBON)

# Status Beacon LED (blinks at 1 Hz on carrier-lock loss) with retainer collar
add_sphere("LED_BEACON", 0.025, (0.12, 0.10, 0.98), MAT_BEACON, segments=16, ring_count=12)
add_torus("LED_BEACON_COLLAR", 0.032, 0.005, (0.12, 0.10, 0.965), MAT_CARBON, major_segments=16)

# ==============================================================================
# 11. NODE NAMING CONTRACT GATE + GLTF EXPORT
# ==============================================================================
# The names below are load-bearing: SatelliteModelGLTF.tsx resolves live
# telemetry parts, kinematic pivots and fault shaders by exact object name, so a
# silent rename here exports a GLB whose meshes quietly stop being wired up.
# K7-21: the contract was documented in the header comment and never checked.
#
# Each entry is (contract label, accepted object names). ANY ONE accepted name
# satisfies that label, which mirrors the consumer's own alias tolerance - e.g.
# SatelliteModelGLTF.tsx matches a star-tracker lens with /ST_1_LENS/i OR the
# bare ST_1, so either satisfies "ST_1_LENS".
NODE_NAMING_CONTRACT = (
    ("BUS",                   ("BUS",)),
    ("BUS_RAIL_*",            ("BUS_RAIL_-1_-1", "BUS_RAIL_-1_1",
                                "BUS_RAIL_1_-1", "BUS_RAIL_1_1")),
    ("RADIATOR",              ("RADIATOR",)),
    ("RADIATOR_TRIM",         ("RADIATOR_TRIM",)),
    ("RADIATOR_LOUVER_*",     ("RADIATOR_LOUVER_1", "RADIATOR_LOUVER_2",
                                "RADIATOR_LOUVER_3", "RADIATOR_LOUVER_4")),
    ("SOLAR_ARRAY_PORT",      ("SOLAR_ARRAY_PORT",)),
    ("SOLAR_ARRAY_STARBOARD", ("SOLAR_ARRAY_STARBOARD",)),
    ("PANEL_PORT_1..3",       ("PANEL_PORT_1", "PANEL_PORT_2", "PANEL_PORT_3")),
    ("PANEL_STARBOARD_1..3",  ("PANEL_STARBOARD_1", "PANEL_STARBOARD_2",
                                "PANEL_STARBOARD_3")),
    ("PANEL_*_BACK_*",        ("PANEL_PORT_BACK_1", "PANEL_PORT_BACK_2",
                                "PANEL_PORT_BACK_3", "PANEL_STARBOARD_BACK_1",
                                "PANEL_STARBOARD_BACK_2", "PANEL_STARBOARD_BACK_3")),
    ("PANEL_*_HINGE_*",       ("PANEL_PORT_HINGE_1", "PANEL_PORT_HINGE_2",
                                "PANEL_STARBOARD_HINGE_1", "PANEL_STARBOARD_HINGE_2")),
    ("RW_1..RW_4",            ("RW_1", "RW_2", "RW_3", "RW_4")),
    ("RW_*_HOUSING",          ("RW_1_HOUSING", "RW_2_HOUSING",
                                "RW_3_HOUSING", "RW_4_HOUSING")),
    ("RW_TRUSS_*",            ("RW_TRUSS_1", "RW_TRUSS_2", "RW_TRUSS_3",
                                "RW_TRUSS_4", "RW_TRUSS_5", "RW_TRUSS_6")),
    ("ST_1_LENS",             ("ST_1_LENS", "ST_1")),
    ("ST_2_LENS",             ("ST_2_LENS", "ST_2")),
    ("PAYLOAD_CAMERA",        ("PAYLOAD_CAMERA",)),
    ("PAYLOAD_BAFFLE",        ("PAYLOAD_BAFFLE",)),
    ("PAYLOAD_LENS",          ("PAYLOAD_LENS",)),
    ("PAYLOAD_SPIDER_*",      ("PAYLOAD_SPIDER_1", "PAYLOAD_SPIDER_2",
                                "PAYLOAD_SPIDER_3", "PAYLOAD_SPIDER_4")),
    ("DISH",                  ("DISH",)),
    ("DISH_FEED_STRUT",       ("DISH_FEED_STRUT",)),
    ("DISH_FEED_HORN",        ("DISH_FEED_HORN",)),
    ("DISH_GIMBAL",           ("DISH_GIMBAL",)),
    ("DISH_TRIPOD_*",         ("DISH_TRIPOD_0", "DISH_TRIPOD_120", "DISH_TRIPOD_240")),
    ("THRUSTER_1..4",         ("THRUSTER_1", "THRUSTER_2", "THRUSTER_3", "THRUSTER_4")),
    ("BOOM_MAG",              ("BOOM_MAG",)),
    ("BOOM_MAG_TIP",          ("BOOM_MAG_TIP",)),
    ("TORQUER_X/Y/Z",         ("TORQUER_X", "TORQUER_Y", "TORQUER_Z")),
    ("GPS_1",                 ("GPS_1",)),
    ("GPS_2",                 ("GPS_2",)),
    ("ANTENNA_OMNI_1",        ("ANTENNA_OMNI_1",)),
    ("ANTENNA_OMNI_2",        ("ANTENNA_OMNI_2",)),
    ("LED_BEACON",            ("LED_BEACON",)),
)


def assert_node_naming_contract():
    """Fail the build when a contract node has no object, naming every miss.

    Runs after the geometry is built and before the glTF export, so a
    contract-breaking rename fails loudly here instead of shipping a GLB whose
    node names no longer resolve in SatelliteModelGLTF.tsx.
    """
    missing = []
    for label, accepted in NODE_NAMING_CONTRACT:
        if not any(bpy.data.objects.get(name) is not None for name in accepted):
            missing.append(label + " (none of: " + ", ".join(accepted) + ")")
    if missing:
        raise RuntimeError(
            "[orbitdeck] Node Naming Contract violated: %d of %d contract entries have "
            "no object in the build -> %s"
            % (len(missing), len(NODE_NAMING_CONTRACT), "; ".join(missing))
        )
    return len(NODE_NAMING_CONTRACT)


assert_node_naming_contract()

bpy.ops.object.select_all(action='SELECT')
os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT_PATH,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_materials='EXPORT',
)

poly_count = 0
tri_count = 0
for obj in bpy.data.objects:
    if obj.type != 'MESH':
        continue
    obj.data.calc_loop_triangles()
    poly_count += len(obj.data.polygons)
    tri_count += len(obj.data.loop_triangles)
print(
    f"[orbitdeck] exported {OUT_PATH} - {len(bpy.data.objects)} objects, "
    f"{poly_count} polygons, {tri_count} triangles"
)
