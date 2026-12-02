# run4에서 제공처 접속 오류로 답이 없는 것만 다시 보낸다(모델 답은 다시 묻지 않음). 한 건씩, 실패하면 3초 쉬고 3번까지.
import base64, io, json, os, sys, time, urllib.request
from PIL import Image
W = sys.argv[1]
r = json.load(open(W + "/run4.json", encoding="utf-8"))
LIST = ["drinking", "holding_cup", "eating", "using_laptop", "talking_on_phone", "reading", "just_sitting", "other"]
PROMPT = ("Pick the one item from this list that best describes what the person in the center of this photo is doing right now: " + ", ".join(LIST) + ". "
  'Answer with JSON only: {"activity": "<one item>"}')
key = os.environ["OPENROUTER_API_KEY"]
for x in r:
    if x["activity"] is not None: continue
    im = Image.open(f"{W}/set/{x['n']}.jpg").convert("RGB"); im.thumbnail((1024, 1024)); b = io.BytesIO(); im.save(b, "JPEG", quality=90)
    body = {"model": x["model"], "temperature": 0, "messages": [{"role": "user", "content": [{"type": "text", "text": PROMPT}, {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()}}]}]}
    for t in range(3):
        try:
            req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
            text = json.load(urllib.request.urlopen(req, timeout=120))["choices"][0]["message"]["content"]
            x["answer"] = text; x["activity"] = json.loads(text[text.index("{"):text.rindex("}") + 1]).get("activity"); x["retried_later"] = t + 1
            break
        except Exception as e:
            err = type(e).__name__; time.sleep(3)
    print(x["n"], x["model"].split("/")[1], x["activity"])
json.dump(r, open(W + "/run4.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
