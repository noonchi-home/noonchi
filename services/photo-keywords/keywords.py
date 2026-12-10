"""모델 결과(raw/*.jsonl) → 물건 이름 잇기 → 사진마다 키워드 → 0.5초 이어짐 규칙으로 start·end 줄 (plan-keyword-rules.md 작업 4).

0.5초(START_S·END_S)는 사진 간격에 맞춰 장 수로 바꾼다(0.1초 간격 5장, 12-08 전에는 늘 5장).

    python keywords.py --out ../../../../runtime/pilot-out/gpu-2차/out2/tracktrack

판정(마심 등)은 하지 않는다. 줄 형식은 판단 글(src/brain/keyword/text.ts)과 같은 {주어}{관계}{대상}.
"""
import argparse
import json
from pathlib import Path

import numpy as np

from common import FURNITURE, INOUT_THR, KPT_THR, OBJECTS, OUT, lips, mouth_center, poly_dist, read_raw
from keywords_rules import BODY_END_S, END_S, RECENT_S, RESTART_S, START_S, STEP_S, photos
from body import trunk
from motion import Carry, height_lines
from objects import Memory, merge_dets


def word(cls):
    return cls.replace(" ", "_")


def line(a, rel, b=None):
    return f"{{{a}}}{{{rel}}}" + (f"{{{b}}}" if b else "")


def eyes_seen(kpts):
    """두 눈(RTMW 1·2번)이 모두 KPT_THR 이상."""
    return kpts is not None and all(kpts[i][2] >= KPT_THR for i in (1, 2))


def photo_atoms(row, objs):
    """이번 사진의 키워드 묶음."""
    kpts, out = row["kpts"], set()
    dets = merge_dets(row)
    if not any(d["cls"] == "person" for d in dets):
        out.add(line("person", "not_visible"))       # 사람 감지 없음(5장 이어지면 줄)
    mc = mouth_center(kpts)
    for o in objs:
        if o.gone:
            continue
        if o.held_by:                        # 손이 닿아 있으면 잡고 있음(식탁 위든 공중이든, 12-06 결정)
            out.add(line("person", "holding", o.name))
        if o.placed:
            out.add(line(o.name, "placed_on", word(o.placed)))
        # 물건 윤곽은 이번 사진 윤곽(view)만 본다: YOLO가 못 찾아도 기억으로 그린 자리(12-07)
        if mc and o.held_by and o.view and any(poly_dist(o.view, x, y) >= 0 for x, y in lips(kpts)):
            out.add(line("person", "mouth_on", o.name))   # 잡은 물건 윤곽 안에 입술 점(닿음, 12-07 3회차; 전 12-06 입 가운데)
    g = row.get("gaze")
    if g and g["inout"] >= INOUT_THR:
        # 두 눈이 안 보이면(뒤돌아 있음) 머리 방향으로 대충 본 것: 가구만(12-06)
        named = [(o.view, o.name) for o in objs if o.view and not o.gone] if eyes_seen(kpts) else []
        named += [(d["poly"], word(d["cls"])) for d in dets if d["cls"] in FURNITURE]
        for poly, name in named:
            if poly_dist(poly, g["x"], g["y"]) >= 0:
                out.add(line("person", "looking_at", name))
    return out


def gaze_unknown(row, objs, on):
    """켜진 바라봄 줄 중 이번 사진에서 «모름»인 것(12-04 «시선 사진 밖 = 모름» (12-08)).
    시선 결과가 없거나 화면 안 확신이 INOUT_THR 미만이면 전부, 두 눈이 안 보이면(가구만 판단) 물건 바라봄.
    사람이 안 보이면 모름이 아니라 볼 사람이 없음: 하나도 안 붙잡는다(카메라가 돌아 안 보일 때는 person_keep이 붙잡음)."""
    if not any(d["cls"] == "person" for d in merge_dets(row)):
        return set()
    looks = {a for a in on if a.startswith("{person}{looking_at}{")}
    g = row.get("gaze")
    if not g or g["inout"] < INOUT_THR:
        return looks
    if not eyes_seen(row["kpts"]):
        names = {o.name for o in objs}
        return {a for a in looks if a[len("{person}{looking_at}{"):-1] in names}
    return set()


PLACE_HIDE_M = 0.5   # 자리 앞 이만큼(m) 더 가까운 깊이가 있으면 가려짐(벽·문틀). 12-08 정한 값, 실험 안 함


