"""물건 기억: 사진마다 YOLO 감지를 물건 이름(bottle_1)에 잇는다. 추적기 번호는 쓰지 않는다.

집 안 자리(트윈 3D, world3d.World의 카메라 길)를 쓴다. 사진마다 세 단계(12-07):
  (가) 예상: 물건마다 이번 사진에서 있을 수 있는 상자를 먼저 그린다.
       - 마지막에 본 상자 그대로
       - 손에 안 든 물건: 집 안 자리를 지금 카메라로 다시 그린 상자(카메라가 움직인 만큼)
       - 잡은 물건: 마지막 윤곽을 잡은 손이 움직인 만큼 옮긴 상자, 그리고 잡은 손 손가락 끝 TIPS_MIN개가
         닿은 상자(겹침 MATCH_IOU로 친다: 다른 물건 예상과 그보다 많이 겹치는 상자는 그 물건 것)
  (나) 짝짓기: YOLO 상자를 예상과 가장 많이 겹치는(MATCH_IOU 이상) 물건에 하나씩 붙인다(겹침 큰 짝부터).
       YOLO가 붙인 이름(cup·bottle)은 짝짓기에 쓰지 않고 그 물건의 표로만 더한다.
       남은 상자가 이미 짝지은 물건 자리면 그 물건 표만 더하고, 어느 예상과도 안 겹치면 후보. 후보가 NEW_S초(기본 START_S, 0.1초 간격이면 5장) 이어지면 새 이름.
  (다) 잡음·손 뗌(원칙 7·10): 보인 물건에 손가락 끝 TIPS_MIN개가 닿은 손이 있는 사진이 START_S초 이어지면 그 손이 잡고 있음
       (식탁 위든 공중이든, 시작 시각 = 이어진 첫 장 held_since). 손가락 끝이 닿은 뒤 물건이 안 보이면(손에 가려짐) 그 손이
       보이는 동안의 안 보인 장도 센다(집 안 물건은 갑자기 사라지지 않는다, 12-07 2회차).
       잡은 물건이 보이는데 잡은 손이 안 보이거나, 손가락 끝 0개이고 손 가운데가 상자에서 긴 변 × HAND_NEAR보다 멀면 «떨어짐».
       떨어짐이 END_S초 이어지면 손 뗌. 물건이 안 보이는 동안은 세지 않고 잡은 채.
       손 뗌도 시각은 떨어진 첫 장이라, 떨어짐을 세는 동안은 손에 없는 물건으로 본다(놓임 = 그 자리 가구, 손 자리 안 씀).
       잡은 손이 떨어졌을 때 다른 손 손가락 끝 TIPS_MIN개가 닿아 있으면 그 손이 잡은 손.
       손가락 끝 수가 같으면 손 점수가 높은 손. 집 안에서 손과 자리 고정 물건(평면)이 넓힘 + CARRY_EXTRA보다 멀면
       잡음으로 안 센다(사진에서만 겹친 손, 12-07 3회차).
       한 손은 물건 하나만 잡는다: 잡은 물건이 안 보이는데 그 손이 다른 물건을 잡으면 그것이 잡고 있던 물건(둘을 합침).
       잡은 물건이 안 보이는 사이 같은 종류가 손 없는 곳에 새로 나타나면(새 이름이 될 때) 그 물건이다: 그 사이 내려놓음(12-07 2회차).
- 이름: 손에 안 든 물건만, 물건 표(YOLO 종류 × 확신 합)가 가장 많은 종류가 지금 이름 표의 RENAME_LEAD배 이상이면(12-07 3회차) 그 종류 새 이름으로 바꾸고 renames에 (시각, 옛 이름, 새 이름)을 남긴다(12-07 2회차).
- 잡은 물건 높이: 손 높이 − 쥔 높이(쥔 높이를 모르면 손 높이). 가구 위에 놓여 있어도 같은 식. 물건이 안 보이는 사진은 모름
  (손이 물건을 놓고 떠났는지 알 수 없음, 12-07).
- 집 안 자리: 손에 안 든 물건 상자 바닥 가운데로 쏜 광선이 트윈 가구 윗면에 닿은 곳. 손이 옮기기 전까지 다시 계산하지 않는다
  (카메라가 흔들려 계산 자리가 움직여도 물건은 안 움직인다).
- 놓여 있음: 손에 안 든 물건(잡았어도 손이 떨어져 있는 동안 포함)은 그 자리의 트윈 가구. 잡은 물건은 잡을 때 쥔 높이(손 높이 − 윗면 높이)를 재고, 그 뒤
  «손 높이 − 쥔 높이»가 손 아래 윗면 높이 ± PLACE_TOL이면 그 가구(쥔 높이를 모르면 손을 뗀 뒤에만).
- 사라짐: 집 안 자리(모르면 마지막 화면 자리)가 지금 사진 안인데 GONE_S초 못 찾으면.
- 이번 사진 윤곽(view, 원칙 11): 찾았으면 YOLO 윤곽. 못 찾았으면 (가)의 손을 따라 옮긴 윤곽(잡은 물건)이나
  다시 그린 윤곽(손에 안 든 물건). 그 밖에는 모름. 키워드는 이 윤곽만 본다.
"""
from dataclasses import dataclass, field

