// 서버가 화면·PAM 관찰 텍스트에 그대로 내보내는 World State 글. 종류·사실 값 글은 낱말 표(src/world/vocab.ts)에서 온다.
// npm run lint가 검사한다(60자 아래, 화살표·괄호 없음).
import { CLASSES, DAY_PARTS, STATES, WEEKDAYS } from "./vocab.js";

/** 종류 → 글(컵). */
export const OBJECT_NAME: Record<string, string> = Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, c.label]));

/** PAM FSM 기억의 상태 id → 대시보드 생각 말풍선 「상태」 칩 글. 여기 없는 상태는 칩을 보이지 않는다.
 *  열쇠는 FSM 상태 id(src/brain/decision.ts CUP_FSM_MEMORY)다. 낱말 표 값과 이름이 같은 것이 있어도 다른 것이라, 낱말 목록 검사(tests/world-vocab.test.ts)와 헷갈리지 않게 따옴표로 쓴다. */
export const FSM_STATE_TEXT: Record<string, string> = { "drinking": "먹거나 마시는 중", "watching_tv": "TV 보는 중", "cooking": "요리하는 중", "away": "자리에 없음", "studying": "공부하는 중" };
/** 사람 상태 짧은 이름: 밤 반성 「FSM 바뀜」 칸·트윈 이름표(ui/src/dashboard/reflection-words.ts, 사용자 확정 2026-11-27). */
export const FSM_STATE_SHORT: Record<string, string> = { "drinking": "마시는 중", "watching_tv": "TV 보는 중", "cooking": "요리 중", "away": "자리에 없음", "studying": "공부 중" };
/** 사람 활동 짧은 이름: Agent Trace 「사용자 활동 변화」 줄(저녁 ② 「식사 → TV 시청」). 반성 화면 이름표(FSM_STATE_SHORT)와 따로 둔다. */
export const ACTIVITY_SHORT: Record<string, string> = { "drinking": "식사", "watching_tv": "TV 시청", "cooking": "요리", "studying": "공부", "away": "자리 비움" };
/** 메시지 상자 문장(src/brain/thought.ts 「<조건> <허락> 된다고 하셨어요」)의 조건형: 시연 FSM 기억(src/brain/decision.ts CUP_FSM_MEMORY)의 규칙(행동마다 하나)
 *  사용자가 정한 짧은 조건형(「컵을 두고 자리를 뜨면」, 「아무도 안 만지면」 같은 덧조건은 넣지 않는다, 2026-11-18 사용자 바로잡음). 열쇠는 그 규칙의 행동이다. 반성으로 배운 규칙(트리거가 시연 기억과 다름)은 ruleIf가 그 트리거를 줄이지 않고 그대로 쓴다. */
export const RULE_IF: Record<string, string> = {
  "컵 치우기": "컵을 두고 자리를 뜨면",
  "컵에 물 채워 주기": "식사 중 컵이 비면",
  "컵에 콜라 따라 주기": "TV를 보다 컵이 비면",
  "에어컨 켜기": "덥다고 하거나 부채질하면",
  "라면 끓이기 알려 주기": "라면 끓이는 법을 묻거나 끓이다 막히면",
  "전자레인지로 데우기 알려 주기": "전자레인지 쓰는 법을 묻거나 어떻게 하냐면",
};
/** 대시보드 FSM 카드 상태 넘김 화살표 글: 시연 FSM 기억(src/brain/decision.ts CUP_FSM_MEMORY)의 next on 글 → 짧은 글. 열쇠는 그 on 글 그대로다.
 *  여기 없는 글(반성으로 배운 넘김)은 src/brain/habit.ts가 끝 마침표만 떼어 그대로 쓴다. */
export const NEXT_ON: Record<string, string> = {
  "사용자가 돌아와 먹거나 마신다.": "돌아와 먹거나 마심",
  "사용자가 돌아와 TV를 본다.": "돌아와 TV를 봄",
  "사용자가 돌아와 요리를 시작한다.": "돌아와 요리를 시작함",
  "사용자가 요리를 마치고 먹기 시작한다.": "요리를 마치고 먹음",
};
/** 맞은 규칙 → 조건형: 시연 기억의 규칙(learned 아님)이면 RULE_IF의 그 행동 글, 아니면 트리거를 줄이지 않고 끝 마침표만 떼어 「~다면」(평서문 끝 「다」), 그 밖은 「「<트리거>」일 때」. */
export function ruleIf(rule: { trigger: string; action: string; learned: boolean }): string {
  const known = rule.learned ? undefined : RULE_IF[rule.action];
  if (known) return known;
  const t = rule.trigger.trim().replace(/[.。]+$/, "");
  return t.endsWith("다") ? `${t}면` : `「${t}」일 때`;
}

