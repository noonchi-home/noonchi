// 현재 판단 카드의 타이머: 사용자 FSM 판단(/userfsm/happened)과 실행 기록(실행 영수증)으로 정답 표 장면을 보인다
// (plans/2026-12-03-demo-expectations.md 4·5절: 08 자리 떠남 → Start_Timer → Timeout → 컵 치우기 → 다시 앉음 → 취소, 02 자리 떠남 → TV 끄기 → 꺼짐).
import { expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ManualEntry, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { UserFsmEvent } from "../../../src/contract/userfsm.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { cancelCauses, cancelledRun, userFsmDecision, userFsmState } from "../../src/dashboard/user-fsm";
import { recentSessionTraceRows } from "../../src/dashboard/session-trace";
import { ManualSessionPane, type SessionController } from "../../src/dashboard/ManualSessionPane";

const T0 = 1_796_000_000_000;
const at = (sec: number) => T0 + sec * 1000;
let id = 1;
/** seq: 그 판단을 받았을 때 세션 차례(그 뒤 실행 영수증은 더 큰 차례). */
function judged(sec: number, seq: number, state: string, happened: UserFsmEvent[] = [], timerEnd?: number, trigger = "none"): StoredNodeDelivery {
  return { id: id++, event: "node_delivery", session: "s", seq, from: "userfsm", to: "recorder", topic: "/userfsm/happened",
    issued_ms: at(sec) + 2000, received_ms: at(sec) + 2001, message: trigger, observed_ms: at(sec),
    userfsm: { trigger, happened, state, ...(timerEnd !== undefined ? { timer_end_ms: timerEnd } : {}) } };
}
function executed(seq: number, state: "planned" | "running" | "done" | "failed", text: string): ManualEntry {
  return { seq, atMs: at(seq), versions: { fsm: 0, policy: 0 }, runtime: { current: null, decision: null } as unknown as ManualEntry["runtime"],
    receipt: { kind: "execution", planId: "plan:userfsm-1", state, text } };
}

// 08: 30초 식탁 자리 떠남 → 타이머(5초) → 36초 사진에서 Timeout → 컵 치우기 → 실행 → 다시 앉음으로 취소
const left = judged(30, 10, "drinking ongoing", [{ t: at(30), kind: "timer_start", trigger: "left seat" }], at(35), "left seat");
const quiet = judged(32, 11, "drinking ongoing", [], at(35));
const timeout = judged(36, 12, "drinking done", [
  { t: at(35), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
  { t: at(35), kind: "action", trigger: "Timeout", action: "clear cup" }]);
const sat = judged(52, 14, "drinking done", [{ t: at(52), kind: "ignore", trigger: "sat down", from: "drinking done" }], undefined, "sat down");

it("사용자 상태 값에는 타이머가 켜져 있어도 활동 이름만 남는다", () => {
  expect(userFsmState([left])).toBe("drinking ongoing");
  expect(userFsmState([left, quiet, timeout])).toBe("drinking done");
});

it("현재 판단 카드(08): 타이머 동안 기다림 → Timeout 행동 「컵 치우기」 → 실행 중 → 다시 앉음 취소 문구", () => {
  expect(userFsmDecision([], [], false)).toBeNull();
  expect(userFsmDecision([judged(20, 5, "drinking ongoing")], [], false)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([left], [], false)).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
  expect(userFsmDecision([left, quiet], [], false)).toEqual({ action: "대기", lines: ["3초 기다릴게요."] });
  const through = [left, quiet, timeout];
  expect(userFsmDecision(through, [], false)).toEqual({ action: "컵 치우기", lines: ["컵을 치울게요."] });
  // 행동을 받기 전(같은 차례 이하)의 실행 영수증은 이 행동의 것이 아니다
  expect(userFsmDecision(through, [executed(12, "running", "실행 중")], false)).toEqual({ action: "컵 치우기", lines: ["컵을 치울게요."] });
  expect(userFsmDecision(through, [executed(13, "running", "실행 중")], false)).toEqual({ action: "컵 치우기", lines: ["컵을 치우고 있어요."] });
  const cancelled = [executed(13, "running", "실행 중"), executed(15, "failed", "사용자가 돌아와 앉아서 멈췄어요.")];
  // 실행이 멈추면 기다림으로 돌아간다: 「대기」 + 실행 모듈의 까닭 글(control 12-03)
  expect(userFsmDecision([...through, sat], cancelled, false)).toEqual({ action: "대기", lines: ["사용자가 돌아와 앉아서 멈췄어요."] });
  expect(userFsmDecision(through, [executed(13, "running", "실행 중"), executed(20, "done", "완료")], false))
    .toEqual({ action: "컵 치우기", lines: ["컵을 다 치웠어요."] });
  // 행동 뒤에 다시 타이머가 켜지면 기다림으로 돌아간다
  const again = judged(60, 16, "drinking ongoing", [{ t: at(60), kind: "timer_start", trigger: "left seat" }], at(65), "left seat");
  expect(userFsmDecision([...through, sat, again], cancelled, false)).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
  // 한 판단 안에서도 마지막 사건을 본다(앞선 가전 Trigger로 멈춘 타이머를 이 사진의 자리 떠남이 다시 켬)
  const restarted = judged(70, 17, "drinking ongoing", [{ t: at(69), kind: "timer_stop", trigger: "tv on" },
    { t: at(70), kind: "timer_start", trigger: "left seat" }], at(75), "left seat");
  expect(userFsmDecision([restarted], [], false)).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
});

it("현재 판단 카드(02): 「turn off tv」 → TV를 끌게요, 영상·카메라로 꺼짐을 확인하면 확인 말", () => {
  const off = judged(39, 8, "watching_tv done", [
    { t: at(39), kind: "move", trigger: "left seat", from: "watching_tv ongoing", to: "watching_tv done" },
    { t: at(39), kind: "action", trigger: "left seat", action: "turn off tv" }], undefined, "left seat");
  expect(userFsmDecision([off], [], false)).toEqual({ action: "TV 끄기", lines: ["TV를 끌게요."] });
  expect(userFsmDecision([off], [], true)).toEqual({ action: "TV 끄기", lines: ["TV가 꺼진 걸 확인했어요."] });
});

it.each([true, false])("live=%s에서 현재 판단과 상태 카드를 위에 두고 타이머가 꺼져도 마스코트 옆 칸을 유지한다", live => {
  const snapshot = { session: "s", home: "test", seq: 15, versions: { fsm: 0, policy: 0 }, fsm: { states: [], edges: [] },
    catalog: { states: [], signals: [], actions: [] }, runtime: { current: null, decision: null }, entries: [executed(13, "running", "실행 중")],
  } as unknown as ManualSnapshot;
  const session = (through: StoredNodeDelivery[]) => ({
    latest: snapshot, shown: snapshot, seq: 15, point: { key: "p", seq: 15, atMs: at(40) },
    through, stateDeliveries: [], space: null, videoClock: { current: null }, phoneCommand: null, points: [], index: 0, count: 0,
    live, playing: false, error: "", traceRows: [], userFsmRecord: true, phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: live ? undefined : 0,
    clipStartMs: T0, clipRange: null, seek: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  }) as unknown as SessionController;
  const view = render(<ManualSessionPane session={session([])} />);
  const card = screen.getByRole("region", { name: "현재 판단" });
  const states = screen.getByRole("region", { name: "현재 상태" });
  expect(card.parentElement?.firstElementChild).toBe(card);
  expect(card.nextElementSibling).toBe(states);
  const slot = card.querySelector<HTMLElement>('[role="timer"]')!;
  expect(slot.nextElementSibling).toBe(card.querySelector("[data-monitor-mascot]"));
  expect(slot).toBeEmptyDOMElement();
  const active = { ...quiet, userfsm: { ...quiet.userfsm!, activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } } };
  view.rerender(<ManualSessionPane session={session([left, active])} />);
  const fullActivity = "drinking ongoing, watching_tv ongoing";
  const person = within(states).getByRole("button", { name: "User state " + fullActivity });
  expect(within(states).getByRole("button", { name: "Robot state —" })).toBeInTheDocument();
  fireEvent.click(person);
  expect(within(screen.getByRole("dialog")).getByText(fullActivity)).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(within(card).getByRole("timer")).toBe(slot);
  expect(within(slot).getByText("timer")).toBeVisible();
  expect(within(slot).getByText("3s")).toBeVisible();
  expect(card.querySelector("[data-decision-action]")).toHaveTextContent(/^대기$/);
  expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^“3초 기다릴게요\.”$/);
  view.rerender(<ManualSessionPane session={session([left, judged(33.5, 11, "drinking ongoing", [], at(35))])} />);
  expect(slot).toHaveTextContent("2s");
  view.rerender(<ManualSessionPane session={session([left, judged(35, 11, "drinking ongoing", [], at(35))])} />);
  expect(slot).toHaveTextContent("0s");
  view.rerender(<ManualSessionPane session={session([left, quiet, timeout])} />);
  expect(card.querySelector("[data-monitor-mascot]")?.previousElementSibling).toBe(slot);
  expect(slot).toBeEmptyDOMElement();
  expect(card.querySelector("[data-decision-action]")).toHaveTextContent(/^컵 치우기$/);
  expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^“컵을 치우고 있어요\.”$/);
});

