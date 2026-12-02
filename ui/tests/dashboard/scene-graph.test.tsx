import { expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen, within } from "@testing-library/react";
import type { ManualDecision, ManualEntry, ManualObservation, ManualSnapshot, ManualState } from "../../../src/contract/manual-learning.ts";
import type { SceneRelation } from "../../../src/contract/observe.ts";
import { personChange } from "../../src/dashboard/manual-timeline";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import { SCENE_MAX, sceneGraphRows } from "../../src/dashboard/scene-graph";
import { TRACE_ROWS } from "../../src/dashboard/session-trace";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";
import { SceneGraphCard } from "../../src/dashboard/SceneGraphCard";
import { ManualSessionPane, type SessionController } from "../../src/dashboard/ManualSessionPane";

// 04 남은 컵 정리의 gpt-5.5 B 실제 답(work/vlm-ab-1202/results/04-B-none.jsonl, 근거 사진 시각 offsetMs).
const rel = (line: string): SceneRelation => {
  const [subject, relation, object, place] = line.split(" ") as [string, string, string, string];
  return { subject, relation, object, place };
};
const answers04: Record<number, SceneRelation[]> = {
  28003: ["person_1 sitting_on chair dining_table", "person_1 holding bottle_1 hand", "person_1 looking_at bottle_1 dining_table",
    "cup_1 placed_on dining_table dining_table", "bottle_1 placed_on dining_table dining_table"].map(rel),
  29538: ["person_1 sitting_on chair dining_table", "person_1 holding cup_1 hand", "person_1 looking_at cup_1 dining_table",
    "cup_1 placed_on none hand", "bottle_1 placed_on none dining_table"].map(rel),
  29972: ["person_1 sitting_on chair dining_table", "person_1 holding cup_1 dining_table", "person_1 mouth_on cup_1 dining_table",
    "cup_1 placed_on none hand", "bottle_1 placed_on none dining_table"].map(rel),
  30005: ["person_1 sitting_on chair dining_table", "person_1 holding cup_1 hand", "person_1 mouth_on cup_1 dining_table",
    "bottle_1 placed_on dining_table dining_table"].map(rel),
  40773: ["cup_1 placed_on dining_table dining_table", "bottle_1 placed_on dining_table dining_table"].map(rel),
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
const cells = (rows: ReturnType<typeof sceneGraphRows>) => rows?.map(r => [r.subject, r.relation, r.object, r.place, r.changed]);

it("장면 그래프 줄은 받은 가장 최근 장면 답의 관계이고 답이 올 때마다 그 답으로 바뀐다", () => {
  expect(sceneGraphRows([other(1)])).toBeNull();
  const first = answer(28003), second = answer(29538), third = answer(29972);
  // 같은 답이 두 곳에 전달돼도 한 답이다: 앞 답은 사진이 다른 답이다
  const through = [first, answer(28003, undefined, "recorder"), other(2), second, answer(29538, undefined, "recorder")];
  expect(cells(sceneGraphRows(through, 9))).toEqual([
    ["사람", "앉아 있음", "의자", "식탁", false],
    ["사람", "들고 있음", "컵", "손", true],
    ["사람", "봄", "컵", "식탁", true],
    ["컵", "놓여 있음", "—", "손", true],
    ["병", "놓여 있음", "—", "식탁", true],
  ]);
  // 다음 답(약 2초 뒤)이 오면 그 답의 관계로 바뀌고, 그 앞 답에 없던 관계에만 「바뀜」이 붙는다
  expect(cells(sceneGraphRows([...through, other(3), third], 9))).toEqual([
    ["사람", "앉아 있음", "의자", "식탁", false],
    ["사람", "들고 있음", "컵", "식탁", true],
    ["사람", "입에 댐", "컵", "식탁", true],
    ["컵", "놓여 있음", "—", "손", false],
    ["병", "놓여 있음", "—", "식탁", false],
  ]);
  // 앞 답이 없으면 모든 관계가 새로 본 관계다
  expect(sceneGraphRows([first], 9)?.every(r => r.changed)).toBe(true);
});

it("넘치면 바뀐 관계 → 사람 관계 → 물건 관계 차례로 남기고, 남긴 줄은 답의 차례대로 둔다", () => {
  const before = answer(0, ["cup_1 placed_on dining_table dining_table", "person_1 sitting_on chair dining_table"].map(rel));
  const now = answer(1, ["bottle_1 placed_on dining_table dining_table", "cup_1 placed_on dining_table dining_table",
    "person_1 sitting_on chair dining_table", "tv_1 screen_on none living_room", "person_1 looking_at tv_1 living_room",
    "camera_holder holding cup_2 hand"].map(rel));
  // 바뀜: 병·TV·봄·폰을 든 사람(넷), 그다음 사람 관계(앉아 있음), 마지막 물건 관계(컵 놓임)
  expect(cells(sceneGraphRows([before, now], 4))).toEqual([
    ["병", "놓여 있음", "식탁", "식탁", true],
    ["TV", "화면 켜짐", "—", "거실", true],
    ["사람", "봄", "TV", "거실", true],
    ["폰을 든 사람", "들고 있음", "컵", "손", true],
  ]);
  expect(cells(sceneGraphRows([before, now], 5))).toEqual([
    ["병", "놓여 있음", "식탁", "식탁", true],
    ["사람", "앉아 있음", "의자", "식탁", false],
    ["TV", "화면 켜짐", "—", "거실", true],
    ["사람", "봄", "TV", "거실", true],
    ["폰을 든 사람", "들고 있음", "컵", "손", true],
  ]);
  expect(sceneGraphRows([before, now], 6)?.map(r => r.subject)).toEqual(["병", "컵", "사람", "TV", "사람", "폰을 든 사람"]);
});

it("카드 크기는 고정이다: 관계 수와 상관없이 같은 줄 자리 수와 트리거 줄 하나를 그린다", () => {
  const shape = () => {
    const card = screen.getByRole("region", { name: "장면 그래프" });
    return [within(card).getAllByRole("row").length, card.querySelectorAll("[data-scene-trigger]").length];
  };
  const view = render(<SceneGraphCard rows={null} change={null} />);
  const empty = shape();
  expect(empty).toEqual([SCENE_MAX + 1, 1]);
  expect(screen.getByText("장면 답 없음")).toBeInTheDocument();
  const many = sceneGraphRows([answer(29972), answer(30005)]);
  view.rerender(<SceneGraphCard rows={many} change={{ signal: "drinking", from: null, to: "drinking" }} />);
  expect(shape()).toEqual(empty);
  view.rerender(<SceneGraphCard rows={sceneGraphRows([answer(40773)])} change={null} />);
  expect(shape()).toEqual(empty);
});

it("표 칸은 주어·관계·대상·장소이고 바뀐 관계에 「바뀜」이 붙는다", () => {
  render(<SceneGraphCard rows={sceneGraphRows([answer(29972), answer(30005)])} change={null} />);
  const card = screen.getByRole("region", { name: "장면 그래프" });
  expect(within(card).getAllByRole("columnheader").map(c => c.textContent)).toEqual(["주어", "관계", "대상", "장소"]);
  const rows = within(card).getAllByRole("row").slice(1).filter(r => r.hasAttribute("data-scene-row"));
  expect(rows.map(r => within(r).getAllByRole("cell").map(c => c.textContent))).toEqual([
    ["사람", "앉아 있음", "의자", "식탁"],
    ["사람", "들고 있음", "컵", "손바뀜"],
    ["사람", "입에 댐", "컵", "식탁"],
    ["병", "놓여 있음", "식탁", "식탁바뀜"],
  ]);
  expect(rows.map(r => r.hasAttribute("data-changed"))).toEqual([false, true, false, true]);
});

it("장면 그래프 카드는 남는 높이에 들어가는 만큼 줄 자리를 두고, 넘치면 바뀐 → 사람 → 물건 차례로 남긴다(트리거 줄은 늘 보인다)", () => {
  // jsdom에는 배치가 없다: 카드 글 높이 = 머리 60px + 줄 자리마다 30px + 트리거 줄 20px, 카드가 보여 주는 높이는 다섯 줄 자리만큼
  const room = 60 + 5 * 30 + 20;
  const card = (el: Element) => el.classList.contains("monitor-scene-graph");
  const scroll = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return card(this) ? 60 + this.querySelectorAll("tbody tr").length * 30 + 20 : 0;
  });
  const client = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
    return card(this) ? room : 0;
  });
  const slots = () => screen.getByRole("region", { name: "장면 그래프" }).querySelectorAll("tbody tr").length;
  const subjects = () => [...document.querySelectorAll("[data-scene-row]")].map(r => r.querySelector("td")!.textContent);
  try {
    const before = answer(0, ["cup_1 placed_on dining_table dining_table", "person_1 sitting_on chair dining_table"].map(rel));
    const now = answer(1, ["bottle_1 placed_on dining_table dining_table", "cup_1 placed_on dining_table dining_table",
      "person_1 sitting_on chair dining_table", "tv_1 screen_on none living_room", "person_1 looking_at tv_1 living_room",
      "camera_holder holding cup_2 hand"].map(rel));
    const view = render(<SceneGraphCard rows={sceneGraphRows([before, now])} change={{ signal: "drinking", from: null, to: "drinking" }} />);
    expect(slots()).toBe(5);
    // 여섯 관계 중 앞 답에도 있던 물건 관계(컵 놓임)를 뺀다
    expect(subjects()).toEqual(["병", "사람", "TV", "사람", "폰을 든 사람"]);
    expect(document.querySelector("[data-scene-trigger]")).toHaveTextContent("마시기 시작");
    // 관계가 줄어도 줄 자리 수는 그대로다
    view.rerender(<SceneGraphCard rows={sceneGraphRows([answer(40773)])} change={null} />);
    expect(slots()).toBe(5);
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

it("트리거 줄: 사용자 FSM이 바뀐 때(근거 사진 시각)부터 다음 바뀜까지 그 신호와 전·후 상태를 둔다", () => {
  const at = (seconds: number) => personChange(entries04, { url, seconds }, range);
  expect(at(8)).toBeNull();
  expect(at(30)).toEqual({ signal: "drinking", from: null, to: "drinking" });
  // 바뀌지 않은 관찰(식탁의 컵)이 와도 다음 바뀜까지 남는다
  expect(at(39)).toEqual({ signal: "drinking", from: null, to: "drinking" });
  expect(at(41)).toEqual({ signal: "cup_left", from: "drinking", to: "drink_ended" });
  expect(at(63)).toEqual({ signal: "cup_left", from: "drinking", to: "drink_ended" });
  // 실시간은 기록 차례대로 본다
  expect(personChange(entries04.slice(0, 3))).toEqual({ signal: "drinking", from: null, to: "drinking" });
  expect(personChange(entries04)).toEqual({ signal: "cup_left", from: "drinking", to: "drink_ended" });
  expect(personChange([earlier])).toBeNull();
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
    live: false, playing: false, error: "", traceRows: [], phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: seconds * 1000,
    clipStartMs: CLIP_START, clipRange: range, seek: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  } as SessionController;
}

it("오른쪽 열 차례는 상태 → 장면 그래프 → Agent Trace → Node Bus → 현재 판단이고, 04 30·41초에 트리거 줄이 바뀐다", () => {
  const view = render(<ManualSessionPane session={controller(30, [answer(28003), answer(29538), answer(29972), answer(30005)])} />);
  const column = document.querySelector("[data-system-state]")!;
  expect([...column.children].map(el => el.getAttribute("aria-label") ?? el.querySelector("[aria-label]")?.getAttribute("aria-label")))
    .toEqual(["현재 상태", "장면 그래프", "Agent Trace", "Node Bus", "현재 판단"]);
  const trigger = () => document.querySelector("[data-scene-trigger]")!;
  expect(trigger()).toHaveTextContent("마시기 시작 → 사용자 FSM 대기 → 음수 중");
  expect(trigger().querySelector("[data-trigger-signal]")).toHaveTextContent("마시기 시작");
  expect(trigger().querySelector("[data-trigger-from]")).toHaveTextContent("대기");
  expect(trigger().querySelector("[data-trigger-to]")).toHaveTextContent("음수 중");
  expect(within(screen.getByRole("region", { name: "장면 그래프" })).getByText("입에 댐")).toBeInTheDocument();
  view.rerender(<ManualSessionPane session={controller(41, [answer(30005), answer(40773)])} />);
  expect(trigger()).toHaveTextContent("컵 두고 떠남 → 사용자 FSM 음수 중 → 음수 끝");
  expect(within(screen.getByRole("region", { name: "장면 그래프" })).queryByText("입에 댐")).toBeNull();
  // 바뀜이 없던 앞(8초)은 빈 트리거 줄이다
  view.rerender(<ManualSessionPane session={controller(8, [])} />);
  expect(trigger()).toHaveTextContent(/^$/);
});

// control 12-02: 트리거는 신호의 사건 이름이다. 이름은 화면 낱말 표(WORDS.manual.signals) 한 곳에만 둔다.
const EVENT_NAMES: [ManualObservation["signal"], string][] = [
  ["drinking", "마시기 시작"], ["drink_finished", "마시기 끝"], ["cup_left", "컵 두고 떠남"], ["cup_reused", "같은 컵 다시 씀"],
  ["cup_in_sink", "컵 싱크대에 놓임"], ["watching", "시청 시작"], ["viewer_left", "시청 자리 떠남"], ["viewing_area_empty", "시청 자리 빔"],
  ["tv_on", "TV 켜짐"], ["tv_off", "TV 꺼짐"],
];

it("트리거 줄은 신호의 사건 이름을 쓰고, 그 이름은 화면 코드 한 곳에만 있다", () => {
  const view = render(<SceneGraphCard rows={null} change={null} />);
  for (const [signal, name] of EVENT_NAMES) {
    view.rerender(<SceneGraphCard rows={null} change={{ signal, from: null, to: "drinking" }} />);
    expect(document.querySelector("[data-trigger-signal]")).toHaveTextContent(new RegExp(`^${name}$`));
  }
  const src = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []);
  const code = files(src).map(file => readFileSync(file, "utf8"));
  for (const [, name] of EVENT_NAMES.filter(([s]) => s !== "tv_on" && s !== "tv_off"))
    expect(code.filter(text => text.includes(`"${name}"`)), name).toHaveLength(1);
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

/** monitor-mascot.css에서 그 선택자(쉼표로 나눈 한 조각)의 마지막 선언 값. */
function cssValue(selector: string, property: string) {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/monitor-mascot.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  let value: string | undefined;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1]!.split(",").some(part => part.trim() === selector)) continue;
    for (const d of m[2]!.split(";")) {
      const [name, ...rest] = d.split(":");
      if (name?.trim() === property) value = rest.join(":").trim();
    }
  }
  return value;
}

