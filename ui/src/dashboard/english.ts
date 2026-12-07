// 대시보드 오른쪽 열(System Monitor) 영어 표시: 현재 판단 카드 밖의 글은 코드 원래 이름이다.
// 기록에 한국어로 저장된 글(Agent Trace 줄)은 그 글을 만든 같은 표를 거꾸로 읽어 원래 이름을 찾는다. 영어 원본이 없는 고정 글은 EN의 짧은 영어 낱말이다.
// 표에 없는 글은 받은 그대로 둔다.
import type { TraceEvent, TraceRow } from "../../../src/contract/trace";
import { TV_VACANCY_TIMER } from "../../../src/shared/userfsm";
import type { SceneAttribute } from "./scene-graph";
import type { SessionTraceRow } from "./session-trace";
import { traceEvent, traceName } from "./trace-names";
import { TRACE_TEXT } from "../../../src/act/labels";
import { QUESTION_CHOICES } from "../../../src/act/prompts";
import { KINDS } from "../../../src/devices/kinds";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { TRIGGER_DEFS } from "../../../src/brain/keyword/triggers";
import {
  evidenceParts, storedAttributeLine, USER_FSM_CANCEL_ROW, USER_FSM_PLAN_ROW, USER_FSM_STATE_TEXT,
  USER_FSM_TRACE_TEXT, USER_FSM_TRIGGER_TEXT,
} from "../../../src/brain/userfsm/labels";
import { TRACE_LABELS, TRACE_OUTPUT, TRACE_PENDING } from "../../../src/record/trace-labels";
import { ATTRIBUTE_VALUES, ATTRIBUTES, CLASSES, DEVICE_STATES, FURNITURE, GRAPH_ACTOR, graphRelationWord, RELATIONS, ROOMS } from "../../../src/world/vocab";
import { ACTIVITY_SHORT } from "../../../src/world/labels";

/** 영어 원본이 없는 고정 글의 화면 낱말. */
export const EN = {
  person: "User state", robot: "Robot state", sceneGraph: "Scene graph", changed: "changed", noScene: "no scene", trigger: "Trigger",
  noVisibleRelations: "no visible relations", noTrace: "no trace", seconds: (sec: string | number) => `${sec}s`,
  ready: "ready", cancelRest: "rest cancelled", appliance: "appliance", timerTrigger: "timer", startTimer: "Start_Timer", stopTimer: "Stop_Timer", pending: "pending",
  /** Agent Trace 줄의 기본 입력(src/record/trace-labels.ts TRACE_LABELS 셋째 칸): 사건마다. */
  inputs: {
    goal: "habit · target", action: "home state · actions", wait: "home state · actions", replan: "changed condition",
    vlm: "camera frame", closer_vlm: "close frame", observer: "unknown condition", planner: "chosen action · home state", dialog: "user request",
    closer: "target object", top: "target cup", check: "target object", device_tool: "device command",
    move: "destination", pick: "target object", place: "object · place", work: "current step", activity_result: "help attempt",
    person_left: "user watch", person_changed: "user watch", object_changed: "target watch", device: "device check", guard: "pre-check",
    remote_sent: "remote button", remote_pressed: "remote receive", viewer_left: "tv area", seat_empty: "camera frame", tv_on_seen: "tv power",
    tv_off_run: "device command", tv_evidence: "camera", watch_end: "tv area", person_moved: "user watch", activity_changed: "user watch",
    trigger: "judgment text", fsm_move: "User FSM", heard: "speech",
  } satisfies Record<TraceEvent, string>,
} as const;

const invert = (table: Readonly<Record<string, string>>) => new Map(Object.entries(table).map(([key, text]) => [text, key]));
const labelsOf = (table: Readonly<Record<string, { label: string }>>) => Object.fromEntries(Object.entries(table).map(([key, e]) => [key, e.label]));

const STATE = invert(USER_FSM_STATE_TEXT);
const TRIGGER = new Map([...invert(USER_FSM_TRIGGER_TEXT), ...TRIGGER_DEFS.map(d => [d.label, d.name] as const).reverse()]);
const ACTION = invert(ACTION_TASKS);
const SELECTED_TASK = new Map(Object.entries(TRACE_TEXT.start).map(([task, text]) => [text, ACTION.get(task) ?? task]));
/** 기본 입력 글 → 영어(같은 글은 같은 영어다). */
const INPUT = new Map(Object.entries(TRACE_LABELS).map(([event, [, , input]]) => [input, EN.inputs[event as TraceEvent]] as const));
/** 가전 상태 글(켜짐·꺼짐·작동 중, 종류별 글 포함) → 상태 키. 같은 글이면 먼저 나온 키다. */
const DEVICE = new Map<string, string>([...Object.values(KINDS).flatMap(k => Object.entries(k.stateText ?? {}).flatMap(([key, t]) => t?.label ? [[t.label, key] as const] : [])),
  ...Object.entries(DEVICE_STATES).map(([key, s]) => [s.label, key] as const)].reverse());
