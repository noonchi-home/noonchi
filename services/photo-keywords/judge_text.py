"""판정 AI 시험지: 키워드(우리 것 또는 정답)를 2초마다 앱 판단 글 모양으로 바꾼다 (judge-plan.md).

    python judge_text.py --keywords ours|answer --out <시험지.jsonl>

글 모양은 앱 main `src/brain/keyword/text.ts` KeywordGraph와 같다: 최근 10초의 «HH:MM:SS start|end <줄>»(시각 차례),
그다음 지금 이어지는 줄 «[ongoing] <줄> since HH:MM:SS (Ns)»(시작 차례). 시각은 영상 처음 = 00:00:00.
낱말은 앱 낱말로 바꾼다(to_app). 우리 낱말은 살리고 시험용 앱 사본(judge-app.patch)이 읽는다(12-07 결정).
방·TV는 두 키워드에 똑같이 정답을 넣는다(12-07 결정: 장소는 정답을 넣음): 사람 방 = answers/rooms.json
(사람이 보일 때만), 물건 방 = 놓인 가구의 도면 방 또는 손에 있으면 사람 방, TV = kw-tv 정답 시각의 켜짐·꺼짐.
`(new)` 표시는 판정 AI 실행기(앱 TriggerPicker)가 붙인다.
"""
import argparse
import json
import re
from functools import lru_cache
from pathlib import Path

import numpy as np

from common import RUNTIME

HERE = Path(__file__).resolve().parent
ANSWERS = HERE.parent / "answers"
KW = RUNTIME / "pilot-out" / "prep-r7"   # 우리 키워드(12-08 준비 작업 10번 키워드 고치기 세 번 + kw-tv 카메라 길을 세 토막으로 바로잡음, 네 영상). 전: prep-r6, prep-r5(6번), final-r3, kw-s3는 s3-r4
VIDEOS = ["kw-water2", "kw-tv", "kw-reenter", "kw-s3"]
FSM = {"kw-reenter": "fsm1", "kw-tv": "fsm2", "kw-water2": "fsm3", "kw-s3": "fsm3-gaze"}   # answer-days.md 날 차례(2·3·4일), kw-s3는 fsm3 + 시선 타이머 화살표(answers/fsm.json, 12-08)
WINDOW = 10.0   # 앱 KeywordGraph windowMs 기본값
EVERY = 2.0     # 판단 간격(앱과 같음)
STEP = 0.1      # 키워드 사진 간격
TV = "tv_living"
# 도면 방 id → 앱 방 낱말(main src/world/vocab.ts ROOMS)
APP_ROOM = {"living": "living_room", "kitchen": "kitchen", "bath_west": "bathroom", "bath_center": "bathroom", "bath_east": "bathroom",
            "bed_sw": "bedroom", "bed_se": "bedroom", "bed_ne": "bedroom", "entrance": "entrance", "vestibule": "entrance"}
VESSELS = ("cup", "bottle")   # 앱 마실 그릇(vessel) 중 우리 낱말에 있는 것
REL = re.compile(r"^\{([^}]+)\}\{([^}]+)\}(?:\{([^}]+)\})?$")


def clock(t):
    s = int(np.floor(t + 1e-9))
    return f"{s // 3600:02d}:{s // 60 % 60:02d}:{s % 60:02d}"


def atom(s, r, o=None):
    return f"{{{s}}}{{{r}}}" + (f"{{{o}}}" if o is not None else "")


def to_app(a):
    """앱 낱말로(12-07 결정): 식탁 의자 → chair. 우리 낱말(carrying·looking_at·가구 없는 standing_at·moving_up·moving_down)은
    그대로 둔다 — 시험용 앱 사본(pilot/judge-app.patch)이 읽는다. 싱크대에 넣음은 hand_put."""
    return a.replace("{sitting_on}{dining_chair}", "{sitting_on}{chair}")


