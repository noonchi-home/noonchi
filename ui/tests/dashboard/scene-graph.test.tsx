import { expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen, within } from "@testing-library/react";
import type { ManualDecision, ManualEntry, ManualObservation, ManualSnapshot, ManualState } from "../../../src/contract/manual-learning.ts";
import type { SceneRelation } from "../../../src/contract/observe.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { UserFsmJudgment } from "../../../src/contract/userfsm.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { APPLIANCE_TRIGGERS, SPEECH_TRIGGERS, STATES } from "../../../src/brain/keyword/lists.ts";
import { TRIGGER_DEFS } from "../../../src/brain/keyword/triggers.ts";
import { triggerName, userFsmState, userFsmTrigger, type TriggerLine } from "../../src/dashboard/user-fsm";
import { SCENE_MAX, sceneGraphRows } from "../../src/dashboard/scene-graph";
import { recentSessionTraceRows, TRACE_ROWS } from "../../src/dashboard/session-trace";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";
import { WORDS } from "../../src/dashboard/words";
import { SceneGraphCard } from "../../src/dashboard/SceneGraphCard";
import { ManualSessionPane, type SessionController } from "../../src/dashboard/ManualSessionPane";

// 04 남은 컵 정리 장면 답 꼴(기획서 온톨로지: 관계 일곱·속성, 장소 칸은 방, 근거 사진 시각 offsetMs).
const rel = (line: string): SceneRelation => {
  const [subject, relation, object, place] = line.split(" ") as [string, string, string, string];
  return { subject, relation, object, place };
};
const answers04: Record<number, SceneRelation[]> = {
  28003: ["person_1 sitting_on chair living_room", "person_1 holding bottle_1 living_room",
    "cup_1 placed_on dining_table living_room", "bottle_1 placed_on dining_table living_room"].map(rel),
  29538: ["person_1 sitting_on chair living_room", "person_1 holding cup_1 living_room",
    "cup_1 has_contents none living_room", "bottle_1 placed_on dining_table living_room"].map(rel),
  29972: ["person_1 sitting_on chair living_room", "person_1 holding cup_1 living_room", "person_1 mouth_on cup_1 living_room",
    "bottle_1 placed_on dining_table living_room"].map(rel),
  30005: ["person_1 sitting_on chair living_room", "person_1 holding cup_1 living_room", "person_1 mouth_on cup_1 living_room",
    "bottle_1 placed_on dining_table living_room", "cup_1 contents_unknown none living_room"].map(rel),
  40773: ["cup_1 placed_on dining_table living_room", "bottle_1 placed_on dining_table living_room"].map(rel),
};
const film = "44".repeat(32);
const url = "/api/manual-learning/video/" + film + ".mp4";
const CLIP_START = 100_000;
let nextId = 1;
/** 장면 답 하나가 world·recorder 두 곳에 같은 사진으로 전달된다. */
function answer(offsetMs: number, relations = answers04[offsetMs]!, to = "world"): StoredNodeDelivery {
  return { id: nextId++, event: "node_delivery", session: "resident-run", seq: 26, from: "perception", to, topic: "/perception/scene",
    issued_ms: CLIP_START + offsetMs + 2000, received_ms: CLIP_START + offsetMs + 2001, message: "사진 관찰 결과", scene_kind: "scene",
    frame_id: "f" + offsetMs, observed_ms: CLIP_START + offsetMs, recording: { ref: film, offsetMs }, relations };
}
const other = (id: number): StoredNodeDelivery => ({ id, event: "node_delivery", session: "resident-run", seq: 26, from: "world", to: "brain",
  topic: "/world/state", issued_ms: 1, received_ms: 9, message: "집 상태 변경" });
/** 사용자 FSM 판단 노드의 판단 하나(/userfsm/happened)가 기록 노드에 전달된 것. */
function judged(offsetMs: number, j: Partial<UserFsmJudgment>): StoredNodeDelivery {
  const { trigger = "none", evidence, happened = [], state = "idle" } = j;
  return { id: nextId++, event: "node_delivery", session: "resident-run", seq: 26, from: "userfsm", to: "recorder", topic: "/userfsm/happened",
    issued_ms: CLIP_START + offsetMs + 3000, received_ms: CLIP_START + offsetMs + 3001, message: trigger, observed_ms: CLIP_START + offsetMs,
    recording: { ref: film, offsetMs }, userfsm: { trigger, ...(evidence ? { evidence } : {}), happened, state } };
}
const DRINK: TriggerLine = { trigger: "drinking started", evidence: null };
/** 줄 칸: 관계 줄은 [주어, 관계, 대상, 장소, 바뀜], 속성 줄은 [{노드, 속성, 값}, 장소, 바뀜]. */
const cells = (rows: ReturnType<typeof sceneGraphRows>) => rows?.map(r => r.attribute !== null ? [r.attribute, r.place, r.changed] : [r.subject, r.relation, r.object, r.place, r.changed]);

