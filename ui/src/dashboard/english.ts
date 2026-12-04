// 대시보드 오른쪽 열(System Monitor) 영어 표시(사용자 12-03 「원래 영어면 그냥 원래대로 영어로 출력해버려」): 현재 판단 카드 밖의 글은 코드 원래 이름이다.
// 기록에 한국어로 저장된 글(Agent Trace 줄)은 그 글을 만든 같은 표를 거꾸로 읽어 원래 이름을 찾는다. 영어 원본이 없는 고정 글은 EN의 짧은 영어 낱말이다.
// 표에 없는 글은 받은 그대로 둔다.
import type { TraceEvent, TraceRow } from "../../../src/contract/trace";
import { TRACE_TEXT } from "../../../src/act/labels";
import { KINDS } from "../../../src/devices/kinds";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { TRIGGER_DEFS } from "../../../src/brain/keyword/triggers";
import {
  evidenceParts, storedAttributeLine, USER_FSM_CANCEL_ROW, USER_FSM_PLAN_ROW, USER_FSM_STATE_TEXT, USER_FSM_TRACE_OLD, USER_FSM_TRACE_ROWS,
  USER_FSM_TRACE_TEXT, USER_FSM_TRIGGER_TEXT,
} from "../../../src/brain/userfsm/labels";
import { TRACE_LABELS, TRACE_OUTPUT, TRACE_PENDING } from "../../../src/record/trace-labels";
import { ATTRIBUTE_VALUES, ATTRIBUTES, CLASSES, DEVICE_STATES, FURNITURE, GRAPH_ACTOR, graphRelationWord, RELATIONS, ROOMS } from "../../../src/world/vocab";

/** 영어 원본이 없는 고정 글의 화면 낱말. */
export const EN = {
  person: "User state", robot: "Robot state", sceneGraph: "Scene graph", changed: "changed", noScene: "no scene", trigger: "Trigger",
  noTrace: "no trace", timer: (sec: number) => `timer ${sec}s`, seconds: (sec: string) => `${sec}s`,
  /** Agent Trace 사용자 FSM 흐름 줄 이름. */
  rows: {
    [USER_FSM_TRACE_ROWS.trigger]: "Trigger", [USER_FSM_TRACE_ROWS.move]: "User FSM", [USER_FSM_PLAN_ROW.name]: "Plan ready", [USER_FSM_CANCEL_ROW.name]: "Cancel",
  } as Readonly<Record<string, string>>,
  ready: "ready", cancelRest: "rest cancelled", appliance: "appliance", timerTrigger: "timer", pending: "pending",
  /** Agent Trace 줄의 기본 입력(src/record/trace-labels.ts TRACE_LABELS 셋째 칸): 사건마다. */
  inputs: {
    goal: "habit · target", action: "home state · actions", wait: "home state · actions", replan: "changed condition",
    vlm: "camera frame", closer_vlm: "close frame", observer: "unknown condition", planner: "chosen action · home state", dialog: "user request",
    closer: "target object", top: "target cup", check: "target object", device_tool: "device command",
    move: "destination", pick: "target object", place: "object · place", work: "current step", activity_result: "help attempt",
    person_left: "user watch", person_changed: "user watch", object_changed: "target watch", device: "device check", guard: "pre-check",
    remote_sent: "remote button", remote_pressed: "remote receive", viewer_left: "tv area", seat_empty: "camera frame", tv_on_seen: "tv power",
    tv_off_run: "device command", watch_end: "tv area", person_moved: "user watch", activity_changed: "user watch",
    trigger: "judgment text", fsm_move: "User FSM",
  } satisfies Record<TraceEvent, string>,
} as const;

const invert = (table: Readonly<Record<string, string>>) => new Map(Object.entries(table).map(([key, text]) => [text, key]));
const labelsOf = (table: Readonly<Record<string, { label: string }>>) => Object.fromEntries(Object.entries(table).map(([key, e]) => [key, e.label]));

