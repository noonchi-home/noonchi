// 녹화 재생의 판단 LLM 답 다시 쓰기: VLM 답(src/observe/recorded-scenes.ts)처럼 녹화마다 저장해 다음 재생에 그대로 쓴다.
// VLM 캐시는 사진(JPEG sha)으로 미리 만들지만, 판단 입력은 그때 FSM 상태·앞 판단에 따라 달라져 미리 만들 수 없다: 처음 재생에서 LLM 답을 저장하고 다시 쓴다.
// 열쇠는 녹화 자리(offsetMs)와 보낸 지시문이다. 판단 글의 시각(HH:MM:SS)은 재생할 때마다 달라지므로 사진 시각에 대한 초 차이로 바꿔 본다.
// 한계: 초 아래 흔들림으로 시각 반올림이 달라지면 열쇠가 달라져 그 자리는 다시 묻는다.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JudgmentStore, SavedJudgment } from "../../contract/userfsm.js";
import type { FsmLlm } from "../llm/index.js";
import type { LlmMessage } from "../llm/index.js";

const DAY_S = 86_400;
/** 판단 글의 HH:MM:SS. JSON 글에서는 줄바꿈이 「\n」 두 글자라 시각 바로 앞이 글자 n이어도 잡는다. */
const CLOCK = /(?<!\d)(\d{2}):(\d{2}):(\d{2})(?!\d)/g;

/** 녹화 자리와 지시문으로 만든 열쇠. atMs는 판단한 사진의 촬영 시각, offsetMinutes는 판단 글 시각의 시간대(분). */
export function judgmentKey(messages: readonly LlmMessage[], at: { offsetMs: number; atMs: number }, offsetMinutes: number, extra: unknown = null): string {
  const photo = Math.floor((at.atMs + offsetMinutes * 60_000) / 1000) % DAY_S;
  const relative = JSON.stringify(messages).replace(CLOCK, (_m, h: string, m: string, s: string) => {
    let d = (Number(h) * 3600 + Number(m) * 60 + Number(s) - photo) % DAY_S;
    if (d > DAY_S / 2) d -= DAY_S;
    if (d <= -DAY_S / 2) d += DAY_S;
    return `t${d >= 0 ? "+" : ""}${d}s`;
  });
  return createHash("sha256").update(JSON.stringify([at.offsetMs, extra, relative])).digest("hex");
}

/** 녹화 이름(sha256:… 또는 ….mp4) → 폴더 이름(VLM 캐시와 같은 sha 폴더). */
const folderOf = (ref: string) => ref.replace(/^sha256:/, "").replace(/\.mp4$/, "").replace(/[^A-Za-z0-9._-]/g, "_");

/** 녹화마다 <root>/<녹화 sha>/judgments.jsonl에 한 줄씩 더하는 저장소. */
export class JudgmentFiles implements JudgmentStore {
  private readonly loaded = new Map<string, Map<string, SavedJudgment>>();
  constructor(private readonly root: string) {}
  private file(ref: string) { return join(this.root, folderOf(ref), "judgments.jsonl"); }
  private rows(ref: string): Map<string, SavedJudgment> {
    let rows = this.loaded.get(ref);
    if (rows) return rows;
    rows = new Map();
    const file = this.file(ref);
    if (existsSync(file)) for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const saved = JSON.parse(line) as SavedJudgment;
      rows.set(saved.key, saved);
    }
    this.loaded.set(ref, rows);
    return rows;
  }
  get(ref: string, key: string) { return this.rows(ref).get(key); }
  put(ref: string, saved: SavedJudgment) {
    const rows = this.rows(ref);
    if (rows.has(saved.key)) return;
    mkdirSync(join(this.root, folderOf(ref)), { recursive: true });
    appendFileSync(this.file(ref), JSON.stringify(saved) + "\n");
    rows.set(saved.key, saved);
  }
}

type Complete = Pick<FsmLlm, "complete">["complete"];
/** 녹화 자리가 있으면 저장한 답을 쓰고 없으면 불러 저장하는 LLM. 녹화 자리가 없으면(실시간) 그대로 부른다. */
export function recordedComplete(complete: Complete, store: JudgmentStore, at: () => { ref: string; offsetMs: number; atMs: number } | null, offsetMinutes: number): Complete {
  return async (messages, g, role, timeoutMs, call) => {
    const where = at();
    if (!where) return complete(messages, g, role, timeoutMs, call);
    const key = judgmentKey(messages, where, offsetMinutes, [g, role]);
    const saved = store.get(where.ref, key, where.offsetMs);
    if (saved) return saved.raw;
    const started = Date.now();
    const raw = await complete(messages, g, role, timeoutMs, call);
    store.put(where.ref, { key, offsetMs: where.offsetMs, raw, latencyMs: Date.now() - started });
    return raw;
  };
}
