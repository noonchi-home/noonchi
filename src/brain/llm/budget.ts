// 문맥 길이 검사: 입력 추정 토큰 + max_tokens ≤ max_model_len. 추정은 UTF-8 바이트 ÷ 3(한국어 한 글자를 1토큰으로 넉넉히 센다).
import { LlmBudgetError } from "./errors.js";
import type { LlmMessage } from "./llm.js";

export const PER_MESSAGE = 8;

const texts = (ms: LlmMessage[]) => ms.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.map((p) => p.text ?? "")));

export const estimateTokens = (ms: LlmMessage[]): number =>
  texts(ms).reduce((n, t) => n + Math.ceil(Buffer.byteLength(t, "utf8") / 3), 0) + PER_MESSAGE * ms.length;

export function checkBudget(ms: LlmMessage[], maxTokens: number, maxModelLen: number): void {
  const n = estimateTokens(ms);
  if (n + maxTokens > maxModelLen) throw new LlmBudgetError(`입력이 문맥 길이를 넘음: 추정 ${n} + 출력 ${maxTokens} > ${maxModelLen}`);
}