import numpy as np

from hands import HAND_BASE, box_dist, hand_center, hand_score, hand_seen, tips_on
from keywords_rules import (CARRY_EXTRA, END_S, GONE_S, HAND_NEAR, KEEP_S, MATCH_IOU, NEW_S, PLACE_TOL, RECENT_S, RENAME_LEAD,
                            RESTART_S, START_S, STEP_S, TIPS_MIN, YOLO_MIN, photos)
from world3d import in_rect

SIDES = ("L", "R")


def rect(box):
    x1, y1, x2, y2 = box
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]


def iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def size_of(box):
    return float(max(box[2] - box[0], box[3] - box[1]))


def center_of(box):
    return (box[0] + box[2]) / 2, (box[1] + box[3]) / 2


def merge_dets(row):
    """추적 결과(윤곽 있음) + 약한 결과 중 같은 종류 추적 상자와 겹치지 않는 것. 윤곽이 없으면 상자를 윤곽으로."""
    out = [{"cls": d["cls"], "conf": d["conf"], "box": d["box"], "poly": d.get("poly") or rect(d["box"])}
           for d in row["yolo"] if d["conf"] >= YOLO_MIN]
    for d in row.get("yolo_low") or []:
        if d["conf"] < YOLO_MIN or any(o["cls"] == d["cls"] and iou(o["box"], d["box"]) >= 0.5 for o in out):
            continue
        out.append({"cls": d["cls"], "conf": d["conf"], "box": d["box"], "poly": d.get("poly") or rect(d["box"])})
    return out


def bbox(poly):
    p = np.asarray(poly, float)
    return [float(p[:, 0].min()), float(p[:, 1].min()), float(p[:, 0].max()), float(p[:, 1].max())]


@dataclass
class Obj:
    name: str
    cls: str
    votes: dict
    box: list
    poly: list
    first_seen: float
    last_seen: float
    seen_now: bool = True
    held_by: str | None = None
    surface: str | None = None
    gone: bool = False
    gone_at: float | None = None
    trail: list = field(default_factory=list)
    view: list | None = None              # 이번 사진에서 이 물건의 윤곽. 모르면 None
    hand_at: object = None                # 잡은 손의 집 안 (x, y, 높이). 손에 붙어 있을 때만, 모르면 None
    placed: str | None = None             # 놓여 있음 줄의 가구. 아니면 None
    held_since: float | None = None       # 잡음 시작 시각(손가락 끝이 닿기 시작한 첫 장). 안 잡았으면 None
    height: float | None = None           # 잡은 물건 높이(m): 손 높이 − 쥔 높이. 물건이 안 보이거나 손 자리를 모르면 None

    @property
    def size(self):
        return size_of(self.box)

    @property
    def center(self):
        return center_of(self.box)


