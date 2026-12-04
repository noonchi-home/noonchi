// 계획 단계 규칙: 사람 단계 종류(HUMAN_KINDS), 폰이 꼭 필요한 계획(needsPhone).
// 계획 검사(src/agent/planTools.ts PlanDraft)와 실행 추적(src/act/track/)이 같은 규칙을 쓴다.
import type { AgentPlan, AgentStepKind } from "./planTools.js";

export const HUMAN_KINDS: readonly AgentStepKind[] = ["go", "pick", "place", "do"];

/** 폰 답·폰 안내가 꼭 필요한 계획인가: 사람 단계(go·pick·place·do)나 질문이 있거나, 어떤 단계든 시간 초과 때 폰에 묻는(on_timeout ask) 계획.
 *  가전 단계·기다리기·알림만 있고 시간 초과가 모두 실패인 계획(에어컨 켜기 등)은 폰 없이 돈다. */
export function needsPhone(plan: Pick<AgentPlan, "steps">): boolean {
  return plan.steps.some((s) => HUMAN_KINDS.includes(s.kind) || s.kind === "ask" || s.onTimeout === "ask");
}
