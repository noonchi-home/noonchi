"""집 안 자리(트윈 3D): 카메라 길(twin_pose.npz, vggt_align.py가 만듦)과 트윈 가구 윗면 — 정오 World State 방식.

- 사진 점 → 집 안 자리(Cam.place): 그 점으로 쏜 광선이 트윈 가구 윗면(사각형·높이)에 먼저 닿으면 그 면,
  아니면 바닥. 바닥이 카메라에서 FAR_FLOOR_M 넘게 멀면 자리 모름(정오 src/world/place.ts와 같은 생각).
- 집 안 점 → 사진 점(Cam.project), 카메라 앞 거리(Cam.depth), 사진 안에 보이는지(Cam.sees).
- 넓힘(widening): 그 영상 도면 맞춤에서 가구 짝 어긋남의 가운데 값. 가구 윗면을 이만큼 넓혀 본다.
물건 기억(같은 물건 잇기·잡음·놓임)은 objects.Memory가 이것을 써서 한다.
"""
import json
from collections import namedtuple
from pathlib import Path

import cv2
import numpy as np

from keywords_rules import FAR_FLOOR_M, SURFACE_MARGIN_M

HOME = Path(__file__).resolve().parents[2] / "twin/data/homes/mokryeon_180b"
SURFACE_TYPES = {"dining_table", "coffee_table", "tv_stand", "dish_cabinet", "kitchen_cabinet", "induction_counter",
                 "storage_cabinet", "sink_counter", "counter"}
Spot = namedtuple("Spot", "xy height surface")


def load_surfaces(home=HOME):
    """물건이 놓일 수 있는 트윈 가구 윗면: 가운데·크기[폭, 깊이]·facing(깊이 방향, 0 = +x)·높이."""
    out = []
    for i in json.loads((home / "placement.json").read_text(encoding="utf-8"))["items"]:
        if i["type"] in SURFACE_TYPES:
            c = json.loads((home / "catalog" / f"{i['type']}.json").read_text(encoding="utf-8"))
            out.append({"type": i["type"], "label": i["label"], "center": np.array(i["position"], float),
                        "size": c["footprint"], "facing": i.get("facing_deg", 0.0), "height": c["height"]})
    for i in json.loads((home / "drawn_fixtures.json").read_text(encoding="utf-8"))["items"]:
        if i["kind"] in SURFACE_TYPES:
            out.append({"type": i["kind"], "label": i["id"], "center": np.array(i["position"], float),
                        "size": i["footprint"], "facing": i.get("facing_deg", 0.0), "height": i["height"]})
    return out


def widening(folder):
    """넓힘(m) = 그 영상 도면 맞춤(camera_path.json)에서 가구 짝 어긋남의 가운데 값(12-06)."""
    r = json.loads((Path(folder) / "camera_path.json").read_text(encoding="utf-8"))["report"]
    return float(np.median([p["어긋남 m"] for p in r["맞은 짝"]]))


def in_rect(s, p, margin=0.0):
    """정오 place.ts inBasin과 같은 셈. margin(m)만큼 넓혀 본다."""
    a = np.radians(s["facing"])
    dx, dy = p[0] - s["center"][0], p[1] - s["center"][1]
    depth, width = dx * np.cos(a) + dy * np.sin(a), -dx * np.sin(a) + dy * np.cos(a)
    return abs(depth) <= s["size"][1] / 2 + margin and abs(width) <= s["size"][0] / 2 + margin


SEAT_TYPES = {"dining_chair", "sofa", "armchair", "bed_queen", "bed_single", "bed_single_2"}


def load_seats(home=HOME):
    """사람이 앉거나 눕는 트윈 가구: 가운데·크기[폭, 깊이]·facing."""
    out = []
    for i in json.loads((home / "placement.json").read_text(encoding="utf-8"))["items"]:
        if i["type"] in SEAT_TYPES:
            c = json.loads((home / "catalog" / f"{i['type']}.json").read_text(encoding="utf-8"))
            out.append({"type": i["type"], "label": i["label"], "center": np.array(i["position"], float),
                        "size": c["footprint"], "facing": i.get("facing_deg", 0.0)})
    return out


