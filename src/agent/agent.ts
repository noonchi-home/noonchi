// 에이전트: LLM 공급자 + 도구 호출 루프(최대 6라운드) + 세션별 대화 기억.
// 가전 명령·외부 연락은 묻지 않고 바로 한다.
// 외부 연락(call_service): 받는 이는 등록부(contacts)에서 정하고(등록이 없으면 「…연락처가 등록되지 않았어요.」), 외부 연락 통로(service, CALL_SERVICE_URL)로 바로 보내고,
// 통로가 없으면 부르지 않고 「연결 없음」. 실제 폰 답은 그 결과 글이다.
// id는 보내기 전에 다시 보내기 기억(retries, 집마다 파일)에 남긴다: 확인 불가거나 보내는 사이 서버가 꺼져도, 접수(2xx)가 확인될 때까지 같은 내용의 연락은
// 같은 id로 보낸다(전화 서비스가 같은 id를 한 번만 처리). 그 기억을 읽을 수 없으면 보내지 않는다.
// /events로 내보내는 사본은 KEEP_HEARD_TEXT가 꺼져 있으면 외부 연락의 받는 이·보낼 내용을 가린다. 모델 대화에 그 내용이 남으므로 같은 세션이 이어지는 동안 계속 가린다
// (실제 폰이 받는 답은 그대로).
// 결과(보냄·연결 없음·실패·확인 불가·취소)는 onService로 알린다(서버가 기록 DB·대시보드 말풍선 카드에 남긴다).

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentAction, AgentEvent, ChatResult } from "../contract/events.js";
import type { DeviceHub, RoomSpec } from "../contract/devices.js";
import type { Policy } from "./policy.js";
import { buildSystemPrompt } from "./prompts.js";
import { LAYOUT_TOOLS, type LayoutTools } from "./layoutTools.js";
import { observe } from "./observe.js";
import { HEARD_MARK, redactSaid } from "../world/labels.js";
import { AGENT_TOOLS, LEAVE_IT, localBackend, runTool, unverifiedSentence, type ToolBackend, type ToolDef, type ToolResult } from "./tools.js";
import { headWithin } from "../shared/cut.js";
import type { ServiceCall, ServiceOutcome, ServiceResult } from "../contract/service.js";
import type { CallServiceSent } from "../infer/call-service.js";
import {
  CALL_SERVICE, SERVICE_BLOCKED, SERVICE_RETRY_BROKEN, SERVICE_UNCONNECTED, ServiceRetryStore, serviceReply, serviceSecrets,
  type ServiceContacts, type ServiceRetryBook,
} from "./service.js";

export type { AgentAction, AgentEvent, ChatResult } from "../contract/events.js";

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface ToolCallResult {
  call: ToolCall;
  content: string;     // 모델에게 줄 JSON 문자열
  isError: boolean;
  result: ToolResult;  // 같은 내용
}

export interface StepOptions {
  system: string;
  tools: ToolDef[];
  allowTools: boolean; // false면 도구 없이 답해야 한다(라운드 한도)
  /** 끊으면 공급자 요청을 취소한다(계획 모드의 시간 한도·새 판단). */
  signal?: AbortSignal;
  /** 응답 하나의 출력 토큰 상한(없으면 공급자 기본). */
  maxOutputTokens?: number;
  /** 이 도구 하나를 바로 부르게 하고 응답 하나에 호출 하나만 받는다(계획 모드 submit_plan). allowTools가 false면 무시한다. */
  forceTool?: string;
  /** 넘긴 도구 중 하나를 꼭 부르게 하고 응답 하나에 호출 하나만 받는다(관찰 모드). forceTool이 먼저이고, allowTools가 false면 무시한다.
   *  Anthropic은 생각이 늘 켜져 강제하지 못해 병렬 호출만 끈다. */
  requireTool?: boolean;
}

/** 응답 하나의 토큰 사용량. input은 캐시에서 읽은 것(cached)을 포함한 전체 입력이다. reasoning은 output 가운데 생각 토큰(공급자가 알려 줄 때만). */
export interface StepUsage {
  model: string;
  input: number;
  cached: number;
  output: number;
  reasoning?: number;
}

