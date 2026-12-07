// hello는 처음으로 돌린다(접속 스냅숏이 뒤따른다). 같은 계획의 옛 번호, 맞추기 전 추정 눈, 실패한 판단은 버린다.
import type { BrainLog, EyeEvent, ServerMessage } from "../../../src/contract/events.ts";
import type { RobotMessage } from "../../../src/contract/machines.ts";
import type { PendingGoal } from "../../../src/contract/goal.ts";
import type { HabitFsm } from "../../../src/contract/habit.ts";
import type { PlanStep, PlanView } from "../../../src/contract/plan.ts";
import type { DayView } from "../../../src/contract/reflection.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { applyTraceRow, keptTraceRows } from "./session-trace";
import { displayTimerEnd } from "./user-fsm";

type Decision = Extract<BrainLog, { type: "decision" }>;

export interface DashData {
  timerEndMs?: number | null;
  tvVacancyTimer?: boolean;
  traceEpoch: string | null;
  trace: TraceRow[];
  plan: PlanView | null;
  /** 맞춘 폰 눈(추정은 넣지 않는다). */
  eye: EyeEvent | null;
  /** 마지막 유효 판단. */
  decision: Decision | null;
  /** 마지막으로 받은 미리 세운 목표(goal 메시지, src/act/track/goal.ts). 트윈 목표 고리와 미리 그린 길에 쓴다. 받기 전이면 null. */
  goal: PendingGoal | null;
  /** 마지막으로 받은 습관 FSM 그림 자료(habit 메시지, src/brain/habit.ts). 밤 반성 화면에 쓴다. 받기 전이면 null. */
  habit: HabitFsm | null;
  /** 사람 상태가 바뀐 때들(오래된 것부터 최근 PEOPLE_KEPT개). 시스템 모니터에 쓴다. 서버 사람 상태(person 메시지: 판단 판단 답과 판단 사이 World State 하는 일,
   *  이름은 서버가 붙임)를 받으면 그것만 쓰고, 받기 전에는 유효한 판단의 fsm.state와 그 판단 시각으로 잇는다. 상태를 모르는 판단(null)은 더하지 않는다. */
  people: PersonAt[];
  robots: RobotMessage[];
  /** person 메시지를 받았는가(그 뒤로는 판단 상태로 사람 줄을 잇지 않는다). */
  personFed: boolean;
  /** 최근 계획(id마다 마지막 판본, 받은 차례로 최근 PLANS_KEPT개). 트윈이 트레이스에 연결된 계획을 찾을 때 쓴다. */
  plans: PlanView[];
  /** 시스템 날짜 상태(day 메시지: 오늘·넘긴 날 수·하루 마치기 켬·하루 마치기 중). 받기 전이면 null. */
  day: DayView | null;
  /** 관찰 학습 중(learning 메시지, 접속 때와 바뀔 때). 받기 전이면 꺼짐. */
  learning: boolean;
}

/** 사람 상태 하나: 상태 id와 그 상태가 된 때(서버 시각), 서버가 붙인 이름(person 메시지만, 판단에서 온 것은 습관 그림 이름을 쓴다). */
export interface PersonAt { state: string; at_ms: number; name?: string }
const PEOPLE_KEPT = 8;
const ROBOTS_KEPT = 64;
const PLANS_KEPT = 4;

export const EMPTY_DASH: DashData = {
  traceEpoch: null, trace: [],
  plan: null, eye: null, decision: null, goal: null, habit: null, people: [], robots: [], personFed: false, plans: [], day: null, learning: false,
};

/** 서버 시각순으로 최근 전이를 보존한다. 같은 시각의 다른 전이는 첫 수신 순서를 유지한다. */
function addTransition<T>(
  list: T[], event: T, limit: number,
  timeOf: (event: T) => number, sameState: (a: T, b: T) => boolean,
): T[] {
  const at = timeOf(event);
  if (list.some(known => timeOf(known) === at && sameState(known, event))) return list;
  if (list.length === limit && list.every(known => timeOf(known) > at)) return list;
  return [...list, event].sort((a, b) => timeOf(a) - timeOf(b)).slice(-limit);
}

/** 유효한 판단 하나로 사람 상태 줄을 잇는다: 상태(서버 fsmNow)를 모르면(null) 그대로, 마지막과 같으면 그대로. */
function peopleNext(list: PersonAt[], d: Decision): PersonAt[] {
  const st = d.fsm?.state ?? null;
  if (st === null || list.at(-1)?.state === st) return list;
  return [...list, { state: st, at_ms: d.at_ms }].slice(-PEOPLE_KEPT);
}

