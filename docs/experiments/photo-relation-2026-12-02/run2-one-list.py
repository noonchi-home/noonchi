# 사진 한 장씩 모델 5개에 보내 관계 줄을 적게 하고 정답 표와 견준다(2026-12-02 사용자 허락 「해」). 정답은 지시문에 넣지 않는다.
# 쓰는 법: python -I run2.py <사진 폴더> <결과.json>. 열쇠는 환경변수 OPENROUTER_API_KEY에서만 읽는다.
import base64, io, json, os, sys, time, urllib.request
from PIL import Image
folder, out = sys.argv[1], sys.argv[2]
PHOTOS = {"12": "12.png", "13": "13.jpg", "15": "15.jpg", "16": "16.jpg"}
KEY = {  # 사용자가 확인한 정답(사용자 「해」): (관계, 목적어)
  "12": {("sitting_on", "chair"), ("holding", "cup"), ("drinking_from", "cup")},
  "13": {("sitting_on", "chair"), ("typing_on", "laptop"), ("looking_at", "laptop")},
  "15": {("sitting_on", "chair"), ("holding", "cup"), ("drinking_from", "cup")},
  "16": {("sitting_on", "chair"), ("looking_at", "laptop")},
}
PROMPT = ("Describe only what is visible in this single photo as a scene graph. "
  "List every relation between the person and an object that the photo shows, using only these words. "
  "Relations: sitting_on, holding, drinking_from, typing_on, looking_at. Objects: cup, laptop, phone, chair. "
  "A straw belongs to its cup. If the person looks at something not in the object list, leave that relation out. "
  'Answer with JSON only: {"relations": [{"subject": "person", "relation": "<relation>", "object": "<object>"}]}')
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
key = os.environ["OPENROUTER_API_KEY"]
def img(path):
    im = Image.open(path).convert("RGB"); im.thumbnail((1024, 1024))
    b = io.BytesIO(); im.save(b, "JPEG", quality=90); return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
res = []
for pid, fn in PHOTOS.items():
    url = img(os.path.join(folder, fn))
    for m in MODELS:
        body = {"model": m, "temperature": 0, "messages": [{"role": "user", "content": [{"type": "text", "text": PROMPT}, {"type": "image_url", "image_url": {"url": url}}]}]}
        if m.startswith("openai/"): body["reasoning"] = {"effort": "none"}
        req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        try:
            text = json.load(urllib.request.urlopen(req, timeout=120))["choices"][0]["message"]["content"]
        except Exception as e:
            text = "ERROR " + type(e).__name__
        got = set()
        try:
            j = json.loads(text[text.index("{"):text.rindex("}") + 1])
            got = {(r.get("relation"), r.get("object")) for r in j.get("relations", []) if r.get("subject") == "person"}
        except Exception:
            pass
        k = KEY[pid]
        res.append({"photo": pid, "model": m, "answer": text, "right": sorted(got & k), "wrong": sorted(got - k), "missed": sorted(k - got)})
json.dump(res, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
for r in res:
    sys.stdout.buffer.write(f"{r['photo']} {r['model'].split('/')[1]:28s} 맞음 {r['right']} | 틀림 {r['wrong']} | 빠짐 {r['missed']}\n".encode("utf-8"))
