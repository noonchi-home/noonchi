// 현재 판단 카드의 타이머: 사용자 FSM 판단(/userfsm/happened)과 실행 기록(실행 영수증)으로 정답 표 장면을 보인다
// 자리 떠남 → Start_Timer → Timeout → 컵 치우기 → 다시 앉음 → 취소, TV 자리 떠남 → TV 끄기 → 꺼짐.
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ManualEntry, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { UserFsmEvent } from "../../../src/contract/userfsm.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { cancelCauses, cancelledRun, userFsmDecision, userFsmState } from "../../src/dashboard/user-fsm";
import { recentSessionTraceRows, type SessionTraceRow } from "../../src/dashboard/session-trace";
import { ManualSessionPane, type SessionController } from "../../src/dashboard/ManualSessionPane";

const T0 = 1_796_000_000_000;
const at = (sec: number) => T0 + sec * 1000;
afterEach(() => vi.useRealTimers());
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
  expect(userFsmDecision([], [], undefined)).toBeNull();
  expect(userFsmDecision([judged(20, 5, "drinking ongoing")], [], undefined)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([left], [], undefined)).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
  expect(userFsmDecision([left, quiet], [], undefined)).toEqual({ action: "대기", lines: ["3초 기다릴게요."] });
  const through = [left, quiet, timeout];
  expect(userFsmDecision(through, [], undefined)).toEqual({ action: "컵 치우기", lines: ["컵을 치울게요."] });
  // 행동을 받기 전(같은 차례 이하)의 실행 영수증은 이 행동의 것이 아니다
  expect(userFsmDecision(through, [executed(12, "running", "실행 중")], undefined)).toEqual({ action: "컵 치우기", lines: ["컵을 치울게요."] });
  expect(userFsmDecision(through, [executed(13, "running", "실행 중")], undefined)).toEqual({ action: "컵 치우기", lines: ["컵을 치우고 있어요."] });
  const cancelled = [executed(13, "running", "실행 중"), executed(15, "failed", "사용자가 돌아와 앉아서 멈췄어요.")];
  // 실행이 멈추면 기다림으로 돌아간다: 「대기」 + 실행 모듈의 까닭 글
  expect(userFsmDecision([...through, sat], cancelled, undefined)).toEqual({ action: "대기", lines: ["사용자가 돌아와 앉아서 멈췄어요."] });
  expect(userFsmDecision(through, [executed(13, "running", "실행 중"), executed(20, "done", "완료")], undefined))
    .toEqual({ action: "컵 치우기", lines: ["컵을 다 치웠어요."] });
  // 행동 뒤에 다시 타이머가 켜지면 기다림으로 돌아간다
  const again = judged(60, 16, "drinking ongoing", [{ t: at(60), kind: "timer_start", trigger: "left seat" }], at(65), "left seat");
  expect(userFsmDecision([...through, sat, again], cancelled, undefined)).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
  // 한 판단 안에서도 마지막 사건을 본다(앞선 가전 Trigger로 멈춘 타이머를 이 사진의 자리 떠남이 다시 켬)
  const restarted = judged(70, 17, "drinking ongoing", [{ t: at(69), kind: "timer_stop", trigger: "tv on" },
    { t: at(70), kind: "timer_start", trigger: "left seat" }], at(75), "left seat");
  expect(userFsmDecision([restarted], [], undefined)).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
});

