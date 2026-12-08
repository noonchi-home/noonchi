"""Rebuild the dashboard resident from assets/resident/resident.blend.

blender -b assets/resident/resident.blend --python assets/resident/build.py -- --out ui/public/models/resident.glb [--work <dir>] [--size 2048] [--samples 48]

The rig, bone names, skin weights, clips, scale and facing stay as they are in the source file. This script changes
what the person looks like so it matches the person in the video-mode footage (black bowl cut with a fringe,
navy short-sleeved tee, black wide trousers, bare feet) and bakes the surface detail the dashboard shows up close:
skin tone variation and pores, iris and lashes, hair strands, knit and twill.

Colour and normal maps are baked in Cycles from procedural materials. Eye and hair highlights are not baked:
the eyes export with a clear coat and the hair with anisotropy, so three.js shades them as the camera or person moves.
"""

import argparse
import math
import random
import sys
import tempfile
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bake_tools import Graph, bake_maps, export_material, image_from, material, triangulate  # noqa: E402

RIG = "Resident Rig"
MESH = "Resident Mesh"
FACE = "Face, cranium and neck"
SWEATER = "Crew-neck sweater"
HEAD_SCALE = 2.6  # the head gets this much more texture per metre than the body


def parse() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="resident/build")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--work", type=Path)
    p.add_argument("--size", type=int, default=2048)
    p.add_argument("--samples", type=int, default=48)
    p.add_argument("--blend", type=Path, help="also save the rebuilt scene here")
    return p.parse_args(argv)


def smooth(edge0: float, edge1: float, x: float) -> float:
    t = min(1.0, max(0.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)


def obj(name: str) -> bpy.types.Object:
    return bpy.data.objects[name]


def remove(*names: str) -> None:
    for name in names:
        ob = bpy.data.objects.get(name)
        if ob:
            bpy.data.objects.remove(ob, do_unlink=True)


def bone_points(rig, *names: str) -> list[Vector]:
    """World positions along a bone chain: the head of each bone, then the last tail."""
    bones = [rig.data.bones[n] for n in names]
    return [rig.matrix_world @ b.head_local for b in bones] + [rig.matrix_world @ bones[-1].tail_local]


def nearest_on_chain(p: Vector, chain: list[Vector]) -> tuple[Vector, float]:
    """Closest point on a polyline and how far along it (0 at the start, 1 per segment)."""
    best = (chain[0], 0.0, float("inf"))
    for i in range(len(chain) - 1):
        a, b = chain[i], chain[i + 1]
        ab = b - a
        t = min(1.0, max(0.0, (p - a).dot(ab) / ab.length_squared))
        q = a + ab * t
        d = (p - q).length
        if d < best[2]:
            best = (q, i + t, d)
    return best[0], best[1]


def group_weight(ob, vertex, names: tuple[str, ...]) -> float:
    index = {ob.vertex_groups[n].index for n in names if n in ob.vertex_groups}
    return sum(g.weight for g in vertex.groups if g.group in index)


def set_material(ob, mat) -> None:
    ob.data.materials.clear()
    ob.data.materials.append(mat)


def new_object(name: str, verts, faces, rig, bone: str, mat, uvs=None) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = True
    if uvs is not None:
        layer = mesh.uv_layers.new(name="UVMap")
        for poly in mesh.polygons:
            for li, vi in zip(poly.loop_indices, poly.vertices):
                layer.data[li].uv = uvs[vi] if not callable(uvs) else uvs(poly.index, vi)
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = rig
    ob.vertex_groups.new(name=bone).add(range(len(verts)), 1.0, "REPLACE")
    ob.modifiers.new("Armature", "ARMATURE").object = rig
    mesh.materials.append(mat)
    return ob


# --- clothes and body ---------------------------------------------------------------------------------

# Along the arm: 0 at the shoulder, 1 at the elbow, 2 at the wrist. The source sweater is one piece with the
# body down to the elbow, so the sleeve can only end where the arm is a tube of its own: just below the elbow.
SLEEVE_END = 1.12
TEE = (0.014, 0.02, 0.05)  # navy, linear


def short_sleeve(bm, chain: list[Vector], sign: int, skin_slot: int) -> None:
    """Cut one sleeve of the sweater across the upper arm and turn everything below the cut into a bare arm.

    The sweater is one closed surface, so the cut is made as a real edge ring: the sleeve keeps the ring and
    flares a little toward it, the arm below gets its own copy of the ring and is slimmed to arm size, and a
    shallow cone closes the sleeve mouth so nothing shows through between cloth and arm."""
    bone = int(SLEEVE_END)
    axis = chain[bone + 1] - chain[bone]
    along = axis.normalized()
    at = chain[bone] + axis * (SLEEVE_END - bone)
    near = [f for f in bm.faces if all(v.co.x * sign > 0 and (v.co - at).length < 0.14 for v in f.verts)]
    geom = list({*near, *(e for f in near for e in f.edges), *(v for f in near for v in f.verts)})
    made = bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-6, plane_co=at, plane_no=along)["geom_cut"]
    links: dict = {}
    for e in made:
        if isinstance(e, bmesh.types.BMEdge):
            for v in e.verts:
                links.setdefault(v, []).append(e)
    # the plane also nicks the side of the torso: the sleeve's ring is the piece that reaches furthest out
    start = max(links, key=lambda v: v.co.x * sign)
    ring, seen, stack = set(), {start}, [start]
    while stack:
        for e in links[stack.pop()]:
            ring.add(e)
            for v in e.verts:
                if v not in seen:
                    seen.add(v)
                    stack.append(v)
    if any(sum(e in ring for e in links[v]) != 2 for v in seen):
        raise RuntimeError("the sleeve cut is not a closed ring: move SLEEVE_END down the arm")

    lower = {f for e in ring for f in e.link_faces if (f.calc_center_median() - at).dot(along) > 0}
    stack = list(lower)
    while stack:
        for e in stack.pop().edges:
            if e in ring:
                continue
            for f in e.link_faces:
                if f not in lower:
                    lower.add(f)
                    stack.append(f)
    if len(lower) > len(bm.faces) // 3:
        raise RuntimeError("the sleeve cut does not separate the arm from the body")

    twin = {v: bm.verts.new(v.co, v) for v in seen}
    for f in [f for f in lower if any(v in twin for v in f.verts)]:
        lower.add(bm.faces.new([twin.get(v, v) for v in f.verts], f))
        lower.discard(f)
        bm.faces.remove(f)
    for e in [e for e in bm.edges if not e.link_faces]:
        bm.edges.remove(e)

    arm = {v for f in lower for v in f.verts}
    for v in bm.verts:
        if v.co.x * sign <= 0:
            continue
        q, t = nearest_on_chain(v.co, chain)
        if v in arm:
            v.co = q + (v.co - q) * (0.78 - 0.16 * smooth(1.0, 2.0, t))  # narrows from the elbow to the wrist
        elif t <= SLEEVE_END + 0.01:
            flare = 0.06 * smooth(SLEEVE_END - 0.3, SLEEVE_END, t) * smooth(0.085, 0.064, (v.co - q).length)
            v.co = q + (v.co - q) * (1 + flare)
    for f in lower:
        f.material_index = skin_slot
    centre = bm.verts.new(at - along * 0.03, start)
    for e in ring:
        e.smooth = False  # a crisp hem
        f = bm.faces.new((*e.verts, centre))
        f.normal_update()
        if f.normal.dot(along) < 0:
            f.normal_flip()
        f.smooth = True


