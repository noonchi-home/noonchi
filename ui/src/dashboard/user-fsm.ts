// 사용자 FSM 판단 노드(src/brain/userfsm/node.ts)가 낸 /userfsm/happened 노드 전달 → 사용자 상태 카드, 장면 그래프 카드 Trigger 줄, 현재 판단 카드.
// 받은 차례를 따른다(장면 그래프 표·Agent Trace·Node Bus와 같다). 상태 카드·Trigger 띠는 받은 이름 그대로이고, 밤 화면 Trigger 이름(triggerName)은 Trigger 정의 표 label이다.
import type { ManualEntry } from "../../../src/contract/manual-learning";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import type { TraceRow } from "../../../src/contract/trace";
import { FSM_CANCEL_TEXT } from "../../../src/act/labels.js";
import type { UserFsmEvent } from "../../../src/contract/userfsm";
import { TV_OFF_DEPARTURE_WINDOW_MS } from "../../../src/shared/userfsm";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { evidenceLine, evidenceText, triggerText, USER_FSM_CANCEL_ROW, USER_FSM_CANCEL_TRIGGERS, type TriggerEvidence } from "../../../src/brain/userfsm/labels";
import { TRACE_OUTPUT } from "../../../src/record/trace-labels";
import { lastWhere } from "./manual-timeline";
import { screenOffAfterCommand } from "./observed-tv-result";
import type { SessionTraceRow } from "./session-trace";
import { WORDS } from "./words";

const U = WORDS.manual.userFsm;
const TV_ACTIVITY = "watching_tv";
const TV_DONE = "watching_tv done";
/** run.ts ALIGN과 같은 낱말. */
const ALIGN = "align";

/** Trigger 화면 이름(공용 표): 카메라 Trigger는 Trigger 정의 표 label, 타이머·말·가전은 이름 표, 그 밖은 받은 값 그대로. */
export const triggerName = triggerText;

export type { TriggerEvidence };
export interface TriggerLine { trigger: string; evidence: TriggerEvidence | null }

const isJudgment = (e: StoredNodeDelivery) => e.topic === "/userfsm/happened" && !!e.userfsm;
const judgments = (through: readonly StoredNodeDelivery[]) => through.filter(isJudgment);
const tvPoweredOff = (row: StoredNodeDelivery) => row.userfsm?.trigger === "tv off" ||
  row.userfsm?.happened.some(event => event.trigger === "tv off");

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
export interface CancelledRun { startedMs: number | null; cause: CancelCause | undefined; decisionId?: string; planId?: string }
export function cancelledRun(row: TraceRow, causes: readonly CancelCause[]): CancelledRun | null {
  if (row.kind !== "EXECUTION" || row.name !== USER_FSM_CANCEL_ROW.activity || row.output !== USER_FSM_CANCEL_ROW.cancelled) return null;
  const { started_ms: from, ended_ms: to } = row;
  return { startedMs: from, cause: from === null || to === null ? undefined : causes.filter(c => c.receivedMs >= from && c.receivedMs <= to).at(-1),
    decisionId: row.refs.decision_id, planId: row.refs.plan_id };
}

export function remainingSeconds(endMs: number | null, nowMs: number): number | null {
  return endMs === null ? null : Math.max(0, Math.ceil((endMs - nowMs) / 1000));
}

export function lastUserFsmJudgment(through: readonly StoredNodeDelivery[]) {
  return lastWhere(through, isJudgment);
}

export function displayTimerEnd(timerEnds?: Readonly<Record<string, number>>, earliest?: number | null) {
  return timerEnds?.[TV_ACTIVITY] ?? earliest ?? null;
}

export function tvVacancyWait(seconds: number): FsmDecision {
  return { action: WORDS.manual.actions.wait, lines: [seconds > 0 ? U.tvVacancyTimer(seconds) : U.tvVacancy] };
}

export function userFsmTimer(through: readonly StoredNodeDelivery[], nowMs?: number): number | null {
  const last = lastUserFsmJudgment(through);
  const now = nowMs ?? last?.observed_ms;
  return now === undefined ? null : remainingSeconds(displayTimerEnd(last?.userfsm?.timer_ends, last?.userfsm?.timer_end_ms), now);
}

