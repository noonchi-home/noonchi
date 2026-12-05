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
  { table: number; words: Record<"KIND" | "NAME" | "OUTPUT", Record<string, number>>; input: { text: Record<string, number>; chips: Record<string, number> } };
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

it("1920에서 KIND·NAME을 줄여도 긴 단어가 들어가고 OUTPUT은 175px이며 INPUT의 관계 칩과 시작·끝 표가 한 줄에 들어간다", () => {
  const table = traceAt(711);
  const kind = columnWidth(table, "KIND", widths.table);
  const name = columnWidth(table, "NAME", widths.table);
  const output = columnWidth(table, "OUTPUT", widths.table);
  const [kindCell, nameCell, inputCell] = table.tBodies[0]!.rows[0]!.cells;
  expect(getComputedStyle(table).tableLayout).toBe("fixed");
  expect(getComputedStyle(table.querySelector('col[data-trace-col="INPUT"]')!).width).toBe("auto");
  expect(output).toBe(175);
  expect.soft(kind).toBeLessThan(95);
  expect.soft(name).toBeLessThan(135);
  expect(kind - horizontalPadding(kindCell!)).toBeGreaterThanOrEqual(Math.max(...Object.values(widths.words.KIND)));
  expect(name - horizontalPadding(nameCell!)).toBeGreaterThanOrEqual(Math.max(...Object.values(widths.words.NAME)));

  const room = widths.table - kind - name - output - horizontalPadding(inputCell!);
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

it("1280에서 긴 KIND·NAME·INPUT은 셀 안에서 줄바꿈하고, INPUT보다 긴 칩은 칩 안에서도 이어 읽을 수 있다", () => {
  const table = traceAt(468);
  const [kind, name, input] = table.tBodies[0]!.rows[1]!.cells;
  expect([kind!.textContent, name!.textContent, input!.textContent]).toEqual(["EXECUTION", "activity_result", "person.place → not_visible"]);
  // 1280 화면에서 오른쪽 열 468px, 테두리와 양쪽 3% 여백을 뺀 표는 약 438px.
  const tableWidth = 438;
  const fixedWidth = ["KIND", "NAME", "OUTPUT"].reduce((sum, col) => sum + columnWidth(table, col, tableWidth), 0);
  expect.soft(tableWidth - fixedWidth - horizontalPadding(input!)).toBeGreaterThanOrEqual(widths.input.text["left seat(chair)"]!);
  for (const cell of [kind!, name!, input!]) {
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