def tee_from_sweater(rig, tee, skin) -> None:
    """The long-sleeved sweater becomes a short-sleeved tee over bare arms."""
    ob = obj(SWEATER)
    ob.data.materials.clear()
    ob.data.materials.append(tee)
    ob.data.materials.append(skin)
    inv = ob.matrix_world.inverted()
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    for side, sign in (("L", 1), ("R", -1)):
        chain = [inv @ p for p in bone_points(rig, f"UpperArm.{side}", f"Forearm.{side}", f"Hand.{side}")]
        short_sleeve(bm, chain, sign, 1)
    bm.to_mesh(ob.data)
    bm.free()
    for side in "LR":
        cuff = obj(f"Rib-knit cuff.{side}")  # now the wrist
        set_material(cuff, skin)
        chain = bone_points(rig, f"Forearm.{side}", f"Hand.{side}")
        for v in cuff.data.vertices:
            p = cuff.matrix_world @ v.co
            q, _ = nearest_on_chain(p, chain)
            v.co = cuff.matrix_world.inverted() @ (q + (p - q) * 0.66)
    set_material(obj("Sweater · crew neckline"), tee)
    set_material(obj("Sweater · waistband"), tee)


def wide_trousers(rig, cloth) -> None:
    ob = obj("Trousers")
    set_material(ob, cloth)
    chains = {side: bone_points(rig, f"Thigh.{side}", f"Shin.{side}") for side in "LR"}
    for v in ob.data.vertices:
        p = ob.matrix_world @ v.co
        if p.z > 0.84:
            continue
        q, _ = nearest_on_chain(p, chains["L" if p.x > 0 else "R"])
        widen = 1 + 0.2 * smooth(0.84, 0.6, p.z) + 0.1 * smooth(0.5, 0.15, p.z)
        d = p - q
        # Above the knee only the back half widens (the model faces -Y), and the front of the mid thigh is drawn in
        # by up to 8 mm. Rising from the dining chair, the thigh passes 3 mm from the table edge: the recorded motion
        # was fitted to the earlier, decimated export, whose surface sat that much inside this full mesh.
        back = smooth(-0.005, 0.03, d.y)
        below_knee = smooth(0.58, 0.42, p.z)
        scale = 1 + (widen - 1) * (back + (1 - back) * below_knee)
        scale -= 0.14 * smooth(0.0, -0.03, d.y) * smooth(0.58, 0.64, p.z) * smooth(0.84, 0.78, p.z)
        p = q + Vector((d.x * scale, d.y * scale, d.z))
        p.z -= 0.05 * smooth(0.32, 0.1, p.z)  # the hem falls over the ankle
        v.co = ob.matrix_world.inverted() @ p


