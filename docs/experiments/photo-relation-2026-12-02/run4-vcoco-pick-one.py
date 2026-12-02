# V-COCO 시험 사진(set 폴더에 남은 것)을 모델 5개에 한 장씩 보내 활동 하나만 고르게 한다(2026-12-02 사용자 「해」). 정답은 지시문에 넣지 않는다.
# 쓰는 법: python -I run4.py <set 폴더> <결과.json>. 열쇠는 환경변수 OPENROUTER_API_KEY에서만 읽는다. 동시에 8개씩 보낸다.
import base64, io, json, os, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
folder, out = sys.argv[1], sys.argv[2]
labels = [l for l in json.load(open(os.path.join(folder, "labels.json"))) if os.path.exists(os.path.join(folder, l["n"] + ".jpg"))]
LIST = ["drinking", "holding_cup", "eating", "using_laptop", "talking_on_phone", "reading", "just_sitting", "other"]
PROMPT = ("Pick the one item from this list that best describes what the person in the center of this photo is doing right now: " + ", ".join(LIST) + ". "
  'Answer with JSON only: {"activity": "<one item>"}')
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
key = os.environ["OPENROUTER_API_KEY"]
def img(path):
    im = Image.open(path).convert("RGB"); im.thumbnail((1024, 1024))
    b = io.BytesIO(); im.save(b, "JPEG", quality=90); return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
urls = {l["n"]: img(os.path.join(folder, l["n"] + ".jpg")) for l in labels}
def ask(job):
    l, m = job
    body = {"model": m, "temperature": 0, "messages": [{"role": "user", "content": [{"type": "text", "text": PROMPT}, {"type": "image_url", "image_url": {"url": urls[l["n"]]}}]}]}
    if m.startswith("openai/"): body["reasoning"] = {"effort": "none"}
    text, tries, err = None, 0, None
    while text is None and tries < 2:  # 제공처 접속 오류만 한 번 더(모델 답은 다시 묻지 않음)
        tries += 1
        try:
            req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
            text = json.load(urllib.request.urlopen(req, timeout=120))["choices"][0]["message"]["content"]
        except Exception as e:
            err = "ERROR " + type(e).__name__
    text = text or err
    try: got = json.loads(text[text.index("{"):text.rindex("}") + 1]).get("activity")
    except Exception: got = None
    return {"n": l["n"], "label": l["label"], "model": m, "activity": got, "answer": text, "tries": tries}
jobs = [(l, m) for l in labels for m in MODELS]
with ThreadPoolExecutor(8) as ex: res = list(ex.map(ask, jobs))
json.dump(res, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("보낸 수", len(res), "답 못 읽음", sum(1 for r in res if r["activity"] is None), "다시 보냄", sum(1 for r in res if r["tries"] > 1))
