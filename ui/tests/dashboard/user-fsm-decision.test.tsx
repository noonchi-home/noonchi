// 현재 판단 카드·사용자 상태 카드의 타이머: 사용자 FSM 판단(/userfsm/happened)과 실행 기록(실행 영수증)으로 정답 표 장면을 보인다
// (plans/2026-12-03-demo-expectations.md 4·5절: 08 자리 떠남 → Start_Timer → Timeout → 컵 치우기 → 다시 앉음 → 취소, 02 자리 떠남 → TV 끄기 → 꺼짐).
import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ManualEntry, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import type { StoredNodeDelivery } from "../../../src/contract/node-delivery.ts";
import type { UserFsmEvent } from "../../../src/contract/userfsm.ts";
import { userFsmDecision, userFsmState } from "../../src/dashboard/user-fsm";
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

it("사용자 상태 카드: 타이머가 세는 동안 FSM 상태 뒤에 남은 초(판단한 사진 시각 기준, 올림)를 붙인다", () => {
  expect(userFsmState([left])).toBe("음수 중 · 타이머 5초");
  expect(userFsmState([left, quiet])).toBe("음수 중 · 타이머 3초");
  expect(userFsmState([left, quiet, judged(33.5, 11, "drinking ongoing", [], at(35))])).toBe("음수 중 · 타이머 2초");
  expect(userFsmState([left, quiet, timeout])).toBe("음수 끝");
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
  expect(userFsmDecision([...through, sat], cancelled, false)).toEqual({ action: "컵 치우기", lines: ["사용자가 돌아와 앉아서 멈췄어요."] });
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

it("대시보드: 사용자 FSM 판단이 있으면 현재 판단 카드는 그 행동과 실행 말을 보이고, 상태 카드는 타이머 남은 초를 보인다", () => {
  const snapshot = { session: "s", home: "test", seq: 15, versions: { fsm: 0, policy: 0 }, fsm: { states: [], edges: [] },
    catalog: { states: [], signals: [], actions: [] }, runtime: { current: null, decision: null }, entries: [executed(13, "running", "실행 중")],
  } as unknown as ManualSnapshot;
  const session = (through: StoredNodeDelivery[]) => ({
    latest: snapshot, shown: snapshot, seq: 15, point: { key: "p", seq: 15, atMs: at(40) },
    through, stateDeliveries: [], space: null, videoClock: { current: null }, phoneCommand: null, points: [], index: 0, count: 0,
    live: false, playing: false, error: "", traceRows: [], phoneAcknowledgement: undefined, archivedNodAge: undefined, exportTime: 0,
    clipStartMs: T0, clipRange: null, seek: () => {}, seekKey: null, goLive: () => {}, toggle: () => {},
  }) as unknown as SessionController;
  const view = render(<ManualSessionPane session={session([left, quiet])} />);
  const card = () => screen.getByRole("region", { name: "현재 판단" });
  expect(screen.getByRole("region", { name: "현재 상태" }).querySelector("strong")).toHaveTextContent(/^음수 중 · 타이머 3초$/);
  expect(card().querySelector("[data-decision-action]")).toHaveTextContent(/^대기$/);
  expect(card().querySelector("[data-dialogue]")).toHaveTextContent(/^“3초 기다릴게요\.”$/);
  view.rerender(<ManualSessionPane session={session([left, quiet, timeout])} />);
  expect(card().querySelector("[data-decision-action]")).toHaveTextContent(/^컵 치우기$/);
  expect(card().querySelector("[data-dialogue]")).toHaveTextContent(/^“컵을 치우고 있어요\.”$/);
});

it("사용자 상태 카드: 켜진 활동(activities)이 있으면 그 상태들을, 없거나 비었으면 마지막으로 들어간 상태를 보인다(여러 활동, 명세 2026-12-03)", () => {
  const on = (j: StoredNodeDelivery, activities: Record<string, string>): StoredNodeDelivery => ({ ...j, userfsm: { ...j.userfsm!, activities } });
  expect(userFsmState([on(judged(44, 20, "drinking done"), { watching_tv: "watching_tv ongoing" })])).toBe("TV 시청 중");
  expect(userFsmState([on(judged(40, 19, "watching_tv ongoing", [], at(46)), { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" })])).toBe("음수 중, TV 시청 중 · 타이머 6초");
  expect(userFsmState([on(judged(36, 12, "drinking done"), {})])).toBe("음수 끝");
});
