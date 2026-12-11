import re
from pathlib import Path

import numpy as np

from depth3d import Depth
from keywords_rules import SURFACE_MARGIN_M
from world3d import Cam, World, load_seats, load_surfaces


class FrameWorld:
    def __init__(self):
        self.surfaces = load_surfaces()
        self.seats = load_seats()
        self.margin = SURFACE_MARGIN_M
        self.cameras = {}

    def set(self, t, camera, w, h):
        if camera is None:
            return
        intrinsic = np.array(camera["intrinsic"], dtype=float)
        size = camera.get("size", (w, h))
        intrinsic[0] *= w / size[0]
        intrinsic[1] *= h / size[1]
        cam = Cam(camera["center"], camera["axes"], intrinsic, self.surfaces, w, h)
        self.cameras[t] = cam
        self.margin = camera.get("margin", SURFACE_MARGIN_M)

    def at(self, t):
        return self.cameras.get(t)

    def keep(self, objects):
        active = {obj.last_seen for obj in objects}
        self.cameras = {t: cam for t, cam in self.cameras.items() if t in active}


class FrameDepth:
    def __init__(self):
        self.data = self.cam = None

    def set(self, data, cam):
        self.data, self.cam = data, cam

    def at_pixel(self, _t, u, v):
        if self.cam is None or self.data is None:
            return None
        h, w = self.data.shape
        x, y = round(u * w / self.cam.w), round(v * h / self.cam.h)
        if not (0 <= x < w and 0 <= y < h):
            return None
        depth = float(self.data[y, x])
        return depth if np.isfinite(depth) and depth > 0 else None

    def patch(self, t, pts):
        values = [z for u, v in pts if (z := self.at_pixel(t, u, v)) is not None]
        if not values:
            return None
        center, direction = self.cam.ray(*np.mean(pts, axis=0))
        return center + direction * np.median(values)


class ShiftedWorld:
    def __init__(self, world, offset):
        self.world, self.offset = world, offset
        self.seats, self.margin, self.surfaces = world.seats, world.margin, world.surfaces

    def at(self, t):
        return self.world.at(t + self.offset)


class ShiftedDepth:
    def __init__(self, depth, offset):
        self.depth, self.offset = depth, offset

    def at_pixel(self, t, u, v):
        return self.depth.at_pixel(t + self.offset, u, v)

    def patch(self, t, pts):
        return self.depth.patch(t + self.offset, pts)


def recorded_geometry(base, clip, w, h, offset):
    if base is None or clip is None:
        return None
    stem = Path(clip).stem
    if stem in ("", ".", "..") or not re.fullmatch(r"[\w.-]+", stem):
        return None
    folder = base / stem
    if not (folder / "twin_pose.npz").is_file():
        return None
    world = ShiftedWorld(World(folder, w, h), offset)
    depth = ShiftedDepth(Depth(folder, w, h), offset) if (folder / "depth.npz").is_file() else None
    return world, depth
