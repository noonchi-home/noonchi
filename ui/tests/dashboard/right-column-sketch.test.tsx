// 확정 시안(2026-12-03 사용자 「대시보드 이걸로 확정할게」, 사본 ui/tests/fixtures/right-column-sketch-1203.html)의 글이 실제 카드 글과 같다.
// 시안 장면(사람1이 의자1에 앉아 컵1을 입에 댐 → 마시기 시작 → 음수 중)을 같은 자료로 그려 장면 그래프 줄·Trigger 띠·Agent Trace 줄을 견준다.
// Agent Trace 줄은 앞서 찍은 기록(02·08)에 저장된 꼴 그대로 그린다(서버가 지금 쓰는 줄 글은 tests/right-column-sketch-trace.test.ts가 시안과 견준다).
// 시안을 바꾸면 사본도 바꾼다. 사본 글은 영어다(사용자 12-03 「원래 영어면 그냥 원래대로 영어로」: 현재 판단 카드 밖은 코드 원래 이름).
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen, within } from "@testing-library/react";
import type { SceneRelation } from "../../../src/contract/observe.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { sceneGraphRows } from "../../src/dashboard/scene-graph";
import { SceneGraphCard } from "../../src/dashboard/SceneGraphCard";
import { SessionAgentTrace } from "../../src/dashboard/SessionAgentTrace";