def bare_feet(skin) -> None:
    remove("Slipper outsole.L", "Slipper outsole.R")
    for side in "LR":
        foot = obj(f"Slipper upper.{side}")
        set_material(foot, skin)
        cx = sum((foot.matrix_world @ v.co).x for v in foot.data.vertices) / len(foot.data.vertices)
        for v in foot.data.vertices:
            p = foot.matrix_world @ v.co
            p.x = cx + (p.x - cx) * 0.84
            p.z = max(0.001, p.z - 0.013)
            v.co = foot.matrix_world.inverted() @ p
        set_material(obj(f"Sock.{side}"), skin)


def chest_print(rig, white) -> None:
    """White lettering across the chest, where the tee in the footage has its wordmark."""
    curve = bpy.data.curves.new("Chest print", "FONT")
    curve.body = "NOONCHI"
    curve.align_x = "CENTER"
    curve.size = 0.034
    curve.space_character = 1.08
    text = bpy.data.objects.new("Chest print", curve)
    bpy.context.scene.collection.objects.link(text)
    text.rotation_euler = (math.radians(90), 0, 0)
    text.location = (0, -0.3, 1.265)
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(text.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    world = text.matrix_world.copy()
    bpy.data.objects.remove(text, do_unlink=True)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True)
    sweater = obj(SWEATER)
    tree = BVHTree.FromObject(sweater, bpy.context.evaluated_depsgraph_get())
    inv = sweater.matrix_world.inverted()
    verts = []
    for v in bm.verts:
        p = world @ v.co
        hit = tree.ray_cast(inv @ Vector((p.x, -0.4, p.z)), inv.to_3x3() @ Vector((0, 1, 0)))[0]
        verts.append((sweater.matrix_world @ hit) + Vector((0, -0.0007, 0)) if hit else Vector((p.x, -0.1, p.z)))
    faces = []
    for f in bm.faces:
        order = [v.index for v in f.verts]
        a, b, c = (verts[i] for i in order[:3])
        if (b - a).cross(c - a).y > 0:  # the print faces forward (-Y); facing the body, the dashboard would cull it
            order.reverse()
        faces.append(order)
    bm.free()
    ob = new_object("Chest print", verts, faces, rig, "Chest", white)
    transfer = ob.modifiers.new("Weights", "DATA_TRANSFER")
    transfer.object = sweater
    transfer.use_vert_data = True
    transfer.data_types_verts = {"VGROUP_WEIGHTS"}
    transfer.vert_mapping = "POLYINTERP_NEAREST"
    ob.vertex_groups.clear()
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.datalayout_transfer(modifier="Weights")
        bpy.ops.object.modifier_move_to_index(modifier="Weights", index=0)
        bpy.ops.object.modifier_apply(modifier="Weights")


# --- head ---------------------------------------------------------------------------------------------

HAIR_CENTER = Vector((0, 0.012, 1.598))
HAIR_RADII = Vector((0.0875, 0.1005, 0.112))


def hem_height(phi: float) -> float:
    """Where the hair ends. phi is the angle from the face (0) round to the back of the head (pi)."""
    a = abs(phi)
    fringe, side, back = 1.596, 1.557, 1.514
    return fringe + (side - fringe) * smooth(0.75, 1.25, a) + (back - side) * smooth(1.7, 2.5, a)


