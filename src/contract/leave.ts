// 판단 비교(GET /api/leave-compare)와 촬영 전 TV 확인(GET /api/tv-check): 서버 ↔ 화면 · 확인 명령(scripts/demo-check.ts) 계약.
// 기록 DB 읽기만 하고, 모델 글과 화살표 글(on)은 싣지 않는다.
import type { CheckMoment, HabitRuleId } from "./reflection.js";

/** 컵 떠남 뒤 첫 선택: 컵 정리 시작 · 다음 활동 관찰 · 사용자에게 물어보기 · 선택 없음. */
export type LeaveFirst = "clear" | "observe" | "ask" | "none";
/** 컵 떠남 뒤 결과(반성 검사 CheckMoment.outcome과 같은 값). */
export type LeaveOutcome = NonNullable<CheckMoment["outcome"]>;

/** 그날(시스템 날) 첫 컵 떠남(cup_left) 뒤 첫 선택. rule: 그 선택의 컵 규칙, version: 그 판단이 쓴 기억 판본, since_day: 그 판본의 적용일. */
export interface LeaveChoice {
  day: string;
  at_ms: number;
  first: LeaveFirst;
  rule: Exclude<HabitRuleId, "tv_off_after_watch"> | null;
  version: number | null;
  since_day: string | null;
  outcome: LeaveOutcome | null;
}

/** 두 날의 첫 선택과 그 사이 반성이 더한 반례 관찰. changed_on: 두 판본 적용일이 다르면 to의 적용일. days: 컵 떠남이 있는 시스템 날(날 고르기). */
export interface LeaveCompare {
  ok: true;
  from: LeaveChoice | null;
  to: LeaveChoice | null;
  added: { day: string; at: string; outcome: "reused" | "missed" }[];
  changed_on: string | null;
  days: string[];
}

/** TV 전원을 바꾼 쪽: 사용자 리모컨 · TV 규칙(명령 id tv:…) · FSM 판단 계획(plan:…) · 모름. */
export type TvPowerBy = "resident" | "tv_rule" | "plan" | "unknown";
/** TV 전원 기록 줄 하나. */
export interface TvPowerRow { at_ms: number; device: string; power: "on" | "off" | null; by: TvPowerBy; command_id: string | null }
/** 그 시스템 날 TV 전원 기록 줄(시각 차례). */
export interface TvCheck { ok: true; day: string; rows: TvPowerRow[] }
