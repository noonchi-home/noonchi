// FSM 판단·야간 반성 LLM 전송 값: 모드가 고른 주소·모델·키·제공자 칸(src/infer/endpoints.ts) + max_tokens·시간 제한(transport.json, 모든 갈래가 같음) + 문맥 길이.
// PAM_LLM_TIMEOUT_S(기본 120초)는 LLM 한 번 전체 제한이다. PAM_MAX_MODEL_LEN(기본 32768)은 vLLM --max-model-len과 같은 값이고 반성 출력보다 커야 한다.
import { readFileSync } from "node:fs";
import { loadLlmEndpoint, type LlmEndpoint } from "../../infer/endpoints.js";
import { repoPath } from "../../shared/paths.js";

type Env = Record<string, string | undefined>;
export interface FsmLlmSettings extends LlmEndpoint { timeoutMs: number; maxTokens: { predictor: number; reflector: number }; maxModelLen: number }

const TRANSPORT = JSON.parse(readFileSync(repoPath("src/brain/llm/transport.json"), "utf8")) as { timeout_seconds: number; max_tokens: { predictor: number; reflector: number } };

export function fsmLlmSettings(env: Env): FsmLlmSettings {
  const llm = loadLlmEndpoint(env);
  const get = (k: string) => env[k]?.trim() || undefined;
  const rawLen = get("PAM_MAX_MODEL_LEN") ?? "32768";
  if (!/^[+-]?\d+$/.test(rawLen)) throw new Error(`PAM_MAX_MODEL_LEN=${rawLen}: 정수여야 합니다`);
  const maxModelLen = Number(rawLen);
  const maxTokens = { ...TRANSPORT.max_tokens };
  if (maxModelLen <= Math.max(maxTokens.predictor, maxTokens.reflector)) throw new Error(`PAM_MAX_MODEL_LEN=${maxModelLen}: 반성 출력 ${maxTokens.reflector}보다 커야 합니다`);
  const rawTimeout = get("PAM_LLM_TIMEOUT_S");
  const timeoutS = rawTimeout === undefined ? TRANSPORT.timeout_seconds : Number(rawTimeout);
  if (!(timeoutS > 0)) throw new Error(`PAM_LLM_TIMEOUT_S=${rawTimeout}: 0보다 큰 초여야 합니다`);
  return { ...llm, timeoutMs: timeoutS * 1000, maxTokens, maxModelLen };
}