def bowl_hair(rig, mat) -> None:
    """A bowl cut: one shell from the crown to a hem that sits at the brows in front and lower behind.

    The fringe lies against the forehead instead of standing off it: the dashboard looks down at 45 degrees, and
    an overhanging fringe would hide the eyes. UV runs round the head in u and from crown to tip in v, so the
    strand textures follow the hair."""
    remove("Side-parted hair", "Hair sweep 01", "Hair sweep 02", "Hair sweep 03")
    face = obj(FACE)
    tree = BVHTree.FromObject(face, bpy.context.evaluated_depsgraph_get())
    inv = face.matrix_world.inverted()

    def forehead(x: float, z: float) -> float | None:
        hit = tree.ray_cast(inv @ Vector((x, -0.3, z)), inv.to_3x3() @ Vector((0, 1, 0)))[0]
        return (face.matrix_world @ hit).y if hit else None

    rng = random.Random(7)
    columns, rows = 192, 30
    waves = [(k, rng.uniform(0, 2 * math.pi), a) for k, a in ((5, 0.3), (9, 0.3), (17, 0.25), (31, 0.15))]
    fine = [(k, rng.uniform(0, 2 * math.pi), a) for k, a in ((47, 0.5), (83, 0.3), (131, 0.2))]
    verts, uvs = [], []
    for c in range(columns + 1):
        phi = -math.pi + 2 * math.pi * c / columns  # the seam is at the back
        lump = sum(a * math.sin(k * phi + p) for k, p, a in waves)  # locks of hair
        tip = sum(a * math.sin(k * phi + p) for k, p, a in fine)   # strand tips within a lock
        hem = hem_height(phi) + 0.0045 * lump + 0.0022 * tip
        end = math.acos(max(-1.0, min(1.0, (hem - HAIR_CENTER.z) / HAIR_RADII.z)))
        for r in range(rows + 1):
            s = r / rows
            theta = 0.02 + (end - 0.02) * s
            swell = 1 + 0.012 * lump * s + 0.003 * tip * s - 0.05 * smooth(0.8, 1.0, s)  # tips curl in
            ring = math.sin(theta) * swell
            p = Vector((HAIR_CENTER.x + HAIR_RADII.x * ring * math.sin(phi),
                        HAIR_CENTER.y - HAIR_RADII.y * ring * math.cos(phi),
                        HAIR_CENTER.z + HAIR_RADII.z * math.cos(theta)))
            lie = smooth(0.7, 1.0, s) * smooth(1.3, 0.9, abs(phi))
            skin = forehead(p.x, p.z) if lie > 0 else None
            if skin is not None and skin - 0.005 > p.y:
                p.y += (skin - 0.005 - p.y) * lie
            verts.append(p)
            uvs.append((c / columns * 4, 1 - s))
    faces = []
    for c in range(columns):
        for r in range(rows):
            a = c * (rows + 1) + r
            b = (c + 1) * (rows + 1) + r
            faces.append((a, a + 1, b + 1, b))
    new_object("Bowl-cut hair", verts, faces, rig, "Head", mat, uvs)


EYE_HALF = Vector((0.0125, 0, 0.0044))


def eyes(rig, eye_mat, lash_mat) -> None:
    """Almond eye surfaces that follow the face, an upper lash line and lashes. The old flat discs and the
    painted catchlights go: the highlight now comes from the coat on the eye material."""
    remove("Eye.L", "Eye.R", "Catchlight.L", "Catchlight.R")
    face = obj(FACE)
    tree = BVHTree.FromObject(face, bpy.context.evaluated_depsgraph_get())
    inv = face.matrix_world.inverted()

    def surface(x: float, z: float) -> float:
        hit = tree.ray_cast(inv @ Vector((x, -0.3, z)), inv.to_3x3() @ Vector((0, 1, 0)))[0]
        return (face.matrix_world @ hit).y if hit else -0.058

    for side, sx in (("L", 1), ("R", -1)):
        cx, cz = sx * 0.032, 1.572
        nu, nv = 28, 12
        verts, uvs, grid = [], [], {}
        for i in range(nu + 1):
            u = -1 + 2 * i / nu
            half = EYE_HALF.z * max(0.0, 1 - u * u) ** 0.6
            for j in range(nv + 1):
                v = -1 + 2 * j / nv
                x, z = cx + u * EYE_HALF.x, cz + v * half
                bulge = 0.0019 * (1 - u * u) * (1 - v * v * 0.6) + 0.0005
                grid[i, j] = len(verts)
                verts.append(Vector((x, surface(x, z) - bulge, z)))
                uvs.append(((sx * u + 1) / 2, (v * half / EYE_HALF.z + 1) / 2))
        faces = [(grid[i, j], grid[i + 1, j], grid[i + 1, j + 1], grid[i, j + 1]) for i in range(nu) for j in range(nv)]
        if sx < 0:
            faces = [f[::-1] for f in faces]
        new_object(f"Eye.{side}", verts, faces, rig, "Head", eye_mat, uvs)

        rng = random.Random(3 if sx > 0 else 4)
        lash_verts, lash_faces = [], []

        def strip(v_edge: float, thickness: float, out: float) -> None:
            start = len(lash_verts)
            for i in range(nu + 1):
                u = -1 + 2 * i / nu
                half = EYE_HALF.z * max(0.0, 1 - u * u) ** 0.6
                x, z = cx + u * EYE_HALF.x, cz + v_edge * half
                y = surface(x, z) - out
                lash_verts.extend([Vector((x, y, z - thickness / 2)), Vector((x, y, z + thickness / 2))])
            for i in range(nu):
                a = start + 2 * i
                lash_faces.append((a, a + 2, a + 3, a + 1))

        strip(1.0, 0.0011, 0.0022)   # upper lid line
        strip(-1.0, 0.0004, 0.0012)  # faint lower line
        for i in range(26):
            u = -0.92 + 1.84 * (i + rng.uniform(-0.2, 0.2)) / 25
            half = EYE_HALF.z * max(0.0, 1 - u * u) ** 0.6
            x, z = cx + u * EYE_HALF.x, cz + half
            y = surface(x, z) - 0.0024
            length = 0.0034 * (0.7 + 0.5 * (1 - u * u)) * rng.uniform(0.85, 1.1)
            tip = Vector((x + sx * u * 0.0012 + rng.uniform(-0.0003, 0.0003), y - length * 0.75, z + length * 0.55))
            a = len(lash_verts)
            lash_verts.extend([Vector((x - 0.00028, y, z)), Vector((x + 0.00028, y, z)), tip])
            lash_faces.append((a, a + 1, a + 2))
        new_object(f"Lashes.{side}", lash_verts, lash_faces, rig, "Head", lash_mat)


