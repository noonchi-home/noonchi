import { expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ManualDecision, ManualEntry, ManualObservation, ManualSnapshot, ManualState } from "../../../src/contract/manual-learning.ts";
import type { SceneRelation } from "../../../src/contract/observe.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { UserFsmJudgment } from "../../../src/contract/userfsm.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { APPLIANCE_TRIGGERS, SPEECH_TRIGGERS, STATES } from "../../../src/brain/keyword/lists.ts";
import { TRIGGER_DEFS } from "../../../src/brain/keyword/triggers.ts";
import { triggerName, userFsmState, userFsmTrigger, type TriggerLine } from "../../src/dashboard/user-fsm";
import { sceneGraphRows } from "../../src/dashboard/scene-graph";
import { recentSessionTraceRows } from "../../src/dashboard/session-trace";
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
  // 칩 글은 받은 키 그대로(person_1·holding·chair·living_room).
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

it("09-7의 장소만 관찰한 프레임은 관찰한 노드와 장소를 표시한다", () => {
  const rows = sceneGraphRows([answer(83212,[rel("microwave kitchen none kitchen"),rel("chair kitchen none kitchen")])]);
  render(<SceneGraphCard rows={rows} trigger={null} />);
  const card = screen.getByRole("region", {name:"Scene graph"});
  expect(card).toHaveTextContent("microwave");
  expect(card).toHaveTextContent("kitchen");
  expect(card).not.toHaveTextContent("no scene");
});