it("장면 그래프 줄은 받은 가장 최근 장면 답의 관계이고 답이 올 때마다 그 답으로 바뀐다", () => {
  expect(sceneGraphRows([other(1)])).toBeNull();
  const first = answer(28003), second = answer(29538), third = answer(29972);
  // 같은 답이 두 곳에 전달돼도 한 답이다: 앞 답은 사진이 다른 답이다
  const through = [first, answer(28003, undefined, "recorder"), other(2), second, answer(29538, undefined, "recorder")];
  // 칩 글은 받은 키 그대로(person_1·holding·chair·living_room, 사용자 12-03 「원래 영어면 그냥 원래대로 영어로」).
  // 속성 값(내용물)은 관계 줄이 아니라 노드 · 속성 · 값 세 칸이다(사용자 12-04 칩 [노드] . [속성] = [값])
  expect(cells(sceneGraphRows(through, 9))).toEqual([
    ["person_1", "sitting_on", "chair", "living_room", false],
    ["person_1", "holding", "cup_1", "living_room", true],
    [{ node: "cup_1", name: "contents", value: "has_contents" }, "living_room", true],
    ["bottle_1", "placed_on", "dining_table", "living_room", false],
  ]);
  // 다음 답(약 2초 뒤)이 오면 그 답의 관계로 바뀌고, 그 앞 답에 없던 관계에만 「바뀜」이 붙는다
  expect(cells(sceneGraphRows([...through, other(3), third], 9))).toEqual([
    ["person_1", "sitting_on", "chair", "living_room", false],
    ["person_1", "holding", "cup_1", "living_room", false],
    ["person_1", "mouth_on", "cup_1", "living_room", true],
    ["bottle_1", "placed_on", "dining_table", "living_room", false],
  ]);
  // 앞 답이 없으면 모든 관계가 새로 본 관계다
  expect(sceneGraphRows([first], 9)?.every(r => r.changed)).toBe(true);
});

it("넘치면 바뀐 관계 → 사람 관계 → 물건 관계 차례로 남기고, 남긴 줄은 답의 차례대로 둔다", () => {
  const before = answer(0, ["cup_1 placed_on dining_table living_room", "person_1 sitting_on chair living_room"].map(rel));
  const now = answer(1, ["bottle_1 placed_on dining_table living_room", "cup_1 placed_on dining_table living_room",
    "person_1 sitting_on chair living_room", "tv_1 turned_on none living_room", "person_1 holding remote_1 living_room",
    "camera_holder holding cup_2 kitchen"].map(rel));
  // 바뀜: 병·TV·리모컨 듦·폰을 든 사람(넷), 그다음 사람 관계(앉아 있다), 마지막 물건 관계(컵 위에 있다)
  expect(cells(sceneGraphRows([before, now], 4))).toEqual([
    ["bottle_1", "placed_on", "dining_table", "living_room", true],
    [{ node: "tv_1", name: "vision", value: "turned_on" }, "living_room", true],
    ["person_1", "holding", "remote_1", "living_room", true],
    ["camera_holder", "holding", "cup_2", "kitchen", true],
  ]);
  expect(cells(sceneGraphRows([before, now], 5))).toEqual([
    ["bottle_1", "placed_on", "dining_table", "living_room", true],
    ["person_1", "sitting_on", "chair", "living_room", false],
    [{ node: "tv_1", name: "vision", value: "turned_on" }, "living_room", true],
    ["person_1", "holding", "remote_1", "living_room", true],
    ["camera_holder", "holding", "cup_2", "kitchen", true],
  ]);
  expect(sceneGraphRows([before, now], 6)?.map(r => r.subject)).toEqual(["bottle_1", "cup_1", "person_1", "tv_1", "person_1", "camera_holder"]);
});

it("장소(방·안 보임)는 노드 속성이다: 장소 관계 줄은 내지 않고 장소는 줄 오른쪽 장소 칸에만 둔다", () => {
  const now = answer(1, ["person_1 kitchen none kitchen", "person_2 not_visible none kitchen", "cup_1 placed_on dining_table kitchen",
    "person_1 holding cup_1 kitchen"].map(rel));
  expect(cells(sceneGraphRows([now], 9))).toEqual([
    ["cup_1", "placed_on", "dining_table", "kitchen", true],
    ["person_1", "holding", "cup_1", "kitchen", true],
  ]);
  render(<SceneGraphCard rows={sceneGraphRows([now])} trigger={null} />);
  const card = screen.getByRole("region", { name: "Scene graph" });
  expect([...card.querySelectorAll("[data-graph-relation]")].map(el => el.textContent)).toEqual(["placed_on", "holding"]);
  expect(card).not.toHaveTextContent("not_visible");
});

