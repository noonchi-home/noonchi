# 사진 한 장을 여러 모델에 보내 관계를 묻는다(A 낮은 수준 낱말, B 높은 수준 낱말, C 자유 한 문장). 정답은 지시문에 넣지 않는다.
# 쓰는 법: python -I run.py <사진> <결과.json>. 열쇠는 환경변수 OPENROUTER_API_KEY에서만 읽는다(명령줄·출력에 넣지 않음).
import base64, io, json, os, sys, time, urllib.request
from PIL import Image
img, out = sys.argv[1], sys.argv[2]
im = Image.open(img).convert("RGB"); im.thumbnail((1024, 1024))
buf = io.BytesIO(); im.save(buf, "JPEG", quality=90)
url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
OBJ = "cup, bottle, can, straw, laptop, phone, book, chair, table, window, none"
SHAPE = 'Answer with JSON only: {"relations": [{"subject": "person", "relation": "<relation>", "object": "<object>"}]}. List every relation between the person and an object that this single photo shows. Use only these words. Objects: ' + OBJ + "."
P = {
  "A": "Describe only what is visible in this single photo as a scene graph. Relations: holding, mouth_on, looking_at, touching, pouring_into, sitting_on, standing_at. " + SHAPE,
  "B": "Describe only what is visible in this single photo as a scene graph. Relations: holding, drinking_from, eating, using, looking_at, touching, pouring_into, sitting_on, standing_at. " + SHAPE,
  "C": "What is the person in this photo doing? Answer in one short English sentence.",
}
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
key = os.environ["OPENROUTER_API_KEY"]
res = []
for m in MODELS:
    for k, prompt in P.items():
        body = {"model": m, "temperature": 0, "messages": [{"role": "user", "content": [{"type": "text", "text": prompt}, {"type": "image_url", "image_url": {"url": url}}]}]}
        if m.startswith("openai/"): body["reasoning"] = {"effort": "none"}
        req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        t = time.time()
        try:
            r = json.load(urllib.request.urlopen(req, timeout=120))
            text = r["choices"][0]["message"]["content"]; usage = r.get("usage", {})
        except Exception as e:
            text = "ERROR " + type(e).__name__ + ": " + str(e)[:200]; usage = {}
        res.append({"model": m, "prompt": k, "answer": text, "sec": round(time.time() - t, 1), "usage": usage})
        sys.stdout.buffer.write(f"{m} {k}: {text.strip()[:400]}\n".encode("utf-8"))
json.dump(res, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