it("follows the accepted cup plan in archived bus records without replaying the completed proposal", () => {
  const clear = judged(43, 0, "watching_tv ongoing", [
    { t: at(43), kind: "action", trigger: "watching tv from sofa", action: "clear cup" },
  ]);
  const decision: StoredNodeDelivery = { ...clear, id: id++, topic: "/brain/decision", from: "brain", to: "manager",
    status: "valid", message: "컵 치우기", task_id: "userfsm-current-cup", userfsm: undefined };
  const active: StoredNodeDelivery = { ...decision, id: id++, topic: "/act/phone_changes", from: "act", to: "world",
    status: "running", task_id: "plan:userfsm-current-cup", received_ms: at(45) };
  const other: StoredNodeDelivery = { ...active, id: id++, status: "done", task_id: "plan:userfsm-other-cup", received_ms: at(70) };
  const complete: StoredNodeDelivery = { ...active, id: id++, status: "done", received_ms: at(80) };
  const later = judged(99, 0, "watching_tv ongoing");
  const rerun: StoredNodeDelivery = { ...active, id: id++, received_ms: at(102) };
  const through = [clear, decision, active, other];
  const result: TraceRow = {
    id: "cup-result", activity_id: "cup", rev: 1, kind: "EXECUTION", event: "activity_result", name: "활동 종료",
    input: "컵 치우기", output: "컵 정리 완료", state: "done", refs: { decision_id: decision.task_id },
    started_ms: at(45), ended_ms: at(80),
  };
  expect(userFsmDecision(through, [], undefined)).toEqual({ action: "컵 치우기", lines: ["컵을 치우고 있어요."] });
  expect(userFsmDecision([...through, complete], [], undefined)).toEqual({ action: "컵 치우기", lines: ["컵을 다 치웠어요."] });
  expect(userFsmDecision([...through, complete, later], [], undefined)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([...through, later], [], undefined, [], undefined, [result])).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([...through, complete, later, rerun], [], undefined)).toEqual({ action: "컵 치우기", lines: ["컵을 치우고 있어요."] });
});

it("waits before the accepted TV request and matches visual confirmation to that request", () => {
  const off = judged(39, 8, "watching_tv done", [
    { t: at(39), kind: "move", trigger: "left seat", from: "watching_tv ongoing", to: "watching_tv done" },
    { t: at(39), kind: "action", trigger: "left seat", action: "turn off tv" }], undefined, "left seat");
  const offer: StoredNodeDelivery = { ...off, id: id++, topic: "/brain/tv_intent", from: "brain", to: "manager",
    issued_ms: at(43), received_ms: at(43), status: "offer", message: "TV 끄기", task_id: "tv-request", userfsm: undefined };
  const receipt: StoredNodeDelivery = { ...offer, id: id++, topic: "/device/result", from: "devices", to: "act",
    status: "unknown", disposition: "recording_received", command_id: offer.task_id };
  const withdraw: StoredNodeDelivery = { ...offer, id: id++, issued_ms: at(44), received_ms: at(44), status: "withdraw" };
  expect(userFsmDecision([off], [], undefined)).toEqual({ action: "대기", lines: ["시청 구역이 비었는지 확인하고 있어요."] });
  expect(userFsmDecision([off, offer], [], { power: "off", requestId: "other" })).toEqual({ action: "TV 끄기", lines: ["TV를 끌게요."] });
  expect(userFsmDecision([off, offer], [], { power: "off", requestId: "tv-request" })).toMatchObject({ action: "TV 끄기", lines: ["TV가 꺼진 걸 확인했어요."] });
  expect(userFsmDecision([off, offer, withdraw], [], undefined)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([off, offer, receipt, withdraw], [], undefined)).toEqual({ action: "TV 끄기", lines: ["TV 끄기 명령이 접수됐어요."] });
});