export interface StepResult {
  text: string;
  calls: ToolCall[];
  /** 공급자 응답이 사용량을 알려 줄 때만 있다. */
  usage?: StepUsage;
}

/** LLM 공급자: 대화 상태(state)는 공급자 형식으로 공급자가 관리한다. */
export interface LlmProvider {
  readonly name: string;
  readonly model?: string;
  createState(): unknown;
  addUserMessage(state: unknown, text: string): void;
  /** 모델을 한 번 부르고, 응답을 state에 덧붙인 뒤 도구 호출·글을 돌려준다. */
  step(state: unknown, opts: StepOptions): Promise<StepResult>;
  addToolResults(state: unknown, results: ToolCallResult[]): void;
  /** 모델 밖에서 처리한 대화를 기록한다. */
  addExchange?(state: unknown, user: string, assistant: string): void;
}

/** 서버 안 에이전트에게만 받는 '생각' 인자. MCP 도구에는 없다. */
const REASON = z.string().min(1).max(200).describe("왜 이 도구를 부르는지 한국어 한 문장(기기 id·JSON 없이). 화면의 추론 과정에 보인다.");

function withReason(tool: ToolDef): ToolDef {
  return { ...tool, schema: tool.schema.extend({ reason: REASON }) };
}

export interface AgentOptions {
  hub: DeviceHub;
  policy: Policy;
  provider: LlmProvider;
  rooms?: RoomSpec[];
  maxToolRounds?: number;
  maxSessions?: number;
  onEvent?: (e: AgentEvent) => void;
  /** 배치 보정 도구(find_objects·move_object…)를 켠다. */
  layout?: LayoutTools;
  /** 참이면 들은 말(heard) 차례의 이벤트에도 그 말을 그대로 싣는다(KEEP_HEARD_TEXT). 기본은 「들은 말 있음」으로 가리고, 답 글·도구 까닭에 옮긴 그 말도 뺀다. */
  keepHeard?: boolean;
  /** 외부 연락 통로(src/infer/call-service.ts, CALL_SERVICE_URL). 없으면 부르지 않고 「전화 서비스가 아직 연결되지 않았어요.」. */
  service?: ServiceLine | null;
  /** 외부 연락 결과(보냄·연결 없음·실패·확인 불가·취소)마다 부른다. */
  onService?: (r: ServiceResult) => void;
  /** 외부 연락 받는 이 등록부(src/agent/service.ts loadContacts). 없는 종류는 연락하지 않는다. */
  contacts?: ServiceContacts;
  /** 외부 연락 다시 보내기 기억(src/agent/service.ts ServiceRetryStore, 집마다 파일). 없으면 이 프로세스 안에서만. */
  retries?: ServiceRetryBook;
  /** 할 일 부탁(request_task): 행동 이름과 그 차례의 사람 말을 받아 실행 추적의 말 부탁 길로 넘긴다. 없으면 받지 않는다. */
  onRequest?: (task: string, heard: string) => ToolResult;
}

/** 외부 연락을 보내는 곳(CallServiceClient). */
export interface ServiceLine { send(call: ServiceCall, meta: { id: string; requestedAt: string }): Promise<CallServiceSent> }

/** 외부 연락 하나를 보낸 결과: 실제 폰 답(reply). */
interface SendResult { ok: boolean; reply: string; error?: string }

interface Session {
  id: string;
  state: unknown;
  lastUsed: number;
  queue: Promise<unknown>;
  /** 지금 차례가 들은 말이고 가려야 하면 그 말(이벤트에 싣지 않는다). */
  hide: string | null;
  /** 이 세션에서 보낸 외부 연락의 받는 이·보낼 내용(가려야 하면 이벤트 사본에서 뺀다. 모델 대화에 남으므로 세션 동안 지킨다). */
  secrets: string[];
}

/** 기록·방송하는 까닭 글 상한. */
const REASON_MAX = 200;

