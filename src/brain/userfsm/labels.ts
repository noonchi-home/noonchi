// 사용자 FSM 화면 이름: 상태·Trigger·근거(온톨로지 변화)를 한국어로. 공용 표라 서버(Agent Trace 줄, src/server/home/trace.ts)와
// 대시보드(사용자 상태 카드·장면 그래프 카드 Trigger 줄·현재 판단 카드, ui/src/dashboard/user-fsm.ts)가 같이 쓴다(scripts/lint-domains.ts TABLES).
// 목록 이름은 영어다(결정 4-3, src/brain/keyword/lists.ts). 카메라 Trigger 이름은 Trigger 정의 표 label(triggers.ts)에서만 온다.
import { TV_VACANCY_EMPTY, TV_VACANCY_INTERRUPTED } from "../../shared/userfsm.js";
import { TRIGGER_DEFS } from "../keyword/triggers.js";
import { ATTRIBUTES, CLASSES, FURNITURE, GRAPH_ACTOR, graphRelationWord, graphWord, RELATIONS } from "../../world/vocab.js";

/** run.ts IDLE과 같은 낱말. */
const IDLE = "idle";

export const DRINKING = "drinking ongoing";
export const WATCHING_TV = "watching_tv ongoing";
export const SOFA_WATCH = "watching tv from sofa";

/** 사용자 FSM 상태 이름(lists.ts STATES와 처음 상태 idle) → 화면 이름. */
export const USER_FSM_STATE_TEXT: Readonly<Record<string, string>> = {
  idle: "대기",
  [DRINKING]: "음수 중", "drinking done": "음수 끝", "eating ongoing": "식사 중", "eating done": "식사 끝",
  "cooking ongoing": "요리 중", "cooking done": "요리 끝", "washing_dishes ongoing": "설거지 중", "washing_dishes done": "설거지 끝",
  [WATCHING_TV]: "TV 시청 중", "watching_tv done": "TV 시청 끝", "using_phone ongoing": "휴대폰 사용 중", "using_phone done": "휴대폰 사용 끝",
  "using_laptop ongoing": "노트북 사용 중", "using_laptop done": "노트북 사용 끝", "reading ongoing": "독서 중", "reading done": "독서 끝",
  "grooming ongoing": "몸단장 중", "grooming done": "몸단장 끝", "resting ongoing": "휴식 중", "resting done": "휴식 끝",
};

/** 카메라 밖 Trigger(타이머·말·가전, lists.ts SPEECH_TRIGGERS·APPLIANCE_TRIGGERS) → 화면 이름. */
export const USER_FSM_TRIGGER_TEXT: Readonly<Record<string, string>> = {
  Timeout: "타이머 끝남", "said it is hot": "덥다고 말함", "asked for water": "물을 부탁함", "asked for beer": "맥주를 부탁함",
  "called the robot": "로봇을 부름", "other request": "다른 부탁", "tv on": "TV 켜짐", "tv off": "TV 꺼짐", "fridge opened": "냉장고 열림",
  [TV_VACANCY_EMPTY]: "시청 구역이 빔", [TV_VACANCY_INTERRUPTED]: "시청 대기 중단",
  [SOFA_WATCH]: "소파에서 TV 시청",
  "fridge closed": "냉장고 닫힘", "light on": "조명 켜짐", "light off": "조명 꺼짐", "aircon on": "에어컨 켜짐", "aircon off": "에어컨 꺼짐",
};

const CHANGE_TEXT = { start: "시작", end: "끝" } as const;

/** 「drinking ongoing」 → 「음수 중」, 「idle」 → 「대기」. 표에 없는 상태는 받은 이름 그대로. */
/** 행동의 슬라이드 10번 표기 「행동(대상)」: 밤 자기반성 화면의 시청 중 파악 화살표 글. */
export const USER_FSM_ACTION_NOTATION: Readonly<Record<string, string>> = { "clear cup": "치우기(컵)" };
export function userStateText(state: string): string {
  return Object.hasOwn(USER_FSM_STATE_TEXT, state) ? USER_FSM_STATE_TEXT[state]! : state;
}

/** 카메라 Trigger는 Trigger 정의 표 label, 타이머·말·가전은 이름 표. 어디에도 없는 이름(예: 「앉음(의자)」처럼 받은 값)은 그대로. */
export function triggerText(trigger: string): string {
  return TRIGGER_DEFS.find((d) => d.name === trigger)?.label ?? (Object.hasOwn(USER_FSM_TRIGGER_TEXT, trigger) ? USER_FSM_TRIGGER_TEXT[trigger]! : trigger);
}

