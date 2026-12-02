// 사용자 FSM 판단 노드(src/brain/userfsm/node.ts)가 낸 /userfsm/happened 노드 전달 → 사용자 상태 카드, 장면 그래프 카드 Trigger 줄, 현재 판단 카드.
// 받은 차례를 따른다(장면 그래프 표·Agent Trace·Node Bus와 같다). 목록 이름은 영어이고(결정 4-3) 화면 이름은 Trigger 정의 표 label과 낱말 표에서만 온다.
import type { ManualEntry } from "../../../src/contract/manual-learning";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { UserFsmEvent } from "../../../src/contract/userfsm";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { TRIGGER_DEFS } from "../../../src/brain/keyword/triggers";
import { ATTRIBUTES, CLASSES, graphRelationWord, graphWord } from "../../../src/world/vocab";
import { WORDS } from "./words";

const U = WORDS.manual.userFsm;
/** run.ts IDLE·ALIGN과 같은 낱말. */
const IDLE = "idle";
const ALIGN = "align";

/** 「drinking ongoing」 → 「음수 중」, 「idle」 → 「대기」. 표에 없는 상태는 받은 이름 그대로. */
export function userStateName(state: string): string {
  if (state === IDLE) return WORDS.manual.idle;
  return Object.hasOwn(U.states, state) ? U.states[state]! : state;
}

/** 「left seat」 → 「자리 떠남」(Trigger 정의 표), 「tv on」 → 「TV 켜짐」(낱말 표). 어디에도 없는 이름은 그대로. */
export function triggerName(trigger: string): string {
  return TRIGGER_DEFS.find(d => d.name === trigger)?.label ?? (Object.hasOwn(U.triggers, trigger) ? U.triggers[trigger]! : trigger);
}

/** 판단 글 낱말(person, cup_2, sink, not_visible, place) → 화면 이름. 「종류_번호」는 종류 낱말로 본다. */
function word(w: string): string {
  if (Object.hasOwn(ATTRIBUTES, w)) return ATTRIBUTES[w as keyof typeof ATTRIBUTES].label;
  const named = graphWord(w);
  if (named !== w) return named;
  const kind = /^([a-z_]+?)_\d+$/.exec(w)?.[1];
  return kind && Object.hasOwn(CLASSES, kind) ? graphWord(kind) : w;
}

/** 근거 한 줄: 관계의 시작·끝(주어 관계 대상 + 시작·끝), 또는 속성 값의 바뀜(종류 속성 + 앞 값 → 뒤 값). */
export type TriggerEvidence =
  | { kind: "relation"; what: string; change: string }
  | { kind: "attribute"; what: string; from: string | null; to: string };
export interface TriggerLine { trigger: string; evidence: TriggerEvidence | null }

function evidenceOf(e: Record<string, string> | undefined): TriggerEvidence | null {
  if (!e) return null;
  if (e.subject && e.relation && e.object && (e.change === "start" || e.change === "end"))
    return { kind: "relation", what: [word(e.subject), graphRelationWord(e.relation), word(e.object)].join(" "), change: U.change[e.change] };
  if (e.class && e.attribute && e.to) return { kind: "attribute", what: `${word(e.class)} ${word(e.attribute)}`, from: e.from ? word(e.from) : null, to: word(e.to) };
  return null;
}

const judgments = (through: readonly StoredNodeDelivery[]) => through.filter(e => e.topic === "/userfsm/happened" && e.userfsm);

/** 그 판단 때 타이머 남은 초(판단한 사진 시각에서 끝 시각까지, 올림). 타이머가 없으면 null. */
function timerLeft(j: StoredNodeDelivery): number | null {
  const end = j.userfsm?.timer_end_ms;
  return end === undefined || j.observed_ms === undefined ? null : Math.max(0, Math.ceil((end - j.observed_ms) / 1000));
}

/** 사용자 상태 카드: 마지막 판단 뒤 사용자 FSM 상태, 타이머가 세는 중이면 남은 초. 판단이 없으면 null. */
export function userFsmState(through: readonly StoredNodeDelivery[]): string | null {
  const last = judgments(through).at(-1);
  if (!last) return null;
  const left = timerLeft(last);
  return userStateName(last.userfsm!.state) + (left === null ? "" : ` · ${U.timer(left)}`);
}

export interface FsmDecision { action: string; lines: string[] }
const PLAN_EVENTS: ReadonlySet<UserFsmEvent["kind"]> = new Set(["action", "timer_start", "timer_stop"]);

/** 현재 판단 카드: 사용자 FSM이 마지막으로 낸 행동·타이머와 그 뒤 실행 기록(실행 영수증, 판단을 받은 뒤 차례).
 *  행동이 없거나 타이머가 멈췄으면 기다림, 타이머가 세는 중이면 남은 초, 행동이면 그 행동 이름과 할 말 → 하는 중 → 마침,
 *  실행이 실패·취소로 닫히면 실행 모듈의 까닭 글. TV 끄기는 영상·카메라로 꺼짐을 확인하면 확인 말. 판단이 없으면 null(옛 기록 화면). */
export function userFsmDecision(through: readonly StoredNodeDelivery[], entries: readonly ManualEntry[], tvOffSeen: boolean): FsmDecision | null {
  const list = judgments(through);
  const last = list.at(-1);
  if (!last) return null;
  let found: { event: UserFsmEvent; seq: number } | null = null;
  for (let i = list.length - 1; i >= 0 && !found; i--) {
    const event = [...list[i]!.userfsm!.happened].reverse().find(h => PLAN_EVENTS.has(h.kind));
    if (event) found = { event, seq: list[i]!.seq };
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
  const receipt = [...entries].reverse().find(e => e.seq > found.seq && e.receipt?.kind === "execution")?.receipt;
  const run = receipt?.kind === "execution" ? receipt : undefined;
  if (run?.state === "failed") return { action: task, lines: [run.text] };
  const line = !run ? say?.intent : run.state === "done" ? say?.done : say?.doing;
  return { action: task, lines: line ? [line] : [] };
}

/** Trigger 줄: 사용자 FSM에 마지막으로 들어간 Trigger(판단 AI가 고른 것·가전·Timeout)와, 판단 AI가 고른 것이면 그 근거. 없으면 null. */
export function userFsmTrigger(through: readonly StoredNodeDelivery[]): TriggerLine | null {
  const list = judgments(through);
  for (let i = list.length - 1; i >= 0; i--) {
    const j = list[i]!.userfsm!;
    const last = [...j.happened].reverse().find(h => h.trigger !== ALIGN);
    if (last) return { trigger: triggerName(last.trigger), evidence: last.trigger === j.trigger ? evidenceOf(j.evidence) : null };
  }
  return null;
}
