# 5차 시험 사진 묶음(set5)을 만든다(2026-12-02 사용자 「그래」). 무리마다 10장쯤.
# - 앞 시험(set)에서 다시 쓰는 무리: 마심, 음료 들고만 있음, 먹음, 통화, 읽음, 노트북 씀, 그냥 앉아 있음(사용자가 뺀 것과 걸러 둔 21장은 안 씀)
# - V-COCO에서 새로 받는 헷갈리는 짝: 음식 들고만 있음, 휴대폰 들고만 있음, 책 들고만 있음, 노트북 보거나 들기만, TV 봄
# - 따름: V-COCO에 없어 우리 영상 5개의 따르는 순간(정답 타임라인 answer-timeline.md)에서 뽑는다(사용자 얼굴, 이 컴퓨터에만 둠)
# 쓰는 법: python -I build5.py <작업 폴더> <영상 폴더>
import io, json, os, random, shutil, subprocess, sys, urllib.request, collections
from PIL import Image, ImageDraw
W, V = sys.argv[1], sys.argv[2]
out = W + "/set5"; os.makedirs(out, exist_ok=True)
rnd = random.Random(20261204)
old = json.load(open(W + "/set/labels.json"))
FLAG = {"05","10","13","14","41","53","54","57","58","64","66","71","74","78","82","83","88","92","96","111","118"}
RENAME = {"holding_cup": "holding_drink"}
labels = []
def add(src, label, **kw):
    n = f"{len(labels) + 1:03d}"; shutil.copy(src, f"{out}/{n}.jpg"); labels.append({"n": n, "label": label, **kw})
for cls in ["drinking", "holding_cup", "eating", "talking_on_phone", "reading", "using_laptop", "just_sitting"]:
    rows = [l for l in old if l["label"] == cls and l["n"] not in FLAG and os.path.exists(f"{W}/set/{l['n']}.jpg")]
    rnd.shuffle(rows)
    for l in rows[:10]: add(f"{W}/set/{l['n']}.jpg", RENAME.get(cls, cls), source="vcoco", old_n=l["n"], image_id=l["image_id"], url=l["url"])
# V-COCO 새 짝
v = json.load(open(W + "/vcoco_test.json")); inst = json.load(open(W + "/annotations/instances_val2014.json"))
cat = {c["id"]: c["name"] for c in inst["categories"]}; ann = {a["id"]: a for a in inst["annotations"]}
size = {i["id"]: (i["width"], i["height"]) for i in inst["images"]}
persons = collections.Counter(a["image_id"] for a in inst["annotations"] if a["category_id"] == 1)
A = {x["action_name"]: x for x in v}; N = len(A["hold"]["label"])
def obj(a, i, r):
    o = A[a]["role_object_id"][r * N + i]; return cat[ann[o]["category_id"]] if o in ann else None
lab = lambda a, i: A[a]["label"][i]
FOOD = {"banana", "apple", "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake"}
used = {l["ann_id"] for l in old}
pools = collections.defaultdict(list)
for i in range(N):
    aid, img = A["hold"]["ann_id"][i], A["hold"]["image_id"][i]; bb = ann[aid]["bbox"]
    if aid in used or bb[2] * bb[3] < 0.10 * size[img][0] * size[img][1] or persons[img] > 3: continue
    h = lab("hold", i); ho = obj("hold", i, 1) if h else None; lo = obj("look", i, 1) if lab("look", i) else None
    busy = any(lab(a, i) for a in ["drink", "eat", "talk_on_phone", "read", "work_on_computer"])
    if h and ho in FOOD and not busy: pools["holding_food"].append((aid, img, bb))
    elif h and ho == "cell phone" and not busy: pools["holding_phone"].append((aid, img, bb))
    elif h and ho == "book" and not busy: pools["holding_book"].append((aid, img, bb))
    elif (lo == "laptop" or (h and ho == "laptop")) and not busy: pools["looking_at_laptop"].append((aid, img, bb))
    elif lo == "tv" and not busy: pools["watching_tv"].append((aid, img, bb))
for cls, rows in pools.items():
    rows = list({r[0]: r for r in rows}.values()); rnd.shuffle(rows)
    for aid, img, (x, y, w, h) in rows[:10]:
        url = "http://images.cocodataset.org/val2014/COCO_val2014_%012d.jpg" % img
        im = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=60).read())).convert("RGB")
        mx, my = w * 0.4, h * 0.25
        tmp = f"{out}/_tmp.jpg"; im.crop((max(0, x - mx), max(0, y - my), min(im.width, x + w + mx), min(im.height, y + h + my))).save(tmp, quality=92)
        add(tmp, cls, source="vcoco", image_id=img, ann_id=aid, url=url)
if os.path.exists(f"{out}/_tmp.jpg"): os.remove(f"{out}/_tmp.jpg")
# 따름: 우리 영상(정답 타임라인의 따르는 구간 안 시각)
POUR = [("kw-water.mp4", 8), ("kw-water.mp4", 9.5), ("kw-sink.mp4", 23.5), ("kw-sink.mp4", 24.5), ("kw-water2.mp4", 15.5), ("kw-water2.mp4", 16.5),
        ("kw-reenter.mp4", 14), ("kw-reenter.mp4", 15.5), ("kw-reenter.mp4", 62.5), ("kw-reenter.mp4", 63.5)]
for clip, sec in POUR:
    tmp = f"{out}/_tmp.jpg"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(sec), "-i", f"{V}/{clip}", "-frames:v", "1", "-q:v", "2", tmp], check=True)
    add(tmp, "pouring", source="our_video", clip=clip, sec=sec)
os.remove(f"{out}/_tmp.jpg")
json.dump(labels, open(out + "/labels.json", "w"), indent=1)
cnt = collections.Counter(l["label"] for l in labels); print(dict(cnt), "모두", len(labels))
# 새로 받은 것만 모은 그림(새 짝 + 따름)
new = [l for l in labels if l["label"] in ("holding_food", "holding_phone", "holding_book", "looking_at_laptop", "watching_tv", "pouring")]
cols = ["holding_food", "holding_phone", "holding_book", "looking_at_laptop", "watching_tv", "pouring"]; th = 200
sheet = Image.new("RGB", (len(cols) * th, 10 * (th + 18) + 20), "white"); dr = ImageDraw.Draw(sheet)
for c, cls in enumerate(cols):
    dr.text((c * th + 4, 4), cls, fill="black")
    for r_, l in enumerate([l for l in new if l["label"] == cls]):
        t = Image.open(f"{out}/{l['n']}.jpg"); t.thumbnail((th - 4, th - 4)); sheet.paste(t, (c * th + 2, 20 + r_ * (th + 18)))
        dr.text((c * th + 4, 20 + r_ * (th + 18) + th - 2), l["n"], fill="red")
sheet.save(out + "/sheet-new.jpg", quality=85)
