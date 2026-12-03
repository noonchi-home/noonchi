// 반성 후보로 로봇 FSM 만들기(src/brain/history/adopt.ts). 채택 검사는 없다(사용자 결정 2026-12-02 「pvalue완전제거」「2번이상도 없애」「75%이상도 필요없어」):
// 코드 검사 → 배우지 않는 행동 빼기 → 뜻 검사 → 습관 거르기 → 로봇 FSM 모양 검사를 지난 후보는 그대로 판본에 들어간다.
// 로봇 FSM 만들기는 석준 님 predictor_fsm을 사람 상태 FSM 화살표로 옮긴 것이다(후보마다 화살표 하나, 같은 트리거의 묻기 자리를 바꿈).
import { describe, expect, it } from "vitest";
import { CUP_FSM_MEMORY, validateMemory, type FsmMemory } from "../src/brain/decision.js";
import * as adopt from "../src/brain/history/adopt.js";
import { adoptKey, adoptedFsm, candidateFsmOf } from "../src/brain/history/adopt.js";
import { LEARNED_FSM_MEMORY } from "../scripts/learned-memory.js";

describe("채택 검사 없음", () => {
  it("채택 판정과 기준(따라온 비율·본 횟수)이 없다", () => {
    for (const name of ["checkCandidate", "RATE_MIN", "SEEN_MIN", "ALPHA"]) expect(name in adopt, name).toBe(false);
  });
  it("따라온 기록 없이도 배우는 행동 후보가 로봇 FSM에 들어간다", () => {
    const c = candidateFsmOf(CUP_FSM_MEMORY);
    c.states.find((s) => s.id === "drinking")!.rules.push({ to: "*", action: "컵 치우기", candidates: [{ on: "사용자가 먹거나 마시기를 끝내고 다른 일로 넘어간다." }] });
    expect(adoptedFsm(c, CUP_FSM_MEMORY)).toEqual(LEARNED_FSM_MEMORY);
  });
});