it("shows the TV vacancy countdown, clears it on interruption and announces the recorded TV command", () => {
  const done = "watching_tv done";
  const departed = judged(103, 8, done, [
    { t: at(103), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: done },
  ], undefined, "left seat(sofa)");
  const empty = judged(109, 9, done, [
    { t: at(109), kind: "timer_start", trigger: "tv viewing area empty", activity: "watching_tv", device_id: "tv_living" },
  ], at(110), "tv viewing area empty");
  const active = { ...empty, userfsm: { ...empty.userfsm!, timer_ends: { drinking: at(110), watching_tv: at(111) } } };
  const interrupted = judged(110, 10, done, [
    { t: at(110), kind: "timer_stop", trigger: "tv vacancy interrupted", activity: "watching_tv", device_id: "tv_living" },
  ], undefined, "tv vacancy interrupted");
  const expired = judged(111, 11, done, [
    { t: at(111), kind: "action", trigger: "Timeout", action: "turn off tv", activity: "watching_tv", device_id: "tv_living" },
  ]);
  const offer = { ...expired, id: id++, topic: "/brain/tv_intent", from: "brain", to: "manager",
    message: "TV 끄기", status: "offer", task_id: "tv-off", device_id: "tv_living", userfsm: undefined };
  const receipt = { ...offer, id: id++, topic: "/device/result", from: "devices", to: "act", command_id: "tv-off",
    status: "unknown", disposition: "recording_received" };
  const other = { ...offer, id: id++, task_id: "other-tv-off", device_id: "tv_other" };

  expect(userFsmDecision([departed], [], undefined)).toEqual({ action: "대기", lines: ["시청 구역이 비었는지 확인하고 있어요."] });
  expect(userFsmDecision([departed, active], [], undefined)).toEqual({ action: "대기", lines: ["시청 구역이 계속 비어 있는지 2초 더 확인할게요."] });
  expect(userFsmDecision([departed, active], [], undefined, [], 1)).toEqual({ action: "대기", lines: ["시청 구역이 계속 비어 있는지 1초 더 확인할게요."] });
  expect(userFsmDecision([departed, active, interrupted], [], undefined)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([departed, active, expired], [], undefined)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  expect(userFsmDecision([departed, active, expired, offer, receipt, other], [], undefined)).toEqual({ action: "TV 끄기", lines: ["TV 끄기 명령이 접수됐어요."] });
});

it("ends the vacancy wait when the resident switches the TV off without a command", () => {
  const done = "watching_tv done";
  const departed = judged(103, 8, done, [
    { t: at(103), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: done },
  ], undefined, "left seat(sofa)");
  const off = judged(109, 9, done, [{ t: at(109), kind: "skip", trigger: "tv off", device_id: "tv_living" }], undefined, "tv off");
  expect(userFsmDecision([departed, off], [], undefined)).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
});

it("confirms the camera saw the requested TV go dark only after the matching command", () => {
  const choice = judged(109, 10, "watching_tv done", [
    { t: at(109), kind: "action", trigger: "Timeout", action: "turn off tv", activity: "watching_tv", device_id: "tv_living" },
  ]);
  const offer = { ...choice, id: id++, topic: "/brain/tv_intent", from: "brain", to: "manager", task_id: "tv-off",
    device_id: "tv_living", status: "offer", message: "TV 끄기", userfsm: undefined };
  const command = { ...offer, id: id++, topic: "/device/command", from: "act", to: "devices", status: "requested",
    command_id: "tv-off", message: "TV 끄기 요청" };
  const received = { ...command, id: id++, topic: "/device/result", from: "devices", to: "act", status: "unknown",
    disposition: "recording_received" };
  const photo = judged(112, 11, "watching_tv done");
  const screenOff = (device: string, t = at(112)): StoredNodeDelivery => ({ ...photo, observed_ms: t,
    userfsm: { ...photo.userfsm!, sofa_viewing: { t, frame_id: "photo-dark", observation: { kind: "screen_off", device_id: device } } } });
  const through = [choice, offer, command, received];
  const receipt = ["TV 끄기 명령이 접수됐어요."];
  const confirmed = ["TV가 꺼진 걸 확인했어요."];
  expect(userFsmDecision(through, [], undefined)?.lines).toEqual(receipt);
  expect(userFsmDecision([...through, screenOff("tv_bedroom")], [], undefined)?.lines).toEqual(receipt);
  expect(userFsmDecision([...through, screenOff("tv_living", at(110))], [], undefined)?.lines).toEqual(receipt);
  expect(userFsmDecision([...through, screenOff("tv_living")], [], undefined)?.lines).toEqual(confirmed);
  const later = judged(114, 12, "watching_tv done");
  const notWatching = { ...later, userfsm: { ...later.userfsm!, sofa_viewing: {
    t: at(114), frame_id: "photo-away", observation: { kind: "not_watching" as const },
  } } };
  const screenOn = { ...later, topic: "/device/changes", from: "devices", device_id: "tv_living", power: "on" as const,
    state_source: "camera" as const, status: "confirmed", userfsm: undefined };
  expect(userFsmDecision([...through, screenOff("tv_living"), notWatching], [], undefined)?.lines).toEqual(confirmed);
  expect(userFsmDecision([...through, screenOff("tv_living"), screenOn], [], undefined)?.lines).not.toEqual(confirmed);
  const turnedBackOn = { ...command, id: id++, command_id: "new-request", message: "TV 켜기 요청", received_ms: at(120) };
  expect(userFsmDecision([...through, screenOff("tv_living"), turnedBackOn], [], undefined)?.lines).not.toEqual(confirmed);
  const next = { ...command, id: id++, topic: "/phone/command_sent", from: "phone", status: "sent", received_ms: at(115), observed_ms: at(115),
    step_id: "new-plan:1", caption: "식탁으로 이동해 주세요" };
  expect(userFsmDecision([...through, screenOff("tv_living"), next], [], undefined)?.lines).toEqual(["다음 변화를 기다릴게요."]);
});

it.each([true, false])("live=%s shows the matching cup inspection with the phone instruction", live => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(at(39));
  const accepted = { ...timeout, id: id++, topic: "/brain/decision", from: "brain", to: "manager", status: "valid",
    message: "컵 치우기", task_id: "userfsm-cup", userfsm: undefined };
  const plan = "plan:userfsm-cup";
  const instruction = { ...accepted, id: id++, topic: "/phone/command_sent", from: "phone", to: "recorder", status: "sent",
    task_id: plan, step_id: plan + ":1", observed_ms: at(38.3), received_ms: at(38.3) };
  const target: TraceRow = { id: "move", activity_id: "cup", rev: 1, kind: "EXECUTION", event: "move", name: "이동 안내", input: "컵 1",
    output: "시연자 수행 대기", state: "pending", started_ms: at(38.3), ended_ms: null, refs: { plan_id: plan, object_id: "cup_1" } };
  const confirmed: SessionTraceRow = { id: "checked", activity_id: "watch", rev: 1, kind: "OBSERVATION", event: "object_changed",
    name: "물건 상태 변화", input: "컵 1", output: "상태 변화 확인", state: "done", started_ms: null, ended_ms: null,
    refs: { object_id: "cup_1" }, observation: { kind: "state", subject: "cup_1", state: "empty", ...(live ? { observed_ms: at(38.8) } : {}) },
    ...(live ? {} : { recordedRevision: { id: 2000, seq: timeout.seq, session: timeout.session, atMs: at(38.8) } }) };
  const noChange = judged(38.9, 13, "drinking done");
  const step = { ...accepted, id: id++, topic: "/robot/changes", from: "act", to: "recorder", robot_state: "run",
    step: { plan_id: plan, number: 1, label: "식탁으로 가기" } } satisfies StoredNodeDelivery;
  const dialogue = "컵이 비어 있는 걸 확인했어요";
  const go = "식탁으로 이동해 주세요";
  const pick = "컵을 들어 주세요";
  const controller = (traceRows: SessionTraceRow[], current = go, more: StoredNodeDelivery[] = []) => ({
    latest: null, shown: null, point: { key: "p", seq: timeout.seq, atMs: at(39) }, through: [timeout, accepted, instruction, noChange, ...more],
    stateDeliveries: [step], live, playing: false, videoClock: { current: null }, phoneCommand: current, traceRows, exportTime: live ? undefined : 0,
  }) as unknown as SessionController;
  const pane = (rows: SessionTraceRow[], current = go, more: StoredNodeDelivery[] = []) =>
    <ManualSessionPane session={controller(rows, current, more)} liveCommand={current} liveTrace={rows} />;
  const view = render(pane([target, { ...confirmed, observation: { kind: "state", subject: "cup_1", state: "in_hand" } }]));
  const card = within(screen.getByRole("region", { name: "현재 판단" }));
  expect(card.queryByText(dialogue)).not.toBeInTheDocument();
  view.rerender(pane([target, { ...confirmed, refs: { ...confirmed.refs, object_id: "cup_2" },
    observation: { kind: "state", subject: "cup_2", state: "empty" } }]));
  expect(card.queryByText(dialogue)).not.toBeInTheDocument();
  view.rerender(pane([target, confirmed]));
  expect(card.getByText(dialogue)).toBeVisible();
  expect(card.getByText(go)).toBeVisible();
  const next = { ...instruction, id: id++, step_id: plan + ":2", observed_ms: at(41), received_ms: at(41) };
  view.rerender(pane([target, confirmed], pick, [next]));
  expect(card.queryByText(dialogue)).not.toBeInTheDocument();
  expect(card.getByText(pick)).toBeVisible();
});

