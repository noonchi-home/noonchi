# 무리마다 10명을 뽑아(사람 상자가 사진의 5% 넘게, 앉음은 의자·소파·벤치만) COCO val2014 사진을 받고 그 사람 둘레로 잘라 둔다.
# 쓰는 법: python -I sample.py <작업 폴더>  → set/<번호>.jpg, set/labels.json, set/sheet.jpg(확인용 모음)
import io, json, os, random, sys, urllib.request
from PIL import Image, ImageDraw
W = sys.argv[1]; os.makedirs(W + "/set", exist_ok=True)
pools = json.load(open(W + "/pools.json"))
inst = json.load(open(W + "/annotations/instances_val2014.json")); size = {i["id"]: (i["width"], i["height"]) for i in inst["images"]}
rnd = random.Random(20261202)
ok = lambda r: r["bbox"][2] * r["bbox"][3] >= 0.05 * size[r["image_id"]][0] * size[r["image_id"]][1]
picked = []
for cls, rows in pools.items():
    rows = [r for r in rows if ok(r) and (cls != "just_sitting" or r["obj"] in ("chair", "couch", "bench"))]
    rows = list({r["ann_id"]: r for r in rows}.values())
    rnd.shuffle(rows); picked += [{**r, "label": cls} for r in rows[:10]]
labels = []
for n, r in enumerate(picked, 1):
    url = "http://images.cocodataset.org/val2014/COCO_val2014_%012d.jpg" % r["image_id"]
    im = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=60).read())).convert("RGB")
    x, y, w, h = r["bbox"]; mx, my = w * 0.4, h * 0.25
    crop = im.crop((max(0, x - mx), max(0, y - my), min(im.width, x + w + mx), min(im.height, y + h + my)))
    crop.save(f"{W}/set/{n:02d}.jpg", quality=92)
    labels.append({"n": f"{n:02d}", "label": r["label"], "obj": r["obj"], "image_id": r["image_id"], "ann_id": r["ann_id"], "people_in_photo": r["people"], "url": url})
json.dump(labels, open(W + "/set/labels.json", "w"), indent=1)
# 확인용 모음: 10줄 × 7칸(무리마다 한 칸)
cols = sorted({l["label"] for l in labels}); th = 180
sheet = Image.new("RGB", (len(cols) * th, 10 * (th + 18) + 20), "white"); dr = ImageDraw.Draw(sheet)
for c, cls in enumerate(cols):
    dr.text((c * th + 4, 4), cls, fill="black")
    for r_, l in enumerate([l for l in labels if l["label"] == cls]):
        t = Image.open(f"{W}/set/{l['n']}.jpg"); t.thumbnail((th - 4, th - 4)); sheet.paste(t, (c * th + 2, 20 + r_ * (th + 18)))
        dr.text((c * th + 4, 20 + r_ * (th + 18) + th - 2), l["n"], fill="red")
sheet.save(W + "/set/sheet.jpg", quality=85)
print({cls: sum(1 for l in labels if l["label"] == cls) for cls in cols})