# --- procedural materials (baked) ------------------------------------------------------------------------

SKIN_ROUGHNESS, CLOTH_ROUGHNESS = 0.5, 0.9


def skin_parts(g: Graph):
    """Skin colour and pore height: flushed cheeks, nose, ears and knuckles, shade round the eyes, lips."""
    base = g.rgb((0.58, 0.35, 0.26))
    flush = g.rgb((0.58, 0.25, 0.20))
    lips = g.rgb((0.44, 0.19, 0.165))
    shade = g.rgb((0.45, 0.26, 0.19))
    red = g.blob((0.047, -0.058, 1.541), (0.03, 0.05, 0.026))
    red = g.math("MAXIMUM", red, g.blob((-0.047, -0.058, 1.541), (0.03, 0.05, 0.026)))
    red = g.math("MAXIMUM", red, g.blob((0, -0.082, 1.551), (0.014, 0.02, 0.014)))
    red = g.math("MAXIMUM", red, g.blob((0.078, 0.008, 1.548), (0.02, 0.03, 0.03)))
    red = g.math("MAXIMUM", red, g.blob((-0.078, 0.008, 1.548), (0.02, 0.03, 0.03)))
    red = g.math("MAXIMUM", red, g.math("MULTIPLY", g.blob((0.24, -0.04, 0.78), (0.05, 0.05, 0.07), 0.5), 0.6))
    red = g.math("MAXIMUM", red, g.math("MULTIPLY", g.blob((-0.24, -0.04, 0.78), (0.05, 0.05, 0.07), 0.5), 0.6))
    colour = g.mix(g.math("MULTIPLY", red, 0.5), base, flush)
    socket = g.math("MAXIMUM", g.blob((0.032, -0.06, 1.575), (0.022, 0.03, 0.013), 0.2),
                    g.blob((-0.032, -0.06, 1.575), (0.022, 0.03, 0.013), 0.2))
    colour = g.mix(g.math("MULTIPLY", socket, 0.35), colour, shade)
    upper = g.blob((0, -0.072, 1.5195), (0.021, 0.03, 0.0052), 0.55)
    lower = g.blob((0, -0.072, 1.5085), (0.018, 0.03, 0.0062), 0.55)
    colour = g.mix(g.math("MULTIPLY", g.math("MAXIMUM", upper, lower), 0.85), colour, lips)
    mottle = g.noise(160, 3, 0.6)
    colour = g.mix(g.math("MULTIPLY", g.math("SUBTRACT", mottle, 0.5), 0.5, clamp=True), colour, flush)
    colour = g.mix(g.math("MULTIPLY", g.math("SUBTRACT", 0.5, mottle), 0.35, clamp=True), colour, shade)
    pores = g.math("ADD", g.math("MULTIPLY", g.noise(1300, 2, 0.6), 0.6), g.math("MULTIPLY", g.noise(450, 2, 0.5), 0.4))
    return colour, g.math("MULTIPLY", pores, 0.45)


