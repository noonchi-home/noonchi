// 대시보드 「시스템 상태」 세 줄(순수 함수): 이미 받은 자료(person 메시지 사람 상태 · 마지막 판단 · goal 메시지 목표 · robot 메시지 · 지금 폰 명령 · 트레이스 가전 도구 줄)만 쓴다.
// 로그 글을 쪼개 읽거나 시간으로 짐작하지 않는다. 글은 낱말 표(WORDS.system · FSM_STATE_SHORT · src/act/labels.ts)에서만 온다.
import type { BrainLog } from "../../../src/contract/events.ts";
import type { RobotMessage } from "../../../src/contract/machines.ts";
import type { PendingGoal } from "../../../src/contract/goal.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { GOAL_LOG, TRACE_TEXT } from "../../../src/act/labels.ts";
import { FSM_STATE_SHORT } from "../../../src/world/labels.ts";
import type { PersonAt } from "./data";
import { WORDS } from "./words";

type Decision = Extract<BrainLog, { type: "decision" }>;
export interface SystemStateInput {
  timerEndMs?: number | null;
  tvVacancyTimer?: boolean;
  people: readonly PersonAt[];
  decision: Pick<Decision, "fsm"> | null;
  goal: PendingGoal | null;
  learning: boolean;
  robot: RobotMessage | null;
  /** 지금 폰에 보인 계획 명령 글. */
  command: string | null;
  /** 지금 계획 단계 이름. */
  step: string | null;
  trace: readonly TraceRow[];
}
export interface SystemStateView {
  timerEndMs?: number | null;
  tvVacancyTimer?: boolean;
  activeStep?: RobotMessage["step"];
  person: { prev: string | null; now: string | null; edge: string | null };
  agent: { action: string | null; state: string; next: string[] };
  robot: { state: string | null; step: string | null; device: string | null };
}

const nameOf = (p: PersonAt | undefined) => (p ? FSM_STATE_SHORT[p.state] ?? p.name ?? p.state : null);

function goalText(g: PendingGoal): string {
  const S = WORDS.system.goal;
  if (g.status === "armed") return g.prep === "planning" ? S.planning : g.prep === "ready" ? S.ready : S.armed;
  if (g.status === "checking") return S.checking;
  if (g.status === "fired") return g.meal && g.next_state ? GOAL_LOG.confirmed : S.fired;
  if (g.status === "used") return S.used;
  return g.reason ? TRACE_TEXT.drop[g.reason](g.cls ?? "") : S.dropped;
}

export function systemState(i: SystemStateInput): SystemStateView {
  const now = i.people.at(-1), prev = i.people.at(-2);
  const f = i.decision?.fsm;
  // 마지막 판단이 직전 상태에서 고른 화살표의 행동(행동 없는 화살표는 글 없음)
  const edge = f && prev && now && f.from === prev.state && (f.to === now.state || f.to === "*") ? f.action : null;
  const g = i.goal;
  const agent = g
    ? { action: g.action, state: goalText(g), next: g.status === "checking" ? [GOAL_LOG.confirmed, TRACE_TEXT.drop.resumed(), TRACE_TEXT.drop.expired()] : [] }
    : { action: null, state: i.learning ? WORDS.learning : WORDS.system.watching, next: [] };
  const device = [...i.trace].reverse().find((r) => r.kind === "TOOL" && r.refs.object_id);
  return {
    timerEndMs: i.timerEndMs,
    tvVacancyTimer: i.tvVacancyTimer,
    activeStep: i.robot?.step,
    person: { prev: nameOf(prev), now: nameOf(now), edge: edge ?? null },
    agent,
    robot: { state: i.robot ? WORDS.system.robot[i.robot.state] : null, step: i.command ?? i.step, device: device ? `${device.input} · ${device.output}` : null },
  };
}