class Cam:
    """한 사진의 카메라. center: 집 안 (x, y, 높이). axes: 카메라 오른쪽·아래·앞 축을 집 좌표로(열). K: 사진 픽셀 기준."""

    def __init__(self, center, axes, K, surfaces, w, h):
        self.c, self.A = np.asarray(center, float), np.asarray(axes, float)
        self.Ai, self.K = np.linalg.inv(self.A), np.asarray(K, float)
        self.s = float(np.linalg.norm(self.A[:, 2]))   # 깊이(depth()·깊이 지도) 1단위가 몇 m: 카메라 길 축척(축 길이)
        self.Ki = np.linalg.inv(self.K)
        self.surfaces, self.w, self.h = surfaces, w, h

    def place(self, u, v, margin=SURFACE_MARGIN_M):
        d = self.A @ (self.Ki @ np.array([u, v, 1.0]))
        o = self.c
        if d[2] >= 0:
            return None
        hits = []
        for s in self.surfaces:
            if s["height"] >= o[2]:
                continue
            lam = (s["height"] - o[2]) / d[2]
            p = o[:2] + lam * d[:2]
            if in_rect(s, p, margin):
                hits.append((lam, p, s))
        if hits:
            _, p, s = min(hits, key=lambda x: x[0])
            return Spot(p, s["height"], s["type"])
        p = o[:2] + (-o[2] / d[2]) * d[:2]
        return Spot(p, 0.0, None) if np.hypot(*(p - o[:2])) <= FAR_FLOOR_M else None

    def ray(self, u, v):
        """픽셀 (u, v)로 그은 직선: (카메라 자리, 집 안 방향)."""
        return self.c, self.A @ (self.Ki @ np.array([u, v, 1.0]))

    def project(self, q):
        c = self.Ai @ (np.asarray(q, float) - self.c)
        if c[2] <= 1e-6:
            return None
        u = self.K @ c
        return u[0] / u[2], u[1] / u[2]

    def depth(self, q):
        """집 안 점이 카메라 앞으로 몇 m(앞 방향 거리)."""
        return float((self.Ai @ (np.asarray(q, float) - self.c))[2])

    def sees(self, q):
        p = self.project(q)
        return p is not None and 0 <= p[0] <= self.w and 0 <= p[1] <= self.h


class World:
    """twin_pose.npz의 카메라 길. 사진 시각 사이는 앞뒤 두 장 사이를 잇는다(자리 직선, 방향 회전 보간)."""

    def __init__(self, folder, w, h, home=HOME):
        with np.load(Path(folder) / "twin_pose.npz") as z:
            self.t, self.C, self.A = z["t"], z["center"], z["axes"]
            self.K = np.array(z["intrinsic"], dtype=float)
            self.K[:, 0, :] *= w / z["size"][0]
            self.K[:, 1, :] *= h / z["size"][1]
        self.surfaces, self.w, self.h = load_surfaces(home), w, h
        self.seats, self.margin = load_seats(home), widening(folder)

    def at(self, t):
        if t < self.t[0] - 1e-6 or t > self.t[-1] + 1e-6:
            return None
        i = min(max(int(np.searchsorted(self.t, t, side="right")) - 1, 0), len(self.t) - 2)
        a = float(np.clip((t - self.t[i]) / (self.t[i + 1] - self.t[i]), 0, 1))
        s0, s1 = np.linalg.norm(self.A[i], axis=0), np.linalg.norm(self.A[i + 1], axis=0)
        U0, U1 = self.A[i] / s0, self.A[i + 1] / s1
        rvec = cv2.Rodrigues(U0.T @ U1)[0]
        A = U0 @ cv2.Rodrigues(rvec * a)[0] * ((1 - a) * s0 + a * s1)
        return Cam((1 - a) * self.C[i] + a * self.C[i + 1], A, (1 - a) * self.K[i] + a * self.K[i + 1],
                   self.surfaces, self.w, self.h)