it("사용자 상태 카드: 켜진 활동(activities)이 있으면 그 상태들을, 없거나 비었으면 마지막으로 들어간 상태를 보인다(여러 활동, 명세 2026-12-03)", () => {
  const on = (j: StoredNodeDelivery, activities: Record<string, string>): StoredNodeDelivery => ({ ...j, userfsm: { ...j.userfsm!, activities } });
  expect(userFsmState([on(judged(44, 20, "drinking done"), { watching_tv: "watching_tv ongoing" })])).toBe("watching_tv ongoing");
  expect(userFsmState([on(judged(40, 19, "watching_tv ongoing", [], at(46)), { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" })])).toBe("drinking ongoing, watching_tv ongoing");
  expect(userFsmState([on(judged(36, 12, "drinking done"), {})])).toBe("drinking done");
});

// 08 기록(resident-run-U1203a 08-4): 실행 영수증은 없고, 취소는 Agent Trace 「활동 종료 · 활동 취소」 줄로만 남는다.
// 컵을 듦(병) 판단을 받은 그때 취소되고(57.82초 → 57.83초), 앉음(의자) 판단은 취소 뒤(57.84초)에 왔다.
const lifted = (sec: number, seq: number, object: string) => ({ ...judged(sec, seq, "drinking ongoing",
  [{ t: at(sec), kind: "move", trigger: "picked up cup", from: "drinking done", to: "drinking ongoing" }], undefined, "picked up cup"),
  userfsm: { trigger: "picked up cup", state: "drinking ongoing", evidence: { subject: "person", relation: "holding", object, change: "start" },
    happened: [{ t: at(sec), kind: "move", trigger: "picked up cup", from: "drinking done", to: "drinking ongoing" }] as UserFsmEvent[] } });
const seated = (sec: number, seq: number) => ({ ...judged(sec, seq, "drinking ongoing", [{ t: at(sec), kind: "skip", trigger: "sat down(chair)" }], undefined, "sat down(chair)"),
  userfsm: { trigger: "sat down(chair)", state: "drinking ongoing", evidence: { subject: "person", relation: "sitting_on", object: "chair", change: "start" },
    happened: [{ t: at(sec), kind: "skip", trigger: "sat down(chair)" }] as UserFsmEvent[] } });
const bottle = lifted(50, 13, "bottle_1");
const seatedAfter = seated(50.02, 14);
const activity = (started: number | null, ended: number | null, output = "활동 취소"): TraceRow => ({ id: "act-" + started, activity_id: "a6", rev: 1, refs: {},
  kind: "EXECUTION", name: "활동 종료", input: "컵 치우기 · 컵 1 · 거실·복도 식탁", output, started_ms: started, ended_ms: ended, state: "cancelled" });
// 실행은 Timeout 판단(36초 사진, 38.001초 받음) 뒤에 열리고 컵을 듦(병) 판단을 받은 직후 닫혔다
const cancelRow = activity(at(38) + 30, bottle.received_ms + 6);
/** 실행 단계 줄 「이동 안내」(08 기록: 실행 중 「시연자 수행 대기」, 취소되면 같은 줄의 다음 판 「중단」). */
const step = (state: TraceRow["state"], output: string): TraceRow => ({ id: "step-1", activity_id: "a6", rev: state === "cancelled" ? 2 : 1, refs: {},
  kind: "EXECUTION", name: "이동 안내", input: "컵 · 거실·복도 식탁", output, started_ms: at(38) + 29, ended_ms: state === "cancelled" ? bottle.received_ms + 5 : null, state });

it("취소 원인: 취소된 실행이 열린 동안 마지막으로 받은 취소 Trigger 판단(08: 컵을 듦(병)). 실행이 닫힌 뒤 받은 앉음(의자)은 원인이 아니다", () => {
  const causes = cancelCauses([left, timeout, bottle, seatedAfter]);
  expect(causes.map(c => [c.kind, c.evidence])).toEqual([["picked_up", "사람1 들고 있다 병1 시작"], ["sat_down", "사람1 앉아 있다 의자1 시작"]]);
  expect(cancelledRun(cancelRow, causes)?.cause?.kind).toBe("picked_up");
  // 실행 전에 받은 취소 Trigger도 원인이 아니다
  expect(cancelledRun(activity(bottle.received_ms + 1, seatedAfter.received_ms + 1), causes)?.cause?.kind).toBe("sat_down");
  expect(cancelledRun(activity(seatedAfter.received_ms + 1, seatedAfter.received_ms + 9), causes)?.cause).toBeUndefined();
  // 취소가 아닌 활동 종료 줄은 취소된 실행이 아니다
  expect(cancelledRun(activity(at(38), at(60), "도움 끝"), causes)).toBeNull();
});

it("현재 판단 카드(08 기록): 실행 영수증이 없어도 Agent Trace 취소 줄로 「대기」 + 실행 모듈과 같은 까닭 글을 보인다", () => {
  const through = [left, quiet, timeout, bottle, seatedAfter];
  const runs = (rows: TraceRow[]) => rows.flatMap(row => cancelledRun(row, cancelCauses(through)) ?? []);
  expect(userFsmDecision(through, [], false, runs([cancelRow]))).toEqual({ action: "대기", lines: ["사람이 그 물건을 쓰는 중이라 멈췄어요."] });
  // 앉음(의자)이 원인이면 그 글
  const sitCancel = activity(at(38) + 30, seatedAfter.received_ms + 3);
  expect(userFsmDecision([left, quiet, timeout, seatedAfter], [], false, [cancelledRun(sitCancel, cancelCauses([seatedAfter]))!]))
    .toEqual({ action: "대기", lines: ["사용자가 돌아와 앉아서 멈췄어요."] });
  // 원인을 모르면 기다림 글
  expect(userFsmDecision(through, [], false, runs([activity(at(38) + 30, null)]))).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  // 이 행동보다 먼저 열린 실행의 취소는 이 행동의 것이 아니다
  expect(userFsmDecision(through, [], false, runs([activity(at(20), at(25))]))).toEqual({ action: "컵 치우기", lines: ["컵을 치울게요."] });
  // 다시 자리를 떠 타이머가 켜지면 타이머 기다림
  const again = judged(60, 16, "drinking ongoing", [{ t: at(60), kind: "timer_start", trigger: "left seat" }], at(65), "left seat");
  expect(userFsmDecision([...through, again], [], false, runs([cancelRow]))).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
});

it("대시보드(08 기록): 취소 뒤 현재 판단은 「대기」 + 까닭 글, Agent Trace는 「Cancel | 원인 근거 칩 | rest cancelled」 한 줄", () => {
  const snapshot = { session: "s", home: "test", seq: 15, versions: { fsm: 0, policy: 0 }, fsm: { states: [], edges: [] },
    catalog: { states: [], signals: [], actions: [] }, runtime: { current: null, decision: null }, entries: [],
  } as unknown as ManualSnapshot;
  const fsmRow: TraceRow = { id: "m1", activity_id: "a1", rev: 1, refs: {}, kind: "AGENT", name: "사용자 FSM 판단", input: "타이머 끝남", output: "음수 끝",
    started_ms: null, ended_ms: null, state: "done" };
  const session = { latest: snapshot, shown: snapshot, seq: 15, point: { key: "p", seq: 15, atMs: at(51) },
    through: [left, quiet, timeout, bottle, seatedAfter], stateDeliveries: [], space: null, videoClock: { current: null }, phoneCommand: null, points: [], index: 0, count: 0,
    live: false, playing: false, error: "", traceRows: [fsmRow, step("cancelled", "중단"), cancelRow], userFsmRecord: true, phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: 0,
    clipStartMs: T0, clipRange: null, seek: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  } as unknown as SessionController;
  render(<ManualSessionPane session={session} />);
  const card = screen.getByRole("region", { name: "현재 판단" });
  expect(card.querySelector("[data-decision-action]")).toHaveTextContent(/^대기$/);
  expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^“사람이 그 물건을 쓰는 중이라 멈췄어요\.”$/);
  const trace = screen.getByRole("region", { name: "Agent Trace" });
  const last = [...trace.querySelectorAll("tbody tr")].at(-1)!;
  const cells = [...last.querySelectorAll("td")];
  expect(cells.map(td => td.textContent)).toEqual(["EXECUTION", "Cancel", "personholdingbottle_1start", "rest cancelled"]);
  expect([...cells[2]!.querySelectorAll("[data-graph-node], [data-graph-relation]")].map(el => el.textContent)).toEqual(["person", "holding", "bottle_1"]);
  expect(trace).not.toHaveTextContent("activity_cancelled");
  // 멈춤은 「Cancel」 한 줄로만 보인다: 취소된 실행 단계 줄(move | stopped)은 없다
  expect(trace).not.toHaveTextContent("move");
  expect(trace).not.toHaveTextContent(/stopped/);
});

it("사용자 FSM 흐름: 실행 중인 단계 줄은 보이고, 그 단계가 취소되면(같은 줄의 다음 판) 내지 않는다", () => {
  const fsmRow: TraceRow = { id: "m1", activity_id: "a1", rev: 1, refs: {}, kind: "AGENT", name: "사용자 FSM 판단", input: "타이머 끝남", output: "음수 끝",
    started_ms: null, ended_ms: null, state: "done" };
  const names = (rows: TraceRow[]) => recentSessionTraceRows(rows, [], cancelCauses([bottle])).map(r => [r.name, r.output]);
  expect(names([fsmRow, step("pending", "시연자 수행 대기")])).toEqual([["사용자 FSM 판단", "음수 끝"], ["이동 안내", "시연자 수행 대기"]]);
  expect(names([fsmRow, step("cancelled", "중단"), cancelRow])).toEqual([["사용자 FSM 판단", "음수 끝"], ["명령 취소", "남은 단계 취소"]]);
});
