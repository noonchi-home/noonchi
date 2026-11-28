// 대시보드 「시스템 상태」 세 줄: 받은 자료(사람 상태 · 판단 · 목표 · 로봇 · 계획 명령 · 트레이스 가전 줄)만으로 그린다. 글은 낱말 표 그대로.
import { describe, expect, it } from "vitest";
import type { PendingGoal } from "../../../src/contract/goal.ts";
import type { TraceRow } from "../../../src/contract/trace.ts";
import { systemState } from "../../src/dashboard/system-state";

const goal = (o: Partial<PendingGoal>): PendingGoal => ({
  id: "goal-1", action: "컵 치우기", state: "drinking", trigger: "t", object: "cup_1", cls: "cup", status: "checking", prep: "ready", reason: null,
  ...o,
} as PendingGoal);
const tool = (input: string, output: string, n: number): TraceRow => ({
  id: `a:${n}`, activity_id: "a", rev: 1, refs: { request_id: "tv:1", object_id: "tv_1" }, kind: "TOOL", name: "끄기 실행", input, output, started_ms: n, ended_ms: n, state: "done",
});
const base = { people: [], decision: null, goal: null, learning: false, robot: null, command: null, step: null, trace: [] };

describe("시스템 상태", () => {
  it("사람 상태 FSM: 직전 → 지금 상태는 짧은 이름이고, 마지막 판단이 그 화살표를 골랐으면 화살표에 그 행동 이름", () => {
    const s = systemState({ ...base,
      people: [{ state: "drinking", at_ms: 1 }, { state: "away", at_ms: 2 }],
      decision: { fsm: { state: "away", from: "drinking", next_index: 0, to: "*", on: "o", when: null, action: "컵 치우기", learned: true } } as never });
    expect(s.person).toEqual({ prev: "마시는 중", now: "자리에 없음", edge: "컵 치우기" });
    expect(systemState({ ...base, people: [{ state: "watching_tv", at_ms: 1 }] }).person).toEqual({ prev: null, now: "TV 보는 중", edge: null });
    expect(systemState(base).person).toEqual({ prev: null, now: null, edge: null });
  });

  it("에이전트 판단: 목표의 행동과 상태 글, 확인 중이면 갈 수 있는 다음 길 셋. 목표가 없으면 「일상 관찰 중」, 관찰 학습 중이면 「관찰 학습 중」", () => {
    expect(systemState({ ...base, goal: goal({ status: "checking" }) }).agent).toEqual({ action: "컵 치우기", state: "다음 활동 관찰 중", next: ["다른 활동 확인", "컵 사용 계속", "준비 시간 지남"] });
    expect(systemState({ ...base, goal: goal({ status: "fired", meal: { zone: "z", surface: "t", activity: "drinking" }, next_state: "watching_tv" }) }).agent)
      .toMatchObject({ state: "다른 활동 확인", next: [] });
    expect(systemState({ ...base, goal: goal({ status: "dropped", reason: "resumed" }) }).agent).toMatchObject({ state: "컵 사용 계속" });
    expect(systemState({ ...base, goal: goal({ status: "armed", prep: "planning" }) }).agent).toMatchObject({ state: "미리 계획 작성 중" });
    expect(systemState(base).agent).toEqual({ action: null, state: "일상 관찰 중", next: [] });
    expect(systemState({ ...base, learning: true }).agent).toEqual({ action: null, state: "관찰 학습 중", next: [] });
  });

  it("로봇 동작: 로봇 상태 글, 지금 계획 단계(폰 명령 글, 없으면 단계 이름), 가전 결과는 마지막 가전 도구 줄의 대상 · 결과", () => {
    const s = systemState({ ...base, robot: { type: "robot", state: "run", step: null, at_ms: 1 } as never, command: "식탁으로 가 주세요", step: "식탁으로 가기",
      trace: [tool("TV", "가전 응답 확인", 2)] });
    expect(s.robot).toEqual({ state: "실행 중", step: "식탁으로 가 주세요", device: "TV · 가전 응답 확인" });
    expect(systemState({ ...base, step: "식탁으로 가기" }).robot).toEqual({ state: "지켜봄", step: "식탁으로 가기", device: null });
  });
});