it("카드는 줄 수만큼이다: 빈 줄 자리 없이 Trigger 띠가 마지막 관계 줄 바로 아래에 온다(확정 시안, control 12-03)", () => {
  const shape = () => {
    const card = screen.getByRole("region", { name: "Scene graph" });
    return [within(card).getAllByRole("listitem").length, card.querySelector("ul")!.nextElementSibling!.hasAttribute("data-scene-trigger")];
  };
  const view = render(<SceneGraphCard rows={null} trigger={null} />);
  expect(shape()).toEqual([1, true]);
  expect(screen.getByText("no scene")).toBeInTheDocument();
  const many = sceneGraphRows([answer(29972), answer(30005)])!;
  view.rerender(<SceneGraphCard rows={many} trigger={DRINK} />);
  expect(shape()).toEqual([Math.min(many.length, SCENE_MAX), true]);
  const few = sceneGraphRows([answer(40773)])!;
  view.rerender(<SceneGraphCard rows={few} trigger={null} />);
  expect(shape()).toEqual([Math.min(few.length, SCENE_MAX), true]);
  expect(few.length).toBeLessThan(SCENE_MAX);
});
it("줄은 [주어 칩][관계 칩][대상 칩](속성 줄은 [노드 칩] . [속성 칩] = [값 칩])이고 장소는 줄 오른쪽 끝 작은 글, 바뀐 줄에 「changed」 표가 붙는다. 맨 아래는 「Trigger <이름>」 띠다", () => {
  const seen = answer(30005, [...answers04[30005]!.filter(r => r.relation !== "contents_unknown"), rel("cup_1 has_contents none living_room")]);
  render(<SceneGraphCard rows={sceneGraphRows([answer(29972), seen])} trigger={DRINK} />);
  const card = screen.getByRole("region", { name: "Scene graph" });
  const rows = [...card.querySelectorAll("[data-scene-row]")];
  // 칩(노드 · 관계 · 노드) 또는 속성 칩(노드 · 속성 · 값), 바뀜 표, 장소 차례(대시보드 오른쪽 열 시안 2026-12-03, 속성 줄 사용자 12-04)
  expect(rows.map(r => [...r.querySelectorAll("[data-graph-node], [data-graph-relation], [data-graph-attribute], [data-scene-changed], [data-scene-place]")]
    .map(el => (el.hasAttribute("data-graph-relation") ? "관계:" : el.hasAttribute("data-graph-attribute") ? "속성:" : el.hasAttribute("data-scene-changed") ? "표:" : el.hasAttribute("data-scene-place") ? "장소:" : "") + el.textContent))).toEqual([
    ["person_1", "관계:sitting_on", "chair", "장소:living_room"],
    ["person_1", "관계:holding", "cup_1", "장소:living_room"],
    ["person_1", "관계:mouth_on", "cup_1", "장소:living_room"],
    ["bottle_1", "관계:placed_on", "dining_table", "장소:living_room"],
    ["cup_1", "속성:contents", "has_contents", "표:changed", "장소:living_room"],
  ]);
  // 속성 줄: 속성 칩은 관계 칩과 같은 강조 칩(Status brand)이고, 칩 사이 「.」 · 「=」는 칩이 아닌 글이다. 관계 칩은 없다
  const attributeRow = rows[4]!;
  expect([...attributeRow.querySelectorAll("[data-graph-chips] > *")].map(el => [el.textContent, el.getAttribute("data-slot") === "status" ? el.getAttribute("data-variant") : "글"]))
    .toEqual([["cup_1", "default"], [".", "글"], ["contents", "brand"], ["=", "글"], ["has_contents", "default"]]);
  expect(attributeRow.querySelector("[data-graph-relation]")).toBeNull();
  expect(rows.map(r => r.hasAttribute("data-changed"))).toEqual([false, false, false, false, true]);
  // 관계 칩은 강조 칩(Status brand), 노드 칩은 기본 칩, 바뀜 표는 brand 바탕 표(Status delivery)
  expect(new Set([...card.querySelectorAll("[data-graph-relation]")].map(el => el.getAttribute("data-variant")))).toEqual(new Set(["brand"]));
  expect(new Set([...card.querySelectorAll("[data-graph-node]")].map(el => el.getAttribute("data-variant")))).toEqual(new Set(["default"]));
  expect(card.querySelector("[data-scene-changed]")).toHaveAttribute("data-variant", "delivery");
  // 표 머리 칸은 없다
  expect(within(card).queryAllByRole("columnheader")).toEqual([]);
  const band = card.querySelector("[data-scene-trigger]")!;
  expect([...band.children].map(el => el.textContent)).toEqual(["Trigger", "drinking started"]);
});

