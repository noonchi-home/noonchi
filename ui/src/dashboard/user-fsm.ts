// 사용자 FSM 판단 노드(src/brain/userfsm/node.ts)가 낸 /userfsm/happened 노드 전달 → 사용자 상태 카드, 장면 그래프 카드 Trigger 줄, 현재 판단 카드.
// 받은 차례를 따른다(장면 그래프 표·Agent Trace·Node Bus와 같다). 상태 카드·Trigger 띠는 받은 이름 그대로이고(사용자 12-03), 밤 화면 Trigger 이름(triggerName)은 Trigger 정의 표 label이다.
import type { ManualEntry } from "../../../src/contract/manual-learning";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { TraceRow } from "../../../src/contract/trace";
import { FSM_CANCEL_TEXT } from "../../../src/act/labels.ts";
import type { UserFsmEvent } from "../../../src/contract/userfsm";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { evidenceLine, evidenceText, triggerText, USER_FSM_CANCEL_ROW, USER_FSM_CANCEL_TRIGGERS, type TriggerEvidence } from "../../../src/brain/userfsm/labels";
import { lastWhere } from "./manual-timeline";
import { WORDS } from "./words";

const U = WORDS.manual.userFsm;
/** run.ts ALIGN과 같은 낱말. */
const ALIGN = "align";

/** Trigger 화면 이름(공용 표): 카메라 Trigger는 Trigger 정의 표 label, 타이머·말·가전은 이름 표, 그 밖은 받은 값 그대로. */
export const triggerName = triggerText;

export type { TriggerEvidence };
export interface TriggerLine { trigger: string; evidence: TriggerEvidence | null }

const isJudgment = (e: StoredNodeDelivery) => e.topic === "/userfsm/happened" && !!e.userfsm;
const judgments = (through: readonly StoredNodeDelivery[]) => through.filter(isJudgment);

/** 실행 중 취소 Trigger 판단(앉음(의자)·컵을 듦): 받은 시각, 취소 종류, 근거 글(Trigger 인식 줄 INPUT과 같은 글). */
export interface CancelCause { receivedMs: number; kind: keyof typeof FSM_CANCEL_TEXT; evidence: string }
/** 취소 Trigger 판단 목록(받은 차례). */
export function cancelCauses(through: readonly StoredNodeDelivery[]): CancelCause[] {
  return judgments(through).flatMap(j => {
    const { trigger } = j.userfsm!;
    if (!Object.hasOwn(USER_FSM_CANCEL_TRIGGERS, trigger)) return [];
    const e = evidenceText(j.userfsm!.evidence);
    return [{ receivedMs: j.received_ms, kind: USER_FSM_CANCEL_TRIGGERS[trigger as keyof typeof USER_FSM_CANCEL_TRIGGERS], evidence: e ? evidenceLine(e) : "" }];
  });
}
/** 취소된 실행: Agent Trace 「활동 종료 · 활동 취소」 줄과 그 원인. 실행 모듈은 판단을 받는 그때 취소하므로, 그 실행이 열린 동안 마지막으로 받은 취소 Trigger 판단이 원인이다. */
export interface CancelledRun { startedMs: number | null; cause: CancelCause | undefined }
export function cancelledRun(row: TraceRow, causes: readonly CancelCause[]): CancelledRun | null {
  if (row.kind !== "EXECUTION" || row.name !== USER_FSM_CANCEL_ROW.activity || row.output !== USER_FSM_CANCEL_ROW.cancelled) return null;
  const { started_ms: from, ended_ms: to } = row;
  return { startedMs: from, cause: from === null || to === null ? undefined : causes.filter(c => c.receivedMs >= from && c.receivedMs <= to).at(-1) };
}

/** 그 판단 때 타이머 남은 초(판단한 사진 시각에서 끝 시각까지, 올림). 타이머가 없으면 null. */
function timerLeft(j: StoredNodeDelivery): number | null {
  const end = j.userfsm?.timer_end_ms;
  return end === undefined || j.observed_ms === undefined ? null : Math.max(0, Math.ceil((end - j.observed_ms) / 1000));
}

export function userFsmTimer(through: readonly StoredNodeDelivery[]): number | null {
  const last = lastWhere(through, isJudgment);
  return last ? timerLeft(last) : null;
}

