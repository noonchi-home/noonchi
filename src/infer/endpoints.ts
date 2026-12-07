// 추론 모드(INFERENCE_MODE=openai|vllm)는 VLM과 FSM LLM의 기본값을 고른다. PERCEPTION_MODE=aws-gpu는 VLM 기본값에만 적용된다.
// openai: 개발(OpenAI API, OPENAI_API_KEY). vllm: AWS 같은 서버 vLLM(VLLM_API_KEY). 시험은 주소를 가짜 서버로 준다.
// VLM_BASE_URL·VLM_MODEL·VLM_API_KEY·VLM_EXTRA_BODY·PAM_LLM_BASE_URL·PAM_LLM_MODEL·PAM_LLM_API_KEY를 따로 주면 그 값을 쓴다(시험의 가짜 서버도 이 자리에 붙는다).
// VLM_CLOSER_MODEL은 가까이 보기 VLM 모델 이름만 바꾼다(같은 주소·키·요청 칸, 비우면 VLM 모델과 같음).
// FSM LLM(FSM 판단·야간 반성) 전송 값(max_tokens·시간 제한·문맥 길이)은 src/brain/llm/settings.ts.
import { loadPerceptionMode, perceptionBaseUrl } from "./perception.js";

export const INFERENCE_MODES = ["openai", "vllm"] as const;
export type InferenceMode = (typeof INFERENCE_MODES)[number];
export interface ModelEndpoint { baseUrl: string; model: string; apiKey: string; extraBody: Record<string, unknown> }
/** VLM 주소. closerModel은 가까이 보기 VLM 모델 이름이고 주소·키·요청 칸은 같다. */
export interface VlmEndpoint extends ModelEndpoint { closerModel: string }
/** warnings: 시작 로그에 남길 설정 경고(옛 이름을 새 이름으로 읽음 등). */
export interface Endpoints { mode: InferenceMode; vlm: VlmEndpoint; llm: LlmEndpoint; warnings: string[] }
type Env = Record<string, string | undefined>;

// vllm 모델 이름 vlm은 compose vllm의 --served-model-name이다(Hugging Face 모델은 compose LIVE_MODEL, 판단 LLM pam과 같은 서버).
// 사진 AI는 생각을 끈다(Qwen3.5는 기본이 생각 켬이다, 실험과 같은 값).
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

/** 이전 .env 파일도 시작할 수 있게 추론 모드의 옛 이름을 변환하고 시작 로그에 경고를 남긴다. */
const OLD_MODES: Record<string, { mode: InferenceMode; warning: string }> = {
  mock: { mode: "openai", warning: "[경고] INFERENCE_MODE=mock은 openai로 읽어요" },
  live: { mode: "vllm", warning: "[경고] INFERENCE_MODE=live는 vllm으로 읽어요" },
};
/** FSM LLM을 OpenRouter로 부르지 않는다. 옛.env의 PAM_LLM_BASE_URL이 이 주소면 막고 지우라고 알린다. */
const OPENROUTER = /(^|\.|\/\/)openrouter\.ai(:|\/|$)/i;
const OPENROUTER_NOTE = "OpenRouter는 더 쓰지 않아요, PAM_LLM_BASE_URL을 지우세요";

function modeOf(env: Env): { mode: InferenceMode; warnings: string[] } {
  const raw = env.INFERENCE_MODE?.trim() || "openai";
  if ((INFERENCE_MODES as readonly string[]).includes(raw)) return { mode: raw as InferenceMode, warnings: [] };
  if (Object.hasOwn(OLD_MODES, raw)) return { mode: OLD_MODES[raw]!.mode, warnings: [OLD_MODES[raw]!.warning] };
  throw new Error(`INFERENCE_MODE=${raw}: openai 또는 vllm이어야 합니다`);
}

/** VLM 한 장 분석 제한 시간(VLM_TIMEOUT_MS, 기본 10000). 동시 요청 풀과 OpenAI 호환 호출이 같은 값을 쓴다.
 *  2초마다 사진을 보내니 10초 넘게 걸린 답은 이미 다섯 장 뒤라 버린다. */
export function vlmTimeoutMs(env: Env): number {
  const v = Number(env.VLM_TIMEOUT_MS);
  return env.VLM_TIMEOUT_MS?.trim() && Number.isFinite(v) && v >= 1000 ? Math.floor(v) : 10_000;
}

function extraBodyOf(raw: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error("VLM_EXTRA_BODY는 JSON 객체여야 합니다.");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("VLM_EXTRA_BODY는 JSON 객체여야 합니다.");
  return v as Record<string, unknown>;
}

function llmForMode(env: Env, mode: InferenceMode): LlmEndpoint {
  const preset = LLM_PRESETS[mode];
  const baseUrl = (env.PAM_LLM_BASE_URL?.trim() || preset.baseUrl).replace(/\/+$/, "");
  return {
    baseUrl, model: env.PAM_LLM_MODEL?.trim() || preset.model,
    apiKey: env.PAM_LLM_API_KEY?.trim() || env[preset.keyEnv]?.trim() || "",
    thinking: preset.thinking, extraBody: structuredClone(preset.extraBody),
    ...(OPENROUTER.test(baseUrl) ? { blocked: OPENROUTER_NOTE } : {}),
  };
}

export function loadLlmEndpoint(env: Env): LlmEndpoint {
  return llmForMode(env, modeOf(env).mode);
}

export function loadEndpoints(env: Env, { injectedVlm = false } = {}): Endpoints {
  const { mode, warnings } = modeOf(env);
  const perception = loadPerceptionMode(env);
  const vlmMode = injectedVlm ? "legacy" : perception;
  const v = (k: string) => env[k]?.trim() || undefined;
  const p = VLM_PRESETS[vlmMode === "aws-gpu" ? "vllm" : mode];
  const extra = v("VLM_EXTRA_BODY");
  const model = v("VLM_MODEL") ?? p.model;
  const baseUrl = vlmMode === "aws-gpu" || (vlmMode === "local-cpu" && v("VLM_BASE_URL"))
    ? perceptionBaseUrl(env, "VLM_BASE_URL", vlmMode)
    : (v("VLM_BASE_URL") ?? p.baseUrl).replace(/\/+$/, "");
  const llm = llmForMode(env, mode);
  return {
    mode,
    vlm: {
      baseUrl, model,
      apiKey: v("VLM_API_KEY") ?? v(p.keyEnv) ?? "", extraBody: extra ? extraBodyOf(extra) : { ...p.extraBody },
      closerModel: v("VLM_CLOSER_MODEL") ?? model,
    },
    llm,
    warnings: [...warnings, ...(llm.blocked ? [`[경고] ${llm.blocked}`] : [])],
  };
}