it("Agent Trace 카드는 세 줄(줄마다 두 줄로 접혀도)에 맞춘 고정 높이이고, 남는 높이는 장면 그래프 카드가 쓴다", () => {
  expect(TRACE_ROWS).toBe(3);
  render(<SessionAgentTrace rows={[]} />);
  expect(screen.getByRole("region", { name: "Agent Trace" }).style.getPropertyValue("--trace-rows")).toBe(String(TRACE_ROWS));
  // 카드는 늘지 않고, 표 자리는 머리 한 줄 + 줄 수 × 두 줄 높이로 고정이다
  expect(cssValue(".monitor-agent-trace", "flex")).toBe("0 0 auto");
  expect(cssValue(".monitor-agent-trace > div", "height")).toMatch(/var\(--trace-rows\)\s*\*\s*\(\s*2\s*\*/);
  // 장면 그래프 카드가 열의 남는 높이를 받는다
  expect(cssValue(".monitor-scene-graph", "flex")).toBe("1 1 0");
  expect(cssValue(".monitor-scene-graph", "min-height")).toBe("0");
  // 표를 감싼 칸(Table 부품의 overflow-auto 칸)은 줄어 안에서 스크롤하지 않는다: 넘침이 카드로 올라와야 줄 자리 수를 맞춘다
  expect(cssValue(".monitor-scene-graph > div", "flex")).toBe("none");
  expect(cssValue(".monitor-scene-graph > div", "overflow")).toBe("visible");
});