/** 판단 글 낱말(person, cup_2, sink, not_visible, place) → 화면 이름. 「종류_번호」는 종류 낱말로 본다.
 *  자세 관계 대상 낱말(sitting_on.sofa의 sofa)은 그 가구의 사람 자리 사실에서 왔다(couch → on_sofa → sofa, src/world/state/world.ts SEAT_WORDS):
 *  그 가구 이름표(장면 그래프 카드 표와 같은 소파). */
function word(w: string): string {
  if (Object.hasOwn(ATTRIBUTES, w)) return ATTRIBUTES[w as keyof typeof ATTRIBUTES].label;
  const named = graphWord(w);
  if (named !== w) return named;
  const seat = Object.values(FURNITURE).find((f) => "person" in f && f.person.replace(/^on_/, "") === w);
  if (seat) return seat.label;
  const kind = /^([a-z_]+?)_\d+$/.exec(w)?.[1];
  return kind && Object.hasOwn(CLASSES, kind) ? graphWord(kind) : w;
}

/** 장면 그래프 노드 글: 화면 이름 + 개체 번호(「cup_2」 → 「컵2」).
 *  번호 없는 노드 낱말(person, sofa)은 그 종류 하나뿐인 개체라 1이다(「사람1」 「소파1」). 빈 이름(none)·모르는 낱말은 그대로. 장면 그래프 카드 칩도 이 글이다. */
export function nodeWord(w: string): string {
  const name = word(w);
  if (!name || name === w) return name;
  return name + (/^[a-z_]+?_(\d+)$/.exec(w)?.[1] ?? "1");
}

/** 노드 화면 이름(사람·컵·소파…). 앞서 찍은 기록의 번호 없는 이름에 1을 붙일 때 본다. */
const NODE_NAMES: ReadonlySet<string> = new Set<string>([GRAPH_ACTOR.label, ...[CLASSES, FURNITURE].flatMap((table) => Object.values(table).map((e) => e.label as string))]);
/** 저장된 근거 글의 노드 낱말 → 칩 글. 지금 글(「사람1」 「컵2」)은 그대로, 앞서 찍은 기록의 영어 종류(sofa)·번호 없는 이름(사람)은 nodeWord와 같은 꼴(「소파1」 「사람1」). */
function storedNodeWord(w: string): string {
  if (/^[a-z][a-z0-9_]*$/.test(w)) return nodeWord(w);
  return NODE_NAMES.has(w) ? w + "1" : w;
}

/** 근거 한 줄: 관계의 시작·끝(주어 관계 대상 + 시작·끝), 또는 속성 값의 바뀜(종류 속성 + 앞 값 → 뒤 값). */
export type TriggerEvidence =
  | { kind: "relation"; what: string; change: string }
  | { kind: "attribute"; what: string; from: string | null; to: string };

/** 판단 AI가 낸 근거(worker1 pick.ts 꼴: {subject, relation, object, change} 또는 {class, attribute, from?, to}) → 화면 근거. 꼴이 다르면 null. */
export function evidenceText(e: Record<string, string> | undefined): TriggerEvidence | null {
  if (!e) return null;
  if (e.subject && e.relation && e.object && (e.change === "start" || e.change === "end"))
    return { kind: "relation", what: [nodeWord(e.subject), graphRelationWord(e.relation), nodeWord(e.object)].join(" "), change: CHANGE_TEXT[e.change] };
  if (e.class && e.attribute && e.to) return { kind: "attribute", what: `${nodeWord(e.class)}.${word(e.attribute)}`, from: e.from ? word(e.from) : null, to: word(e.to) };
  return null;
}

/** 근거 한 줄 글: 관계는 「사람1 입에 대고 있다 컵1 시작」, 속성은 슬라이드 10 표기 「노드.속성 → 값」(「사람1.장소 → 안 보임」, 「사람1.장소 → 거실」). */
export function evidenceLine(e: TriggerEvidence): string {
  return e.kind === "relation" ? `${e.what} ${e.change}` : `${e.what} → ${e.to}`;
}

/** Agent Trace 사용자 FSM 줄 이름(src/record/trace.ts LABELS). 대시보드가 이 줄이 있으면 Trigger 인식·사용자 FSM 판단·실행 단계 줄만 보인다(ui/src/dashboard/session-trace.ts).
 *  상태 이동·타이머·행동 줄 이름은 PPT 06 슬라이드 말 「사용자 FSM 판단」이다. */
