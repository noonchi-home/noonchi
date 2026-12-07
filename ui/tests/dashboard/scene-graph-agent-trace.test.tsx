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

const text = (el: Element) => el.textContent!.trim();
const monitorCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/monitor-mascot.css"), "utf8");
/** jsdom에는 배치가 없어 지정한 오른쪽 열 너비에 맞는 컨테이너 규칙을 직접 적용한다. */
function applyContainerWidth(sheet: CSSStyleSheet, width: number) {
  for (const rule of [...sheet.cssRules]) {
    if (!(rule instanceof CSSContainerRule) || rule.containerName !== "system-monitor") continue;
    const max = /max-width:\s*(\d+)px/.exec(rule.containerQuery);
    if (max && width <= Number(max[1]))
      for (const nested of rule.cssRules) sheet.insertRule(nested.cssText, sheet.cssRules.length);
  }
}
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

const rel = (line: string): SceneRelation => {
  const [subject, relation, object, place] = line.split(" ") as [string, string, string, string];
  return { subject, relation, object, place };
};
let id = 1;
const answer = (offsetMs: number, lines: string[]): StoredNodeDelivery => ({ id: id++, event: "node_delivery", session: "drinking", seq: 1,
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

it("fits four wrapped trigger chips and the header within the available height", () => {
  const style = document.createElement("style");
  style.textContent = monitorCss;
  document.head.append(style);
  try {
    applyContainerWidth(style.sheet!, 480);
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

it("shows scene relations, marks the new drinking relation, and displays the trigger", () => {
  render(<SceneGraphCard rows={sceneGraphRows([before, now])} trigger={{ trigger: "drinking started", evidence: null }} />);
  const card = screen.getByRole("region", { name: "Scene graph" });
  expect(within(card).getByRole("heading", { name: "Scene graph" })).toBeVisible();
  expect([...card.querySelectorAll("[data-scene-row]")].map(row =>
    [...row.querySelectorAll("[data-graph-node], [data-graph-relation], [data-graph-attribute], [data-scene-changed], [data-scene-place]")].map(text)))
    .toEqual([
      ["person", "sitting_on", "chair", "kitchen"],
      ["person", "mouth_on", "cup_1", "changed", "kitchen"],
      ["cup_1", "placed_on", "dining_table", "kitchen"],
    ]);
  expect([...card.querySelector("[data-scene-trigger]")!.children].map(text)).toEqual(["Trigger", "drinking started"]);
});

it("reserves five scene rows above the fixed-height trigger strip", () => {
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

it("shows trigger evidence, the new state, and the ready plan from recorded trace rows", () => {
  const row = (id: string, name: string, input: string, output: string, kind: TraceRow["kind"] = "AGENT"): TraceRow => ({ id, activity_id: "a", rev: 1, refs: {}, kind,
    name, input, output, started_ms: null, ended_ms: null, state: "done" });
  render(<SessionAgentTrace rows={[row("t", "Trigger 인식", "사람 입에 대고 있다 컵1 시작", "마시기 시작"), row("m", "FSM 이동", "대기", "음수 중"),
    row("g1", "목표 준비", "컵 1 · 거실·복도 식탁", "미리 계획 작성 중"), row("llm", "실행 계획 작성", "선택 행동 · 집 상태", "응답 받음", "LLM"),
    row("g2", "목표 준비", "컵 치우기", "미리 만든 계획 준비됨")]} />);
  const table = screen.getByRole("table", { name: "Agent Trace" });
  expect(within(table).getAllByRole("columnheader").map(text)).toEqual(["NAME", "INPUT", "OUTPUT"]);
  const chipSelector = "[data-graph-node], [data-graph-relation], [data-graph-change]";
  const shown = within(table).getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell").map(cell => {
    const chips = [...cell.querySelectorAll(chipSelector)];
    return chips.length ? chips.map(text) : text(cell);
  }));
  expect(shown).toEqual([
    ["Trigger", ["person", "mouth_on", "cup_1", "start"], "drinking started"],
    ["State", "drinking started", "drinking ongoing"],
    ["Plan", "clear cup", "ready"],
  ]);
});

const widths = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/trace-widths-1920.json"), "utf8")) as
  { table: number; words: Record<"NAME" | "OUTPUT", Record<string, number>>; input: { text: Record<string, number>; chips: Record<string, number> } };
function traceAt(columnWidth: number) {
  const execution: TraceRow = { ...latestTrigger, id: "m", kind: "EXECUTION", name: "activity_result",
    input: "person.place → not_visible", output: "command_received" };
  const { container } = render(<><style>{monitorCss}</style><SessionAgentTrace rows={[latestTrigger, execution]} /></>);
  applyContainerWidth(container.querySelector("style")!.sheet!, columnWidth);
  return container.querySelector("table")!;
}

function horizontalPadding(el: Element) {
  const css = getComputedStyle(el);
  return parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
}

function columnWidth(table: HTMLTableElement, name: string, tableWidth: number) {
  const value = getComputedStyle(table.querySelector(`col[data-trace-col="${name}"]`)!).width;
  return value.endsWith("%") ? tableWidth * parseFloat(value) / 100 : parseFloat(value);
}

it("fits trace evidence on one line in the desktop layout", () => {
  const table = traceAt(711);
  expect(table.querySelectorAll("col")).toHaveLength(3);
  const name = columnWidth(table, "NAME", widths.table);
  const output = columnWidth(table, "OUTPUT", widths.table);
  const inputCell = table.tBodies[0]!.rows[0]!.cells[1]!;
  expect(getComputedStyle(table).tableLayout).toBe("fixed");
  expect(getComputedStyle(table.querySelector('col[data-trace-col="INPUT"]')!).width).toBe("auto");
  expect(output).toBe(175);
  expect(name).toBeLessThanOrEqual(88);

  const room = widths.table - name - output - horizontalPadding(inputCell!);
  expect(room).toBeGreaterThanOrEqual(widths.table - 88 - 175 - horizontalPadding(inputCell!));
  const group = inputCell!.querySelector("[data-graph-chips]")!;
  const spacing = getComputedStyle(group);
  const gap = parseFloat(spacing.columnGap === "normal" ? spacing.gap : spacing.columnGap);
  // 캡처 측정 당시 좌우 여백은 칩 셋이 각각 24px, 시작·끝 표가 16px이고 간격은 세 번에 6px씩이었다.
  const oldSpacing = 3 * 24 + 16 + 3 * 6;
  const newSpacing = [...group.children].reduce((total, chip) => total + horizontalPadding(chip), 3 * gap);
  for (const [evidence, measured] of Object.entries(widths.input.chips))
    expect(measured - oldSpacing + newSpacing, evidence).toBeLessThanOrEqual(room);
  expect(Math.max(...Object.values(widths.input.text))).toBeLessThanOrEqual(room);
});

it("Trace가 빈 상태에서 긴 관계 행으로 바뀌어도 표 머리와 열 너비를 유지한다", () => {
  const contents = (rows: TraceRow[]) => <><style>{monitorCss}</style><SessionAgentTrace rows={rows} /></>;
  const view = render(contents([]));
  const table = view.container.querySelector("table")!;
  const header = table.tHead;
  const columns = () => [...table.querySelectorAll("col")].map(col => [col.dataset.traceCol, getComputedStyle(col).width]);
  const initial = columns();
  view.rerender(contents([latestTrigger]));
  expect(table.tHead).toBe(header);
  expect(columns()).toEqual(initial);
});

it("wraps long trace labels and chips in narrow columns", () => {
  const table = traceAt(468);
  const [name, input] = table.tBodies[0]!.rows[1]!.cells;
  expect(name!).toHaveTextContent("Result");
  expect([...input!.querySelectorAll('[data-slot="status"]')].map(el => el.textContent)).toEqual(["person", "place", "not_visible"]);
  // 1280 화면에서 오른쪽 열 468px, 테두리와 양쪽 3% 여백을 뺀 표는 약 438px.
  const tableWidth = 438;
  expect(columnWidth(table, "NAME", tableWidth)).toBeLessThanOrEqual(tableWidth * 0.16);
  const fixedWidth = ["NAME", "OUTPUT"].reduce((sum, col) => sum + columnWidth(table, col, tableWidth), 0);
  expect.soft(tableWidth - fixedWidth - horizontalPadding(input!)).toBeGreaterThanOrEqual(widths.input.text["left seat(chair)"]!);
  for (const cell of [name!, input!]) {
    const css = getComputedStyle(cell);
    expect([css.whiteSpace, css.overflowWrap]).toEqual(["normal", "anywhere"]);
    expect(css.overflow).not.toBe("hidden");
    expect(css.textOverflow).not.toBe("ellipsis");
  }
  const group = table.querySelector("[data-graph-chips]")!;
  expect(getComputedStyle(group).flexWrap).toBe("wrap");
  for (const chip of group.children) {
    const css = getComputedStyle(chip);
    expect([css.maxWidth, css.whiteSpace, css.overflowWrap]).toEqual(["100%", "normal", "anywhere"]);
  }
});
