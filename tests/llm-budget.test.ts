// 문맥 길이 검사: 입력 추정 토큰 + 출력 상한이 문맥 길이 안이면 통과하고, 넘으면 거절한다.
import { describe, expect, it } from "vitest";
import { LlmBudgetError, checkBudget } from "../src/brain/llm/index.js";

const S = { maxModelLen: 32768, maxTokens: { predictor: 2048, reflector: 16384 } };
const reflect = (obs: string, actions: string) => [{ role: "system" as const, content: "반성" }, { role: "user" as const, content: [{ type: "text" as const, text: `${obs}
${actions}` }] }];

describe("문맥 길이", () => {

  it("넘으면 LlmBudgetError", () => {
    expect(() => checkBudget(reflect("가".repeat(40_000), "나"), S.maxTokens.reflector, S.maxModelLen)).toThrow(LlmBudgetError);
  });

});
