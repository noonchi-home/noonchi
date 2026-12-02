// Trigger = 온톨로지 요소 하나의 변화(슬라이드 v7, 2026-12-03 사용자 결정): 관계의 시작·끝, 또는 속성 값의 바뀜. 자기반성은 Trigger를 바꾸지 않는다.
// 온톨로지는 src/world/vocab.ts B 장면그래프다: 관계 일곱(RELATIONS), 속성 셋(ATTRIBUTES: 장소·내용물·비전 상태).
// 판단 AI(src/brain/userfsm/pick.ts)는 Trigger와 함께 근거(evidence)를 내고, 근거가 정의와 맞고 그 변화를 적은 판단 글 줄(src/brain/keyword/text.ts)이 있어야 받는다.
// 말 Trigger·가전 Trigger는 온톨로지 변화가 아니라 따로 둔다(src/brain/keyword/lists.ts). 가전 Trigger의 근거는 신호 상태의 바뀜이다.
import { CLASSES, DRINKWARE, FOOD, STATES, type AttributeKey, type RelationKey, type StateKey } from "../../world/vocab.js";

export type TriggerDef =
  | { name: string; label: string; kind: "relation"; subject: string; relation: RelationKey; object: string; change: "start" | "end" }
  | { name: string; label: string; kind: "attribute"; cls: string; attribute: AttributeKey; from?: string; to: string };

/** 판단 AI가 내는 근거: 관계의 시작·끝, 또는 속성 값의 바뀜(앞 값은 적을 수도 있다). 주어·대상은 판단 글 낱말 그대로(cup_2, person, sink). */
export type Evidence =
  | { subject: string; relation: string; object: string; change: "start" | "end" }
  | { class: string; attribute: string; from?: string; to: string };

const PERSON = "person";
const NOT_VISIBLE = "not_visible";
const UNKNOWN = "unknown";
const keys = Object.keys(STATES) as StateKey[];

/** 판단 글이 가구로 쓰는 낱말: 물건 자리 사실의 가구 부분(on_table → table, in_sink → sink)과 사람 자세 관계 값의 대상(sitting_on.sofa → sofa). */
export const FURNITURE_WORDS: readonly string[] = [...new Set([
  ...keys.filter((k) => STATES[k].facet === "place" && k !== "in_hand").map((k) => k.replace(/^(on|in)_/, "")),
  ...keys.filter((k) => STATES[k].facet === "posture_rel").map((k) => k.slice(k.indexOf(".") + 1)),
])];

/** 정의 칸에 쓰는 무리 낱말: 그 무리의 낱말 어느 것이나 맞는다. 마실 그릇(vessel)은 컵·병·캔, 먹을 것(food)은 음식과 그릇이다. */
const ENTITY_GROUPS: Readonly<Record<string, readonly string[]>> = {
  vessel: [...DRINKWARE, "beer_can"],
  food: [...FOOD, "bowl"],
  furniture: FURNITURE_WORDS,
};
/** 속성 값 무리: room은 안 보임·모름이 아닌 장소 값(방)이다. */
const VALUE_GROUPS: Readonly<Record<string, (v: string) => boolean>> = { room: (v) => v !== NOT_VISIBLE && v !== UNKNOWN };

const KNOWN = [...new Set([PERSON, ...Object.keys(CLASSES), ...FURNITURE_WORDS])].sort((a, b) => b.length - a.length);
/** 판단 글 낱말의 종류: cup_2 → cup, beer_can_1 → beer_can, tv_living → tv, sink → sink. */
export const classOf = (token: string): string => KNOWN.find((k) => token === k || token.startsWith(`${k}_`)) ?? token;
const entityFits = (token: string, word: string) => (ENTITY_GROUPS[word] ?? [word]).includes(classOf(token));
const valueFits = (value: string, word: string) => (VALUE_GROUPS[word] ? VALUE_GROUPS[word](value) : value === word);

/** 카메라 Trigger 정의. 처음 여섯은 슬라이드 표 그대로다. label은 화면에 보이는 한국어 이름이다. */
export const TRIGGER_DEFS: readonly TriggerDef[] = [
  { name: "left seat", label: "자리 떠남", kind: "attribute", cls: PERSON, attribute: "place", to: NOT_VISIBLE },
  { name: "person appeared", label: "사람 나타남", kind: "attribute", cls: PERSON, attribute: "place", from: NOT_VISIBLE, to: "room" },
  { name: "sat down", label: "앉음", kind: "relation", subject: PERSON, relation: "sitting_on", object: "furniture", change: "start" },
  { name: "picked up cup", label: "컵을 듦", kind: "relation", subject: PERSON, relation: "holding", object: "vessel", change: "start" },
  { name: "drinking started", label: "마시기 시작", kind: "relation", subject: PERSON, relation: "mouth_on", object: "vessel", change: "start" },
  { name: "put cup in sink", label: "컵을 싱크대에 넣음", kind: "relation", subject: "vessel", relation: "inside", object: "sink", change: "start" },
  // lists.ts에 있던 Trigger를 온톨로지 변화로 옮긴 것
  { name: "drinking stopped", label: "마시기 멈춤", kind: "relation", subject: PERSON, relation: "mouth_on", object: "vessel", change: "end" },
  { name: "eating started", label: "먹기 시작", kind: "relation", subject: PERSON, relation: "mouth_on", object: "food", change: "start" },
  { name: "eating stopped", label: "먹기 멈춤", kind: "relation", subject: PERSON, relation: "mouth_on", object: "food", change: "end" },
  { name: "lay down on sofa", label: "소파에 누움", kind: "relation", subject: PERSON, relation: "lying_on", object: "sofa", change: "start" },
  { name: "lay down on bed", label: "침대에 누움", kind: "relation", subject: PERSON, relation: "lying_on", object: "bed", change: "start" },
  { name: "put down cup", label: "컵을 내려놓음", kind: "relation", subject: PERSON, relation: "holding", object: "vessel", change: "end" },
  { name: "cup became empty", label: "컵이 빔", kind: "attribute", cls: "vessel", attribute: "contents", to: "empty" },
  { name: "stood at fridge", label: "냉장고 앞에 섬", kind: "relation", subject: PERSON, relation: "standing_at", object: "fridge", change: "start" },
];

