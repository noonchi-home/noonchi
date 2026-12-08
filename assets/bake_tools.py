"""Shared by the actor build scripts (resident/build.py and cloid/build.py), which run inside Blender:
procedural materials to bake from, the Cycles bake into one atlas, and the materials the glTF exporter can carry."""

from pathlib import Path

import bmesh
import bpy
import numpy as np


def material(name: str) -> bpy.types.Material:
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.node_tree.nodes.clear()
    return mat


class Graph:
    """A small node-tree builder: every helper returns an output socket."""

    def __init__(self, mat):
        self.tree = mat.node_tree
        self.nodes = self.tree.nodes
        self.links = self.tree.links
        self.position = self.nodes.new("ShaderNodeNewGeometry").outputs["Position"]

    def value(self, v: float):
        n = self.nodes.new("ShaderNodeValue")
        n.outputs[0].default_value = v
        return n.outputs[0]

    def rgb(self, c):
        n = self.nodes.new("ShaderNodeRGB")
        n.outputs[0].default_value = (*c, 1)
        return n.outputs[0]

    def math(self, op: str, a, b=None, clamp=False):
        n = self.nodes.new("ShaderNodeMath")
        n.operation = op
        n.use_clamp = clamp
        for socket, v in zip(n.inputs, (a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                socket.default_value = v
            else:
                self.links.new(v, socket)
        return n.outputs[0]

    def blob(self, centre, radii, inner=0.35):
        """1 inside an ellipsoid round `centre`, fading to 0 at its surface."""
        sub = self.nodes.new("ShaderNodeVectorMath")
        sub.operation = "SUBTRACT"
        self.links.new(self.position, sub.inputs[0])
        sub.inputs[1].default_value = centre
        div = self.nodes.new("ShaderNodeVectorMath")
        div.operation = "DIVIDE"
        self.links.new(sub.outputs[0], div.inputs[0])
        div.inputs[1].default_value = radii
        length = self.nodes.new("ShaderNodeVectorMath")
        length.operation = "LENGTH"
        self.links.new(div.outputs[0], length.inputs[0])
        ramp = self.nodes.new("ShaderNodeMapRange")
        ramp.interpolation_type = "SMOOTHSTEP"
        self.links.new(length.outputs["Value"], ramp.inputs["Value"])
        ramp.inputs["From Min"].default_value = inner
        ramp.inputs["From Max"].default_value = 1
        ramp.inputs["To Min"].default_value = 1
        ramp.inputs["To Max"].default_value = 0
        return ramp.outputs["Result"]

    def rotated(self, rotation):
        """The position, turned by `rotation` (radians about x, y, z): for patterns that run at an angle."""
        n = self.nodes.new("ShaderNodeMapping")
        n.inputs["Rotation"].default_value = rotation
        self.links.new(self.position, n.inputs["Vector"])
        return n.outputs["Vector"]

    def noise(self, scale: float, detail=2.0, roughness=0.5, vector=None):
        n = self.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = roughness
        self.links.new(vector or self.position, n.inputs["Vector"])
        return n.outputs["Fac"]

    def wave(self, scale: float, direction: str, distortion=0.0, vector=None):
        n = self.nodes.new("ShaderNodeTexWave")
        n.wave_type = "BANDS"
        n.bands_direction = direction
        n.inputs["Scale"].default_value = scale
        n.inputs["Distortion"].default_value = distortion
        n.inputs["Detail"].default_value = 1
        self.links.new(vector or self.position, n.inputs["Vector"])
        return n.outputs["Fac"]

    def mix(self, fac, a, b):
        n = self.nodes.new("ShaderNodeMix")
        n.data_type = "RGBA"
        n.clamp_factor = True
        if isinstance(fac, (int, float)):
            n.inputs["Factor"].default_value = fac
        else:
            self.links.new(fac, n.inputs["Factor"])
        self.links.new(a, n.inputs["A"])
        self.links.new(b, n.inputs["B"])
        return n.outputs["Result"]

    def finish(self, colour, height, strength: float, distance: float, roughness, *, metallic=0.0, bevel=0.0) -> None:
        """Wire the surface for bake_maps: a Principled BSDF for the normal, roughness and occlusion passes, and
        emissions that carry the colour and the metalness, which Cycles has no pass for. `bevel` (metres) rounds
        hard edges in the baked normal so they catch the light."""
        bump = self.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = strength
        bump.inputs["Distance"].default_value = distance
        self.links.new(height, bump.inputs["Height"])
        if bevel:
            edge = self.nodes.new("ShaderNodeBevel")
            edge.samples = 8
            edge.inputs["Radius"].default_value = bevel
            self.links.new(edge.outputs["Normal"], bump.inputs["Normal"])
        bsdf = self.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.name = "bsdf"
        if isinstance(roughness, (int, float)):
            bsdf.inputs["Roughness"].default_value = roughness
        else:
            self.links.new(roughness, bsdf.inputs["Roughness"])
        self.links.new(colour, bsdf.inputs["Base Color"])
        self.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        emit = self.nodes.new("ShaderNodeEmission")
        emit.name = "emit"
        self.links.new(colour, emit.inputs["Color"])
        metal = self.nodes.new("ShaderNodeEmission")
        metal.name = "metal"
        metal.inputs["Color"].default_value = (metallic, metallic, metallic, 1)
        out = self.nodes.new("ShaderNodeOutputMaterial")
        out.name = "out"
        self.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])