it("restores a missing archived selection from the accepted request at its recorded time", () => {
  const offered: StoredNodeDelivery = {
    id: 1000, event: "node_delivery", session: "s", seq: 7, topic: "/brain/tv_intent", from: "brain", to: "manager",
    task_id: "tv-request", status: "offer", message: "TV 끄기", issued_ms: at(39), received_ms: at(40),
  };
  const executed: TraceRow = { id: "tv-execution", activity_id: "tv", rev: 1, kind: "TOOL", event: "tv_off_run", name: "끄기 실행",
    input: "TV · 끄기", output: "명령 수신", state: "done", refs: { request_id: "tv-request", object_id: "tv_living" },
    started_ms: at(41), ended_ms: at(42) };
  expect(recentSessionTraceRows([], [], [], true, [], at(0))).toEqual([]);
  expect(recentSessionTraceRows([executed], [], [], true, [offered], at(0))).toMatchObject([
    { event: "action", output: "TV 끄기", refs: { request_id: "tv-request", object_id: "tv_living" }, started_ms: at(39), ended_ms: at(40) },
    { event: "tv_off_run", output: "명령 수신", started_ms: at(41), ended_ms: at(42) },
  ]);
});

it.each([true, false])("live=%s에서 현재 판단과 상태 카드를 위에 두고 타이머가 꺼져도 마스코트 옆 칸을 유지한다", live => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(at(32));
  const snapshot = { session: "s", home: "test", seq: 15, versions: { fsm: 0, policy: 0 }, fsm: { states: [], edges: [] },
    catalog: { states: [], signals: [], actions: [] }, runtime: { current: null, decision: null }, entries: [executed(13, "running", "실행 중")],
  } as unknown as ManualSnapshot;
  const session = (through: StoredNodeDelivery[]) => ({
    latest: snapshot, shown: snapshot, seq: 15, point: { key: "p", seq: 15, atMs: at(40) },
    through, stateDeliveries: [], space: null, videoClock: { current: null }, phoneCommand: null, points: [], index: 0, count: 0,
    live, playing: false, error: "", traceRows: [], userFsmRecord: true, phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: live ? undefined : 0,
    clipStartMs: T0, clipRange: null, seek: () => {}, seekFilmMs: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  }) as unknown as SessionController;
  const view = render(<ManualSessionPane session={session([])} />);
  const card = screen.getByRole("region", { name: "현재 판단" });
  const states = screen.getByRole("region", { name: "현재 상태" });
  expect(card.parentElement?.firstElementChild).toBe(card);
  expect(card.nextElementSibling).toBe(states);
  const slot = card.querySelector<HTMLElement>('[role="timer"]')!;
  expect(card.firstElementChild).toHaveAttribute("data-monitor-mascot");
  expect(slot).toBeEmptyDOMElement();
  const active = { ...quiet, userfsm: { ...quiet.userfsm!, state: "watching_tv ongoing",
    activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } } };
  view.rerender(<ManualSessionPane session={session([left, active])} />);
  const fullActivity = "drinking ongoing, watching_tv ongoing";
  const person = within(states).getByRole("button", { name: "User state watching_tv ongoing" });
  expect(within(states).getByRole("button", { name: "Robot state —" })).toBeInTheDocument();
  fireEvent.click(person);
  expect(within(screen.getByRole("dialog")).getByText(fullActivity)).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(within(card).getByRole("timer")).toBe(slot);
  expect(within(slot).getByText("timer")).toBeVisible();
  expect(within(slot).getByText("3s")).toBeVisible();
  expect(card.querySelector("[data-decision-action]")).toHaveTextContent(/^대기$/);
  expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^3초 기다릴게요$/);
  if (live) {
    act(() => vi.advanceTimersByTime(1000));
    expect(slot).toHaveTextContent("2s");
    expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^2초 기다릴게요$/);
  }
  view.rerender(<ManualSessionPane session={session([left, judged(33.5, 11, "drinking ongoing", [], at(35))])} />);
  expect(slot).toHaveTextContent("2s");
  if (live) act(() => vi.advanceTimersByTime(2000));
  view.rerender(<ManualSessionPane session={session([left, judged(35, 11, "drinking ongoing", [], at(35))])} />);
  expect(slot).toHaveTextContent("0s");
  view.rerender(<ManualSessionPane session={session([left, quiet, timeout])} />);
  expect(card.lastElementChild).toBe(slot);
  expect(slot).toBeEmptyDOMElement();
  expect(card.querySelector("[data-decision-action]")).toHaveTextContent(/^컵 치우기$/);
  expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^컵을 치우고 있어요$/);

  const pickup = { ...timeout, topic: "/robot/changes", robot_state: "run",
    step: { plan_id: "cup-plan", number: 2, label: "컵 집기" } } satisfies StoredNodeDelivery;
  const watching = { ...timeout, userfsm: { ...timeout.userfsm!, activities: { watching_tv: "watching_tv ongoing" } } };
  const run = { ...session([left, active, watching]), stateDeliveries: [pickup] };
  view.rerender(<ManualSessionPane session={{ ...run, phoneCommand: "녹화에서 컵을 들어 주세요" }} liveCommand="현재 컵을 들어 주세요" />);
  expect(within(states).getByRole("button", { name: "User state watching_tv ongoing" })).toBeVisible();
  const judgment = () => card.querySelector("[data-decision-action]")?.textContent;
  const dialogue = () => card.querySelector("[data-dialogue]")?.textContent;
  expect(judgment()).toBe("컵 집기");
  expect(dialogue()).toBe(live ? "현재 컵을 들어 주세요" : "녹화에서 컵을 들어 주세요");
  expect(card.querySelectorAll("p")).toHaveLength(1);
  view.rerender(<ManualSessionPane session={run} liveCommand={null} />);
  expect(judgment()).toBe("컵 집기");
  expect(dialogue()).toBeUndefined();
  view.rerender(<ManualSessionPane session={{ ...run, phoneCommand: "컵 집기" }} liveCommand="컵 집기" />);
  expect(judgment()).toBeUndefined();
  expect(dialogue()).toBe("컵 집기");
  view.rerender(<ManualSessionPane session={session([])} liveCommand={null} />);
  const idle = card.textContent;
  expect(idle).not.toContain("컵 집기");
  const tool: TraceRow = { id: "turn-off", activity_id: "tv", rev: 1, refs: { object_id: "tv_1" },
    kind: "TOOL", name: "끄기 실행", input: "TV", output: "결과 대기 중", state: "pending", started_ms: at(45), ended_ms: null };
  view.rerender(<ManualSessionPane session={{ ...session([]), traceRows: [tool] }} liveTrace={[tool]} />);
  expect(judgment()).toBe("TV · 끄기 실행");
  expect(dialogue()).toBeUndefined();
  const result = { ...tool, rev: 2, state: "done" as const, ended_ms: at(46) };
  view.rerender(<ManualSessionPane session={{ ...session([]), traceRows: [result] }} liveTrace={[result]} />);
  expect(card.textContent).toBe(idle);
});

