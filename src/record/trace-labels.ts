// Agent Trace 줄 글 표: 사건 → [KIND, 줄 이름, 기본 입력], 출력 키 → 글. 서버 기록(src/record/trace.ts)이 줄을 쓰고,
// 대시보드 오른쪽 열이 같은 표를 거꾸로 읽어 기록된 한국어 글의 원래 이름(사건·출력 키)을 낸다(공용 표, scripts/lint-domains.ts TABLES).
import type { TraceEvent, TraceKind, TraceOutput } from "../contract/trace.js";
import { USER_FSM_CANCEL_ROW, USER_FSM_PLAN_ROW, USER_FSM_TRACE_ROWS } from "../brain/userfsm/labels.js";

export const TRACE_LABELS = {
  goal: ["AGENT", USER_FSM_PLAN_ROW.goal, "확인된 습관 · 대상"],
  action: ["AGENT", "행동 선택", "집 상태 · 행동 목록"],
  wait: ["AGENT", "대기 판단", "집 상태 · 행동 목록"],
  replan: ["AGENT", "계획 변경", "실행 중 달라진 조건"],
  vlm: ["LLM", "VLM 장면 해석", "카메라 프레임"],
  closer_vlm: ["LLM", "VLM 근접 해석", "근접 프레임"],
  observer: ["LLM", "관찰 방법 선택", "미확인 조건"],
  planner: ["LLM", "실행 계획 작성", "선택 행동 · 집 상태"],
  dialog: ["LLM", "요청 해석", "사용자 요청"],
  closer: ["TOOL", "근접 관찰", "대상 물건"],
  top: ["TOOL", "컵 안 확인", "대상 컵"],
  check: ["GUARDRAIL", "실행 전 검사", "대상 물건"],
  device_tool: ["TOOL", "가전 도구", "가전 명령"],
  move: ["EXECUTION", "이동 안내", "목적지"],
  pick: ["EXECUTION", "집기 안내", "대상 물건"],
  place: ["EXECUTION", "배치 안내", "물건 · 놓을 위치"],
  work: ["EXECUTION", "수행 안내", "현재 단계"],
  activity_result: ["EXECUTION", USER_FSM_CANCEL_ROW.activity, "도움 시도"],
  person_left: ["OBSERVATION", "사용자 자리 이탈", "사용자 관찰"],
  person_changed: ["OBSERVATION", "사용자 상태 변화", "사용자 관찰"],
  object_changed: ["OBSERVATION", "물건 상태 변화", "대상 관찰"],
  device: ["OBSERVATION", "가전 상태 변화", "가전 확인"],
  guard: ["GUARDRAIL", "실행 보류", "실행 전 검사"],
  remote_sent: ["TOOL", "리모컨 신호", "리모컨 단추"],
  remote_pressed: ["OBSERVATION", "리모컨 누름", "리모컨 수신"],
  viewer_left: ["OBSERVATION", "사용자 퇴장 확인", "TV 시청 구역"],
  seat_empty: ["OBSERVATION", "시청 자리 비어 있음", "카메라 프레임"],
  tv_on_seen: ["OBSERVATION", "TV 켜짐 확인", "TV 전원"],
  tv_off_run: ["TOOL", "끄기 실행", "가전 명령"],
  watch_end: ["OBSERVATION", "시청 종료", "TV 시청 구역"],
  person_moved: ["OBSERVATION", "사용자 이동", "사용자 관찰"],
  activity_changed: ["OBSERVATION", "사용자 활동 변화", "사용자 관찰"],
  trigger: ["AGENT", USER_FSM_TRACE_ROWS.trigger, "판단 글"],
  fsm_move: ["AGENT", USER_FSM_TRACE_ROWS.move, "사용자 FSM"],
} satisfies Record<TraceEvent, readonly [TraceKind, string, string]>;

export const TRACE_OUTPUT = {
  goal_armed: "준비 시작", goal_planning: "미리 계획 작성 중", goal_ready: USER_FSM_PLAN_ROW.prepared,
  goal_checking: "다음 활동 관찰 중", goal_fired: "자리 이탈 확인", goal_used: "준비한 목표 사용", goal_dropped: "목표 종료",
  model_answer: "응답 받음", scene_people: "사람 관찰", scene_objects: "물건 관찰", scene_people_objects: "사람과 물건 관찰",
  scene_no_target: "사람·물건 미확인", selected: "행동 선택", select_cup: "컵 정리 시작", waiting: "지켜보기",
  late: "이전 판단 답 보류", replanned: "새 계획으로 이어감", failed: "실패", stopped: "중단",
  found: "대상 확인", unconfirmed: "확인하지 못함", cup_empty: "빈 컵 확인", cup_contents: "컵 내용물 확인", check_passed: "통과",
  step_done: "수행 확인", place_done: "배치 확인", move_done: "도착 확인",
  activity_done: "활동 완료", activity_cancelled: USER_FSM_CANCEL_ROW.cancelled, activity_failed: "활동 실패",
  guard_busy: "대상 사용 중", guard_changed: "근거가 달라져 실행 보류",
  guard_target: "대상 미확인", guard_placed: "대상을 이미 치운 것으로 확인", guard_plan: "계획 조건을 충족하지 못함",
  device_ack: "가전 응답 확인", command_received: "명령 수신", approval_needed: "확인 대기",
  person_seen: "사용자 관찰", person_not_seen: "시야에서 사용자 미확인", person_room_changed: "사용자 방 변화 확인", changed: "상태 변화 확인",
  remote_signal_sent: "신호 보냄", remote_key_pressed: "단추 누름 확인",
  viewer_left: "자리 떠남", seat_empty: "비어 있음", screen_on: "화면 켜짐", user_off: "사용자가 끔", user_on: "사용자가 켬",
  goal_confirmed: "다른 활동 확인", guard_checking: "다음 활동 확인 전이라 보류",
} satisfies Record<TraceOutput, string>;

/** 결과가 오기 전 줄 출력: 실행 안내 줄은 시연자 수행 대기, 그 밖은 결과 대기 중. */
export const TRACE_PENDING = { execution: "시연자 수행 대기", other: "결과 대기 중" } as const;
