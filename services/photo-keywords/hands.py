"""손 계산: RTMW 133점 중 손 21점(왼손 91~111, 오른손 112~132)."""
import numpy as np

from common import poly_dist
from keywords_rules import HAND_SEEN, TIP_NEAR

HAND_BASE = {"L": 91, "R": 112}
TIPS = (4, 8, 12, 16, 20)  # 손 안 번호: 엄지·검지·중지·약지·새끼 끝


def _hand(kpts, side):
    b = HAND_BASE[side]
    return np.asarray(kpts, np.float32)[b:b + 21]


def hand_seen(kpts, side):
    return kpts is not None and float(_hand(kpts, side)[:, 2].mean()) >= HAND_SEEN


def hand_score(kpts, side):
    """손 21점 확신 평균(hand_seen과 같은 값)."""
    return float(_hand(kpts, side)[:, 2].mean())


def hand_center(kpts, side):
    x, y = _hand(kpts, side)[:, :2].mean(0)
    return float(x), float(y)


def tips_on(kpts, side, poly, size):
    """윤곽에 닿은(윤곽 밖이라도 size × TIP_NEAR 안) 손가락 끝 수."""
    h = _hand(kpts, side)
    return sum(poly_dist(poly, float(h[i, 0]), float(h[i, 1])) >= -TIP_NEAR * size for i in TIPS)


def box_dist(box, pt):
    x1, y1, x2, y2 = box
    return float(np.hypot(max(x1 - pt[0], 0, pt[0] - x2), max(y1 - pt[1], 0, pt[1] - y2)))
