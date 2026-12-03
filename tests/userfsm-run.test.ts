import { describe, expect, it } from "vitest";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";

// 2026-11-28 회의 예시 FSM(음수·TV시청), 타이머 10초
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

const s = (sec: number) => sec * 1000;
const cam = (sec: number, trigger: string, state?: string) => ({ t: s(sec), trigger, ...(state ? { state } : {}) });

describe("사용자 FSM 움직이기", () => {
  it("회의 예시: LLM 상태 두 번으로 대기에서 나감, 타이머 다시 안 켬, Timeout, 가전 트리거는 카메라 시각을 기다림, 이미 켜진 TV는 안 켬, 화살표 없는 트리거는 무시", () => {
    const r = new UserFsmRunner(example());
    expect(r.state).toBe("idle");
    expect(r.camera(cam(0, "물을 마심", "drinking ongoing"))).toEqual([{ t: s(0), kind: "ignore", trigger: "물을 마심", from: "idle" }]);
    expect(r.camera(cam(2, "none", "drinking ongoing"))).toEqual([{ t: s(2), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" }]);
    expect(r.camera(cam(4, "자리 떠남"))).toEqual([{ t: s(4), kind: "timer_start", trigger: "자리 떠남" }]);
    expect(r.camera(cam(6, "자리 떠남"))).toEqual([{ t: s(6), kind: "skip", trigger: "자리 떠남", action: "Start_Timer" }]);
    expect(r.camera(cam(16, "none"))).toEqual([
      { t: s(14), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: s(14), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ]);
    r.appliance({ t: s(19), trigger: "tv on" });
    expect(r.camera(cam(18, "none"))).toEqual([]);
    expect(r.camera(cam(20, "none"))).toEqual([
      { t: s(19), kind: "skip", trigger: "tv on", action: "turn on tv" },
      { t: s(19), kind: "move", trigger: "tv on", from: "drinking done", to: "watching_tv ongoing" },
    ]);
    expect(r.camera(cam(22, "휴대폰을 듦", "watching_tv ongoing"))).toEqual([{ t: s(22), kind: "ignore", trigger: "휴대폰을 듦", from: "watching_tv ongoing" }]);
    expect(r.state).toBe("watching_tv ongoing");
  });

  // watching_tv ongoing으로 맞춘 뒤 0:04 자리 떠남, 0:14 Timeout → turn off tv, watching_tv done
  const toTvEnd = (fsm = example()) => {
    const r = new UserFsmRunner(fsm);
    r.camera(cam(0, "none", "watching_tv ongoing"));
    r.camera(cam(2, "none", "watching_tv ongoing"));
    r.camera(cam(4, "자리 떠남"));
    r.camera(cam(16, "none"));
    expect(r.state).toBe("watching_tv done");
    return r;
  };

  it("LLM이 두 번 연속 말한 상태로 맞춘다. 화살표가 없으면 행동 없이 옮긴다", () => {
    const r = toTvEnd();
    expect(r.camera(cam(18, "물을 마심", "drinking ongoing"))).toEqual([{ t: s(18), kind: "ignore", trigger: "물을 마심", from: "watching_tv done" }]);
    expect(r.camera(cam(20, "none", "drinking ongoing"))).toEqual([{ t: s(20), kind: "align", trigger: "align", from: "watching_tv done", to: "drinking ongoing" }]);
  });

  it("「지금 → 그 상태」 화살표가 있으면 LLM이 두 번 말해도 맞추지 않고 그 Trigger를 기다렸다가 탄다(control 12-03)", () => {
    const fsm = example();
    fsm.states[3]!.next.push({ on: ["컵을 듦"], action: "컵에 물 채워 주기", to: "drinking ongoing" });
    const r = toTvEnd(fsm);
    r.camera(cam(18, "none", "drinking ongoing"));
    expect(r.camera(cam(20, "none", "drinking ongoing"))).toEqual([]);
    expect(r.state).toBe("watching_tv done");
    expect(r.camera(cam(22, "컵을 듦", "drinking ongoing"))).toEqual([
      { t: s(22), kind: "action", trigger: "컵을 듦", action: "컵에 물 채워 주기" },
      { t: s(22), kind: "move", trigger: "컵을 듦", from: "watching_tv done", to: "drinking ongoing" },
    ]);
  });

  it("한 번만 말한 상태로는 옮기지 않고, FSM에 없는 상태는 기록만 한다", () => {
    const r = new UserFsmRunner(example());
    r.camera(cam(0, "none", "drinking ongoing"));
    r.camera(cam(2, "none", "drinking ongoing"));
    expect(r.camera(cam(4, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.camera(cam(6, "none", "drinking ongoing"))).toEqual([]);
    expect(r.state).toBe("drinking ongoing");
    r.camera(cam(8, "none", "reading ongoing"));
    expect(r.camera(cam(10, "none", "reading ongoing"))).toEqual([{ t: s(10), kind: "unknown_state", trigger: "align", from: "drinking ongoing", to: "reading ongoing" }]);
    expect(r.state).toBe("drinking ongoing");
  });

  // 2026-12-01 5차 실험 버그: 「drinking done」을 두 번 말하자 「시간 다 됨 / clear cup」를 기다림 없이 했다
  const drinkingThenLeft = () => {
    const r = new UserFsmRunner(example());
    r.camera(cam(0, "none", "drinking ongoing"));
    r.camera(cam(2, "none", "drinking ongoing"));
    expect(r.camera(cam(4, "자리 떠남"))).toEqual([{ t: s(4), kind: "timer_start", trigger: "자리 떠남" }]);
    return r;
  };

  it("타이머가 도는 동안 낮 AI가 「~ 끝」을 두 번 말해도 상태를 맞추지 않고 타이머를 기다린다(기다림 없이 clear cup 안 함)", () => {
    const r = drinkingThenLeft();
    expect(r.camera(cam(6, "none", "drinking done"))).toEqual([]);
    expect(r.camera(cam(8, "none", "drinking done"))).toEqual([]);
    expect(r.state).toBe("drinking ongoing");
    expect(r.camera(cam(14, "none", "drinking done"))).toEqual([
      { t: s(14), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: s(14), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ]);
  });

  it("타이머가 안 돌 때 「~ 끝」을 두 번 말하면 「시간 다 됨」 화살표의 행동 없이 상태만 옮긴다", () => {
    const r = new UserFsmRunner(example());
    r.camera(cam(0, "none", "drinking ongoing"));
    r.camera(cam(2, "none", "drinking ongoing"));
    r.camera(cam(4, "none", "drinking done"));
    expect(r.camera(cam(6, "none", "drinking done"))).toEqual([{ t: s(6), kind: "align", trigger: "align", from: "drinking ongoing", to: "drinking done" }]);
  });

  it("타이머가 돌 때 다른 활동을 두 번 말해도 그 화살표(tv on / clear cup)의 Trigger를 기다리고, Trigger가 오면 켠 상태를 떠나서 타이머가 멈춘다(시연 기준 7절)", () => {
    const r = drinkingThenLeft();
    r.camera(cam(6, "none", "watching_tv ongoing"));
    expect(r.camera(cam(8, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.state).toBe("drinking ongoing");
    r.appliance({ t: s(9), trigger: "tv on" });
    expect(r.camera(cam(10, "none", "watching_tv ongoing"))).toEqual([
      { t: s(9), kind: "action", trigger: "tv on", action: "clear cup" },
      { t: s(9), kind: "timer_stop", trigger: "tv on" },
      { t: s(9), kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing" },
    ]);
    expect(r.camera(cam(20, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.state).toBe("watching_tv ongoing");
  });

  it("첫날(빈 FSM)은 관찰만 한다: 상태도 행동도 없다", () => {
    const r = new UserFsmRunner({ states: [] });
    expect(r.camera(cam(0, "물을 마심", "drinking ongoing"))).toEqual([{ t: s(0), kind: "ignore", trigger: "물을 마심", from: "idle" }]);
    expect(r.camera(cam(2, "자리 떠남", "drinking ongoing"))).toEqual([
      { t: s(2), kind: "ignore", trigger: "자리 떠남", from: "idle" },
      { t: s(2), kind: "unknown_state", trigger: "align", from: "idle", to: "drinking ongoing" },
    ]);
    expect(r.state).toBe("idle");
  });

  // 심부름: watching_tv ongoing, 0:04 자리 떠남(타이머 10초), 0:07~0:09 로봇이 자리를 못 봄 → 3초 센 채로 멈춤(남은 7초)
  const errand = () => {
    const r = new UserFsmRunner(example());
    r.camera(cam(0, "none", "watching_tv ongoing"));
    r.camera(cam(2, "none", "watching_tv ongoing"));
    expect(r.camera(cam(4, "자리 떠남"))).toEqual([{ t: s(4), kind: "timer_start", trigger: "자리 떠남" }]);
    expect(r.camera(cam(7, "seat out of view"))).toEqual([]);
    expect(r.camera(cam(9, "seat out of view"))).toEqual([]);
    return r;
  };

  it("심부름 뒤 다시 보니 사용자가 앉아 있으면 타이머만 끄고 TV는 그대로", () => {
    const r = errand();
    expect(r.camera(cam(11, "소파에 앉음", "watching_tv ongoing"))).toEqual([{ t: s(11), kind: "timer_stop", trigger: "소파에 앉음" }]);
    expect(r.camera(cam(30, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.state).toBe("watching_tv ongoing");
  });

  it("심부름 뒤 다시 보니 자리가 비어 있으면 남은 7초를 이어서 센다(멈추지 않았으면 0:14에 끝났을 것)", () => {
    const r = errand();
    expect(r.camera(cam(11, "none"))).toEqual([]);
    expect(r.camera(cam(17, "none"))).toEqual([]);
    expect(r.camera(cam(19, "none"))).toEqual([
      { t: s(18), kind: "action", trigger: "Timeout", action: "turn off tv" },
      { t: s(18), kind: "move", trigger: "Timeout", from: "watching_tv ongoing", to: "watching_tv done" },
    ]);
  });
});

// 시연 기준 7절(12-03 17:30 사용자 결정으로 뒤집음): 타이머는 켠 상태를 떠나면 멈춘다.
// 09: 식탁 자리 떠남 → Start_Timer → 타이머 도는 중에 TV 켜짐 신호와 (사람, 앉아 있다, 소파)가 둘 다 있으면 타이머를 끄고 바로 컵 치우기 → 시청 중.
// 둘 중 하나만으로는 타지 않는다(사용자: 「tv신호 + 사용자 소파에서 티비시청」). 화살표 조건(when)은 그 Trigger들이 모두 지금 성립함이다.
describe("타이머는 켠 상태를 떠나면 멈춘다(시연 기준 7절)", () => {
  // 4일 판본 꼴(V3 + V1, Trigger 이름은 src/brain/keyword/triggers.ts), 타이머 16초, 밤 반성이 넣는 시청 중 화살표(src/brain/manual/reflection.ts)
  const v3 = (): UserFsm => ({ states: [
    { id: "drinking ongoing", timerSec: 16, next: [
      { on: ["left seat(chair)"], action: "Start_Timer", to: "drinking ongoing" },
      { on: ["sat down(chair)", "person appeared"], action: "Stop_Timer", to: "drinking ongoing" },
      { on: ["Timeout"], action: "clear cup", to: "drinking done" },
      { on: ["put cup in sink"], to: "drinking done" },
      { on: ["tv on", "sat down(sofa)"], when: ["tv on", "sat down(sofa)"], action: "clear cup", to: "watching_tv ongoing" },
    ] },
    { id: "drinking done", next: [{ on: ["drinking started", "picked up cup"], to: "drinking ongoing" }] },
    { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], action: "turn off tv", to: "watching_tv done" }] },
    { id: "watching_tv done", next: [] },
  ] });
  const drinking = () => {
    const r = new UserFsmRunner(v3());
    r.camera(cam(20, "drinking started", "drinking ongoing"));
    r.camera(cam(22, "none", "drinking ongoing"));
    expect(r.camera(cam(27, "left seat(chair)"))).toEqual([{ t: s(27), kind: "timer_start", trigger: "left seat(chair)" }]);
    return r;
  };

  it("09: 37초 소파에 앉음만으로는 안 타고, 37.9초 TV 켜짐 신호로 둘 다 되면 타이머를 끄고 바로 clear cup → 시청 중. 43초 Timeout은 없다. 소파를 떠나면 TV를 끈다", () => {
    const r = drinking();
    expect(r.camera(cam(37, "sat down(sofa)"))).toEqual([{ t: s(37), kind: "ignore", trigger: "sat down(sofa)", from: "drinking ongoing" }]);
    r.appliance({ t: 37_900, trigger: "tv on" });
    expect(r.camera(cam(38, "none"))).toEqual([
      { t: 37_900, kind: "action", trigger: "tv on", action: "clear cup" },
      { t: 37_900, kind: "timer_stop", trigger: "tv on" },
      { t: 37_900, kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing" },
    ]);
    expect(r.camera(cam(44, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.camera(cam(60, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.camera(cam(99, "left seat(sofa)"))).toEqual([
      { t: s(99), kind: "action", trigger: "left seat(sofa)", action: "turn off tv" },
      { t: s(99), kind: "move", trigger: "left seat(sofa)", from: "watching_tv ongoing", to: "watching_tv done" },
    ]);
  });

  it("09(U1203t 09-1): 25.6초 떠남 → 36.6초 소파에 앉음 → 40.6초 TV 켜짐 신호가 대기 중일 때 41.6초 Timeout 알람이 울리면, 그보다 앞선 TV 켜짐을 먼저 처리해 시청 중으로 간다(Timeout 없음)", () => {
    const r = new UserFsmRunner(v3());
    r.camera(cam(20, "drinking started", "drinking ongoing"));
    r.camera(cam(22, "none", "drinking ongoing"));
    r.camera(cam(25.6, "left seat(chair)"));
    expect(r.camera(cam(36.6, "sat down(sofa)"))).toEqual([{ t: s(36.6), kind: "ignore", trigger: "sat down(sofa)", from: "drinking ongoing" }]);
    r.appliance({ t: s(40.6), trigger: "tv on" });
    expect(r.timerEnd()).toBe(s(41.6));
    expect(r.clock(s(41.6))).toEqual([
      { t: s(40.6), kind: "action", trigger: "tv on", action: "clear cup" },
      { t: s(40.6), kind: "timer_stop", trigger: "tv on" },
      { t: s(40.6), kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing" },
    ]);
    expect(r.camera(cam(43.2, "none", "watching_tv ongoing"))).toEqual([]);
  });

  it("Timeout 알람 때 그 뒤 시각의 가전 Trigger는 그대로 카메라 시각을 기다린다", () => {
    const r = drinking();
    r.appliance({ t: s(44), trigger: "tv on" });
    expect(r.clock(s(43))).toEqual([
      { t: s(43), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: s(43), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ]);
    expect(r.camera(cam(45, "none"))).toEqual([{ t: s(44), kind: "ignore", trigger: "tv on", from: "drinking done" }]);
  });

  it("TV가 먼저 켜져 있고 소파에 앉아도 탄다. TV 켜짐만(소파를 떠난 뒤)으로는 안 탄다", () => {
    const r = drinking();
    r.appliance({ t: s(30), trigger: "tv on" });
    expect(r.camera(cam(31, "none"))).toEqual([{ t: s(30), kind: "ignore", trigger: "tv on", from: "drinking ongoing" }]);
    expect(r.camera(cam(33, "sat down(sofa)"))).toEqual([
      { t: s(33), kind: "action", trigger: "sat down(sofa)", action: "clear cup" },
      { t: s(33), kind: "timer_stop", trigger: "sat down(sofa)" },
      { t: s(33), kind: "move", trigger: "sat down(sofa)", from: "drinking ongoing", to: "watching_tv ongoing" },
    ]);
    const q = drinking();
    q.camera(cam(28, "sat down(sofa)"));
    q.camera(cam(29, "left seat(sofa)"));
    q.appliance({ t: s(30), trigger: "tv on" });
    expect(q.camera(cam(31, "none"))).toEqual([{ t: s(30), kind: "ignore", trigger: "tv on", from: "drinking ongoing" }]);
    expect(q.state).toBe("drinking ongoing");
    expect(q.camera(cam(44, "none"))).toContainEqual({ t: s(43), kind: "action", trigger: "Timeout", action: "clear cup" });
  });

  it("조건이 안 된 화살표로는 LLM 상태 맞추기도 하지 않는다: 시청 중을 두 번 말해도 음수 중에서 타이머를 기다린다", () => {
    const r = drinking();
    r.camera(cam(37, "sat down(sofa)", "watching_tv ongoing"));
    expect(r.camera(cam(39, "none", "watching_tv ongoing"))).toEqual([]);
    expect(r.state).toBe("drinking ongoing");
    expect(r.camera(cam(44, "none", "watching_tv ongoing"))).toContainEqual({ t: s(43), kind: "action", trigger: "Timeout", action: "clear cup" });
  });

  it("화살표 없이 LLM 상태로 다른 상태에 맞춰도 켠 상태를 떠나서 타이머가 멈추고, Timeout 행동은 없다", () => {
    const r = drinking();
    r.camera(cam(30, "none", "watching_tv done"));
    expect(r.camera(cam(32, "none", "watching_tv done"))).toEqual([
      { t: s(32), kind: "timer_stop", trigger: "align" },
      { t: s(32), kind: "align", trigger: "align", from: "drinking ongoing", to: "watching_tv done" },
    ]);
    expect(r.camera(cam(50, "none", "watching_tv done"))).toEqual([]);
  });

  it("08: 27초 떠남 → 43초 Timeout clear cup(음수 끝으로) → 45초 나타남·52초 앉음은 타이머가 없어 행동이 없다", () => {
    const r = drinking();
    expect(r.camera(cam(32, "person disappeared"))).toEqual([{ t: s(32), kind: "ignore", trigger: "person disappeared", from: "drinking ongoing" }]);
    expect(r.camera(cam(44, "none"))).toEqual([
      { t: s(43), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: s(43), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ]);
    expect(r.camera(cam(45, "person appeared"))).toEqual([{ t: s(45), kind: "ignore", trigger: "person appeared", from: "drinking done" }]);
    expect(r.camera(cam(52, "sat down(chair)"))).toEqual([{ t: s(52), kind: "ignore", trigger: "sat down(chair)", from: "drinking done" }]);
  });

  it("08 변형(타이머 30초): 45초 사람 나타남이 타이머를 멈추고, 그 뒤 Timeout은 없다", () => {
    const fsm = v3();
    fsm.states[0]!.timerSec = 30;
    const r = new UserFsmRunner(fsm);
    r.camera(cam(20, "drinking started", "drinking ongoing"));
    r.camera(cam(22, "none", "drinking ongoing"));
    r.camera(cam(26.5, "left seat(chair)"));
    expect(r.camera(cam(45.6, "person appeared"))).toEqual([{ t: s(45.6), kind: "timer_stop", trigger: "person appeared" }]);
    expect(r.camera(cam(70, "none"))).toEqual([]);
    expect(r.state).toBe("drinking ongoing");
  });
});
