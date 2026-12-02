// Trigger = 온톨로지 요소 하나의 변화(슬라이드 v7, 2026-12-03 사용자 결정): 관계의 시작·끝, 또는 속성 값의 바뀜. 자기반성은 Trigger를 바꾸지 않는다.
// 온톨로지는 src/world/vocab.ts B 장면그래프다: 관계 일곱(RELATIONS), 속성 셋(ATTRIBUTES: 장소·내용물·비전 상태).
// 판단 AI(src/brain/userfsm/pick.ts)는 Trigger와 함께 근거(evidence)를 내고, 근거가 정의와 맞고 그 변화를 적은 판단 글 줄(src/brain/keyword/text.ts)이 있어야 받는다.
// 자리 Trigger(앉음·자리 떠남)는 대상 가구·가전 클래스마다 값이 하나다: 「sat down(chair)」, 「left seat(sofa)」(2026-12-03 사용자 결정). FSM 화살표도 이 값으로 건다.
// 안전망(plans/2026-12-03-demo-expectations.md 2절): 판단 글의 새 start·end 줄이 정의와 딱 맞으면 코드가 그 Trigger를 낸다(cameraChanges, pick.ts).
// 말 Trigger·가전 Trigger는 온톨로지 변화가 아니라 따로 둔다(src/brain/keyword/lists.ts). 가전 Trigger의 근거는 신호 상태의 바뀜이다.
import { ATTRIBUTE_VALUES, CLASSES, DRINKWARE, FOOD, RELATIONS, STATES, type AttributeKey, type RelationKey, type StateKey } from "../../world/vocab.js";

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

/** 사람이 앉는 가구·가전 클래스와 한국어 이름: 판단 글의 sitting_on 대상(사람 자세 관계 sitting_on.chair → chair, 「의자에 앉음」 → 의자). */
const SEATS: readonly (readonly [string, string])[] = keys.filter((k) => k.startsWith("sitting_on."))
  .map((k) => [k.slice("sitting_on.".length), STATES[k].label.replace(/에 앉음$/, "")] as const);

/** 정의 칸에 쓰는 무리 낱말: 그 무리의 낱말 어느 것이나 맞는다. 마실 그릇(vessel)은 컵·병·캔, 먹을 것(food)은 음식과 그릇이다. */
const ENTITY_GROUPS: Readonly<Record<string, readonly string[]>> = {
  vessel: [...DRINKWARE, "beer_can"],
  food: [...FOOD, "bowl"],
};
/** 속성 값 무리: room은 안 보임·모름이 아닌 장소 값(방)이다. */
const VALUE_GROUPS: Readonly<Record<string, (v: string) => boolean>> = { room: (v) => v !== NOT_VISIBLE && v !== UNKNOWN };

const KNOWN = [...new Set([PERSON, ...Object.keys(CLASSES), ...FURNITURE_WORDS])].sort((a, b) => b.length - a.length);
/** 판단 글 낱말의 종류: cup_2 → cup, beer_can_1 → beer_can, tv_living → tv, sink → sink. */
export const classOf = (token: string): string => KNOWN.find((k) => token === k || token.startsWith(`${k}_`)) ?? token;
const entityFits = (token: string, word: string) => (ENTITY_GROUPS[word] ?? [word]).includes(classOf(token));
const valueFits = (value: string, word: string) => (VALUE_GROUPS[word] ? VALUE_GROUPS[word](value) : value === word);

/** 자리 Trigger: 앉는 가구·가전 클래스마다 하나. */
const perSeat = (name: string, label: string, change: "start" | "end"): TriggerDef[] =>
  SEATS.map(([cls, ko]) => ({ name: `${name}(${cls})`, label: `${label}(${ko})`, kind: "relation", subject: PERSON, relation: "sitting_on", object: cls, change }));

/** 카메라 Trigger 정의. 처음 일곱 줄은 슬라이드 표 그대로다(자리 떠남·앉음은 대상 클래스를 붙인다). label은 화면에 보이는 한국어 이름이다.
 *  차례는 같은 시각에 여럿 맞을 때 LLM이 못 고르면 먼저 내는 차례다. */