const OUTPUT = new Map<string, string>([...invert(TRACE_OUTPUT), ...Object.values(TRACE_PENDING).map(text => [text, EN.pending] as const), [USER_FSM_PLAN_ROW.ready, EN.ready], [USER_FSM_CANCEL_ROW.output, EN.cancelRest],
  [USER_FSM_TRACE_TEXT.timerStop, EN.stopTimer], [USER_FSM_TRACE_TEXT.timer, EN.startTimer], ["타이머 시작", EN.startTimer],
  ["타이머 일시 정지", "Pause_Timer"], ["타이머 재개", "Resume_Timer"], ["타이머 만료 보류", "Defer_Timer"],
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

type TraceEvidence = { parts: { subject: string; relation: string; object: string; change: string } } | { attribute: SceneAttribute };
type TraceTokenKind = "entity" | "trigger" | "state" | "action" | "duration" | "signal" | "argument" | "literal";
type TraceToken = { kind: TraceTokenKind; value: string };
export type TraceInput = TraceEvidence | { tokens: TraceToken[] };

export function evidenceEnglish(line: string): TraceEvidence | null {
  const parts = evidenceParts(line);
  if (parts) return { parts: { subject: nodeKey(parts.subject), relation: RELATION.get(parts.relation) ?? parts.relation, object: nodeKey(parts.object), change: CHANGE[parts.change] ?? parts.change } };
  const relation = /^(\S+) (\S+) (\S+) (start|end)$/.exec(line);
  if (relation && Object.hasOwn(RELATIONS, relation[2]!))
    return { parts: { subject: relation[1]!, relation: relation[2]!, object: relation[3]!, change: relation[4]! } };
  const attribute = /^(.+)\.(.+) → (.+)$/.exec(storedAttributeLine(line) ?? line);
  if (attribute) {
    const [, node, label, value] = attribute;
    const key = ATTRIBUTE.get(label!) ?? (Object.hasOwn(ATTRIBUTES, label!) ? label : undefined);
    if (key) return { attribute: { node: nodeKey(node!), name: key, value: valueKey(key, value!) } };
  }
  return null;
}

const TOKEN = new Map<string, TraceToken>();
const DEVICE_CONTROL = new Map([["끄기", "turn off"], ["켜기", "turn on"]]);
const TIMER_CAUSE: Readonly<Record<string, string>> = {
  "자리 안 보임": "seat not visible", "자리 관찰 재개": "seat visible again", "시청 확인 대기": "waiting for viewing confirmation",
};
const PHONE_INPUT = new Map([
  ["단계 시간 초과", "step timeout"], ["컵에 남은 음료", "leftover drink"],
  ["타이머 대기", "timer wait"], [TRACE_OUTPUT.activity_done, "activity complete"],
  ["사용자 선택", "user choice"], ["사용자 알림", "notification"],
]);
const PHONE_CHOICES = new Map(Object.values(QUESTION_CHOICES).flatMap(choices => choices.map(({ label, id }) => [label, id] as const)));

function phoneChoices(text: string) {
  const choices = text.split(" / ").map(label => PHONE_CHOICES.get(label));
  return choices.every(choice => choice !== undefined) ? choices.join(" / ") : undefined;
}

for (const [kind, words] of [["state", STATE], ["trigger", TRIGGER], ["action", ACTION], ["state", DEVICE], ["argument", OUTPUT]] as const) {
  for (const [label, value] of words) {
    if (!TOKEN.has(label)) TOKEN.set(label, { kind, value });
    if (!TOKEN.has(value)) TOKEN.set(value, { kind, value });
  }
}
const NODES = new Set(NODE.values());

function token(text: string, objectId?: string): TraceToken {
  const known = TOKEN.get(text);
  if (known) return known;
  if (Object.hasOwn(TIMER_CAUSE, text)) return { kind: "signal", value: TIMER_CAUSE[text]! };
  const sec = /^(\d+(?:\.\d+)?)(?:초|s)$/.exec(text)?.[1];
  if (sec) return { kind: "duration", value: EN.seconds(sec) };
  const item = text.split(" ").at(-1)!;
  const check = (Object.entries(TRACE_TEXT.check) as [string, (item: string) => string][]).find(([, say]) => say(item) === text);
  if (check) return { kind: "argument", value: check[0] };
  const first = /^첫 명령 (\S+)초$/.exec(text)?.[1];
  if (first) return { kind: "duration", value: `first command ${EN.seconds(first)}` };
  // 도착지 표기(「거실·복도 식탁」)에서만 방 이름을 떼고 가구 낱말을 읽는다.
  const qualified = /^(\S+) (.+)$/.exec(text);
  const node = qualified && ROOM.has(qualified[1]!.split("·")[0]!) && NODE.has(qualified[2]!)
    ? nodeKey(qualified[2]!) : nodeKey(text);
  if (node === objectId || node !== text || NODES.has(node.replace(/_\d+$/, ""))) {
    return { kind: "entity", value: objectId?.startsWith(node + "_") ? objectId : node };
  }
  return { kind: "literal", value: text };
}
const pieces = (text: string) => text.split(" · ").map(part => token(part).value).join(" · ");

export function traceInput(row: SessionTraceRow): TraceInput | null {
  if (row.kind === "OBSERVATION" && row.state === "done" && row.observation?.subject)
    return { tokens: [{ kind: "entity", value: row.observation.subject }] };
  const activity = traceName(row) === "Timer" ? row.refs.timer_activity : undefined;
  const owner: TraceToken[] = activity ? [{ kind: "argument", value: activity }] : [];
  if (row.fsm === "timer_end" && activity === "watching_tv" && row.refs.object_id)
    return { tokens: [{ kind: "signal", value: TV_VACANCY_TIMER }, ...owner] };
  if (!row.input) return owner.length ? { tokens: owner } : null;
  const evidence = evidenceEnglish(row.input);
  if (evidence) return evidence;
  if (row.input === USER_FSM_TRACE_TEXT.appliance)
    return { tokens: [{ kind: "signal", value: EN.appliance },
      ...(row.refs.object_id ? [{ kind: "entity" as const, value: row.refs.object_id }] : [])] };
  if (row.input === USER_FSM_TRACE_TEXT.timer)
    return { tokens: [{ kind: "signal", value: EN.timerTrigger }, ...owner] };
  if (activity && row.input === ACTIVITY_SHORT[activity]) return { tokens: owner };
  const event = traceEvent(row);
  const description = event && TRACE_LABELS[event]?.[2] === row.input ? EN.inputs[event] : INPUT.get(row.input);
  if (description) return { tokens: [...description.split(" · ").map((value): TraceToken => ({ kind: "argument", value })), ...owner] };
  const separator = row.input === USER_FSM_TRACE_TEXT.viewing ? " + " : " · ";
  const tokens = row.input.split(separator).map((part): TraceToken => {
    const phone = row.step === "ask" ? PHONE_INPUT.get(part) ?? phoneChoices(part) : row.step === "say" ? PHONE_INPUT.get(part) : undefined;
    const value = phone ?? (event === "tv_off_run" ? DEVICE_CONTROL.get(part) : undefined);
    return value ? { kind: "argument", value } : token(part, row.refs.object_id);
  });
  const viewing = row.viewingObservation && evidenceEnglish(row.viewingObservation.input);
  if (viewing && "parts" in viewing) tokens.push(
    { kind: "argument", value: viewing.parts.relation },
    { kind: "entity", value: viewing.parts.object },
    { kind: "signal", value: "tv_watching" },
  );
  if (activity && !tokens.some(({ value }) => value === activity)) tokens.push(...owner);
  return { tokens };
}

export function traceOutput(row: TraceRow) {
  const observation = row.kind === "OBSERVATION" && row.state === "done" ? row.observation : undefined;
  const answer = row.step === "ask" ? phoneChoices(row.output) : undefined;
  if (answer) return answer;
  if (traceName(row) === "Select") return row.output.split(" · ").map(part => SELECTED_TASK.get(part) ?? token(part).value).join(" · ") || row.state;
  return (observation && (observation.state ?? observation.kind)) || pieces(row.output) || row.state;
}

export function traceEnglish(row: SessionTraceRow) {
  return { name: traceName(row), input: traceInput(row), output: traceOutput(row) };
}
