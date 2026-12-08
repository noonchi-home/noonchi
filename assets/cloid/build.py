"""Rebuild the dashboard CLOiD from assets/cloid/cloid.blend.

blender -b assets/cloid/cloid.blend --python assets/cloid/build.py -- --out ui/public/models/cloid.glb [--work <dir>] [--size 2048] [--samples 64]

The robot's shape, proportions, part names, rig and clips are the source file's, untouched. This script gives every
part a place in one texture atlas and bakes what the flat source materials could not show up close: occlusion in
panel seams and round joints, rounded part edges that catch the light, and a surface finish for each material
(satin shell, grained rubber, carbon weave, clear glass). Status lights and display pixels stay plain emissive.
"""

import argparse
import math
import sys
import tempfile
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bake_tools import Graph, bake_maps, export_material, image_from, material, triangulate  # noqa: E402

RIG = "CLOiD Rig"
LIT = {"Ice cyan status lights", "Ivory display pixels"}  # emissive: exported as they are, outside the atlas
FINISH = {  # the source material's surface, which decides the baked detail and the exported material
    "Silk white shell": "shell", "Warm white ceramic-polymer": "shell", "Warm white structural shell": "shell",
    "Pearl grey joint caps": "shell",
    "Warm grey gasket": "rubber", "Graphite rubber": "rubber", "Soft gripper pads": "rubber",
    "Dark graphite bumper skirt": "rubber",
    "Carbon gripper fingers": "carbon",
    "Moulded joint bushings": "satin", "Satin graphite wheel covers": "satin", "Micro fastener caps": "satin",
    "Warm silver labels": "satin",
    "Obsidian display glass": "glass", "Smoked optics": "glass", "Sensor lens center": "glass",
    "Display perimeter": "glass",
}
# kind -> exported material (name, clear coat): the shells and the glass keep the coat the source gave them
EXPORTED = {"shell": ("CLOiD shell", 0.2), "glass": ("CLOiD glass", 0.65)}
TRIM = ("CLOiD trim", 0.0)
DENSITY = {"Head": 1.5, "Torso": 1.25}  # texture per metre, relative: the parts a close view looks at


def parse() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="cloid/build")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--work", type=Path)
    p.add_argument("--size", type=int, default=2048)
    p.add_argument("--samples", type=int, default=64)
    p.add_argument("--blend", type=Path, help="also save the rebuilt scene here")
    return p.parse_args(argv)


def select(objects) -> None:
    for o in bpy.context.scene.objects:
        o.select_set(o in objects)
    bpy.context.view_layer.objects.active = objects[0]


def bake_material(source) -> bpy.types.Material:
    """The source material's colour, metalness and roughness with the finish its surface would really have."""
    bsdf = next(n for n in source.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    rgb = tuple(bsdf.inputs["Base Color"].default_value[:3])
    metallic = bsdf.inputs["Metallic"].default_value
    roughness = bsdf.inputs["Roughness"].default_value
    kind = FINISH[source.name]
    mat = material(f"bake {source.name}")
    g = Graph(mat)

    def tone(k: float):
        return g.rgb(tuple(min(1.0, c * k) for c in rgb))

    # Noise features are about 1 / scale metres across and wave bands repeat every 0.314 / scale metres. The atlas
    # has about 1.3 mm to a texel, so anything finer than 3 mm would bake to grain: the shell stays smooth.
    if kind == "shell":  # moulded satin plastic: even colour, no relief but its rounded edges
        colour = g.mix(g.math("MULTIPLY", g.noise(18, 2, 0.5), 0.35), tone(1.0), tone(0.9))
        rough = g.math("ADD", roughness - 0.03, g.math("MULTIPLY", g.noise(70, 2, 0.5), 0.08))
        g.finish(colour, g.value(0.0), 0.0, 0.0, rough, metallic=metallic, bevel=0.0012)
    elif kind == "rubber":  # matt, grained
        grain = g.noise(330, 3, 0.6)
        rough = g.math("ADD", min(1.0, roughness + 0.1), g.math("MULTIPLY", grain, 0.1))
        g.finish(g.mix(grain, tone(0.8), tone(1.25)), grain, 0.35, 0.0004, rough, metallic=metallic, bevel=0.001)
    elif kind == "carbon":  # two tows crossing at right angles, 4 mm apart
        weave = g.math("ADD", g.math("MULTIPLY", g.wave(80, "X", 0.0, g.rotated((0, 0, math.radians(45)))), 0.5),
                       g.math("MULTIPLY", g.wave(80, "X", 0.0, g.rotated((0, 0, math.radians(-45)))), 0.5))
        rough = g.math("ADD", roughness - 0.08, g.math("MULTIPLY", weave, 0.16))
        g.finish(g.mix(weave, tone(0.7), tone(1.7)), weave, 0.3, 0.0003, rough, metallic=metallic, bevel=0.0008)
    elif kind == "satin":  # bead-blasted metal and hard polymer
        fine = g.noise(330, 2, 0.5)
        rough = g.math("ADD", roughness - 0.03, g.math("MULTIPLY", g.noise(90, 2, 0.5), 0.06))
        g.finish(g.mix(g.math("MULTIPLY", fine, 0.3), tone(1.0), tone(1.2)), fine, 0.08, 0.0002, rough,
                 metallic=metallic, bevel=0.0008)
    else:  # glass: nothing but its edges
        g.finish(tone(1.0), g.value(0.0), 0.0, 0.0, roughness, metallic=metallic, bevel=0.0006)
    return mat


def unwrap(parts, size: int) -> None:
    """One atlas for every part: smart-project each, bring all islands to one scale, then pack them together."""
    for ob in parts:
        while ob.data.uv_layers:
            ob.data.uv_layers.remove(ob.data.uv_layers[0])
        ob.data.uv_layers.new(name="UVMap")
    select(parts)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0, area_weight=0.0, correct_aspect=True,
                             scale_to_bounds=False)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    for ob in parts:
        scale = DENSITY.get(ob.parent_bone, 1.0)
        if scale != 1.0:
            layer = ob.data.uv_layers.active.data
            uv = np.empty(len(layer) * 2, dtype=np.float32)
            layer.foreach_get("uv", uv)
            layer.foreach_set("uv", uv * scale)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=8 / size, scale=True)
    bpy.ops.object.mode_set(mode="OBJECT")