def hand_put(spans):
    """컵·병을 손에서 싱크대 조리대에 놓으면 «싱크대에 넣음»(앱 {cup}{inside}{sink} (12-07)).
    손에서 놓음 = 그 놓임 앞에서 그 물건의 가장 늦게 끝난 줄이 사람이 든 줄. 조리대에 원래 있던 컵이 다시 보이는 것은 아니다."""
    out = []
    for a, s, e in spans:
        m = REL.match(a)
        if m and m.group(2) == "placed_on" and m.group(3) in ("sink_counter", "sink") and m.group(1).rsplit("_", 1)[0] in VESSELS:
            o = m.group(1)
            before = [(e2, a2) for a2, s2, e2 in spans if s2 < s and (a2 == atom("person", "holding", o) or a2.startswith(f"{{{o}}}{{placed_on}}"))]
            if before and max(before)[1] == atom("person", "holding", o):
                a = atom(o, "inside", "sink")
        out.append((a, s, e))
    return out


def our_spans(kw, end):
    """우리 키워드 파일(keywords-3d/<영상>.json)의 start·end를 (줄, 시작, 끝)으로. 끝이 없는 줄은 영상 끝까지. 이름 바꿈 기록은 뺀다."""
    open_, out = {}, []
    for e in sorted(kw["events"], key=lambda e: e["t"]):
        if "{renamed_to}" in e["atom"]:
            continue
        if e["kind"] == "start":
            open_[e["atom"]] = e["t"]
        elif e["atom"] in open_:
            out.append((e["atom"], open_.pop(e["atom"]), e["t"]))
    return out + [(a, t, end) for a, t in open_.items()]


def our_renames(kw):
    """우리 키워드의 이름 바꿈 [(시각, {옛}{renamed_to}{새})] — 판정 AI에 알린다(12-07 결정 (12-08))."""
    return [(e["t"], e["atom"]) for e in kw["events"] if e["kind"] == "rename"]


def answer_spans(ans):
    """정답 키워드(answers/<영상>.json)를 같은 줄 모양으로. 한국어 물건 이름은 종류마다 번호(컵 → cup_1), 여러 물건 중 하나인 정답은 첫째."""
    ids, n = {}, {}
    for ko, cls in ans["objects"].items():
        n[cls] = n.get(cls, 0) + 1
        ids[ko] = f"{cls}_{n[cls]}"
    name = lambda x: ids.get(x, "sofa" if x == "couch" else x)   # 앱 낱말은 sofa
    out = []
    for s in ans["spans"]:
        o = s["o"][0] if isinstance(s["o"], list) else s["o"]
        out.append((atom(name(s["s"]), s["r"], None if o is None else name(o)), s["t"][0], s["t"][1]))
    return join_unknown(out, ans.get("unknown", []))


def join_unknown(spans, unknown):
    """같은 줄 두 구간 사이가 모두 «카메라가 돌아 못 본» 모름(camera_away)이면 한 줄로 잇는다(12-08).
    컵이 얼굴을 가린 것 같은 다른 까닭의 모름은 잇지 않는다."""
    rel = lambda a: REL.match(a).group(2)
    covered = lambda r, a, b: any(u.get("camera_away") and u["r"] == r and u["t"][0] <= a + 1e-6 and b <= u["t"][1] + 1e-6 for u in unknown)
    out = list(spans)
    for x in sorted(spans, key=lambda x: x[1]):
        a, s, e = x
        prev = next((p for p in out if p[0] == a and p[2] <= s and covered(rel(a), p[2], s)), None)
        if prev:
            out[out.index(prev)] = (a, prev[1], e)
            out.remove(x)
    return out


def runs(samples, end):
    """[(시각, 값 또는 None)] → 같은 값이 이어진 (값, 시작, 끝). 한 표본은 다음 표본 시각까지."""
    out, cur = [], None
    for t, v in samples:
        if cur and cur[0] != v:
            out.append((cur[0], cur[1], t))
            cur = None
        if v is not None and cur is None:
            cur = (v, t)
    if cur:
        out.append((cur[0], cur[1], end))
    return out


def active(spans, t):
    return {a for a, s, e in spans if s <= t < e}


def place_spans(spans, person_rooms, furniture_room, end):
    """방 줄: {person}{방}(사람이 보일 때, 정답 방을 알면), {물건}{방}(놓인 가구의 방, 손에 있으면 사람 방)."""
    objs = sorted({m.group(1) for a, _, _ in spans if (m := REL.match(a)) and m.group(2) == "placed_on"} |
                  {m.group(3) for a, _, _ in spans if (m := REL.match(a)) and m.group(2) in ("holding", "carrying")})
    person, things = [], {o: [] for o in objs}
    for t, room in person_rooms:
        now = active(spans, t)
        person.append((t, None if "{person}{not_visible}" in now else room))
        for o in objs:
            put = [REL.match(a).group(3) for a in now if a.startswith(f"{{{o}}}{{placed_on}}")]
            if put:
                things[o].append((t, furniture_room.get("sink_counter" if put[0] == "sink" else put[0])))
            elif any(a in now for a in (atom("person", "holding", o), atom("person", "carrying", o))):
                things[o].append((t, room))
            else:
                things[o].append((t, None))
    out = [(atom("person", r), s, e) for r, s, e in runs(person, end)]
    for o in objs:
        out += [(atom(o, r), s, e) for r, s, e in runs(things[o], end)]
    return out