const STATE = invert(USER_FSM_STATE_TEXT);
const TRIGGER = new Map([...invert(USER_FSM_TRIGGER_TEXT), ...TRIGGER_DEFS.map(d => [d.label, d.name] as const).reverse()]);
const ACTION = invert(ACTION_TASKS);
const NAME = new Map([...Object.entries(TRACE_LABELS).map(([event, [, name]]) => [name, event] as const), ...Object.entries(USER_FSM_TRACE_OLD).map(([old]) => [old, "User FSM"] as const),
  ...Object.entries(EN.rows)]);
/** 기본 입력 글 → 영어(같은 글은 같은 영어다). */
const INPUT = new Map(Object.entries(TRACE_LABELS).map(([event, [, , input]]) => [input, EN.inputs[event as TraceEvent]] as const));
/** 가전 상태 글(켜짐·꺼짐·작동 중, 종류별 글 포함) → 상태 키. 같은 글이면 먼저 나온 키다. */
const DEVICE = new Map<string, string>([...Object.values(KINDS).flatMap(k => Object.entries(k.stateText ?? {}).flatMap(([key, t]) => t?.label ? [[t.label, key] as const] : [])),
  ...Object.entries(DEVICE_STATES).map(([key, s]) => [s.label, key] as const)].reverse());
const OUTPUT = new Map<string, string>([...invert(TRACE_OUTPUT), ...Object.values(TRACE_PENDING).map(text => [text, EN.pending] as const), [USER_FSM_PLAN_ROW.ready, EN.ready], [USER_FSM_CANCEL_ROW.output, EN.cancelRest],
  [USER_FSM_TRACE_TEXT.timerStop, "Stop_Timer"], [USER_FSM_TRACE_TEXT.timer, "Start_Timer"], ["타이머 시작", "Start_Timer"],
  ...Object.entries(TRACE_TEXT.done).map(([task, text]) => [text, `${ACTION.get(task) ?? task} done`] as const),
  ...Object.entries(TRACE_TEXT.start).map(([task, text]) => [text, `${ACTION.get(task) ?? task} start`] as const)]);
/** 노드 화면 이름(사람·컵·식탁…) → 낱말. 같은 이름이면 앉는 자리 낱말(소파 → sofa, 근거의 자세 대상 낱말) → 가구 표 → 물건 표 차례다. */
const SEATS = Object.values(FURNITURE).flatMap(f => "person" in f ? [[f.label, f.person.replace(/^on_/, "")] as const] : []);
const NODE = new Map<string, string>([...Object.entries(KINDS).map(([key, k]) => [k.label, key] as const),
  ...[...Object.entries(labelsOf(FURNITURE)), ...Object.entries(labelsOf(CLASSES))].reverse().map(([key, label]) => [label, key] as const),
  ...SEATS, [GRAPH_ACTOR.label, GRAPH_ACTOR.id], ["사람", "person"]]);
const RELATION = new Map([...Object.keys(RELATIONS), ...Object.keys(ATTRIBUTE_VALUES)].map(key => [graphRelationWord(key), key] as const));
const ATTRIBUTE = invert(labelsOf(ATTRIBUTES));
const ROOM = invert(labelsOf(ROOMS));
const CHANGE: Readonly<Record<string, string>> = { 시작: "start", 끝: "end" };

