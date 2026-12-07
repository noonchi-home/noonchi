// 밤 자기반성 화면: 시안의 글 · 칸 비율 · 색을 실제 판본(resident-run-U1203a)으로 그리는지.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { paint, TWIN } from "../src/lib/tokens";
import { NightReflection, shapeOf, SPOTS } from "../src/dashboard/NightReflection";
import { nightView, type SessionRecord } from "../src/dashboard/night-view";
import session from "./fixtures/night-U1203a.json";

const record = session as unknown as SessionRecord;
/** 바뀐 전이와 빠진 전이의 빨간색: 공통 토큰 brand-portal(Line Draw SVG delivery 선). */
const MARK = paint({ ref: "brand-portal" }).color;
/** 그 밖의 선과 상태 원의 회색: 공통 토큰 roomEdge. */
const PLAIN = paint(TWIN.roomEdge).color;
const draw = (night: number) => render(<NightReflection view={nightView(record, night)!} />).container;
const box = (c: HTMLElement, side: string) => c.querySelector<HTMLElement>(`[data-box="${side}"]`)!;
const pathOf = (el: Element) => el.querySelector("path")!;
/** 전이 글: 상자(Status)는 「|」로, 상자 안 줄은 줄바꿈으로 잇는다. */
const chips = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>("[data-chips]"), (c) => Array.from(c.querySelectorAll("[data-slot=status]"),
  (s) => Array.from(s.querySelectorAll("[data-line]"), (l) => l.textContent).join("\n")).join("|"));