/** 최근 계획 줄에 계획 하나를 넣는다: 같은 id는 그 자리를 바꾸고, 새 id는 뒤에 더한다. */
function plansNext(list: PlanView[], p: PlanView): PlanView[] {
  const i = list.findIndex((x) => x.id === p.id);
  return i >= 0 ? list.map((x, j) => (j === i ? p : x)) : [...list, p].slice(-PLANS_KEPT);
}

export function reduceDash(s: DashData, m: ServerMessage, receivedMs?: number): DashData {
  switch (m.type) {
    case "hello":
      return { ...EMPTY_DASH, traceEpoch: m.trace_epoch ?? null };
    case "userfsm_timer": {
      const end = displayTimerEnd(m.timer_ends, m.end_ms);
      return { ...s, timerEndMs: end === null ? null : (receivedMs ?? m.now_ms) + (end - m.now_ms),
        tvVacancyTimer: m.timer_ends?.watching_tv !== undefined };
    }
    case "trace": {
      if (m.epoch !== s.traceEpoch) return s;
      const rows = new Map(s.trace.map(row => [row.id, row]));
      let changed = false;
      for (const row of m.rows) {
        if (applyTraceRow(rows,row)) changed=true;
      }
      if (!changed) return s;
      return { ...s, trace: keptTraceRows(rows) };
    }
    case "plan": {
      const p = m.plan;
      // 같은 계획은 지금 것과 같거나 작은 번호를 버린다(계획 계약)
      if (p && s.plan && p.id === s.plan.id && p.revision <= s.plan.revision) return s;
      return { ...s, plan: p, plans: p ? plansNext(s.plans, p) : s.plans };
    }
    case "eye":
      // 맞춤이 풀리면(추정 눈) 맞춘 눈을 지운다: 트윈 시야각 부채꼴을 숨긴다
      return m.eye.estimated ? (s.eye ? { ...s, eye: null } : s) : { ...s, eye: m.eye };
    case "goal":
      return s.goal?.id === m.goal.id && s.goal.status === m.goal.status && s.goal.prep === m.goal.prep ? s : { ...s, goal: m.goal };
    case "habit":
      return s.habit?.version === m.habit.version ? s : { ...s, habit: m.habit };
    case "robot": {
      const robots = addTransition(s.robots, m, ROBOTS_KEPT, r => r.since_ms, (a, b) =>
        a.state === b.state && a.step?.plan_id === b.step?.plan_id &&
        a.step?.number === b.step?.number && a.step?.label === b.step?.label);
      return robots === s.robots ? s : { ...s, robots };
    }
    case "person": {
      const event: PersonAt = { state: m.state, at_ms: m.since_ms, name: m.name };
      const people = addTransition(s.people, event, PEOPLE_KEPT, p => p.at_ms, (a, b) => a.state === b.state && a.name === b.name);
      return people === s.people && s.personFed ? s : { ...s, people, personFed: true };
    }
    case "day":
      return { ...s, day: m.day };
    case "learning":
      return m.on === s.learning ? s : { ...s, learning: m.on };
    case "brain": {
      const e = m.event;
      if (e.type === "decision") {
        // 동시에 나간 판단의 늦은 응답(seq가 더 작음)은 쓰지 않는다
        if (e.status !== "valid" || (s.decision && e.seq < s.decision.seq)) return s;
        return { ...s, decision: e, people: s.personFed ? s.people : peopleNext(s.people, e) };
      }
      return s;
    }
    default:
      return s;
  }
}

/** 열린 계획: 예정·진행 중. */
export const isOpen = (p: PlanView | null): p is PlanView => p !== null && (p.status === "planned" || p.status === "running");

/** 0 지켜보기(열린 계획 없음), n = 진행 중 단계 번호(1부터). 진행 중이 없으면 처음 예정 단계, 그것도 없으면 0. */
export function stepIndex(p: PlanView | null): number {
  if (!isOpen(p)) return 0;
  const active = p.steps.findIndex((s) => s.status === "active");
  const i = active >= 0 ? active : p.steps.findIndex((s) => s.status === "pending");
  return i + 1;
}

export function currentStep(p: PlanView | null): PlanStep | null {
  const n = stepIndex(p);
  return n > 0 ? p!.steps[n - 1]! : null;
}
