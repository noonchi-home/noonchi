// 기록 DB 계약(GET /api/history·/api/history/day/{날짜}·/api/decisions). 순수 타입만 둔다: ui/가 그대로 가져다 쓴다.
// 만드는 곳은 src/brain/history/db.ts·summary.ts다.

/** 한 시간축 기록 종류. detection 등장·사라짐(사람 포함), vlm VLM 답·VLM 분석 없음, yolo YOLO 분석 없음(감지 오류·대기열 초과),
 *  world 나머지 World State 변화, pam_text 판단에 보낸 관찰 텍스트, link 판단 LLM 연결 끊김·연결됨, trigger 주기 판단 멈춤·다시 시작,
 *  photo 폰 사진 찍기 사진, look 관찰 모드가 고른 것(가까이 보기·사람 부탁·기다리기, src/act/look.ts),
 *  thought 생각 말풍선 두 줄(판단 id·행동·본 것·그래서, src/brain/thought.ts),
 *  service 외부 연락 결과(AS센터 전화의 보냄·거절·연결 없음·실패·확인 불가·취소, src/agent/service.ts),
 *  bus_gap 노드 통로에서 놓친 것(잘려 놓친 SENSOR 수, 세 번 처리하지 못한 메시지, src/record),
 *  goal 미리 세운 목표의 전환(세움·미리 만들기·사람 떠남·씀·버림, src/goal/watch.ts),
 *  planner 계획 모드 차례(모델 호출 하나)마다 시간·토큰·낸 단계·계획 검사가 버린 까닭(src/agent/planner.ts PlanRound). 반성 입력이 아니다.
 *  userfsm 사용자 FSM 판단 한 번(고른 Trigger·근거·FSM이 한 일·판단 뒤 상태, src/brain/userfsm/node.ts). */
export type HistoryKind =
  | "device" | "detection" | "vlm" | "yolo" | "world" | "pam_text" | "mode" | "decision" | "plan" | "execution" | "reflection" | "feedback" | "photo"
  | "link" | "trigger" | "look" | "thought" | "service" | "bus_gap" | "goal" | "planner" | "person" | "robot" | "manager" | "household"
  | "help" | "assistance_outcome" | "userfsm";

export interface HistoryRow {
  id: number;
  at_ms: number;
  /** 기록 시간대(HISTORY_TZ_MINUTES)의 날짜 YYYY-MM-DD. */
  day: string;
  kind: HistoryKind;
  /** 물건·가전·프레임·판단·계획 id. 없으면 null. */
  subject: string | null;
  text: string;
  data: unknown;
}

/** GET /api/decisions 한 줄: 판단 기록과 그때 판단에 보낸 관찰 텍스트. */
export interface DecisionRow {
  /** 판단 번호(fsm-N). 다시 켜면 번호가 처음부터라 시각과 함께 본다. */
  id: string;
  at_ms: number;
  day: string;
  /** 고른 행동·대기·판단 실패와 이유. */
  text: string;
  text_sent: string | null;
  seq: number;
  status: "valid" | "failed";
  prediction: { observation: string; reasoning: string; task_index: number } | null;
  memory_version: number;
  world: unknown;
}

/** 하루 요약(반성 입력). dropped는 입력 한도 때문에 뺀 오래된 줄 수. */
export interface DaySummary {
  day: string;
  observation_text: string;
  action_summary: string;
  counts: Partial<Record<HistoryKind, number>>;
  dropped: { observation: number; action: number };
}

/** 도움 기록(src/act/help-record.ts)이 온 길: 이름을 불러 물은 답(call), 사람이 바로 시킨 말(speech), 배운 습관으로 먼저 한 일(habit). */
export type HelpVia = "call" | "speech" | "habit";
/** 도움 기록 한 줄(기록 DB help 줄 data). at_ms: 다 마친 때, asked_ms: 그 일을 정한 판단(부탁·습관)의 때. 습관 시각은 asked_ms로 찾는다. */
export interface HelpRecord {
  at_ms: number; asked_ms: number; action: string; via: HelpVia;
  /** 가져다준 면(평면도 id)과 이름. */
  place: string | null; place_label: string | null;
  /** 그때 사용자가 하던 일(World State activity 값)과 그 방. */
  activity: string | null; room: string | null;
  result: "done";
  text: string;
}