export const TRIGGER_DEFS: readonly TriggerDef[] = [
  ...perSeat("left seat", "자리 떠남", "end"),
  { name: "person disappeared", label: "사람 사라짐", kind: "attribute", cls: PERSON, attribute: "place", to: NOT_VISIBLE },
  { name: "person appeared", label: "사람 나타남", kind: "attribute", cls: PERSON, attribute: "place", from: NOT_VISIBLE, to: "room" },
  ...perSeat("sat down", "앉음", "start"),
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
const shown = (word: string) => (word === "vessel" ? "cup_N" : word === "food" ? "food_N" : word === "room" ? `<${word}>` : word);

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

/** 판단 글의 start·end 사건 줄 하나: 「HH:MM:SS start {…}{…}」. */
interface EventLine { line: string; sec: number; change: "start" | "end"; cols: string[] }
const EVENT_LINE = /^(\d{2}):(\d{2}):(\d{2}) (start|end) ((?:\{[^{}]*\})+)$/;
const eventOf = (line: string): EventLine | null => {
  const m = EVENT_LINE.exec(line.trim());
  return m ? { line: line.trim(), sec: +m[1]! * 3600 + +m[2]! * 60 + +m[3]!, change: m[4] as "start" | "end", cols: [...m[5]!.matchAll(/\{([^{}]*)\}/g)].map((x) => x[1]!) } : null;
};
const isRelation = (e: EventLine) => e.cols.length === 3 && Object.hasOwn(RELATIONS, e.cols[1]!);
/** 속성 줄 값의 속성: 내용물·비전 상태 값이 아니면 장소(방 또는 not_visible)다. */
const attributeOf = (value: string): AttributeKey => {
  const a = (ATTRIBUTE_VALUES as Record<string, { attribute: AttributeKey } | undefined>)[value]?.attribute;
  return a ?? "place";
};

/** 코드가 찾은 변화 하나: 맞는 정의, 근거, 그 변화를 적은 줄들. */
export interface CameraChange { def: TriggerDef; evidence: Evidence; lines: string[]; sec: number }

function changeOf(d: TriggerDef, e: EventLine, all: EventLine[]): CameraChange | null {
  const [a, b, c] = e.cols as [string, string, string | undefined];
  if (d.kind === "relation") {
    if (!isRelation(e) || b !== d.relation || e.change !== d.change || !entityFits(a, d.subject) || !entityFits(c!, d.object)) return null;
    return { def: d, evidence: { subject: a, relation: b, object: c!, change: e.change }, lines: [e.line], sec: e.sec };
  }
  if (isRelation(e) || e.cols.length < 2 || e.change !== "start" || !entityFits(a, d.cls) || attributeOf(b) !== d.attribute || !valueFits(b, d.to)) return null;
  // 앞 값: 같은 주어·같은 속성의 end 줄 가운데 시각이 가장 가까운 것
  const was = all.filter((x) => x.change === "end" && !isRelation(x) && x.cols[0] === a && x.cols.length >= 2 && attributeOf(x.cols[1]!) === d.attribute && x.cols[1] !== b)
    .sort((x, y) => Math.abs(x.sec - e.sec) - Math.abs(y.sec - e.sec))[0];
  if (d.from && (!was || !valueFits(was.cols[1]!, d.from))) return null;
  return { def: d, evidence: { class: a, attribute: d.attribute, ...(was ? { from: was.cols[1]! } : {}), to: b }, lines: was ? [was.line, e.line] : [e.line], sec: e.sec };
}

/** fresh 줄(직전 판단 뒤에 새로 들어온 줄)에서 Trigger 정의와 딱 맞는 변화들. 이른 시각부터, 같은 시각이면 정의 차례다.
 *  text는 판단 글 전체다(속성의 앞 값 end 줄을 찾고, 근거 검사를 한 번 더 한다). */
export function cameraChanges(fresh: readonly string[], text: string): CameraChange[] {
  const all = text.split(/\r?\n/).map(eventOf).filter((x): x is EventLine => x !== null);
  const out: CameraChange[] = [];
  for (const e of fresh.map(eventOf)) {
    if (!e) continue;
    for (const d of TRIGGER_DEFS) {
      const c = changeOf(d, e, all);
      if (c && evidenceProblem(d, c.evidence, text) === null) out.push(c);
    }
  }
  return out.sort((x, y) => x.sec - y.sec || TRIGGER_DEFS.indexOf(x.def) - TRIGGER_DEFS.indexOf(y.def));
}

/** 근거 둘이 같은 변화인가(속성의 앞 값은 보지 않는다). */
export function sameChange(a: Evidence, b: unknown): boolean {
  const o = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  return "relation" in a
    ? o.subject === a.subject && o.relation === a.relation && o.object === a.object && o.change === a.change
    : o.class === a.class && o.attribute === a.attribute && o.to === a.to;
}
