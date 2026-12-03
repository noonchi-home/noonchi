// 시험용 FSM LLM 자리(OpenAI 호환 /v1/chat/completions, GET /v1/models). 서버에는 PAM_LLM_BASE_URL=url(fsmLlmEnv)로 붙인다.
// 사용자 FSM 판단(Trigger Perception, 판단 글이 「[Current state]」·「[지금 상태]」로 시작) 요청은 picks에, 그 밖의 요청은 requests에 차례대로 남긴다.
import { createServer, type ServerResponse } from "node:http";
import { listenRetry } from "../../src/shared/net.js";

export interface FakeFsmLlm {
  /** 서버의 PAM_LLM_BASE_URL(…/v1). */
  url: string;
  /** 사용자 FSM 판단이 아닌 LLM 요청 본문(차례대로). */
  requests: Record<string, unknown>[];
  /** 받은 사용자 FSM 판단 요청: 지시문과 판단 글, 실제 본문(차례대로). */
  picks: { system: string; text: string; request: Record<string, unknown> }[];
  close(): Promise<void>;
}
export interface FakeFsmLlmOptions {
  /** 사용자 FSM 판단 답(기본 Trigger 없음·상태 모름). 문자열이면 답 글 그대로. */
  pick?: (text: string) => unknown;
  /** 그 밖의 요청 답(기본 빈 객체). 문자열이면 답 글 그대로. */
  answer?: (body: Record<string, unknown>) => unknown;
}

/** 서버에 넘길 FSM LLM 환경(가짜 서버 주소, 실제 키 대신 가짜 키). */
export const fsmLlmEnv = (llm: Pick<FakeFsmLlm, "url">) => ({ PAM_LLM_BASE_URL: llm.url, PAM_LLM_API_KEY: "fake-key" });

/** 사용자 FSM 판단 기본 답: 바뀐 것 없음, 상태 모름. */
const NO_TRIGGER = { observation: "-", reasoning: "-", state: "unknown", trigger: "none", evidence: null };
const textOf = (c: string | { text?: string }[] | undefined) => typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? "").join("");

export async function startFakeFsmLlm(o: FakeFsmLlmOptions = {}): Promise<FakeFsmLlm> {
  const requests: Record<string, unknown>[] = [];
  const picks: FakeFsmLlm["picks"] = [];
  const send = (res: ServerResponse, b: unknown) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(b));
  };
  const reply = (res: ServerResponse, model: string, answer: unknown) => send(res, { id: "fake", object: "chat.completion", created: 0, model,
    choices: [{ index: 0, message: { role: "assistant", content: typeof answer === "string" ? answer : JSON.stringify(answer) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") return send(res, { object: "list", data: [] });
    // 조각을 모아 한 번에 읽는다(조각마다 글로 바꾸면 조각 끝에 걸린 한글이 깨진다)
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as Record<string, unknown> & { messages: { content: string | { text: string }[] }[]; model: string };
    const text = textOf(body.messages[1]?.content);
    if (/^\[(Current state|지금 상태)\]/.test(text)) {
      picks.push({ system: textOf(body.messages[0]?.content), text, request: body });
      return reply(res, body.model, o.pick?.(text) ?? NO_TRIGGER);
    }
    requests.push(body);
    reply(res, body.model, o.answer?.(body) ?? {});
  });
  const { port } = await listenRetry(server, 0, "127.0.0.1");
  return {
    url: `http://127.0.0.1:${port}/v1`, requests, picks,
    close: () => new Promise((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}
