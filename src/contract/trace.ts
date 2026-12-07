import type { AttemptKey, EvidenceRef } from "./assistance.js";
import type { Command } from "./devices.js";
import type { GoalDrop } from "./goal.js";
import type { AgentStepKind } from "./plan-work.js";
import type { DeviceStateKey, WorldChange } from "./world.js";

export type TraceKind = "AGENT" | "OBSERVATION" | "LLM" | "TOOL" | "EXECUTION" | "GUARDRAIL";
export type TraceState = "pending" | "done" | "failed" | "cancelled";
export type TraceObservation = Pick<WorldChange, "kind" | "subject" | "state"> & { observed_ms?: number };
export type TraceFsmOperation = "move" | "check" | "action" | "timer_start" | "timer_stop" | "timer_pause" | "timer_resume" | "timer_defer" | "timer_end";

/** IDs of the production messages that led to a public row. Free-form model and user text have no field here. */
export interface TraceRefs {
  goal_id?: string;
  decision_id?: string;
  plan_id?: string;
  step_id?: string;
  request_id?: string;
  object_id?: string;
  previous_state?: string;
  timer_activity?: string;
  attempt?: AttemptKey;
  evidence?: EvidenceRef;
}

/** Private parameters to resolve against the action registry and this home's verified layout. */
export interface TraceTarget {
  observation?: TraceObservation;
  action?: string;
  destination?: string;
  device?: string;
  deviceCommand?: Command;
  deviceState?: DeviceStateKey;
  /** FSM 판단·행동 선택: 사람 상태 FSM 상태 id(지금 상태와 일어난 화살표의 출발 상태). 화살표가 없으면 personFrom이 없다. */
  personState?: string;
  personFrom?: string;
  /** 행동 선택: 그 화살표를 반성으로 배웠다. */
  learned?: boolean;
  /** 목표 준비: 버린 까닭. */
  goalDrop?: GoalDrop;
  /** 실행 전 검사: 통과한 항목. */
  checks?: TraceCheck[];
  /** 활동 종료: 사람이 떠난 때부터 첫 명령까지(ms). */
  firstCommandMs?: number;
  /** TV 규칙 빈 자리: 빈 자리가 이어진 시간(ms)과 그 근거(YOLO 프레임·VLM 사진). */
  emptyMs?: number;
  by?: "yolo" | "photo";
  /** TV 시청 종료 · 사용자 이동: 저장된 구역·방 이름(place 시청 구역 또는 떠난 방, placeTo 간 방). */
  place?: string;
  placeTo?: string;
  /** 컵 습관 규칙 id(고정 글 화살표, src/brain/history/cup-rules.ts): 대기 판단·행동 선택 줄의 까닭 글. */
  cupRule?: "cup_leave_clear" | "cup_after_next";
  /** 사용자 FSM(src/brain/userfsm): Trigger 인식 줄의 Trigger 이름과 판단 AI가 낸 근거(온톨로지 변화), 사용자 FSM 판단 줄의 사건 종류와 타이머 초.
   *  사용자 FSM 판단 줄의 상태는 personFrom → personState, 행동은 action(목록 이름). */
  trigger?: string;
  triggerEvidence?: Record<string, string>;
  verifiedSofaViewing?: true;
  fsm?: TraceFsmOperation;
  step?: AgentStepKind;
  choices?: readonly string[];
  phoneReason?: "retry" | "leftover" | "timer" | "completion";
  timerSec?: number;
}

/** 실행 전 검사 통과 항목: same 판단 뒤에 같은 대상을 다시 봄 · empty 대상 안이 비었음 · free 아무도 들거나 쓰지 않음. */
export type TraceCheck = "same" | "empty" | "free";

export interface TraceRow {
  event?: TraceEvent;
  fsm?: TraceFsmOperation;
  step?: AgentStepKind;
  observation?: TraceObservation;
  id: string;
  activity_id: string;
  rev: number;
  /** Keep the completed preparation row while its goal or execution is active. */
  retained?: true;
  cause_id?: string;
  refs: TraceRefs;
  kind: TraceKind;
  name: string;
  input: string;
  output: string;
  started_ms: number | null;
  ended_ms: number | null;
  state: TraceState;
}

export interface TraceMessage { type: "trace"; epoch: string; rows: TraceRow[] }

export interface SessionTraceRevision { id: number; seq: number; session: string; atMs: number; row: TraceRow }

export type TraceEvent =
  | "goal" | "action" | "wait" | "replan" | "vlm" | "closer_vlm" | "observer" | "planner" | "dialog" | "check"
  | "closer" | "top" | "device_tool" | "move" | "pick" | "place" | "work" | "activity_result"
  | "person_left" | "person_changed" | "object_changed" | "device" | "guard"
  | "remote_sent" | "remote_pressed"
  | "viewer_left" | "seat_empty" | "tv_on_seen" | "tv_off_run" | "tv_evidence" | "watch_end" | "person_moved" | "activity_changed"
  | "trigger" | "heard" | "fsm_move";
export type TraceOutput =
  | "goal_armed" | "goal_planning" | "goal_ready" | "goal_checking" | "goal_fired" | "goal_used" | "goal_dropped" | "check_passed"
  | "model_answer" | "scene_people" | "scene_objects" | "scene_people_objects" | "scene_no_target"
  | "selected" | "select_cup" | "waiting" | "late" | "replanned"
  | "failed" | "stopped" | "found" | "unconfirmed" | "cup_empty" | "cup_contents"
  | "step_done" | "place_done" | "move_done" | "activity_done" | "activity_cancelled" | "activity_failed"
  | "guard_busy" | "guard_changed" | "guard_target" | "guard_placed" | "guard_plan"
  | "device_ack" | "command_received" | "person_seen" | "person_not_seen" | "person_room_changed" | "speech_heard" | "changed"
  | "question_answered" | "notice_sent" | "condition_met" | "device_step_done"
  | "device_online" | "device_offline" | "device_no_signal" | "viewer_watching" | "viewer_present" | "viewing_area_empty"
  | "remote_signal_sent" | "remote_key_pressed"
  | "viewer_left" | "seat_empty" | "screen_on" | "user_off" | "user_on" | "goal_confirmed" | "guard_checking";

/** Production producers choose fixed public vocabulary and retain the real correlation keys. */
export interface TracePort {
  start(event: TraceEvent, refs?: TraceRefs, atMs?: number, target?: TraceTarget): string;
  /** target: 닫을 때 안 사실(FSM 판단은 답을 읽은 뒤 상태를 싣는다). */
  finish(id: string, state: Exclude<TraceState, "pending">, output: TraceOutput, atMs?: number, causeId?: string, evidence?: EvidenceRef, target?: TraceTarget): void;
  event(event: TraceEvent, refs: TraceRefs, output: TraceOutput, causeId?: string, target?: TraceTarget): TraceRow | undefined;
  link(from: TraceRefs, to: TraceRefs): void;
}