it("장면 그래프 카드는 열이 모자라면 들어가는 만큼 줄을 두고, 넘치면 바뀐 → 사람 → 물건 차례로 남긴다(트리거 줄은 늘 보인다)", () => {
  // jsdom에는 배치가 없다: 카드 글 높이 = 머리 60px + 줄마다 30px + 트리거 줄 20px, 카드가 보여 주는 높이는 다섯 줄만큼
  const room = 60 + 5 * 30 + 20;
  const card = (el: Element) => el.classList.contains("monitor-scene-graph");
  const scroll = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return card(this) ? 60 + this.querySelectorAll("li").length * 30 + 20 : 0;
  });
  const client = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return card(this) ? room : 0;
  });
  const slots = () => screen.getByRole("region", { name: "Scene graph" }).querySelectorAll("li").length;
  const subjects = () => [...document.querySelectorAll("[data-scene-row]")].map(r => r.querySelector("[data-graph-node]")!.textContent);
  try {
    const before = answer(0, ["cup_1 placed_on dining_table living_room", "person_1 sitting_on chair living_room"].map(rel));
    const now = answer(1, ["bottle_1 placed_on dining_table living_room", "cup_1 placed_on dining_table living_room",
      "person_1 sitting_on chair living_room", "tv_1 turned_on none living_room", "person_1 holding remote_1 living_room",
      "camera_holder holding cup_2 kitchen"].map(rel));
    const view = render(<SceneGraphCard rows={sceneGraphRows([before, now])} trigger={DRINK} />);
    expect(slots()).toBe(5);
    // 여섯 관계 중 앞 답에도 있던 물건 관계(컵 놓임)를 뺀다
    expect(subjects()).toEqual(["bottle_1", "person_1", "tv_1", "person_1", "camera_holder"]);
    expect(document.querySelector("[data-scene-trigger]")).toHaveTextContent("drinking started");
    // 관계가 줄면 줄 수만큼이다(빈 줄 자리 없음)
    const few = sceneGraphRows([answer(40773)])!;
    view.rerender(<SceneGraphCard rows={few} trigger={null} />);
    expect(few.length).toBeLessThan(5);
    expect(slots()).toBe(few.length);
  } finally { scroll.mockRestore(); client.mockRestore(); }
});

// 04 기록 모양(ui/tests/dashboard/monitor-view.test.tsx와 같다): 근거 사진 시각(offsetMs)과 받은 시각(atMs)이 다르다.
const versions = { fsm: 2, policy: 0 };
const wait: ManualDecision = { action: "wait", reason: "새 실행 근거 대기", target: "cup_1", id: "wait" };
const runtime = (current: ManualState | null) => ({ current, timer: null, cup: null, tv: null, decision: wait });
function seen(seq: number, offsetMs: number, signal: ManualObservation["signal"], current: ManualState | null): ManualEntry {
  const atMs = CLIP_START + offsetMs + 1500;
  return { seq, atMs, versions, runtime: runtime(current),
    observation: { atMs, scene: "sha256:" + film, actor: "resident", signal, target: "cup_1", evidence: { medium: "video", ref: "sha256:" + film, offsetMs } } };
}
const earlier: ManualEntry = { seq: 26, atMs: 70_000, versions, runtime: runtime(null),
  observation: { atMs: 70_000, scene: "live:before", actor: "device", signal: "tv_off", target: "tv_1", evidence: { medium: "simulated", ref: "live:before", offsetMs: 70_000 } } };
const entries04: ManualEntry[] = [
  earlier,
  seen(27, 29_538, "drinking", "drinking"),
  seen(31, 38_772, "cup_on_table", "drinking"),
  seen(32, 40_773, "cup_left", "drink_ended"),
  seen(39, 55_975, "cup_empty", "drink_ended"),
];
const range = { from: 26, to: 39 };