def place_seen(cam, depth_px, q, margin=PLACE_HIDE_M, half=0.0):
    """집 안 자리 q가 이번 사진에 보이나: 사진 안이고 좌우 끝에서 half픽셀 넘게 안쪽(몸이 반 넘게 잘리면 YOLO가 못 찾음),
    그 픽셀 깊이가 자리보다 margin(m) 넘게 가깝지 않음(가림 없음). depth_px(u, v): 그 픽셀의 깊이(카메라 길 단위,
    cam.s를 곱하면 m) 또는 None(모르면 가림 없음으로 본다)."""
    p = cam.project(q)
    if p is None or not (half <= p[0] < cam.w - half and 0 <= p[1] < cam.h):
        return False
    d = depth_px(*p)
    return d is None or (cam.depth(q) - d) * cam.s <= margin


class Gone:
    """사람이 안 보이게 된 까닭을 사라진 첫 사진에서 한 번 정한다(12-08): 걷다가 사라졌거나 마지막 자리가 보이면
    «left»(떠남), 아니면 «away»(카메라가 다른 곳을 봄 = 모름). away 동안 카메라가 돌아와 빈 자리를 보면 그때부터 left.
    사진마다 다시 정하면 걸어 나간 사람을 따라 카메라가 돌 때 떠남이 모름으로 바뀐다(kw-water2 47.0초)."""

    def __init__(self):
        self.kind, self.walking = None, False

    def step(self, person, seen=False, walking=False):
        """person: 이번 사진에 사람이 있나. seen: 마지막 자리가 보이나(사람이 없을 때만 씀). walking: 사람이 걷는 중인가
        (사람이 있을 때만 씀). 돌려줌: None·"left"·"away"."""
        if person:
            self.kind, self.walking = None, walking
        elif self.kind is None:
            self.kind = "left" if self.walking or seen else "away"
        elif self.kind == "away" and seen:
            self.kind = "left"
        return self.kind


WALK_MPS = 0.6  # 서 있는 사람의 몸통이 이보다 빠르면(m/s) 걷는 중: 바라봄을 안 친다(12-08). 처음에는 0.5초 전 한 장과 비교해 0.7이었으나
                 # 깊이가 사진마다 흔들려 서서 책 읽는 kw-reenter 53~55초가 0.45~0.71, 천천히 걷는 51.5~52.4초가 0.24~0.66으로 겹침 → 직선 기울기로 바꾸고
                 # 문턱 0.5·0.6·0.7을 해 봄: 0.5는 서서 읽기 시작을 1.1초 늦춤, 0.7은 kw-reenter 헛줄 하나 더 — 0.6(정답 바라봄 사진 596장의 95%가 0.46 아래)
WALK_WIN = 1.0   # 빠르기를 재는 시간(초): 지난 이만큼의 몸통 자리에 직선을 맞춘 기울기
WALK_SPAN = 0.7  # 지난 자리가 WALK_WIN × 이만큼 넘게 펼쳐져야 잼(0.1초 간격 8장, 0.5초 간격 3장, 1초 간격 2장)


class Walk:
    """몸통 집 안 자리(깊이)로 걷는 중인지 본다."""

    def __init__(self):
        self.hist = []

    def step(self, t, q):
        """q: 몸통 집 안 자리 (x, y, 높이) 또는 None(사람이 없거나 깊이 모름). 걷는 중이면 True, 모르면 False."""
        if q is None:
            return False
        self.hist = [(s, p) for s, p in self.hist if t - s <= WALK_WIN + 1e-6] + [(t, np.asarray(q[:2], float))]
        if len(self.hist) < 2 or t - self.hist[0][0] < WALK_SPAN * WALK_WIN - 1e-6:
            return False
        ts, xy = np.array([s for s, _ in self.hist]), np.array([p for _, p in self.hist])
        return float(np.hypot(np.polyfit(ts, xy[:, 0], 1)[0], np.polyfit(ts, xy[:, 1], 1)[0])) > WALK_MPS


def person_keep(on, atoms, seen):
    """사람이 안 보이는 사진: 마지막 자리가 보이면(seen) 그대로(«안 보임»을 세고 사람 줄은 끝을 셈),
    안 보이면 카메라가 다른 곳을 비춘 것 = 모름 — 켜진 사람 줄은 끝 세기에서 빼고, 새 «안 보임»은 안 쓴다(12-08).
    이미 켜진 «안 보임»은 그대로 이어 센다(사람이 잘못 잡힌 한 장들이 끝 세기에 쌓이지 않게)."""
    nv = line("person", "not_visible")
    if seen:
        return set(), atoms
    return {a for a in on if a.startswith("{person}") and a != nv}, atoms if nv in on else atoms - {nv}


