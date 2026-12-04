// VLM 사진 분석 어댑터(모델 호출 하나에 어댑터 하나). 형식이 틀리면 기본으로 다시 묻지 않는다(maxAttempts 기본 1, 2면 한 번 더 묻는다).
// 다시 물으면 그 사진 답이 한 장 시간만큼 더 늦어 다음 사진과 겹친다: 답 틀(JSON Schema)로 묻는 35B-A3B는 모양 깨짐 0%였다(2026-12-04 실험).
// signal이 끊기면 HTTP 요청도 끊고 다시 묻지 않는다(aborted: true). 다시 묻는 요청도 같은 signal·같은 제한 시간 안에서 한다.
import { appendFileSync } from "node:fs";
import { estimateCostUsd } from "./cost.js";
import { headWithin } from "../shared/cut.js";
import type { ModelEndpoint } from "./endpoints.js";
import { OpenAICompatClient, type ChatPart } from "./openai-compat.js";

export interface VlmJson<T> { value: T | null; costUsd: number; model: string; attempts: number; error?: string; aborted?: boolean }

export interface VlmRequest<T> {
  prompt: string;
  /** 사진 앞에 둘 글(감지 목록 등). */
  texts?: string[];
  images: Buffer[];
  /** 사진마다 그 사진 바로 앞에 둘 설명(촬영 시각 등). */
  captions?: string[];
  schema: { name: string; schema: Record<string, unknown> };
  parse: (text: string) => T;
  maxAttempts?: number;
  signal?: AbortSignal;
}

const reasonOf = (s: AbortSignal | undefined): string => (s?.reason instanceof Error ? s.reason.message : "끊김");

export class VlmClient {
  private readonly chat: OpenAICompatClient;
  constructor(private readonly ep: ModelEndpoint, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
    this.chat = new OpenAICompatClient(ep, opts);
  }

  get model(): string {
    return this.ep.model;
  }

  async json<T>(o: VlmRequest<T>): Promise<VlmJson<T>> {
    const content: ChatPart[] = [{ type: "text", text: o.prompt }, ...(o.texts ?? []).map((text) => ({ type: "text" as const, text }))];
    o.images.forEach((img, i) => {
      const caption = o.captions?.[i];
      if (caption) content.push({ type: "text", text: caption });
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${img.toString("base64")}`, detail: "high" } });
    });
    const max = Math.max(1, Math.min(2, o.maxAttempts ?? 1));
    let cost = 0, model = this.ep.model, attempts = 0;
    while (attempts < max && !o.signal?.aborted) {
      attempts++;
      const sentAt = Date.now();
      try {
        const r = await this.chat.chat({ messages: [{ role: "user", content }], schema: o.schema, signal: o.signal });
        cost += estimateCostUsd(r.model, r.usage);
        model = r.model;
        try {
          const value = o.parse(r.text);
          rawLog({ kind: "call", sentAt, ms: Date.now() - sentAt, attempt: attempts, ok: true, images: o.images.length, usage: r.usage, text: r.text });
          return { value, costUsd: cost, model, attempts };
        } catch (e) {
          rawLog({ kind: "call", sentAt, ms: Date.now() - sentAt, attempt: attempts, ok: false, why: headWithin((e as Error).message, 1500), images: o.images.length, usage: r.usage, text: r.text });
          /* 형식 오류: 다시 묻는다 */
        }
      } catch (e) {
        rawLog({ kind: "call", sentAt, ms: Date.now() - sentAt, attempt: attempts, ok: false, why: `호출 오류: ${(e as Error).message}`, images: o.images.length });
        return { value: null, costUsd: cost, model, attempts, error: (e as Error).message, ...(o.signal?.aborted ? { aborted: true } : {}) };
      }
    }
    if (o.signal?.aborted) return { value: null, costUsd: cost, model, attempts, error: reasonOf(o.signal), aborted: true };
    return { value: null, costUsd: cost, model, attempts, error: `형식이 ${attempts}번 틀림` };
  }
}

/** 속도 기록: VLM_RAW_LOG에 파일 경로가 있으면 사진 AI 호출(kind call)·사진 결과(photo)·YOLO 시간(yolo)을 JSON 한 줄씩 그 파일 끝에 더한다.
 *  비우면 아무것도 쓰지 않는다. call 줄에는 사진 AI 답 글 그대로가 들어간다(사진은 안 들어간다). */
export function rawLog(row: Record<string, unknown>): void {
  const path = process.env.VLM_RAW_LOG?.trim();
  if (path) appendFileSync(path, JSON.stringify({ at: Date.now(), ...row }) + "\n");
}
