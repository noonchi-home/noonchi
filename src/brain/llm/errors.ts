// LLM 오류 갈래. LlmBudgetError는 ContractError라 판단 실패로, LlmLinkError는 LLM 연결 끊김으로 기록된다.
import { ContractError } from "../decision.js";

/** 입력 추정 토큰 + 출력 상한이 문맥 길이를 넘음. LLM에 보내지 않는다. */
export class LlmBudgetError extends ContractError {}
/** LLM에 닿지 않음·HTTP 오류·잘린 답·chat completions 모양 아님. */
export class LlmLinkError extends Error {}