/** 사용자 상태 카드: 마지막 판단 뒤 켜진 활동들의 상태 이름 그대로(「, 」로 이음, drinking ongoing, 사용자 12-03 「원래 영어면 그냥 원래대로 영어로」).
 *  판단이 없으면 null. 켜진 활동이 없거나 옛 기록이라 activities가 없으면 마지막으로 들어간 상태.
 *  까닭: state는 마지막으로 들어간 상태라, 음수 타이머가 끝나도 TV는 켜져 있는 09 흐름에서 「음수 끝」으로 잘못 보인다(명세 2026-12-03, 계획 Ruling 12). */
export function userFsmState(through: readonly StoredNodeDelivery[]): string | null {
  const last = lastWhere(through, isJudgment)?.userfsm;
  if (!last) return null;
  const on = Object.values(last.activities ?? {});
  return on.length ? on.join(", ") : last.state;
}

export interface FsmDecision { action: string; lines: string[] }
const PLAN_EVENTS: ReadonlySet<UserFsmEvent["kind"]> = new Set(["action", "timer_start", "timer_stop"]);

/** 현재 판단 카드: 사용자 FSM이 마지막으로 낸 행동·타이머와 그 뒤 실행 기록(실행 영수증, 판단을 받은 뒤 차례).
 *  행동이 없거나 타이머가 멈췄으면 기다림, 타이머가 세는 중이면 남은 초, 행동이면 그 행동 이름과 할 말 → 하는 중 → 마침,
 *  실행이 실패·취소로 닫히면 실행 모듈의 까닭 글. TV 끄기는 영상·카메라로 꺼짐을 확인하면 확인 말. 판단이 없으면 null(옛 기록 화면). */
export function userFsmDecision(through: readonly StoredNodeDelivery[], entries: readonly ManualEntry[], tvOffSeen: boolean,
  cancelled: readonly CancelledRun[] = []): FsmDecision | null {
  const list = judgments(through);
  const last = list.at(-1);
  if (!last) return null;
  let found: { event: UserFsmEvent; seq: number; receivedMs: number } | null = null;
  for (let i = list.length - 1; i >= 0 && !found; i--) {
    const event = [...list[i]!.userfsm!.happened].reverse().find(h => PLAN_EVENTS.has(h.kind));
    if (event) found = { event, seq: list[i]!.seq, receivedMs: list[i]!.received_ms };
  }
  const wait = { action: WORDS.manual.actions.wait, lines: [U.wait] };
  if (!found || found.event.kind === "timer_stop") return wait;
  if (found.event.kind === "timer_start") {
    const left = timerLeft(last);
    return left === null ? wait : { ...wait, lines: [U.waitTimer(left)] };
  }
  const action = found.event.action ?? "";
  const task = Object.hasOwn(ACTION_TASKS, action) ? ACTION_TASKS[action as keyof typeof ACTION_TASKS] : action;
  const say = Object.hasOwn(U.say, action) ? U.say[action] : undefined;
  if (action === "turn off tv" && tvOffSeen) return { action: task, lines: [U.tvOffSeen] };
  // 이 행동의 실행이 취소되면 기다림으로 돌아간다: 「대기」 + 실행 모듈과 같은 까닭 글(control 12-03)
  const stop = cancelled.filter(r => r.startedMs !== null && r.startedMs >= found.receivedMs).at(-1);
  if (stop) return { ...wait, lines: [stop.cause ? FSM_CANCEL_TEXT[stop.cause.kind] : U.wait] };
  const receipt = [...entries].reverse().find(e => e.seq > found.seq && e.receipt?.kind === "execution")?.receipt;
  const run = receipt?.kind === "execution" ? receipt : undefined;
  if (run?.state === "failed") return { ...wait, lines: [run.text] };
  const line = !run ? say?.intent : run.state === "done" ? say?.done : say?.doing;
  return { action: task, lines: line ? [line] : [] };
}

/** Trigger 줄: 사용자 FSM에 마지막으로 들어간 Trigger 이름 그대로(판단 AI가 고른 것·가전·Timeout, Trigger 정의 name)와, 판단 AI가 고른 것이면 그 근거. 없으면 null. */
export function userFsmTrigger(through: readonly StoredNodeDelivery[]): TriggerLine | null {
  const list = judgments(through);
  for (let i = list.length - 1; i >= 0; i--) {
    const j = list[i]!.userfsm!;
    const last = [...j.happened].reverse().find(h => h.trigger !== ALIGN);
    if (last) return { trigger: last.trigger, evidence: last.trigger === j.trigger ? evidenceText(j.evidence) : null };
  }
  return null;
}
