// 밤 자기반성 화면(사용자 FSM 판본 바뀜) 그림 자료: 저장된 FSM 판본과 촬영 기록에서 화면 한 장(밤 하나)을 만든다.
// 그리는 전이는 시연 기대 FSM이고, 그 판본 FSM에 실제로 있을 때만 그린다.
// 바뀜 표시는 전날 판본과 견준다: 오늘 판본에만 있으면 new(빨강), 어제 판본에만 있으면 gone(어제 그림에서 빨간 점선).
// 기록 칸은 정답 표(같은 문서 4절)의 사건을 그 촬영 기록에서 차례로 찾아 시각을 붙인다(없으면 그 줄을 뺀다).
// 화면 글은 사용자가 고른 시안을 따른다: Timeout·Start_Timer·Stop_Timer는 슬라이드 이름 그대로.
import { triggerText, USER_FSM_ACTION_NOTATION, userStateText } from "../../../src/brain/userfsm/labels";
import { ACTION_TASKS } from "../../../src/brain/keyword/lists";
import { TV_VACANCY_EMPTY, TV_VACANCY_INTERRUPTED } from "../../../src/shared/userfsm";

/** 저장된 FSM 판본(userfsm_versions 한 줄, src/brain/userfsm/fsm.ts UserFsm과 같은 꼴). */
export interface UserFsm { states: { id: string; timerSec?: number; next: { on: string[]; when?: string[]; action?: string; to: string }[] }[] }
export interface FsmVersion { version: number; day: number; fsm: UserFsm }
/** 촬영 한 편의 기록(record-userfsm-take.mts evidence.json에서 쓰는 칸만). 시각은 원본 영상 시각(ms). */
export interface TakeRecord {
  take: number;
  judgments: { trigger: string; video_ms: number; happened: { kind: string; action?: string }[] }[];
  history: { kind: string; subject: string; text: string; video_ms: number; data?: Record<string, unknown> }[];
}
export interface SessionRecord { versions: FsmVersion[]; takes: TakeRecord[] }

export type EdgeKind = "straight" | "top" | "back" | "loopTop" | "loopLeft" | "loopRight" | "loopLowerLeft" | "loopBottom" | "rise";
export type Mark = "new" | "gone";
export interface ViewEdge { from: string; to: string; kind: EdgeKind; label: string[]; mark?: Mark }
export interface ViewFsm { version: number; states: string[]; edges: ViewEdge[]; timers?: Record<string, string> }
export interface ViewGroup { take: string; rows: [string, string][] }
export interface NightView { title: string; sub: string; before: ViewFsm & { head: string }; after: ViewFsm & { head: string }; day: string; events: ViewGroup[] }

export const NIGHT_WORDS = {
  title: "밤 자기반성",
  subject: "사용자 FSM",
  /** 판본 바뀜 표기(V0 → V1). */
  versions: (from: number, to: number) => `V${from} → V${to}`,
  head: (today: boolean, v: number) => `${today ? "오늘" : "어제"} FSM · V${v}`,
  empty: "상태 없음",
  day: (n: number) => `${n}일 기록`,
  timer: (sec: number) => `타이머 ${sec}초`,
  cancelled: (task: string) => `${task} 취소`,
} as const;

const TV_ON = "watching_tv ongoing", TV_DONE = "watching_tv done", DRINK = "drinking ongoing", DRUNK = "drinking done";

/** 그리는 전이(기대 FSM) 와 자리 꼴. on은 그 화살표 Trigger 가운데 그리는 것(실제 화살표 on이 이것을 모두 가져야 그린다).
 *  notation: 행동을 슬라이드 10번 표기(치우기(컵))로 쓴다. */
interface Shown { from: string; to: string; on: string[]; action?: string; kind: EdgeKind; lines?: 2; notation?: true }
const SHOWN: readonly Shown[] = [
  { from: TV_ON, to: TV_DONE, on: ["left seat(sofa)"], action: "turn off tv", kind: "straight" },
  { from: TV_ON, to: TV_DONE, on: ["left seat(sofa)"], kind: "straight" },
  { from: TV_DONE, to: TV_DONE, on: [TV_VACANCY_EMPTY], action: "Start_Timer", kind: "loopRight", lines: 2 },
  { from: TV_DONE, to: TV_DONE, on: [TV_VACANCY_INTERRUPTED], action: "Stop_Timer", kind: "loopLowerLeft", lines: 2 },
  { from: TV_DONE, to: TV_DONE, on: ["Timeout"], action: "turn off tv", kind: "loopBottom" },
  { from: DRINK, to: DRINK, on: ["left seat(chair)"], action: "Start_Timer", kind: "loopTop" },
  { from: DRINK, to: DRINK, on: ["sat down(chair)", "person appeared"], action: "Stop_Timer", kind: "loopLeft", lines: 2 },
  { from: DRINK, to: DRUNK, on: ["left seat(chair)"], action: "clear cup", kind: "top" },
  { from: DRINK, to: DRUNK, on: ["Timeout"], action: "clear cup", kind: "top" },
  { from: DRINK, to: DRUNK, on: ["put cup in sink"], kind: "straight" },
  { from: DRUNK, to: DRINK, on: ["drinking started", "picked up cup"], kind: "back" },
  // 시청 중 파악(시연 기준 8절): 밤 반성이 V3에 넣는다(src/brain/manual/reflection.ts WATCH_EDGE)
  { from: DRINK, to: TV_ON, on: ["tv on", "sat down(sofa)"], action: "clear cup", kind: "rise", notation: true },
];

