// 사용자 FSM 판단 노드(src/brain/userfsm/node.ts)가 내는 것과 녹화 판단 답 저장소. 순수 타입만 둔다: ui/가 그대로 가져다 쓴다.

import type { SofaViewing } from "./world.js";

export interface TvViewingEvidence {
  device_id: string;
  person_id: string;
  frame_id: string;
  power_on_ms: number;
  watching_ms: number;
}

export interface SofaViewingObservation {
  t: number;
  frame_id: string;
  observation: SofaViewing;
}

/** 사용자 FSM이 한 일 하나(src/brain/userfsm/run.ts Happened와 같은 모양). */
export interface UserFsmEvent {
  t: number;
  /** move 화살표로 이동, align 화살표 없이 LLM 상태로 이동, unknown_state LLM이 FSM에 없는 상태를 말함, ignore 무시,
   *  action 로봇 행동, skip 이미 되어 있어 넘어감, timer_start·timer_stop 타이머. */
  kind: "move" | "align" | "unknown_state" | "ignore" | "action" | "skip" | "timer_start" | "timer_stop";
  trigger: string;
  from?: string;
  to?: string;
  action?: string;
  /** 그 일이 바꾼 활동. 켜진 활동이 둘 이상일 때만 싣는다(명세). */
  activity?: string;
  viewing?: TvViewingEvidence;
  /** Device that reported a verified TV power-off signal. */
  device_id?: string;
  frame_id?: string;
}

/** Trace-only timer changes that do not enter the published FSM judgment. */
export type FsmTimerTrace = { before: number; t: number; activity: string; remainingMs: number; device_id?: string; frame_id?: string } & (
  | { kind: "timer_pause" | "timer_resume" | "timer_defer" | "timer_end" }
  | { kind: "timer_start"; trigger: string }
);

export type FsmSelectionCause = Pick<UserFsmEvent, "t" | "trigger" | "viewing" | "device_id">;

export type TvVacancyObservation =
  | { kind: "start"; t: number; device_id: string; frame_id?: string }
  | { kind: "stop"; t: number; device_id: string; reason: "viewer" | "coverage" | "source" | "power" | "departure_expired" }
  | { kind: "expire"; t: number; device_id: string; frame_id?: string };

/** /userfsm/happened 몸: 새 집 사진(VLM 답) 하나에 대한 판단 한 번. */
export interface UserFsmJudgment {
  /** 판단한 사진의 촬영 시각. */
  observed_ms: number;
  sofa_viewing?: SofaViewingObservation;
  /** Trigger Perception이 고른 Trigger(없음·자리 안 보임 포함). 버린 답이면 none. */
  trigger: string;
  /** 고른 Trigger의 근거(온톨로지 변화). 답에 없으면 뺀다. */
  evidence?: Record<string, string>;
  /** LLM이 말한 지금 상태(모르면 뺀다). */
  said?: string;
  /** LLM이 활동마다 말한 상태들(답 차례). 둘 이상일 때만 싣고 그때 said는 뺀다(명세). */
  said_states?: string[];
  /** 형식 검사로 버린 까닭. */
  rejected: string[];
  /** 이 판단(앞서 온 가전 Trigger 포함)으로 사용자 FSM이 한 일. */
  happened: UserFsmEvent[];
  /** 판단 뒤 사용자 FSM 상태: 마지막으로 들어간 상태(대시보드·저장된 기록이 읽는다, 명세). */
  state: string;
  /** 판단 뒤 켜진 활동 → 그 상태(넣은 차례). 노드는 늘 싣는다. 옛 기록에는 없다(명세). */
  activities?: Record<string, string>;
  /** 판단 뒤 세는 중인 타이머 중 가장 이른 끝 시각(ms). 타이머가 없으면 뺀다. */
  timer_end_ms?: number;
  /** 판단 뒤 세는 중인 타이머의 활동 → 끝 시각(ms). 타이머가 없으면 뺀다(Agent Trace 「타이머 시작 · N초」, 명세). */
  timer_ends?: Record<string, number>;
}

/** 녹화 한 자리에서 받은 판단 LLM 답. key는 녹화 자리와 지시문으로 만든다(src/brain/userfsm/recorded.ts judgmentKey). */
export interface SavedJudgment { key: string; offsetMs: number; raw: string; latencyMs: number }
/** 녹화마다 판단 답을 두는 곳(ref = 녹화 영상). */
export interface JudgmentStore {
  get(ref: string, key: string, offsetMs: number): SavedJudgment | undefined;
  put(ref: string, saved: SavedJudgment): void;
}
/** 사진 시각 → 녹화 자리(녹화 재생이 아니면 null). */
export type RecordingAt = (photoMs: number) => { ref: string; offsetMs: number } | null;