/** YOLO 기록 글: 이 프레임에 찾은 것이 없음, 감지기가 없어 VLM만 돎. */
export const YOLO_TEXT = { none: "감지 없음", noDetector: "감지기 없음" };

/** 사실 값 → 글. */
export const STATE_TEXT: Record<string, string> = Object.fromEntries(Object.entries(STATES).map(([k, s]) => [k, s.label]));

/** 카메라로 본 가전 상태 표시: 변화 줄·[지속] 줄 끝, 대시보드 말풍선 줄 끝. */
export const SEEN_TEXT = "카메라로 봄";
/** 내용물을 다시 연 까닭(변화 줄). */
const AGAIN_WHY = { drink: "마심", pour: "따름", step: "따르기 단계" } as const;

/** World State 변화 글(관찰 텍스트 줄, 판단 기록 줄). */
export const CHANGE_TEXT = {
  /** 카메라로 본 값이 가전 상태가 됨(거실 TV 켜짐 · 카메라로 봄). */
  deviceSeen: (label: string, status: string) => `${label} ${status} · ${SEEN_TEXT}`,
  /** 실제 상태와 카메라로 본 값이 다름(판단 계기 아님). */
  deviceMismatch: (label: string, seen: string, real: string) => `${label} 카메라로는 ${seen} · 기기 값은 ${real}`,
  /** [지속] 가전 줄 끝: 카메라로 본 상태와 마지막으로 본 시각. */
  seenAt: (clock: string) => `${SEEN_TEXT}, 마지막 확인 ${clock}`,
  appeared: (name: string, where: string | null) => `${name} 보임${where ? ` · ${where}` : ""}`,
  gone: (name: string) => `${name} 사라짐`,
  outOfView: (name: string) => `${name} 시야 밖`,
  backInView: (name: string) => `${name} 다시 시야 안`,
  personAppeared: "사람 보임",
  personGone: "사람 안 보임",
  personRoom: (room: string) => `사람 ${room}에 있음`,
  people: (n: number) => `${n}명`,
  near: (label: string) => `${label} 가까이`,
  /** 사람 곁 면을 본 사진에 그 면 위 컵·병이 없음([지속] 줄, 끝에 본 시각). */
  noDrink: (label: string) => `${label} 위 마실 것 없음`,
  state: (name: string, value: string) => `${name} ${STATE_TEXT[value] ?? value}`,
  /** 마시기·따르기 사건이나 따르기 단계로 내용물을 다시 확인한다(판단 계기 아님). */
  contentsAgain: (name: string, why: keyof typeof AGAIN_WHY) => `${name} ${AGAIN_WHY[why]} · 내용물 다시 확인`,
  device: (label: string, status: string) => `${label} ${status}`,
  /** TV 전원을 누가 바꿨나(기록 줄, 반성 입력): 사용자가 끔·켬(리모컨 누름이나 카메라로 본 변화) · 눈치가 끔·켬. */
  deviceBy: (label: string, status: string, by: "resident" | "noonchi", to: unknown) =>
    `${label} ${status} · ${by === "resident" ? (to === "off" ? "사용자가 끔" : "사용자가 켬") : to === "off" ? "눈치가 끔" : "눈치가 켬"}`,
  /** 사람이 등록한 리모컨 전원 단추를 누름(기록 줄). */
  remotePressed: (label: string) => `${label} 리모컨 전원 누름`,
  deviceAttr: (label: string, attr: string, to: unknown) => `${label} ${attr} ${String(to)}`,
  remaining: (min: number) => `남은 시간 ${min}분`,
  vlm: (relations: string) => `VLM: ${relations}`,
  /** 장면 답에 관계가 하나도 없을 때의 관찰 기록 글. */
  vlmNone: "보이는 관계 없음",
  /** 실제 폰이 들은 말 한 마디(그 순간 판단에만 쓴다. 기록에는 HEARD_MARK만 남긴다). */
  heard: (said: string) => `사람이 말함: 「${said}」`,
  vlmMissing: { cap: "요청이 몰려 VLM 분석 없음", timeout: "시간 초과로 VLM 분석 없음", format: "형식 오류로 VLM 분석 없음", error: "호출 오류로 VLM 분석 없음", stale: "늦게 온 사진이라 VLM 분석 없음" },
  yoloMissing: { cap: "요청이 몰려 YOLO·VLM 분석 없음", error: "감지 오류로 YOLO 분석 없음", stale: "늦게 온 사진이라 YOLO·VLM 분석 없음" },
};