/** 화면 이름: Timeout은 슬라이드 이름 그대로(시안), 그 밖은 사용자 FSM 공용 표. */
const triggerName = (t: string) => (t === "Timeout" ? t : triggerText(t));
const actionName = (a: string) => (Object.hasOwn(ACTION_TASKS, a) ? ACTION_TASKS[a as keyof typeof ACTION_TASKS] : a);

function labelOf(s: Shown): string[] {
  const on = s.on.map(triggerName).join(" · ");
  if (!s.action) return [on];
  if (s.notation) return [`${on} / ${USER_FSM_ACTION_NOTATION[s.action] ?? actionName(s.action)}`];
  return s.lines === 2 ? [on, `/ ${actionName(s.action)}`] : [`${on} / ${actionName(s.action)}`];
}

const has = (fsm: UserFsm, s: Shown) =>
  fsm.states.some((st) => st.id === s.from && st.next.some((e) => e.to === s.to && (e.action ?? undefined) === s.action && s.on.every((t) => e.on.includes(t))));

function viewOf(v: FsmVersion | null, other: FsmVersion | null, mark: Mark): ViewFsm {
  const fsm = v?.fsm ?? { states: [] };
  const edges = SHOWN.filter((s) => has(fsm, s)).map((s): ViewEdge => {
    const changed = !other || !has(other.fsm, s);
    return { from: userStateText(s.from), to: userStateText(s.to), kind: s.kind, label: labelOf(s), ...(changed ? { mark } : {}) };
  });
  const timers = fsm.states.flatMap(st => st.timerSec === undefined ? [] : [[userStateText(st.id), NIGHT_WORDS.timer(st.timerSec)]]);
  return {
    version: v?.version ?? 0,
    states: fsm.states.map((st) => userStateText(st.id)),
    edges,
    ...(timers.length ? { timers: Object.fromEntries(timers) } : {}),
  };
}

/** 기록 칸 사건: Trigger(그 행동과 함께), 가전 전원, 실행 취소. */
type Event = { trigger: string; action?: string } | { device: "on" | "off" } | { cancelled: string };
interface Take { take: number; name: string; events: Event[] }
/** 밤마다 기록 칸에 보이는 촬영(정답 표의 학습 촬영: 자기반성 영상·학습 재료)과 사건. */
const NIGHTS: Record<number, Take[]> = {
  1: [{ take: 1, name: "01 TV 직접 끄기", events: [{ device: "on" }, { device: "off" }, { trigger: "left seat(sofa)" }] }],
  2: [{ take: 3, name: "03 컵 직접 정리", events: [{ trigger: "drinking started" }, { trigger: "left seat(chair)" }, { trigger: "picked up cup" }, { trigger: "put cup in sink" }] }],
  3: [
    { take: 5, name: "05 이른 컵 정리", events: [{ trigger: "left seat(chair)", action: "clear cup" }] },
    { take: 6, name: "06 빈 식탁에 복귀", events: [{ trigger: "person appeared" }, { trigger: "drinking started" }] },
    { take: 7, name: "07 같은 컵 재사용", events: [{ trigger: "left seat(chair)", action: "clear cup" }, { trigger: "person appeared" }, { cancelled: "clear cup" }, { trigger: "drinking started" }] },
  ],
};

/** 영상 시각(ms) → 「0:37」, 「1:08」. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 촬영 기록에서 사건을 차례대로 찾는다(앞 사건 시각 뒤에서). */
function rowsOf(t: TakeRecord, events: readonly Event[]): [string, string][] {
  const rows: [string, string][] = [];
  let after = -Infinity;
  for (const e of events) {
    let hit: { at: number; text: string } | undefined;
    if ("trigger" in e) {
      const j = t.judgments.find((j) => j.video_ms > after && j.trigger === e.trigger && (!e.action || j.happened.some((h) => h.kind === "action" && h.action === e.action)));
      if (j) hit = { at: j.video_ms, text: triggerName(e.trigger) + (e.action ? ` / ${actionName(e.action)}` : "") };
    } else if ("device" in e) {
      const h = t.history.find((h) => h.kind === "device" && h.video_ms > after && h.data?.attr === "power" && h.data?.to === e.device);
      if (h) hit = { at: h.video_ms, text: triggerText(`tv ${e.device}`) };
    } else {
      const task = actionName(e.cancelled);
      const plans = new Set(t.history.filter((h) => h.kind === "decision" && h.text === task).map((h) => `plan:${h.subject}`));
      const h = t.history.find((h) => h.kind === "plan" && h.video_ms > after && plans.has(h.subject) && h.data?.status === "cancelled");
      if (h) hit = { at: h.video_ms, text: NIGHT_WORDS.cancelled(task) };
    }
    if (hit) { rows.push([clockText(hit.at), hit.text]); after = hit.at; }
  }
  return rows;
}

/** 밤 n(1부터): V(n-1) → Vn. 그 판본이 없으면 null. */
export function nightView(record: SessionRecord, night: number): NightView | null {
  const after = record.versions.find((v) => v.version === night) ?? null;
  if (!after) return null;
  const before = record.versions.find((v) => v.version === night - 1) ?? null;
  const events = (NIGHTS[after.day] ?? []).flatMap((t) => {
    const take = record.takes.find((r) => r.take === t.take);
    return take ? [{ take: t.name, rows: rowsOf(take, t.events) }] : [];
  });
  return {
    title: NIGHT_WORDS.title,
    sub: `${NIGHT_WORDS.subject} · ${NIGHT_WORDS.versions(night - 1, night)}`,
    before: { ...viewOf(before, after, "gone"), head: NIGHT_WORDS.head(false, night - 1) },
    after: { ...viewOf(after, before, "new"), head: NIGHT_WORDS.head(true, night) },
    day: NIGHT_WORDS.day(after.day),
    events,
  };
}