it("shows the latest active state and falls back to the last entered state when no activities remain", () => {
  const on = (j: StoredNodeDelivery, activities: Record<string, string>): StoredNodeDelivery => ({ ...j, userfsm: { ...j.userfsm!, activities } });
  expect(userFsmState([on(judged(44, 20, "drinking done"), { watching_tv: "watching_tv ongoing" })])).toBe("watching_tv ongoing");
  expect(userFsmState([on(judged(40, 19, "watching_tv ongoing", [], at(46)), { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" })])).toBe("watching_tv ongoing");
  expect(userFsmState([on(judged(36, 12, "drinking done"), {})])).toBe("drinking done");
});

it("prefers a re-entered activity over insertion order when another activity ends", () => {
  const active = { working: "working ongoing", watching_tv: "watching_tv ongoing" };
  const first = judged(39, 18, "watching_tv ongoing");
  const finished = judged(40, 19, "drinking done", [
    { t: at(40), kind: "move", trigger: "working started", from: "watching_tv ongoing", to: "working ongoing" },
    { t: at(40), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
  ]);
  const prior = { ...first, userfsm: { ...first.userfsm!, activities: { ...active, drinking: "drinking ongoing" } } };
  const latest = { ...finished, userfsm: { ...finished.userfsm!, activities: active } };
  expect(userFsmState([prior, latest])).toBe("working ongoing");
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
  expect(userFsmDecision(through, [], undefined, runs([cancelRow]))).toEqual({ action: "대기", lines: ["사람이 그 물건을 쓰는 중이라 멈췄어요."] });
  // 앉음(의자)이 원인이면 그 글
  const sitCancel = activity(at(38) + 30, seatedAfter.received_ms + 3);
  expect(userFsmDecision([left, quiet, timeout, seatedAfter], [], undefined, [cancelledRun(sitCancel, cancelCauses([seatedAfter]))!]))
    .toEqual({ action: "대기", lines: ["사용자가 돌아와 앉아서 멈췄어요."] });
  // 원인을 모르면 기다림 글
  expect(userFsmDecision(through, [], undefined, runs([activity(at(38) + 30, null)]))).toEqual({ action: "대기", lines: ["다음 변화를 기다릴게요."] });
  // 이 행동보다 먼저 열린 실행의 취소는 이 행동의 것이 아니다
  expect(userFsmDecision(through, [], undefined, runs([activity(at(20), at(25))]))).toEqual({ action: "컵 치우기", lines: ["컵을 치울게요."] });
  // 다시 자리를 떠 타이머가 켜지면 타이머 기다림
  const again = judged(60, 16, "drinking ongoing", [{ t: at(60), kind: "timer_start", trigger: "left seat" }], at(65), "left seat");
  expect(userFsmDecision([...through, again], [], undefined, runs([cancelRow]))).toEqual({ action: "대기", lines: ["5초 기다릴게요."] });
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
    clipStartMs: T0, clipRange: null, seek: () => {}, seekFilmMs: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  } as unknown as SessionController;
  render(<ManualSessionPane session={session} />);
  const card = screen.getByRole("region", { name: "현재 판단" });
  expect(card.querySelector("[data-decision-action]")).toHaveTextContent(/^대기$/);
  expect(card.querySelector("[data-dialogue]")).toHaveTextContent(/^사람이 그 물건을 쓰는 중이라 멈췄어요$/);
  const trace = screen.getByRole("region", { name: "Agent Trace" });
  const last = [...trace.querySelectorAll("tbody tr")].at(-1)!;
  const cells = [...last.querySelectorAll("td")];
  expect(cells.map(td => td.textContent)).toEqual(["Cancel", "personholdingbottle_1start", "rest cancelled"]);
  expect([...cells[1]!.querySelectorAll("[data-graph-node], [data-graph-relation]")].map(el => el.textContent)).toEqual(["person", "holding", "bottle_1"]);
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