it("장면이 없거나 줄이 적어도 다섯 줄 자리를 유지하고 바로 아래에 Trigger를 표시한다", () => {
  const view = render(<SceneGraphCard rows={null} trigger={null} />);
  const list = screen.getByRole("list", { name: "Scene graph" });
  const band = list.nextElementSibling;
  expect(list).toHaveTextContent("no scene");
  expect(band).toHaveTextContent(/^Trigger$/);
  expect(list.style.getPropertyValue("--scene-rows")).toBe("5");

  view.rerender(<SceneGraphCard rows={sceneGraphRows([answer(40773)])} trigger={DRINK} />);
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(list.style.getPropertyValue("--scene-rows")).toBe("5");
  expect(list.nextElementSibling).toBe(band);
  expect(band).toHaveTextContent("drinking started");
});
it("줄은 [주어 칩][관계 칩][대상 칩](속성 줄은 [노드 칩] [속성 칩] = [값 칩])이고 장소는 줄 오른쪽 끝 작은 글, 바뀐 줄에 「changed」 표가 붙는다. 맨 아래는 「Trigger <이름>」 띠다", () => {
  const seen = answer(30005, [...answers04[30005]!.filter(r => r.relation !== "contents_unknown"), rel("cup_1 has_contents none living_room")]);
  render(<SceneGraphCard rows={sceneGraphRows([answer(29972), seen])} trigger={DRINK} />);
  const card = screen.getByRole("region", { name: "Scene graph" });
  const rows = [...card.querySelectorAll("[data-scene-row]")];
  // 칩(노드 · 관계 · 노드) 또는 속성 칩(노드 · 속성 · 값), 바뀜 표, 장소 차례
  expect(rows.map(r => [...r.querySelectorAll("[data-graph-node], [data-graph-relation], [data-graph-attribute], [data-scene-changed], [data-scene-place]")]
    .map(el => (el.hasAttribute("data-graph-relation") ? "관계:" : el.hasAttribute("data-graph-attribute") ? "속성:" : el.hasAttribute("data-scene-changed") ? "표:" : el.hasAttribute("data-scene-place") ? "장소:" : "") + el.textContent))).toEqual([
    ["person_1", "관계:sitting_on", "chair", "장소:living_room"],
    ["person_1", "관계:holding", "cup_1", "장소:living_room"],
    ["person_1", "관계:mouth_on", "cup_1", "장소:living_room"],
    ["bottle_1", "관계:placed_on", "dining_table", "장소:living_room"],
    ["cup_1", "속성:contents", "has_contents", "표:changed", "장소:living_room"],
  ]);
  const attributeRow = rows[4]!;
  expect([...attributeRow.querySelectorAll("[data-graph-chips] > *")].map(el => [el.textContent, el.getAttribute("data-slot") === "status" ? el.getAttribute("data-variant") : "글"]))
    .toEqual([["cup_1", "default"], ["contents", "brand"], ["=", "글"], ["has_contents", "default"]]);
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

it("여섯 줄이 들어오면 바뀐 줄과 사람 줄을 우선 골라 다섯 줄을 답의 순서로 표시한다", () => {
  const before = answer(0, ["cup_1 placed_on dining_table living_room", "person_1 sitting_on chair living_room"].map(rel));
  const now = answer(1, ["bottle_1 placed_on dining_table living_room", "cup_1 placed_on dining_table living_room",
    "person_1 sitting_on chair living_room", "tv_1 turned_on none living_room", "person_1 holding remote_1 living_room",
    "camera_holder holding cup_2 kitchen"].map(rel));
  render(<SceneGraphCard rows={sceneGraphRows([before, now])} trigger={DRINK} />);
  const list = screen.getByRole("list", { name: "Scene graph" });
  expect(within(list).getAllByRole("listitem").map(row => row.querySelector("[data-graph-node]")!.textContent))
    .toEqual(["bottle_1", "person_1", "tv_1", "person_1", "camera_holder"]);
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
// 자리 Trigger는 대상 가구마다 값이 하나다. 04 실측: 떠남(의자) 36초, 사라짐 40초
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
    clipStartMs: CLIP_START, clipRange: range, seek: () => {}, seekFilmMs: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  } as SessionController;
}

it("현재 판단, 상태 카드, 장면 그래프, Agent Trace 순으로 표시하고 상태와 Trigger는 사용자 FSM 판단을 따른다", () => {
  const view = render(<ManualSessionPane session={controller(30, [answer(28003), answer(29538), quietJudged(29538), answer(29972), drinkJudged(29972)])} />);
  const summary = screen.getByRole("group", {name:"System Monitor"});
  expect([...summary.children].map(el => el.getAttribute("aria-label"))).toEqual(["현재 판단", "현재 상태"]);
  const evidence = screen.getByRole("complementary", {name:"관찰 및 실행 기록"});
  expect([...evidence.children].map(el => el.getAttribute("aria-label"))).toEqual(["Scene graph", "Agent Trace"]);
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

it("Trigger·상태 이름: 오른쪽 열 Trigger 띠·사용자 상태 카드는 코드 원래 이름(Trigger 정의 name·FSM 상태 이름) 그대로다. 밤 화면 이름은 Trigger 정의 표 label·낱말 표에서 온다", () => {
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
    .filter(r => !r.selector.endsWith(".monitor-agent-trace") && (r.selector.includes(".monitor-agent-trace") || r.selector.includes(".monitor-trace-table")));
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

it("Agent Trace가 남는 높이를 차지하고 장면·Trace 칩의 기존 서체와 줄바꿈을 유지한다", () => {
  expect(cssValue(".monitor-agent-trace", "flex")).toBe("1 1 0");
  expect(cssValue(".monitor-agent-trace", "min-height")).toBe("0");
  expect(cssValue(".monitor-agent-trace > div", "height")).toBeUndefined();
  expect(cssValue(".monitor-trace-table td", "white-space")).toBe("normal");
  expect(cssValue(".monitor-trace-table .monitor-graph-chips", "flex-wrap")).toBe("wrap");
  // Agent Trace INPUT 칩 글만 한 단계 작다(label → caption). 장면 그래프 칩 글·칩 여백은 그대로다.
  // 장면 그래프 속성 칩도 노드 · 관계 칩과 같은 칩이다: 속성 줄 높이가 관계 줄과 같다
  const traceChip = ".monitor-trace-table .monitor-graph-chips :is([data-graph-node], [data-graph-relation], [data-graph-attribute], [data-trace-token])";
  const sceneChip = ".monitor-graph-chips :is([data-graph-node], [data-graph-relation], [data-graph-attribute])";
  expect([cssValue(traceChip, "font-size"), cssValue(traceChip, "line-height")]).toEqual(["var(--text-caption)", "var(--text-caption--line-height)"]);
  expect([cssValue(sceneChip, "font-size"), cssValue(sceneChip, "line-height"), cssValue(sceneChip, "padding")]).toEqual(["var(--text-label)", "var(--text-label--line-height)", "4px 12px"]);
  expect(cssValue(traceChip, "padding")).toBeUndefined();
});

const traceRow = (id: string, name: string, input: string, output: string, kind: TraceRow["kind"] = "AGENT"): TraceRow => ({ id, activity_id: "a", rev: 1, refs: {}, kind,
  name, input, output, started_ms: 1, ended_ms: 2, state: "done" });

it.each([true, false])("라이브와 09-7은 최신 판단을 바로 보여주고 전체 기록을 따로 열 수 있다 (live=%s)", live => {
  const path = location.href;
  const rows = Array.from({ length: 12 }, (_, i) => traceRow(String(i), "실행", "TV", String(i), "EXECUTION"));
  const session = { ...controller(30, []), live };
  const pane = (through: TraceRow[]) => <ManualSessionPane session={{ ...session, traceRows: live ? [] : through }}
    liveTrace={live ? through : []} />;
  try {
    history.replaceState(null, "", live ? "/" : "/?replay=09-7");
    const view = render(pane([]));
    const card = screen.getByRole("region", { name: "Agent Trace" });
    expect(within(card).queryByRole("log")).toBeNull();
    expect(within(card).getByRole("cell")).toHaveTextContent(live ? "기다리고" : "이 시점까지");
    view.rerender(pane(rows));
    expect(card.querySelector("[aria-current=true]")).toHaveAttribute("data-trace-row", "11");
    expect(card.querySelectorAll("[data-trace-row]").length).toBeLessThan(rows.length);
    fireEvent.click(within(card).getByRole("button", {name:"전체 기록"}));
    const full = screen.getByRole("dialog", {name:"Agent Trace 전체 기록"});
    expect([...full.querySelectorAll("[data-trace-row]")].map(tr => tr.getAttribute("data-trace-row"))).toEqual(rows.map(row => row.id));
    fireEvent.click(within(full).getByRole("button",{name:"닫기"}));
    view.rerender(pane(rows.slice(0, 2)));
    expect(card.querySelectorAll("[data-trace-row]")).toHaveLength(2);
    expect(card.querySelector("[aria-current=true]")).toHaveAttribute("data-trace-row", "1");
  } finally {
    history.replaceState(null, "", path);
  }
});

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
  expect(within(table).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["NAME", "INPUT", "OUTPUT"]);
  const lines = within(table).getAllByRole("row").slice(1);
  const input = (r: Element) => r.querySelectorAll("td")[1]!;
  const chips = (r: Element) => [...input(r).querySelectorAll("[data-graph-node], [data-graph-relation], [data-graph-change]")].map(el => [el.textContent, el.getAttribute("data-variant")]);
  // 관계 근거: [person][mouth_on][cup_1][start] — 관계 칩은 강조 칩, start/end는 brand 바탕 표. 사람·가구 낱말은 판단 근거처럼 번호가 없다
  expect(chips(lines[0]!)).toEqual([["person", "default"], ["mouth_on", "brand"], ["cup_1", "default"], ["start", "delivery"]]);
  expect(chips(lines[1]!)).toEqual([["person", "default"], ["sitting_on", "brand"], ["sofa", "default"], ["end", "delivery"]]);
  for (const [index, value] of ["not_visible", "living_room", "kitchen"].entries()) {
    const cell = input(lines[index + 2]!);
    expect([...cell.querySelectorAll('[data-slot="status"]')].map(el => el.textContent)).toEqual(["person", "place", value]);
    expect(cell.querySelector("[data-graph-attribute]")).toHaveTextContent("place");
    expect(cell.querySelector("[data-graph-value]")).toHaveTextContent(value);
  }
});

it("shows the 09-7 power, activity update and drinking timer as separate operations", () => {
  render(<SessionAgentTrace rows={[
    traceRow("run:25", "Trigger 인식", "사람1 앉아 있다 의자1 끝", "자리 떠남(의자)"),
    traceRow("run:26", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 16초"),
    traceRow("run:27", "가전 상태 변화", "TV", "켜짐", "OBSERVATION"),
    traceRow("run:28", "Trigger 인식", "사람1 앉아 있다 소파1 시작", "앉음(소파)"),
    traceRow("run:29", "Trigger 인식", "가전 신호", "TV 켜짐"),
    { ...traceRow("run:30", "사용자 FSM 판단", "TV 켜짐", "음수 중"), refs: { decision_id: "drinking-decision" } },
    { ...traceRow("run:31", "사용자 FSM 판단", "TV 켜짐", "타이머 멈춤"), refs: { decision_id: "stop-decision" } },
    { ...traceRow("run:32", "사용자 FSM 판단", "TV 켜짐", "TV 시청 중"), refs: { decision_id: "watching-decision" } },
  ]} />);
  const rows = within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
  expect(rows.map(row => [row.getAttribute("data-trace-row"), ...within(row).getAllByRole("cell").map(cell => cell.textContent)])).toEqual([
    ["run:25", "Trigger", "personsitting_onchairend", "left seat(chair)"],
    ["run:26", "Timer", "left seat(chair)", "Start_Timer · 16s"],
    ["run:28", "Trigger", "personsitting_onsofastart", "sat down(sofa)"],
    ["run:29", "Trigger", "appliance", "tv on"],
    ["run:32", "State", "tv on", "watching_tv ongoing"],
    ["run:31", "Timer", "tv on · drinking", "Stop_Timer"],
  ]);
  fireEvent.click(within(rows.at(-1)!).getByRole("button", { name: /Stop_Timer/ }));
  const dialog = screen.getByRole("dialog", { name: "Trace references" });
  expect(dialog).toHaveTextContent("stop-decision");
  expect(dialog).not.toHaveTextContent("watching-decision");
});

it("a recorded combined FSM transition shows the state change and stop in both recent and full trace", () => {
  const before = Array.from({ length: 7 }, (_, i) => traceRow(`run:${i + 1}`, "이동 안내", "식탁", "도착 확인", "EXECUTION"));
  const combined = { ...traceRow("run:9", "사용자 FSM 판단", "TV 켜짐", "음수 중 · 타이머 멈춤 · TV 시청 중"), refs: { decision_id: "combined-decision" } };
  render(<SessionAgentTrace history="replay" rows={[...before, traceRow("run:8", "Trigger 인식", "가전 신호", "TV 켜짐"), combined]} />);
  const assertTransition = (table: HTMLElement, count: number) => {
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(count);
    expect(rows.slice(-2).map(row => [row.getAttribute("data-trace-row"), within(row).getAllByRole("cell").at(-1)?.textContent])).toEqual([
      ["run:9", "watching_tv ongoing"], ["run:9", "Stop_Timer"],
    ]);
  };
  assertTransition(screen.getByRole("table", { name: "Agent Trace" }), 8);
  fireEvent.click(screen.getByRole("button", { name: "전체 기록" }));
  assertTransition(within(screen.getByRole("dialog")).getByRole("table", { name: "Agent Trace" }), 10);
});

it("keeps a recorded drinking transition with its own previous state in a TV-triggered batch", () => {
  const signal = traceRow("run:1", "Trigger 인식", "가전 신호", "TV 켜짐");
  const deciding = ["음수 중", "타이머 멈춤", "TV 시청 중"].map((output, i) => ({
    ...traceRow(`run:${i + 2}`, "사용자 FSM 판단", signal.output, output),
    refs: i === 0 ? { previous_state: "idle" } : {},
  }));
  render(<SessionAgentTrace rows={[signal, ...deciding]} />);
  expect(screen.getByRole("cell", { name: "drinking ongoing" }).closest("tr")).toHaveAttribute("data-trace-row", "run:2");
});

it("shows modern viewing evidence once on the state update and retains the named timer stop", () => {
  const input = "TV 켜짐 + 소파에서 TV 시청";
  const appliance = traceRow("run:1", "Trigger 인식", "가전 신호", "TV 켜짐");
  const sofa = { ...traceRow("run:2", "사용자 FSM 판단", input, "소파에서 TV 시청"), event: "fsm_move" as const, fsm: "check" as const };
  const decisions = ["타이머 멈춤", "TV 시청 중"].map((output, i) => ({
    ...traceRow(`run:${i + 3}`, "사용자 FSM 판단", input, output), cause_id: sofa.id,
    event: "fsm_move" as const, fsm: i === 0 ? "timer_stop" as const : "move" as const,
    refs: i === 0 ? { timer_activity: "drinking" } : { previous_state: "drinking ongoing" },
  }));
  const view = render(<SessionAgentTrace rows={[appliance, sofa]} />);
  const trace = () => within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
  expect(trace().at(-1)).toHaveTextContent("Check");
  view.rerender(<SessionAgentTrace rows={[appliance, sofa, ...decisions]} />);
  const rows = trace();
  expect(rows.map(row => within(row).getAllByRole("cell").map(cell => cell.textContent))).toEqual([
    ["Trigger", "appliance", "tv on"],
    ["State", "tv on · watching tv from sofa", "watching_tv ongoing"],
    ["Timer", "tv on · watching tv from sofa · drinking", "Stop_Timer"],
  ]);
  for (const row of rows.slice(1)) expect([...row.querySelectorAll('[data-trace-token="trigger"]')].map(chip => chip.textContent))
    .toEqual(["tv on", "watching tv from sofa"]);
  fireEvent.click(within(rows.at(-1)!).getByRole("button", { name: /Stop_Timer/ }));
  const dialog = screen.getByRole("dialog", { name: "Trace references" });
  expect(dialog).toHaveTextContent("Recorded Trigger · watching tv from sofa");
  expect(dialog).toHaveTextContent(sofa.id);
});

it("shows an accepted archived task before its first recorded Move and deduplicates a journaled selection", () => {
  const plan = "plan:cup-cleanup";
  const decision = "cup-cleanup";
  const base: StoredNodeDelivery = { id: 10, event: "node_delivery", seq: 0, session: "09-7", from: "brain", to: "manager",
    topic: "/brain/decision", status: "valid", task_id: decision, message: "컵 치우기", issued_ms: 20, received_ms: 20 };
  const planned: StoredNodeDelivery = { ...base, id: 11, from: "act", to: "world", topic: "/act/phone_changes", status: "planned", task_id: plan };
  const rows = [traceRow("run:1", "목표 준비", "컵 1 · 식탁", "미리 만든 계획 준비됨"),
    { ...traceRow("run:2", "이동 안내", "식탁", "시연자 수행 대기", "EXECUTION"), state: "pending" as const,
      refs: { decision_id: decision, plan_id: plan, step_id: `${plan}:1` } },
    { ...traceRow("run:3", "집기 안내", "컵", "수행 확인", "EXECUTION"), refs: { decision_id: decision, plan_id: plan, step_id: `${plan}:2` } }];
  const view = render(<SessionAgentTrace rows={rows} deliveries={[planned]} history="replay" userFsmRecord />);
  const visible = () => within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
  expect(visible().map(row => row.querySelector("td")?.textContent)).toEqual(["Plan", "Move", "Pick"]);
  view.rerender(<SessionAgentTrace rows={rows} deliveries={[base, planned, { ...base, id: 12 }]} history="replay" userFsmRecord />);
  expect(visible().map(row => row.querySelector("td")?.textContent)).toEqual(["Plan", "Select", "Move", "Pick"]);
  expect(visible()[1]).toHaveTextContent("clear cup");
  expect(visible()[2]).toHaveAttribute("data-trace-row", "run:2");
  expect(within(visible()[2]!).getByRole("cell", { name: "pending" })).toHaveAttribute("title", "pending");

  const selection: TraceRow = {
    ...traceRow("actual-select", "사용자 FSM 판단", "소파에서 TV 시청", "clear cup"), event: "fsm_move", fsm: "action",
    refs: { decision_id: decision },
  };
  view.rerender(<SessionAgentTrace rows={[rows[0]!, selection, ...rows.slice(1)]} deliveries={[base]} history="replay" userFsmRecord />);
  expect(visible().map(row => row.querySelector("td")?.textContent)).toEqual(["Plan", "Select", "Move", "Pick"]);
  expect(visible()[1]).toHaveAttribute("data-trace-row", "actual-select");
  expect(visible()[1]).toHaveTextContent("watching tv from sofa");
});

it("keeps the recorded selection and inferred state in separate archived 02 rows", () => {
  // 02 기록(resident-run-U1203a, 32.3초) 그대로: Trigger 인식 → FSM 이동(TV 시청 중 → TV 끄기) → FSM 이동(TV 시청 중 → TV 시청 끝) → 끄기 실행
  render(<SessionAgentTrace history="replay" rows={[
    traceRow("t", "Trigger 인식", "사람 앉아 있다 sofa 끝", "자리 떠남(소파)"),
    traceRow("m1", "FSM 이동", "TV 시청 중", "TV 끄기"),
    traceRow("m2", "FSM 이동", "TV 시청 중", "TV 시청 끝"),
    traceRow("x", "끄기 실행", "TV", "명령 수신", "TOOL"),
  ]} />);
  const lines = within(screen.getByRole("table", { name: "Agent Trace" })).getAllByRole("row").slice(1);
  expect(lines.map(r => [...r.querySelectorAll("td")].map(td => td.textContent))).toEqual([
    ["Trigger", "personsitting_onsofaend", "left seat(sofa)"],
    ["Select", "left seat(sofa)", "turn off tv"],
    ["State", "left seat(sofa)", "watching_tv done"],
    ["Do", "tv", "command_received"],
  ]);
  // 한 판단의 줄은 Trigger 줄 바로 뒤에 붙는다: 사이에 다른 줄이 있는 이동(LLM 상태 맞추기)은 따로 한 줄이고,
  // INPUT은 그 전 마지막 Trigger 이름이다
  expect(recentSessionTraceRows([
    traceRow("t0", "Trigger 인식", "사람1 입에 대고 있다 컵1 시작", "마시기 시작"),
    traceRow("m0", "사용자 FSM 판단", "대기", "음수 중"),
    traceRow("o", "가전 상태 변화", "TV", "켜짐", "OBSERVATION"),
    traceRow("a", "FSM 이동", "음수 중", "TV 시청 중"),
  ]).map(r => [r.name, r.input, r.output])).toEqual([
    ["Trigger 인식", "사람1 입에 대고 있다 컵1 시작", "마시기 시작"],
    ["사용자 FSM 판단", "마시기 시작", "음수 중"],
    ["가전 상태 변화", "TV", "켜짐"],
    ["사용자 FSM 판단", "마시기 시작", "TV 시청 중"],
  ]);
  // The archived action-only row supplies the selected task but no activity change.
  expect(recentSessionTraceRows([
    traceRow("t1", "Trigger 인식", "사람1 앉아 있다 소파1 끝", "자리 떠남(소파)"),
    traceRow("k", "FSM 이동", "TV 시청 중", "TV 끄기"),
  ]).map(r => [r.name, r.input, r.output])).toEqual([
    ["Trigger 인식", "사람1 앉아 있다 소파1 끝", "자리 떠남(소파)"],
    ["사용자 FSM 판단", "자리 떠남(소파)", "TV 끄기"],
  ]);
});

it("장면 그래프는 본 것만 보인다: 값이 「안 보임」인 속성 줄(비전 상태·내용물)은 내지 않고, 장소를 모르면 장소 칸이 비어 있다(「모름」 글 없음)", () => {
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
  expect([...lines.at(-1)!.querySelectorAll("td")].map(td => td.textContent)).toEqual(["State", "sat down(sofa)", "watching_tv ongoing"]);
});
