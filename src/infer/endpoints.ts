// 추론 모드(INFERENCE_MODE=openai|vllm)는 미리 정한 VLM·FSM LLM 주소·모델 이름·키 자리·제공자 칸만 고른다. 코드 경로는 두 모드가 같다.
// openai: 개발(OpenAI API, OPENAI_API_KEY). vllm: AWS 같은 서버 vLLM(VLLM_API_KEY). 시험은 주소를 가짜 서버로 준다.
// VLM_BASE_URL·VLM_MODEL·VLM_API_KEY·VLM_EXTRA_BODY·PAM_LLM_BASE_URL·PAM_LLM_MODEL·PAM_LLM_API_KEY를 따로 주면 그 값을 쓴다(시험의 가짜 서버도 이 자리에 붙는다).
// VLM_CLOSER_MODEL은 가까이 보기 VLM 모델 이름만 바꾼다(같은 주소·키·요청 칸, 비우면 VLM 모델과 같음).
// FSM LLM(FSM 판단·야간 반성) 전송 값(max_tokens·시간 제한·문맥 길이)은 src/brain/llm/settings.ts.
export const INFERENCE_MODES = ["openai", "vllm"] as const;
export type InferenceMode = (typeof INFERENCE_MODES)[number];
export interface ModelEndpoint { baseUrl: string; model: string; apiKey: string; extraBody: Record<string, unknown> }
/** VLM 주소. closerModel은 가까이 보기 VLM 모델 이름이고 주소·키·요청 칸은 같다. */
export interface VlmEndpoint extends ModelEndpoint { closerModel: string }
/** warnings: 시작 로그에 남길 설정 경고(옛 이름을 새 이름으로 읽음 등). */
export interface Endpoints { mode: InferenceMode; vlm: VlmEndpoint; llm: LlmEndpoint; warnings: string[] }
type Env = Record<string, string | undefined>;

// vllm 모델 이름 vlm은 compose vllm의 --served-model-name이다(Hugging Face 모델은 compose LIVE_MODEL, 판단 LLM pam과 같은 서버).
// 사진 AI는 생각을 끈다(Qwen3.5는 기본이 생각 켬이다, 2026-12-04 실험과 같은 값).
export const VLM_PRESETS: Record<InferenceMode, { baseUrl: string; model: string; keyEnv: string; extraBody: Record<string, unknown> }> = {
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-5.5", keyEnv: "OPENAI_API_KEY", extraBody: { reasoning_effort: "none" } },
  vllm: { baseUrl: "http://vllm:8000/v1", model: "vlm", keyEnv: "VLLM_API_KEY", extraBody: { chat_template_kwargs: { enable_thinking: false } } },
};

/** FSM LLM 생각 켜기·끄기 칸 모양: OpenAI reasoning_effort, vLLM chat_template_kwargs.enable_thinking. */
export type LlmThinking = "openai" | "chat_template";
/** blocked: 이 주소로는 LLM을 부르지 않는 까닭(OpenRouter 주소). 있으면 준비 안 됨이다(/api/health ready.llm.reason). */
export interface LlmEndpoint extends ModelEndpoint { thinking: LlmThinking; blocked?: string }

// vllm 모델 이름은 compose LLM 서비스의 --served-model-name이다. openai는 VLM과 같은 OpenAI 모델·키다.
export const LLM_PRESETS: Record<InferenceMode, { baseUrl: string; model: string; keyEnv: string; thinking: LlmThinking; extraBody: Record<string, unknown> }> = {
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-5.4-mini", keyEnv: "OPENAI_API_KEY", thinking: "openai", extraBody: {} },
  vllm: { baseUrl: "http://vllm:8000/v1", model: "pam", keyEnv: "VLLM_API_KEY", thinking: "chat_template", extraBody: {} },
};

