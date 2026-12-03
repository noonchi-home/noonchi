// 후보 발생마다 판정(src/brain/history/adopt-moments.ts, 반성 화면 「날마다 셈」). 채택 검사는 없다: 판정은 보이기만 하고 판본을 정하지 않는다.
import { describe, expect, it } from "vitest";
import type { CheckDay } from "../src/brain/history/adopt.js";
import { candidateMoments } from "../src/brain/history/adopt-moments.js";

const DAYS: (CheckDay & { asked?: number[] })[] = [
  { start: 0, end: 86_400, candidate: [100, 1000, 1100], action: [170, 1200], unseen: [], asked: [1200] },
  { start: 0, end: 86_400, candidate: [2000, 5000], action: [], unseen: [[4900, 5600]], answered: [2100] },
  { start: 0, end: 86_400, candidate: [8000], action: [8400], unseen: [] },
];

describe("후보 발생마다 판정", () => {
  it("창 안 행동은 따라옴(먼저 온 행동 시각, 답으로 센 행동이면 via answer), 같은 후보가 다시 나오면 창이 거기서 끝난다", () => {
    expect(candidateMoments(DAYS[0]!)).toEqual([
      { at: 100, verdict: "followed", action_at: 170, via: "person" },
      { at: 1000, verdict: "not_followed", action_at: null, via: null },
      { at: 1100, verdict: "followed", action_at: 1200, via: "answer" },
    ]);
    expect(candidateMoments(DAYS[1]!).map((m) => m.verdict)).toEqual(["answered_no", "unseen"]);
    expect(candidateMoments(DAYS[2]!).map((m) => m.verdict)).toEqual(["not_followed"]);
  });

  it("창은 후보 뒤 5분(300초)까지다: 300초 뒤 행동은 따라옴, 301초 뒤·후보 앞 행동은 따라오지 않음. 창을 1분으로 주면 1분만 본다", () => {
    const one = (action: number, window?: number) => candidateMoments({ start: 0, end: 86_400, candidate: [1000], action: [action], unseen: [] }, window)[0]!.verdict;
    expect([one(1300), one(1301), one(999)]).toEqual(["followed", "not_followed", "not_followed"]);
    expect([one(1060, 60), one(1061, 60)]).toEqual(["followed", "not_followed"]);
  });
});