def photo_step(rows):
    """사진 간격(초): 이웃한 사진 시각 차이의 가운데 값. 사진이 한 장이면 STEP_S."""
    ts = [r["t"] for r in rows]
    return round(float(np.median(np.diff(ts))), 3) if len(ts) > 1 else STEP_S


class Debounce:
    """start_n장 이어지면 start(시각 = 이어진 첫 장), end_n장 안 나오면 end(시각 = 안 나온 첫 장). 기본은 0.1초 간격의 0.5초(5장).
    body_end_n: 바라봄 말고 다른 줄이 끝나려면 안 나와야 하는 장 수(없으면 end_n, 12-08 BODY_END_S).
    since: 물건 기억이 이미 5장을 기다려 정한 상태(잡음)는 그 시작 시각을 준다.
    keep: 이번 사진에서 «모름»인 켜진 줄 — 안 나온 장으로 세지 않는다(끝 세기를 멈춤).
    restart_n: 같은 줄이 끝난 지 recent_s초 안에 다시 시작하려면 이어져야 하는 장 수(없으면 start_n, 12-09 RESTART_S)."""

    def __init__(self, start_n=photos(START_S), end_n=photos(END_S), body_end_n=None, restart_n=None, recent_s=RECENT_S):
        self.start_n, self.end_n = start_n, end_n
        self.body_end_n = end_n if body_end_n is None else body_end_n
        self.restart_n, self.recent_s = (start_n if restart_n is None else restart_n), recent_s
        self.on, self.run, self.miss, self.ended = {}, {}, {}, {}

    def step(self, t, atoms, since=None, keep=frozenset()):
        ev = []
        for a in sorted(atoms):
            self.miss.pop(a, None)
            if a in self.on:
                continue
            n, t0 = self.run.get(a, (0, t))
            if n + 1 >= (self.restart_n if t0 - self.ended.get(a, float("-inf")) < self.recent_s else self.start_n):
                t0 = (since or {}).get(a, t0)
                self.on[a] = t0
                self.run.pop(a, None)
                ev.append((t0, "start", a))
            else:
                self.run[a] = (n + 1, t0)
        for a in [a for a in self.run if a not in atoms]:
            del self.run[a]
        for a in [a for a in self.on if a not in atoms and a not in keep]:
            n, t0 = self.miss.get(a, (0, t))
            if n + 1 >= (self.end_n if "{looking_at}" in a else self.body_end_n):
                del self.on[a]
                self.miss.pop(a, None)
                self.ended[a] = t
                ev.append((t0, "end", a))
            else:
                self.miss[a] = (n + 1, t0)
        return ev

    def ongoing(self):
        return sorted((t0, a) for a, t0 in self.on.items())


def memory_for(rows, world, step=STEP_S):
    """world: 카메라 길 폴더(twin_pose.npz, 있으면 depth.npz). 집 안 자리로 물건을 잇는다(objects.Memory). step: 사진 간격(초)."""
    from depth3d import Depth
    from world3d import World
    w, h = rows[0]["w"], rows[0]["h"]
    depth = Depth(world, w, h) if (Path(world) / "depth.npz").exists() else None
    return Memory(OBJECTS, World(world, w, h), depth, step)


def body_for(mem):
    """자세(body.Body). 앉은 가구는 카메라에서 엉덩이 쪽으로 그은 직선으로 찾는다."""
    from body import Body

    def ray(t, pts):
        cam = mem.world.at(t)
        return None if cam is None else cam.ray(*np.mean(np.asarray(pts, float), 0))
    return Body(mem.world.seats, mem.world.margin, ray)