def tv_spans(switches, end):
    """TV 줄: 켜짐·꺼짐 신호 시각(차례로 켜짐, 꺼짐, …)대로. 신호가 없으면 내내 꺼짐. 값 낱말은 앱 지시문(turned_on·turned_off)."""
    out, t0, on = [], 0.0, False
    for t in switches:
        out.append((atom(TV, "turned_on" if on else "turned_off", "living_room"), t0, t))
        t0, on = t, not on
    return out + [(atom(TV, "turned_on" if on else "turned_off", "living_room"), t0, end)]


def render(spans, T, end, window=WINDOW, renames=(), origin=0.0):
    """T초 판단 글. 바뀐 줄(창 안, 시각 차례; 같은 시각이면 이름 바꿈 → 생김 → 끝남) 다음 지금 이어지는 줄(시작 차례).
    이름 바꿈 줄 «HH:MM:SS rename …»은 앱 신호 코드(EVENT_LINE은 start·end만)가 읽지 않고 판정 AI만 본다."""
    ev = [(t, -1, f"rename {a}") for t, a in renames if T - window <= t <= T] + \
         [(s, 0, f"start {a}") for a, s, e in spans if T - window <= s <= T] + \
         [(e, 1, f"end {a}") for a, s, e in spans if e < end and T - window <= e <= T]
    def timestamp(t):
        return clock((origin + t) % 86400)
    lines = [f"{timestamp(t)} {x}" for t, _, x in sorted(ev, key=lambda x: (x[0], x[1]))]
    now = sorted([(s, a) for a, s, e in spans if s <= T < e])
    lines += [f"[ongoing] {a} since {timestamp(s)} ({int(np.floor(T - s + 0.5))}s)" for s, a in now]
    return "\n".join(lines)


def room_samples(rooms, end):
    """정답 방 구간 → STEP마다 (시각, 방 또는 None)."""
    return [(t, next((r for r, a, b in rooms if a <= t < b), None)) for t in np.round(np.arange(0, end, STEP), 1).tolist()]


@lru_cache(maxsize=1)
def furniture_rooms():
    """가구 종류 → 앱 방 낱말(도면 floorplan.json의 방 안에 가구 가운데가 있는 방)."""
    import cv2

    from world3d import HOME, load_seats, load_surfaces
    plan = json.loads((HOME / "floorplan.json").read_text(encoding="utf-8"))
    rooms = [(r["id"], np.asarray(r["polygon"], dtype=np.float32)) for r in plan["rooms"]]
    out = {}
    for f in load_surfaces() + load_seats():
        center = tuple(float(x) for x in f["center"][:2])
        room = next((name for name, path in rooms if cv2.pointPolygonTest(path, center, False) >= 0), None)
        out.setdefault(f["type"], APP_ROOM.get(room, "unknown"))
    return out


def current_state(primary, T):
    """[Current state]: 직전 판단(T−2초)까지의 정답 상태 중 «모름»이 아닌 마지막 것, 없으면 idle."""
    last = "idle"
    for a, b, s in primary:
        if a <= T - EVERY and s != "unknown":
            last = s
    return last


def current_of(day, T):
    """영상 정답 상태 → [Current state]. 활동이 둘 이상이면(kw-s3) 활동마다 아는 마지막 상태의 목록, 하나도 모르면 idle."""
    if "activities" not in day:
        return current_state(day["primary"], T)
    known = [s for d in day["activities"].values() if (s := current_state(d["primary"], T)) != "idle"]
    return known or "idle"