/** 번호 없이 오는 낱말: 판단 근거의 사람(person)·폰을 든 사람, 가구(chair·sofa·dining_table). 저장 글의 「1」은 번호 없는 낱말에 붙인 것(nodeWord)이다. */
const PERSON: keyof typeof CLASSES = "person";
const UNNUMBERED: ReadonlySet<string> = new Set([PERSON, GRAPH_ACTOR.id, ...Object.keys(FURNITURE), ...SEATS.map(([, w]) => w)]);
/** 「사람1」 → 「person」, 「컵 2」 → 「cup_2」, 「의자1」 → 「chair」(판단 근거의 원래 낱말). 모르는 글은 그대로. */
export function nodeKey(text: string): string {
  const [, name, number] = /^(.+?)\s?(\d+)?$/.exec(text) ?? [];
  const key = name !== undefined ? NODE.get(name) : undefined;
  if (!key) return text;
  return number && !(UNNUMBERED.has(key) && number === "1") ? `${key}_${number}` : key;
}
/** 속성 값 글 → 낱말: 그 속성의 값 표(안 보임 → not_visible·contents_unknown·vision_unknown), 장소면 방 표도. */
function valueKey(attribute: string | undefined, text: string): string {
  const value = Object.entries(ATTRIBUTE_VALUES).find(([, v]) => v.label === text && (!attribute || v.attribute === attribute))?.[0];
  return value ?? (attribute === "place" ? ROOM.get(text) : undefined) ?? NODE.get(text) ?? text;
}

/** 근거 글(관계 「사람1 입에 대고 있다 컵1 시작」 → 칩 낱말, 속성 「사람1.장소 → 거실」 → 「person_1.place → living_room」). 근거 꼴이 아니면 null. */
export function evidenceEnglish(line: string): { parts: { subject: string; relation: string; object: string; change: string } } | { text: string } | null {
  const parts = evidenceParts(line);
  if (parts) return { parts: { subject: nodeKey(parts.subject), relation: RELATION.get(parts.relation) ?? parts.relation, object: nodeKey(parts.object), change: CHANGE[parts.change] ?? parts.change } };
  const attribute = /^(.+)\.(.+) → (.+)$/.exec(storedAttributeLine(line) ?? line);
  if (attribute) {
    const [, node, label, value] = attribute;
    const key = ATTRIBUTE.get(label!);
    return { text: `${nodeKey(node!)}.${key ?? label} → ${valueKey(key, value!)}` };
  }
  if (line === USER_FSM_TRACE_TEXT.appliance) return { text: EN.appliance };
  if (line === USER_FSM_TRACE_TEXT.timer) return { text: EN.timerTrigger };
  return null;
}

/** 출력·입력 낱말 하나: 상태·Trigger·행동·출력 키·노드, 「N초」 → 「Ns」, 「같은 컵」·「아무도 안 듦」 → 검사 항목 키. */
function piece(text: string): string {
  const known = STATE.get(text) ?? TRIGGER.get(text) ?? ACTION.get(text) ?? OUTPUT.get(text) ?? DEVICE.get(text);
  if (known) return known;
  const sec = /^(\d+(?:\.\d+)?)초$/.exec(text)?.[1];
  if (sec) return EN.seconds(sec);
  const item = text.split(" ").at(-1)!;
  const check = (Object.entries(TRACE_TEXT.check) as [string, (item: string) => string][]).find(([, say]) => say(item) === text);
  if (check) return check[0];
  const first = /^첫 명령 (\S+)초$/.exec(text)?.[1];
  if (first) return `first command ${EN.seconds(first)}`;
  const node = nodeKey(text);
  if (node !== text) return node;
  // 「거실·복도 식탁」(방 이름 + 가구): 가구 낱말
  const furniture = NODE.get(text.split(" ").at(-1)!);
  return furniture ?? text;
}
const pieces = (text: string) => text.split(" · ").map(piece).join(" · ");

/** Agent Trace 줄의 영어 글: 이름은 사건 키(사용자 FSM 흐름 줄은 EN.rows), 입력은 근거 칩·기본 입력(EN.inputs)·낱말, 출력은 출력 키·상태·Trigger 이름. */
export function traceEnglish(row: Pick<TraceRow, "name" | "input" | "output">): { name: string; input: ReturnType<typeof evidenceEnglish> | { text: string }; output: string } {
  const name = NAME.get(row.name) ?? pieces(row.name);
  const evidence = row.input ? evidenceEnglish(row.input) : null;
  return { name, input: evidence ?? { text: row.input ? INPUT.get(row.input) ?? pieces(row.input) : "" }, output: row.output ? pieces(row.output) : "" };
}
