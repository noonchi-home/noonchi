# 5차 시험: set5 사진을 모델 5개에 두 판(A 모르겠음 없음, B 모르겠음 있음)으로 보내 활동 하나만 고르게 한다(2026-12-02 사용자 「해」, 계획 plan-run5.md).
# 정답은 지시문에 넣지 않는다. 제공처 접속 오류만 같은 질문을 다시 보낸다(모델 답은 다시 묻지 않음).
# 쓰는 법: python -I run5.py <set5 폴더> <결과.json>. 열쇠는 환경변수 OPENROUTER_API_KEY에서만 읽는다.
import base64, io, json, os, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
folder, out = sys.argv[1], sys.argv[2]
labels = [l for l in json.load(open(os.path.join(folder, "labels.json"))) if os.path.exists(os.path.join(folder, l["n"] + ".jpg"))]
LIST = ["drinking", "holding_drink", "pouring", "eating", "holding_food", "talking_on_phone", "holding_phone", "reading", "holding_book",
        "using_laptop", "looking_at_laptop", "watching_tv", "just_sitting", "other"]
HEAD = "Pick the one item from this list that best describes what the person in the center of this photo is doing right now: "
PROMPT = {
  "A": HEAD + ", ".join(LIST) + '. Answer with JSON only: {"activity": "<one item>"}',
  "B": HEAD + ", ".join(LIST + ["unknown"]) + ". Use other when the person is visibly doing something not in the list, and unknown when this photo alone cannot tell what the person is doing. "
       'Answer with JSON only: {"activity": "<one item>"}',
}
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
key = os.environ["OPENROUTER_API_KEY"]
def img(path):
    im = Image.open(path).convert("RGB"); im.thumbnail((1024, 1024))
    b = io.BytesIO(); im.save(b, "JPEG", quality=90); return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
urls = {l["n"]: img(os.path.join(folder, l["n"] + ".jpg")) for l in labels}
def ask(job):
    l, m, v = job
    body = {"model": m, "temperature": 0, "messages": [{"role": "user", "content": [{"type": "text", "text": PROMPT[v]}, {"type": "image_url", "image_url": {"url": urls[l["n"]]}}]}]}
    if m.startswith("openai/"): body["reasoning"] = {"effort": "none"}
    text, tries, err = None, 0, None
    while text is None and tries < 4:
        tries += 1
        try:
            req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
            text = json.load(urllib.request.urlopen(req, timeout=120))["choices"][0]["message"]["content"]
        except Exception as e:
            err = "ERROR " + type(e).__name__; time.sleep(3 * tries)
    text = text or err
    try: got = json.loads(text[text.index("{"):text.rindex("}") + 1]).get("activity")
    except Exception: got = None
    return {"n": l["n"], "label": l["label"], "source": l.get("source"), "model": m, "version": v, "activity": got, "answer": text, "tries": tries}
jobs = [(l, m, v) for v in ["A", "B"] for l in labels for m in MODELS]
with ThreadPoolExecutor(8) as ex: res = list(ex.map(ask, jobs))
json.dump(res, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("보낸 수", len(res), "답 못 읽음", sum(1 for r in res if r["activity"] is None), "다시 보냄", sum(1 for r in res if r["tries"] > 1))
