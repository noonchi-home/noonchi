import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery";
import { MonitorMascot } from "../../src/dashboard/MonitorMascot";
import { DecisionCard } from "../../src/dashboard/MonitorPane";
import { SystemStatePane } from "../../src/dashboard/SystemStatePane";
import { archivedNodAge, phoneAcknowledgements } from "../../src/dashboard/phone-acknowledgements";

const sent: StoredNodeDelivery = {
  id: 1, event: "node_delivery", session: "resident", seq: 1, from: "phone", to: "recorder",
  topic: "/phone/command_sent", issued_ms: 100, received_ms: 105, message: "", status: "sent",
  task_id: "plan", step_id: "step",
};
const reply: StoredNodeDelivery = {
  ...sent, id: 2, to: "act", topic: "/phone/progress", status: "received", command_id: "button",
  received_ms: 205,
};
const monitorCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../src/dashboard/monitor-mascot.css"), "utf8");
function point(delivery: StoredNodeDelivery, segment = "take") {
  return { key: String(delivery.id), seq: delivery.seq, atMs: delivery.received_ms, segment,
    playback: {url: "film.mp4", seconds: 2}, delivery };
}

it("nods once for a matching client response during its take", () => {
  const receipts = phoneAcknowledgements([point(sent), point({...reply, session: "other"}),
    point({...reply, step_id: "other"}), point({...reply, command_id: undefined}), point(reply),
    point({...reply, id: 3}), point({...reply, id: 4}, "other take")]);
  expect(receipts.map(r => r?.id)).toEqual([undefined, undefined, undefined, undefined, 2, 2, undefined]);
  expect(archivedNodAge(receipts[4], 1999)).toBeUndefined();
  expect(archivedNodAge(receipts[4], 2150)).toBe(150);
  expect(archivedNodAge(receipts[4], 2400)).toBeUndefined();
});

it("stays still on initial data and seeking, then nods on a new response", () => {
  const view = render(<MonitorMascot receipt={1} active />);
  const figure = () => view.container.querySelector(".monitor-mascot-figure")!;
  expect(figure()).not.toHaveClass("monitor-mascot-nod");
  view.rerender(<MonitorMascot receipt={2} />);
  view.rerender(<MonitorMascot receipt={2} active />);
  expect(figure()).not.toHaveClass("monitor-mascot-nod");
  view.rerender(<MonitorMascot receipt={3} active />);
  expect(figure()).toHaveClass("monitor-mascot-nod");
});

it("일반 모니터도 현재 판단을 먼저 두고 긴 상태 값과 판단 문구에 카드 높이를 고정한다", () => {
  const pane = (value: string) => <>
    <style>{monitorCss}</style>
    <SystemStatePane state={{
      agent: { action: value, state: value, next: [] },
      person: { prev: null, now: value, edge: null },
      robot: { state: value, step: null, device: null },
    }} />
  </>;
  const view = render(pane("idle"));
  const card = screen.getByRole("region", { name: "현재 판단" });
  const states = screen.getByRole("region", { name: "현재 상태" });
  expect(card.nextElementSibling).toBe(states);
  expect(card.firstElementChild).toHaveAttribute("data-monitor-mascot");
  expect(card.lastElementChild).toBeEmptyDOMElement();
  const buttons = screen.getAllByRole("button", { name: /^(User|Robot) state/ });
  const heights = () => [getComputedStyle(card).minHeight, ...buttons.map(el => getComputedStyle(el).height)];
  const idleHeights = heights();
  expect(idleHeights).toEqual(["150px", "84px", "84px"]);
  const long = "drinking ongoing, watching_tv ongoing";
  view.rerender(pane(long));
  expect(heights()).toEqual(idleHeights);
  for (const button of buttons) {
    const value = button.querySelector("strong")!;
    expect(value).toHaveTextContent(long);
    expect(getComputedStyle(value).whiteSpace).toBe("nowrap");
    expect(getComputedStyle(value).textOverflow).toBe("ellipsis");
  }
});

it("타이머가 꺼져도 같은 열과 같은 높이의 빈칸이 남는다", () => {
  const show = (seconds: number | null) => <><style>{monitorCss}</style><DecisionCard lines={[]} timerSeconds={seconds}/></>;
  const view = render(show(9));
  const card = screen.getByRole("region", { name: "현재 판단" });
  const timer = screen.getByRole("timer");
  expect(timer).toBeVisible();
  const tracks = getComputedStyle(card).gridTemplateColumns;
  const height = getComputedStyle(timer).height;
  expect(tracks).toContain("minmax(");
  expect(height).not.toBe("auto");
  view.rerender(show(null));
  expect(timer).toBeEmptyDOMElement();
  expect(timer).not.toBeVisible();
  expect(getComputedStyle(card).gridTemplateColumns).toBe(tracks);
  expect(getComputedStyle(timer).height).toBe(height);
});

it("일반 라이브 판단 제목과 대사는 실행 중인 동작을 따르고, 종료 뒤 원래 판단으로 돌아온다", () => {
  const state = { agent: { action: "대기", state: "지켜봄", next: [] },
    person: { prev: null, now: null, edge: null }, robot: { state: null, step: null, device: null } };
  const run = { ...state, activeStep: { plan_id: "cup", number: 3, label: "싱크대로 가기" } };
  const view = render(<SystemStatePane state={run} command="싱크대로 이동해 주세요" />);
  const card = screen.getByRole("region", { name: "현재 판단" });
  const judgment = () => card.querySelector("[data-decision-action]")?.textContent;
  const dialogue = () => card.querySelector("[data-dialogue]")?.textContent;
  expect(judgment()).toBe("싱크대로 가기");
  expect(dialogue()).toBe("싱크대로 이동해 주세요");
  expect(card.querySelectorAll("p")).toHaveLength(1);
  view.rerender(<SystemStatePane state={run} command={null} />);
  expect(judgment()).toBe("싱크대로 가기");
  expect(dialogue()).toBeUndefined();
  view.rerender(<SystemStatePane state={state} command="컵을 들어 주세요" />);
  expect(judgment()).toBe("컵 집기");
  expect(dialogue()).toBe("컵을 들어 주세요");
  view.rerender(<SystemStatePane state={state} command="소파를 비춰 주세요" />);
  expect(judgment()).toBeUndefined();
  expect(dialogue()).toBe("소파를 비춰 주세요");
  view.rerender(<SystemStatePane state={state} command={null} />);
  expect(judgment()).toBe("대기");
  expect(dialogue()).toContain("지켜봄");
});

it.each([
  ['"1.5m 앞으로 이동해 주세요."', "1.5m 앞으로 이동해 주세요"],
  ["“계속 진행할까요?”", "계속 진행할까요?"],
  ['"멈춰 주세요!"', "멈춰 주세요!"],
  ['모드 "자동"으로 바꿔 주세요.', '모드 "자동"으로 바꿔 주세요'],
  ["TV를 확인했어요. 잠시 기다릴게요.", "TV를 확인했어요. 잠시 기다릴게요"],
  ["잠시 기다릴게요...", "잠시 기다릴게요..."],
])("‘%s’의 문장부호를 말풍선에 맞게 표시한다", (line, visible) => {
  const { container, rerender } = render(<DecisionCard lines={[line]}/>);
  const dialogue = () => container.querySelector("[data-dialogue]")?.textContent;
  expect(dialogue()).toBe(visible);
  rerender(<DecisionCard command={line} lines={[]}/>);
  expect(dialogue()).toBe(visible);
});
