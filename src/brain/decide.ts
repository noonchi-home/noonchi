// 판단 기록 도우미: 판단 기록 줄(decisionLog)·그 Agent Trace 줄(traceDecision)·목표 화살표(goalEdgeOf).
import type { BrainLog, DecisionRecord } from "../contract/events.js";
import type { PendingGoal } from "../contract/goal.js";
import type { TracePort } from "../contract/trace.js";
import { edgeLearned } from "./decision.js";
import { cupRuleOf } from "./history/cup-rules.js";
import { redactHeard } from "../world/labels.js";

export { decisionWorld } from "../world/index.js";

export function goalEdgeOf(goal: PendingGoal | null | undefined) {
  if (!goal) return null;
  const { state, trigger, action } = goal;
  return { from: state, on: trigger, action, learned: edgeLearned(state, { on: trigger, action }) };
}

/** 판단 기록 하나의 Agent Trace 줄(행동 선택 · 대기 판단). 말 부탁 판단 기록(src/server/home/act.ts)과 합성 재생(tests/helpers/scenario1-replay.ts)이 함께 쓴다. */
export function traceDecision(trace: TracePort, r: DecisionRecord, goalEdgeOf?: () => { from: string; on: string; action: string; learned: boolean } | null): void {
  const kind = r.action && !r.late && r.status === "valid" ? "action" : "wait";
  const output = r.late ? "late" : r.status !== "valid" ? "failed" : r.action === "컵 치우기" ? "select_cup" : r.action ? "selected" : "waiting";
  // 화살표가 고른 일이면 그 화살표(출발 상태·배운 것인지)를, 목표가 고른 일이면 목표 화살표를 싣는다. 컵 습관 화살표면 그 규칙 id도
  const goalEdge = r.goal && r.action ? goalEdgeOf?.() ?? null : null;
  const picked = r.fsm && r.fsm.from && r.fsm.action === r.action ? { from: r.fsm.from, on: r.fsm.on, action: r.fsm.action, learned: r.fsm.learned }
    : goalEdge && goalEdge.action === r.action ? goalEdge : null;
  const cupRule = picked ? cupRuleOf(picked.from, { to: null, on: picked.on, action: picked.action }) : null;
  const target = r.action && kind === "action"
    ? { action: r.action, ...(picked ? { personFrom: picked.from, learned: picked.learned } : {}), ...(cupRule ? { cupRule } : {}) } : undefined;
  if (r.source === "speech") trace.event(kind, { decision_id: r.id }, output, undefined, target);
  else {
    const row = trace.start(kind, { decision_id: r.id }, r.atMs, target);
    trace.finish(row, r.late ? "cancelled" : r.status === "valid" ? "done" : "failed", output);
  }
}

/** 실시간 방송과 기록 노드가 같은 판단 줄을 만든다. */
export function decisionLog(r: DecisionRecord, atMs: number, keep: boolean): Extract<BrainLog, { type: "decision" }> {
  return {
    type: "decision", at_ms: atMs, id: r.id, seq: r.seq, text_sent: keep ? r.textSent : redactHeard(r.textSent), status: r.status, prediction: r.prediction, action: r.action, fsm: r.fsm ?? null,
    ...(r.error ? { error: r.error } : {}), ...(r.usage ? { usage: r.usage } : {}), memory_version: r.memoryVersion, world: r.world,
    ...(r.source ? { source: r.source } : {}), ...(r.via ? { via: r.via } : {}), ...(r.late ? { late: r.late } : {}), ...(r.goal ? { goal: r.goal } : {}),
  };
}
