# 5차 시험 채점(계획 plan-run5.md에 돌리기 전에 정한 규칙): 판·모델마다 전체 맞음, 답했을 때 맞음, 모르겠음 비율, 무리별 맞음,
# 잘못 고른 «마심»(정답 무리별), «들고만 있음» 짝을 «그 일을 함»으로 잘못 고른 수, 판마다 헷갈림 표(모델 다섯 개 합).
# 쓰는 법: python -I score5.py <run5.json> <결과 md 조각>
import json, sys, collections
res = json.load(open(sys.argv[1], encoding="utf-8"))
MODELS = ["qwen/qwen3-vl-8b-instruct", "qwen/qwen3-vl-30b-a3b-instruct", "qwen/qwen3-vl-235b-a22b-instruct", "openai/gpt-5.4-mini", "openai/gpt-5.5"]
SHORT = {m: m.split("/")[1].replace("-instruct", "") for m in MODELS}
CLS = ["drinking", "holding_drink", "pouring", "eating", "holding_food", "talking_on_phone", "holding_phone", "reading", "holding_book", "using_laptop", "looking_at_laptop", "watching_tv", "just_sitting"]
KO = {"drinking": "마심", "holding_drink": "음료 들고만", "pouring": "따름", "eating": "먹음", "holding_food": "음식 들고만", "talking_on_phone": "통화", "holding_phone": "휴대폰 들고만",
      "reading": "읽음", "holding_book": "책 들고만", "using_laptop": "노트북 씀", "looking_at_laptop": "노트북 보기만", "watching_tv": "TV 봄", "just_sitting": "그냥 앉음",
      "other": "그 밖", "unknown": "모르겠음", None: "답 못 읽음"}
PAIRS = [("holding_drink", "drinking"), ("pouring", "drinking"), ("holding_food", "eating"), ("holding_phone", "talking_on_phone"), ("holding_book", "reading"), ("looking_at_laptop", "using_laptop")]
out = []
for v in ["A", "B"]:
    rows = [r for r in res if r["version"] == v]
    out.append(f"#### {v}판 ({'모르겠음 없음' if v == 'A' else '모르겠음 있음'}) 모델별\n")
    out.append("| 모델 | 전체 맞음 | 답했을 때 맞음 | 모르겠음 | 잘못 고른 «마심» |")
    out.append("|---|---|---|---|---|")
    for m in MODELS:
        rr = [r for r in rows if r["model"] == m]; ok = sum(r["activity"] == r["label"] for r in rr)
        ans = [r for r in rr if r["activity"] != "unknown"]; unk = len(rr) - len(ans)
        fd = collections.Counter(KO[r["label"]] for r in rr if r["activity"] == "drinking" and r["label"] != "drinking")
        out.append(f"| {SHORT[m]} | {ok}/{len(rr)} ({100*ok/len(rr):.0f}%) | {sum(r['activity'] == r['label'] for r in ans)}/{len(ans)} ({100*sum(r['activity'] == r['label'] for r in ans)/max(1,len(ans)):.0f}%) | {unk} | {sum(fd.values())} ({', '.join(f'{k} {c}' for k, c in fd.items()) or '-'}) |")
    out.append("")
    out.append(f"#### {v}판 무리별 맞음 (모델 순서: 8B / 30B / 235B / gpt-5.4-mini / gpt-5.5)\n")
    out.append("| 정답 | 장수 | 맞음 | 모르겠음 |")
    out.append("|---|---|---|---|")
    for c in CLS:
        cnt = [sum(1 for r in rows if r["model"] == m and r["label"] == c and r["activity"] == c) for m in MODELS]
        unk = [sum(1 for r in rows if r["model"] == m and r["label"] == c and r["activity"] == "unknown") for m in MODELS]
        n = sum(1 for r in rows if r["model"] == MODELS[0] and r["label"] == c)
        out.append(f"| {KO[c]} | {n} | {' / '.join(map(str, cnt))} | {' / '.join(map(str, unk)) if v == 'B' else '-'} |")
    out.append("")
    out.append(f"#### {v}판 «들고만 있음» 짝을 «그 일을 함»으로 잘못 고른 수 (모델 순서 같음)\n")
    out.append("| 짝 사진 → 잘못 고른 것 | 장수 | 잘못 고른 수 |")
    out.append("|---|---|---|")
    for a, b in PAIRS:
        n = sum(1 for r in rows if r["model"] == MODELS[0] and r["label"] == a)
        cnt = [sum(1 for r in rows if r["model"] == m and r["label"] == a and r["activity"] == b) for m in MODELS]
        out.append(f"| {KO[a]} → {KO[b]} | {n} | {' / '.join(map(str, cnt))} |")
    out.append("")
    out.append(f"#### {v}판 헷갈림 표 (모델 다섯 개 합, 줄 = 정답, 칸 = 고른 것)\n")
    picks = CLS + ["other", "unknown", None]
    out.append("| 정답 \ 고른 것 | " + " | ".join(KO[p] for p in picks) + " |")
    out.append("|---|" + "---|" * len(picks))
    for c in CLS:
        cnt = collections.Counter(r["activity"] for r in rows if r["label"] == c)
        out.append(f"| {KO[c]} | " + " | ".join(str(cnt.get(p, 0)) for p in picks) + " |")
    out.append("")
open(sys.argv[2], "w", encoding="utf-8").write("\n".join(out) + "\n")
