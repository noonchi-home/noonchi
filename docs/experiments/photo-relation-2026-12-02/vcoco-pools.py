# V-COCO 시험 묶음(COCO val2014 사진)에서 헷갈리는 활동 무리를 만든다. 한 사람마다 V-COCO 동작 표시(사람이 붙인 정답)를 쓴다.
# 쓰는 법: python -I pools.py <작업 폴더>  → pools.json
import json, sys, collections
W = sys.argv[1]
v = json.load(open(W + "/vcoco_test.json")); inst = json.load(open(W + "/annotations/instances_val2014.json"))
cat = {c["id"]: c["name"] for c in inst["categories"]}; ann = {a["id"]: a for a in inst["annotations"]}
persons = collections.Counter(a["image_id"] for a in inst["annotations"] if a["category_id"] == 1)
A = {x["action_name"]: x for x in v}; N = len(A["hold"]["label"])
def obj(action, i, r):  # 역할 r의 물건 종류(역할마다 N개씩 이어 붙은 꼴: r*N + i)
    o = A[action]["role_object_id"][r * N + i]
    return cat[ann[o]["category_id"]] if o in ann else None
lab = lambda a, i: A[a]["label"][i]
DRINK = {"cup", "bottle", "wine glass"}
pools = collections.defaultdict(list)
for i in range(N):
    aid, img = A["hold"]["ann_id"][i], A["hold"]["image_id"][i]
    d, h, e, w, t, r, s = (lab(a, i) for a in ["drink", "hold", "eat", "work_on_computer", "talk_on_phone", "read", "sit"])
    hobj = obj("hold", i, 1) if h else None
    row = {"image_id": img, "ann_id": aid, "people": persons[img], "bbox": ann[aid]["bbox"], "area": ann[aid]["area"]}
    if d: pools["drinking"].append({**row, "obj": obj("drink", i, 1)})
    elif h and hobj in DRINK and not e: pools["holding_cup"].append({**row, "obj": hobj})
    elif e: pools["eating"].append({**row, "obj": obj("eat", i, 1) or obj("eat", i, 2)})
    elif w: pools["using_laptop"].append({**row, "obj": obj("work_on_computer", i, 1)})
    elif t: pools["talking_on_phone"].append({**row, "obj": obj("talk_on_phone", i, 1)})
    elif r: pools["reading"].append({**row, "obj": obj("read", i, 1)})
    elif s and not h: pools["just_sitting"].append({**row, "obj": obj("sit", i, 1)})
for k, rows in pools.items():
    print(k, len(rows), "사람 1명 사진", sum(1 for x in rows if x["people"] == 1), collections.Counter(x["obj"] for x in rows).most_common(6))
json.dump(pools, open(W + "/pools.json", "w"))