def proxy_of(parts, bake_materials) -> bpy.types.Object:
    """One joined copy of the parts, wearing the bake materials. Baking a single object lets Cycles clear the
    atlas and bleed island edges without one part overwriting its neighbour."""
    copies = []
    for ob in parts:
        copy = ob.copy()
        copy.data = ob.data.copy()
        bpy.context.scene.collection.objects.link(copy)
        for slot in copy.material_slots:
            slot.material = bake_materials[slot.material.name]
        copies.append(copy)
    with bpy.context.temp_override(active_object=copies[0], object=copies[0], selected_objects=copies,
                                   selected_editable_objects=copies):
        bpy.ops.object.join()
    copies[0].name = "bake proxy"
    return copies[0]


def main() -> None:
    args = parse()
    folder = args.work or Path(tempfile.mkdtemp(prefix="cloid-"))
    folder.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    rig = bpy.data.objects[RIG]
    rig.data.pose_position = "REST"  # the parts sit where they were modelled, so occlusion is baked for that pose
    bpy.context.view_layer.update()

    names = [o.name for o in rig.children_recursive if o.type in ("MESH", "CURVE", "FONT")]
    select([bpy.data.objects[n] for n in names if bpy.data.objects[n].type != "MESH"])
    bpy.ops.object.convert(target="MESH")  # seams, vents, lights and the chest mark are curves and text in the source
    parts = [bpy.data.objects[n] for n in names]
    lit = [o for o in parts if o.material_slots and all(s.material.name in LIT for s in o.material_slots)]
    solid = [o for o in parts if o not in lit]
    used = {s.material.name for o in solid for s in o.material_slots}
    if used - set(FINISH):
        raise RuntimeError(f"no finish chosen for: {sorted(used - set(FINISH))}")

    for ob in solid:
        triangulate(ob)
    unwrap(solid, args.size)
    proxy = proxy_of(solid, {name: bake_material(bpy.data.materials[name]) for name in sorted(used)})
    shown = {o: o.hide_render for o in scene.objects if o is not proxy}
    for o in shown:
        o.hide_render = True  # the studio floor and the glowing parts would shade the robot
    maps = bake_maps(proxy, {m.name for m in proxy.data.materials}, args.size, args.samples, "CLOID", metal=True,
                     ao_distance=0.12)
    bpy.data.objects.remove(proxy, do_unlink=True)
    for o, hidden in shown.items():
        o.hide_render = hidden

    occlusion = np.clip(maps["ao"][..., :1], 0, 1)
    maps["colour"][..., :3] *= 0.4 + 0.6 * occlusion  # seams and joint recesses read as dark lines
    orm = np.ones_like(maps["rough"])  # glTF: red occlusion, green roughness, blue metalness
    orm[..., 0] = occlusion[..., 0]
    orm[..., 1] = maps["rough"][..., 0]
    orm[..., 2] = maps["metal"][..., 0]
    colour = image_from("cloid_colour", maps["colour"], folder, top_down=False)
    normal = image_from("cloid_normal", maps["normal"], folder, "Non-Color", top_down=False)
    surface = image_from("cloid_orm", orm, folder, "Non-Color", top_down=False)
    exported = {}
    for kind in set(FINISH.values()):
        name, coat = EXPORTED.get(kind, TRIM)
        if name not in exported:
            exported[name] = export_material(name, colour, normal, orm=surface, metal_from_orm=True, coat=coat,
                                             coat_roughness=0.24, double_sided=True)
    for ob in solid:
        for slot in ob.material_slots:
            slot.material = exported[EXPORTED.get(FINISH[slot.material.name], TRIM)[0]]

    rig.data.pose_position = "POSE"
    if args.blend:
        bpy.ops.wm.save_as_mainfile(filepath=str(args.blend), copy=True)
    rig.hide_set(False)  # hidden in the source file, and a hidden object cannot be selected for export
    select([rig, *parts])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    # JPEG rather than WebP: the dashboard tests parse this file in Node, where three.js has no WebP decoder
    bpy.ops.export_scene.gltf(
        filepath=str(args.out), export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
        export_animations=True, export_animation_mode="ACTIONS", export_skins=True, export_tangents=True,
        export_image_format="JPEG", export_image_quality=93, export_extras=False, export_cameras=False, export_lights=False)
    print(f"CLOID wrote {args.out} {args.out.stat().st_size / 1e6:.2f}MB", flush=True)


if __name__ == "__main__":
    main()