// 04 판단: 마시기 시작(관계 근거, 상태 맞추기로 음수 중) → 바뀜 없음 → 자리 떠남(의자)(관계 근거 끝, 타이머 시작) → 사람 사라짐(속성 근거)
// 자리 Trigger는 대상 가구마다 값이 하나다(plans/2026-12-03-demo-expectations.md 6절, worker1 ea7b7a86). 04 실측: 떠남(의자) 36초, 사라짐 40초
const t0 = CLIP_START;
const drinkJudged = (offsetMs: number) => judged(offsetMs, { trigger: "drinking started",
  evidence: { subject: "person", relation: "mouth_on", object: "cup_1", change: "start" },
  happened: [{ t: t0 + offsetMs, kind: "ignore", trigger: "drinking started", from: "idle" },
    { t: t0 + offsetMs, kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" }], state: "drinking ongoing" });
const quietJudged = (offsetMs: number) => judged(offsetMs, { state: "drinking ongoing" });
const leftJudged = (offsetMs: number) => judged(offsetMs, { trigger: "left seat(chair)",
  evidence: { subject: "person", relation: "sitting_on", object: "chair", change: "end" },
  happened: [{ t: t0 + offsetMs, kind: "timer_start", trigger: "left seat(chair)" }], state: "drinking ongoing" });
const goneJudged = (offsetMs: number) => judged(offsetMs, { trigger: "person disappeared", evidence: { class: "person", attribute: "place", to: "not_visible" },
  happened: [{ t: t0 + offsetMs, kind: "ignore", trigger: "person disappeared", from: "drinking ongoing" }], state: "drinking ongoing" });

it("Trigger 줄: 사용자 FSM에 마지막으로 들어간 Trigger와 그 근거를 다음 Trigger까지 둔다. 사용자 상태는 마지막 판단 뒤 FSM 상태다", () => {
  expect(userFsmTrigger([other(1)])).toBeNull();
  expect(userFsmState([other(1)])).toBeNull();
  expect(userFsmState([judged(29538, {})])).toBe("idle");
  expect(userFsmTrigger([judged(29538, {})])).toBeNull();
  const drink = [answer(29972), drinkJudged(29972)];
  expect(userFsmTrigger(drink)).toEqual({ trigger: "drinking started", evidence: { kind: "relation", what: "사람1 입에 대고 있다 컵1", change: "시작" } });
  expect(userFsmState(drink)).toBe("drinking ongoing");
  // 바뀜이 없는 판단이 와도 앞 Trigger가 남는다
  expect(userFsmTrigger([...drink, quietJudged(38772)])).toEqual(userFsmTrigger(drink));
  const left = [...drink, leftJudged(36005)];
  expect(userFsmTrigger(left)).toEqual({ trigger: "left seat(chair)", evidence: { kind: "relation", what: "사람1 앉아 있다 의자1", change: "끝" } });
  // 바뀜이 없는 판단이 와도 앞 Trigger가 남는다
  expect(userFsmTrigger([...left, quietJudged(38772)])).toEqual(userFsmTrigger(left));
  const gone = [...left, quietJudged(38772), goneJudged(40773)];
  expect(userFsmTrigger(gone)).toEqual({ trigger: "person disappeared", evidence: { kind: "attribute", what: "사람1.장소", from: null, to: "안 보임" } });
  // 가전·타이머 Trigger는 판단 AI가 고른 것이 아니라 근거가 없다
  const timeout = judged(50773, { happened: [{ t: t0 + 50773, kind: "action", trigger: "Timeout", action: "clear cup" }], state: "drinking done" });
  expect(userFsmTrigger([...gone, timeout])).toEqual({ trigger: "Timeout", evidence: null });
  expect(userFsmState([...gone, timeout])).toBe("drinking done");
});

function controller(seconds: number, through: StoredNodeDelivery[]): SessionController {
  const snapshot: ManualSnapshot = {
    session: "resident-run", home: "test", seq: 39, versions, fsm: { states: ["drinking", "drink_ended"], edges: [] },
    catalog: { states: [], signals: [], actions: [] },
    policy: { context: "cup_left_on_table", compare: ["contents", "next_activity"], priority: ["inspect_cup", "observe_next"], reconsiderOn: [] },
    runtime: runtime("drink_ended"), entries: entries04,
  };
  return {
    latest: snapshot, shown: snapshot, seq: 39,
    point: { key: "p", seq: 39, atMs: CLIP_START + seconds * 1000, segment: "entry-27", archiveStartSeq: 26, playback: { url, seconds } },
    through, stateDeliveries: [], space: null, videoClock: { current: null }, phoneCommand: null, points: [], index: 0, count: 0,
    live: false, playing: false, error: "", traceRows: [], userFsmRecord: true, phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: seconds * 1000,
    clipStartMs: CLIP_START, clipRange: range, seek: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  } as SessionController;
}

it("오른쪽 열 차례는 상태 카드 → 장면 그래프 → Agent Trace → 현재 판단(Node Bus 없음)이고, 사용자 상태 카드와 Trigger 띠는 사용자 FSM 판단을 따른다", () => {
  const view = render(<ManualSessionPane session={controller(30, [answer(28003), answer(29538), quietJudged(29538), answer(29972), drinkJudged(29972)])} />);
  const column = document.querySelector("[data-system-state]")!;
  expect([...column.children].map(el => el.getAttribute("aria-label") ?? el.querySelector("[aria-label]")?.getAttribute("aria-label")))
    .toEqual(["현재 상태", "Scene graph", "Agent Trace", "현재 판단"]);
  expect(screen.getByRole("region", { name: "현재 상태" })).toHaveTextContent(/^User state.*Robot state/);
  const person = () => screen.getByRole("region", { name: "현재 상태" }).querySelector("strong")!;
  const trigger = () => document.querySelector("[data-scene-trigger]")!;
  expect(person()).toHaveTextContent(/^drinking ongoing$/);
  expect(trigger()).toHaveTextContent(/^Triggerdrinking started$/);
  expect(trigger().querySelector("[data-trigger-signal]")).toHaveTextContent(/^drinking started$/);
  expect(within(screen.getByRole("region", { name: "Scene graph" })).getByText("mouth_on")).toBeInTheDocument();
  view.rerender(<ManualSessionPane session={controller(37, [answer(29972), drinkJudged(29972), leftJudged(36005)])} />);
  expect(trigger()).toHaveTextContent(/^Triggerleft seat\(chair\)$/);
  view.rerender(<ManualSessionPane session={controller(41, [answer(29972), drinkJudged(29972), leftJudged(36005), answer(40773), goneJudged(40773)])} />);
  expect(person()).toHaveTextContent(/^drinking ongoing$/);
  expect(trigger()).toHaveTextContent(/^Triggerperson disappeared$/);
  expect(within(screen.getByRole("region", { name: "Scene graph" })).queryByText("mouth_on")).toBeNull();
  // 판단이 없던 앞(8초)은 이름 없는 Trigger 띠이고 사용자 상태도 없다
  view.rerender(<ManualSessionPane session={controller(8, [])} />);
  expect(trigger()).toHaveTextContent(/^Trigger$/);
  expect(person()).toHaveTextContent(/^—$/);
});

it("Trigger·상태 이름: 오른쪽 열 Trigger 띠·사용자 상태 카드는 코드 원래 이름(Trigger 정의 name·FSM 상태 이름) 그대로다(사용자 12-03). 밤 화면 이름은 Trigger 정의 표 label·낱말 표에서 온다", () => {
  for (const t of [...TRIGGER_DEFS.map(d => d.name), ...Object.keys(SPEECH_TRIGGERS), ...APPLIANCE_TRIGGERS, "Timeout"]) {
    const j = judged(1000, { happened: [{ t: t0 + 1000, kind: "ignore", trigger: t, from: "idle" }] });
    expect(userFsmTrigger([j])?.trigger, t).toBe(t);
  }
  for (const st of STATES) expect(userFsmState([judged(1000, { state: st })]), st).toBe(st);
  for (const d of TRIGGER_DEFS) expect(triggerName(d.name)).toBe(d.label);
  for (const t of [...Object.keys(SPEECH_TRIGGERS), ...APPLIANCE_TRIGGERS, "Timeout"]) expect(triggerName(t), t).not.toBe(t);
  // 카메라 Trigger 이름은 화면 코드에 다시 적지 않는다(Trigger 정의 표 한 곳). 옛 학습 세션 신호 이름 표(WORDS.manual.signals)와 같은 이름은 그 표가 지워질 때까지 뺀다
  const src = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []);
  const code = files(src).map(file => readFileSync(file, "utf8")).join("\n");
  const oldSignalNames = new Set<string>(Object.values(WORDS.manual.signals));
  for (const d of TRIGGER_DEFS.filter(d => !oldSignalNames.has(d.label))) expect(code.includes(`"${d.label}"`), d.label).toBe(false);
});

it("Agent Trace 줄은 위에 붙어 원래 줄 높이이고, 남는 카드 높이는 비워 둔다(표를 카드 높이로 늘리지 않는다)", () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/monitor-mascot.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  // 카드 안(표를 감싼 칸·표·줄)을 고르는 선택자. 카드 자체(.monitor-agent-trace)는 열의 남은 높이를 받는다
  const inner = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].flatMap(m => m[1]!.split(",").map(part => ({ selector: part.trim(), body: m[2]! })))
    .filter(r => r.selector !== ".monitor-agent-trace" && (r.selector.includes(".monitor-agent-trace") || r.selector.includes(".monitor-trace-table")));
  expect(inner.length).toBeGreaterThan(0);
  // 카드 남은 높이를 받아 표·줄을 늘리는 선언
  const stretch = /(^|;)\s*(flex(-grow)?\s*:\s*1\b|display\s*:\s*grid|height\s*:\s*100%|align-content\s*:\s*stretch)/;
  expect(inner.filter(r => stretch.test(r.body)).map(r => r.selector)).toEqual([]);
});

/** monitor-mascot.css에서 그 선택자(괄호 밖 쉼표로 나눈 한 조각)의 마지막 선언 값. */
function cssValue(selector: string, property: string) {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/monitor-mascot.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  let value: string | undefined;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1]!.split(/,(?![^(]*\))/).some(part => part.trim() === selector)) continue;
    for (const d of m[2]!.split(";")) {
      const [name, ...rest] = d.split(":");
      if (name?.trim() === property) value = rest.join(":").trim();
    }
  }
  return value;
}