/** 사용자 상태 카드에는 최근에 들어갔고 지금도 켜진 활동을 표시한다. 활성 활동이 없으면 마지막 상태를 쓴다. */
export function userFsmState(through: readonly StoredNodeDelivery[]): string | null {
  const last = lastUserFsmJudgment(through);
  if (!last?.userfsm) return null;
  const { state, activities } = last.userfsm;
  if (state === TV_DONE && (last.userfsm.timer_ends?.[TV_ACTIVITY] !== undefined ||
      (last.userfsm.happened.some(tvDeparture) && !last.userfsm.happened.some(event => event.action === "turn off tv")))) return state;
  const active = Object.values(activities ?? {});
  if (active.length < 2) return active[0] ?? state;

  for (let i = through.length - 1; i >= 0; i--) {
    const row = through[i]!;
    const judgment = row.userfsm;
    if (row.session !== last.session || row.topic !== "/userfsm/happened" || !judgment) continue;
    if (active.includes(judgment.state)) return judgment.state;
    const transition = lastWhere(judgment.happened, h =>
      (h.kind === "move" || h.kind === "align") && h.to !== undefined && active.includes(h.to));
    if (transition?.to !== undefined) return transition.to;
  }
  return active.at(-1) ?? state;
}

type Confirmation = { kind: "tv_off" } | { kind: "cup_empty"; atMs: number };
export interface FsmDecision { action: string; lines: string[]; confirmation?: Confirmation }
const PLAN_EVENTS: ReadonlySet<UserFsmEvent["kind"]> = new Set(["action", "timer_start", "timer_stop"]);
const PLAN_STATUS = new Set(["planned", "running", "done", "failed"]);
const tvDeparture = (event: UserFsmEvent) => event.kind === "move" && event.to === TV_DONE && event.trigger === "left seat(sofa)";

export function isLearnedTvOffer(event: StoredNodeDelivery) {
  return event.topic === "/brain/tv_intent" && event.from === "brain" && event.to === "manager" && event.status === "offer" &&
    event.message === ACTION_TASKS["turn off tv"] && !!event.task_id;
}

interface CupInspection {
  target: string; session: string; since: number; planId?: string; decisionId?: string;
}

function nextPhoneInstruction(through: readonly StoredNodeDelivery[], session: string, after: number) {
  return through.some(row => row.session === session && row.topic === "/phone/command_sent" && row.from === "phone" &&
    row.status === "sent" && row.step_id && row.caption !== null && (row.observed_ms ?? row.received_ms) > after);
}

export function cupConfirmedAt({ target, session, since, planId, decisionId }: CupInspection, trace: readonly SessionTraceRow[],
  entries: readonly ManualEntry[], through: readonly StoredNodeDelivery[]) {
  const readings: { empty: boolean; atMs: number }[] = [];
  const seen = (empty: boolean, atMs: number | null | undefined) => {
    if (atMs != null && Number.isFinite(atMs) && atMs >= since) readings.push({ empty, atMs });
  };
  for (const row of trace) {
    const revision = row.recordedRevision;
    if (row.state !== "done" || (revision && revision.session !== session)) continue;
    const observation = row.observation;
    if (row.event === "object_changed" && observation?.kind === "state" && observation.subject === target &&
        (observation.state === "empty" || observation.state === "has_contents" || observation.state === "contents_unknown")) {
      seen(observation.state === "empty", observation.observed_ms ?? revision?.atMs);
    }
    const proof = row.refs.evidence;
    if ((row.event === "top" || row.event === "closer") && proof?.source === "photo" && proof.subjectId === target &&
        row.refs.object_id === target && ((planId && row.refs.plan_id === planId) || (decisionId && row.refs.decision_id === decisionId)) &&
        (row.output === TRACE_OUTPUT.cup_empty || row.output === TRACE_OUTPUT.cup_contents)) {
      seen(row.output === TRACE_OUTPUT.cup_empty, proof.observedMs);
    }
  }
  for (const entry of entries) {
    const o = entry.observation;
    if (o?.target !== target || (o.evidence.medium !== "video" && o.evidence.medium !== "phone")) continue;
    if (o.signal === "cup_empty" || o.signal === "cup_contains_drink" || o.signal === "cup_contents_unknown" ||
        o.signal === "cup_reused" || o.signal === "drinking") seen(o.signal === "cup_empty", o.atMs);
  }
  const confirmation = readings.sort((a, b) => a.atMs - b.atMs).at(-1);
  if (!confirmation?.empty) return;
  if (!nextPhoneInstruction(through, session, confirmation.atMs + 1000)) return confirmation.atMs;
}