/** 예전 이름(2026-11-17 전)은 새 이름으로 읽고 시작 로그에 경고 한 줄을 남긴다: 지금 .env들(이 PC·팀원·EC2)이 옛 이름이다(2026-11-18 조정자 결정). */
const OLD_MODES: Record<string, { mode: InferenceMode; warning: string }> = {
  mock: { mode: "openai", warning: "[경고] INFERENCE_MODE=mock은 openai로 읽어요" },
  live: { mode: "vllm", warning: "[경고] INFERENCE_MODE=live는 vllm으로 읽어요" },
};
/** FSM LLM을 OpenRouter로 부르지 않는다(사용자 결정, 2026-11-18). 옛 .env의 PAM_LLM_BASE_URL이 이 주소면 막고 지우라고 알린다. */
const OPENROUTER = /(^|\.|\/\/)openrouter\.ai(:|\/|$)/i;
const OPENROUTER_NOTE = "OpenRouter는 더 쓰지 않아요, PAM_LLM_BASE_URL을 지우세요";

function modeOf(env: Env): { mode: InferenceMode; warnings: string[] } {
  const raw = env.INFERENCE_MODE?.trim() || "openai";
  if ((INFERENCE_MODES as readonly string[]).includes(raw)) return { mode: raw as InferenceMode, warnings: [] };
  if (Object.hasOwn(OLD_MODES, raw)) return { mode: OLD_MODES[raw]!.mode, warnings: [OLD_MODES[raw]!.warning] };
  throw new Error(`INFERENCE_MODE=${raw}: openai 또는 vllm이어야 합니다`);
}

/** VLM 한 장 분석 제한 시간(VLM_TIMEOUT_MS, 기본 10000). 동시 요청 풀과 OpenAI 호환 호출이 같은 값을 쓴다.
 *  2초마다 사진을 보내니 10초 넘게 걸린 답은 이미 다섯 장 뒤라 버린다(2026-12-04 실험 기본값). */
export function vlmTimeoutMs(env: Env): number {
  const v = Number(env.VLM_TIMEOUT_MS);
  return env.VLM_TIMEOUT_MS?.trim() && Number.isFinite(v) && v >= 1000 ? Math.floor(v) : 10_000;
}

function extraBodyOf(raw: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error(`VLM_EXTRA_BODY=${raw}: JSON 객체여야 합니다`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`VLM_EXTRA_BODY=${raw}: JSON 객체여야 합니다`);
  return v as Record<string, unknown>;
}

export function loadEndpoints(env: Env): Endpoints {
  const { mode, warnings } = modeOf(env);
  const v = (k: string) => env[k]?.trim() || undefined;
  const p = VLM_PRESETS[mode];
  const pp = LLM_PRESETS[mode];
  const extra = v("VLM_EXTRA_BODY");
  const model = v("VLM_MODEL") ?? p.model;
  const llmUrl = (v("PAM_LLM_BASE_URL") ?? pp.baseUrl).replace(/\/+$/, "");
  const openRouter = OPENROUTER.test(llmUrl);
  return {
    mode,
    vlm: {
      baseUrl: (v("VLM_BASE_URL") ?? p.baseUrl).replace(/\/+$/, ""), model,
      apiKey: v("VLM_API_KEY") ?? v(p.keyEnv) ?? "", extraBody: extra ? extraBodyOf(extra) : { ...p.extraBody },
      closerModel: v("VLM_CLOSER_MODEL") ?? model,
    },
    llm: {
      baseUrl: llmUrl, model: v("PAM_LLM_MODEL") ?? pp.model,
      apiKey: v("PAM_LLM_API_KEY") ?? v(pp.keyEnv) ?? "", thinking: pp.thinking, extraBody: structuredClone(pp.extraBody),
      ...(openRouter ? { blocked: OPENROUTER_NOTE } : {}),
    },
    warnings: [...warnings, ...(openRouter ? [`[경고] ${OPENROUTER_NOTE}`] : [])],
  };
}