it("Agent Trace 카드는 열의 남는 높이를 받고(최소 세 칩 줄) 칸 글은 한 줄이다(OUTPUT 낱말 사이와 칸보다 긴 칩 셋만 접음). 장면 그래프 카드는 줄 수만큼이다", () => {
  expect(TRACE_ROWS).toBe(3);
  render(<SessionAgentTrace rows={[]} />);
  expect(screen.getByRole("region", { name: "Agent Trace" }).style.getPropertyValue("--trace-rows")).toBe(String(TRACE_ROWS));
  // 카드는 남는 높이를 받는다. 최소 높이 = 강조선 + 위 여백 + 제목 + 사이 + 표 머리 한 줄 + 줄 수 × 칩 줄(글 한 줄 + 칸 안쪽 12px + 칩 안쪽 8px + 선 셋)
  expect(cssValue(".monitor-agent-trace", "flex")).toBe("1 1 0");
  expect(cssValue(".monitor-agent-trace", "min-height"))
    .toBe("calc(var(--ppt-accent-rule) + 14px + var(--text-title-sm--line-height) + 10px + var(--text-label--line-height) + 12px + var(--trace-rows) * (var(--text-label--line-height) + 20px + 3 * var(--ppt-table-rule)))");
  expect(cssValue(".monitor-agent-trace > div", "height")).toBeUndefined();
  // 칸 글은 한 줄이다(OUTPUT만 낱말 사이에서 접는다). INPUT 칩 셋은 칸보다 길 때만 칩 사이에서 둘째 줄로 내린다(control 12-03)
  expect(cssValue(".monitor-trace-table td", "white-space")).toBe("nowrap");
  expect(cssValue(".monitor-trace-table .monitor-graph-chips", "flex-wrap")).toBe("wrap");
  // Agent Trace INPUT 칩 글만 한 단계 작다(label → caption, 사용자 12-03). 장면 그래프 칩 글·칩 여백은 그대로다.
  // 장면 그래프 속성 칩도 노드 · 관계 칩과 같은 칩이다: 속성 줄 높이가 관계 줄과 같다(사용자 12-04)
  const traceChip = ".monitor-trace-table .monitor-graph-chips :is([data-graph-node], [data-graph-relation])";
  const sceneChip = ".monitor-graph-chips :is([data-graph-node], [data-graph-relation], [data-graph-attribute])";
  expect([cssValue(traceChip, "font-size"), cssValue(traceChip, "line-height")]).toEqual(["var(--text-caption)", "var(--text-caption--line-height)"]);
  expect([cssValue(sceneChip, "font-size"), cssValue(sceneChip, "line-height"), cssValue(sceneChip, "padding")]).toEqual(["var(--text-label)", "var(--text-label--line-height)", "4px 12px"]);
  expect(cssValue(traceChip, "padding")).toBeUndefined();
  // 장면 그래프 카드는 줄 수만큼이고 늘지 않는다(열이 모자라면 줄어든다)
  expect(cssValue(".monitor-scene-graph", "flex")).toBe("0 1 auto");
  expect(cssValue(".monitor-scene-graph", "min-height")).toBe("0");
  // 줄 목록은 줄어 안에서 스크롤하지 않는다: 넘침이 카드로 올라와야 줄 자리 수를 맞춘다
  expect(cssValue(".monitor-scene-rows", "flex")).toBe("none");
  expect(cssValue(".monitor-scene-rows", "overflow")).toBe("visible");
});

