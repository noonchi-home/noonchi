# run4 결과를 계획(plan-vcoco.md)에 미리 정한 규칙대로 채점한다: 116장 전체와 걸러 둔 21장을 뺀 95장, 모델별·무리별 맞은 수, 잘못 고른 «마심», 헷갈림 표.
# 쓰는 법: python -I score4.py <run4.json> <결과 md 조각>
import json, sys, collections
res = json.load(open(sys.argv[1], encoding="utf-8"))
FLAG = {"05","10","13","14","41","53","54","57","58","64","66","71","74","78","82","83","88","92","96","111","118"}
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
SHORT = {m: m.split("/")[1].replace("-instruct", "") for m in MODELS}
CLS = ["drinking", "holding_cup", "eating", "using_laptop", "talking_on_phone", "reading", "just_sitting"]
KO = {"drinking": "마심", "holding_cup": "들고만 있음", "eating": "먹음", "using_laptop": "노트북", "talking_on_phone": "통화", "reading": "읽음", "just_sitting": "그냥 앉음", "other": "그 밖", None: "답 못 읽음"}
out = []
for name, keep in [("116장 전체", lambda r: True), ("애매함 21장을 뺀 95장", lambda r: r["n"] not in FLAG)]:
    rows = [r for r in res if keep(r)]
    out.append(f"### {name}\n")
    out.append("| 모델 | 맞음 | " + " | ".join(KO[c] for c in CLS) + " | 잘못 고른 «마심» |")
    out.append("|---|---|" + "---|" * len(CLS) + "---|")
    for m in MODELS:
        rr = [r for r in rows if r["model"] == m]
        ok = sum(r["activity"] == r["label"] for r in rr)
        per = [f"{sum(r['activity'] == c for r in rr if r['label'] == c)}/{sum(1 for r in rr if r['label'] == c)}" for c in CLS]
        fd = collections.Counter(KO[r["label"]] for r in rr if r["activity"] == "drinking" and r["label"] != "drinking")
        out.append(f"| {SHORT[m]} | {ok}/{len(rr)} ({100*ok/len(rr):.0f}%) | " + " | ".join(per) + f" | {sum(fd.values())} ({', '.join(f'{k} {v}' for k, v in fd.items()) or '-'}) |")
    out.append("")
# 헷갈림 표(95장, 모델 다섯 개 합)
rows = [r for r in res if r["n"] not in FLAG]
out.append("### 헷갈림 표 (95장, 모델 다섯 개 답을 합침. 줄 = 정답, 칸 = 모델이 고른 것)\n")
picks = CLS + ["other", None]
out.append("| 정답 \ 고른 것 | " + " | ".join(KO[p] for p in picks) + " |")
out.append("|---|" + "---|" * len(picks))
for c in CLS:
    cnt = collections.Counter(r["activity"] for r in rows if r["label"] == c)
    out.append(f"| {KO[c]} | " + " | ".join(str(cnt.get(p, 0)) for p in picks) + " |")
open(sys.argv[2], "w", encoding="utf-8").write("\n".join(out) + "\n")