def all_spans(video, keywords, kw, end):
    """판단 글에 넣는 줄 전부 [(줄, 시작, 끝)](키워드 + 방 + TV)와 이름 바꿈."""
    ans = json.load(open(ANSWERS / f"{video}.json", encoding="utf-8"))
    spans = our_spans(kw, end) if keywords == "ours" else answer_spans(ans)
    renames = our_renames(kw) if keywords == "ours" else []
    rooms = json.load(open(ANSWERS / "rooms.json", encoding="utf-8"))[video]
    places = place_spans(spans, room_samples(rooms, end), furniture_rooms(), end)
    spans = [(to_app(a), s, e) for a, s, e in hand_put(spans)] + places
    spans += tv_spans([e["t"] for e in ans.get("events", []) if e["what"].startswith("TV")], end)
    return spans, renames


def video_end(kw):
    return round(kw.get("end", kw["photos"] * STEP), 1)   # 영상 끝: 결과의 end(마지막 사진 + 사진 간격), 옛 결과는 사진 수 × 0.1초


def question(video, states, T, text):
    return {"video": video, "t": T, "fsm": FSM[video], "current": current_of(states, T), "text": text}


def sheet(video, keywords, every=EVERY, kw_dir=KW):
    kw = json.load(open(Path(kw_dir) / "keywords-3d" / f"{video}.json", encoding="utf-8"))
    end = video_end(kw)
    spans, renames = all_spans(video, keywords, kw, end)
    states = json.load(open(ANSWERS / "states.json", encoding="utf-8"))[video]
    return [question(video, states, T, render(spans, T, end, renames=renames)) for T in np.round(np.arange(every, end, every), 1).tolist()]


def known_by(kw, T, done=None):
    """T초에 알던 키워드(간격 실험, 12-08): 줄을 알게 된 사진(known, 옛 결과는 줄 시각)의 처리가 T초까지 끝난 사건만.
    done: 사진 시각 → 그 사진 처리가 끝난 시각(속도 시험 photos.jsonl의 end). 처리 기록이 없는 사진의 줄은 아직 모른다."""
    def at(e):
        k = e.get("known", e["t"])
        return k if done is None else done.get(round(k, 3), np.inf)
    return {**kw, "events": [e for e in kw["events"] if at(e) <= T + 1e-9]}


def live_sheet(video, keywords, times, kw, done=None):
    """간격 실험(12-08 준비 작업 12번): 판단을 부른 시각(times, 영상 처음부터 초)마다 그때 알던 키워드로 만든 판단 글.
    kw: 그 실행의 우리 키워드(keywords.run 결과, 사건마다 known). 정답 키워드는 줄 시각에 바로 안다고 본다(판단 시각만의 영향)."""
    end = video_end(kw)
    states = json.load(open(ANSWERS / "states.json", encoding="utf-8"))[video]
    made, out = {}, []
    for T in times:
        now = known_by(kw, T, done) if keywords == "ours" else kw
        n = len(now["events"])   # 아는 사건은 시각 문턱으로 고르므로 수가 같으면 같은 사건들
        if n not in made:
            made[n] = all_spans(video, keywords, now, end)
        spans, renames = made[n]
        out.append(question(video, states, T, render(spans, T, end, renames=renames)))
    return out


def known_sheet(video, kw_dir, every):
    """간격 실험 GPU 판단 글(12-09): every초마다, 그때까지 로봇이 알게 된(known) 우리 키워드 줄만 — 줄 시각에 미리 보이지 않게."""
    kw = json.load(open(Path(kw_dir) / "keywords-3d" / f"{video}.json", encoding="utf-8"))
    return live_sheet(video, "ours", np.round(np.arange(every, video_end(kw), every), 1).tolist(), kw)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--keywords", choices=["ours", "answer"], required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--every", type=float, default=EVERY, help="판단 간격(초). 속도 시험은 0.1(12-08)")
    ap.add_argument("--kw", default=str(KW), help="우리 키워드 폴더(keywords-3d가 든 곳). 간격 실험은 사진 간격마다 다름(12-09)")
    ap.add_argument("--known", action="store_true", help="줄을 로봇이 알게 된 시각부터 보이게(우리 키워드만, 간격 실험 GPU 판단 글)")
    a = ap.parse_args()
    if a.known and a.keywords != "ours":
        raise SystemExit("--known은 우리 키워드만")
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        for v in VIDEOS:
            for q in (known_sheet(v, a.kw, a.every) if a.known else sheet(v, a.keywords, a.every, a.kw)):
                f.write(json.dumps(q, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