const traceRow = (id: string, name: string, input: string, output: string, kind: TraceRow["kind"] = "AGENT"): TraceRow => ({ id, activity_id: "a", rev: 1, refs: {}, kind,
  name, input, output, started_ms: 1, ended_ms: 2, state: "done" });

it("Agent Trace: 관계 근거 INPUT은 장면 그래프와 같은 칩 셋(판단 근거의 원래 낱말 person·cup_1·chair) + start/end 표이고, 앞서 찍은 기록의 영어 종류·번호 없는 이름도 같은 칩 글이다", () => {
  render(<SessionAgentTrace rows={[
    traceRow("t1", "Trigger 인식", "사람1 입에 대고 있다 컵1 시작", "마시기 시작"),
    // 02 기록(resident-run-U1203a)에 저장된 글 그대로: 사람은 번호 없이, 소파는 영어 종류
    traceRow("t2", "Trigger 인식", "사람 앉아 있다 sofa 끝", "자리 떠남(소파)"),
    traceRow("t3", "Trigger 인식", "사람 장소 안 보임", "사람 사라짐"),
    traceRow("t4", "Trigger 인식", "사람 장소 안 보임 → 거실", "사람 나타남"),
    traceRow("t5", "Trigger 인식", "사람1.장소 → 주방", "사람 나타남"),
  ]} />);
  const table = screen.getByRole("table", { name: "Agent Trace" });
  // 머리줄 KIND · NAME · INPUT · OUTPUT
  expect(within(table).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["KIND", "NAME", "INPUT", "OUTPUT"]);
  const lines = within(table).getAllByRole("row").slice(1);
  const input = (r: Element) => r.querySelectorAll("td")[2]!;
  const chips = (r: Element) => [...input(r).querySelectorAll("[data-graph-node], [data-graph-relation], [data-graph-change]")].map(el => [el.textContent, el.getAttribute("data-variant")]);
  // 관계 근거: [person][mouth_on][cup_1][start] — 관계 칩은 강조 칩, start/end는 brand 바탕 표. 사람·가구 낱말은 판단 근거처럼 번호가 없다
  expect(chips(lines[0]!)).toEqual([["person", "default"], ["mouth_on", "brand"], ["cup_1", "default"], ["start", "delivery"]]);
  expect(chips(lines[1]!)).toEqual([["person", "default"], ["sitting_on", "brand"], ["sofa", "default"], ["end", "delivery"]]);
  // 속성 근거는 칩이 아니라 슬라이드 10 표기 글 「노드.속성 → 값」이다. 앞서 찍은 기록의 「사람 장소 안 보임(→ 거실)」도 같은 글(control 12-03)
  expect(input(lines[2]!).querySelector("[data-graph-chips]")).toBeNull();
  expect(input(lines[2]!)).toHaveTextContent(/^person\.place → not_visible$/);
  expect(input(lines[3]!)).toHaveTextContent(/^person\.place → living_room$/);
  expect(input(lines[4]!)).toHaveTextContent(/^person\.place → kitchen$/);
});