export const USER_FSM_TRACE_ROWS = { trigger: "Trigger 인식", move: "사용자 FSM 판단" } as const;
/** 미리 계획 줄: 서버가 쓰는 「목표 준비」 줄(src/record/trace.ts LABELS.goal) 가운데 계획이 준비된 줄을 사용자 FSM 흐름 대시보드는
 *  시안 글 「계획 준비 | 컵 치우기 | 준비됨」으로 낸다. 사용자 FSM의 미리 계획은 컵 치우기 하나다(src/brain/userfsm/exec.ts). */
export const USER_FSM_PLAN_ROW = { goal: "목표 준비", prepared: "미리 만든 계획 준비됨", name: "계획 준비", task: "컵 치우기", ready: "준비됨" } as const;
/** 실행 중 취소 Trigger(사용자 FSM이 낸 컵 치우기 실행 중 이 Trigger가 오면 남은 단계를 취소한다, src/brain/userfsm/exec.ts). 이름은 src/brain/keyword/triggers.ts TRIGGER_DEFS. */
export const USER_FSM_CANCEL_TRIGGERS = { "sat down(chair)": "sat_down", "picked up cup": "picked_up" } as const;
/** 취소 줄: 서버가 쓰는 「활동 종료 | 활동 취소」 줄(src/record/trace.ts)을 사용자 FSM 흐름 대시보드는 「명령 취소 | 원인 Trigger 근거 | 남은 단계 취소」로 낸다. */
export const USER_FSM_CANCEL_ROW = { activity: "활동 종료", cancelled: "활동 취소", name: "명령 취소", output: "남은 단계 취소" } as const;
/** 앞서 찍은 기록(세션 Agent Trace 판)에 남은 옛 줄 이름 → 지금 이름. 대시보드가 다시 볼 때 바꿔 보인다. */
export const USER_FSM_TRACE_OLD: Readonly<Record<string, string>> = { "FSM 이동": USER_FSM_TRACE_ROWS.move };

/** 앞서 찍은 기록의 속성 근거 글(「사람 장소 안 보임」, 「사람 장소 안 보임 → 거실」)을 지금 꼴 「사람1.장소 → 거실」로 바꾼다. 그 꼴이 아니면 null. */
export function storedAttributeLine(line: string): string | null {
  for (const label of Object.values(ATTRIBUTES).map((a) => a.label as string).sort((a, b) => b.length - a.length)) {
    const [node, rest, ...more] = line.split(` ${label} `);
    if (!node || rest === undefined || more.length) continue;
    if (!/^[a-z][a-z0-9_]*$/.test(node) && !NODE_NAMES.has(node.replace(/\d+$/, ""))) continue;
    const value = rest.split(" → ").at(-1);
    return value ? `${storedNodeWord(node)}.${label} → ${value}` : null;
  }
  return null;
}

/** 관계 근거 한 줄(evidenceLine 꼴 「주어 관계 대상 시작|끝」)을 노드 칩 · 관계 칩 · 노드 칩 · 시작/끝으로 다시 나눈다(Agent Trace INPUT 칩).
 *  관계 근거 줄이 아니면(속성 바뀜·가전 신호·타이머) null. 앞서 찍은 기록의 줄도 같은 꼴이라 읽고, 노드 낱말은 장면 그래프 칩 글로 낸다(storedNodeWord). */
export function evidenceParts(line: string): { subject: string; relation: string; object: string; change: string } | null {
  const ends: readonly string[] = Object.values(CHANGE_TEXT);
  for (const relation of Object.values(RELATIONS).map((r) => r.label as string).sort((a, b) => b.length - a.length)) {
    const [subject, rest, ...more] = line.split(` ${relation} `);
    if (!subject || rest === undefined || more.length) continue;
    const words = rest.split(" ");
    const change = words.pop()!;
    if (!words.length || !ends.includes(change)) continue;
    return { subject: storedNodeWord(subject), relation, object: storedNodeWord(words.join(" ")), change };
  }
  return null;
}

/** Agent Trace 사용자 FSM 줄 글(src/server/home/trace.ts): Trigger 인식 줄 입력(근거가 없을 때), 사용자 FSM 판단 줄 출력(타이머). */
export const USER_FSM_TRACE_TEXT = {
  appliance: "가전 신호", timer: "타이머",
  viewing: `${triggerText("tv on")} + ${triggerText(SOFA_WATCH)}`,
  timerStart: (sec: number) => `타이머 시작 · ${sec}초`, timerStop: "타이머 멈춤",
} as const;

export { IDLE as USER_FSM_IDLE };
