import { describe, expect, it } from "vitest";
import { checkFsm, rulesPrompt, type Lists, type UserFsm } from "../src/brain/userfsm/fsm.js";

const lists: Lists = {
  states: ["drinking ongoing", "drinking done", "watching_tv ongoing", "watching_tv done"],
  signals: ["자리 떠남", "물을 마심", "tv on", "소파에 앉음"],
  actions: ["clear cup", "turn on tv", "turn off tv"],
};

// 2026-11-28 회의 예시 FSM(음수·TV시청, 화살표 10개)
const example = (): UserFsm => ({
  states: [
    { id: "drinking ongoing", timerSec: 10, next: [
      { on: ["자리 떠남"], action: "Start_Timer", to: "drinking ongoing" },
      { on: ["물을 마심"], action: "Stop_Timer", to: "drinking ongoing" },
      { on: ["Timeout"], action: "clear cup", to: "drinking done" },
      { on: ["tv on"], action: "clear cup", to: "watching_tv ongoing" },
    ] },
    { id: "drinking done", next: [
      { on: ["물을 마심"], to: "drinking ongoing" },
      { on: ["소파에 앉음", "tv on"], action: "turn on tv", to: "watching_tv ongoing" },
    ] },
    { id: "watching_tv ongoing", timerSec: 10, next: [
      { on: ["자리 떠남"], action: "Start_Timer", to: "watching_tv ongoing" },
      { on: ["소파에 앉음"], action: "Stop_Timer", to: "watching_tv ongoing" },
      { on: ["Timeout"], action: "turn off tv", to: "watching_tv done" },
    ] },
    { id: "watching_tv done", next: [
      { on: ["소파에 앉음", "tv on"], action: "turn on tv", to: "watching_tv ongoing" },
    ] },
  ],
});

const broken = (edit: (f: UserFsm) => void) => { const f = example(); edit(f); return checkFsm(f, lists); };

describe("사용자 FSM 규칙", () => {
  it("회의 예시 FSM은 규칙을 하나도 어기지 않는다", () => {
    expect(checkFsm(example(), lists)).toEqual([]);
  });

  it("지시문은 규칙 9개에 번호를 붙인다", () => {
    const lines = rulesPrompt(lists).split("\n");
    expect(lines).toHaveLength(9);
    expect(lines[0]).toContain("drinking ongoing, drinking done, watching_tv ongoing, watching_tv done");
  });

  it("규칙마다 어긴 FSM을 잡는다", () => {
    expect(broken((f) => { f.states[0]!.id = "spacing_out ongoing"; })).toContain("상태 spacing_out ongoing: 상태 목록에 없다");
    expect(broken((f) => { f.states.push({ id: "drinking done", next: [] }); })).toContain("상태 drinking done: 두 번 나온다");
    expect(broken((f) => { f.states.splice(1, 1); })).toContain("상태 drinking ongoing: 짝인 drinking done이 없다");
    expect(broken((f) => { f.states[3]!.next[0]!.on = ["컵을 노려봄"]; })).toContain("화살표 watching_tv done[0]: 신호 컵을 노려봄가 신호 목록에 없다");
    expect(broken((f) => { f.states[0]!.next[2]!.action = "빨래 개기"; })).toContain("화살표 drinking ongoing[2]: 행동 빨래 개기이 행동 목록에 없다");
    expect(broken((f) => { f.states[0]!.next.push({ on: ["tv on"], action: "turn on tv", to: "watching_tv ongoing" }); })).toContain("상태 drinking ongoing: 신호 tv on로 탈 화살표가 둘 이상이다");
    expect(broken((f) => { f.states[1]!.timerSec = 10; })).toContain("상태 drinking done: 「~ ongoing」이 아닌데 타이머 초가 있다");
    expect(broken((f) => { f.states[0]!.timerSec = 0; })).toContain("상태 drinking ongoing: 타이머 초 0는 0보다 큰 수가 아니다");
    expect(broken((f) => { f.states[0]!.next[3]!.action = "Start_Timer"; })).toContain("화살표 drinking ongoing[3]: Start_Timer는 타이머 있는 「~ ongoing」의 제자리 화살표에만 쓴다");
    expect(broken((f) => { f.states[1]!.next.push({ on: ["Timeout"], to: "drinking ongoing" }); })).toContain("화살표 drinking done[2]: Timeout는 타이머 있는 「~ ongoing」에서만 나간다");
    expect(broken((f) => { f.states[1]!.next[0]!.to = "reading ongoing"; })).toContain("화살표 drinking done[0]: 가는 상태 reading ongoing가 FSM에 없다");
  });

  it("상태 이름은 띄어쓰기 + ongoing/done 모양이어야 한다(「undone」은 「~ done」이 아니다)", () => {
    const l: Lists = { ...lists, states: [...lists.states, "drinkingongoing", "undone"] };
    const f = example();
    f.states.push({ id: "drinkingongoing", next: [] }, { id: "undone", next: [] });
    const errors = checkFsm(f, l);
    expect(errors).toContain("상태 drinkingongoing: 이름이 「활동 이름 ongoing」이나 「활동 이름 done」 모양이 아니다");
    expect(errors).toContain("상태 undone: 이름이 「활동 이름 ongoing」이나 「활동 이름 done」 모양이 아니다");
    expect(errors.filter((e) => e.includes("짝인"))).toEqual([]);
  });
});
