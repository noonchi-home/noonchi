import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeviceView } from "../../src/contract/events.ts";
import { BubbleLayer } from "../src/dashboard/bubbles/BubbleLayer";
import type { Check } from "../src/dashboard/checks/checks";

const dev = (id: string, label: string, power: string): [string, DeviceView] => [id, {
  id, label, room: "r", roomLabel: "거실", twinType: "t", kind: "light", matterDeviceType: "x", capabilities: [], sensors: [], twinAttrs: {},
  state: { id, online: true, twin: { power }, matter: {}, updatedAt: "t" },
}];
const checked = (deviceId: string, order: number, verb: Check["verb"] = "바꿈"): Check => ({ key: `device:${deviceId}`, order, source: "agent", deviceId, verb, at: 0 });
const table: Check = { key: "brain", order: 1, source: "brain", objectId: "table_1", verb: "지켜봄", note: "사람 0.91 · 컵 0.84", belief: "사람 마시는 중 · 컵 비어 있음", at: 0 };
const at = (ids: string[], p = { x: 10, y: 20, visible: true }) => new Map(ids.map((id) => [id, p]));
const bubbleOf = (label: string) => screen.getByText(label).closest("[data-check]") as HTMLElement;

describe("BubbleLayer", () => {
  it("places one short-tailed bubble per target for recorded playback and merges a live TV card", () => {
    const p = {x:125,y:90,visible:true};
    const tv = {device:"tv-one",p,entities:[{id:"tv" as const,label:"TV 꺼짐",actorLabel:"사용자가 끔",spot:{object:"tv-one"}}]};
    const seat = {device:null,p:{...p,x:190},entities:[{id:"seat" as const,label:"시청 종료 · 자리 미확인",spot:{zone:"sofa_watch" as const}}]};
    const props = {devices:new Map([dev("tv-one","거실 TV","off")]),points:at(["tv-one"]),pins:[tv,seat]};
    const {container,rerender} = render(<BubbleLayer {...props} checks={[]}/>);
    const bubbles = () => [...container.querySelectorAll<HTMLElement>("[data-twin-bubble]")];
    const pin = (id: string) => container.querySelector(`[data-recorded-pin="${id}"]`);
    expect(bubbles()).toHaveLength(2);
    expect(pin("tv")?.closest("[data-twin-anchor]")).toHaveStyle({left:"125px",top:"90px"});
    expect(pin("seat")?.closest("[data-twin-anchor]")).toHaveStyle({left:"190px",top:"90px"});
    expect(pin("tv")?.closest("[data-twin-bubble]")).toHaveTextContent("사용자가 끔");
    rerender(<BubbleLayer {...props} checks={[checked("tv-one",1)]}/>);
    expect(bubbles()).toHaveLength(2);
    expect(container.querySelectorAll("[data-recorded-pin=tv]")).toHaveLength(1);
    expect(pin("tv")?.closest("[data-check=tv-one]")).not.toBeNull();
    expect(pin("tv")?.closest("[data-twin-anchor]")).toHaveStyle({left:"125px",top:"90px"});
    expect(bubbles().every(b => b.querySelector("[data-slot=tooltip-arrow]") && !b.querySelector("[data-slot=status]"))).toBe(true);
    const anonymous = {...tv,entities:[{id:"tv" as const,label:"TV 꺼짐",spot:{object:"tv-one"}}]};
    const old = {...checked("tv-one",1),trace:{rowId:"previous",state:"done" as const,text:"사용자가 끔"}};
    rerender(<BubbleLayer {...props} pins={[anonymous]} checks={[old]}/>);
    expect(bubbles()[0]).not.toHaveTextContent("사용자가 끔");
  });

  it("확인 목록에 없는 기기는 그리지 않는다", () => {
    const devices = new Map([dev("a", "거실 조명", "on"), dev("b", "안방 조명", "off")]);
    render(<BubbleLayer checks={[checked("a", 1)]} devices={devices} points={at(["a", "b"])} />);
    expect(screen.getByText("거실 조명")).toBeInTheDocument();
    expect(screen.queryByText("안방 조명")).toBeNull();
  });

  it("확인한 것이 없으면 말풍선이 하나도 없다", () => {
    const devices = new Map([dev("a", "거실 조명", "on"), dev("b", "안방 조명", "off")]);
    render(<BubbleLayer checks={[]} devices={devices} points={at(["a", "b"])} />);
    expect(document.querySelectorAll("[data-check]")).toHaveLength(0);
  });

  it("말풍선 = 번호 + 이름 + verb + 지금 상태 한 줄. 꺼진 기기도 상태가 늘 보인다", () => {
    const devices = new Map([dev("a", "거실 조명", "on"), dev("b", "안방 조명", "off")]);
    render(<BubbleLayer checks={[checked("a", 1), checked("b", 2, "확인")]} devices={devices} points={at(["a", "b"])} />);
    const a = bubbleOf("거실 조명");
    expect(a.querySelector("[data-order]")).toHaveTextContent("1");
    expect(a).toHaveTextContent("바꿈");
    expect(a).toHaveTextContent("켜짐");
    const b = bubbleOf("안방 조명");
    expect(b.querySelector("[data-order]")).toHaveTextContent("2");
    expect(b).toHaveTextContent("확인");
    expect(screen.getByText("꺼짐")).not.toHaveClass("hidden");
  });

  it("안 보이는 자리의 기기는 확인했어도 그리지 않는다", () => {
    render(<BubbleLayer checks={[checked("a", 1)]} devices={new Map([dev("a", "거실 조명", "on")])} points={at(["a"], { x: 0, y: 0, visible: false })} />);
    expect(screen.queryByText("거실 조명")).toBeNull();
  });

  it("식탁은 이름 + 지켜봄 + 로봇이 믿는 상태 한 줄이고 확신 숫자·번호는 없다", () => {
    render(<BubbleLayer checks={[table]} devices={new Map()} objects={new Map([["table_1", "식탁"]])} points={at(["table_1"])} />);
    const t = bubbleOf("식탁");
    expect(t).toHaveTextContent("지켜봄");
    expect(t).toHaveTextContent("사람 마시는 중 · 컵 비어 있음");
    expect(t.textContent).not.toMatch(/\d\.\d/);
    expect(t.querySelector("[data-order]")).toBeNull();
  });

  it("말풍선 꼬리 끝이 기기 자리에 온다", () => {
    render(<BubbleLayer checks={[checked("a", 1)]} devices={new Map([dev("a", "거실 조명", "on")])} points={at(["a"])} />);
    const bubble = bubbleOf("거실 조명");
    expect(bubble.dataset.check).toBe("a");
    expect(bubble.style.left).toBe("10px");
    expect(bubble.style.top).toBe("20px");
  });

  it("꼬리는 21st.dev Tooltip 화살표: 판 색 심에 숯색 테두리(twin-edge)라 밝은 바닥·어두운 바닥 모두에서 보인다", () => {
    render(<BubbleLayer checks={[checked("a", 1)]} devices={new Map([dev("a", "거실 조명", "on")])} points={at(["a"])} />);
    const arrow = bubbleOf("거실 조명").querySelector("[data-tone=twin] svg");
    expect(arrow).toHaveClass("fill-popover");
    expect(arrow?.getAttribute("class")).toContain("var(--twin-edge)");
  });

  it("경고 번호 옆에는 TriangleAlert, 모름 번호 옆에는 CircleHelp를 둔다(색만으로 말하지 않는다)", () => {
    const unknown: [string, DeviceView] = ["u", { ...dev("u", "후드", "off")[1], state: { id: "u", online: true, twin: {}, matter: {}, updatedAt: "t", signal: "none" } }];
    const alert: [string, DeviceView] = ["x", { ...dev("x", "현관문", "on")[1], kind: "contact", state: { id: "x", online: true, twin: { door: "open" }, matter: {}, updatedAt: "t" } }];
    render(<BubbleLayer checks={[checked("u", 1), checked("x", 2), checked("a", 3)]} devices={new Map([unknown, alert, dev("a", "거실 조명", "on")])} points={at(["u", "x", "a"])} />);
    expect(bubbleOf("현관문").querySelector(".lucide-triangle-alert")).not.toBeNull();
    expect(bubbleOf("후드").querySelector(".lucide-circle-question-mark, .lucide-circle-help")).not.toBeNull();
    expect(bubbleOf("거실 조명").querySelector(".lucide-triangle-alert, .lucide-circle-question-mark, .lucide-circle-help")).toBeNull();
    expect(bubbleOf("현관문").querySelector("[data-order] [data-tone]")).toHaveAttribute("data-tone", "error");
  });

  it("말풍선은 보기만 한다: 마우스·끌기가 3D 트윈으로 간다", () => {
    const devices = new Map([dev("a", "거실 조명", "on")]);
    render(<BubbleLayer checks={[checked("a", 1), table]} devices={devices} objects={new Map([["table_1", "식탁"]])} points={at(["a", "table_1"])} />);
    const bubbles = [...document.querySelectorAll<HTMLElement>("[data-check]")];
    expect(bubbles).toHaveLength(2);
    for (const b of bubbles) expect(b).toHaveClass("pointer-events-none");
    expect(document.querySelector("[aria-label='확인한 것'] .pointer-events-auto")).toBeNull();
  });

  it("말풍선 판은 21st.dev Tooltip(트윈 테두리)이다. 모름도 점선 테두리를 쓰지 않는다", () => {
    const unknown: [string, DeviceView] = ["u", { ...dev("u", "후드", "off")[1], state: { id: "u", online: true, twin: {}, matter: {}, updatedAt: "t", signal: "none" } }];
    const devices = new Map([dev("a", "거실 조명", "on"), unknown]);
    const checks = [checked("a", 1), checked("u", 2, "확인")];
    const points = new Map([["a", { x: 10, y: 20, visible: true }], ["u", { x: 50, y: 20, visible: true }]]);
    render(<BubbleLayer checks={checks} devices={devices} points={points} />);
    expect(bubbleOf("거실 조명").querySelector("[data-tone=twin]")).not.toBeNull();
    expect(bubbleOf("후드").querySelector("[data-tone=twin]")).not.toBeNull();
    expect(document.querySelector(".border-dashed")).toBeNull();
  });

  it("방금 다룬 기기는 크기는 그대로(한 크기 md)이고 테두리 강조(focus)만 한다", () => {
    const devices = new Map([dev("a", "거실 조명", "off"), dev("b", "안방 조명", "off")]);
    render(<BubbleLayer checks={[checked("a", 1), checked("b", 2)]} devices={devices} points={at(["a", "b"])} focusId="b" />);
    expect(bubbleOf("안방 조명")).toHaveAttribute("data-focus", "true");
    expect(bubbleOf("거실 조명")).not.toHaveAttribute("data-focus");
    expect(bubbleOf("안방 조명").querySelector("[data-tone=twin]")).toHaveAttribute("data-focus", "true");
    for (const label of ["안방 조명", "거실 조명"]) expect(bubbleOf(label).className, label).not.toMatch(/(^|\s)scale-/);
  });

  it("겹치면 모름 < 꺼짐·켜짐 < 경고 < 방금 다룬 기기 순으로 위에 온다", () => {
    const unknown: [string, DeviceView] = ["u", { ...dev("u", "후드", "off")[1], state: { id: "u", online: true, twin: {}, matter: {}, updatedAt: "t", signal: "none" } }];
    const alert: [string, DeviceView] = ["x", { ...dev("x", "현관문", "on")[1], kind: "contact", state: { id: "x", online: true, twin: { door: "open" }, matter: {}, updatedAt: "t" } }];
    const devices = new Map([unknown, dev("a", "거실 조명", "on"), alert, dev("f", "안방 조명", "off")]);
    const checks = ["u", "a", "x", "f"].map((id, i) => checked(id, i + 1));
    render(<BubbleLayer checks={checks} devices={devices} points={at(["u", "a", "x", "f"])} focusId="f" />);
    const z = (label: string) => bubbleOf(label).className.split(" ").find((c) => /^z-\d+$/.test(c))?.slice(2);
    expect(Number(z("후드"))).toBeLessThan(Number(z("거실 조명")));
    expect(Number(z("거실 조명"))).toBeLessThan(Number(z("현관문")));
    expect(Number(z("현관문"))).toBeLessThan(Number(z("안방 조명")));
  });

  it("기기 자리가 같은 두 말풍선은 서로 비켜 선다(앞은 방금 다룬 기기)", async () => {
    const devices = new Map([dev("a", "거실 조명", "on"), dev("b", "안방 조명", "off")]);
    render(<BubbleLayer checks={[checked("a", 1), checked("b", 2)]} devices={devices} points={at(["a", "b"], { x: 600, y: 400, visible: true })} focusId="b" measure={() => ({ w: 310, h: 92 })} />);
    const spot = (label: string) => {
      const c = bubbleOf(label).querySelector("[data-tone=twin]")!;
      return `${c.getAttribute("data-side")} ${c.getAttribute("data-align")}`;
    };
    await screen.findByText("거실 조명");
    expect(spot("안방 조명")).toBe("top center");
    expect(spot("거실 조명")).not.toBe("top center");
  });

  it("클로이드·목적지 표시 자리(keep)를 덮지 않게 판을 옮긴다", async () => {
    const devices = new Map([dev("a", "거실 조명", "on")]);
    const keep = [{ left: 576, top: 336, right: 624, bottom: 384 }];
    render(<BubbleLayer checks={[checked("a", 1)]} devices={devices} points={at(["a"], { x: 600, y: 400, visible: true })} keep={keep} measure={() => ({ w: 168, h: 66 })} />);
    await screen.findByText("거실 조명");
    const c = bubbleOf("거실 조명").querySelector("[data-tone=twin]")!;
    expect(c.getAttribute("data-side")).toBe("bottom");
  });

  it("층 자체는 크기가 없어 3D 조작을 막지 않는다", () => {
    render(<BubbleLayer checks={[]} devices={new Map()} points={new Map()} />);
    expect(screen.getByLabelText("확인한 것")).toHaveClass("w-0", "h-0");
  });
});