/** 값 안의 모든 글에서 들은 말을 뺀 사본(이벤트로 내보낼 때). */
function hideIn<T>(value: T, said: string): T {
  if (typeof value === "string") return redactSaid(value, [said]) as T;
  if (Array.isArray(value)) return value.map((v) => hideIn(v, said)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideIn(v, said)])) as T;
  return value;
}

/** 닫은 뒤(집을 닫는 중) 받은 말의 답. */
export const AGENT_CLOSED = "집을 닫는 중이라 요청을 받지 않았어요.";

/** 값 안의 모든 글에서 가릴 글들을 뺀 사본(이벤트로 내보낼 때). */
function hideAllIn<T>(value: T, hidden: readonly string[]): T {
  if (typeof value === "string") return hideTexts(value, hidden) as T;
  if (Array.isArray(value)) return value.map((v) => hideAllIn(v, hidden)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideAllIn(v, hidden)])) as T;
  return value;
}

/** 글에서 가릴 글들을 뺀 사본(긴 것부터). */
function hideTexts(text: string, hidden: readonly string[]): string {
  const list = [...new Set(hidden.filter((h) => h.trim()))].sort((a, b) => b.length - a.length);
  return list.length ? redactSaid(text, list) : text;
}

/** heard: 늘 듣는 실제 폰이 들은 말. */
export interface ChatOptions { heard?: boolean }

