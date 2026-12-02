# 사진 한 장씩 모델 5개에 보내 목록에서 활동 하나만 고르게 하고 정답과 견준다(2026-12-02 사용자 허락 「해」). 정답은 지시문에 넣지 않는다.
# 쓰는 법: python -I run3.py <사진 폴더> <결과.json>. 열쇠는 환경변수 OPENROUTER_API_KEY에서만 읽는다.
import base64, io, json, os, sys, urllib.request
from PIL import Image
folder, out = sys.argv[1], sys.argv[2]
PHOTOS = {"12": "12.png", "13": "13.jpg", "15": "15.jpg", "16": "16.jpg"}
KEY = {"12": "drinking", "13": "typing_on_laptop", "15": "drinking", "16": "looking_at_laptop"}  # 사용자 확인 「해」
NEAR = {"13": "looking_at_laptop"}  # 가까운 오답(미리 정함)
LIST = ["drinking", "holding_cup", "typing_on_laptop", "looking_at_laptop", "looking_at_drink", "just_sitting", "other"]
PROMPT = ("Pick the one item from this list that best describes what the person in this single photo is doing right now: " + ", ".join(LIST) + ". "
  'Answer with JSON only: {"activity": "<one item>"}')
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
key = os.environ["OPENROUTER_API_KEY"]
def img(path):
    im = Image.open(path).convert("RGB"); im.thumbnail((1024, 1024))
    b = io.BytesIO(); im.save(b, "JPEG", quality=90); return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()
def ask(m, url):
    body = {"model": m, "temperature": 0, "messages": [{"role": "user", "content": [{"type": "text", "text": PROMPT}, {"type": "image_url", "image_url": {"url": url}}]}]}
    if m.startswith("openai/"): body["reasoning"] = {"effort": "none"}
    req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=120))["choices"][0]["message"]["content"]
res = []
for pid, fn in PHOTOS.items():
    url = img(os.path.join(folder, fn))
    for m in MODELS:
        text, tries = None, 0
        while text is None and tries < 2:  # 제공처 접속 오류만 한 번 더(모델 답은 다시 묻지 않음)
            tries += 1
            try: text = ask(m, url)
            except Exception as e: err = "ERROR " + type(e).__name__
        text = text or err
        try: got = json.loads(text[text.index("{"):text.rindex("}") + 1]).get("activity")
        except Exception: got = None
        verdict = "맞음" if got == KEY[pid] else "가까운 오답" if NEAR.get(pid) == got else "other" if got == "other" else "틀림"
        res.append({"photo": pid, "model": m, "answer": text, "activity": got, "key": KEY[pid], "verdict": verdict, "tries": tries})
        sys.stdout.buffer.write(f"{pid} {m.split('/')[1]:28s} {got} → {verdict}{' (다시 보냄)' if tries > 1 else ''}\n".encode("utf-8"))
json.dump(res, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