/** 들은 말은 이 길이에서 자른다. */
export const HEARD_MAX = 200;
/** 기록(기록 DB·대시보드·반성 입력)에 남기는 들은 말 표시: 내용은 남기지 않는다. KEEP_HEARD_TEXT=1이면 그대로 남긴다(기본 꺼짐). */
export const HEARD_MARK = "들은 말 있음";
/** 다른 글(PAM의 생각 글) 안에 그대로 옮겨진 들은 말을 바꾸는 글. */
export const HEARD_WORD = "들은 말";
const HEARD_LINE = /사람이 말함: 「([^」]*)」/g;
/** 관찰 텍스트 안의 들은 말들. */
export const saidIn = (text: string): string[] => [...text.matchAll(HEARD_LINE)].map((m) => m[1]!).filter(Boolean);
/** 기록에 남길 관찰 텍스트: 들은 말 줄을 내용 없는 표시로 바꾼다. */
export const redactHeard = (text: string): string => text.replace(HEARD_LINE, HEARD_MARK);
/** 기록에 남길 다른 글: 들은 말이 그대로 들어 있으면 뺀다. */
export const redactSaid = (text: string, said: readonly string[]): string => said.reduce((t, s) => t.split(s).join(HEARD_WORD), text);

/** 물건 이름: 종류 글 + id(컵 cup_1). */
export const objectName = (cls: string, id: string) => `${OBJECT_NAME[cls] ?? cls} ${id}`;

/** 가전 설비 이름: 방 이름 + 종류 글 + id(거실 TV tv_living). */
export const fixtureName = (cls: string, id: string, roomLabel: string | null) => `${roomLabel ? `${roomLabel} ` : ""}${objectName(cls, id)}`;

/** 놓인 면 글(식탁 위). */
export const onSurface = (label: string) => `${label} 위`;
/** 싱크볼 안 물건 글(주방·식당 싱크대 안 · 치움): 치우기 계획 놓기 끝 자리라 치울 물건으로 읽히지 않게 「치움」을 붙인다. */
export const inBasin = (label: string) => `${label} 안 · 치움`;

/** 때 글: 날짜·요일·하루 때(11월 7일 토요일 밤). 시:분은 그 시간대 기준. */
export function dayText(month: number, day: number, weekday: number, hour: number): string {
  const part = [...DAY_PARTS].reverse().find((p) => hour >= p.from)!;
  return `${month}월 ${day}일 ${WEEKDAYS[weekday]} ${part.label}`;
}

/** 관찰 텍스트 사실 글. */
export const PLACE_UNKNOWN = "자리 모름";
/** VLM 한 장만 보고 붙인 사실(certainty inferred) 표시: 관찰 텍스트 [지속] 사실 줄의 값 뒤 괄호. */
export const GUESS = "짐작";
export const OUT_OF_VIEW_NOW = "지금 시야 밖";
export const EYE_TEXT = "클로이드 눈:";
export const ROOM_UNKNOWN = "방 모름";

/** PAM 연결과 주기 판단 멈춤 기록 글. */
export const LINK_TEXT = { up: "PAM 연결됨", down: "PAM 연결 끊김" } as const;
export const TRIGGER_TEXT = {
  idle: "사람이 없어 판단을 멈춤", no_frames: "폰 사진이 오지 않아 판단을 멈춤", acting: "할 일 중 기다리는 동안 판단을 멈춤", resumed: "판단을 다시 시작함",
  out_of_view: "사용자가 화면 밖이라 판단을 멈춤",
} as const;