class Memory:
    def __init__(self, object_classes, world, depth=None, step=STEP_S):
        self.object_classes = set(object_classes)
        self.start_n, self.end_n = photos(START_S, step), photos(END_S, step)   # 이어짐 시간을 이 사진 간격의 장 수로
        self.restart_n, self.released = photos(RESTART_S, step), {}            # 놓은 지 RECENT_S초 안에 다시 잡음(12-09)
        self.new_n = photos(NEW_S, step)                                       # 새 물건 이름(12-09, 기본은 start_n과 같음)
        self.world, self.depth, self.cam, self.t = world, depth, None, None
        self.objs: list[Obj] = []
        self.cands: list[dict] = []
        self.count: dict[str, int] = {}
        self.grip: dict[str, tuple] = {}          # 물건 이름 → 물건과 잡은 손을 같이 본 마지막 때의 (손, 손 가운데, 손 앞 거리)
        self.pos: dict = {}                       # 물건 이름 → 집 안 자리(world3d.Spot, 손에 없을 때 본 것)
        self.loose: set[str] = set()              # 손이 닿아서 집 안 자리를 다시 정해야 하는 물건
        self.off: dict[str, int] = {}             # 잡은 물건 → 떨어짐이 이어진 장 수
        self.grab: dict[str, tuple] = {}          # 안 잡은 물건 → (손가락 끝이 닿은 장 수, 첫 장 시각, 닿은 손)
        self.renames: list[tuple] = []            # (시각, 옛 이름, 새 이름)
        self.grip_h: dict[str, float | None] = {}  # 잡은 물건 → 쥔 높이(m). 모르면 None

    # ---------- 한 사진 ----------
    def step(self, row):
        t, kpts = row["t"], row["kpts"]
        self.t, self.cam = t, self.world.at(t)
        dets = sorted((d for d in merge_dets(row) if d["cls"] in self.object_classes), key=lambda d: -d["conf"])
        guesses = {o.name: self._guesses(o, t, kpts) for o in self.objs}
        for o in self.objs:
            o.seen_now = False
        self._candidates(t, self._match(t, dets, guesses, kpts))
        self._one_object_per_hand(kpts)
        for o in self.objs:
            if o.seen_now:
                self._contact(o, kpts)
            else:
                self._unseen(o, t, kpts, row["w"], row["h"])
        for o in self.objs:
            self._after(o, t, kpts)
        for o in self.objs:
            top = max(o.votes, key=o.votes.get)
            if not o.held_by and top != o.cls and o.votes[top] >= RENAME_LEAD * o.votes.get(o.cls, 0.0):
                self._rename(o, top)
        return sorted(self.objs, key=lambda o: o.name)

    def _rename(self, o, cls):
        old = o.name
        self.count[cls] = self.count.get(cls, 0) + 1
        o.name, o.cls = f"{cls}_{self.count[cls]}", cls
        for d in (self.pos, self.off, self.grab, self.grip, self.grip_h):
            if old in d:
                d[o.name] = d.pop(old)
        if old in self.loose:
            self.loose.discard(old)
            self.loose.add(o.name)
        self.renames.append((self.t, old, o.name))

    # (가) 예상
    def _guesses(self, o, t, kpts):
        """이번 사진에서 이 물건이 있을 수 있는 상자들."""
        if o.gone and t - o.gone_at > KEEP_S:
            return []
        v = self._follow_hand(o, t, kpts) if o.held_by else self._redraw(o)
        return [list(o.box)] + ([bbox(v)] if v is not None else [])

    def _follow_hand(self, o, t, kpts):
        """잡은 물건: 마지막 윤곽을 잡은 손이 움직인 만큼 옮김(손이 카메라에서 멀어진 만큼 작게). 아니면 None."""
        side, g = o.held_by, self.grip.get(o.name)
        if not side or not hand_seen(kpts, side) or g is None or g[0] != side:
            return None
        hc, z = np.array(hand_center(kpts, side)), self._hand_z(t, kpts, side)
        s = g[2] / z if g[2] and z else 1.0
        return ((np.asarray(o.poly, float) - g[1]) * s + hc).tolist()

    def _redraw(self, o):
        """손에 안 든 물건: 집 안 자리를 지금 카메라로 다시 그림(카메라가 다가간 만큼 크게). 사진 밖·모름이면 None."""
        p, then = self.pos.get(o.name), self.world.at(o.last_seen)
        if p is None or o.name in self.loose or self.cam is None or then is None:
            return None
        q = (*p.xy, p.height)
        if not self.cam.sees(q) or then.project(q) is None:
            return None
        s = then.depth(q) / self.cam.depth(q)
        return ((np.asarray(o.poly, float) - then.project(q)) * s + self.cam.project(q)).tolist()

    def _under_fingertips(self, o, d, kpts):
        """잡은 물건이고, 잡은 손 손가락 끝 TIPS_MIN개가 이 상자에 닿음."""
        side = o.held_by
        return bool(side) and hand_seen(kpts, side) and tips_on(kpts, side, d["poly"], size_of(d["box"])) >= TIPS_MIN

    # (나) 짝짓기
    def _match(self, t, dets, guesses, kpts):
        """상자를 예상과 가장 많이 겹치는 물건에 하나씩. 남은 상자 중 물건 자리인 것은 표만, 나머지는 후보로."""
        pairs = []
        for i, d in enumerate(dets):
            for o in self.objs:
                s = max((iou(g, d["box"]) for g in guesses[o.name]), default=0.0)
                if s < MATCH_IOU and self._under_fingertips(o, d, kpts):
                    s = MATCH_IOU
                if s >= MATCH_IOU:
                    pairs.append((s, i, o))
        pairs.sort(key=lambda x: -x[0])
        taken = set()
        for s, i, o in pairs:
            if i not in taken and not o.seen_now:
                self._assign(o, dets[i], t)
                taken.add(i)
        left = []
        for i, d in enumerate(dets):
            if i in taken:
                continue
            near = [(s, o) for s, j, o in pairs if j == i]
            if near:
                o = max(near, key=lambda x: x[0])[1]
                o.votes[d["cls"]] = o.votes.get(d["cls"], 0.0) + d["conf"]
            else:
                left.append(d)
        return left

    def _candidates(self, t, dets):
        hit = set()
        for d in dets:
            best = max(((iou(c["box"], d["box"]), i) for i, c in enumerate(self.cands)), default=(0.0, None))
            if best[0] < MATCH_IOU:
                self.cands.append({"votes": {d["cls"]: d["conf"]}, "box": d["box"], "poly": d["poly"], "n": 1, "t0": t})
                hit.add(len(self.cands) - 1)
                continue
            c = self.cands[best[1]]
            c["votes"][d["cls"]] = c["votes"].get(d["cls"], 0.0) + d["conf"]
            if best[1] not in hit:
                c["n"] += 1
                c["box"], c["poly"] = d["box"], d["poly"]
                hit.add(best[1])
        keep = []
        for i, c in enumerate(self.cands):
            if i not in hit:
                continue
            if c["n"] >= self.new_n:
                cls = max(c["votes"], key=c["votes"].get)
                held = [o for o in self.objs if o.cls == cls and o.held_by and not o.seen_now and not o.gone]
                if held:                                   # 손에 든 채 안 보이던 같은 종류가 손 없는 곳에 나타남: 내려놓은 그 물건
                    self._put_down_elsewhere(max(held, key=lambda o: o.last_seen), c, t)
                    continue
                self.count[cls] = self.count.get(cls, 0) + 1
                o = Obj(f"{cls}_{self.count[cls]}", cls, dict(c["votes"]), c["box"], c["poly"], c["t0"], t)
                o.trail.append((t, *o.center))
                self.objs.append(o)
            else:
                keep.append(c)
        self.cands = keep

    def _put_down_elsewhere(self, o, c, t):
        o.box, o.poly, o.last_seen, o.seen_now = c["box"], c["poly"], t, True
        for k, v in c["votes"].items():
            o.votes[k] = o.votes.get(k, 0.0) + v
        o.gone, o.gone_at = False, None
        o.trail.append((t, *o.center))
        o.held_by, o.held_since = None, None
        for d in (self.off, self.grip, self.grip_h, self.grab):
            d.pop(o.name, None)
        self.loose.add(o.name)

    def _assign(self, o, d, t):
        o.box, o.poly, o.last_seen, o.seen_now = d["box"], d["poly"], t, True
        o.votes[d["cls"]] = o.votes.get(d["cls"], 0.0) + d["conf"]
        o.gone, o.gone_at = False, None
        o.trail.append((t, *o.center))

    def _one_object_per_hand(self, kpts):
        """한 손은 물건 하나만 잡는다: 잡은 물건이 안 보이는데 그 손 손가락 끝 TIPS_MIN개가 손에 안 든 다른 물건에 닿으면
        그 물건이 잡고 있던 물건이다(YOLO가 놓친 사이 다른 이름으로 새로 생긴 것). 둘을 하나로 합친다."""
        for o in list(self.objs):
            if o.held_by or not o.seen_now:
                continue
            tips = {s: tips_on(kpts, s, o.poly, o.size) for s in SIDES if hand_seen(kpts, s)}
            on = [s for s in tips if tips[s] >= TIPS_MIN]
            side = max(on, key=tips.get) if on else None
            y = next((y for y in self.objs if side and y.held_by == side and not y.seen_now), None)
            if y is None:
                continue
            y.box, y.poly, y.last_seen, y.seen_now = o.box, o.poly, o.last_seen, True
            for k, v in o.votes.items():
                y.votes[k] = y.votes.get(k, 0.0) + v
            y.gone, y.gone_at = False, None
            y.trail.append((self.t, *y.center))
            self.objs.remove(o)
            for d in (self.pos, self.off, self.grip_h, self.grip, self.grab):
                d.pop(o.name, None)
            self.loose.discard(o.name)

    # (다) 보인 물건: 잡음·손 뗌
    def _contact(self, o, kpts):
        o.surface = self._surface(o)
        tips = {s: tips_on(kpts, s, o.poly, o.size) for s in SIDES if hand_seen(kpts, s)}
        on = [s for s in tips if tips[s] >= TIPS_MIN]
        rank = lambda s: (tips[s], hand_score(kpts, s))          # 손가락 끝 수가 같으면 점수 높은 손(겹쳐 찍힌 가짜 손 말고)
        if not o.held_by:
            if not on:
                self.grab.pop(o.name, None)
                return
            n, t0, _ = self.grab.get(o.name, (0, self.t, None))
            self._grab_step(o, kpts, n, t0, max(on, key=rank))
            return
        n = tips.get(o.held_by)
        away = n is None or (n == 0 and box_dist(o.box, hand_center(kpts, o.held_by)) > HAND_NEAR * o.size)
        if away and on:                                   # 잡은 손이 떨어졌는데 다른 손이 잡고 있음: 그 손이 잡은 손
            o.held_by, away = max(on, key=rank), False
        self.off[o.name] = self.off.get(o.name, 0) + 1 if away else 0
        if self.off[o.name] >= self.end_n:
            o.held_by, o.held_since = None, None
            self.released[o.name] = self.t
            self.off.pop(o.name, None)
            self.grip_h.pop(o.name, None)

    def _grab_step(self, o, kpts, n, t0, side):
        p, hp = self.pos.get(o.name), self._hand_point(self.t, kpts, side)
        if p is not None and hp is not None and o.name not in self.loose                 and np.hypot(*(np.asarray(hp[:2]) - p.xy)) > self.world.margin + CARRY_EXTRA:
            self.grab.pop(o.name, None)          # 사진에서는 겹쳐도 집 안에서 손이 물건 자리와 멀다: 앞을 지나간 손
            return
        if n + 1 < (self.restart_n if t0 - self.released.get(o.name, float("-inf")) < RECENT_S else self.start_n):
            self.grab[o.name] = (n + 1, t0, side)
            return
        self.grab.pop(o.name, None)
        self._grip_height(o, kpts, side)
        o.held_by, o.held_since, self.off[o.name] = side, t0, 0

    def _grip_height(self, o, kpts, side):
        """잡는 순간 물건이 자리 고정으로 윗면 위에 있었으면 쥔 높이 = 손 높이 − 그 윗면 높이. 아니면 None."""
        p, hp = self.pos.get(o.name), self._hand_point(self.t, kpts, side)
        on = p is not None and p.surface and o.name not in self.loose
        self.grip_h[o.name] = float(hp[2] - p.height) if on and hp is not None else None

    def _surface(self, o):
        """손에 안 든 자리 고정 물건은 기억한 가구, 아니면 상자 바닥 광선이 닿은 트윈 가구. 모르면 None."""
        if not o.held_by and o.name in self.pos and o.name not in self.loose:
            return self.pos[o.name].surface
        s = self.spot(o.box)
        return s.surface if s is not None else None

    # 안 보인 물건
    def _unseen(self, o, t, kpts, w, h):
        if o.held_by:
            if hand_seen(kpts, o.held_by):
                o.trail.append((t, *hand_center(kpts, o.held_by)))
            return
        g = self.grab.get(o.name)
        if g is not None:                                 # 손가락 끝 아래에서 사라짐: 그 손이 보이면 잡음 장으로 센다
            if hand_seen(kpts, g[2]):
                self._grab_step(o, kpts, g[0], g[1], g[2])
                if o.held_by:
                    return
            else:
                self.grab.pop(o.name, None)
        if o.gone or t - o.last_seen < GONE_S - 1e-6:
            return
        p = self.pos.get(o.name)
        if p is not None and self.cam is not None:
            here = self.cam.sees((*p.xy, p.height))
        else:
            here = 0 <= o.center[0] <= w and 0 <= o.center[1] <= h
        if here:
            o.gone, o.gone_at = True, t

    # 이번 사진의 윤곽·손 자리·놓여 있음·집 안 자리
    def _after(self, o, t, kpts):
        side = o.held_by if o.held_by and hand_seen(kpts, o.held_by) else None
        if o.seen_now and side:
            self.grip[o.name] = (side, np.array(hand_center(kpts, side)), self._hand_z(t, kpts, side))
        elif o.seen_now or not o.held_by:
            self.grip.pop(o.name, None)
        if o.gone:
            o.view = None
        elif o.seen_now:
            o.view = o.poly
        else:
            o.view = self._follow_hand(o, t, kpts) if o.held_by else self._redraw(o)
        # 손가락을 뗀 손(떨어짐을 세는 중)은 물건에 없으니 손 자리를 물건 자리로 안 씀
        o.hand_at = self._hand_point(t, kpts, side) if side and not self.off.get(o.name) else None
        in_hand = o.held_by and not self.off.get(o.name)           # 손 뗌 시각은 떨어진 첫 장(원칙 7): 세는 동안은 손에 없음
        s = self._placed_in_hand(o) if in_hand else None
        o.placed = s["type"] if s else None if in_hand else o.surface
        g = self.grip_h.get(o.name)
        o.height = None if o.hand_at is None or not o.seen_now else float(o.hand_at[2]) - (g or 0.0)
        if o.held_by:
            self.loose.add(o.name)
        elif o.seen_now and not o.gone and (o.name not in self.pos or o.name in self.loose):
            s = self.spot(o.box)
            if s is not None and s.surface:
                self.pos[o.name] = s
                self.loose.discard(o.name)

    # ---------- 집 안 계산 ----------
    def spot(self, box):
        if self.cam is None:
            return None
        return self.cam.place((box[0] + box[2]) / 2, box[3], self.world.margin)

    def _placed_in_hand(self, o):
        """잡은 물건: «손 높이 − 쥔 높이»가 손 아래 윗면 높이 ± PLACE_TOL이면 그 가구 윗면. 모르면 None."""
        g = self.grip_h.get(o.name)
        if g is None or o.hand_at is None:
            return None
        bottom = o.hand_at[2] - g
        under = [s for s in self.world.surfaces if in_rect(s, o.hand_at[:2], self.world.margin)
                 and abs(bottom - s["height"]) <= PLACE_TOL]
        return min(under, key=lambda s: abs(bottom - s["height"])) if under else None

    def _hand_point(self, t, kpts, side):
        """손 21점의 집 안 자리(깊이 지도). 모르면 None."""
        if self.depth is None or self.cam is None:
            return None
        b = HAND_BASE[side]
        p = self.depth.patch(t, np.asarray(kpts, float)[b:b + 21, :2])
        return None if p is None or p[2] < 0 else p          # 바닥(높이 0) 아래 손은 있을 수 없음: 깊이 틀림

    def _hand_z(self, t, kpts, side):
        """손이 카메라 앞으로 몇 m. 모르면 None."""
        p = self._hand_point(t, kpts, side)
        return None if p is None else self.cam.depth(p)