describe("NightReflection", () => {
  it("shows the TV vacancy transitions and both per-activity timer labels", () => {
    const revisions = record.versions.map(version => ({...version, fsm: { states: version.fsm.states.map(state => {
      if (state.id === "watching_tv ongoing") return { ...state, next: [{ on: ["left seat(sofa)"], to: "watching_tv done" }] };
      if (state.id === "watching_tv done") return { ...state, timerSec: 2, next: [
        { on: ["tv viewing area empty"], action: "Start_Timer", to: state.id },
        { on: ["tv vacancy interrupted"], action: "Stop_Timer", to: state.id },
        { on: ["Timeout"], action: "turn off tv", to: state.id },
      ] };
      return state.id === "drinking ongoing" && state.timerSec !== undefined ? { ...state, timerSec: 30 } : state;
    }) } }));
    const after = box(render(<NightReflection view={nightView({ ...record, versions: revisions }, 3)!} />).container, "after");
    expect(after.querySelector('[data-state="TV 시청 끝"]')).toHaveAttribute("data-timer", "타이머 2초");
    expect(after.querySelector('[data-state="음수 중"]')).toHaveAttribute("data-timer", "타이머 30초");
    expect([...after.querySelectorAll("[data-chips]")].map(node => [...node.querySelectorAll("[data-line]")].map(line => line.textContent).join(" ")))
      .toEqual(expect.arrayContaining(["자리 떠남(소파)", "시청 구역이 빔 / Start_Timer", "시청 대기 중단 / Stop_Timer", "Timeout / TV 끄기"]));
  });
  it("밤 자기반성 화면의 칸 크기: 1280×848 화면, 어제 · 오늘 FSM 칸 608×500, 기록 칸 1232×208", () => {
    const c = draw(3);
    expect(c.querySelector("main")).toHaveStyle({ width: "1280px", height: "848px" });
    expect(box(c, "before")).toHaveStyle({ left: "24px", top: "100px", width: "608px", height: "500px" });
    expect(box(c, "after")).toHaveStyle({ left: "648px", top: "100px", width: "608px", height: "500px" });
    expect(box(c, "events")).toHaveStyle({ left: "24px", top: "616px", width: "1232px", height: "208px" });
    for (const [id, [x, y]] of Object.entries(SPOTS)) {
      expect(box(c, "after").querySelector(`[data-state-label="${id}"]`)).toHaveStyle({ left: `${x}px`, top: `${y}px` });
    }
  });

  it("제목, 판본, 칸 머리, 기록 문구", () => {
    const c = draw(3);
    for (const t of ["밤 자기반성", "사용자 FSM · V2 → V3", "어제 FSM · V2", "오늘 FSM · V3", "3일 기록"]) expect(screen.getByText(t)).toBeInTheDocument();
    const events = box(c, "events");
    expect(Array.from(events.querySelectorAll("[data-take]"), (s) => s.getAttribute("data-take"))).toEqual(["05 이른 컵 정리", "06 빈 식탁에 복귀", "07 같은 컵 재사용"]);
    const seven = events.querySelector<HTMLElement>('[data-take="07 같은 컵 재사용"]')!;
    expect(Array.from(seven.querySelectorAll("[data-row]"), (r) => Array.from(r.children, (x) => x.textContent))).toEqual([
      ["0:30", "자리 떠남(의자) / 컵 치우기"], ["0:51", "사람 나타남"], ["1:02", "컵 치우기 취소"], ["1:08", "마시기 시작"]]);
  });

  it("V2 → V3 오늘 그림: 자기 고리 둘 · Timeout / 컵 치우기는 빨강, 이어진 전이는 회색, 음수 중 타이머 16초는 빨간 테두리", () => {
    const after = box(draw(3), "after");
    const edges = Array.from(after.querySelectorAll<HTMLElement>("[data-edge]"));
    expect(edges.map((e) => [e.dataset.kind, e.dataset.mark ?? null])).toEqual([
      ["straight", null], ["loopTop", "new"], ["loopLeft", "new"], ["top", "new"], ["straight", null], ["back", null]]);
    for (const e of edges) {
      const p = pathOf(e);
      expect([p.getAttribute("stroke"), p.getAttribute("stroke-width"), p.hasAttribute("stroke-dasharray")])
        .toEqual(e.dataset.mark ? [MARK, "2.5", false] : [PLAIN, "1.5", false]);
    }
    expect(chips(after)).toEqual(["자리 떠남(소파) / TV 끄기", "자리 떠남(의자) / Start_Timer", "앉음(의자) · 사람 나타남\n/ Stop_Timer",
      "Timeout / 컵 치우기", "컵을 싱크대에 넣음", "마시기 시작 · 컵을 듦"]);
    const marked = Array.from(after.querySelectorAll<HTMLElement>("[data-chips]")).filter((_, i) => edges[i]!.dataset.mark);
    expect(marked.flatMap((c) => Array.from(c.querySelectorAll<HTMLElement>("[data-slot=status]"), (s) => s.dataset.variant))).toEqual(["brand", "brand", "brand"]);
    const timer = after.querySelector<HTMLElement>("[data-timer]")!;
    expect([timer.dataset.state, timer.dataset.timer, pathOf(timer).getAttribute("stroke") === MARK]).toEqual(["음수 중", "타이머 16초", true]);
    expect(within(after.querySelector<HTMLElement>('[data-state-label="음수 중"]')!).getByText("타이머 16초")).toBeInTheDocument();
  });

  it("V2 → V3 오늘 그림: 시청 중 화살표(음수 중 → TV 시청 중)는 빨강 선과 빨강 글 「TV 켜짐 · 앉음(소파) / 치우기(컵)」로 더해지고 다른 전이 수는 그대로다", () => {
    const watch = { on: ["tv on", "sat down(sofa)"], when: ["tv on", "sat down(sofa)"], action: "clear cup", to: "watching_tv ongoing" };
    const versions = record.versions.map((v) => (v.version !== 3 ? v : { ...v, fsm: { states: v.fsm.states.map((x) => (x.id === "drinking ongoing" ? { ...x, next: [...x.next, watch] } : x)) } }));
    const after = box(render(<NightReflection view={nightView({ ...record, versions }, 3)!} />).container, "after");
    const edges = Array.from(after.querySelectorAll<HTMLElement>("[data-edge]"));
    expect(edges).toHaveLength(7);
    const rise = edges.at(-1)!;
    expect([rise.dataset.kind, rise.dataset.mark, pathOf(rise).getAttribute("stroke") === MARK, pathOf(rise).getAttribute("stroke-width")]).toEqual(["rise", "new", true, "2.5"]);
    const chip = after.querySelectorAll<HTMLElement>("[data-chips]")[6]!;
    expect(Array.from(chip.querySelectorAll<HTMLElement>("[data-slot=status]"), (x) => [x.textContent, x.dataset.variant])).toEqual([["TV 켜짐 · 앉음(소파) / 치우기(컵)", "brand"]]);
  });

  it("두 줄 전이 글(앉음(의자) · 사람 나타남 / Stop_Timer)은 상자 하나에 두 줄이다", () => {
    const after = box(draw(3), "after");
    const loop = after.querySelectorAll<HTMLElement>("[data-chips]")[2]!;
    const boxes = loop.querySelectorAll<HTMLElement>("[data-slot=status]");
    expect(boxes).toHaveLength(1);
    expect(Array.from(boxes[0]!.querySelectorAll("[data-line]"), (l) => l.textContent)).toEqual(["앉음(의자) · 사람 나타남", "/ Stop_Timer"]);
  });

  it("시청 중 화살표 글은 자기 화살촉(TV 시청 중 왼쪽 아래) 바로 옆, TV 시청 중 원과 Start_Timer 글 사이에 놓인다", () => {
    const [, ty] = SPOTS["TV 시청 중"]!;
    const rise = shapeOf("rise", SPOTS["음수 중"]!, SPOTS["TV 시청 중"]!);
    const loop = shapeOf("loopTop", SPOTS["음수 중"]!, SPOTS["음수 중"]!);
    expect(rise.anchor).toBe("start");
    expect(rise.at[0] - rise.end[0]).toBeLessThanOrEqual(10);
    expect(rise.at[1]).toBeGreaterThan(ty + 40);
    expect(rise.at[1]).toBeLessThan(loop.at[1]);
  });

  it("V2 → V3 어제 그림: 빠진 자리 떠남 / 컵 치우기는 빨간 점선", () => {
    const before = box(draw(3), "before");
    const gone = before.querySelectorAll<HTMLElement>('[data-mark="gone"]');
    expect(gone).toHaveLength(1);
    expect([gone[0]!.dataset.kind, pathOf(gone[0]!).getAttribute("stroke") === MARK, pathOf(gone[0]!).hasAttribute("stroke-dasharray")]).toEqual(["top", true, true]);
    expect(before.querySelectorAll('[data-mark="new"]')).toHaveLength(0);
    expect(before.querySelector("[data-timer]")).toBeNull();
    expect(Array.from(before.querySelectorAll("[data-state] path"), (p) => p.getAttribute("stroke"))).toEqual([PLAIN, PLAIN, PLAIN, PLAIN]);
  });

  it("V0 → V1: 어제 칸은 상태 없음, 오늘은 TV 끄기 전이 하나가 빨강", () => {
    const c = draw(1);
    expect(within(box(c, "before")).getByText("상태 없음")).toBeInTheDocument();
    const edges = box(c, "after").querySelectorAll<HTMLElement>("[data-edge]");
    expect(Array.from(edges, (e) => e.dataset.mark)).toEqual(["new"]);
    expect(chips(box(c, "after"))).toEqual(["자리 떠남(소파) / TV 끄기"]);
    expect(Array.from(box(c, "after").querySelectorAll("[data-state]"), (s) => s.getAttribute("data-state"))).toEqual(["TV 시청 중", "TV 시청 끝"]);
  });
});