def cloth_parts(g: Graph, rgb, twill=False):
    """Knit jersey (tee) or twill (trousers): thread relief and a little colour break-up.

    A wave's bands repeat every 0.314 / scale metres. The body has about a millimetre to a texel, so the ribs are
    3 mm apart: finer ones would bake to grain."""
    if twill:
        thread = g.wave(90, "X", 0.25, g.rotated((0, math.radians(50), 0)))
    else:
        thread = g.math("ADD", g.math("MULTIPLY", g.wave(100, "X", 0.2), 0.75), g.math("MULTIPLY", g.wave(70, "Z", 0.3), 0.25))
    fuzz = g.noise(450, 2, 0.6)
    height = g.math("ADD", g.math("MULTIPLY", thread, 0.75), g.math("MULTIPLY", fuzz, 0.25))
    dark = g.rgb(tuple(c * 0.8 for c in rgb))
    light = g.rgb(tuple(c * 1.22 for c in rgb))
    colour = g.mix(height, dark, light)
    wear = g.noise(18, 3, 0.55)
    colour = g.mix(g.math("MULTIPLY", wear, 0.12), colour, g.rgb(tuple(c * 1.5 + 0.003 for c in rgb)))
    return colour, height


def skin_material():
    mat = material("Skin")
    g = Graph(mat)
    colour, height = skin_parts(g)
    g.finish(colour, height, 0.5, 0.0005, SKIN_ROUGHNESS)
    return mat


def jersey_material(name: str, rgb, twill=False):
    mat = material(name)
    g = Graph(mat)
    colour, height = cloth_parts(g, rgb, twill)
    g.finish(colour, height, 0.45, 0.0006, CLOTH_ROUGHNESS)
    return mat


def flat_material(name: str, rgb, roughness: float):
    mat = material(name)
    g = Graph(mat)
    grain = g.noise(600, 2, 0.6)
    colour = g.mix(g.math("MULTIPLY", grain, 0.25), g.rgb(rgb), g.rgb(tuple(c * 0.8 for c in rgb)))
    g.finish(colour, g.math("MULTIPLY", grain, 0.4), 0.5, 0.0005, roughness)
    return mat


# --- textures made directly (eyes and hair) -------------------------------------------------------------