def run(raw_path, out_dir, world, camera_view=False):
    rows = read_raw(raw_path)
    step = photo_step(rows)
    mem, deb, ev = memory_for(rows, world, step), Debounce(photos(START_S, step), photos(END_S, step), photos(BODY_END_S, step),
                                                       photos(RESTART_S, step)), []
    body, walk, gone = body_for(mem), Walk(), Gone()
    carry = Carry(mem.world.margin) if mem.depth is not None else None
    objs, heights, place, half = [], {}, None, 0.0   # place: 사람이 마지막으로 보인 집 안 자리(몸통 점 깊이), half: 그때 몸 폭 절반(픽셀)
    for row in rows:
        n = len(mem.renames)
        objs = mem.step(row)
        ev += [(t, "rename", line(a, "renamed_to", b), row["t"]) for t, a, b in mem.renames[n:]]   # 판정 AI에 이름 바꿈을 알림(12-07 2회차)
        atoms = photo_atoms(row, objs) | body.step(row["t"], row["kpts"])
        if carry:
            pts = trunk(row["kpts"]) if row["kpts"] is not None else []
            atoms |= carry.step(objs, mem.depth.patch(row["t"], pts) if pts else None)
        since = {line("person", "holding", o.name): o.held_since for o in objs if o.held_by and o.held_since is not None}
        pkeep, walking = set(), False
        people = [d["box"] for d in merge_dets(row) if d["cls"] == "person"]
        if people:
            pts = trunk(row["kpts"]) if row["kpts"] is not None and mem.depth is not None else []
            q = mem.depth.patch(row["t"], pts) if pts else None
            place = q if q is not None else place
            b = max(people, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
            if b[0] > 1 and b[2] < row["w"] - 1:          # 좌우 끝에 안 잘린 상자로만 몸 폭을 잰다
                half = (b[2] - b[0]) / 2
            walking = walk.step(row["t"], q) and body.last == "standing"
            gone.step(True, walking=walking)
        elif camera_view and place is not None and mem.depth is not None and (cam := mem.world.at(row["t"])) is not None:
            seen = place_seen(cam, lambda u, v: mem.depth.at_pixel(row["t"], u, v), place, half=half)
            pkeep, atoms = person_keep(deb.on, atoms, gone.step(False, seen=seen) == "left")
        if walking:                                   # 걷는 중: 바라봄 없음(모름도 아님)
            atoms = {a for a in atoms if not a.startswith("{person}{looking_at}{")}
        ev += [(t, k, a, row["t"]) for t, k, a in deb.step(row["t"], atoms, since, (set() if walking else gaze_unknown(row, objs, deb.on)) | pkeep)]
        for o in objs:
            if o.height is not None:
                heights.setdefault(o.name, []).append((row["t"], o.height))
    ts = [r["t"] for r in rows]
    for t0, t1, a, first, last in height_lines(heights, step=step, detect=True):   # 올라감·내려감: 0.5초 창이 이어짐 규칙을 대신함
        done = next((t for t in ts if t > last + 1e-9), round(last + step, 3))     # 끝을 아는 사진 = 움직임을 마지막으로 잡은 다음 사진
        ev += [(t0, "start", a, max(first, t0)), (t1, "end", a, done)]
    ev.sort(key=lambda e: (e[0], e[1] != "end", e[2]))
    res = {"video": Path(raw_path).stem, "photos": len(rows), "step": step, "end": round(rows[-1]["t"] + step, 3),
           "objects": [{"name": o.name, "cls": o.cls, "votes": {k: round(v, 2) for k, v in o.votes.items()},
                        "first_seen": o.first_seen, "last_seen": o.last_seen, "gone_at": o.gone_at} for o in objs],
           "events": [{"t": t, "kind": k, "atom": a, "known": kn} for t, k, a, kn in ev],   # known: 그 줄을 알게 된 사진 시각(12-08 간격 실험)
           "ongoing": [{"since": t, "atom": a} for t, a in deb.ongoing()]}
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    txt = [f"{t:5.1f}초 {k:5s} {a}" for t, k, a, _ in ev] + [f"[ongoing] {a} since {t:.1f}초" for t, a in deb.ongoing()]
    (out_dir / f"{res['video']}.txt").write_text("\n".join(txt) + "\n", encoding="utf-8")
    (out_dir / f"{res['video']}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(OUT), help="raw/ 가 있는 결과 폴더. keywords/ 에 쓴다")
    ap.add_argument("--world", required=True, help="카메라 길 폴더(twin_pose.npz). 집 안 자리로 잇고 keywords-3d/ 에 쓴다")
    ap.add_argument("--camera-view", action="store_true", help="사람이 안 보이게 된 까닭(떠남·카메라가 돎)을 가림(12-08). 기본 끔: "
                    "VGGT 카메라 길로는 걸어 나감 3번(kw-water2·kw-tv·kw-reenter)을 카메라가 돎으로 잘못 가림")
    a = ap.parse_args()
    out = Path(a.out)
    dst = out / "keywords-3d"
    for raw in sorted((out / "raw").glob("*.jsonl")):
        res = run(raw, dst, a.world, a.camera_view)
        print(f"== {res['video']} (사진 {res['photos']}장) 물건: {', '.join(o['name'] for o in res['objects'])}")
        print((dst / f"{res['video']}.txt").read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