/** 현재 판단 카드: 사용자 FSM이 마지막으로 낸 행동·타이머와 그 뒤 실행 기록(실행 영수증, 판단을 받은 뒤 차례).
 *  행동이 없거나 타이머가 멈췄으면 기다림, 타이머가 세는 중이면 남은 초, 행동이면 그 행동 이름과 할 말 → 하는 중 → 마침,
 *  실행이 실패·취소로 닫히면 실행 모듈의 까닭 글. TV 끄기는 영상·카메라로 꺼짐을 확인하면 확인 말. 판단이 없으면 null(옛 기록 화면). */
export function userFsmDecision(through: readonly StoredNodeDelivery[], entries: readonly ManualEntry[],
  tvResult: { power: "on" | "off"; requestId: string; atMs?: number } | undefined,
  cancelled: readonly CancelledRun[] = [], seconds = userFsmTimer(through), trace: readonly SessionTraceRow[] = []): FsmDecision | null {
  const list = judgments(through);
  const last = list.at(-1);
  if (!last) return null;
  const wait = { action: WORDS.manual.actions.wait, lines: [U.wait] };
  const checkingVacancy = { ...wait, lines: [U.tvVacancy] };
  if (last.userfsm?.timer_ends?.[TV_ACTIVITY] !== undefined && seconds !== null) return tvVacancyWait(seconds);
  let found: { event: UserFsmEvent; delivery: StoredNodeDelivery } | null = null;
  for (let i = list.length - 1; i >= 0 && !found; i--) {
    const event = lastWhere(list[i]!.userfsm!.happened, h => PLAN_EVENTS.has(h.kind) || tvDeparture(h));
    if (event) found = { event, delivery: list[i]! };
  }
  if (!found) return wait;
  const tvInterrupted = found.event.kind === "timer_stop" && found.event.activity === TV_ACTIVITY;
  if (tvDeparture(found.event) || tvInterrupted) {
    if (seconds !== null) return { ...wait, lines: [U.waitTimer(seconds)] };
    const state = last.userfsm?.activities?.[TV_ACTIVITY] ?? last.userfsm?.state;
    const expired = (last.observed_ms ?? last.received_ms) >= found.event.t + TV_OFF_DEPARTURE_WINDOW_MS;
    const off = list.some(row => row.id >= found.delivery.id && tvPoweredOff(row));
    return state === TV_DONE && tvDeparture(found.event) && !expired && !off ? checkingVacancy : wait;
  }
  if (found.event.kind === "timer_stop") return wait;
  if (found.event.kind === "timer_start") {
    return seconds === null ? wait : { ...wait, lines: [U.waitTimer(seconds)] };
  }
  const action = found.event.action ?? "";
  const task = Object.hasOwn(ACTION_TASKS, action) ? ACTION_TASKS[action as keyof typeof ACTION_TASKS] : action;
  const say = Object.hasOwn(U.say, action) ? U.say[action] : undefined;
  if (action === "turn off tv") {
    const { delivery, event } = found;
    const after = through.filter(row => row.session === delivery.session && row.id > delivery.id);
    const offer = lastWhere(after, row => isLearnedTvOffer(row) && (!event.device_id || row.device_id === event.device_id));
    const departedAt = delivery.observed_ms ?? event.t;
    const reentered = after.some(row => row.userfsm?.trigger === "sat down(sofa)" && (row.observed_ms ?? 0) > departedAt);
    const actualTimeout = event.trigger === "Timeout" && event.activity === TV_ACTIVITY && !!event.device_id;
    if (!offer) {
      if (actualTimeout) return wait;
      const expired = (last.observed_ms ?? last.received_ms) >= departedAt + TV_OFF_DEPARTURE_WINDOW_MS;
      return reentered || expired ? wait : checkingVacancy;
    }
    if (reentered) return wait;
    const visualAt = screenOffAfterCommand(after, offer, delivery.recording);
    const matchingResult = tvResult?.power === "off" && tvResult.requestId === offer.task_id;
    const confirmedAt = visualAt ?? (matchingResult ? tvResult.atMs : undefined);
    if (confirmedAt !== undefined && nextPhoneInstruction(after, delivery.session, confirmedAt + 1000)) return wait;
    if (visualAt !== undefined || matchingResult)
      return { action: task, lines: [U.tvOffSeen], confirmation: { kind: "tv_off" } };
    const receipt = after.find(row => row.id > offer.id && row.topic === "/device/result" && row.from === "devices" && row.to === "act" &&
      row.command_id === offer.task_id && ((row.status === "done" && row.disposition === "requested") ||
        (row.status === "unknown" && row.disposition === "recording_received")));
    if (receipt) return { action: task, lines: [U.tvOffReceived] };
    if (actualTimeout && after.some(tvPoweredOff)) return wait;
    if (after.some(row => row.id > offer.id && row.topic === "/brain/tv_intent" &&
        row.from === "brain" && row.status === "withdraw" && row.task_id === offer.task_id)) return wait;
    return { action: task, lines: say ? [say.intent] : [] };
  }
  const basis = found.delivery;
  const accepted = action === "clear cup" ? lastWhere(through, row =>
    row.session === basis.session && row.topic === "/brain/decision" && row.from === "brain" && row.to === "manager" &&
    row.status === "valid" && row.message === task && row.task_id?.startsWith("userfsm-") === true &&
    row.issued_ms >= basis.issued_ms && (row.observed_ms === undefined ? row.id > basis.id : row.observed_ms === basis.observed_ms)) : undefined;
  const planId = accepted?.task_id ? "plan:" + accepted.task_id : undefined;
  const linked = (decisionId?: string, plan?: string) => !!accepted && (decisionId === accepted.task_id || plan === planId);
  const plan = accepted && lastWhere(through, row => row.session === basis.session && row.topic === "/act/phone_changes" &&
    row.from === "act" && row.task_id === planId && row.id > accepted.id && PLAN_STATUS.has(row.status ?? ""));
  const activity = accepted && lastWhere(trace, row =>
    row.kind === "EXECUTION" && (row.event === "activity_result" || row.name === USER_FSM_CANCEL_ROW.activity) &&
    linked(row.refs.decision_id, row.refs.plan_id) && (row.ended_ms ?? -Infinity) >= accepted.issued_ms);
  const activityAt = activity?.ended_ms ?? -Infinity;
  const planAt = plan?.received_ms ?? -Infinity;
  const runAt = Math.max(activityAt, planAt);
  const state = activityAt >= planAt ? activity?.state : plan?.status;
  const stop = lastWhere(cancelled, row => row.startedMs !== null && row.startedMs >= (accepted?.issued_ms ?? basis.received_ms) &&
    (!accepted || linked(row.decisionId, row.planId)));
  if (state === "cancelled" || state === "failed" || (stop && state !== "running" && state !== "done"))
    return { ...wait, lines: [stop?.cause ? FSM_CANCEL_TEXT[stop.cause.kind] : U.wait] };
  if (state === "done") return last.received_ms > runAt ? wait : { action: task, lines: say ? [say.done] : [] };
  const cupTarget = accepted && lastWhere(trace, row => !!row.refs.object_id && linked(row.refs.decision_id, row.refs.plan_id))?.refs.object_id;
  const confirmedAt = accepted && cupTarget ? cupConfirmedAt({ target: cupTarget, since: accepted.issued_ms, session: accepted.session,
    planId, decisionId: accepted.task_id }, trace, entries, through) : undefined;
  if (confirmedAt !== undefined) return { action: task, lines: [state === "running" ? say?.doing ?? U.wait : say?.intent ?? U.wait],
    confirmation: { kind: "cup_empty", atMs: confirmedAt } };
  if (state === "planned") return { action: task, lines: say ? [say.intent] : [] };
  if (state === "running") return { action: task, lines: say ? [say.doing] : [] };
  const executions = entries.filter(e => e.receipt?.kind === "execution" &&
    (accepted ? e.receipt.planId === planId && e.atMs >= accepted.issued_ms : e.seq > basis.seq));
  const plans = new Set(executions.flatMap(e => e.receipt?.kind === "execution" ? [e.receipt.planId] : []));
  const entry = action !== "clear cup" || plans.size === 1 ? executions.at(-1) : undefined;
  const receipt = entry?.receipt;
  const run = receipt?.kind === "execution" ? receipt : undefined;
  if (run?.state === "failed") return { ...wait, lines: [run.text] };
  if (run?.state === "done" && entry && last.seq > entry.seq) return wait;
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