def eye_pixels(width=640, height=266) -> np.ndarray:
    """Sclera, a dark brown iris with fibres and a limbal ring, the pupil and the shade under the upper lid.
    No highlight is painted in."""
    rng = np.random.default_rng(11)
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    mm = height / (2 * EYE_HALF.z * 1000)  # pixels per millimetre
    dx, dy = (x - width / 2) / mm, (y - height / 2) / mm
    r = np.hypot(dx, dy)
    angle = np.arctan2(dy, dx)
    sclera = np.empty((height, width, 3), dtype=np.float32)
    sclera[:] = (0.80, 0.77, 0.75)
    corner = np.clip((np.abs(dx) - 7.5) / 5, 0, 1)[..., None]
    sclera = sclera * (1 - corner) + np.array((0.70, 0.52, 0.48), dtype=np.float32) * corner
    veins = rng.normal(0, 1, (height // 6 + 1, width // 6 + 1)).astype(np.float32)
    veins = np.kron(veins, np.ones((6, 6), dtype=np.float32))[:height, :width]
    sclera[..., 1:] -= (np.clip(veins - 1.3, 0, 1) * 0.05 * (np.abs(dx) > 6.5))[..., None]
    fibres = np.zeros_like(r)
    for k, amp in ((37, 0.5), (71, 0.3), (113, 0.2)):
        fibres += amp * np.cos(angle * k + rng.uniform(0, 6.28) + r * rng.uniform(0.2, 0.9))
    iris_radius, pupil_radius = 5.7, 1.9
    t = np.clip((r - pupil_radius) / (iris_radius - pupil_radius), 0, 1)
    inner = np.array((0.30, 0.16, 0.085), dtype=np.float32)
    outer = np.array((0.13, 0.07, 0.045), dtype=np.float32)
    iris = inner * (1 - t[..., None]) + outer * t[..., None]
    iris *= (1 + 0.28 * fibres * (1 - np.abs(2 * t - 1) * 0.5))[..., None]
    iris *= (1 - 0.75 * np.clip((t - 0.82) / 0.18, 0, 1))[..., None]  # limbal ring
    edge = np.clip((iris_radius - r) / 0.35, 0, 1)[..., None]
    out = sclera * (1 - edge) + iris * edge
    pupil = np.clip((pupil_radius - r) / 0.25, 0, 1)[..., None]
    out = out * (1 - pupil) + np.array((0.012, 0.01, 0.01), dtype=np.float32) * pupil
    lid = np.clip((-dy - 0.2) / 4.2, 0, 1)[..., None]  # rows run down the image, so the upper lid is at negative dy
    out *= 1 - 0.5 * lid ** 1.2
    return np.clip(out, 0, 1)


def hair_pixels(width=1024, height=512) -> tuple[np.ndarray, np.ndarray]:
    """Black hair: strand colour and a normal map whose ridges run from crown to tip (down the image)."""
    rng = np.random.default_rng(5)
    u = np.arange(width, dtype=np.float32) / width
    strands = np.zeros(width, dtype=np.float32)
    for k, amp in ((23, 0.35), (57, 0.3), (131, 0.2), (263, 0.15)):
        strands += amp * np.cos(2 * np.pi * (k * u + rng.uniform()))
    drift = np.cumsum(rng.normal(0, 1, (height, 1)).astype(np.float32), axis=0) * 0.0006
    cols = (np.arange(width)[None, :] + (drift * width)).astype(np.int64) % width
    field = strands[cols]
    v = np.arange(height, dtype=np.float32)[:, None] / height
    for k, amp in ((1, 0.10), (2, 0.06)):  # each lock catches a little more or less light along its length
        field = field + amp * np.cos(2 * np.pi * (k * v + 7 * u[None, :] + rng.uniform()))
    base = np.array((0.075, 0.066, 0.069), dtype=np.float32)  # display values: soft black
    colour = base[None, None, :] * (1 + 0.8 * field[..., None])
    colour = np.clip(colour, 0.004, 1)
    slope = np.roll(field, -1, axis=1) - np.roll(field, 1, axis=1)
    normal = np.dstack([-slope * 2.2, np.zeros_like(slope), np.ones_like(slope)])
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    return colour, normal * 0.5 + 0.5


# --- unwrap, bake, final materials --------------------------------------------------------------------------

def join_parts(rig) -> bpy.types.Object:
    parts = [o for o in rig.children if o.type == "MESH"]
    head_faces = set()
    base = obj(FACE)
    others = [o for o in parts if o is not base]
    for ob in parts:
        attr = ob.data.attributes.new("head", "BOOLEAN", "FACE")
        flags = [False] * len(ob.data.polygons)
        if ob.name in (FACE, "Ear.L", "Ear.R", "Inner ear.L", "Inner ear.R", "Mouth", "Eyebrow.L", "Eyebrow.R"):
            flags = [True] * len(ob.data.polygons)
        attr.data.foreach_set("value", flags)
    del head_faces
    with bpy.context.temp_override(active_object=base, object=base, selected_objects=parts, selected_editable_objects=parts):
        bpy.ops.object.join()
    base.name = MESH
    base.data.name = MESH
    del others
    return base


def unwrap(ob, baked: set[str], size: int) -> None:
    """Smart-project the baked faces into one atlas. Eye and hair faces keep the UVs they were built with."""
    mesh = ob.data
    slots = {i for i, m in enumerate(mesh.materials) if m.name in baked}
    head = [d.value for d in mesh.attributes["head"].data]
    mesh.uv_layers.active = mesh.uv_layers["UVMap"]  # joined from the hair and eye parts
    keep = np.empty(len(mesh.loops) * 2, dtype=np.float32)
    mesh.uv_layers.active.data.foreach_get("uv", keep)
    kept = [li for poly in mesh.polygons if poly.material_index not in slots for li in poly.loop_indices]
    for poly in mesh.polygons:
        poly.select = poly.material_index in slots
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type="FACE")
    bpy.ops.uv.smart_project(angle_limit=math.radians(72), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    layer = mesh.uv_layers.active
    for poly in mesh.polygons:
        if poly.material_index in slots and head[poly.index]:
            for li in poly.loop_indices:
                layer.data[li].uv *= HEAD_SCALE
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=6 / size, scale=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    layer = mesh.uv_layers.active  # packing moves every face's UVs: put the built ones back
    for li in kept:
        layer.data[li].uv = (keep[2 * li], keep[2 * li + 1])


def swap(ob, old: str, new) -> None:
    for i, m in enumerate(ob.data.materials):
        if m.name == old:
            ob.data.materials[i] = new


def main() -> None:
    args = parse()
    if args.work:
        args.work.mkdir(parents=True, exist_ok=True)
    rig = obj(RIG)
    rig.data.pose_position = "REST"
    bpy.context.view_layer.update()

    skin = skin_material()
    tee = jersey_material("Tee", TEE)
    trousers = jersey_material("Trousers", (0.008, 0.008, 0.0095), twill=True)
    white = flat_material("Print", (0.82, 0.82, 0.80), 0.7)
    brow = flat_material("Brow", (0.012, 0.011, 0.011), 0.6)
    hair_stub, eye_stub, lash_stub = material("Hair"), material("Eye"), material("Lash")
    for stub in (hair_stub, eye_stub, lash_stub):
        nodes = stub.node_tree.nodes
        stub.node_tree.links.new(nodes.new("ShaderNodeBsdfPrincipled").outputs[0], nodes.new("ShaderNodeOutputMaterial").inputs[0])

    tee_from_sweater(rig, tee, skin)
    wide_trousers(rig, trousers)
    bare_feet(skin)
    chest_print(rig, white)
    bowl_hair(rig, hair_stub)
    eyes(rig, eye_stub, lash_stub)
    for name in (FACE, "Ear.L", "Ear.R", "Inner ear.L", "Inner ear.R", "Palm.L", "Palm.R"):
        set_material(obj(name), skin)
    for ob in rig.children:
        if ob.type == "MESH" and (ob.name.startswith("Finger") or ob.name.startswith("Thumb")):
            set_material(ob, skin)
    for name in ("Eyebrow.L", "Eyebrow.R"):
        set_material(obj(name), brow)
    lip = obj("Mouth")
    set_material(lip, flat_material("Lip line", (0.16, 0.06, 0.055), 0.7))

    body = join_parts(rig)
    triangulate(body)
    baked = {"Skin", "Tee", "Trousers", "Print", "Brow", "Lip line"}
    unwrap(body, baked, args.size)
    maps = bake_maps(body, baked, args.size, args.samples, "RESIDENT")
    maps["colour"][..., :3] *= 0.45 + 0.55 * np.clip(maps["ao"][..., :1], 0, 1) ** 1.2  # creases, under the fringe, between fingers
    orm = np.ones_like(maps["rough"])  # glTF: green is roughness, blue metalness
    orm[..., 1] = maps["rough"][..., 0]
    orm[..., 2] = 0
    folder = args.work or Path(tempfile.mkdtemp(prefix="resident-"))
    colour = image_from("resident_colour", maps["colour"], folder, top_down=False)
    normal = image_from("resident_normal", maps["normal"], folder, "Non-Color", top_down=False)
    rough = image_from("resident_orm", orm, folder, "Non-Color", top_down=False)

    hair_colour, hair_normal = hair_pixels()
    hair_image = image_from("resident_hair", hair_colour, folder)
    hair_normal_image = image_from("resident_hair_normal", hair_normal, folder, "Non-Color")
    eye_image = image_from("resident_eye", eye_pixels(), folder)

    surface = export_material("Resident body", colour, normal, orm=rough, specular=0.4)
    for name in sorted(baked):
        swap(body, name, surface)
    swap(body, "Hair", export_material("Resident hair", hair_image, hair_normal_image, roughness=0.5, anisotropic=0.7,
                                       specular=0.6, double_sided=True))
    swap(body, "Eye", export_material("Resident eyes", eye_image, roughness=0.32, coat=1.0, coat_roughness=0.02))
    swap(body, "Lash", export_material("Resident lashes", (0.006, 0.005, 0.005), roughness=0.5, double_sided=True))
    slots: list = []  # one slot, and so one draw call, per material
    for mat in body.data.materials:
        if mat not in slots:
            slots.append(mat)
    index = [slots.index(body.data.materials[p.material_index]) for p in body.data.polygons]
    body.data.materials.clear()
    for mat in slots:
        body.data.materials.append(mat)
    body.data.polygons.foreach_set("material_index", index)
    for mat in list(bpy.data.materials):
        if mat.users == 0:
            bpy.data.materials.remove(mat)

    rig.data.pose_position = "POSE"
    if args.blend:
        bpy.ops.wm.save_as_mainfile(filepath=str(args.blend), copy=True)
    for o in bpy.context.scene.objects:
        o.select_set(o in (rig, body))
    bpy.context.view_layer.objects.active = rig
    args.out.parent.mkdir(parents=True, exist_ok=True)
    # JPEG rather than WebP: the dashboard tests parse this file in Node, where three.js has no WebP decoder
    bpy.ops.export_scene.gltf(
        filepath=str(args.out), export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
        export_animations=True, export_animation_mode="ACTIONS", export_skins=True, export_tangents=True,
        export_image_format="JPEG", export_image_quality=93, export_extras=False, export_cameras=False, export_lights=False)
    print(f"RESIDENT wrote {args.out} {args.out.stat().st_size / 1e6:.2f}MB", flush=True)


if __name__ == "__main__":
    main()
