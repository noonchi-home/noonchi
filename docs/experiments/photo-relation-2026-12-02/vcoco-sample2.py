# 50명을 더 뽑는다(2026-12-02 사용자 「한 50개만 더」). 이미 뽑은 사람은 빼고, 말도 안 되는 사진을 줄이려고 조건을 더 좁힌다:
# 사람 상자가 사진 넓이의 10% 넘게, 사진 속 사람 3명 이하. 마심 8, 나머지 무리 7씩. 번호는 71부터.
# 쓰는 법: python -I sample2.py <작업 폴더>  → set/71.jpg …, set/labels.json에 더함, set/sheet2.jpg
import io, json, os, random, sys, urllib.request
from PIL import Image, ImageDraw
W = sys.argv[1]
pools = json.load(open(W + "/pools.json")); labels = json.load(open(W + "/set/labels.json"))
inst = json.load(open(W + "/annotations/instances_val2014.json")); size = {i["id"]: (i["width"], i["height"]) for i in inst["images"]}
used = {l["ann_id"] for l in labels}
rnd = random.Random(20261203)
WANT = {"drinking": 8, "holding_cup": 7, "eating": 7, "using_laptop": 7, "talking_on_phone": 7, "reading": 7, "just_sitting": 7}
ok = lambda r: r["bbox"][2] * r["bbox"][3] >= 0.10 * size[r["image_id"]][0] * size[r["image_id"]][1] and r["people"] <= 3 and r["ann_id"] not in used
picked = []
for cls, k in WANT.items():
    rows = [r for r in pools[cls] if ok(r) and (cls != "just_sitting" or r["obj"] in ("chair", "couch", "bench"))]
    rows = list({r["ann_id"]: r for r in rows}.values()); rnd.shuffle(rows)
    print(cls, "고를 수 있는 사람", len(rows))
    picked += [{**r, "label": cls} for r in rows[:k]]
n0 = 70; new = []
for j, r in enumerate(picked, 1):
    n = f"{n0 + j:03d}" if n0 + j >= 100 else f"{n0 + j:02d}"
    url = "http://images.cocodataset.org/val2014/COCO_val2014_%012d.jpg" % r["image_id"]
    im = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=60).read())).convert("RGB")
    x, y, w, h = r["bbox"]; mx, my = w * 0.4, h * 0.25
    im.crop((max(0, x - mx), max(0, y - my), min(im.width, x + w + mx), min(im.height, y + h + my))).save(f"{W}/set/{n}.jpg", quality=92)
    new.append({"n": n, "label": r["label"], "obj": r["obj"], "image_id": r["image_id"], "ann_id": r["ann_id"], "people_in_photo": r["people"], "url": url})
json.dump(labels + new, open(W + "/set/labels.json", "w"), indent=1)
cols = list(WANT); th = 180
sheet = Image.new("RGB", (len(cols) * th, 8 * (th + 18) + 20), "white"); dr = ImageDraw.Draw(sheet)
for c, cls in enumerate(cols):
    dr.text((c * th + 4, 4), cls, fill="black")
    for r_, l in enumerate([l for l in new if l["label"] == cls]):
        t = Image.open(f"{W}/set/{l['n']}.jpg"); t.thumbnail((th - 4, th - 4)); sheet.paste(t, (c * th + 2, 20 + r_ * (th + 18)))
        dr.text((c * th + 4, 20 + r_ * (th + 18) + th - 2), l["n"], fill="red")
sheet.save(W + "/set/sheet2.jpg", quality=85)
print("더함", len(new))