/** 온톨로지 변화로 적을 수 없어 목록에서 뺀 Trigger와, 적으려면 필요한 새 낱말(결정 4-7). */
export const NEW_WORD_CANDIDATES: Readonly<Record<string, string>> = {
  "fall suspected": "관계 fallen_on(쓰러짐)",
  "poured into cup": "관계 pouring_into(따름)",
  ...Object.fromEntries(([
    ["cooking", "관계 cooking_at(조리 기구 앞 조리)"],
    ["washing_dishes", "관계 rinsing(물에 헹굼)"],
    ["watching_tv", "관계 looking_at(바라봄)"],
    ["using_phone", "관계 pressing·looking_at(화면을 누름·봄)"],
    ["using_laptop", "관계 pressing·looking_at(화면을 누름·봄)"],
    ["reading", "관계 looking_at(바라봄)"],
    ["grooming", "관계 wiping·brushing(몸 단장)"],
    ["resting", "속성 움직임(가만히 있음)"],
  ] as const).flatMap(([a, need]) => [[`${a} started`, need], [`${a} stopped`, need]])),
};

/** 판단 글에 쓴 무리 낱말의 모양(지시문 기준 글). */
const shown = (word: string) => (word === "vessel" ? "cup_N" : word === "food" ? "food_N" : word === "furniture" || word === "room" ? `<${word}>` : word);

/** 지시문에 넣는 기준 글: 판단 글의 어떤 줄이 생기거나 없어지는가. */
export function triggerRule(d: TriggerDef): string {
  if (d.kind === "relation") return `{${shown(d.subject)}}{${d.relation}}{${shown(d.object)}} ${d.change === "start" ? "starts" : "ends"}`;
  const from = d.from ? `{${shown(d.cls)}}{${shown(d.from)}} ends and ` : "";
  return `${from}{${shown(d.cls)}}{${shown(d.to)}} starts`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 판단 글에 그 줄의 start·end 사건 줄(「HH:MM:SS start {…}{…}」)이 있는가. 속성 줄은 뒤에 방 칸이 붙을 수 있다({cup_2}{empty}{kitchen}). */
const hasEvent = (text: string, change: "start" | "end", line: string, more: boolean) =>
  new RegExp(`^\\d{2}:\\d{2}:\\d{2} ${change} ${escape(line)}${more ? "(\\{[^{}]*\\})?" : ""}$`, "m").test(text);

const str = (x: unknown): x is string => typeof x === "string" && x.length > 0;

/** 근거가 정의와 맞고 판단 글에 그 변화가 적혀 있으면 null, 아니면 버리는 까닭. */
export function evidenceProblem(d: TriggerDef, evidence: unknown, text: string): string | null {
  const e = (evidence && typeof evidence === "object" ? evidence : {}) as Record<string, unknown>;
  const shape = JSON.stringify(evidence ?? null);
  if (d.kind === "relation") {
    if (!str(e.subject) || !str(e.relation) || !str(e.object) || (e.change !== "start" && e.change !== "end")) return `«${d.name}»의 근거가 관계 꼴이 아니다: ${shape}`;
    if (!entityFits(e.subject, d.subject) || e.relation !== d.relation || !entityFits(e.object, d.object) || e.change !== d.change)
      return `«${d.name}»의 근거가 정의(${triggerRule(d)})와 다르다: ${shape}`;
    const line = `{${e.subject}}{${e.relation}}{${e.object}}`;
    return hasEvent(text, e.change, line, false) ? null : `판단 글에 «${e.change} ${line}» 줄이 없는데 고른 «${d.name}»`;
  }
  if (!str(e.class) || !str(e.attribute) || !str(e.to) || (e.from !== undefined && !str(e.from))) return `«${d.name}»의 근거가 속성 꼴이 아니다: ${shape}`;
  const from = e.from as string | undefined;
  if (!entityFits(e.class, d.cls) || e.attribute !== d.attribute || !valueFits(e.to, d.to) || (d.from && (!from || !valueFits(from, d.from))) || from === e.to)
    return `«${d.name}»의 근거가 정의(${triggerRule(d)})와 다르다: ${shape}`;
  const to = `{${e.class}}{${e.to}}`;
  if (!hasEvent(text, "start", to, true)) return `판단 글에 «start ${to}» 줄이 없는데 고른 «${d.name}»`;
  const was = from && `{${e.class}}{${from}}`;
  return !was || hasEvent(text, "end", was, true) ? null : `판단 글에 «end ${was}» 줄이 없는데 고른 «${d.name}»`;
}

/** 가전 Trigger(「tv on」)의 근거: 가전 신호 상태의 바뀜. 가전 Trigger가 아니면 null. */
export function applianceEvidence(trigger: string): Evidence | null {
  const m = /^(\w+) (on|off|opened|closed)$/.exec(trigger);
  return m ? { class: m[1]!, attribute: "signal", to: m[2]! } : null;
}