def triangulate(ob) -> None:
    """Do this before baking: the exporter needs triangles to write tangents, and the baked normal map is only
    right for the triangles it was baked on."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()


def image_from(name: str, pixels: np.ndarray, folder: Path, colorspace: str = "sRGB", top_down: bool = True) -> bpy.types.Image:
    """Write display-referred pixels to a PNG and load it, so the image survives saving and export.
    `top_down` says row 0 is the top row; baked maps come bottom row first."""
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.name = "Non-Color"  # store the values as given
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :pixels.shape[2]] = pixels
    img.pixels.foreach_set((rgba[::-1] if top_down else rgba).ravel())
    img.filepath_raw = str(folder / f"{name}.png")
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    loaded = bpy.data.images.load(str(folder / f"{name}.png"))
    loaded.name = name
    loaded.colorspace_settings.name = colorspace
    loaded.pack()
    return loaded


# map, Cycles pass, the node of Graph.finish that feeds the output for it
PASSES = (("colour", "EMIT", "emit"), ("normal", "NORMAL", "bsdf"), ("rough", "ROUGHNESS", "bsdf"),
          ("metal", "EMIT", "metal"), ("ao", "AO", "bsdf"))


def bake_maps(ob, baked: set[str], size: int, samples: int, label: str, *, metal=False, ao_distance=None) -> dict[str, np.ndarray]:
    """Bake the materials of `ob` named in `baked` (made with Graph.finish) into one atlas per map: colour, tangent
    normal, roughness, occlusion and, if asked, metalness. Each comes back as float RGBA, bottom row first; the
    colour is display-referred. `ao_distance` (metres) keeps the occlusion to creases and contacts."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = False
    scene.render.bake.margin = 12
    scene.render.bake.margin_type = "EXTEND"
    scene.render.bake.use_clear = True
    if ao_distance:
        scene.world = scene.world or bpy.data.worlds.new("bake")
        scene.world.light_settings.distance = ao_distance
    scrap = bpy.data.images.new("bake_scrap", 8, 8)
    holders = {}
    for mat in ob.data.materials:
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        mat.node_tree.nodes.active = node
        holders[mat.name] = node
    for o in scene.objects:
        o.select_set(o is ob)
    bpy.context.view_layer.objects.active = ob
    maps = {}
    for kind, bake_type, source in PASSES:
        if kind == "metal" and not metal:
            continue
        target = bpy.data.images.new(f"bake_{kind}", size, size, alpha=False, float_buffer=(kind == "ao"))
        if kind != "colour":
            target.colorspace_settings.name = "Non-Color"
        for mat in ob.data.materials:
            holders[mat.name].image = target if mat.name in baked else scrap
            if mat.name in baked:
                nodes = mat.node_tree.nodes
                mat.node_tree.links.new(nodes[source].outputs[0], nodes["out"].inputs["Surface"])
        scene.cycles.samples = {"AO": samples, "NORMAL": 16}.get(bake_type, 4)  # the bevel in the normal is sampled
        bpy.ops.object.bake(type=bake_type)
        buffer = np.empty(size * size * 4, dtype=np.float32)
        target.pixels.foreach_get(buffer)
        maps[kind] = buffer.reshape(size, size, 4)
        bpy.data.images.remove(target)
        print(f"{label} bake {kind}", flush=True)
    for mat in ob.data.materials:
        mat.node_tree.nodes.remove(holders[mat.name])
    bpy.data.images.remove(scrap)
    return maps


def export_material(name: str, colour, normal=None, *, orm=None, metal_from_orm=False, roughness=0.6, coat=0.0,
                    coat_roughness=0.03, anisotropic=0.0, specular=0.5, sheen=0.0, double_sided=False,
                    normal_strength=1.0) -> bpy.types.Material:
    """The glTF-facing material: image textures on a Principled BSDF and nothing the exporter cannot carry.
    `orm` is a glTF occlusion-roughness-metalness image: green drives roughness and, if asked, blue metalness."""
    mat = material(name)
    tree = mat.node_tree
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    bsdf = tree.nodes.new("ShaderNodeBsdfPrincipled")
    tree.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Specular IOR Level"].default_value = specular
    bsdf.inputs["Coat Weight"].default_value = coat
    bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    bsdf.inputs["Anisotropic"].default_value = anisotropic
    bsdf.inputs["Sheen Weight"].default_value = sheen
    if isinstance(colour, bpy.types.Image):
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = colour
        tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = (*colour, 1)
    if normal is not None:
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = normal
        nmap = tree.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        tree.links.new(tex.outputs["Color"], nmap.inputs["Color"])
        tree.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    if orm is not None:
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = orm
        split = tree.nodes.new("ShaderNodeSeparateColor")
        tree.links.new(tex.outputs["Color"], split.inputs["Color"])
        tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
        if metal_from_orm:
            tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    mat.use_backface_culling = not double_sided
    return mat
