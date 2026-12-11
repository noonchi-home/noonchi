"""VGGT 깊이 지도 파일(depth.npz): 사진마다 «카메라에서 몇 m인지»와 그 확신. vggt_cam.py가 저장한다(12-06).

깊이 지도는 VGGT 그림 크기(cams.npz의 size)이고, 카메라는 cams.npz의 같은 순서 장과 짝이다.
"""
import numpy as np


def save_depth(path, t, frame, depth, conf):
    """depth: (장, 높이, 폭[, 1]), conf: (장, 높이, 폭). 16비트로 줄여 압축 저장."""
    depth = np.asarray(depth)
    if depth.ndim == 4:
        depth = depth[..., 0]
    np.savez_compressed(path, t=np.asarray(t, float), frame=np.asarray(frame, int),
                        depth=depth.astype(np.float16), conf=np.asarray(conf).astype(np.float16))


def load_depth(path):
    with np.load(path) as z:
        return {k: z[k] for k in ("t", "frame", "depth", "conf")}


class Depth:
    """사진 속 점 → 집 안 (x, y, 높이) m. twin_pose.npz(vggt_align.py, 카메라)와 depth.npz(깊이)가 같은 장 순서.

    w, h: 모델이 본 사진 크기(점 좌표의 기준). 깊이 지도는 VGGT 그림 크기라 비율로 바꾼다.
    """

    def __init__(self, folder, w, h):
        with np.load(f"{folder}/twin_pose.npz") as p, np.load(f"{folder}/depth.npz") as d:
            self.t, self.C, self.A, self.K = p["t"], p["center"], p["axes"], p["intrinsic"]
            dt = d["t"]
            if len(self.t) != len(dt) or not np.allclose(self.t, dt, atol=1e-3):
                raise ValueError("camera and depth frame times differ")
            self.depth = d["depth"]
        self.Ki = np.linalg.inv(self.K)
        self.sx, self.sy = self.depth.shape[2] / w, self.depth.shape[1] / h

    def index(self, t):
        """그 시각의 장 번호. 0.05초(사진 간격 0.1초의 절반) 안에 장이 없으면 None."""
        i = int(np.argmin(np.abs(self.t - t)))
        return i if abs(self.t[i] - t) <= 0.05 + 1e-6 else None

    def point(self, t, u, v, depth=None):
        """(u, v) 사진 점의 집 안 자리. depth를 주면 그 깊이를 쓴다. 깊이가 없거나 그 시각 장이 없으면 None."""
        i = self.index(t)
        if i is None:
            return None
        x, y = u * self.sx, v * self.sy
        if depth is None:
            ix, iy = int(round(x)), int(round(y))
            if not (0 <= ix < self.depth.shape[2] and 0 <= iy < self.depth.shape[1]):
                return None
            depth = float(self.depth[i, iy, ix])
        if not depth > 0:
            return None
        return self.C[i] + self.A[i] @ (self.Ki[i] @ np.array([x, y, 1.0]) * depth)

    def at_pixel(self, t, u, v):
        """사진 점 (u, v)의 깊이(m). 그 시각 장이 없거나 깊이가 없으면 None."""
        i = self.index(t)
        ix, iy = int(round(u * self.sx)), int(round(v * self.sy))
        if i is None or not (0 <= ix < self.depth.shape[2] and 0 <= iy < self.depth.shape[1]) or not self.depth[i, iy, ix] > 0:
            return None
        return float(self.depth[i, iy, ix])

    def patch(self, t, pts):
        """여러 사진 점(예: 손 21점)의 가운데 자리. 깊이는 점마다 깊이의 가운데 값(점 몇 개가 뒤 벽에 걸려도 버팀)."""
        i = self.index(t)
        if i is None or not len(pts):
            return None
        z = []
        for u, v in pts:
            ix, iy = int(round(u * self.sx)), int(round(v * self.sy))
            if 0 <= ix < self.depth.shape[2] and 0 <= iy < self.depth.shape[1] and self.depth[i, iy, ix] > 0:
                z.append(float(self.depth[i, iy, ix]))
        if not z:
            return None
        u, v = np.mean(np.asarray(pts, float), 0)
        return self.point(t, u, v, depth=float(np.median(z)))
