// 대기(처음 상태)에서 활동 상태로 들어가기: 대본 C-2 「의자에 앉아서 컵을 입에 대는 두 관계가 함께 나타나면 「마시기 시작」이라 판단하고 사용자 상태를 「음수 중」으로 바꾼다」.
// 값은 04(resident-run-U1203t/takes/04-4, 판본 V2) 기록이다: 낮 LLM은 7.6초부터 「drinking ongoing」을 말하고(9.6초 두 번째),
// 대기 동안 13.6초 컵 내려놓음 · 15.9초 의자 앉음 · 18.8초 컵 듦 · 31.2초 마시기 시작 · 35.9초 자리 떠남(의자) Trigger가 왔다.
import { describe, expect, it } from "vitest";
import type { UserFsm } from "../src/brain/userfsm/fsm.js";
import { UserFsmRunner } from "../src/brain/userfsm/run.js";

/** 04의 시작 판본 V2(evidence.json fsmNow). */
const V2: UserFsm = { states: [
  { id: "watching_tv ongoing", next: [{ on: ["left seat(sofa)"], to: "watching_tv done", action: "turn off tv" }, { on: ["tv off"], to: "watching_tv done" }] },
  { id: "watching_tv done", next: [
    { on: ["sat down(sofa)"], to: "watching_tv ongoing", action: "turn on tv" }, { on: ["tv on"], to: "watching_tv ongoing" },
    { on: ["sat down(chair)", "picked up cup", "drinking started"], to: "drinking ongoing" }, { on: ["put cup in sink"], to: "drinking done" },
  ] },
  { id: "drinking ongoing", next: [
    { on: ["picked up cup", "drinking started", "put down cup", "drinking stopped"], to: "drinking ongoing" },
    { on: ["left seat(chair)"], to: "drinking done", action: "clear cup" }, { on: ["put cup in sink"], to: "drinking done" },
  ] },
  { id: "drinking done", next: [
    { on: ["sat down(chair)", "picked up cup", "drinking started"], to: "drinking ongoing" },
    { on: ["left seat(chair)"], to: "drinking done", action: "clear cup" }, { on: ["put cup in sink"], to: "drinking done" },
    { on: ["sat down(sofa)"], to: "watching_tv ongoing", action: "turn on tv" }, { on: ["tv on"], to: "watching_tv ongoing" },
  ] },
] };

const s = (sec: number) => Math.round(sec * 1000);
const cam = (sec: number, trigger: string, state?: string) => ({ t: s(sec), trigger, ...(state ? { state } : {}) });
const DRINKING = "drinking ongoing";

describe("대기에서 활동 상태로 들어가기", () => {
  it("04: LLM이 음수 중을 두 번 말해도 대기에 머물고(9.6초 맞춤 없음), 의자 앉음 · 컵 듦으로는 안 들어가며, 31.2초 마시기 시작 Trigger로 음수 중에 들어간다", () => {
    const r = new UserFsmRunner(V2);
    const before: [number, string, string?][] = [
      [0, "person disappeared"], [2.0, "none"], [2.8, "person appeared"], [3.6, "none"], [7.6, "picked up cup", DRINKING], [9.6, "person appeared", DRINKING],
      [13.6, "put down cup", DRINKING], [15.9, "sat down(chair)", DRINKING], [18.8, "picked up cup", DRINKING], [20.4, "none", DRINKING],
      [24.0, "none", DRINKING], [26.0, "none", DRINKING], [28.0, "none", DRINKING],
    ];
    for (const [sec, trigger, said] of before) {
      expect(r.camera(cam(sec, trigger, said)).filter((h) => h.kind !== "ignore")).toEqual([]);
      expect(r.state).toBe("idle");
    }
    expect(r.camera(cam(31.2, "drinking started", DRINKING))).toEqual([{ t: s(31.2), kind: "move", trigger: "drinking started", from: "idle", to: DRINKING }]);
    expect(r.camera(cam(35.9, "left seat(chair)", DRINKING))).toEqual([
      { t: s(35.9), kind: "action", trigger: "left seat(chair)", action: "clear cup" },
      { t: s(35.9), kind: "move", trigger: "left seat(chair)", from: DRINKING, to: "drinking done" },
    ]);
  });

  it("02: 활동 시작 Trigger가 없는 상태(TV 시청)로는 지금처럼 LLM 두 번으로 맞춘다(대기 → TV 시청 중)", () => {
    const r = new UserFsmRunner(V2);
    r.camera(cam(18.7, "none", "watching_tv ongoing"));
    expect(r.camera(cam(23.1, "none", "watching_tv ongoing"))).toEqual([{ t: s(23.1), kind: "align", trigger: "align", from: "idle", to: "watching_tv ongoing" }]);
  });

  it("지금 상태에서 LLM이 말한 상태로 가는 화살표가 있으면 맞추지 않고 그 Trigger를 기다린다(음수 끝 → 음수 중)", () => {
    const r = new UserFsmRunner(V2);
    r.camera(cam(31.2, "drinking started", DRINKING));
    r.camera(cam(35.9, "left seat(chair)", DRINKING));
    expect(r.state).toBe("drinking done");
    r.camera(cam(40, "none", DRINKING));
    expect(r.camera(cam(42, "none", DRINKING))).toEqual([]);
    expect(r.state).toBe("drinking done");
    expect(r.camera(cam(44, "drinking started", DRINKING))).toEqual([{ t: s(44), kind: "move", trigger: "drinking started", from: "drinking done", to: DRINKING }]);
  });
});
