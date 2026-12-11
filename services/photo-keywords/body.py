"""사람 자세: 앉음·누움·서 있음 (final-design 3.7·3.8).

자세는 정오 src/world/pose.ts 그대로(몸통 LYING_DEG 넘게 기울면 누움, 허벅지 SITTING_DEG 넘으면 앉음, 아니면 서 있음,
허벅지가 몸통 × THIGH_MIN보다 짧으면 모름 — 이 값만 0.5 → 0.55, 12-08). RTMW 133점의 앞 17점이 COCO 몸 점이다.
무릎이 안 보이는 등 모를 때는 마지막 자세를 그대로 둔다(12-06). 앉은·누운 가구는 카메라에서 엉덩이 쪽으로 그은
직선이 엉덩이 높이(SEAT_HIP_Z) 안에서 처음 지나는 트윈 의자·소파·침대 바닥 사각형(넓힘만큼 넓힘). 깊이는 안 쓴다: 앞 식탁에
깊이가 걸려 엉덩이 자리가 식탁 위로 잡혔다(12-07 2회차, kw-reenter 의자 0/185 → 직선 185/185). 사람이 안 보이면 줄 없음, 자세도 잊는다.
"""
import numpy as np

from common import KPT_THR
from keywords_rules import LYING_DEG, SEAT_HIP_Z, SITTING_DEG, THIGH_MIN

SH, HIP, KNEE = (5, 6), (11, 12), (13, 14)


def _mid(k, pair):
    p = [k[i, :2] for i in pair if k[i, 2] >= KPT_THR]
    return np.mean(p, 0) if p else None


def _tilt(top, bottom):
    """수직에서 몇 도(0 수직, 90 수평)."""
    return float(np.degrees(np.arctan2(abs(bottom[0] - top[0]), abs(bottom[1] - top[1]) + 1e-6)))


def posture(kpts):
    """"standing"·"sitting"·"lying", 모르면 None."""
    if kpts is None:
        return None
    k = np.asarray(kpts, float)
    sh, hip, knee = _mid(k, SH), _mid(k, HIP), _mid(k, KNEE)
    if sh is None or hip is None:
        return None
    if _tilt(sh, hip) > LYING_DEG:
        return "lying"
    if knee is None or np.hypot(*(hip - knee)) < THIGH_MIN * np.hypot(*(sh - hip)):
        return None
    return "sitting" if _tilt(hip, knee) > SITTING_DEG else "standing"


def trunk(kpts):
    """보이는 어깨·엉덩이 점(몸 자리 추정용)."""
    k = np.asarray(kpts, float)
    return [k[i, :2] for i in SH + HIP if k[i, 2] >= KPT_THR]


def hips(kpts):
    k = np.asarray(kpts, float)
    return [k[i, :2] for i in HIP if k[i, 2] >= KPT_THR]


class Body:
    """seats: 트윈 앉는 가구(world3d.load_seats). margin: 넓힘(m). ray(t, pts): 사진 점들 가운데로 그은 직선 (카메라 자리, 방향) 또는 None."""

    def __init__(self, seats, margin, ray):
        self.seats, self.margin, self.ray = seats, margin, ray
        self.last, self.seat = None, None

    def step(self, t, kpts):
        if kpts is None:
            self.last, self.seat = None, None
            return set()
        p = posture(kpts)
        if p and p != self.last:
            self.seat = None
        self.last = p or self.last
        if self.last == "standing":
            return {"{person}{standing_at}"}
        if self.last is None:
            return set()
        s = self._seat(t, kpts)
        self.seat = s or self.seat
        rel = "sitting_on" if self.last == "sitting" else "lying_on"
        return {f"{{person}}{{{rel}}}{{{self.seat}}}"} if self.seat else set()

    def _seat(self, t, kpts):
        from world3d import in_rect
        h = hips(kpts)
        r = self.ray(t, h) if h else None
        if r is None:
            return None
        o, d = np.asarray(r[0], float), np.asarray(r[1], float)
        if d[2] >= 0:
            return None
        for z in np.arange(SEAT_HIP_Z[1], SEAT_HIP_Z[0] - 1e-9, -0.05):     # 카메라 쪽(높은 쪽)부터
            p = o[:2] + (z - o[2]) / d[2] * d[:2]
            inside = [s for s in self.seats if in_rect(s, p, self.margin)]
            if inside:
                return min(inside, key=lambda s: np.hypot(*(p - s["center"])))["type"]
        return None