describe("로봇 FSM 만들기(석준 님 predictor_fsm을 화살표로)", () => {
  const LEAVE_ON = "사용자가 먹거나 마시기를 끝내고 다른 일로 넘어간다.";
  const withClear = () => {
    const c = candidateFsmOf(CUP_FSM_MEMORY);   // seed를 후보 FSM 모양으로: seed 행동 화살표는 rules에 들지 않는다
    c.states.find((s) => s.id === "drinking")!.rules.push({ to: "*", action: "컵 치우기", candidates: [{ on: LEAVE_ON }, { on: "사용자가 외출하러 나간다." }] });
    return c;
  };
  it("후보가 없으면 seed 그대로(떠날 때 묻기), 같은 트리거 후보면 묻기 화살표 자리가 컵 치우기가 되어 배운 뒤 기억과 같다. 후보 FSM은 그대로다", () => {
    expect(adoptedFsm(candidateFsmOf(CUP_FSM_MEMORY), CUP_FSM_MEMORY)).toEqual(CUP_FSM_MEMORY);
    const c = withClear();
    const before = structuredClone(c);
    const out = adoptedFsm(c, CUP_FSM_MEMORY, new Set([adoptKey("drinking", "컵 치우기", { on: "사용자가 외출하러 나간다." })]));
    expect(out).toEqual(LEARNED_FSM_MEMORY);
    expect(validateMemory(out, "fsm")).toBe(out);
    expect(c).toEqual(before);
  });
  it("다른 트리거 후보는 끝에 더하고 묻기 화살표는 남는다. 습관 거르기가 뺀 후보(skip)는 넣지 않는다. 사용자가 정한 습관 화살표는 후보가 없어도 늘 그대로다", () => {
    const out = adoptedFsm(withClear(), CUP_FSM_MEMORY, new Set([adoptKey("drinking", "컵 치우기", { on: LEAVE_ON })]));
    const drink = out.states.find((s) => s.id === "drinking")!;
    expect(drink.next.map((e) => e.action ?? null)).toEqual(["사용자에게 물어보기", "컵에 물 채워 주기", "컵 치우기"]);
    expect(drink.next.at(-1)).toEqual({ to: "*", on: "사용자가 외출하러 나간다.", action: "컵 치우기" });
    const settings = (m: FsmMemory) => m.states.flatMap((s) => s.next.filter((e) => e.action && e.action !== "사용자에게 물어보기" && e.action !== "컵 치우기"));
    expect(settings(out)).toEqual(settings(CUP_FSM_MEMORY));
  });
  it("사용자가 정한 습관과 같은 트리거인 후보, 배우는 행동이 아닌 후보는 넣지 않는다", () => {
    const c = candidateFsmOf(CUP_FSM_MEMORY);
    const water = CUP_FSM_MEMORY.states[0]!.next[1]!;
    // 같은 트리거 = 같은 사건(on)과 조건(when): seed 물 채우기는 조건 「식탁에 앉아 있다.」가 있다
    const same = { on: water.on, when: water.when! };
    c.states[0]!.rules.push({ to: "drinking", action: "컵 치우기", candidates: [same] }, { to: "away", action: "컵에 콜라 따라 주기", candidates: [{ on: "사용자가 외출하러 나간다." }] });
    expect(adoptedFsm(c, CUP_FSM_MEMORY)).toEqual(CUP_FSM_MEMORY);
  });
  it("말없이 TV 보기 시작 → 에어컨 켜기 후보는 자리에 없음의 진입 화살표에 그 자리에서 붙고, 덥다·부채질 → 에어컨(정한 습관)은 같은 트리거 후보가 와도 그대로다", () => {
    const away = (m: FsmMemory) => m.states.find((s) => s.id === "away")!;
    const enter = away(CUP_FSM_MEMORY).next.findIndex((e) => e.to === "watching_tv");
    const TV_START_ON = away(CUP_FSM_MEMORY).next[enter]!.on;   // 「사용자가 돌아와 TV를 본다.」
    const c = candidateFsmOf(CUP_FSM_MEMORY);
    const hot = CUP_FSM_MEMORY.states[1]!.next[1]!;
    c.states.find((s) => s.id === "away")!.rules.push({ to: "watching_tv", action: "에어컨 켜기", candidates: [{ on: TV_START_ON }] });
    c.states.find((s) => s.id === "watching_tv")!.rules.push({ to: "watching_tv", action: "에어컨 켜기", candidates: [{ on: hot.on }] });
    const out = adoptedFsm(c, CUP_FSM_MEMORY);
    expect(away(out).next[enter]).toEqual({ to: "watching_tv", on: TV_START_ON, action: "에어컨 켜기" });
    expect(away(out).next).toHaveLength(away(CUP_FSM_MEMORY).next.length);
    expect(out.states.find((s) => s.id === "watching_tv")!.next).toEqual(CUP_FSM_MEMORY.states[1]!.next);
  });
  it("후보 FSM이 seed 상태의 하는 일 값을 바꿔 와도 로봇 FSM의 seed 상태는 seed 하는 일 값을 쓴다(정한 습관이 붙는 상태가 바뀌지 않는다)", () => {
    const c = candidateFsmOf(CUP_FSM_MEMORY);
    c.states.find((s) => s.id === "watching_tv")!.activity = ["using_laptop"];
    expect(adoptedFsm(c, CUP_FSM_MEMORY).states.find((s) => s.id === "watching_tv")!.activity).toEqual(["watching_tv"]);
  });
  it("후보 FSM 모양으로 바꾸기(candidateFsmOf): 행동 없는 화살표는 next로, seed가 아닌 행동 화살표는 후보 하나짜리 rules로", () => {
    const seed = candidateFsmOf(CUP_FSM_MEMORY);
    expect(seed.states.every((s) => s.rules.length === 0)).toBe(true);
    expect(seed.states.find((s) => s.id === "away")!.next).toEqual(CUP_FSM_MEMORY.states.find((s) => s.id === "away")!.next);
    expect(candidateFsmOf(LEARNED_FSM_MEMORY).states.find((s) => s.id === "drinking")!.rules).toEqual([{ to: "*", action: "컵 치우기", candidates: [{ on: LEAVE_ON }] }]);
  });
});
