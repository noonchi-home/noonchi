"""잡은 물건의 움직임: 올라감·내려감(final-design 3.3), 옮김(3.4). 높이는 잡은 물건 높이(objects.Obj.height), 평면 자리는 잡은 손의 집 안 자리.

올라감·내려감: 사진마다 «지금 높이 − HEIGHT_WIN초 전 높이»가 HEIGHT_THR를 넘으면 그 창 안에서 움직임이 있다.
딱 HEIGHT_WIN초 전 사진이 없으면(사진 간격 0.2·0.3·1.0초) 그보다 한 장 간격 앞까지 중 가장 가까운 사진과 비교한다(12-08).
겹치는 창을 합친 구간에서 실제로 높이가 바뀐 사진까지로 자른다(올라감: 가장 낮은 사진 → 가장 높은 사진).
창이 이어짐 확인을 대신하므로 5장 규칙(원칙 7)을 쓰지 않는다.

가구 위에 놓여 있는 물건(placed)은 손이 닿아 있어도 옮겨지는 중이 아니다.

옮김: 잡은 순간 손 자리에서 평면으로 «넓힘 + CARRY_EXTRA»보다 멀어진 사진. 손을 모르면(뒤돌아 있음) 몸(어깨·엉덩이)
자리로 추정한다. 추정은 옮김에만 쓴다. 손을 떼면 잡은 자리를 잊는다.
"""
import numpy as np

from keywords_rules import CARRY_EXTRA, HEIGHT_THR, HEIGHT_WIN, STEP_S


def height_lines(series, thr=HEIGHT_THR, win=HEIGHT_WIN, step=STEP_S, detect=False):
    """series: 물건 이름 → [(시각, 높이 m)] (높이를 모르는 사진은 빠짐). step: 사진 간격(초). 결과: [(시작, 끝, 줄)] 시각 차례.
    detect: 줄마다 움직임을 처음·마지막으로 잡은 사진 시각을 더 붙인다(시작, 끝, 줄, 처음, 마지막) — 간격 실험에서 그때 알던 줄(12-08)."""
    out = []
    for name, pts in series.items():
        h = {round(t, 1): z for t, z in pts}
        for sign, rel in ((1, "moving_up"), (-1, "moving_down")):
            spans = []
            ts_all = sorted(h)
            for t in ts_all:
                back = [s for s in ts_all if t - win - step + 1e-6 < s <= t - win + 1e-6]   # 0.5초 전 ~ 한 장 더 앞
                t0 = back[-1] if back else None
                if t0 is not None and sign * (h[t] - h[t0]) > thr:
                    if spans and t0 <= spans[-1][1] + 1e-6:
                        spans[-1][1] = t
                    else:
                        spans.append([t0, t, t])
            for a, b, first in spans:
                ts = [t for t in sorted(h) if a - 1e-6 <= t <= b + 1e-6]
                top = max(ts, key=lambda t: (sign * h[t], -t))              # 가장 많이 간 첫 사진
                before = [t for t in ts if t <= top]
                low = min(before, key=lambda t: (sign * h[t], -t))          # 그 전 가장 덜 간 마지막 사진
                if low < top:
                    out.append((low, top, f"{{{name}}}{{{rel}}}") + ((first, b) if detect else ()))
    return sorted(out)


class Carry:
    def __init__(self, margin):
        self.thr = margin + CARRY_EXTRA
        self.grab: dict[str, np.ndarray] = {}     # 물건 이름 → 잡은 순간 평면 자리

    def step(self, objs, body_at):
        """objs: 이번 사진 물건(hand_at = 잡은 손 집 안 자리). body_at: 몸 집 안 자리 또는 None."""
        out = set()
        for o in objs:
            if o.gone or not o.held_by or o.placed:   # 가구 위에 놓인 물건은 옮기는 중 아님(손을 들어 올리면 거기서 다시 잼)
                self.grab.pop(o.name, None)
                continue
            p = o.hand_at if o.hand_at is not None else body_at
            if p is None:
                continue
            g = self.grab.setdefault(o.name, np.asarray(p[:2], float))
            if np.hypot(*(np.asarray(p[:2], float) - g)) > self.thr:
                out.add(f"{{person}}{{carrying}}{{{o.name}}}")
        return out