it("사용자 FSM 판단 줄은 Trigger 하나에 한 줄: INPUT은 바로 앞 Trigger 이름, OUTPUT은 새 상태만이다(02 기록의 「FSM 이동」 두 줄도, 행동 글은 빠진다)", () => {
  // 02 기록(resident-run-U1203a, 32.3초) 그대로: Trigger 인식 → FSM 이동(TV 시청 중 → TV 끄기) → FSM 이동(TV 시청 중 → TV 시청 끝) → 끄기 실행
  render(<SessionAgentTrace rows={[
    traceRow("t", "Trigger 인식", "사람 앉아 있다 sofa 끝", "자리 떠남(소파)"),
    traceRow("m1", "FSM 이동", "TV 시청 중", "TV 끄기"),
    traceRow("m2", "FSM 이동", "TV 시청 중", "TV 시청 끝"),
    traceRow("x", "끄기 실행", "TV", "명령 수신", "TOOL"),
  ]} />);
  const lines = within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
  expect(lines.map(r => [...r.querySelectorAll("td")].map(td => td.textContent))).toEqual([
    ["AGENT", "Trigger", "personsitting_onsofaend", "left seat(sofa)"],
    ["AGENT", "User FSM", "left seat(sofa)", "watching_tv done"],
    ["TOOL", "tv_off_run", "tv", "command_received"],
  ]);
  // 한 판단의 줄은 Trigger 줄 바로 뒤에 붙는다: 사이에 다른 줄이 있는 이동(LLM 상태 맞추기)은 따로 한 줄이고,
  // INPUT은 그 전 마지막 Trigger 이름이다(control 12-03 「맞춤 근거 Trigger」)
  expect(recentSessionTraceRows([
    traceRow("t0", "Trigger 인식", "사람1 입에 대고 있다 컵1 시작", "마시기 시작"),
    traceRow("m0", "사용자 FSM 판단", "대기", "음수 중"),
    traceRow("o", "가전 상태 변화", "TV", "켜짐", "OBSERVATION"),
    traceRow("a", "FSM 이동", "음수 중", "TV 시청 중"),
  ]).map(r => [r.name, r.input, r.output])).toEqual([
    ["Trigger 인식", "사람1 입에 대고 있다 컵1 시작", "마시기 시작"],
    ["사용자 FSM 판단", "마시기 시작", "음수 중"],
    ["사용자 FSM 판단", "마시기 시작", "TV 시청 중"],
  ]);
  // 행동만 있던 옛 줄(FSM 이동 | 그때 상태 | 행동)은 상태가 그대로라 그때 상태를 낸다. 행동 글은 쓰지 않는다
  expect(recentSessionTraceRows([
    traceRow("t1", "Trigger 인식", "사람1 앉아 있다 소파1 끝", "자리 떠남(소파)"),
    traceRow("k", "FSM 이동", "TV 시청 중", "TV 끄기"),
  ]).map(r => [r.name, r.input, r.output])).toEqual([
    ["Trigger 인식", "사람1 앉아 있다 소파1 끝", "자리 떠남(소파)"],
    ["사용자 FSM 판단", "자리 떠남(소파)", "TV 시청 중"],
  ]);
});

it("장면 그래프는 본 것만 보인다: 값이 「안 보임」인 속성 줄(비전 상태·내용물)은 내지 않고, 장소를 모르면 장소 칸이 비어 있다(「모름」 글 없음, control 12-03)", () => {
  // 02 첫 장면처럼: 전자레인지 비전 상태 안 보임 · 장소 모름
  const now = answer(1, ["microwave_1 vision_unknown none unknown", "cup_1 contents_unknown none living_room", "tv_1 turned_on none living_room",
    "person_1 sitting_on sofa unknown"].map(rel));
  expect(cells(sceneGraphRows([now]))).toEqual([
    [{ node: "tv_1", name: "vision", value: "turned_on" }, "living_room", true],
    ["person_1", "sitting_on", "sofa", "", true],
  ]);
  render(<SceneGraphCard rows={sceneGraphRows([now])} trigger={null} />);
  const card = screen.getByRole("region", { name: "Scene graph" });
  expect(card).not.toHaveTextContent("unknown");
});

it("LLM 상태 맞춤으로 옮긴 판단 줄(바로 앞 Trigger 줄 없음)의 INPUT은 그 전 마지막 Trigger 이름이다(02 기록 「사용자 FSM 판단 | 대기 | TV 시청 중」 → sat down(sofa))", () => {
  render(<SessionAgentTrace rows={[
    traceRow("t1", "Trigger 인식", "사람 앉아 있다 sofa 시작", "앉음(소파)"),
    traceRow("o1", "사용자 상태 변화", "사람", "사람 앉음", "OBSERVATION"),
    traceRow("m1", "사용자 FSM 판단", "대기", "TV 시청 중"),
  ]} />);
  const lines = within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
  expect([...lines.at(-1)!.querySelectorAll("td")].map(td => td.textContent)).toEqual(["AGENT", "User FSM", "sat down(sofa)", "watching_tv ongoing"]);
});