const sketch = new DOMParser().parseFromString(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/right-column-sketch-1203.html"), "utf8"), "text/html");
const text = (el: Element) => el.textContent!.trim();
const monitorCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/monitor-mascot.css"), "utf8");
/** monitor-mascot.css에서 그 선택자의 마지막 선언 값. */
function cssValue(selector: string, property: string) {
  const css = monitorCss.replace(/\/\*[\s\S]*?\*\//g, "");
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

/** 시안 장면의 VLM 답 둘: 앞 답(앉음·컵 놓임)과 지금 답(입에 댐이 새로 보임). */
const rel = (line: string): SceneRelation => {
  const [subject, relation, object, place] = line.split(" ") as [string, string, string, string];
  return { subject, relation, object, place };
};
let id = 1;
const answer = (offsetMs: number, lines: string[]): StoredNodeDelivery => ({ id: id++, event: "node_delivery", session: "sketch", seq: 1,
  from: "perception", to: "world", topic: "/perception/scene", issued_ms: offsetMs + 2000, received_ms: offsetMs + 2001, message: "사진 관찰 결과",
  scene_kind: "scene", frame_id: "f" + offsetMs, observed_ms: offsetMs, relations: lines.map(rel) });
const before = answer(1000, ["person sitting_on chair kitchen", "cup_1 placed_on dining_table kitchen"]);
const now = answer(3000, ["person sitting_on chair kitchen", "person mouth_on cup_1 kitchen", "cup_1 placed_on dining_table kitchen"]);

const latestTrigger: TraceRow = { id: "t", activity_id: "a", rev: 1, refs: {}, kind: "AGENT", name: "Trigger 인식",
  input: "사람 입에 대고 있다 컵1 시작", output: "마시기 시작", started_ms: null, ended_ms: null, state: "done" };

it("최신 한 행이 높이를 넘으면 키보드로 표를 스크롤해 끝까지 읽고 표 머리는 고정된다", () => {
  const style = document.createElement("style");
  style.textContent = monitorCss;
  document.head.append(style);
  try {
    render(<SessionAgentTrace rows={[latestTrigger]} />);
    const table = screen.getByRole("table", { name: "Agent Trace" });
    const viewport = table.parentElement!;
    expect(getComputedStyle(viewport).overflow).toBe("auto");
    expect(getComputedStyle(viewport).minHeight).toBe("0px");
    expect(table.tabIndex).toBe(0);
    table.focus();
    expect(table).toHaveFocus();
    const header = getComputedStyle(table.querySelector("thead")!);
    expect([header.position, header.top]).toEqual(["sticky", "0px"]);
    expect(table.querySelector("[aria-current=true]")).toHaveTextContent("drinking started");
  } finally { style.remove(); }
});

it("좁은 열에서 Trigger 칩 넷이 세로로 쌓여도 08의 61초에 남는 높이에 들어간다", () => {
  const style = document.createElement("style");
  style.textContent = monitorCss;
  document.head.append(style);
  try {
    // jsdom에는 배치가 없어 1280 화면에서 맞는 오른쪽 열 규칙을 직접 적용한다.
    const compact = [...style.sheet!.cssRules].find((rule): rule is CSSContainerRule =>
      rule instanceof CSSContainerRule && rule.containerName === "system-monitor" &&
      Number(/max-width:\s*(\d+)px/.exec(rule.containerQuery)?.[1]) >= 480);
    for (const rule of compact?.cssRules ?? []) style.sheet!.insertRule(rule.cssText, style.sheet!.cssRules.length);
    render(<SessionAgentTrace rows={[latestTrigger]} />);
    const table = screen.getByRole("table", { name: "Agent Trace" });
    const chips = table.querySelector<HTMLElement>("[data-graph-chips]")!;
    const padding = (el: Element) => {
      const css = getComputedStyle(el);
      return parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
    };
    // 08 실측에서 표 머리 위부터 카드 바닥까지 116px. 기존 머리 글 22px, 칩 글 18px, 노드·관계 칩은 1px 테두리.
    const chipHeight = [...chips.children].reduce((sum, chip) => sum + 18 + padding(chip) + (chip.hasAttribute("data-graph-change") ? 0 : 2), 0);
    const spacing = getComputedStyle(chips);
    const gap = parseFloat(spacing.rowGap === "normal" ? spacing.gap : spacing.rowGap);
    const row = 1 + padding(chips.closest("td")!) + chipHeight + (chips.children.length - 1) * gap;
    expect(chips.children).toHaveLength(4);
    expect(22 + padding(table.querySelector("th")!) + row).toBeLessThanOrEqual(116);
  } finally { style.remove(); }
});

it("Scene graph 카드: 제목·줄(칩 셋·changed 표·장소)·Trigger 띠 글이 확정 시안과 같다", () => {
  render(<SceneGraphCard rows={sceneGraphRows([before, now])} trigger={{ trigger: "drinking started", evidence: null }} />);
  const card = screen.getByRole("region", { name: "Scene graph" });
  const sketchCard = [...sketch.querySelectorAll(".card")].find(c => text(c.querySelector("h3")!) === "Scene graph")!;
  expect(text(card.querySelector("h2")!)).toBe(text(sketchCard.querySelector("h3")!));
  expect([...card.querySelectorAll("[data-scene-row]")].map(row =>
    [...row.querySelectorAll("[data-graph-node], [data-graph-relation], [data-graph-attribute], [data-scene-changed], [data-scene-place]")].map(text)))
    .toEqual([...sketchCard.querySelectorAll(".row")].map(row => [...row.children].map(text)));
  expect([...card.querySelector("[data-scene-trigger]")!.children].map(text)).toEqual([...sketchCard.querySelector(".trigger")!.children].map(text));
});

it("0번 스케치에서 장면 세 줄은 두 줄을 비워 두고 다섯째 줄 아래에 고정 높이 Trigger 띠를 둔다", () => {
  render(<SceneGraphCard rows={sceneGraphRows([before, now])} trigger={null} />);
  const list = screen.getByRole("list", { name: "Scene graph" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  expect(list.style.getPropertyValue("--scene-rows")).toBe("5");
  expect(cssValue(".monitor-scene-graph", "flex")).toBe("none");
  expect(cssValue(".monitor-scene-rows", "display")).toBe("grid");
  expect(cssValue(".monitor-scene-rows", "grid-template-rows"))
    .toBe("repeat(var(--scene-rows), calc(var(--text-label--line-height) + 24px + 3 * var(--ppt-table-rule)))");
  expect(list.nextElementSibling).toHaveAttribute("data-scene-trigger");
  expect(cssValue(".monitor-scene-graph [data-scene-trigger]", "height")).toBe("calc(var(--text-label--line-height) + 20px)");
});

it("Agent Trace 카드: 앞서 찍은 기록의 Trigger 인식·FSM 이동·목표 준비 줄도 KIND·NAME·INPUT(칩)·OUTPUT 글이 확정 시안과 같다(기록된 한국어 글은 원래 이름으로)", () => {
  // 08 기록에 저장된 꼴: 근거의 사람은 번호 없이, 상태 이동 줄은 옛 이름 「FSM 이동」과 입력 그때 상태,
  // 미리 계획은 「목표 준비」 줄(작성 중 → 준비됨), 그 사이 LLM 계획 작성 줄
  const row = (id: string, name: string, input: string, output: string, kind: TraceRow["kind"] = "AGENT"): TraceRow => ({ id, activity_id: "a", rev: 1, refs: {}, kind,
    name, input, output, started_ms: null, ended_ms: null, state: "done" });
  render(<SessionAgentTrace rows={[row("t", "Trigger 인식", "사람 입에 대고 있다 컵1 시작", "마시기 시작"), row("m", "FSM 이동", "대기", "음수 중"),
    row("g1", "목표 준비", "컵 1 · 거실·복도 식탁", "미리 계획 작성 중"), row("llm", "실행 계획 작성", "선택 행동 · 집 상태", "응답 받음", "LLM"),
    row("g2", "목표 준비", "컵 1 · 거실·복도 식탁", "미리 만든 계획 준비됨")]} />);
  const table = screen.getByRole("table", { name: "Agent Trace" });
  const sketchTable = sketch.querySelector(".trace")!;
  expect(within(table).getAllByRole("columnheader").map(text)).toEqual([...sketchTable.querySelectorAll("th")].map(text));
  // 칸 글: 칩이 있는 칸은 칩 글을 차례대로(시안의 .chip·.tag, 화면의 그래프 칩)
  const cells = (row: Element, chips: string) => [...row.querySelectorAll("td")].map(td =>
    td.querySelector(chips) ? [...td.querySelectorAll(chips)].map(text).join("|") : text(td));
  const shown = within(table).getAllByRole("row").slice(1).map(row => cells(row, "[data-graph-node], [data-graph-relation], [data-graph-change]"));
  const drawn = [...sketchTable.querySelectorAll("tbody tr")].map(row => cells(row, ".chip, .tag"));
  // 시안 세 줄: Trigger → User FSM → Plan ready(미리 만든 계획이 준비된 때 한 줄)
  expect(drawn).toHaveLength(3);
  expect(shown).toEqual(drawn);
});

const widths = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/trace-widths-1920.json"), "utf8")) as
  { table: number; padding: number; words: Record<"KIND" | "NAME" | "OUTPUT", Record<string, number>>; input: { text: Record<string, number>; chips: Record<string, number> } };
/** 칸에 나오는 가장 긴 낱말 + 칸 안쪽 여백(px). */
const fitted = (name: "KIND" | "NAME" | "OUTPUT") => Math.ceil(Math.max(...Object.values(widths.words[name]))) + widths.padding;

it("Agent Trace 열 너비는 고정이다: KIND·NAME·OUTPUT은 그 칸에 나오는 가장 긴 낱말 + 칸 여백, INPUT은 남는 너비 전부. 줄 글이 바뀌어도 열 선언이 같다(control 12-03)", () => {
  expect(cssValue(".monitor-trace-table", "table-layout")).toBe("fixed");
  // 1920 폭 렌더 기록에서 잰 가장 긴 낱말: KIND 「EXECUTION」, NAME 「activity_result」, OUTPUT 「command_received」
  for (const name of ["KIND", "NAME", "OUTPUT"] as const)
    expect([name, cssValue(`.monitor-trace-table col[data-trace-col="${name}"]`, "width")]).toEqual([name, `${fitted(name)}px`]);
  expect(cssValue('.monitor-trace-table col[data-trace-col="INPUT"]', "width")).toBeUndefined();
  const row = (id: string, input: string, output: string): TraceRow => ({ id, activity_id: "a", rev: 1, refs: {}, kind: "AGENT",
    name: "사용자 FSM 판단", input, output, started_ms: null, ended_ms: null, state: "done" });
  const cols = () => [...screen.getByRole("table", { name: "Agent Trace" }).querySelectorAll("colgroup > col")].map(c => c.getAttribute("data-trace-col") + "|" + c.getAttribute("style"));
  const view = render(<SessionAgentTrace rows={[row("a", "마시기 시작", "음수 중")]} />);
  const short = cols();
  expect(short).toEqual(["KIND|null", "NAME|null", "INPUT|null", "OUTPUT|null"]);
  view.rerender(<SessionAgentTrace rows={[row("b", "자리 떠남(소파)", "TV 시청 끝")]} />);
  expect(cols()).toEqual(short);
});

it("Agent Trace 글은 낱말 중간에서 끊기지 않고 잘리지 않는다: OUTPUT은 낱말 사이에서만 줄을 바꾸고, INPUT 글은 남는 너비에 들며, 칸보다 긴 칩 셋만 칩 사이에서 둘째 줄로 내린다(control 12-03)", () => {
  const cell = { KIND: ".monitor-trace-table td:first-child:not([colspan])", td: ".monitor-trace-table td", OUTPUT: ".monitor-trace-table td:nth-child(4)" };
  // KIND·NAME은 가장 긴 낱말이 드는 칸이라 한 줄이다
  expect([cssValue(cell.KIND, "white-space"), cssValue(cell.KIND, "word-break"), cssValue(cell.KIND, "overflow-wrap")]).toEqual(["nowrap", "keep-all", undefined]);
  expect(cssValue(cell.td, "white-space")).toBe("nowrap");
  // OUTPUT은 낱말 사이에서만 줄을 바꾼다: 낱말 안에서 끊는 선언(overflow-wrap anywhere·break-word, word-break break-all)이 없다
  expect([cssValue(cell.OUTPUT, "white-space"), cssValue(cell.OUTPUT, "word-break"), cssValue(cell.OUTPUT, "overflow-wrap")]).toEqual(["normal", "keep-all", undefined]);
  // INPUT 칸 = 표 너비 − 세 칸. 칩 없는 INPUT 글은 한 줄로 든다
  const room = widths.table - fitted("KIND") - fitted("NAME") - fitted("OUTPUT") - widths.padding;
  expect(Object.entries(widths.input.text).filter(([, px]) => px > room)).toEqual([]);
  // 칸보다 긴 칩 셋(1920 폭 관계 근거 줄)은 칩 사이에서 둘째 줄로 내린다. 칩 글은 칩 안에서 나뉘지 않는다(Status whitespace-nowrap)
  expect(Object.values(widths.input.chips).some(px => px > room)).toBe(true);
  expect(cssValue(".monitor-trace-table .monitor-graph-chips", "flex-wrap")).toBe("wrap");
  for (const selector of new Set(Object.values(cell))) {
    expect(cssValue(selector, "overflow")).toBeUndefined();
    expect(cssValue(selector, "text-overflow")).toBeUndefined();
  }
});