/** 오류를 짧은 설명으로(키처럼 보이는 문자열은 가린다). */
export function describeError(e: unknown): string {
  const err = e as { status?: number; name?: string; message?: string };
  const msg = headWithin(String(err?.message ?? e).replace(/(sk-[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, "$1***"), 300);
  return err?.status && !msg.startsWith(String(err.status)) ? `HTTP ${err.status} ${msg}` : msg;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export class Agent {
  readonly provider: LlmProvider;
  private readonly hub: DeviceHub;
  private readonly policy: Policy;
  private readonly rooms?: RoomSpec[];
  private readonly maxRounds: number;
  private readonly maxSessions: number;
  private readonly keepHeard: boolean;
  /** 자르기 전 까닭(들은 말을 먼저 가린 뒤 자르려고). */
  private readonly rawReason = new WeakMap<AgentAction, string>();
  private readonly layout?: LayoutTools;
  private readonly tools: ToolDef[];
  /** 모델에게 보이는 도구(reason 필수). 실행은 tools로 한다. */
  private readonly modelTools: ToolDef[];
  private readonly sessions = new Map<string, Session>();
  private readonly listeners = new Set<(e: AgentEvent) => void>();
  private prompt?: { key: string; text: string };
  private readonly service: ServiceLine | null;
  private readonly onService?: (r: ServiceResult) => void;
  private readonly contacts: ServiceContacts;
  private readonly retries: ServiceRetryBook;
  private readonly onRequest?: (task: string, heard: string) => ToolResult;
  /** 이 에이전트가 보내기를 기다리거나 보내는 중인 외부 연락. 닫을 때 기다리는 것은 취소하고 보내는 중인 것은 끝날 때까지 기다린다. */
  private readonly sends = new Set<{ started: boolean; finish(r: SendResult): boolean; cancel(): void; done: Promise<void> }>();
  /** 닫혔다(집을 닫음): 새 외부 연락은 보내지 않고 취소로 끝낸다. */
  private closed = false;
  /** 닫을 때 끊는 모델 호출 신호. */
  private readonly stopModel = new AbortController();

  constructor(opts: AgentOptions) {
    this.hub = opts.hub;
    this.policy = opts.policy;
    this.provider = opts.provider;
    this.rooms = opts.rooms;
    this.service = opts.service ?? null;
    this.onService = opts.onService;
    this.contacts = opts.contacts ?? {};
    this.retries = opts.retries ?? new ServiceRetryStore(null);
    this.onRequest = opts.onRequest;
    this.maxRounds = opts.maxToolRounds ?? 6;
    this.maxSessions = opts.maxSessions ?? 200;
    this.keepHeard = opts.keepHeard === true;
    this.layout = opts.layout;
    const dialog = AGENT_TOOLS.filter((t) => !t.planOnly);
    this.tools = opts.layout ? [...dialog, ...LAYOUT_TOOLS] : dialog;
    this.modelTools = this.tools.map(withReason);
    if (opts.onEvent) this.listeners.add(opts.onEvent);
  }

  subscribe(cb: (e: AgentEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /** 사용자 메시지 하나를 처리한다. 같은 세션의 요청은 차례로 처리한다. */
  chat(sessionId: string, message: string, opts: ChatOptions = {}): Promise<ChatResult> {
    const s = this.session(sessionId);
    return this.serialize(s, () => this.handle(s, message, opts));
  }

  resetSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  // ── 내부 ────────────────────────────────────────────────

  private async handle(s: Session, message: string, opts: ChatOptions): Promise<ChatResult> {
    // 닫은 뒤(집을 닫는 중)에는 모델을 부르지 않고 도구도 쓰지 않는다
    if (this.closed) return { sessionId: s.id, reply: AGENT_CLOSED, actions: [], provider: this.provider.name };
    const actions: AgentAction[] = [];
    // 늘 듣는 실제 폰이 들은 말은 이벤트(/events 방송)에 싣지 않는다: 돌려주는 답(폰이 읽는 글)은 그대로
    const said = opts.heard && !this.keepHeard && message.trim() ? message.trim() : null;
    s.hide = said;
    const sent: string[] = [];
    let reply = await this.runModel(s, message, actions, sent);
    // 외부 연락을 보냈으면 실제 폰 답은 그 결과 글(「AS센터에 전화를 요청했어요.」), 막았으면(받는 이 없음·기억을 읽을 수 없음) 정한 답(「AS센터 연락처가 등록되지 않았어요.」)
    const missing = actions.find((a) => a.tool === CALL_SERVICE && a.error !== undefined && SERVICE_BLOCKED.has(a.error));
    if (missing) reply = missing.error!;
    else if (sent.length) reply = sent.at(-1)!;
    s.hide = null;
    // 이벤트 사본: 들은 말과(가려야 하면) 이 세션 외부 연락의 받는 이·보낼 내용을 뺀다
    const secrets = this.keepHeard ? [] : s.secrets;
    this.emit({
      event: "reply", sessionId: s.id, message: said ? HEARD_MARK : hideTexts(message, secrets), reply: hideTexts(reply, [...(said ? [said] : []), ...secrets]),
      actions: actions.map((a) => this.outward(a, said, secrets)),
    });
    return { sessionId: s.id, reply, actions, provider: this.provider.name };
  }

  /** 이벤트로 내보내는 action: 외부 연락이면 받는 이·보낼 내용을 가리고(publicAction), 들은 말 차례면 그 말을 통째로 가리고, 세션의 외부 연락 내용(secrets)도 뺀 사본.
   *  까닭은 자르기 전 글(rawReason)에서 모두 가린 뒤 headWithin으로 자른다(가릴 글이 자르는 경계에 걸려 일부가 남지 않게). */
  private outward(a: AgentAction, said: string | null, secrets: readonly string[]): AgentAction {
    const pub = this.publicAction(a);
    if (!said && !secrets.length) return pub;
    const raw = pub === a ? this.rawReason.get(a) : undefined;
    let out: AgentAction = raw !== undefined ? { ...pub, reason: raw } : pub;
    if (said) out = hideIn(out, said);
    if (secrets.length) {
      // 글 칸만 가린다(도구 이름·기기 id·때는 그대로)
      const t = (v: string | undefined) => (v === undefined ? undefined : hideTexts(v, secrets));
      out = { ...out, args: hideAllIn(out.args, secrets), reason: t(out.reason), message: t(out.message), observation: t(out.observation), error: t(out.error) };
    }
    return out.reason === undefined ? out : { ...out, reason: headWithin(out.reason, REASON_MAX) };
  }

  /** 외부 연락 action의 이벤트 사본(KEEP_HEARD_TEXT가 꺼져 있을 때): 종류·가전 id만 두고 받는 이·보낼 내용·모델 까닭을 가린다. 그 밖은 그대로. */
  private publicAction(a: AgentAction): AgentAction {
    if (this.keepHeard || a.tool !== CALL_SERVICE) return a;
    return {
      ...a, args: { kind: a.args.kind, device_id: a.args.device_id ?? null, detail: HEARD_MARK },
      reason: a.reason === undefined ? undefined : HEARD_MARK,
      observation: a.observation === undefined ? undefined : a.ok ? a.observation : HEARD_MARK,
    };
  }

  /** sent: 외부 연락 결과 글(보냄·연결 없음·실패·확인 불가·막음)을 차례로 받는다. */
  private async runModel(s: Session, message: string, actions: AgentAction[], sent: string[]): Promise<string> {
    const onRequest = this.onRequest;
    const backend: ToolBackend = {
      ...localBackend(this.hub, this.policy, this.rooms, this.layout),
      ...(onRequest ? { request: (task: string) => onRequest(task, message) } : {}),
      service: {
        contacts: this.contacts,
        blocked: () => this.retries.problem(),
        send: async (call) => {
          s.secrets.push(...serviceSecrets(call));
          const r = await this.sendService(call);
          sent.push(r.reply);
          return r.ok ? { ok: true, message: r.reply } : { ok: false, error: r.reply };
        },
      },
    };
    const system = this.systemPrompt();
    try {
      this.provider.addUserMessage(s.state, message);
      // 이번 차례에 부른 도구가 넘기기(leave_it)뿐이면 답하지 않는다: 가전 요청이 아닌 말은 판단 모델이 듣고 돕는다(실제 폰은 빈 글을 보이지도 읽지도 않는다)
      const called = new Set<string>();
      for (let round = 0; ; round++) {
        const allowTools = round < this.maxRounds;
        if (this.closed) throw new Error(AGENT_CLOSED);
        const r = await this.modelStep(s.state, { system, tools: this.modelTools, allowTools });
        // 모델 답을 기다리는 동안 닫혔으면(모델이 끊기를 듣지 않았어도) 그 답의 도구는 하나도 실행하지 않는다
        if (this.closed) throw new Error(AGENT_CLOSED);
        if (r.calls.length === 0) return called.size === 1 && called.has(LEAVE_IT) ? "" : r.text.trim() || "(답이 비어 있어요)";
        if (!allowTools) {
          // 한도를 넘긴 호출은 실행하지 않고 결과만 채워 대화 형식을 맞춘다
          this.provider.addToolResults(s.state, r.calls.map((call) => {
            const result: ToolResult = { ok: false, error: `도구 호출 한도(${this.maxRounds}라운드)를 넘어 실행하지 않았습니다.` };
            return { call, content: JSON.stringify(result), isError: true, result };
          }));
          return r.text.trim() || `도구 호출 한도(${this.maxRounds}라운드)를 넘어 멈췄어요. 요청을 나눠서 다시 말씀해 주세요.`;
        }
        const results: ToolCallResult[] = [];
        for (const call of r.calls) {
          // 앞 도구를 실행하는 동안 닫혔으면 남은 도구는 실행하지 않는다(가전 말고 배치 저장 같은 것도)
          if (this.closed) throw new Error(AGENT_CLOSED);
          called.add(call.name);
          results.push(await this.execute(s, call, backend, actions));
        }
        this.provider.addToolResults(s.state, results);
      }
    } catch (e) {
      // 대화 상태가 어긋났을 수 있으니 새로 시작한다. 닫아서 끊은 호출이면 닫는 중이라는 답
      s.state = this.provider.createState();
      if (this.closed) return AGENT_CLOSED;
      return `에이전트(LLM) 호출에 실패했습니다: ${describeError(e)}`;
    }
  }

  /** 모델 한 번: 호출마다 신호를 따로 만들어 닫기(stopModel)에 잇고, 끝나면 그 이음을 뗀다(오래 쓰는 신호에 듣는 쪽이 쌓이지 않게). */
  private async modelStep(state: unknown, opts: StepOptions): Promise<StepResult> {
    const call = new AbortController();
    const stop = () => call.abort(this.stopModel.signal.reason);
    this.stopModel.signal.addEventListener("abort", stop, { once: true });
    try {
      return await this.provider.step(state, { ...opts, signal: call.signal });
    } finally {
      this.stopModel.signal.removeEventListener("abort", stop);
    }
  }

  private async execute(s: Session, call: ToolCall, backend: ToolBackend, actions: AgentAction[]): Promise<ToolCallResult> {
    // 생각(reason)은 떼어 기록만 하고, 도구는 원래 인자로 실행한다
    const { reason, ...args } = isRecord(call.args) ? call.args : {};
    const result = await runTool(call.name, args, backend, this.tools);
    const action: AgentAction = {
      tool: call.name, args, ok: result.ok, message: result.message, error: result.error,
      deviceId: result.device?.id, deviceLabel: result.device?.label,
      reason: typeof reason === "string" && reason.trim() ? headWithin(reason.trim(), REASON_MAX) : undefined,
      observation: observe(call.name, result),
      at: new Date().toISOString(),
    };
    if (typeof reason === "string" && reason.trim()) this.rawReason.set(action, reason.trim());
    actions.push(action);
    // 들은 말 차례면 내보내는 action은 통째로 가린다(인자·결과 글·관찰·까닭). 실행한 인자와 돌려주는 action은 그대로
    this.emit({ event: "action", sessionId: s.id, action: this.outward(action, s.hide, this.keepHeard ? [] : s.secrets) });
    return { call, content: JSON.stringify(result), isError: !result.ok, result };
  }

  /** 외부 연락: 통로가 있으면 보내고(2xx 보냄, 답 없음·끊김 확인 불가, 그 밖 실패), 없으면 부르지 않는다(연결 없음). 결과를 알리고 답한다.
   *  id는 새 값이고, 같은 내용의 앞 연락이 남아 있으면 그 id다. 보내기 전에 기억에 남기고(보내는 사이 꺼져도 남는다),
   *  접수(2xx)가 확인되거나 앞 기억 없이 실패한 새 연락이면 잊는다(확인 불가가 남은 연락은 닿지 못함·2xx 아닌 답으로 잊지 않는다).
   *  기억을 읽거나 쓸 수 없으면 보내지 않는다.
   *  같은 내용(같은 기억 열쇠)의 보내기는 앞 것이 끝난 뒤 차례로 한다(앞 새 연락의 실패가 보내는 중인 다음 연락의 id를 지우지 않게).
   *  차례는 집 파일마다 하나라(retries.queue) 집을 바꿔 에이전트가 둘이어도 같다. 닫힌 뒤거나 차례 전에 닫히면 보내지 않고 취소로 끝낸다. */
  private sendService(call: ServiceCall): Promise<SendResult> {
    if (this.closed) return Promise.resolve(this.cancelSend(call));
    let resolveResult!: (r: SendResult) => void;
    const result = new Promise<SendResult>((r) => { resolveResult = r; });
    let settled = false;
    const finish = (r: SendResult) => {
      if (settled) return false;
      settled = true;
      resolveResult(r);
      return true;
    };
    const job = {
      started: false, finish,
      cancel: () => { if (!job.started && !settled) finish(this.cancelSend(call)); },
      done: Promise.resolve(),
    };
    job.done = this.retries.queue(call, async () => {
      if (settled) return;
      job.started = true;
      finish(await this.sendOnce(call));
    }).catch((e: unknown) => {
      finish({ ok: false, reply: serviceReply(call.kind, "failed"), error: (e as Error).message });
    });
    this.sends.add(job);
    void job.done.then(() => this.sends.delete(job));
    return result;
  }

  /** 닫는다(집을 닫음): 새 말은 받지 않고(AGENT_CLOSED), 차례를 기다리던 외부 연락은 보내지 않고 취소로 끝내고(결과 cancelled),
   *  진행 중인 모델 호출은 끊는다(그 말의 답은 AGENT_CLOSED). 보내는 중인 것은 끝날 때까지 기다린다.
   *  가전 명령은 정책을 닫아(Policy.close) 막는다. */
  async close(): Promise<void> {
    this.closed = true;
    this.stopModel.abort(new Error(AGENT_CLOSED));
    const sends = [...this.sends];
    for (const j of sends) j.cancel();
    await Promise.allSettled(sends.filter((j) => j.started).map((j) => j.done));
  }

  /** 보내지 않고 취소로 끝낸 외부 연락의 답(결과를 알린다). */
  private cancelSend(call: ServiceCall): SendResult {
    const reply = serviceReply(call.kind, "cancelled");
    this.serviceDone(call, "cancelled");
    return { ok: false, reply, error: reply };
  }

  private async sendOnce(call: ServiceCall): Promise<SendResult> {
    const at = new Date().toISOString();
    let prev: string | null = null;
    let id: string = randomUUID();
    let blocked: string | null = null;
    if (this.service) {
      try {
        prev = this.retries.idFor(call);
        id = prev ?? id;
        this.retries.unsure(call, id);
      } catch (e) {
        blocked = (e as Error).message;
      }
    }
    const sent = this.service && !blocked ? await this.service.send(call, { id, requestedAt: at }) : null;
    const outcome: ServiceOutcome = blocked ? "failed" : !sent ? "unconnected" : sent.ok ? "sent" : sent.unknown ? "unknown" : "failed";
    if (sent) {
      try {
        if (outcome === "unknown") this.retries.unsure(call, id);
        else if (outcome === "sent" || prev === null) this.retries.settled(call);
      } catch {
        // 기억을 쓰지 못했다: 다음 연락은 blocked로 막힌다
      }
    }
    const error = blocked ?? (!sent ? SERVICE_UNCONNECTED : sent.ok ? undefined : sent.error);
    const reply = blocked ? SERVICE_RETRY_BROKEN : serviceReply(call.kind, outcome);
    this.serviceDone(call, outcome, id, error);
    const ok = outcome === "sent";
    return { ok, reply, ...(error ? { error } : {}) };
  }

  /** 외부 연락 결과 하나를 알린다(구독자 오류는 무시). */
  private serviceDone(call: ServiceCall, outcome: ServiceOutcome, id: string = randomUUID(), error?: string): void {
    try {
      this.onService?.({ id, call, outcome, atMs: Date.now(), ...(error && (outcome === "failed" || outcome === "unknown") ? { error } : {}) });
    } catch {
      // 기록 실패가 답을 막지 않게 한다
    }
  }

  private session(id: string): Session {
    const key = id || "default";
    let s = this.sessions.get(key);
    if (!s) {
      if (this.sessions.size >= this.maxSessions) {
        const oldest = [...this.sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
        if (oldest) this.sessions.delete(oldest.id);
      }
      s = { id: key, state: this.provider.createState(), lastUsed: Date.now(), queue: Promise.resolve(), hide: null, secrets: [] };
      this.sessions.set(key, s);
    }
    s.lastUsed = Date.now();
    return s;
  }

  private serialize<T>(s: Session, fn: () => Promise<T>): Promise<T> {
    const next = s.queue.then(fn, fn);
    s.queue = next.catch(() => undefined);
    return next;
  }

  private systemPrompt(): string {
    const devices = this.hub.list();
    const key = devices.map((d) => `${d.id}:${d.label}`).join("|");
    if (this.prompt?.key !== key) this.prompt = { key, text: buildSystemPrompt(devices, this.rooms, { layout: !!this.layout }) };
    return this.prompt.text;
  }

  private emit(e: AgentEvent): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(e);
      } catch {
        // 구독자 오류는 무시
      }
    }
  }
}

export function newSessionId(): string {
  return randomUUID();
}
