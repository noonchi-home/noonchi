import { describe, expect, it } from "vitest";
import type { ServerMessage } from "../../../src/contract/events.ts";
import type { PendingGoal } from "../../../src/contract/goal.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { EMPTY_DASH, reduceDash, stepIndex } from "../../src/dashboard/data";
import { BOX, BRANCHES, PLAN, branchDecision, matchedEye, planAt, seenEvent } from "./fixtures";

const feed = (ms: ServerMessage[]) => ms.reduce((s, m) => reduceDash(s, m), EMPTY_DASH);
describe("대시보드 자료", () => {
  it("uses the browser clock for the TV timer while a cup timer is active and resumes the cup clock after a stop", () => {
    const both = reduceDash(EMPTY_DASH, { type: "userfsm_timer", now_ms: 20_000, end_ms: 21_000,
      timer_ends: { drinking: 21_000, watching_tv: 22_000 } }, 100_000);
    expect(both).toMatchObject({ timerEndMs: 102_000, tvVacancyTimer: true });
    const stopped = reduceDash(both, { type: "userfsm_timer", now_ms: 20_500, end_ms: 21_000,
      timer_ends: { drinking: 21_000 } }, 100_500);
    expect(stopped).toMatchObject({ timerEndMs: 101_000, tvVacancyTimer: false });
    expect(reduceDash(stopped, { type: "userfsm_timer", now_ms: 21_000, end_ms: null }).timerEndMs).toBeNull();
  });
  it("관찰 학습 메시지로 learning이 바뀌고(같은 값이면 그대로), hello에서 꺼짐으로 돌아간다", () => {
    const s = reduceDash(EMPTY_DASH, { type: "learning", on: true });
    expect(EMPTY_DASH.learning).toBe(false);
    expect(s.learning).toBe(true);
    expect(reduceDash(s, { type: "learning", on: true })).toBe(s);
    expect(reduceDash(s, { type: "learning", on: false }).learning).toBe(false);
    expect(reduceDash(s, { type: "hello", devices: 0, provider: null, hub: "memory", home: null }).learning).toBe(false);
  });

  it("day 메시지를 받아 두고 hello에서 지운다", () => {
    const day = { today: "2026-11-28", real_today: "2026-11-27", shift: 1, finish: true, closing: false };
    const s = reduceDash(EMPTY_DASH, { type: "day", day });
    expect(s.day).toEqual(day);
    expect(reduceDash(s, { type: "hello", devices: 0, provider: null, hub: "memory", home: null }).day).toBeNull();
  });

  it("Trace 재접속과 300회 실시간 갱신 뒤에도 진행 행을 보존하고 이전 판본과 집의 갱신을 걸러낸다", () => {
    const hello: ServerMessage = { type: "hello", devices: 0, provider: null, hub: "memory", home: "home", trace_epoch: "e1" };
    const pending: TraceRow = { id: "e1:1", activity_id: "e1:a", rev: 1, kind: "EXECUTION", name: "이동 안내", input: "식탁",
      output: "시연자 수행 대기", refs: { plan_id: "p1" }, started_ms: 1, ended_ms: null, state: "pending" };
    const live = (rows: TraceRow[], epoch = "e1"): ServerMessage => ({ type: "trace", epoch, rows });
    const models = Array.from({ length: 300 }, (_, i) => live([{ ...pending, id: `e1:${i + 2}`, kind: "LLM", ended_ms: 10, state: "done" }]));
    const during = feed([hello, live([pending]), ...models]);
    expect(during.trace).toHaveLength(240);
    expect(during.trace).toContainEqual(pending);
    const cancelled: TraceRow = { ...pending, rev: 2, ended_ms: 20, output: "중단", state: "cancelled" };
    const reconnected = feed([hello, live(during.trace), live([cancelled]), live([pending]), live([{ ...pending, rev: 3 }])]);
    expect(reconnected.trace.filter(r => r.id === pending.id)).toEqual([cancelled]);
    const changed = reduceDash(reconnected, { ...hello, trace_epoch: "e2" });
    expect(reduceDash(changed, live([cancelled])).trace).toEqual([]);
  });

  it("진행 중 목표의 완료된 시작 근거를 긴 실시간 세션과 재접속에서 보존하고 종료 뒤 정리한다", () => {
    const hello: ServerMessage = { type: "hello", devices: 0, provider: null, hub: "memory", home: "home", trace_epoch: "e1" };
    const goal = { id: "e1:1", activity_id: "e1:a", rev: 1, kind: "AGENT", name: "목표 준비", input: "컵 1 · 식탁",
      output: "준비 시작", refs: { goal_id: "g1" }, started_ms: null, ended_ms: null, state: "done", retained: true } as const;
    const live = (rows: TraceRow[]): ServerMessage => ({ type: "trace", epoch: "e1", rows });
    const churn = (start: number) => Array.from({ length: 300 }, (_, i) => live([{
      ...goal, retained: undefined, id: `model-${start + i}`, activity_id: `other-${i}`, refs: {}, kind: "LLM",
    }]));
    const open = feed([hello, live([goal]), ...churn(0)]);
    expect(open.trace.find(row => row.id === goal.id)).toEqual(goal);
    const command: TraceRow = { ...goal, retained: undefined, kind: "EXECUTION", name: "이동 안내", state: "pending", id: "e1:cmd",
      refs: { goal_id: "g1", plan_id: "p1" } };
    const revived = feed([hello, live(open.trace), live([command])]);
    expect(revived.trace.filter(row => row.activity_id === goal.activity_id)).toEqual([goal, command]);
    const released = reduceDash(revived, live([{ ...goal, retained: undefined, rev: 2 }]));
    expect(released.trace.map(row => row.id)).toEqual(revived.trace.map(row => row.id));
    expect(feed([hello, live(revived.trace), live([{ ...goal, retained: undefined, rev: 2 }]), ...churn(300)]).trace)
      .not.toContainEqual(expect.objectContaining({ id: goal.id }));
  });
  it("사용자 A@10 재전송 뒤 A@30으로 돌아간 전이를 보존하고 늦은 B@20도 사이에 넣는다", () => {
    const a10 = { type: "person", state: "A", name: "읽는 중", since_ms: 10, source: "world", decision_id: null } as const;
    const b20 = { ...a10, state: "B", name: "공부 중", since_ms: 20 };
    const a30 = { ...a10, since_ms: 30 };
    for (const messages of [[a10, b20, { ...a10 }, a30], [a10, a30, b20, { ...a10 }]]) {
      const dash = feed(messages);
      expect(dash.people.map(p => [p.state, p.at_ms])).toEqual([["A", 10], ["B", 20], ["A", 30]]);
    }
  });
  it("로봇 이동@20 뒤 도착한 지켜봄@10은 이전 상태로 남고 재전송은 한 번만 센다", () => {
    const move = { type: "robot", state: "move", step: null, since_ms: 20 } as const;
    const idle = { type: "robot", state: "idle", step: null, since_ms: 10 } as const;
    const dash = feed([move, idle, { ...idle }, { ...move }]);
    expect(dash.robots).toEqual([idle, move]);
  });
  it("seq가 더 작은 늦은 판단은 화면에 쓰지 않는다", () => {
    const late = feed([branchDecision(BRANCHES.clear, 2), { type: "plan", plan: PLAN }, branchDecision(BRANCHES.water, 1)]);
    expect(late.decision!.seq).toBe(2);
    expect(late.decision!.action).toBe("컵 치우기");
  });
  it("받은 계획의 현재 단계를 표시하고 오래된 판본은 무시한다", () => {
    const active = planAt(2);
    const state = feed([{ type: "plan", plan: active }]);
    expect(stepIndex(EMPTY_DASH.plan)).toBe(0);
    expect(stepIndex(state.plan)).toBe(2);
    expect(reduceDash(state, { type: "plan", plan: PLAN })).toBe(state);
  });

  it("맞춤이 풀려 추정 눈이 오면 이전 실측 좌표를 지운다", () => {
    const eye = matchedEye();
    const state = feed([{ type: "eye", eye }]);
    expect(state.eye).toEqual(eye);
    expect(reduceDash(state, { type: "eye", eye: { ...eye, estimated: true } }).eye).toBeNull();
  });

  it("물체 모양 메시지는 대시보드 리듀서를 갱신하지 않는다", () => {
    expect(reduceDash(EMPTY_DASH, seenEvent([BOX]))).toBe(EMPTY_DASH);
  });

  it("미리 세운 목표(goal)와 습관 FSM 그림(habit)을 보존한다. 같은 판본 habit은 같은 자료다. hello는 지운다", () => {
    const g: PendingGoal = {
      id: "goal-1", action: "컵 치우기", state: "left_cup", trigger: "t", object: "cup_1", cls: "cup", status: "armed", prep: "ready", reason: null, text: "컵을 두고 자리를 뜨면 컵을 치울게요",
      armed_ms: 1, ready_ms: 2, gone_ms: null, fired_ms: null, plan: null,
    };
    const habit = { version: 1, initial: "drinking", states: [{ id: "drinking", name: "먹거나 마시는 중", learned: false }], transitions: [] };
    let s = reduceDash(EMPTY_DASH, { type: "goal", goal: g });
    expect(s.goal).toEqual(g);
    s = reduceDash(s, { type: "habit", habit });
    expect(s.habit).toEqual(habit);
    expect(reduceDash(s, { type: "habit", habit: { ...habit } })).toBe(s);
    s = reduceDash(s, { type: "hello", devices: 0, provider: null, hub: "memory", home: null });
    expect([s.goal, s.habit]).toEqual([null, null]);
  });

  it("hello면 처음으로 돌린다(접속 스냅숏이 뒤따름)", () => {
    expect(reduceDash(feed([{ type: "eye", eye: matchedEye() }, { type: "plan", plan: PLAN }]), { type: "hello", devices: 1, provider: null, hub: "memory", home: "mokryeon_180b" })).toEqual(EMPTY_DASH);
  });
});
